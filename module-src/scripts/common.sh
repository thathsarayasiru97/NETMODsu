#!/system/bin/sh

PATH="/data/adb/ksu/bin:/data/adb/ap/bin:/data/adb/magisk:/system/bin:/system/xbin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MODDIR="$(dirname "$SCRIPT_DIR")"
[ -f "$MODDIR/module.prop" ] || MODDIR="/data/adb/modules/netmodsu"

DATA_DIR="/data/adb/netmodsu"
PROFILES_DIR="$DATA_DIR/profiles"
CONFIG_FILE="$DATA_DIR/config.json"
RUNTIME_CFG="$DATA_DIR/runtime_config.json"
PROFILES_FILE="$DATA_DIR/profiles.json"
SETTINGS_FILE="$DATA_DIR/settings.json"
STATE_FILE="$DATA_DIR/state"
BYPASS_FILE="$DATA_DIR/bypass_uids"
RUNTIME_FILE="$DATA_DIR/runtime.json"
SPEEDTEST_FILE="$DATA_DIR/speedtest.json"
LOG_FILE="$DATA_DIR/module.log"
XRAY_LOG="$DATA_DIR/xray.log"

XRAY_PID="$DATA_DIR/xray.pid"
WATCHER_PID="$DATA_DIR/watcher.pid"
SPEEDTEST_PID="$DATA_DIR/speedtest.pid"

XRAY_BIN="$MODDIR/bin/xray"
CURL_BIN="$MODDIR/bin/curl"
export XRAY_LOCATION_ASSET="$MODDIR/bin"

TARGET_VARIANT="arm64"
if [ -f "$MODDIR/variant" ]; then
  _MOD_VARIANT=$(tr -d '[:space:]' < "$MODDIR/variant" 2>/dev/null)
  [ "$_MOD_VARIANT" = "x86_64" ] && TARGET_VARIANT="x86_64"
fi

mkdir -p "$DATA_DIR" "$PROFILES_DIR"

log_msg() {
  TS="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo 'boot')"
  printf '[%s] %s\n' "$TS" "$1" >> "$LOG_FILE"
  # Keep log bounded to last 300 lines
  if [ -f "$LOG_FILE" ]; then
    LINES=$(wc -l < "$LOG_FILE" 2>/dev/null || echo 0)
    if [ "$LINES" -gt 400 ]; then
      tail -n 250 "$LOG_FILE" > "$LOG_FILE.tmp" && mv "$LOG_FILE.tmp" "$LOG_FILE"
    fi
  fi
}

json_get() {
  FILE="$1"
  KEY="$2"
  DEFAULT="$3"
  if [ ! -f "$FILE" ]; then
    printf '%s' "$DEFAULT"
    return
  fi
  VAL=$(awk -v k="\"$KEY\"" '
    {
      gsub(/\r/, "");
      s = s $0;
    }
    END {
      idx = index(s, k);
      if (idx == 0) exit 1;
      rest = substr(s, idx + length(k));
      sub(/^[ \t]*:[ \t]*/, "", rest);
      if (substr(rest, 1, 1) == "\"") {
        rest = substr(rest, 2);
        q = index(rest, "\"");
        if (q > 0) print substr(rest, 1, q - 1);
      } else {
        match(rest, /^[^,}\]]+/);
        val = substr(rest, RSTART, RLENGTH);
        gsub(/[ \t]+$/, "", val);
        print val;
      }
    }
  ' "$FILE" 2>/dev/null)
  if [ -n "$VAL" ]; then
    printf '%s' "$VAL"
  else
    printf '%s' "$DEFAULT"
  fi
}

is_pid_running() {
  PID_FILE="$1"
  [ -f "$PID_FILE" ] || return 1
  PID=$(cat "$PID_FILE" 2>/dev/null | tr -d '[:space:]')
  [ -n "$PID" ] || return 1
  kill -0 "$PID" 2>/dev/null
}

is_proc_running() {
  PID_FILE="$1"
  MATCH="$2"
  [ -f "$PID_FILE" ] || return 1
  PID=$(cat "$PID_FILE" 2>/dev/null | tr -d '[:space:]')
  [ -n "$PID" ] || return 1
  kill -0 "$PID" 2>/dev/null || return 1
  if [ -n "$MATCH" ] && [ -r "/proc/$PID/cmdline" ]; then
    CMD=$(tr '\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null)
    case "$CMD" in
      *"$MATCH"*) return 0 ;;
      *) return 1 ;;
    esac
  fi
  return 0
}

