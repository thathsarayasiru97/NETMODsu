#!/system/bin/sh

PATH="/data/adb/ksu/bin:/data/adb/ap/bin:/data/adb/magisk:/system/bin:/system/xbin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MODDIR="$(dirname "$SCRIPT_DIR")"
[ -f "$MODDIR/module.prop" ] || MODDIR="/data/adb/modules/netmodsu"

DATA_DIR="/data/adb/netmodsu"
PROFILES_DIR="$DATA_DIR/profiles"
CONFIG_FILE="$DATA_DIR/config.json"
PROFILES_FILE="$DATA_DIR/profiles.json"
SETTINGS_FILE="$DATA_DIR/settings.json"
STATE_FILE="$DATA_DIR/state"
BYPASS_FILE="$DATA_DIR/bypass_uids"
RUNTIME_FILE="$DATA_DIR/runtime.json"
SPEEDTEST_FILE="$DATA_DIR/speedtest.json"
LOG_FILE="$DATA_DIR/module.log"
XRAY_LOG="$DATA_DIR/xray.log"

XRAY_PID="$DATA_DIR/xray.pid"
WATCHER_PID="$DATA_DIR/watcher.pid"
SPEEDTEST_PID="$DATA_DIR/speedtest.pid"

XRAY_BIN="$MODDIR/bin/xray"
CURL_BIN="$MODDIR/bin/curl"
export XRAY_LOCATION_ASSET="$MODDIR/bin"

mkdir -p "$DATA_DIR" "$PROFILES_DIR"

log_msg() {
  TS="$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo 'boot')"
  printf '[%s] %s\n' "$TS" "$1" >> "$LOG_FILE"
  # Keep log bounded to last 300 lines
  if [ -f "$LOG_FILE" ]; then
    LINES=$(wc -l < "$LOG_FILE" 2>/dev/null || echo 0)
    if [ "$LINES" -gt 400 ]; then
      tail -n 250 "$LOG_FILE" > "$LOG_FILE.tmp" && mv "$LOG_FILE.tmp" "$LOG_FILE"
    fi
  fi
}

json_get() {
  FILE="$1"
  KEY="$2"
  DEFAULT="$3"
  if [ ! -f "$FILE" ]; then
    printf '%s' "$DEFAULT"
    return
  fi
  VAL=$(awk -v k="\"$KEY\"" '
    {
      gsub(/\r/, "");
      s = s $0;
    }
    END {
      idx = index(s, k);
      if (idx == 0) exit 1;
      rest = substr(s, idx + length(k));
      sub(/^[ \t]*:[ \t]*/, "", rest);
      if (substr(rest, 1, 1) == "\"") {
        rest = substr(rest, 2);
        q = index(rest, "\"");
        if (q > 0) print substr(rest, 1, q - 1);
      } else {
        match(rest, /^[^,}\]]+/);
        val = substr(rest, RSTART, RLENGTH);
        gsub(/[ \t]+$/, "", val);
        print val;
      }
    }
  ' "$FILE" 2>/dev/null)
  if [ -n "$VAL" ]; then
    printf '%s' "$VAL"
  else
    printf '%s' "$DEFAULT"
  fi
}

is_pid_running() {
  PID_FILE="$1"
  [ -f "$PID_FILE" ] || return 1
  PID=$(cat "$PID_FILE" 2>/dev/null | tr -d '[:space:]')
  [ -n "$PID" ] || return 1
  kill -0 "$PID" 2>/dev/null
}

is_proc_running() {
  PID_FILE="$1"
  MATCH="$2"
  [ -f "$PID_FILE" ] || return 1
  PID=$(cat "$PID_FILE" 2>/dev/null | tr -d '[:space:]')
  [ -n "$PID" ] || return 1
  kill -0 "$PID" 2>/dev/null || return 1
  if [ -n "$MATCH" ] && [ -r "/proc/$PID/cmdline" ]; then
    CMD=$(tr '\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null)
    case "$CMD" in
      *"$MATCH"*) return 0 ;;
      *) return 1 ;;
    esac
  fi
  return 0
}

kill_proc_match() {
  MATCH="$1"
  [ -n "$MATCH" ] || return 0
  MYPID=$$
  for PDIR in /proc/[0-9]*; do
    PID="${PDIR#/proc/}"
    [ "$PID" = "$MYPID" ] || [ "$PID" = "$PPID" ] && continue
    [ -r "$PDIR/cmdline" ] || continue
    CMD=$(tr '\0' ' ' < "$PDIR/cmdline" 2>/dev/null)
    case "$CMD" in
      *"$MATCH"*)
        kill "$PID" 2>/dev/null
        ;;
    esac
  done
  sleep 1
  for PDIR in /proc/[0-9]*; do
    PID="${PDIR#/proc/}"
    [ "$PID" = "$MYPID" ] || [ "$PID" = "$PPID" ] && continue
    [ -r "$PDIR/cmdline" ] || continue
    CMD=$(tr '\0' ' ' < "$PDIR/cmdline" 2>/dev/null)
    case "$CMD" in
      *"$MATCH"*)
        kill -9 "$PID" 2>/dev/null
        ;;
    esac
  done
}

decode_b64() {
  if command -v busybox >/dev/null 2>&1; then
    busybox base64 -d 2>/dev/null && return 0
  fi
  base64 -d 2>/dev/null
}

is_config_ready() {
  [ -s "$CONFIG_FILE" ] || return 1
  if grep -q "YOUR_UUID_HERE" "$CONFIG_FILE" 2>/dev/null; then
    return 1
  fi
  "$XRAY_BIN" run -test -format json -c "$CONFIG_FILE" >/dev/null 2>&1
}

get_network_info() {
  ROUTE_OUT=$(ip route get 1.1.1.1 2>/dev/null | head -n 1)
  if [ -z "$ROUTE_OUT" ]; then
    ROUTE_OUT=$(ip -6 route get 2606:4700:4700::1111 2>/dev/null | head -n 1)
  fi
  IFACE=$(printf '%s\n' "$ROUTE_OUT" | awk '{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}')
  case "$IFACE" in
    wlan*|eth*)
      NET_TYPE="wifi"
      ;;
    rmnet*|ccmni*|wwan*|v4-rmnet*|pdp*|usb*|rndis*)
      NET_TYPE="mobile"
      ;;
    "")
      NET_TYPE="none"
      ;;
    *)
      NET_TYPE="other"
      ;;
  esac
  printf '%s %s' "$NET_TYPE" "${IFACE:-none}"
}

get_enabled_state() {
  if [ -f "$STATE_FILE" ]; then
    ST=$(tr -d '[:space:]' < "$STATE_FILE" 2>/dev/null)
    [ "$ST" = "0" ] && echo "0" || echo "1"
  else
    echo "1"
  fi
}
