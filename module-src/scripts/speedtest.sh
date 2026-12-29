#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

write_speed() {
  printf '%s\n' "$1" > "$SPEEDTEST_FILE.tmp" && mv "$SPEEDTEST_FILE.tmp" "$SPEEDTEST_FILE"
}

if [ "$1" = "--status" ]; then
  if [ -f "$SPEEDTEST_FILE" ]; then
    cat "$SPEEDTEST_FILE"
  else
    printf '{"status":"idle"}\n'
  fi
  exit 0
fi

if ! is_pid_running "$XRAY_PID" || ! is_config_ready; then
  write_speed '{"status":"error","error":"Xray is not running or VLESS profile is not configured"}'
  cat "$SPEEDTEST_FILE"
  exit 1
fi

# Prevent duplicate concurrent speedtests
if is_pid_running "$SPEEDTEST_PID"; then
  cat "$SPEEDTEST_FILE" 2>/dev/null || printf '{"status":"running"}\n'
  exit 0
fi

echo $$ > "$SPEEDTEST_PID"
UP_TMP="$DATA_DIR/.speedtest_upload.bin"
DL_ERR="$DATA_DIR/.speedtest_dl.err"
UL_ERR="$DATA_DIR/.speedtest_ul.err"
trap 'rm -f "$SPEEDTEST_PID" "$UP_TMP" "$DL_ERR" "$UL_ERR"' EXIT

json_escape() {
  printf '%s' "$1" | tr '\r\n\t' '   ' | sed 's/\\/\\\\/g; s/"/\\"/g' | cut -c1-180
}

PING_URL=$(json_get "$SETTINGS_FILE" "ping_url" "https://cp.cloudflare.com/generate_204")

