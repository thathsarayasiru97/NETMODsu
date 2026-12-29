#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

ENABLED=$(get_enabled_state)
if [ "$ENABLED" = "1" ]; then
  echo "0" > "$STATE_FILE"
  sh "$SCRIPT_DIR/netmodsu.sh" stop >/dev/null 2>&1
  log_msg "Toggled via Quick Settings: Disabled"
  command -v ksu >/dev/null 2>&1 && ksu toast "NETMODsu Disabled" 2>/dev/null || true
else
  echo "1" > "$STATE_FILE"
  sh "$SCRIPT_DIR/netmodsu.sh" start >/dev/null 2>&1
  log_msg "Toggled via Quick Settings: Enabled"
  command -v ksu >/dev/null 2>&1 && ksu toast "NETMODsu Enabled" 2>/dev/null || true
fi
sh "$SCRIPT_DIR/net_watcher.sh" --once >/dev/null 2>&1
