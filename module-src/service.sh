#!/system/bin/sh
MODDIR=${0%/*}
PATH="/data/adb/ksu/bin:/data/adb/ap/bin:/data/adb/magisk:/system/bin:/system/xbin:$PATH"

# Wait until Android completes boot
until [ "$(getprop sys.boot_completed)" = "1" ]; do
  sleep 2
done

# Give network stack a moment to settle
sleep 3

. "$MODDIR/scripts/common.sh"

AUTO_BOOT=$(json_get "$SETTINGS_FILE" "auto_boot" "true")
if [ "$AUTO_BOOT" = "true" ] || [ "$AUTO_BOOT" = "1" ]; then
  echo "1" > "$STATE_FILE"
else
  echo "0" > "$STATE_FILE"
fi

# Clear stale PID / state / temp markers from previous boot
rm -f "$XRAY_PID" "$WATCHER_PID" "$SPEEDTEST_PID" "$DATA_DIR/tproxy.active" "$RUNTIME_DNS_FILE"
rm -f "$DATA_DIR"/.dbg_* "$DATA_DIR"/.speedtest_*
rm -rf "$DATA_DIR/.tproxy.lock" "$DATA_DIR/.xray.lock"

log_msg "Boot completed. Starting NETMODsu service (auto_boot=$AUTO_BOOT)"
sh "$MODDIR/scripts/netmodsu.sh" start >/dev/null 2>&1 &
