#!/system/bin/sh
MODDIR="${0%/*}"
PATH="/data/adb/ksu/bin:/data/adb/ap/bin:/data/adb/magisk:/system/bin:/system/xbin:$PATH"

if [ -f "$MODDIR/scripts/toggle.sh" ]; then
  sh "$MODDIR/scripts/toggle.sh"
fi