# Phase 1: Latency & Jitter (3 probes)
write_speed '{"status":"running","phase":"ping","progress":15}'
P1=$("$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -s -o /dev/null --max-time 6 -w "%{time_starttransfer}" "$PING_URL" 2>/dev/null)
P2=$("$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -s -o /dev/null --max-time 6 -w "%{time_starttransfer}" "$PING_URL" 2>/dev/null)
P3=$("$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -s -o /dev/null --max-time 6 -w "%{time_starttransfer}" "$PING_URL" 2>/dev/null)

PING_STATS=$(awk -v a="${P1:-0}" -v b="${P2:-0}" -v c="${P3:-0}" 'BEGIN {
  n = 0; sum = 0;
  if (a > 0) { arr[++n] = a * 1000; sum += arr[n]; }
  if (b > 0) { arr[++n] = b * 1000; sum += arr[n]; }
  if (c > 0) { arr[++n] = c * 1000; sum += arr[n]; }
  if (n == 0) { print "0 0"; exit; }
  avg = sum / n;
  j = 0;
  for (i = 2; i <= n; i++) {
    d = arr[i] - arr[i-1];
    if (d < 0) d = -d;
    j += d;
  }
  jit = (n > 1) ? j / (n - 1) : 0;
  printf "%d %d", int(avg + 0.5), int(jit + 0.5);
}')
PING_MS=$(printf '%s' "$PING_STATS" | awk '{print $1}')
JITTER_MS=$(printf '%s' "$PING_STATS" | awk '{print $2}')

if [ "$PING_MS" = "0" ]; then
  write_speed '{"status":"error","error":"Tunnel unreachable during latency probe"}'
  exit 1
fi

# Phase 2: Download test with fallback endpoints & status/byte validation
write_speed "{\"status\":\"running\",\"phase\":\"download\",\"progress\":40,\"ping_ms\":$PING_MS,\"jitter_ms\":$JITTER_MS}"

DL_MBPS="0.00"
DL_BYTES=0
DL_CODE="000"
DL_URL_USED=""
DL_RC_USED=0
DL_ERR_MSG=""
BEST_BYTES=0
BEST_SPEED="0"
BEST_CODE="000"
BEST_URL=""
BEST_RC=0

run_dl_probe() {
  T_URL="$1"
  T_RANGE="$2"
  : > "$DL_ERR"
  if [ -n "$T_RANGE" ]; then
    T_RES=$("$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -L -sS -o /dev/null \
      --connect-timeout 8 --max-time 10 --range "$T_RANGE" \
      -w "%{http_code} %{speed_download} %{size_download}" "$T_URL" 2>"$DL_ERR")
  else
    T_RES=$("$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -L -sS -o /dev/null \
      --connect-timeout 8 --max-time 10 \
      -w "%{http_code} %{speed_download} %{size_download}" "$T_URL" 2>"$DL_ERR")
  fi
  T_RC=$?
  T_CODE=$(printf '%s' "$T_RES" | awk '{print ($1 != "" ? $1 : "000")}')
  T_SPD=$(printf '%s' "$T_RES" | awk '{printf "%.2f", ($2 + 0)}')
  T_BYTES=$(printf '%s' "$T_RES" | awk '{printf "%d", ($3 + 0)}')
  T_ERR=$(tr '\r\n' '  ' < "$DL_ERR" 2>/dev/null | sed 's/  */ /g; s/^ //; s/ $//')

  # Valid HTTP 200/206 response with real payload (curl 0=ok, 28=max-time reached mid-stream)
  if { [ "$T_RC" -eq 0 ] || [ "$T_RC" -eq 28 ]; } && { [ "$T_CODE" = "200" ] || [ "$T_CODE" = "206" ]; }; then
    if [ "${T_BYTES:-0}" -gt "${BEST_BYTES:-0}" ]; then
      BEST_BYTES="$T_BYTES"
      BEST_SPEED="$T_SPD"
      BEST_CODE="$T_CODE"
      BEST_URL="$T_URL"
      BEST_RC="$T_RC"
    fi
    if [ "${T_BYTES:-0}" -ge 100000 ]; then
      DL_BYTES="$T_BYTES"
      DL_MBPS=$(awk -v s="$T_SPD" 'BEGIN { printf "%.2f", (s * 8) / 1000000 }')
      DL_CODE="$T_CODE"
      DL_URL_USED="$T_URL"
      DL_RC_USED="$T_RC"
      DL_ERR_MSG=""
      return 0
    fi
  fi

  if [ -n "$DL_ERR_MSG" ]; then
    DL_ERR_MSG="${DL_ERR_MSG}; "
  fi
  DL_ERR_MSG="${DL_ERR_MSG}${T_CODE}/rc=${T_RC}/b=${T_BYTES}${T_ERR:+ (${T_ERR})}"
  return 1
}

if ! run_dl_probe "https://speed.cloudflare.com/__down?bytes=50000000" ""; then
  if ! run_dl_probe "https://proof.ovh.net/files/100Mb.dat" ""; then
    run_dl_probe "https://dl.google.com/android/repository/platform-tools-latest-linux.zip" "0-52428800" || true
  fi
fi

# If no endpoint reached 100KB, fall back to best valid 200/206 partial transfer
if [ "${DL_BYTES:-0}" -lt 100000 ] && [ "${BEST_BYTES:-0}" -gt 0 ]; then
  DL_BYTES="$BEST_BYTES"
  DL_MBPS=$(awk -v s="$BEST_SPEED" 'BEGIN { printf "%.2f", (s * 8) / 1000000 }')
  DL_CODE="$BEST_CODE"
  DL_URL_USED="$BEST_URL"
  DL_RC_USED="$BEST_RC"
fi

# Phase 3: Upload test (~8MB chunk, target ~5s burst)
write_speed "{\"status\":\"running\",\"phase\":\"upload\",\"progress\":72,\"ping_ms\":$PING_MS,\"jitter_ms\":$JITTER_MS,\"download_mbps\":$DL_MBPS}"
dd if=/dev/zero of="$UP_TMP" bs=65536 count=128 2>/dev/null
: > "$UL_ERR"
UL_RES=$("$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -L -sS -o /dev/null --connect-timeout 8 --max-time 7 \
  -w "%{http_code} %{speed_upload} %{size_upload}" \
  -X POST --data-binary "@$UP_TMP" \
  "https://speed.cloudflare.com/__up" 2>"$UL_ERR")
UL_RC=$?
UL_CODE=$(printf '%s' "$UL_RES" | awk '{print ($1 != "" ? $1 : "000")}')
UL_MBPS=$(printf '%s' "$UL_RES" | awk '{printf "%.2f", (($2 + 0) * 8) / 1000000}')
UL_BYTES=$(printf '%s' "$UL_RES" | awk '{printf "%d", ($3 + 0)}')

TRACE=$("$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -s --max-time 4 "https://cloudflare.com/cdn-cgi/trace" 2>/dev/null)
EXIT_IP=$(printf '%s\n' "$TRACE" | awk -F= '$1=="ip"{print $2; exit}' | tr -d '\r')
COLO=$(printf '%s\n' "$TRACE" | awk -F= '$1=="colo"{print $2; exit}' | tr -d '\r')
TS=$(date '+%s' 2>/dev/null || echo 0)

SAFE_DL_URL=$(json_escape "$DL_URL_USED")
SAFE_DL_ERR=$(json_escape "$DL_ERR_MSG")
DL_ERR_JSON=""
if [ -n "$SAFE_DL_ERR" ]; then
  DL_ERR_JSON=",\"dl_error\":\"$SAFE_DL_ERR\""
fi

write_speed "{\"status\":\"done\",\"phase\":\"done\",\"progress\":100,\"ping_ms\":$PING_MS,\"jitter_ms\":$JITTER_MS,\"download_mbps\":$DL_MBPS,\"upload_mbps\":$UL_MBPS,\"bytes_down\":${DL_BYTES:-0},\"bytes_up\":${UL_BYTES:-0},\"dl_http\":\"$DL_CODE\",\"dl_rc\":${DL_RC_USED:-0},\"dl_url\":\"$SAFE_DL_URL\",\"ul_http\":\"$UL_CODE\",\"ul_rc\":${UL_RC:-0}${DL_ERR_JSON},\"exit_ip\":\"$EXIT_IP\",\"colo\":\"$COLO\",\"timestamp\":$TS}"
cat "$SPEEDTEST_FILE"
