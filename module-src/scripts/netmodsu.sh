#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"
. "$SCRIPT_DIR/tproxy.sh"

start_xray() {
  if is_pid_running "$XRAY_PID"; then
    return 0
  fi
  if [ ! -x "$XRAY_BIN" ]; then
    log_msg "ERROR: Xray binary missing at $XRAY_BIN"
    return 1
  fi
  if ! is_config_ready; then
    log_msg "Xray config not yet configured; waiting for user profile"
    return 0
  fi
  nohup "$XRAY_BIN" run -c "$CONFIG_FILE" >/dev/null 2>>"$XRAY_LOG" &
  echo $! > "$XRAY_PID"
  sleep 1
  if is_pid_running "$XRAY_PID"; then
    log_msg "Xray started (PID $(cat "$XRAY_PID"))"
    return 0
  else
    log_msg "ERROR: Xray failed to start. Check xray.log"
    rm -f "$XRAY_PID"
    return 1
  fi
}

stop_xray() {
  if is_pid_running "$XRAY_PID"; then
    PID=$(cat "$XRAY_PID")
    kill "$PID" 2>/dev/null
    sleep 1
    kill -9 "$PID" 2>/dev/null
    rm -f "$XRAY_PID"
    log_msg "Xray stopped"
  fi
}

start_watcher() {
  if is_pid_running "$WATCHER_PID"; then
    return 0
  fi
  nohup sh "$SCRIPT_DIR/net_watcher.sh" >/dev/null 2>&1 &
  sleep 1
}

stop_watcher() {
  if is_pid_running "$WATCHER_PID"; then
    WPID=$(cat "$WATCHER_PID")
    pkill -P "$WPID" 2>/dev/null
    kill "$WPID" 2>/dev/null
    rm -f "$WATCHER_PID"
  fi
}

case "$1" in
  start)
    start_xray
    start_watcher
    sh "$SCRIPT_DIR/net_watcher.sh" --once
    ;;
  stop)
    clear_tproxy
    stop_watcher
    stop_xray
    sh "$SCRIPT_DIR/net_watcher.sh" --once
    ;;
  restart)
    clear_tproxy
    stop_xray
    start_xray
    start_watcher
    sh "$SCRIPT_DIR/net_watcher.sh" --once
    ;;
  sync)
    if ! is_pid_running "$XRAY_PID" && is_config_ready; then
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
    printf '%s' "$B64" | base64 -d > "$CONFIG_FILE.tmp" 2>/dev/null
    if "$XRAY_BIN" run -test -c "$CONFIG_FILE.tmp" >/dev/null 2>&1; then
      mv "$CONFIG_FILE.tmp" "$CONFIG_FILE"
      log_msg "Updated Xray config.json"
      sh "$SCRIPT_DIR/netmodsu.sh" restart >/dev/null 2>&1
      printf '{"ok":true}\n'
    else
      ERR=$("$XRAY_BIN" run -test -c "$CONFIG_FILE.tmp" 2>&1 | tail -n 3 | tr '\n' ' ' | sed 's/"/\\"/g')
      rm -f "$CONFIG_FILE.tmp"
      printf '{"ok":false,"error":"%s"}\n' "$ERR"
      exit 1
    fi
    ;;
  save-settings-b64)
    B64="$2"
    printf '%s' "$B64" | base64 -d > "$SETTINGS_FILE.tmp" 2>/dev/null && mv "$SETTINGS_FILE.tmp" "$SETTINGS_FILE"
    log_msg "Updated settings.json"
    sh "$SCRIPT_DIR/netmodsu.sh" sync >/dev/null 2>&1
    cat "$SETTINGS_FILE"
    ;;
  save-profiles-b64)
    B64="$2"
    printf '%s' "$B64" | base64 -d > "$PROFILES_FILE.tmp" 2>/dev/null && mv "$PROFILES_FILE.tmp" "$PROFILES_FILE"
    printf '{"ok":true}\n'
    ;;
  save-profile-cfg-b64)
    PROF_ID=$(printf '%s' "$2" | tr -cd 'a-zA-Z0-9_-')
    B64="$3"
    [ -n "$PROF_ID" ] && printf '%s' "$B64" | base64 -d > "$PROFILES_DIR/$PROF_ID.json" 2>/dev/null
    printf '{"ok":true}\n'
    ;;
  save-bypass-b64)
    B64="$2"
    printf '%s' "$B64" | base64 -d > "$BYPASS_FILE.tmp" 2>/dev/null && mv "$BYPASS_FILE.tmp" "$BYPASS_FILE"
    log_msg "Updated per-app bypass UIDs"
    sh "$SCRIPT_DIR/netmodsu.sh" sync >/dev/null 2>&1
    printf '{"ok":true}\n'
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
    echo "Usage: $0 {start|stop|restart|sync|status|set-state|ping|speedtest|speedtest-bg|logs}"
    exit 1
    ;;
esac
