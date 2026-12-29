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
trap 'rm -f "$SPEEDTEST_PID" "$UP_TMP"' EXIT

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

# Phase 2: Download test (15 MB max 12s)
write_speed "{\"status\":\"running\",\"phase\":\"download\",\"progress\":40,\"ping_ms\":$PING_MS,\"jitter_ms\":$JITTER_MS}"
DL_RES=$("$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -s -o /dev/null --connect-timeout 6 --max-time 12 \
  -w "%{speed_download} %{size_download}" \
  "https://speed.cloudflare.com/__down?bytes=15000000" 2>/dev/null)
DL_MBPS=$(printf '%s' "$DL_RES" | awk '{printf "%.2f", ($1 * 8) / 1000000}')
DL_BYTES=$(printf '%s' "$DL_RES" | awk '{printf "%d", $2}')

# Phase 3: Upload test (4 MB max 12s)
write_speed "{\"status\":\"running\",\"phase\":\"upload\",\"progress\":72,\"ping_ms\":$PING_MS,\"jitter_ms\":$JITTER_MS,\"download_mbps\":$DL_MBPS}"
dd if=/dev/zero of="$UP_TMP" bs=65536 count=64 2>/dev/null
UL_RES=$("$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -s -o /dev/null --connect-timeout 6 --max-time 12 \
  -w "%{speed_upload} %{size_upload}" \
  -X POST --data-binary "@$UP_TMP" \
  "https://speed.cloudflare.com/__up" 2>/dev/null)
UL_MBPS=$(printf '%s' "$UL_RES" | awk '{printf "%.2f", ($1 * 8) / 1000000}')
UL_BYTES=$(printf '%s' "$UL_RES" | awk '{printf "%d", $2}')

TRACE=$("$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -s --max-time 4 "https://cloudflare.com/cdn-cgi/trace" 2>/dev/null)
EXIT_IP=$(printf '%s\n' "$TRACE" | awk -F= '$1=="ip"{print $2; exit}' | tr -d '\r')
COLO=$(printf '%s\n' "$TRACE" | awk -F= '$1=="colo"{print $2; exit}' | tr -d '\r')
TS=$(date '+%s' 2>/dev/null || echo 0)

write_speed "{\"status\":\"done\",\"phase\":\"done\",\"progress\":100,\"ping_ms\":$PING_MS,\"jitter_ms\":$JITTER_MS,\"download_mbps\":$DL_MBPS,\"upload_mbps\":$UL_MBPS,\"bytes_down\":${DL_BYTES:-0},\"bytes_up\":${UL_BYTES:-0},\"exit_ip\":\"$EXIT_IP\",\"colo\":\"$COLO\",\"timestamp\":$TS}"
cat "$SPEEDTEST_FILE"
