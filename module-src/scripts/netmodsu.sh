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
  for PDIR in /proc/[0-9]*; do
    PID="${PDIR#/proc/}"
    [ "$PID" = "$$" ] || [ "$PID" = "$PPID" ] && continue
    [ -n "$KEEP_PID" ] && [ "$PID" = "$KEEP_PID" ] && continue
    [ -r "$PDIR/cmdline" ] || continue
    CMD=$(tr '\0' ' ' < "$PDIR/cmdline" 2>/dev/null)
    case "$CMD" in
      *"/modules/netmodsu/bin/xray"*)
        kill "$PID" 2>/dev/null
        FOUND=1
        ;;
    esac
  done
  if [ "$FOUND" = "1" ]; then
    sleep 1
    for PDIR in /proc/[0-9]*; do
      PID="${PDIR#/proc/}"
      [ "$PID" = "$$" ] || [ "$PID" = "$PPID" ] && continue
      [ -n "$KEEP_PID" ] && [ "$PID" = "$KEEP_PID" ] && continue
      [ -r "$PDIR/cmdline" ] || continue
      CMD=$(tr '\0' ' ' < "$PDIR/cmdline" 2>/dev/null)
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
  # Build runtime_config.json with active carrier DNS for VLESS host bootstrap
  CFG_TO_RUN=$(build_runtime_config)
  CUR_DNS=$(get_carrier_dns)
  # Keep xray.log bounded and mark fresh starts clearly
  if [ -f "$XRAY_LOG" ] && [ "$(wc -l < "$XRAY_LOG" 2>/dev/null || echo 0)" -gt 300 ]; then
    tail -n 100 "$XRAY_LOG" > "$XRAY_LOG.tmp" && mv "$XRAY_LOG.tmp" "$XRAY_LOG"
  fi
  printf '=== NETMODsu starting Xray (%s) cfg=%s dns=%s ===\n' "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo boot)" "$CFG_TO_RUN" "${CUR_DNS:-none}" >> "$XRAY_LOG"
  nohup "$XRAY_BIN" run -format json -c "$CFG_TO_RUN" >/dev/null 2>>"$XRAY_LOG" &
  echo $! > "$XRAY_PID"
  sleep 1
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
  if is_proc_running "$XRAY_PID" "xray"; then
    PID=$(cat "$XRAY_PID")
    kill "$PID" 2>/dev/null
    sleep 1
    kill -9 "$PID" 2>/dev/null
    log_msg "Xray stopped"
  fi
  kill_proc_match "/modules/netmodsu/bin/xray"
  rm -f "$XRAY_PID"
}

start_watcher() {
  if is_proc_running "$WATCHER_PID" "net_watcher.sh"; then
    return 0
  fi
  rm -f "$WATCHER_PID"
  nohup sh "$SCRIPT_DIR/net_watcher.sh" >/dev/null 2>&1 &
  sleep 1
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
    sh "$SCRIPT_DIR/net_watcher.sh" --once
    cat "$RUNTIME_FILE" 2>/dev/null || printf '{"active":false,"enabled":false,"mode":"mobile_only","network":"none","iface":"none","xray_running":false,"config_ready":false}\n'
    ;;
  set-state)
    VAL="$2"
    [ "$VAL" = "1" ] || VAL="0"
    echo "$VAL" > "$STATE_FILE"
    sh "$SCRIPT_DIR/netmodsu.sh" sync >/dev/null 2>&1
    cat "$RUNTIME_FILE"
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
      rm -f "$RUNTIME_DNS_FILE" "$RUNTIME_CFG"
      log_msg "Updated Xray config.json"
      sh "$SCRIPT_DIR/netmodsu.sh" restart >/dev/null 2>&1
      printf '{"ok":true}\n'
    else
      ERR=$("$XRAY_BIN" run -test -format json -c "$TMP_CFG" 2>&1 | tail -n 3 | tr '\n' ' ' | sed 's/"/\\"/g')
      rm -f "$TMP_CFG"
      printf '{"ok":false,"error":"%s"}\n' "$ERR"
      exit 1
    fi
    ;;
  save-settings-b64)
    B64="$2"
    TMP_SET="$DATA_DIR/settings.$$.tmp.json"
    if [ -n "$B64" ] && printf '%s' "$B64" | decode_b64 > "$TMP_SET" && [ -s "$TMP_SET" ]; then
      mv "$TMP_SET" "$SETTINGS_FILE"
      log_msg "Updated settings.json"
      sh "$SCRIPT_DIR/netmodsu.sh" sync >/dev/null 2>&1
      cat "$SETTINGS_FILE"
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
      IPT_STATS=$(iptables -t mangle -L VLESS_PRE -v -x -n 2>/dev/null | awk '
        /TPROXY/ {
          b = $2 + 0;
          if ($4 == "tcp" || $4 == "6") tcp += b;
          else if ($4 == "udp" || $4 == "17") udp += b;
          tot += b;
        }
        END { printf "%d %d %d", tot + 0, tcp + 0, udp + 0 }
      ')
      TPROXY_BYTES=$(printf '%s' "$IPT_STATS" | awk '{print $1}')
      TPROXY_TCP_BYTES=$(printf '%s' "$IPT_STATS" | awk '{print $2}')
      TPROXY_UDP_BYTES=$(printf '%s' "$IPT_STATS" | awk '{print $3}')
    fi
    printf '{"ok":true,"xray_pid":%s,"uptime_sec":%s,"rss_kb":%s,"sockets":%s,"tproxy_bytes":%s,"tproxy_tcp_bytes":%s,"tproxy_udp_bytes":%s}\n' \
      "${XPID:-0}" "${UPTIME_SEC:-0}" "${RSS_KB:-0}" "${SOCKETS:-0}" "${TPROXY_BYTES:-0}" "${TPROXY_TCP_BYTES:-0}" "${TPROXY_UDP_BYTES:-0}"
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
  *)
    echo "Usage: $0 {start|stop|restart|reload-xray|sync|status|stats|set-state|ping|speedtest|speedtest-bg|save-speedtest-history-b64|export-backup-b64|list-backups-b64|read-backup-b64|collect-debug-b64|list-dirs-b64|logs|clear-logs}"
    exit 1
    ;;
esac
