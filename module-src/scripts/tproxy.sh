#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

IPT="iptables -w 5"
IP6T="ip6tables -w 5"
TPROXY_PORT=12345
PROXY_MARK="0x04000000"
PROXY_MASK="0x04000000"
XRAY_MARK="0x02000000"
XRAY_MASK="0x02000000"
TABLE_ID=100
LOCK_DIR="$DATA_DIR/.tproxy.lock"

acquire_tproxy_lock() {
  TRIES=0
  while ! mkdir "$LOCK_DIR" 2>/dev/null; do
    TRIES=$((TRIES + 1))
    # Recover stale lock older than ~10s
    if [ "$TRIES" -gt 20 ]; then
      rm -rf "$LOCK_DIR" 2>/dev/null
      mkdir "$LOCK_DIR" 2>/dev/null && break
      return 1
    fi
    sleep 1
  done
  return 0
}

release_tproxy_lock() {
  rmdir "$LOCK_DIR" 2>/dev/null || rm -rf "$LOCK_DIR" 2>/dev/null
}

clear_tproxy() {
  # Remove IPv4 mangle hooks
  while $IPT -t mangle -D OUTPUT -j VLESS_OUT 2>/dev/null; do :; done
  while $IPT -t mangle -D PREROUTING -j VLESS_PRE 2>/dev/null; do :; done
  $IPT -t mangle -F VLESS_OUT 2>/dev/null
  $IPT -t mangle -X VLESS_OUT 2>/dev/null
  $IPT -t mangle -F VLESS_PRE 2>/dev/null
  $IPT -t mangle -X VLESS_PRE 2>/dev/null

  # Remove IPv6 rules if present
  while $IP6T -t filter -D OUTPUT -j VLESS_V6_BLOCK 2>/dev/null; do :; done
  $IP6T -t filter -F VLESS_V6_BLOCK 2>/dev/null
  $IP6T -t filter -X VLESS_V6_BLOCK 2>/dev/null

  while $IP6T -t mangle -D OUTPUT -j VLESS_OUT6 2>/dev/null; do :; done
  while $IP6T -t mangle -D PREROUTING -j VLESS_PRE6 2>/dev/null; do :; done
  $IP6T -t mangle -F VLESS_OUT6 2>/dev/null
  $IP6T -t mangle -X VLESS_OUT6 2>/dev/null
  $IP6T -t mangle -F VLESS_PRE6 2>/dev/null
  $IP6T -t mangle -X VLESS_PRE6 2>/dev/null

  # Clean policy routing (including legacy v1.0.3 fwmark 0x1 rules)
  while ip rule del fwmark "$PROXY_MARK/$PROXY_MASK" table $TABLE_ID 2>/dev/null; do :; done
  while ip rule del fwmark 0x1 table $TABLE_ID 2>/dev/null; do :; done
  while ip rule del fwmark 1 table $TABLE_ID 2>/dev/null; do :; done
  ip route flush table $TABLE_ID 2>/dev/null
  while ip -6 rule del fwmark "$PROXY_MARK/$PROXY_MASK" table $TABLE_ID 2>/dev/null; do :; done
  while ip -6 rule del fwmark 0x1 table $TABLE_ID 2>/dev/null; do :; done
  while ip -6 rule del fwmark 1 table $TABLE_ID 2>/dev/null; do :; done
  ip -6 route flush table $TABLE_ID 2>/dev/null

  rm -f "$DATA_DIR/tproxy.active"
}

