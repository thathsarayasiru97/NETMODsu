#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

TARGET_DIR="$1"
DBG_MODE="${2:-fast}"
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

DBG_PID=""
DBG_CFG="$DATA_DIR/.dbg_cfg.$$.json"
DBG_LOG="$DATA_DIR/.dbg_xray.$$.log"
PROBE_OUT="$DATA_DIR/.dbg_probe.$$.txt"

cleanup_dbg() {
  if [ -n "$DBG_PID" ] && kill -0 "$DBG_PID" 2>/dev/null; then
    kill "$DBG_PID" 2>/dev/null
    sleep 1
    kill -9 "$DBG_PID" 2>/dev/null
  fi
  rm -f "$DBG_CFG" "$DBG_LOG" "$PROBE_OUT"
}
trap cleanup_dbg EXIT

run_probe() {
  LABEL="$1"
  shift
  echo "--- $LABEL ---"
  : > "$PROBE_OUT"
  "$CURL_BIN" "$@" > "$PROBE_OUT" 2>&1
  PEC=$?
  tail -n 35 "$PROBE_OUT"
  echo "$LABEL exit=$PEC"
}

mask_secrets() {
  sed -E 's/("id"[[:space:]]*:[[:space:]]*")([^"]{6})[^"]*(")/\1\2******\3/g; s/("publicKey"[[:space:]]*:[[:space:]]*")([^"]{6})[^"]*(")/\1\2******\3/g; s/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/********-****-****-****-************/g'
}

