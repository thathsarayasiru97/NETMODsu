#!/system/bin/sh
MODDIR=${0%/*}
PATH="/data/adb/ksu/bin:/data/adb/ap/bin:/data/adb/magisk:/system/bin:/system/xbin:$PATH"

[ -f "$MODDIR/scripts/netmodsu.sh" ] && sh "$MODDIR/scripts/netmodsu.sh" stop >/dev/null 2>&1
rm -rf /data/adb/netmodsu/xray.pid /data/adb/netmodsu/watcher.pid /data/adb/netmodsu/speedtest.pid
