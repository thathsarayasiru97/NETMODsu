#!/system/bin/sh
SKIPUNZIP=0

DATA_DIR="/data/adb/netmodsu"
MOD_VER=$(grep '^version=' "$MODPATH/module.prop" 2>/dev/null | cut -d= -f2)

ui_print "****************************************"
ui_print "  NETMODsu for KernelSU (${MOD_VER:-v1.0.0})"
ui_print "  Auto-boot VLESS · Mobile-Only · WebUI "
ui_print "****************************************"

if [ "$ARCH" != "arm64" ]; then
  abort "! NETMODsu requires ARM64 (aarch64) architecture. Detected: $ARCH"
fi

ui_print "- Preparing persistent config directory..."
mkdir -p "$DATA_DIR/profiles"

if [ ! -f "$DATA_DIR/config.json" ] && [ -f "$MODPATH/config/default_config.json" ]; then
  cp -f "$MODPATH/config/default_config.json" "$DATA_DIR/config.json"
  ui_print "- Installed initial Xray configuration"
elif grep -q "YOUR_UUID_HERE" "$DATA_DIR/config.json" 2>/dev/null && grep -q '"vnext"' "$DATA_DIR/config.json" 2>/dev/null; then
  cp -f "$MODPATH/config/default_config.json" "$DATA_DIR/config.json"
  ui_print "- Upgraded default placeholder configuration"
else
  ui_print "- Preserving existing Xray configuration"
fi

if [ ! -f "$DATA_DIR/profiles.json" ] && [ -f "$MODPATH/config/default_profiles.json" ]; then
  cp -f "$MODPATH/config/default_profiles.json" "$DATA_DIR/profiles.json"
elif [ ! -f "$DATA_DIR/profiles.json" ]; then
  echo "[]" > "$DATA_DIR/profiles.json"
fi

if [ ! -f "$DATA_DIR/settings.json" ]; then
  if [ -f "$MODPATH/config/default_settings.json" ]; then
    cp -f "$MODPATH/config/default_settings.json" "$DATA_DIR/settings.json"
  else
    cat << 'EOF' > "$DATA_DIR/settings.json"
{"mode":"mobile_only","auto_boot":true,"ipv6_mode":"block","dns_mode":"proxy","ping_url":"https://cp.cloudflare.com/generate_204","hotspot_proxy":false,"theme":"auto"}
EOF
  fi
fi

if [ ! -f "$DATA_DIR/state" ]; then
  echo "1" > "$DATA_DIR/state"
fi

if [ ! -f "$DATA_DIR/bypass_uids" ]; then
  touch "$DATA_DIR/bypass_uids"
fi

ui_print "- Setting binary and script permissions..."
set_perm_recursive "$MODPATH" 0 0 0755 0644
set_perm_recursive "$MODPATH/bin" 0 0 0755 0755
set_perm_recursive "$MODPATH/scripts" 0 0 0755 0755
set_perm "$MODPATH/service.sh" 0 0 0755
set_perm "$MODPATH/uninstall.sh" 0 0 0755

ui_print "- Done! Open KernelSU Manager -> WebUI to manage NETMODsu."
