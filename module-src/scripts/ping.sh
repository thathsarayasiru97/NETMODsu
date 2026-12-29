#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

PING_URL=$(json_get "$SETTINGS_FILE" "ping_url" "https://cp.cloudflare.com/generate_204")
TEST_PORT=10808
TEMP_PID=""
TEMP_CFG=""
WITH_IP="false"

for ARG in "$@"; do
  case "$ARG" in
    --with-ip)
      WITH_IP="true"
      ;;
    --profile=*)
      PROF_ID="${ARG#--profile=}"
      if [ "$PROF_ID" != "active" ] && [ -f "$PROFILES_DIR/$PROF_ID.json" ]; then
        TEST_PORT=10899
        TEMP_CFG="$DATA_DIR/.tmp_ping_cfg.$$.json"
        sed 's/"port":[[:space:]]*10808/"port": 10899/g; s/"port":[[:space:]]*12345/"port": 12399/g' "$PROFILES_DIR/$PROF_ID.json" > "$TEMP_CFG"
        "$XRAY_BIN" run -format json -c "$TEMP_CFG" >/dev/null 2>&1 &
        TEMP_PID=$!
        sleep 1
      fi
      ;;
  esac
done

cleanup() {
  if [ -n "$TEMP_PID" ]; then
    kill "$TEMP_PID" 2>/dev/null
    wait "$TEMP_PID" 2>/dev/null
  fi
  [ -n "$TEMP_CFG" ] && rm -f "$TEMP_CFG"
}
trap cleanup EXIT

if [ "$TEST_PORT" = "10808" ] && ! is_proc_running "$XRAY_PID" "xray"; then
  printf '{"ok":false,"error":"Xray daemon is not running"}\n'
  exit 1
fi

if ! is_config_ready && [ "$TEST_PORT" = "10808" ]; then
  printf '{"ok":false,"error":"No VLESS profile configured yet"}\n'
  exit 1
fi

ERR_FILE="$DATA_DIR/.ping_err.$$"
RES=$("$CURL_BIN" --socks5-hostname "127.0.0.1:$TEST_PORT" \
  -sS -o /dev/null --connect-timeout 5 --max-time 8 \
  -w "%{http_code} %{time_connect} %{time_starttransfer} %{time_total}" \
  "$PING_URL" 2>"$ERR_FILE")
CURL_EC=$?
CURL_ERR=$(tr '\n\r' '  ' < "$ERR_FILE" 2>/dev/null | sed 's/"/\\"/g' | cut -c 1-140)
rm -f "$ERR_FILE"

CODE=$(printf '%s' "$RES" | awk '{print $1}')
CONNECT_MS=$(printf '%s' "$RES" | awk '{printf "%d", ($2 * 1000) + 0.5}')
TTFB_MS=$(printf '%s' "$RES" | awk '{printf "%d", ($3 * 1000) + 0.5}')
TOTAL_MS=$(printf '%s' "$RES" | awk '{printf "%d", ($4 * 1000) + 0.5}')

if [ "$CURL_EC" -ne 0 ] || [ -z "$CODE" ] || [ "$CODE" = "000" ]; then
  MSG="curl($CURL_EC): ${CURL_ERR:-Connection timed out or handshake failed}"
  printf '{"ok":false,"error":"%s","http_code":%s,"curl_exit":%s}\n' "$MSG" "${CODE:-0}" "$CURL_EC"
  exit 1
fi

EXIT_IP=""
COLO=""
if [ "$WITH_IP" = "true" ]; then
  TRACE=$("$CURL_BIN" --socks5-hostname "127.0.0.1:$TEST_PORT" -s --connect-timeout 4 --max-time 5 "https://cloudflare.com/cdn-cgi/trace" 2>/dev/null)
  EXIT_IP=$(printf '%s\n' "$TRACE" | awk -F= '$1=="ip"{print $2; exit}' | tr -d '\r')
  COLO=$(printf '%s\n' "$TRACE" | awk -F= '$1=="colo"{print $2; exit}' | tr -d '\r')
fi

printf '{"ok":true,"latency_ms":%s,"connect_ms":%s,"ttfb_ms":%s,"http_code":%s,"exit_ip":"%s","colo":"%s"}\n' \
  "$TTFB_MS" "$CONNECT_MS" "$TOTAL_MS" "$CODE" "$EXIT_IP" "$COLO"
