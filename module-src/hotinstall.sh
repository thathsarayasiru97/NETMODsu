#!/system/bin/sh
MODDIR="${0%/*}"
PATH="/data/adb/ksu/bin:/data/adb/ap/bin:/data/adb/magisk:/system/bin:/system/xbin:$PATH"

. "$MODDIR/scripts/common.sh"

log_msg "Hot install executed: restarting NETMODsu service"
sh "$MODDIR/scripts/netmodsu.sh" restart >/dev/null 2>&1 &
