#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

start_xray() {
  if is_proc_running "$XRAY_PID" "xray"; then
    return 0
  fi
  rm -f "$XRAY_PID"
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
    stop_watcher
    start_xray
    start_watcher
    sh "$SCRIPT_DIR/net_watcher.sh" --once
    ;;
  stop)
    stop_watcher
    sh "$SCRIPT_DIR/tproxy.sh" clear >/dev/null 2>&1
    stop_xray
    sh "$SCRIPT_DIR/net_watcher.sh" --once
    ;;
  restart)
    stop_watcher
    sh "$SCRIPT_DIR/tproxy.sh" clear >/dev/null 2>&1
    stop_xray
    start_xray
    start_watcher
    sh "$SCRIPT_DIR/net_watcher.sh" --once
    ;;
  reload-xray)
    # Reloads Xray & TPROXY without stopping net_watcher.sh
    sh "$SCRIPT_DIR/tproxy.sh" clear >/dev/null 2>&1
    stop_xray
    start_xray
    sh "$SCRIPT_DIR/tproxy.sh" apply >/dev/null 2>&1
    ;;
  sync)
    if ! is_proc_running "$XRAY_PID" "xray" && is_config_ready; then
      start_xray
    fi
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
  logs)
    echo "=== Module Log ==="
    tail -n 60 "$LOG_FILE" 2>/dev/null || echo "(empty)"
    echo ""
    echo "=== Xray Log ==="
    tail -n 60 "$XRAY_LOG" 2>/dev/null || echo "(empty)"
    ;;
  clear-logs)
    : > "$LOG_FILE"
    : > "$XRAY_LOG"
    printf '{"ok":true}\n'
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
    TARGET_DIR="/sdcard/Download"
    if [ -n "$DIR_B64" ]; then
      DECODED=$(printf '%s' "$DIR_B64" | decode_b64)
      [ -n "$DECODED" ] && TARGET_DIR="$DECODED"
    fi
    sh "$SCRIPT_DIR/collect_debug.sh" "$TARGET_DIR"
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
    echo "Usage: $0 {start|stop|restart|sync|status|set-state|ping|speedtest|speedtest-bg|collect-debug-b64|list-dirs-b64|logs}"
    exit 1
    ;;
esac
