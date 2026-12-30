#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

LAST_DECISION=""
LAST_DNS_ATTEMPT=""
LAST_DNS_IFACE=""
LAST_DNS_CHECK_TS=0
LAST_SYNC_TS=0
LAST_HEALTH_TS=0
LAST_HEAL_TS=0
HEALTH_FAILS=0
HEALTH_INTERVAL=90
HEAL_COOLDOWN=120
XRAY_LOG_MAX_BYTES=524288
if [ "$TARGET_VARIANT" = "x86_64" ]; then
  HEALTH_INTERVAL=60
  XRAY_LOG_MAX_BYTES=2097152
fi

write_runtime() {
  ACTIVE="$1"
  ENABLED="$2"
  MODE="$3"
  NET_TYPE="$4"
  IFACE="$5"
  XRAY_UP="$6"
  CFG_OK="$7"
  TS="$(date '+%s' 2>/dev/null || echo 0)"
  printf '{"active":%s,"enabled":%s,"mode":"%s","network":"%s","iface":"%s","xray_running":%s,"config_ready":%s,"variant":"%s","updated_at":%s}\n' \
    "$ACTIVE" "$ENABLED" "$MODE" "$NET_TYPE" "$IFACE" "$XRAY_UP" "$CFG_OK" "$TARGET_VARIANT" "$TS" > "$RUNTIME_FILE.tmp" && mv "$RUNTIME_FILE.tmp" "$RUNTIME_FILE"
}

trim_xray_log_if_large() {
  [ -f "$XRAY_LOG" ] || return 0
  XLOG_BYTES=$(wc -c < "$XRAY_LOG" 2>/dev/null | tr -d '[:space:]')
  if [ "${XLOG_BYTES:-0}" -gt "$XRAY_LOG_MAX_BYTES" ]; then
    tail -n 150 "$XRAY_LOG" > "$XRAY_LOG.tmp" && mv "$XRAY_LOG.tmp" "$XRAY_LOG"
    log_msg "Trimmed oversized xray.log (${XLOG_BYTES} bytes)"
  fi
}

