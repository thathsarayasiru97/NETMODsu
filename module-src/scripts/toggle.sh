#!/system/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

CUR=$(get_enabled_state)
if [ "$CUR" = "1" ]; then
  echo "0" > "$STATE_FILE"
  NEW_LABEL="OFF"
else
  echo "1" > "$STATE_FILE"
  NEW_LABEL="ON"
fi

log_msg "Live toggle switched to $NEW_LABEL"
sh "$SCRIPT_DIR/netmodsu.sh" sync >/dev/null 2>&1
echo "$NEW_LABEL"
