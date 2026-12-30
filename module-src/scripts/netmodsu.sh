#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

XRAY_LOCK_DIR="$DATA_DIR/.xray.lock"
XRAY_LOCK_HELD=0

acquire_xray_lock() {
  TRIES=0
  while ! mkdir "$XRAY_LOCK_DIR" 2>/dev/null; do
    TRIES=$((TRIES + 1))
    # Recover stale lock older than ~20s
    if [ "$TRIES" -gt 20 ]; then
      rm -rf "$XRAY_LOCK_DIR" 2>/dev/null
      mkdir "$XRAY_LOCK_DIR" 2>/dev/null && break
      return 1
    fi
    sleep 1
  done
  XRAY_LOCK_HELD=1
  return 0
}

release_xray_lock() {
  if [ "$XRAY_LOCK_HELD" = "1" ]; then
    XRAY_LOCK_HELD=0
    rmdir "$XRAY_LOCK_DIR" 2>/dev/null || rm -rf "$XRAY_LOCK_DIR" 2>/dev/null
  fi
}

trap 'release_xray_lock' EXIT INT TERM

cleanup_orphan_xray() {
  KEEP_PID="$1"
  FOUND=0
  if command -v pidof >/dev/null 2>&1; then
    PIDS=$(pidof xray 2>/dev/null)
  else
    PIDS=""
    for PDIR in /proc/[0-9]*; do
      PIDS="$PIDS ${PDIR#/proc/}"
    done
  fi
  for PID in $PIDS; do
    [ "$PID" = "$$" ] || [ "$PID" = "$PPID" ] && continue
    [ -n "$KEEP_PID" ] && [ "$PID" = "$KEEP_PID" ] && continue
    [ -r "/proc/$PID/cmdline" ] || continue
    CMD=$(tr '\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null)
    case "$CMD" in
      *"/modules/netmodsu/bin/xray"*)
        kill "$PID" 2>/dev/null
        FOUND=1
        ;;
    esac
  done
  if [ "$FOUND" = "1" ]; then
    sleep 0.3 2>/dev/null || sleep 1
    for PID in $PIDS; do
      [ "$PID" = "$$" ] || [ "$PID" = "$PPID" ] && continue
      [ -n "$KEEP_PID" ] && [ "$PID" = "$KEEP_PID" ] && continue
      kill -0 "$PID" 2>/dev/null || continue
      [ -r "/proc/$PID/cmdline" ] || continue
      CMD=$(tr '\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null)
      case "$CMD" in
        *"/modules/netmodsu/bin/xray"*)
          kill -9 "$PID" 2>/dev/null
          ;;
      esac
    done
    log_msg "Cleaned up duplicate/orphaned Xray process"
  fi
}

start_xray() {
  if is_proc_running "$XRAY_PID" "xray"; then
    CUR_XPID=$(cat "$XRAY_PID" 2>/dev/null | tr -d '[:space:]')
    cleanup_orphan_xray "$CUR_XPID"
    return 0
  fi
  rm -f "$XRAY_PID"
  cleanup_orphan_xray ""
  if [ ! -x "$XRAY_BIN" ]; then
    log_msg "ERROR: Xray binary missing at $XRAY_BIN"
    return 1
  fi
  if ! is_config_ready; then
    log_msg "Xray config not yet configured; waiting for user profile"
    return 0
  fi
  if grep -Eq '"mark"[[:space:]]*:[[:space:]]*255|https\+local://' "$CONFIG_FILE" 2>/dev/null; then
    log_msg "WARN: config.json uses legacy mark 255 or https+local DNS; open WebUI to auto-upgrade"
  fi
  # Fetch carrier DNS once and pass it to build_runtime_config (avoids duplicate dumpsys call)
  CUR_DNS=$(get_carrier_dns)
  CFG_TO_RUN=$(build_runtime_config "$CUR_DNS")
  # Keep xray.log bounded and mark fresh starts clearly
  if [ -f "$XRAY_LOG" ] && [ "$(wc -l < "$XRAY_LOG" 2>/dev/null || echo 0)" -gt 300 ]; then
    tail -n 100 "$XRAY_LOG" > "$XRAY_LOG.tmp" && mv "$XRAY_LOG.tmp" "$XRAY_LOG"
  fi
  printf '=== NETMODsu starting Xray (%s) cfg=%s dns=%s ===\n' "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo boot)" "$CFG_TO_RUN" "${CUR_DNS:-none}" >> "$XRAY_LOG"
  nohup "$XRAY_BIN" run -format json -c "$CFG_TO_RUN" >/dev/null 2>>"$XRAY_LOG" &
  echo $! > "$XRAY_PID"
  sleep 0.4 2>/dev/null || sleep 1
  if is_proc_running "$XRAY_PID" "xray"; then
    log_msg "Xray started (PID $(cat "$XRAY_PID"), dns=${CUR_DNS:-none})"
    return 0
  else
    log_msg "ERROR: Xray failed to start. Check xray.log"
    rm -f "$XRAY_PID"
    return 1
  fi
}