run_health_check() {
  HC_ENABLED=$(json_get "$SETTINGS_FILE" "health_check" "true")
  [ "$HC_ENABLED" = "false" ] || [ "$HC_ENABLED" = "0" ] && { HEALTH_FAILS=0; return 0; }
  [ -x "$CURL_BIN" ] || return 0
  NOW_HC=$(date '+%s' 2>/dev/null || echo 0)
  if [ "$NOW_HC" -gt 0 ] && [ "$LAST_HEALTH_TS" -gt 0 ] && [ $((NOW_HC - LAST_HEALTH_TS)) -lt $((HEALTH_INTERVAL - 5)) ]; then
    return 0
  fi
  LAST_HEALTH_TS="$NOW_HC"

  trim_xray_log_if_large

  PING_URL=$(json_get "$SETTINGS_FILE" "ping_url" "https://cp.cloudflare.com/generate_204")
  CODE=$("$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -s -o /dev/null --connect-timeout 5 --max-time 7 -w "%{http_code}" "$PING_URL" 2>/dev/null)
  if [ "$CODE" = "204" ] || [ "$CODE" = "200" ] || [ "$CODE" = "301" ] || [ "$CODE" = "302" ]; then
    HEALTH_FAILS=0
    return 0
  fi

  HEALTH_FAILS=$((HEALTH_FAILS + 1))
  log_msg "Health probe failed (${HEALTH_FAILS}/3, http=${CODE:-000})"

  if [ "$HEALTH_FAILS" -ge 3 ]; then
    if [ "$LAST_HEAL_TS" -eq 0 ] || [ $((NOW_HC - LAST_HEAL_TS)) -ge "$HEAL_COOLDOWN" ]; then
      LAST_HEAL_TS="$NOW_HC"
      HEALTH_FAILS=0
      AUTO_FO=$(json_get "$SETTINGS_FILE" "auto_failover" "true")
      if [ "$AUTO_FO" = "true" ] || [ "$AUTO_FO" = "1" ]; then
        log_msg "Tunnel stalled (3 probe failures); attempting smart auto-failover"
        if sh "$SCRIPT_DIR/netmodsu.sh" auto-failover; then
          log_msg "Smart auto-failover succeeded"
        else
          log_msg "Auto-failover fallback: reloading current Xray node"
          sh "$SCRIPT_DIR/netmodsu.sh" reload-xray >/dev/null 2>&1
        fi
      else
        log_msg "Tunnel stalled; auto-reloading Xray"
        sh "$SCRIPT_DIR/netmodsu.sh" reload-xray >/dev/null 2>&1
      fi
    fi
  fi
}

sync_state() {
  FORCE_DNS="${1:-0}"
  ENABLED=$(get_enabled_state)
  if [ "$TARGET_VARIANT" = "x86_64" ]; then
    MODE="always"
  else
    MODE=$(json_get "$SETTINGS_FILE" "mode" "mobile_only")
  fi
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
  HS_KEY=""
  if [ "$(json_get "$SETTINGS_FILE" "hotspot_proxy" "false")" = "true" ]; then
    HS_KEY=$(ip -4 route show proto kernel scope link 2>/dev/null | awk '{print $1}' | sort | tr '\n' ',')
  fi
  CUR_KEY="${SHOULD_PROXY}_${NET_TYPE}_${MODE}_${ENABLED}_${DEV_IP}_${HS_KEY}"
  if [ "$CUR_KEY" != "$LAST_DECISION" ]; then
    HEALTH_FAILS=0
  fi

  if [ "$SHOULD_PROXY" = "true" ]; then
    NOW_DNS=$(date '+%s' 2>/dev/null || echo 0)
    OLD_DNS=$(cat "$RUNTIME_DNS_FILE" 2>/dev/null)
    RUN_DNS_CHECK=0
    if [ "$FORCE_DNS" = "1" ] || [ -z "$OLD_DNS" ]; then
      RUN_DNS_CHECK=1
    elif [ "${IS_ONCE:-0}" = "1" ]; then
      SAVED_IFACE=$(json_get "$RUNTIME_FILE" "iface" "")
      [ "$IFACE" != "$SAVED_IFACE" ] && RUN_DNS_CHECK=1
    elif [ "$IFACE" != "$LAST_DNS_IFACE" ] || [ $((NOW_DNS - LAST_DNS_CHECK_TS)) -ge 60 ]; then
      RUN_DNS_CHECK=1
    fi
    if [ "$RUN_DNS_CHECK" = "1" ]; then
      LAST_DNS_IFACE="$IFACE"
      LAST_DNS_CHECK_TS="$NOW_DNS"
      CUR_DNS=$(get_carrier_dns "$IFACE")
      if [ -n "$CUR_DNS" ] && [ "$CUR_DNS" != "$OLD_DNS" ] && [ "$CUR_DNS" != "$LAST_DNS_ATTEMPT" ]; then
        LAST_DNS_ATTEMPT="$CUR_DNS"
        log_msg "Carrier DNS updated (${OLD_DNS:-none} -> $CUR_DNS); reloading Xray"
        sh "$SCRIPT_DIR/netmodsu.sh" reload-xray >/dev/null 2>&1
        is_proc_running "$XRAY_PID" "xray" && XRAY_UP="true" || XRAY_UP="false"
      fi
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
    LAST_DNS_IFACE=""
    HEALTH_FAILS=0
    if [ -f "$DATA_DIR/tproxy.active" ] || [ "$CUR_KEY" != "$LAST_DECISION" ]; then
      sh "$SCRIPT_DIR/tproxy.sh" clear >/dev/null 2>&1
      [ "$CUR_KEY" != "$LAST_DECISION" ] && log_msg "Bypassing proxy (enabled=$ENABLED mode=$MODE net=$NET_TYPE iface=$IFACE)"
    fi
    ACTIVE="false"
  fi

  LAST_DECISION="$CUR_KEY"
  LAST_SYNC_TS=$(date '+%s' 2>/dev/null || echo 0)
  [ "$ENABLED" = "1" ] && EN_BOOL="true" || EN_BOOL="false"
  write_runtime "$ACTIVE" "$EN_BOOL" "$MODE" "$NET_TYPE" "$IFACE" "$XRAY_UP" "$CFG_OK"
}

if [ "$1" = "--once" ]; then
  IS_ONCE=1
  if [ "$2" = "--force-dns" ]; then
    sync_state 1
  else
    sync_state 0
  fi
  exit 0
fi

echo $$ > "$WATCHER_PID"
trap 'rm -f "$WATCHER_PID"; exit 0' INT TERM

log_msg "Network watcher started (PID $$)"
sync_state 1

# Detect read -t support for zero-churn event debouncing & timed health checks
HAS_READ_TIMEOUT=0
if echo x | read -t 1 _ 2>/dev/null; then
  HAS_READ_TIMEOUT=1
fi

# Event-driven route monitor (zero CPU when idle); debounces route bursts and runs periodic health check
while true; do
  if [ "$HAS_READ_TIMEOUT" = "1" ]; then
    ip monitor route 2>/dev/null | while true; do
      T0=$(date '+%s' 2>/dev/null || echo 0)
      if IFS= read -t "$HEALTH_INTERVAL" -r _; then
        # Drain rapid route-change bursts until 1s of quiet so dumpsys/tproxy only run once
        while IFS= read -t 1 -r _; do :; done
        sync_state 0
      else
        RC=$?
        T1=$(date '+%s' 2>/dev/null || echo 0)
        # On EOF (pipe closed / ip monitor exited), break so outer loop sleeps 3s and restarts it
        if [ "$RC" -le 128 ] && [ "$T0" -gt 0 ] && [ "$T1" -gt 0 ] && [ $((T1 - T0)) -lt $((HEALTH_INTERVAL - 2)) ]; then
          break
        fi
        # Periodic idle wakeup (every 90s): verify tunnel health only when active
        if [ -f "$DATA_DIR/tproxy.active" ] && is_proc_running "$XRAY_PID" "xray"; then
          run_health_check
        else
          trim_xray_log_if_large
        fi
      fi
    done
  else
    ip monitor route 2>/dev/null | while IFS= read -r _; do
      NOW_R=$(date '+%s' 2>/dev/null || echo 0)
      if [ "$LAST_SYNC_TS" -gt 0 ] && [ $((NOW_R - LAST_SYNC_TS)) -lt 2 ]; then
        continue
      fi
      sleep 1
      sync_state 0
    done
  fi
  sleep 3
  sync_state 0
done
