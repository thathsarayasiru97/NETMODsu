#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

TARGET_DIR="$1"
[ -z "$TARGET_DIR" ] && TARGET_DIR="/sdcard/Download"

if ! mkdir -p "$TARGET_DIR" 2>/dev/null; then
  printf '{"ok":false,"error":"Cannot create folder: %s"}\n' "$TARGET_DIR"
  exit 1
fi

TS=$(date '+%Y%m%d-%H%M%S' 2>/dev/null || date '+%s' 2>/dev/null || echo 'report')
OUT_FILE="$TARGET_DIR/netmodsu-debug-${TS}.txt"

if ! : > "$OUT_FILE" 2>/dev/null; then
  printf '{"ok":false,"error":"Cannot write file in: %s"}\n' "$TARGET_DIR"
  exit 1
fi

{
  echo "============================================================"
  echo "  NETMODsu Diagnostic Debug Report"
  echo "  Generated: $(date 2>/dev/null || echo unknown)"
  echo "============================================================"
  echo ""

  echo "[1] DEVICE & KERNELSU INFO"
  echo "uname: $(uname -a 2>/dev/null)"
  echo "id: $(id 2>/dev/null)"
  echo "selinux: $(getenforce 2>/dev/null || echo unknown)"
  echo "model: $(getprop ro.product.manufacturer 2>/dev/null) $(getprop ro.product.model 2>/dev/null)"
  echo "android: $(getprop ro.build.version.release 2>/dev/null) (SDK $(getprop ro.build.version.sdk 2>/dev/null))"
  echo "ksu_ver: $(ksud -V 2>/dev/null || cat /data/adb/ksu/.version 2>/dev/null || echo unknown)"
  echo "busybox: $(command -v busybox 2>/dev/null || echo none)"
  echo "base64: $(command -v base64 2>/dev/null || echo none)"
  echo ""

  echo "[2] MODULE & BINARIES"
  cat "$MODDIR/module.prop" 2>/dev/null
  echo "--- bin/ ---"
  ls -la "$MODDIR/bin" 2>/dev/null
  echo "--- xray version ---"
  "$XRAY_BIN" version 2>&1 | head -n 4
  echo "--- curl version ---"
  "$CURL_BIN" --version 2>&1 | head -n 3
  echo ""

  echo "[3] PROCESSES & SOCKETS"
  ps -A 2>/dev/null | grep -E 'PID|xray|net_watcher|netmodsu|speedtest' || ps 2>/dev/null | grep -E 'xray|net_watcher|netmodsu'
  echo "--- pid files & cmdlines ---"
  for pf in "$XRAY_PID" "$WATCHER_PID" "$SPEEDTEST_PID"; do
    if [ -f "$pf" ]; then
      PF_VAL=$(cat "$pf" 2>/dev/null | tr -d '[:space:]')
      PF_CMD=$([ -r "/proc/$PF_VAL/cmdline" ] && tr '\0' ' ' < "/proc/$PF_VAL/cmdline" 2>/dev/null || echo "(dead)")
      echo "$pf=$PF_VAL cmd=$PF_CMD"
    fi
  done
  echo "--- listening ports (10808 / 12345) ---"
  (ss -tulpn 2>/dev/null || netstat -tulpn 2>/dev/null) | grep -E '10808|12345|xray' || echo "(no ss/netstat match)"
  echo ""

  echo "[4] NETWORK, ROUTES & DNS"
  echo "net_info: $(get_network_info)"
  echo "--- ip route get 1.1.1.1 (unmarked) ---"
  ip route get 1.1.1.1 2>&1
  echo "--- ip route get 1.1.1.1 mark 0x02000000 (xray bypass) ---"
  ip route get 1.1.1.1 mark 0x02000000 2>&1
  echo "--- ip route get 1.1.1.1 mark 0x04000000 (tproxy) ---"
  ip route get 1.1.1.1 mark 0x04000000 2>&1
  echo "--- ip -6 route get 2606:4700:4700::1111 ---"
  ip -6 route get 2606:4700:4700::1111 2>&1
  echo "--- ip route ---"
  ip route show 2>&1 | head -n 25
  echo "--- ip rule ---"
  ip rule show 2>&1
  echo "--- table 100 ---"
  ip route show table 100 2>&1
  echo "--- carrier & private dns ---"
  echo "net.dns1=$(getprop net.dns1 2>/dev/null) net.dns2=$(getprop net.dns2 2>/dev/null)"
  dumpsys connectivity 2>/dev/null | grep -E 'DnsAddresses|LinkAddresses' | head -n 6
  echo "private_dns_mode=$(settings get global private_dns_mode 2>/dev/null)"
  echo "private_dns_specifier=$(settings get global private_dns_specifier 2>/dev/null)"
  echo ""

  echo "[5] IPTABLES & IP6TABLES"
  echo "--- iptables -t mangle -L -v -n ---"
  iptables -w 5 -t mangle -L -v -n 2>&1
  echo "--- ip6tables -t filter -L VLESS_V6_BLOCK -v -n ---"
  ip6tables -w 5 -t filter -L VLESS_V6_BLOCK -v -n 2>&1
  echo "--- ip6tables -t mangle -L -v -n ---"
  ip6tables -w 5 -t mangle -L -v -n 2>&1
  echo ""

  echo "[6] RUNTIME, SETTINGS & SANITIZED CONFIG"
  echo "state=$(get_enabled_state)"
  echo "tproxy_active=$([ -f "$DATA_DIR/tproxy.active" ] && echo yes || echo no)"
  echo "runtime.json: $(cat "$RUNTIME_FILE" 2>/dev/null)"
  echo "settings.json: $(cat "$SETTINGS_FILE" 2>/dev/null)"
  echo "bypass_uids: $(tr '\n' ' ' < "$BYPASS_FILE" 2>/dev/null)"
  echo "--- xray config test ---"
  "$XRAY_BIN" run -test -format json -c "$CONFIG_FILE" 2>&1
  echo "--- sanitized config.json (UUID & publicKey masked) ---"
  if [ -f "$CONFIG_FILE" ]; then
    sed -E 's/("id"[[:space:]]*:[[:space:]]*")([^"]{6})[^"]*(")/\1\2******\3/g; s/("publicKey"[[:space:]]*:[[:space:]]*")([^"]{6})[^"]*(")/\1\2******\3/g' "$CONFIG_FILE" 2>/dev/null
  else
    echo "(missing config.json)"
  fi
  echo ""

  echo "[7] LIVE CONNECTIVITY & CURL PROBES"
  echo "--- Probe A: HTTP 204 via SOCKS5 (127.0.0.1:10808) ---"
  "$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -v -o /dev/null --connect-timeout 6 --max-time 8 "http://cp.cloudflare.com/generate_204" 2>&1 | tail -n 35
  echo "Probe A exit=$?"
  echo "--- Probe B: HTTPS 204 via SOCKS5 (127.0.0.1:10808) ---"
  "$CURL_BIN" --socks5-hostname 127.0.0.1:10808 -v -o /dev/null --connect-timeout 6 --max-time 8 "https://cp.cloudflare.com/generate_204" 2>&1 | tail -n 35
  echo "Probe B exit=$?"
  echo "--- Probe C: Direct HTTPS check (--noproxy '*') ---"
  "$CURL_BIN" --noproxy '*' -I --connect-timeout 5 --max-time 6 "https://cp.cloudflare.com/generate_204" 2>&1 | tail -n 20
  echo "Probe C exit=$?"
  echo ""

  echo "[8] LOGS"
  echo "--- module.log (last 150) ---"
  tail -n 150 "$LOG_FILE" 2>/dev/null || echo "(empty)"
  echo "--- xray.log (last 150) ---"
  tail -n 150 "$XRAY_LOG" 2>/dev/null || echo "(empty)"
  echo ""

  echo "[9] SPEEDTEST STATE"
  cat "$SPEEDTEST_FILE" 2>/dev/null || echo "(none)"
} > "$OUT_FILE" 2>&1

chmod 0644 "$OUT_FILE" 2>/dev/null
BYTES=$(wc -c < "$OUT_FILE" 2>/dev/null | tr -d '[:space:]')
SAFE_PATH=$(printf '%s' "$OUT_FILE" | sed 's/\\/\\\\/g; s/"/\\"/g')
printf '{"ok":true,"file":"%s","bytes":%s}\n' "$SAFE_PATH" "${BYTES:-0}"