kill_proc_match() {
  MATCH="$1"
  [ -n "$MATCH" ] || return 0
  MYPID=$$
  KILLED=0
  for PDIR in /proc/[0-9]*; do
    PID="${PDIR#/proc/}"
    [ "$PID" = "$MYPID" ] || [ "$PID" = "$PPID" ] && continue
    [ -r "$PDIR/cmdline" ] || continue
    CMD=$(tr '\0' ' ' < "$PDIR/cmdline" 2>/dev/null)
    case "$CMD" in
      *"$MATCH"*)
        kill "$PID" 2>/dev/null && KILLED=1
        ;;
    esac
  done
  [ "$KILLED" = "1" ] || return 0
  sleep 1
  for PDIR in /proc/[0-9]*; do
    PID="${PDIR#/proc/}"
    [ "$PID" = "$MYPID" ] || [ "$PID" = "$PPID" ] && continue
    [ -r "$PDIR/cmdline" ] || continue
    CMD=$(tr '\0' ' ' < "$PDIR/cmdline" 2>/dev/null)
    case "$CMD" in
      *"$MATCH"*)
        kill -9 "$PID" 2>/dev/null
        ;;
    esac
  done
}

decode_b64() {
  if command -v busybox >/dev/null 2>&1; then
    busybox base64 -d 2>/dev/null && return 0
  fi
  base64 -d 2>/dev/null
}

CONFIG_VALID_STAMP="$DATA_DIR/.cfg_valid"

is_config_ready() {
  [ -s "$CONFIG_FILE" ] || return 1
  if grep -q "YOUR_UUID_HERE" "$CONFIG_FILE" 2>/dev/null; then
    return 1
  fi
  # Fast-path: avoid spawning xray -test (~1-3s on ARM64) when config.json hasn't changed
  CUR_SIG=$(stat -c '%s_%Y' "$CONFIG_FILE" 2>/dev/null || wc -c < "$CONFIG_FILE" 2>/dev/null | tr -d '[:space:]')
  if [ -n "$CUR_SIG" ] && [ -f "$CONFIG_VALID_STAMP" ]; then
    OLD_SIG=$(cat "$CONFIG_VALID_STAMP" 2>/dev/null)
    if [ "$CUR_SIG" = "$OLD_SIG" ]; then
      return 0
    fi
  fi
  if "$XRAY_BIN" run -test -format json -c "$CONFIG_FILE" >/dev/null 2>&1; then
    [ -n "$CUR_SIG" ] && printf '%s' "$CUR_SIG" > "$CONFIG_VALID_STAMP"
    return 0
  fi
  rm -f "$CONFIG_VALID_STAMP"
  return 1
}

get_network_info() {
  ROUTE_OUT=$(ip route get 1.1.1.1 2>/dev/null | head -n 1)
  if [ -z "$ROUTE_OUT" ]; then
    ROUTE_OUT=$(ip -6 route get 2606:4700:4700::1111 2>/dev/null | head -n 1)
  fi
  IFACE=$(printf '%s\n' "$ROUTE_OUT" | awk '{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}')
  case "$IFACE" in
    wlan*)
      NET_TYPE="wifi"
      ;;
    eth*|enp*|eno*|ens*)
      NET_TYPE="ethernet"
      ;;
    rmnet*|ccmni*|wwan*|v4-rmnet*|pdp*|usb*|rndis*)
      NET_TYPE="mobile"
      ;;
    "")
      NET_TYPE="none"
      ;;
    *)
      NET_TYPE="other"
      ;;
  esac
  printf '%s %s' "$NET_TYPE" "${IFACE:-none}"
}

RUNTIME_DNS_FILE="$DATA_DIR/.runtime_dns"

get_enabled_state() {
  if [ -f "$STATE_FILE" ]; then
    ST=$(tr -d '[:space:]' < "$STATE_FILE" 2>/dev/null)
    [ "$ST" = "0" ] && echo "0" || echo "1"
  else
    echo "1"
  fi
}

is_ip_literal() {
  case "$1" in
    *:*) return 0 ;;
    ""|*[!0-9.]*) return 1 ;;
  esac
  printf '%s' "$1" | awk -F. 'NF==4 && $1>=0 && $1<=255 && $2>=0 && $2<=255 && $3>=0 && $3<=255 && $4>=0 && $4<=255 { exit 0 } { exit 1 }'
}