apply_tproxy() {
  if ! is_proc_running "$XRAY_PID" "xray"; then
    log_msg "Cannot apply TPROXY: Xray is not running"
    return 1
  fi
  if ! is_config_ready; then
    log_msg "Cannot apply TPROXY: Xray config is not configured"
    return 1
  fi

  clear_tproxy

  DNS_MODE=$(json_get "$SETTINGS_FILE" "dns_mode" "proxy")
  IPV6_MODE=$(json_get "$SETTINGS_FILE" "ipv6_mode" "block")
  HOTSPOT=$(json_get "$SETTINGS_FILE" "hotspot_proxy" "false")

  # Policy routing for marked packets -> loopback for TPROXY
  ip rule add fwmark "$PROXY_MARK/$PROXY_MASK" table $TABLE_ID pref 1000
  ip route add local default dev lo table $TABLE_ID

  # Collect local non-loopback interface IPs so replies to any carrier IP (even CGNAT/public) never loop back into TPROXY
  LOCAL_IPV4S=$(ip -4 addr show 2>/dev/null | awk '/inet /{sub(/\/.*/, "", $2); if ($2 != "" && $2 !~ /^127\./) print $2}')

  # Build OUTPUT chain
  $IPT -t mangle -N VLESS_OUT
  # Bypass Xray's own sockets (uses Android-reserved bit 25 so netId bits 0-15 stay intact)
  $IPT -t mangle -A VLESS_OUT -m mark --mark "$XRAY_MARK/$XRAY_MASK" -j RETURN

  # Per-app bypass UIDs (clear any reflected PROXY_MARK so packets don't loop back into PREROUTING)
  if [ -s "$BYPASS_FILE" ]; then
    while IFS= read -r UID_LINE || [ -n "$UID_LINE" ]; do
      UID_CLEAN=$(printf '%s' "$UID_LINE" | tr -cd '0-9')
      if [ -n "$UID_CLEAN" ]; then
        $IPT -t mangle -A VLESS_OUT -m owner --uid-owner "$UID_CLEAN" -j MARK --set-xmark "0x0/$PROXY_MASK"
        $IPT -t mangle -A VLESS_OUT -m owner --uid-owner "$UID_CLEAN" -j RETURN
      fi
    done < "$BYPASS_FILE"
  fi

  # Always bypass loopback / link-local / multicast / reserved BEFORE port-53 capture
  for CIDR in 0.0.0.0/8 127.0.0.0/8 169.254.0.0/16 224.0.0.0/4 240.0.0.0/4; do
    $IPT -t mangle -A VLESS_OUT -d "$CIDR" -j MARK --set-xmark "0x0/$PROXY_MASK"
    $IPT -t mangle -A VLESS_OUT -d "$CIDR" -j RETURN
  done

  # DNS handling before RFC1918/private IP exclusions
  if [ "$DNS_MODE" = "proxy" ]; then
    $IPT -t mangle -A VLESS_OUT -p udp --dport 53 -j MARK --set-xmark "$PROXY_MARK/$PROXY_MASK"
    $IPT -t mangle -A VLESS_OUT -p udp --dport 53 -j RETURN
    $IPT -t mangle -A VLESS_OUT -p tcp --dport 53 -j MARK --set-xmark "$PROXY_MARK/$PROXY_MASK"
    $IPT -t mangle -A VLESS_OUT -p tcp --dport 53 -j RETURN
  else
    $IPT -t mangle -A VLESS_OUT -p udp --dport 53 -j MARK --set-xmark "0x0/$PROXY_MASK"
    $IPT -t mangle -A VLESS_OUT -p udp --dport 53 -j RETURN
    $IPT -t mangle -A VLESS_OUT -p tcp --dport 53 -j MARK --set-xmark "0x0/$PROXY_MASK"
    $IPT -t mangle -A VLESS_OUT -p tcp --dport 53 -j RETURN
  fi

  # Bypass local interface IPs & RFC1918/CGNAT, clearing reflected PROXY_MARK from tproxy-in SYN-ACK/replies
  for LIP in $LOCAL_IPV4S; do
    $IPT -t mangle -A VLESS_OUT -d "$LIP/32" -j MARK --set-xmark "0x0/$PROXY_MASK"
    $IPT -t mangle -A VLESS_OUT -d "$LIP/32" -j RETURN
  done
  for CIDR in 10.0.0.0/8 100.64.0.0/10 172.16.0.0/12 192.168.0.0/16; do
    $IPT -t mangle -A VLESS_OUT -d "$CIDR" -j MARK --set-xmark "0x0/$PROXY_MASK"
    $IPT -t mangle -A VLESS_OUT -d "$CIDR" -j RETURN
  done

  $IPT -t mangle -A VLESS_OUT -p tcp -j MARK --set-xmark "$PROXY_MARK/$PROXY_MASK"
  $IPT -t mangle -A VLESS_OUT -p udp -j MARK --set-xmark "$PROXY_MARK/$PROXY_MASK"

  # Build PREROUTING chain
  $IPT -t mangle -N VLESS_PRE
  $IPT -t mangle -A VLESS_PRE -m mark --mark "$XRAY_MARK/$XRAY_MASK" -j RETURN

  if [ "$HOTSPOT" = "true" ]; then
    for AP_IF in ap+ swlan+ rndis+; do
      $IPT -t mangle -A VLESS_PRE -i "$AP_IF" -p udp --dport 53 -j TPROXY --on-port $TPROXY_PORT --tproxy-mark "$PROXY_MARK/$PROXY_MASK"
      $IPT -t mangle -A VLESS_PRE -i "$AP_IF" -p tcp --dport 53 -j TPROXY --on-port $TPROXY_PORT --tproxy-mark "$PROXY_MARK/$PROXY_MASK"
    done
  fi

  # Capture marked DNS before local/RFC1918 exclusions (handles carrier DNS inside 10.x/100.64.x if used)
  if [ "$DNS_MODE" = "proxy" ]; then
    $IPT -t mangle -A VLESS_PRE -p udp --dport 53 -m mark --mark "$PROXY_MARK/$PROXY_MASK" -j TPROXY --on-port $TPROXY_PORT --tproxy-mark "$PROXY_MARK/$PROXY_MASK"
    $IPT -t mangle -A VLESS_PRE -p tcp --dport 53 -m mark --mark "$PROXY_MARK/$PROXY_MASK" -j TPROXY --on-port $TPROXY_PORT --tproxy-mark "$PROXY_MARK/$PROXY_MASK"
  fi

  # Never TPROXY packets addressed to local/private IPs (defense-in-depth against fwmark_reflect=1 SYN-ACK loop)
  for LIP in $LOCAL_IPV4S; do
    $IPT -t mangle -A VLESS_PRE -d "$LIP/32" -j RETURN
  done
  for CIDR in 0.0.0.0/8 127.0.0.0/8 10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 224.0.0.0/4 240.0.0.0/4; do
    $IPT -t mangle -A VLESS_PRE -d "$CIDR" -j RETURN
  done

  # Only intercept packets looped back by OUTPUT fwmark
  if ! $IPT -t mangle -A VLESS_PRE -p tcp -m mark --mark "$PROXY_MARK/$PROXY_MASK" -j TPROXY --on-port $TPROXY_PORT --tproxy-mark "$PROXY_MARK/$PROXY_MASK" 2>/dev/null; then
    log_msg "ERROR: Kernel lacks iptables TPROXY support (CONFIG_NETFILTER_XT_TARGET_TPROXY)"
    clear_tproxy
    return 1
  fi
  $IPT -t mangle -A VLESS_PRE -p udp -m mark --mark "$PROXY_MARK/$PROXY_MASK" -j TPROXY --on-port $TPROXY_PORT --tproxy-mark "$PROXY_MARK/$PROXY_MASK"

  $IPT -t mangle -A OUTPUT -j VLESS_OUT
  $IPT -t mangle -A PREROUTING -j VLESS_PRE

  # IPv6 handling
  if [ "$IPV6_MODE" = "block" ]; then
    $IP6T -t filter -N VLESS_V6_BLOCK 2>/dev/null
    $IP6T -t filter -A VLESS_V6_BLOCK -m mark --mark "$XRAY_MARK/$XRAY_MASK" -j RETURN 2>/dev/null
    $IP6T -t filter -A VLESS_V6_BLOCK -d ::1/128 -j RETURN 2>/dev/null
    $IP6T -t filter -A VLESS_V6_BLOCK -d fe80::/10 -j RETURN 2>/dev/null
    $IP6T -t filter -A VLESS_V6_BLOCK -j REJECT 2>/dev/null
    $IP6T -t filter -A OUTPUT -j VLESS_V6_BLOCK 2>/dev/null
  elif [ "$IPV6_MODE" = "proxy" ]; then
    if ip -6 rule add fwmark "$PROXY_MARK/$PROXY_MASK" table $TABLE_ID pref 1000 2>/dev/null; then
      LOCAL_IPV6S=$(ip -6 addr show scope global 2>/dev/null | awk '/inet6 /{sub(/\/.*/, "", $2); if ($2 != "") print $2}')
      ip -6 route add local default dev lo table $TABLE_ID 2>/dev/null
      $IP6T -t mangle -N VLESS_OUT6 2>/dev/null
      $IP6T -t mangle -A VLESS_OUT6 -m mark --mark "$XRAY_MARK/$XRAY_MASK" -j RETURN 2>/dev/null
      for LIP6 in $LOCAL_IPV6S; do
        $IP6T -t mangle -A VLESS_OUT6 -d "$LIP6/128" -j MARK --set-xmark "0x0/$PROXY_MASK" 2>/dev/null
        $IP6T -t mangle -A VLESS_OUT6 -d "$LIP6/128" -j RETURN 2>/dev/null
      done
      for CIDR6 in ::1/128 fc00::/7 fe80::/10 ff00::/8; do
        $IP6T -t mangle -A VLESS_OUT6 -d "$CIDR6" -j MARK --set-xmark "0x0/$PROXY_MASK" 2>/dev/null
        $IP6T -t mangle -A VLESS_OUT6 -d "$CIDR6" -j RETURN 2>/dev/null
      done
      $IP6T -t mangle -A VLESS_OUT6 -p tcp -j MARK --set-xmark "$PROXY_MARK/$PROXY_MASK" 2>/dev/null
      $IP6T -t mangle -A VLESS_OUT6 -p udp -j MARK --set-xmark "$PROXY_MARK/$PROXY_MASK" 2>/dev/null
      $IP6T -t mangle -N VLESS_PRE6 2>/dev/null
      $IP6T -t mangle -A VLESS_PRE6 -m mark --mark "$XRAY_MARK/$XRAY_MASK" -j RETURN 2>/dev/null
      for LIP6 in $LOCAL_IPV6S; do
        $IP6T -t mangle -A VLESS_PRE6 -d "$LIP6/128" -j RETURN 2>/dev/null
      done
      for CIDR6 in ::1/128 fc00::/7 fe80::/10 ff00::/8; do
        $IP6T -t mangle -A VLESS_PRE6 -d "$CIDR6" -j RETURN 2>/dev/null
      done
      if $IP6T -t mangle -A VLESS_PRE6 -p tcp -m mark --mark "$PROXY_MARK/$PROXY_MASK" -j TPROXY --on-port $TPROXY_PORT --tproxy-mark "$PROXY_MARK/$PROXY_MASK" 2>/dev/null; then
        $IP6T -t mangle -A VLESS_PRE6 -p udp -m mark --mark "$PROXY_MARK/$PROXY_MASK" -j TPROXY --on-port $TPROXY_PORT --tproxy-mark "$PROXY_MARK/$PROXY_MASK" 2>/dev/null
        $IP6T -t mangle -A OUTPUT -j VLESS_OUT6 2>/dev/null
        $IP6T -t mangle -A PREROUTING -j VLESS_PRE6 2>/dev/null
      else
        log_msg "IPv6 TPROXY unsupported by kernel; falling back to IPv6 block"
        while ip -6 rule del fwmark "$PROXY_MARK/$PROXY_MASK" table $TABLE_ID 2>/dev/null; do :; done
        ip -6 route flush table $TABLE_ID 2>/dev/null
        $IP6T -t mangle -F VLESS_OUT6 2>/dev/null
        $IP6T -t mangle -X VLESS_OUT6 2>/dev/null
        $IP6T -t mangle -F VLESS_PRE6 2>/dev/null
        $IP6T -t mangle -X VLESS_PRE6 2>/dev/null
      fi
    fi
  fi

  touch "$DATA_DIR/tproxy.active"
  LOCAL_IP_LOG=$(printf '%s' "$LOCAL_IPV4S" | tr '\n' ',' | sed 's/,$//')
  log_msg "TPROXY applied (dns=$DNS_MODE ipv6=$IPV6_MODE hotspot=$HOTSPOT local_ip=${LOCAL_IP_LOG:-none})"
  return 0
}

case "$1" in
  apply)
    if acquire_tproxy_lock; then
      trap 'release_tproxy_lock' EXIT
      apply_tproxy
      RC=$?
      release_tproxy_lock
      trap - EXIT
      exit $RC
    fi
    exit 1
    ;;
  clear)
    if acquire_tproxy_lock; then
      trap 'release_tproxy_lock' EXIT
      clear_tproxy
      release_tproxy_lock
      trap - EXIT
      log_msg "TPROXY cleared"
      exit 0
    fi
    exit 1
    ;;
esac
