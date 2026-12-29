#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

LAST_DECISION=""
LAST_DNS_ATTEMPT=""

write_runtime() {
  ACTIVE="$1"
  ENABLED="$2"
  MODE="$3"
  NET_TYPE="$4"
  IFACE="$5"
  XRAY_UP="$6"
  CFG_OK="$7"
  TS="$(date '+%s' 2>/dev/null || echo 0)"
  printf '{"active":%s,"enabled":%s,"mode":"%s","network":"%s","iface":"%s","xray_running":%s,"config_ready":%s,"updated_at":%s}\n' \
    "$ACTIVE" "$ENABLED" "$MODE" "$NET_TYPE" "$IFACE" "$XRAY_UP" "$CFG_OK" "$TS" > "$RUNTIME_FILE.tmp" && mv "$RUNTIME_FILE.tmp" "$RUNTIME_FILE"
}

sync_state() {
  ENABLED=$(get_enabled_state)
  MODE=$(json_get "$SETTINGS_FILE" "mode" "mobile_only")
  NET_INFO=$(get_network_info)
  NET_TYPE=$(printf '%s' "$NET_INFO" | awk '{print $1}')
  IFACE=$(printf '%s' "$NET_INFO" | awk '{print $2}')

  XRAY_UP="false"
  is_proc_running "$XRAY_PID" "xray" && XRAY_UP="true"

  CFG_OK="false"
  is_config_ready && CFG_OK="true"

  SHOULD_PROXY="false"
  if [ "$ENABLED" = "1" ] && [ "$XRAY_UP" = "true" ] && [ "$CFG_OK" = "true" ]; then
    if [ "$MODE" = "always" ]; then
      SHOULD_PROXY="true"
    elif [ "$MODE" = "mobile_only" ] && [ "$NET_TYPE" = "mobile" ]; then
      SHOULD_PROXY="true"
    fi
  fi

  DEV_IP=""
  if [ -n "$IFACE" ] && [ "$IFACE" != "none" ]; then
    DEV_IP=$(ip -4 addr show dev "$IFACE" 2>/dev/null | awk '/inet /{sub(/\/.*/, "", $2); print $2; exit}')
  fi
  CUR_KEY="${SHOULD_PROXY}_${NET_TYPE}_${MODE}_${ENABLED}_${DEV_IP}"
  if [ "$SHOULD_PROXY" = "true" ]; then
    CUR_DNS=$(get_carrier_dns)
    OLD_DNS=$(cat "$RUNTIME_DNS_FILE" 2>/dev/null)
    if [ -n "$CUR_DNS" ] && [ "$CUR_DNS" != "$OLD_DNS" ] && [ "$CUR_DNS" != "$LAST_DNS_ATTEMPT" ]; then
      LAST_DNS_ATTEMPT="$CUR_DNS"
      log_msg "Carrier DNS updated (${OLD_DNS:-none} -> $CUR_DNS); reloading Xray"
      sh "$SCRIPT_DIR/netmodsu.sh" reload-xray >/dev/null 2>&1
      is_proc_running "$XRAY_PID" "xray" && XRAY_UP="true" || XRAY_UP="false"
    fi
    if [ ! -f "$DATA_DIR/tproxy.active" ] || [ "$CUR_KEY" != "$LAST_DECISION" ]; then
      if sh "$SCRIPT_DIR/tproxy.sh" apply; then
        ACTIVE="true"
      else
        ACTIVE="false"
      fi
    else
      ACTIVE="true"
    fi
  else
    if [ -f "$DATA_DIR/tproxy.active" ] || [ "$CUR_KEY" != "$LAST_DECISION" ]; then
      sh "$SCRIPT_DIR/tproxy.sh" clear >/dev/null 2>&1
      [ "$CUR_KEY" != "$LAST_DECISION" ] && log_msg "Bypassing proxy (enabled=$ENABLED mode=$MODE net=$NET_TYPE iface=$IFACE)"
    fi
    ACTIVE="false"
  fi

  LAST_DECISION="$CUR_KEY"
  [ "$ENABLED" = "1" ] && EN_BOOL="true" || EN_BOOL="false"
  write_runtime "$ACTIVE" "$EN_BOOL" "$MODE" "$NET_TYPE" "$IFACE" "$XRAY_UP" "$CFG_OK"
}

if [ "$1" = "--once" ]; then
  sync_state
  exit 0
fi

echo $$ > "$WATCHER_PID"
trap 'rm -f "$WATCHER_PID"; exit 0' INT TERM

log_msg "Network watcher started (PID $$)"
sync_state

# Event-driven route monitor (zero CPU when idle); restarts cleanly if interrupted
while true; do
  ip monitor route 2>/dev/null | while IFS= read -r _; do
    sleep 1
    sync_state
  done
  sleep 3
  sync_state
done