get_carrier_dns() {
  ACTIVE_IF="${1:-}"
  [ -z "$ACTIVE_IF" ] && ACTIVE_IF=$(get_network_info | awk '{print $2}')
  RAW_DNS=""
  DUMP=$(dumpsys connectivity 2>/dev/null)
  if [ -n "$DUMP" ]; then
    # Prefer the NetworkAgentInfo line matching the active interface
    if [ -n "$ACTIVE_IF" ] && [ "$ACTIVE_IF" != "none" ]; then
      RAW_DNS=$(printf '%s\n' "$DUMP" | awk -v iface="$ACTIVE_IF" '
        index($0, "InterfaceName: " iface " ") > 0 && index($0, "DnsAddresses: [") > 0 {
          s = $0
          p = index(s, "DnsAddresses: [")
          s = substr(s, p + 15)
          e = index(s, "]")
          if (e > 0) print substr(s, 1, e - 1)
        }
      ')
    fi
    # Fallback to any active network DnsAddresses entry
    if [ -z "$RAW_DNS" ]; then
      RAW_DNS=$(printf '%s\n' "$DUMP" | awk '
        index($0, "DnsAddresses: [") > 0 {
          s = $0
          p = index(s, "DnsAddresses: [")
          s = substr(s, p + 15)
          e = index(s, "]")
          if (e > 0) print substr(s, 1, e - 1)
        }
      ' | head -n 3)
    fi
  fi

  # Extract unique valid IPv4 addresses (excluding 0.x and 127.x)
  DNS_IPS=$(printf '%s\n' "$RAW_DNS" | tr ',/ \t' '\n\n\n\n' | awk '
    /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ {
      split($0, o, ".")
      if (o[1] >= 1 && o[1] <= 223 && o[1] != 127 && o[2] <= 255 && o[3] <= 255 && o[4] <= 255) {
        if (!seen[$0]++) print $0
      }
    }
  ' | tr '\n' ' ' | sed 's/[[:space:]]*$//')

  # Fallback to legacy Android net.dns properties
  if [ -z "$DNS_IPS" ]; then
    for PROP in net.dns1 net.dns2; do
      VAL=$(getprop "$PROP" 2>/dev/null | tr -d '[:space:]')
      if [ -n "$VAL" ] && is_ip_literal "$VAL"; then
        case "$VAL" in
          *:*) ;;
          0.*|127.*) ;;
          *)
            case " $DNS_IPS " in
              *" $VAL "*) ;;
              *) DNS_IPS="${DNS_IPS:+$DNS_IPS }$VAL" ;;
            esac
            ;;
        esac
      fi
    done
  fi

  printf '%s' "$DNS_IPS"
}