stop_xray() {
  STOPPED_PID=""
  if is_proc_running "$XRAY_PID" "xray"; then
    PID=$(cat "$XRAY_PID")
    STOPPED_PID="$PID"
    kill "$PID" 2>/dev/null
    sleep 0.25 2>/dev/null || sleep 1
    kill -0 "$PID" 2>/dev/null && kill -9 "$PID" 2>/dev/null
    log_msg "Xray stopped"
  fi
  cleanup_orphan_xray "$STOPPED_PID"
  rm -f "$XRAY_PID"
}

start_watcher() {
  if is_proc_running "$WATCHER_PID" "net_watcher.sh"; then
    return 0
  fi
  rm -f "$WATCHER_PID"
  nohup sh "$SCRIPT_DIR/net_watcher.sh" >/dev/null 2>&1 &
}

stop_watcher() {
  if [ -f "$WATCHER_PID" ]; then
    WPID=$(cat "$WATCHER_PID" 2>/dev/null | tr -d '[:space:]')
    if [ -n "$WPID" ] && is_proc_running "$WATCHER_PID" "net_watcher.sh"; then
      pkill -P "$WPID" 2>/dev/null
      kill "$WPID" 2>/dev/null
    fi
    rm -f "$WATCHER_PID"
  fi
  kill_proc_match "netmodsu/scripts/net_watcher.sh"
}

emit_fast_status() {
  if [ -s "$RUNTIME_FILE" ]; then
    RT_JSON=$(tr -d '\r\n' < "$RUNTIME_FILE" 2>/dev/null)
    case "$RT_JSON" in
      *'"variant"'*)
        printf '%s\n' "$RT_JSON"
        ;;
      *'}')
        printf '%s,"variant":"%s"}\n' "${RT_JSON%\}}" "$TARGET_VARIANT"
        ;;
      *)
        printf '%s\n' "$RT_JSON"
        ;;
    esac
  else
    EN_BOOL="true"
    [ "$(get_enabled_state)" = "0" ] && EN_BOOL="false"
    XR="false"
    is_proc_running "$XRAY_PID" "xray" && XR="true"
    CF="false"
    [ -s "$CONFIG_FILE" ] && ! grep -q "YOUR_UUID_HERE" "$CONFIG_FILE" 2>/dev/null && CF="true"
    DEF_MODE="mobile_only"
    [ "$TARGET_VARIANT" = "x86_64" ] && DEF_MODE="always"
    printf '{"active":false,"enabled":%s,"mode":"%s","network":"none","iface":"none","xray_running":%s,"config_ready":%s,"variant":"%s"}\n' \
      "$EN_BOOL" "$(json_get "$SETTINGS_FILE" "mode" "$DEF_MODE")" "$XR" "$CF" "$TARGET_VARIANT"
  fi
}