{
  echo "============================================================"
  echo "  NETMODsu Diagnostic Debug Report"
  echo "  Generated: $(date 2>/dev/null || echo unknown)"
  echo "  Mode: $DBG_MODE"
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
  echo "--- sysctl & local addrs ---"
  echo "fwmark_reflect=$(cat /proc/sys/net/ipv4/fwmark_reflect 2>/dev/null || echo n/a) tcp_fwmark_accept=$(cat /proc/sys/net/ipv4/tcp_fwmark_accept 2>/dev/null || echo n/a) rp_filter_all=$(cat /proc/sys/net/ipv4/conf/all/rp_filter 2>/dev/null || echo n/a) rp_filter_lo=$(cat /proc/sys/net/ipv4/conf/lo/rp_filter 2>/dev/null || echo n/a)"
  ip -4 addr show 2>&1 | grep -E '^[0-9]+:|inet '
  echo ""

  echo "[4b] CARRIER DNS & RUNTIME CONFIG"
  echo "detected_carrier_dns: $(get_carrier_dns)"
  echo "saved_runtime_dns: $(cat "$RUNTIME_DNS_FILE" 2>/dev/null || echo '(none)')"
  SRV_HOST=$(get_server_host "$CONFIG_FILE")
  SRV_PORT=$(get_server_port "$CONFIG_FILE")
  SRV_SNI=$(get_server_sni "$CONFIG_FILE")
  echo "vless_server: ${SRV_HOST:-unknown}:${SRV_PORT:-443} sni=${SRV_SNI:-none}"
  if [ -s "$RUNTIME_CFG" ]; then
    echo "--- xray test runtime_config.json ---"
    "$XRAY_BIN" run -test -format json -c "$RUNTIME_CFG" 2>&1
    echo "--- sanitized runtime_config.json ---"
    mask_secrets < "$RUNTIME_CFG" 2>/dev/null
  else
    echo "(no runtime_config.json)"
  fi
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
  run_probe "Probe A: HTTP 204 via active SOCKS5 (127.0.0.1:10808)" \
    --socks5-hostname 127.0.0.1:10808 -v -o /dev/null --connect-timeout 6 --max-time 8 "http://cp.cloudflare.com/generate_204"
  run_probe "Probe B: HTTPS 204 via active SOCKS5 (127.0.0.1:10808)" \
    --socks5-hostname 127.0.0.1:10808 -v -o /dev/null --connect-timeout 6 --max-time 8 "https://cp.cloudflare.com/generate_204"
  run_probe "Probe C: Transparent TPROXY HTTPS check (no proxy, --noproxy '*')" \
    --noproxy '*' -v -o /dev/null --connect-timeout 6 --max-time 8 "https://cp.cloudflare.com/generate_204"
  run_probe "Probe C2: Transparent TPROXY HTTP check (no proxy, --noproxy '*')" \
    --noproxy '*' -v -o /dev/null --connect-timeout 6 --max-time 8 "http://cp.cloudflare.com/generate_204"
  run_probe "Probe D: 1MB download via active SOCKS5 (127.0.0.1:10808)" \
    --socks5-hostname 127.0.0.1:10808 -L -sS -o /dev/null --connect-timeout 6 --max-time 10 -w "http=%{http_code} speed=%{speed_download}B/s bytes=%{size_download}\n" "https://speed.cloudflare.com/__down?bytes=1000000"
  echo ""

  echo "[7b] ISOLATED XRAY DEBUG TRACE (loglevel=debug, direct mark=0x02000000)"
  if [ "$DBG_MODE" != "full" ]; then
    echo "(skipped in fast mode; enable 'Include deep Xray trace' to run)"
  else
    SRC_CFG="$CONFIG_FILE"
    [ -s "$RUNTIME_CFG" ] && SRC_CFG="$RUNTIME_CFG"
    if [ -x "$XRAY_BIN" ] && [ -s "$SRC_CFG" ]; then
      awk -v dbglog="$DBG_LOG" '
        { gsub(/\r/, ""); s = s $0 "\n" }
        END {
          out = s
          sub(/"loglevel"[ \t]*:[ \t]*"[^"]*"/, "\"loglevel\":\"debug\"", out)
          sub(/"error"[ \t]*:[ \t]*"[^"]*"/, "\"error\":\"" dbglog "\"", out)
          sub(/"port"[ \t]*:[ \t]*10808/, "\"port\":10898", out)
          sub(/"port"[ \t]*:[ \t]*12345/, "\"port\":12398", out)
          ib = index(out, "\"inbounds\"")
          if (ib > 0) {
            pre = substr(out, 1, ib + 9)
            post = substr(out, ib + 10)
            lb = index(post, "[")
            if (lb > 0) {
              inj = "{\"tag\":\"direct-probe-in\",\"port\":10897,\"listen\":\"127.0.0.1\",\"protocol\":\"socks\",\"settings\":{\"auth\":\"noauth\",\"udp\":true}},"
              out = pre substr(post, 1, lb) inj substr(post, lb + 1)
            }
          }
          ob = index(out, "\"outbounds\"")
          if (ob > 0) {
            rest = substr(out, ob + 11)
            lb = index(rest, "[")
            if (lb > 0) {
              depth = 0
              in_str = 0
              esc = 0
              end_pos = 0
              for (i = lb; i <= length(rest); i++) {
                ch = substr(rest, i, 1)
                if (in_str) {
                  if (esc) { esc = 0 }
                  else if (ch == "\\") { esc = 1 }
                  else if (ch == "\"") { in_str = 0 }
                } else {
                  if (ch == "\"") { in_str = 1 }
                  else if (ch == "[") { depth++ }
                  else if (ch == "]") {
                    depth--
                    if (depth == 0) { end_pos = i; break }
                  }
                }
              }
              if (end_pos > lb) {
                oinj = ",{\"tag\":\"direct-dns-probe\",\"protocol\":\"freedom\",\"streamSettings\":{\"sockopt\":{\"mark\":33554432,\"domainStrategy\":\"UseIPv4\"}}}"
                out = substr(out, 1, ob + 10 + end_pos - 1) oinj substr(rest, end_pos)
              }
            }
          }
          rb = index(out, "\"rules\"")
          if (rb > 0) {
            pre = substr(out, 1, rb + 6)
            post = substr(out, rb + 7)
            lb = index(post, "[")
            if (lb > 0) {
              rinj = "{\"type\":\"field\",\"inboundTag\":[\"direct-probe-in\"],\"outboundTag\":\"direct-dns-probe\"},"
              out = pre substr(post, 1, lb) rinj substr(post, lb + 1)
            }
          }
          printf "%s", out
        }
      ' "$SRC_CFG" > "$DBG_CFG" 2>/dev/null

      echo "--- source config: $SRC_CFG ---"
      echo "--- isolated debug config test ---"
      "$XRAY_BIN" run -test -format json -c "$DBG_CFG" 2>&1
      if "$XRAY_BIN" run -test -format json -c "$DBG_CFG" >/dev/null 2>&1; then
        : > "$DBG_LOG"
        "$XRAY_BIN" run -format json -c "$DBG_CFG" >/dev/null 2>>"$DBG_LOG" &
        DBG_PID=$!
        sleep 1
        if kill -0 "$DBG_PID" 2>/dev/null; then
          run_probe "Trace 1: Direct IP literal (http://1.1.1.1/cdn-cgi/trace via direct mark 0x02000000)" \
            --socks5-hostname 127.0.0.1:10897 -v --connect-timeout 4 --max-time 5 "http://1.1.1.1/cdn-cgi/trace"
          run_probe "Trace 2: Direct DNS + HTTP (http://cp.cloudflare.com/generate_204 via direct)" \
            --socks5-hostname 127.0.0.1:10897 -v -o /dev/null --connect-timeout 4 --max-time 5 "http://cp.cloudflare.com/generate_204"
          if [ -n "$SRV_HOST" ]; then
            run_probe "Trace 3: Direct TLS cert check (https://${SRV_HOST}:${SRV_PORT}/ insecure=-k)" \
              --socks5-hostname 127.0.0.1:10897 -vI -k --connect-timeout 4 --max-time 5 "https://${SRV_HOST}:${SRV_PORT}/"
            if [ -n "$SRV_SNI" ] && [ "$SRV_SNI" != "$SRV_HOST" ]; then
              run_probe "Trace 4: Direct STRICT TLS with profile SNI (${SRV_SNI} -> ${SRV_HOST}:${SRV_PORT})" \
                --socks5-hostname 127.0.0.1:10897 -vI --connect-to "${SRV_SNI}:${SRV_PORT}:${SRV_HOST}:${SRV_PORT}" --connect-timeout 4 --max-time 5 "https://${SRV_SNI}:${SRV_PORT}/"
            fi
          fi
          run_probe "Trace 5: Full VLESS proxy tunnel (http://cp.cloudflare.com/generate_204 via 10898)" \
            --socks5-hostname 127.0.0.1:10898 -vI --connect-timeout 6 --max-time 8 "http://cp.cloudflare.com/generate_204"
        else
          echo "ERROR: isolated debug Xray exited early"
        fi
        if [ -n "$DBG_PID" ] && kill -0 "$DBG_PID" 2>/dev/null; then
          kill "$DBG_PID" 2>/dev/null
          sleep 1
          kill -9 "$DBG_PID" 2>/dev/null
          DBG_PID=""
        fi
        echo "--- isolated xray debug log (last 160 lines, secrets masked) ---"
        if [ -s "$DBG_LOG" ]; then
          tail -n 160 "$DBG_LOG" | mask_secrets
        else
          echo "(empty debug log)"
        fi
        cleanup_dbg
      else
        echo "ERROR: isolated debug config failed validation"
        rm -f "$DBG_CFG" "$DBG_LOG"
      fi
    else
      echo "(missing xray binary or config)"
    fi
  fi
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