get_server_host() {
  CFG="${1:-$CONFIG_FILE}"
  [ -f "$CFG" ] || return 0
  awk '
    { gsub(/\r/, ""); s = s $0 }
    END {
      p = index(s, "\"protocol\":\"vless\"")
      if (p == 0) p = index(s, "\"protocol\": \"vless\"")
      if (p == 0) p = index(s, "\"tag\":\"proxy\"")
      if (p == 0) p = index(s, "\"tag\": \"proxy\"")
      if (p == 0) exit 1
      rest = substr(s, p)
      sp = index(rest, "\"settings\"")
      if (sp > 0) rest = substr(rest, sp)
      ap = index(rest, "\"address\"")
      if (ap == 0) exit 1
      rest = substr(rest, ap + 9)
      sub(/^[ \t]*:[ \t]*"/, "", rest)
      q = index(rest, "\"")
      if (q > 0) print substr(rest, 1, q - 1)
    }
  ' "$CFG" 2>/dev/null
}

get_server_port() {
  CFG="${1:-$CONFIG_FILE}"
  [ -f "$CFG" ] || { printf '443'; return 0; }
  PORT=$(awk '
    { gsub(/\r/, ""); s = s $0 }
    END {
      p = index(s, "\"protocol\":\"vless\"")
      if (p == 0) p = index(s, "\"protocol\": \"vless\"")
      if (p == 0) p = index(s, "\"tag\":\"proxy\"")
      if (p == 0) p = index(s, "\"tag\": \"proxy\"")
      if (p == 0) exit 1
      rest = substr(s, p)
      sp = index(rest, "\"settings\"")
      if (sp > 0) rest = substr(rest, sp)
      pp = index(rest, "\"port\"")
      if (pp == 0) exit 1
      rest = substr(rest, pp + 6)
      sub(/^[ \t]*:[ \t]*/, "", rest)
      match(rest, /^[0-9]+/)
      if (RLENGTH > 0) print substr(rest, RSTART, RLENGTH)
    }
  ' "$CFG" 2>/dev/null)
  printf '%s' "${PORT:-443}"
}

get_server_sni() {
  CFG="${1:-$CONFIG_FILE}"
  [ -f "$CFG" ] || return 0
  awk '
    { gsub(/\r/, ""); s = s $0 }
    END {
      p = index(s, "\"serverName\"")
      if (p == 0) exit 1
      rest = substr(s, p + 12)
      sub(/^[ \t]*:[ \t]*"/, "", rest)
      q = index(rest, "\"")
      if (q > 0) print substr(rest, 1, q - 1)
    }
  ' "$CFG" 2>/dev/null
}

build_runtime_config() {
  if [ ! -s "$CONFIG_FILE" ]; then
    printf '%s' "$CONFIG_FILE"
    return 1
  fi

  SERVER_HOST=$(get_server_host "$CONFIG_FILE")
  SERVER_SNI=$(get_server_sni "$CONFIG_FILE")
  CARRIER_DNS="${1:-}"
  [ -z "$CARRIER_DNS" ] && CARRIER_DNS=$(get_carrier_dns)
  HOST_IS_IP="0"
  is_ip_literal "$SERVER_HOST" && HOST_IS_IP="1"
  TMP_RT="$RUNTIME_CFG.$$.tmp.json"

  INJECT=""
  if [ -n "$SERVER_HOST" ] && [ "$HOST_IS_IP" = "0" ] && [ -n "$CARRIER_DNS" ]; then
    for DIP in $CARRIER_DNS; do
      INJECT="${INJECT}{\"address\":\"${DIP}\",\"port\":53,\"domains\":[\"full:${SERVER_HOST}\"],\"skipFallback\":true},"
    done
  fi

  # 1. Inject active carrier DNS (skipFallback:true so it is used ONLY for the VLESS host)
  #    right after the 1.1.1.1 bootstrap entry (or at front of servers[] if 1.1.1.1 isn't present),
  #    and ensure 1.1.1.1/8.8.8.8 bootstrap entries have skipFallback:true (+ finalQuery:true on 8.8.8.8).
  # 2. If security=tls, non-IP host, serverName != host, allowInsecure=false, and neither
  #    verifyPeerCertByName nor pinnedPeerCertSha256 is set, inject
  #    verifyPeerCertByName: "<sni>,<host>" so SNI-spoofed TikTok/CDN profiles verify cleanly
  #    without disabling TLS certificate checks.
  POLICY_JSON='{"policy":{"levels":{"0":{"handshake":8,"connIdle":120,"uplinkOnly":2,"downlinkOnly":5}}},'
  if [ "$TARGET_VARIANT" = "x86_64" ]; then
    POLICY_JSON='{"policy":{"levels":{"0":{"handshake":10,"connIdle":300,"uplinkOnly":5,"downlinkOnly":10}}},'
  fi

  awk -v inject="$INJECT" -v host="$SERVER_HOST" -v sni="$SERVER_SNI" -v host_is_ip="$HOST_IS_IP" -v policy_json="$POLICY_JSON" '
    {
      gsub(/\r/, "")
      s = s $0 "\n"
    }
    END {
      out = s

      # Ensure 1.1.1.1 bootstrap entry has skipFallback:true (prevents normal domains leaking to UDP:53)
      if (host != "" && host_is_ip == "0") {
        b1a = "{\"address\":\"1.1.1.1\",\"port\":53,\"domains\":[\"full:" host "\"]}"
        b1b = "{\"address\": \"1.1.1.1\", \"port\": 53, \"domains\": [\"full:" host "\"]}"
        b1r = "{\"address\":\"1.1.1.1\",\"port\":53,\"domains\":[\"full:" host "\"],\"skipFallback\":true}"
        p1 = index(out, b1a)
        if (p1 > 0) {
          out = substr(out, 1, p1 - 1) b1r substr(out, p1 + length(b1a))
        } else {
          p1 = index(out, b1b)
          if (p1 > 0) {
            out = substr(out, 1, p1 - 1) b1r substr(out, p1 + length(b1b))
          }
        }

        # Inject carrier DNS immediately after 1.1.1.1 bootstrap entry (fallback only for VLESS host)
        if (inject != "") {
          pb = index(out, b1r)
          if (pb > 0) {
            after_pos = pb + length(b1r)
            if (substr(out, after_pos, 1) == ",") {
              out = substr(out, 1, after_pos) inject substr(out, after_pos + 1)
            } else {
              out = substr(out, 1, after_pos - 1) "," inject substr(out, after_pos)
            }
          } else {
            k = "\"servers\""
            ps = index(out, k)
            if (ps > 0) {
              before = substr(out, 1, ps + length(k) - 1)
              after = substr(out, ps + length(k))
              lb = index(after, "[")
              if (lb > 0) {
                out = before substr(after, 1, lb) inject substr(after, lb + 1)
              }
            }
          }
        }

        # Ensure 8.8.8.8 bootstrap entry has skipFallback:true + finalQuery:true
        t1 = "{\"address\":\"8.8.8.8\",\"port\":53,\"domains\":[\"full:" host "\"]}"
        t2 = "{\"address\": \"8.8.8.8\", \"port\": 53, \"domains\": [\"full:" host "\"]}"
        t3 = "{\"address\":\"8.8.8.8\",\"port\":53,\"domains\":[\"full:" host "\"],\"skipFallback\":true}"
        tr = "{\"address\":\"8.8.8.8\",\"port\":53,\"domains\":[\"full:" host "\"],\"skipFallback\":true,\"finalQuery\":true}"
        tp = index(out, t1)
        if (tp > 0) {
          out = substr(out, 1, tp - 1) tr substr(out, tp + length(t1))
        } else {
          tp = index(out, t2)
          if (tp > 0) {
            out = substr(out, 1, tp - 1) tr substr(out, tp + length(t2))
          } else {
            tp = index(out, t3)
            if (tp > 0) {
              out = substr(out, 1, tp - 1) tr substr(out, tp + length(t3))
            }
          }
        }
      }

      # Auto-inject verifyPeerCertByName when SNI != host and TLS verification is strict
      if (host != "" && host_is_ip == "0" && sni != "" && tolower(sni) != tolower(host)) {
        has_tls = (index(out, "\"tlsSettings\"") > 0)
        has_vcn = (index(out, "\"verifyPeerCertByName\"") > 0)
        has_pcs = (index(out, "\"pinnedPeerCertSha256\"") > 0)
        is_insecure = (index(out, "\"allowInsecure\":true") > 0 || index(out, "\"allowInsecure\": true") > 0)
        if (has_tls && !has_vcn && !has_pcs && !is_insecure) {
          tk = "\"tlsSettings\""
          pt = index(out, tk)
          pre = substr(out, 1, pt + length(tk) - 1)
          post = substr(out, pt + length(tk))
          lb = index(post, "{")
          if (lb > 0) {
            vinj = "\"verifyPeerCertByName\":\"" sni "," host "\","
            out = pre substr(post, 1, lb) vinj substr(post, lb + 1)
          }
        }
      }

      # Inject variant-tuned idle/handshake timeouts if no policy block is present
      # (ARM64: tighter timeouts to save phone battery; x86_64 PC: longer keepalive for desktop apps)
      if (index(out, "\"policy\"") == 0) {
        sub(/^[ \t\n]*\{/, policy_json, out)
      }

      printf "%s", out
    }
  ' "$CONFIG_FILE" > "$TMP_RT" 2>/dev/null

  if [ -s "$TMP_RT" ] && "$XRAY_BIN" run -test -format json -c "$TMP_RT" >/dev/null 2>&1; then
    mv "$TMP_RT" "$RUNTIME_CFG"
    chmod 0600 "$RUNTIME_CFG" 2>/dev/null
    printf '%s' "$CARRIER_DNS" > "$RUNTIME_DNS_FILE"
    printf '%s' "$RUNTIME_CFG"
    return 0
  fi

  rm -f "$TMP_RT"
  log_msg "WARN: runtime_config.json validation failed; falling back to config.json"
  printf '%s' "$CONFIG_FILE"
  return 0
}