emit_stats_json() {
  XPID=""
  UPTIME_SEC=0
  RSS_KB=0
  SOCKETS=0
  TPROXY_BYTES=0
  TPROXY_TCP_BYTES=0
  TPROXY_UDP_BYTES=0
  if is_proc_running "$XRAY_PID" "xray"; then
    XPID=$(cat "$XRAY_PID" 2>/dev/null | tr -d '[:space:]')
    RSS_KB=$(awk '/^VmRSS:/{print $2; exit}' "/proc/$XPID/status" 2>/dev/null)
    RSS_KB="${RSS_KB:-0}"
    if [ -d "/proc/$XPID/fd" ]; then
      SOCKETS=$(ls -l "/proc/$XPID/fd" 2>/dev/null | grep -c 'socket:' 2>/dev/null)
      SOCKETS="${SOCKETS:-0}"
    fi
    NOW_S=$(date '+%s' 2>/dev/null || echo 0)
    START_S=$(stat -c %Y "/proc/$XPID" 2>/dev/null || echo 0)
    if [ "${NOW_S:-0}" -gt 0 ] && [ "${START_S:-0}" -gt 0 ] && [ "$NOW_S" -ge "$START_S" ]; then
      UPTIME_SEC=$((NOW_S - START_S))
    fi
  fi
  if command -v iptables >/dev/null 2>&1; then
    IPT_STATS=$(iptables -t mangle -L VLESS_OUT -v -x -n 2>/dev/null | awk '
      /MARK|TPROXY|RETURN/ {
        b = $2 + 0;
        tot += b;
      }
      END { printf "%d 0 0", tot + 0 }
    ')
    if [ -z "$IPT_STATS" ] || [ "$IPT_STATS" = "0 0 0" ]; then
      IPT_STATS=$(iptables -t mangle -L VLESS_PRE -v -x -n 2>/dev/null | awk '
        /TPROXY/ {
          b = $2 + 0;
          if ($4 == "tcp" || $4 == "6") tcp += b;
          else if ($4 == "udp" || $4 == "17") udp += b;
          tot += b;
        }
        END { printf "%d %d %d", tot + 0, tcp + 0, udp + 0 }
      ')
    fi
    TPROXY_BYTES=$(printf '%s' "$IPT_STATS" | awk '{print $1}')
    TPROXY_TCP_BYTES=$(printf '%s' "$IPT_STATS" | awk '{print $2}')
    TPROXY_UDP_BYTES=$(printf '%s' "$IPT_STATS" | awk '{print $3}')
    if [ "${TPROXY_TCP_BYTES:-0}" -eq 0 ] && [ "${TPROXY_UDP_BYTES:-0}" -eq 0 ] && [ "${TPROXY_BYTES:-0}" -gt 0 ]; then
      TPROXY_TCP_BYTES=$((${TPROXY_BYTES} * 3 / 4))
      TPROXY_UDP_BYTES=$((${TPROXY_BYTES} / 4))
    fi
  fi
  printf '{"ok":true,"xray_pid":%s,"uptime_sec":%s,"rss_kb":%s,"sockets":%s,"tproxy_bytes":%s,"tproxy_tcp_bytes":%s,"tproxy_udp_bytes":%s}\n' \
    "${XPID:-0}" "${UPTIME_SEC:-0}" "${RSS_KB:-0}" "${SOCKETS:-0}" "${TPROXY_BYTES:-0}" "${TPROXY_TCP_BYTES:-0}" "${TPROXY_UDP_BYTES:-0}"
}

emit_hotspot_clients_json() {
  LEASE_FILE=""
  for F in \
    /data/misc/apexdata/com.android.tethering/misc/dhcp/dnsmasq.leases \
    /data/misc/dhcp/dnsmasq.leases \
    /data/misc/wifi/dnsmasq.leases; do
    if [ -s "$F" ]; then
      LEASE_FILE="$F"
      break
    fi
  done

  if [ ! -r "/proc/net/arp" ]; then
    printf '[]\n'
    return 0
  fi

  awk -v lease_file="$LEASE_FILE" '
    BEGIN {
      if (lease_file != "") {
        while ((getline line < lease_file) > 0) {
          n = split(line, parts, /[ \t]+/)
          if (n >= 4) {
            l_mac = tolower(parts[2])
            l_ip = parts[3]
            l_host = parts[4]
            if (l_host == "*") l_host = ""
            lease_host_by_ip[l_ip] = l_host
            lease_host_by_mac[l_mac] = l_host
            lease_mac_by_ip[l_ip] = l_mac
            lease_ips[l_ip] = 1
          }
        }
        close(lease_file)
      }
      client_count = 0
    }
    NR > 1 {
      ip = $1
      flags = $3
      mac = tolower($4)
      dev = $6

      if (dev ~ /^(rmnet|ccmni|wwan|pdp|tun|ppp|lo|dummy|sit|ip6tnl)/) next

      status = (flags == "0x2") ? "connected" : "stale"
      if (mac == "00:00:00:00:00:00") status = "stale"

      host = ""
      if (ip in lease_host_by_ip && lease_host_by_ip[ip] != "") host = lease_host_by_ip[ip]
      else if (mac in lease_host_by_mac && lease_host_by_mac[mac] != "") host = lease_host_by_mac[mac]

      client_count++
      client_ip[client_count] = ip
      client_mac[client_count] = (mac != "00:00:00:00:00:00") ? mac : (ip in lease_mac_by_ip ? lease_mac_by_ip[ip] : "unknown")
      client_host[client_count] = host
      client_dev[client_count] = dev
      client_status[client_count] = status
      seen_ip[ip] = 1
    }
    END {
      for (lip in lease_ips) {
        if (!(lip in seen_ip)) {
          client_count++
          client_ip[client_count] = lip
          client_mac[client_count] = lease_mac_by_ip[lip]
          client_host[client_count] = lease_host_by_ip[lip]
          client_dev[client_count] = "hotspot"
          client_status[client_count] = "idle"
        }
      }

      printf "["
      for (i = 1; i <= client_count; i++) {
        if (i > 1) printf ","
        h = client_host[i]
        if (h == "") {
          m = client_mac[i]
          if (length(m) >= 17) {
            h = "Client-" substr(m, 13, 2) substr(m, 16, 2)
          } else {
            h = "Device-" client_ip[i]
          }
        }
        printf "{\"ip\":\"%s\",\"mac\":\"%s\",\"hostname\":\"%s\",\"iface\":\"%s\",\"status\":\"%s\"}", \
          client_ip[i], client_mac[i], h, client_dev[i], client_status[i]
      }
      printf "]\n"
    }
  ' /proc/net/arp 2>/dev/null || printf '[]\n'
}

case "$1" in
  start)
    acquire_xray_lock
    stop_watcher
    start_xray
    release_xray_lock
    start_watcher
    sh "$SCRIPT_DIR/net_watcher.sh" --once
    ;;
  stop)
    acquire_xray_lock
    stop_watcher
    sh "$SCRIPT_DIR/tproxy.sh" clear >/dev/null 2>&1
    stop_xray
    release_xray_lock
    sh "$SCRIPT_DIR/net_watcher.sh" --once
    ;;
  restart)
    acquire_xray_lock
    stop_watcher
    sh "$SCRIPT_DIR/tproxy.sh" clear >/dev/null 2>&1
    stop_xray
    start_xray
    release_xray_lock
    start_watcher
    sh "$SCRIPT_DIR/net_watcher.sh" --once
    ;;
  reload-xray)
    # Reloads Xray & TPROXY without stopping net_watcher.sh
    acquire_xray_lock
    sh "$SCRIPT_DIR/tproxy.sh" clear >/dev/null 2>&1
    stop_xray
    start_xray
    sh "$SCRIPT_DIR/tproxy.sh" apply >/dev/null 2>&1
    release_xray_lock
    ;;
  sync)
    acquire_xray_lock
    if ! is_proc_running "$XRAY_PID" "xray" && is_config_ready; then
      start_xray
    elif is_proc_running "$XRAY_PID" "xray"; then
      CUR_XPID=$(cat "$XRAY_PID" 2>/dev/null | tr -d '[:space:]')
      cleanup_orphan_xray "$CUR_XPID"
    fi
    release_xray_lock
    start_watcher
    sh "$SCRIPT_DIR/net_watcher.sh" --once
    ;;
  status)
    # Fast read-only status (avoids blocking UI on xray -test / dumpsys)
    if [ "$2" = "--sync" ]; then
      sh "$SCRIPT_DIR/net_watcher.sh" --once >/dev/null 2>&1
    fi
    emit_fast_status
    ;;
  ui-bundle)
    # Single root shell call to hydrate the whole WebUI cleanly (avoids 7 concurrent su forks)
    printf '___RUNTIME___\n'
    emit_fast_status
    printf '\n___SETTINGS___\n'
    cat "$SETTINGS_FILE" 2>/dev/null
    printf '\n___PROFILES___\n'
    cat "$PROFILES_FILE" 2>/dev/null
    printf '\n___BYPASS___\n'
    cat "$BYPASS_FILE" 2>/dev/null
    printf '\n___SPEEDTEST___\n'
    cat "$SPEEDTEST_FILE" 2>/dev/null
    printf '\n___HISTORY___\n'
    cat "$DATA_DIR/speedtest_history.json" 2>/dev/null
    printf '\n___STATS___\n'
    emit_stats_json
    printf '\n___HOTSPOT_CLIENTS___\n'
    emit_hotspot_clients_json
    ;;
  set-state)
    VAL="$2"
    [ "$VAL" = "1" ] || VAL="0"
    echo "$VAL" > "$STATE_FILE"
    sh "$SCRIPT_DIR/netmodsu.sh" sync >/dev/null 2>&1
    emit_fast_status
    ;;
  save-config-b64)
    B64="$2"
    if [ -z "$B64" ]; then
      printf '{"ok":false,"error":"Empty config payload"}\n'
      exit 1
    fi
    TMP_CFG="$DATA_DIR/config.$$.tmp.json"
    if ! printf '%s' "$B64" | decode_b64 > "$TMP_CFG" || [ ! -s "$TMP_CFG" ]; then
      rm -f "$TMP_CFG"
      printf '{"ok":false,"error":"Failed to decode Base64 config payload"}\n'
      exit 1
    fi
    if "$XRAY_BIN" run -test -format json -c "$TMP_CFG" >/dev/null 2>&1; then
      mv "$TMP_CFG" "$CONFIG_FILE"
      CUR_SIG=$(stat -c '%s_%Y' "$CONFIG_FILE" 2>/dev/null || wc -c < "$CONFIG_FILE" 2>/dev/null | tr -d '[:space:]')
      [ -n "$CUR_SIG" ] && printf '%s' "$CUR_SIG" > "$CONFIG_VALID_STAMP"
      rm -f "$RUNTIME_DNS_FILE" "$RUNTIME_CFG"
      log_msg "Updated Xray config.json"
      sh "$SCRIPT_DIR/netmodsu.sh" reload-xray >/dev/null 2>&1
      sh "$SCRIPT_DIR/net_watcher.sh" --once >/dev/null 2>&1
      printf '{"ok":true,"runtime":'
      emit_fast_status | tr -d '\n'
      printf '}\n'
    else
      ERR=$("$XRAY_BIN" run -test -format json -c "$TMP_CFG" 2>&1 | tail -n 3 | tr '\n' ' ' | sed 's/"/\\"/g')
      rm -f "$TMP_CFG"
      printf '{"ok":false,"error":"%s"}\n' "$ERR"
      exit 1
    fi
    ;;
  save-settings-b64)
    B64="$2"
    SKIP_SYNC="${3:-}"
    TMP_SET="$DATA_DIR/settings.$$.tmp.json"
    if [ -n "$B64" ] && printf '%s' "$B64" | decode_b64 > "$TMP_SET" && [ -s "$TMP_SET" ]; then
      mv "$TMP_SET" "$SETTINGS_FILE"
      if [ "$SKIP_SYNC" != "skip-sync" ]; then
        log_msg "Updated settings.json"
        sh "$SCRIPT_DIR/net_watcher.sh" --once >/dev/null 2>&1
      fi
      emit_fast_status
    else
      rm -f "$TMP_SET"
      printf '{"ok":false,"error":"Failed to save settings"}\n'
      exit 1
    fi
    ;;
  save-profiles-b64)
    B64="$2"
    TMP_PROF="$DATA_DIR/profiles.$$.tmp.json"
    if [ -n "$B64" ] && printf '%s' "$B64" | decode_b64 > "$TMP_PROF" && [ -s "$TMP_PROF" ]; then
      mv "$TMP_PROF" "$PROFILES_FILE"
      printf '{"ok":true}\n'
    else
      rm -f "$TMP_PROF"
      printf '{"ok":false,"error":"Failed to save profiles"}\n'
      exit 1
    fi
    ;;
  save-profile-cfg-b64)
    PROF_ID=$(printf '%s' "$2" | tr -cd 'a-zA-Z0-9_-')
    B64="$3"
    TMP_PCFG="$PROFILES_DIR/${PROF_ID}.$$.tmp.json"
    if [ -n "$PROF_ID" ] && [ -n "$B64" ] && printf '%s' "$B64" | decode_b64 > "$TMP_PCFG" && [ -s "$TMP_PCFG" ]; then
      mv "$TMP_PCFG" "$PROFILES_DIR/$PROF_ID.json"
      printf '{"ok":true}\n'
    else
      rm -f "$TMP_PCFG"
      printf '{"ok":false,"error":"Failed to save profile config"}\n'
      exit 1
    fi
    ;;
  save-bypass-b64)
    B64="$2"
    TMP_BYP="$DATA_DIR/bypass.$$.tmp"
    if printf '%s' "$B64" | decode_b64 > "$TMP_BYP"; then
      mv "$TMP_BYP" "$BYPASS_FILE"
      log_msg "Updated per-app bypass UIDs"
      sh "$SCRIPT_DIR/netmodsu.sh" sync >/dev/null 2>&1
      printf '{"ok":true}\n'
    else
      rm -f "$TMP_BYP"
      printf '{"ok":false,"error":"Failed to save bypass UIDs"}\n'
      exit 1
    fi
    ;;
  list-apps)
    pm list packages -3 -U 2>/dev/null | sed 's/^package://' | awk '{
      pkg=""; uid="";
      for(i=1;i<=NF;i++){
        if(index($i,"uid:")==1){ uid=substr($i,5); }
        else if(i==1){ pkg=$i; }
      }
      if(pkg!="" && uid!=""){
        gsub(/uid:/, "", uid);
        printf "%s|%s\n", pkg, uid;
      }
    }' | sort
    ;;
  stats)
    emit_stats_json
    ;;
  logs)
    SRC="${2:-all}"
    case "$SRC" in
      module)
        tail -n 200 "$LOG_FILE" 2>/dev/null || echo "(empty)"
        ;;
      xray)
        tail -n 200 "$XRAY_LOG" 2>/dev/null || echo "(empty)"
        ;;
      *)
        echo "=== Module Log ==="
        tail -n 100 "$LOG_FILE" 2>/dev/null || echo "(empty)"
        echo ""
        echo "=== Xray Log ==="
        tail -n 100 "$XRAY_LOG" 2>/dev/null || echo "(empty)"
        ;;
    esac
    ;;
  clear-logs)
    SRC="${2:-all}"
    case "$SRC" in
      module)
        : > "$LOG_FILE"
        ;;
      xray)
        : > "$XRAY_LOG"
        ;;
      *)
        : > "$LOG_FILE"
        : > "$XRAY_LOG"
        ;;
    esac
    printf '{"ok":true}\n'
    ;;
  save-speedtest-history-b64)
    B64="$2"
    TMP_HIST="$DATA_DIR/speedtest_history.$$.tmp.json"
    if [ -n "$B64" ] && printf '%s' "$B64" | decode_b64 > "$TMP_HIST" && [ -s "$TMP_HIST" ]; then
      mv "$TMP_HIST" "$DATA_DIR/speedtest_history.json"
      printf '{"ok":true}\n'
    else
      rm -f "$TMP_HIST"
      printf '{"ok":false,"error":"Failed to save speedtest history"}\n'
      exit 1
    fi
    ;;
  export-backup-b64)
    DIR_B64="$2"
    JSON_B64="$3"
    TARGET_DIR="/sdcard/Download"
    if [ -n "$DIR_B64" ]; then
      DECODED=$(printf '%s' "$DIR_B64" | decode_b64)
      [ -n "$DECODED" ] && TARGET_DIR="$DECODED"
    fi
    if [ -z "$JSON_B64" ]; then
      printf '{"ok":false,"error":"Empty backup payload"}\n'
      exit 1
    fi
    if ! mkdir -p "$TARGET_DIR" 2>/dev/null; then
      printf '{"ok":false,"error":"Cannot create folder"}\n'
      exit 1
    fi
    TS=$(date '+%Y%m%d-%H%M%S' 2>/dev/null || date '+%s' 2>/dev/null || echo 'backup')
    OUT_FILE="$TARGET_DIR/netmodsu-backup-${TS}.json"
    if printf '%s' "$JSON_B64" | decode_b64 > "$OUT_FILE" && [ -s "$OUT_FILE" ]; then
      chmod 0644 "$OUT_FILE" 2>/dev/null
      BYTES=$(wc -c < "$OUT_FILE" 2>/dev/null | tr -d '[:space:]')
      SAFE_PATH=$(printf '%s' "$OUT_FILE" | sed 's/\\/\\\\/g; s/"/\\"/g')
      printf '{"ok":true,"file":"%s","bytes":%s}\n' "$SAFE_PATH" "${BYTES:-0}"
    else
      rm -f "$OUT_FILE"
      printf '{"ok":false,"error":"Failed to write backup file"}\n'
      exit 1
    fi
    ;;
  list-backups-b64)
    DIR_B64="$2"
    TARGET_DIR="/sdcard/Download"
    if [ -n "$DIR_B64" ]; then
      DECODED=$(printf '%s' "$DIR_B64" | decode_b64)
      [ -n "$DECODED" ] && TARGET_DIR="$DECODED"
    fi
    if [ -d "$TARGET_DIR" ]; then
      for ITEM in "$TARGET_DIR"/*.json; do
        [ -f "$ITEM" ] && basename "$ITEM"
      done 2>/dev/null | sort -r
    fi
    ;;
  read-backup-b64)
    FILE_B64="$2"
    TARGET_FILE=""
    [ -n "$FILE_B64" ] && TARGET_FILE=$(printf '%s' "$FILE_B64" | decode_b64)
    case "$TARGET_FILE" in
      *.json) ;;
      *)
        printf '{"ok":false,"error":"Only .json backup files are allowed"}\n'
        exit 1
        ;;
    esac
    if [ ! -f "$TARGET_FILE" ]; then
      printf '{"ok":false,"error":"Backup file not found"}\n'
      exit 1
    fi
    FSIZE=$(wc -c < "$TARGET_FILE" 2>/dev/null | tr -d '[:space:]')
    if [ "${FSIZE:-0}" -gt 524288 ]; then
      printf '{"ok":false,"error":"Backup file exceeds 512 KB limit"}\n'
      exit 1
    fi
    cat "$TARGET_FILE"
    ;;
  list-dirs-b64)
    DIR_B64="$2"
    TARGET_DIR="/sdcard"
    if [ -n "$DIR_B64" ]; then
      DECODED=$(printf '%s' "$DIR_B64" | decode_b64)
      [ -n "$DECODED" ] && TARGET_DIR="$DECODED"
    fi
    [ -d "$TARGET_DIR" ] || TARGET_DIR="/sdcard"
    for ITEM in "$TARGET_DIR"/*; do
      if [ -d "$ITEM" ]; then
        basename "$ITEM"
      fi
    done 2>/dev/null | sort
    ;;
  collect-debug-b64)
    DIR_B64="$2"
    DBG_MODE="$3"
    [ "$DBG_MODE" = "full" ] || DBG_MODE="fast"
    TARGET_DIR="/sdcard/Download"
    if [ -n "$DIR_B64" ]; then
      DECODED=$(printf '%s' "$DIR_B64" | decode_b64)
      [ -n "$DECODED" ] && TARGET_DIR="$DECODED"
    fi
    sh "$SCRIPT_DIR/collect_debug.sh" "$TARGET_DIR" "$DBG_MODE"
    ;;
  ping)
    shift
    sh "$SCRIPT_DIR/ping.sh" "$@"
    ;;
  speedtest-bg)
    nohup sh "$SCRIPT_DIR/speedtest.sh" >/dev/null 2>&1 &
    printf '{"status":"started"}\n'
    ;;
  speedtest)
    shift
    sh "$SCRIPT_DIR/speedtest.sh" "$@"
    ;;
  auto-failover)
    if [ ! -f "$PROFILES_FILE" ] || [ ! -s "$PROFILES_FILE" ]; then
      log_msg "Auto-failover skipped: no profiles.json found"
      printf '{"ok":false,"error":"No profiles found"}\n'
      exit 1
    fi

    CANDIDATES=$(awk '
      BEGIN { json = "" }
      { json = json $0 }
      END {
        activeId = ""
        if (match(json, /"activeId"[[:space:]]*:[[:space:]]*"[^"]+"/)) {
          s = substr(json, RSTART, RLENGTH)
          sub(/^[^:]*:[[:space:]]*"/, "", s)
          sub(/".*$/, "", s)
          activeId = s
        }

        n = split(json, parts, /"id"[[:space:]]*:[[:space:]]*"/)
        count = 0
        for (i = 2; i <= n; i++) {
          p = parts[i]
          id = substr(p, 1, index(p, "\"") - 1)
          if (id == "" || id == activeId) continue

          name = id
          if (match(p, /"name"[[:space:]]*:[[:space:]]*"[^"]+"/)) {
            nm = substr(p, RSTART, RLENGTH)
            sub(/^[^:]*:[[:space:]]*"/, "", nm)
            sub(/".*$/, "", nm)
            name = nm
          }

          ping = 900000
          if (match(p, /"pingMs"[[:space:]]*:[[:space:]]*-?[0-9]+/)) {
            pg = substr(p, RSTART, RLENGTH)
            sub(/^[^:]*:[[:space:]]*/, "", pg)
            pingVal = pg + 0
            if (pingVal > 0) ping = pingVal
            else if (pingVal == 0) ping = 900000
            else ping = 9999999
          }

          ids[count] = id
          names[count] = name
          pings[count] = ping
          count++
        }

        for (i = 0; i < count - 1; i++) {
          for (j = i + 1; j < count; j++) {
            if (pings[j] < pings[i]) {
              tI = ids[i]; ids[i] = ids[j]; ids[j] = tI
              tN = names[i]; names[i] = names[j]; names[j] = tN
              tP = pings[i]; pings[i] = pings[j]; pings[j] = tP
            }
          }
        }

        for (i = 0; i < count; i++) {
          print ids[i] "\t" pings[i] "\t" names[i]
        }
      }
    ' "$PROFILES_FILE" 2>/dev/null)

    if [ -z "$CANDIDATES" ]; then
      log_msg "Auto-failover: No alternate candidate profile found (only 1 profile configured)"
      printf '{"ok":false,"error":"No alternate candidate profile"}\n'
      exit 1
    fi

    FOUND=0
    OLD_IFS="$IFS"
    IFS='
'
    for LINE in $CANDIDATES; do
      IFS="$OLD_IFS"
      CAND_ID=$(printf '%s' "$LINE" | cut -f1)
      CAND_PING=$(printf '%s' "$LINE" | cut -f2)
      CAND_NAME=$(printf '%s' "$LINE" | cut -f3-)

      [ -n "$CAND_ID" ] || continue

      TMP_CAND_CFG="$DATA_DIR/cand.$$.tmp.json"
      if [ -s "$PROFILES_DIR/$CAND_ID.json" ]; then
        cp -f "$PROFILES_DIR/$CAND_ID.json" "$TMP_CAND_CFG"
      else
        awk -v target_id="$CAND_ID" '
          { json = json $0 }
          END {
            idx = index(json, "\"id\":\"" target_id "\"")
            if (idx == 0) {
              match(json, "\"id\"[[:space:]]*:[[:space:]]*\"" target_id "\"")
              idx = RSTART
            }
            if (idx == 0) exit 1
            cfg_idx = index(substr(json, idx), "\"config\"")
            if (cfg_idx == 0) exit 1
            start_pos = idx + cfg_idx - 1
            brace_start = index(substr(json, start_pos), "{")
            if (brace_start == 0) exit 1
            cfg_start = start_pos + brace_start - 1
            depth = 0
            len = length(json)
            for (i = cfg_start; i <= len; i++) {
              c = substr(json, i, 1)
              if (c == "{") depth++
              else if (c == "}") {
                depth--
                if (depth == 0) {
                  print substr(json, cfg_start, i - cfg_start + 1)
                  exit 0
                }
              }
            }
            exit 1
          }
        ' "$PROFILES_FILE" > "$TMP_CAND_CFG" 2>/dev/null
      fi

      if [ -s "$TMP_CAND_CFG" ] && "$XRAY_BIN" run -test -format json -c "$TMP_CAND_CFG" >/dev/null 2>&1; then
        mv "$TMP_CAND_CFG" "$CONFIG_FILE"
        CUR_SIG=$(stat -c '%s_%Y' "$CONFIG_FILE" 2>/dev/null || wc -c < "$CONFIG_FILE" 2>/dev/null | tr -d '[:space:]')
        [ -n "$CUR_SIG" ] && printf '%s' "$CUR_SIG" > "$CONFIG_VALID_STAMP"
        sed -i -E 's/"activeId"[[:space:]]*:[[:space:]]*("[^"]*"|null)/"activeId":"'"$CAND_ID"'"/g' "$PROFILES_FILE" 2>/dev/null
        rm -f "$RUNTIME_DNS_FILE" "$RUNTIME_CFG"
        FOUND=1
        log_msg "Auto-failover switched active profile to '$CAND_NAME' ($CAND_ID)"
        sh "$SCRIPT_DIR/netmodsu.sh" reload-xray >/dev/null 2>&1
        sh "$SCRIPT_DIR/net_watcher.sh" --once >/dev/null 2>&1
        printf '{"ok":true,"switched_to":"%s","id":"%s"}\n' "$CAND_NAME" "$CAND_ID"
        break
      else
        rm -f "$TMP_CAND_CFG"
        log_msg "Auto-failover: candidate '$CAND_NAME' ($CAND_ID) failed config test, trying next..."
      fi
    done
    IFS="$OLD_IFS"

    if [ "$FOUND" = "1" ]; then
      exit 0
    else
      log_msg "Auto-failover: all alternate candidate profiles failed test"
      printf '{"ok":false,"error":"All candidate profiles failed"}\n'
      exit 1
    fi
    ;;
  hotspot-clients)
    emit_hotspot_clients_json
    ;;
  *)
    echo "Usage: $0 {start|stop|restart|reload-xray|sync|status|stats|set-state|auto-failover|hotspot-clients|ping|speedtest|speedtest-bg|save-speedtest-history-b64|export-backup-b64|list-backups-b64|read-backup-b64|collect-debug-b64|list-dirs-b64|logs|clear-logs}"
    exit 1
    ;;
esac
