# NETMODsu Headless Quick Settings Tile APK

This folder contains the source code for a headless Android APK (`NetModTile.apk`) that provides a native Quick Settings notification shade tile for NETMODsu without an app launcher icon ("no Open button").

### How to Compile:
1. Open this project in Android Studio or compile with `javac` + `d8` + `aapt2` + `apksigner`.
2. Place the compiled `NetModTile.apk` into `/module-src/bin/` or install it via ADB (`adb install NetModTile.apk`).
3. Once installed, pull down your status bar, tap **Edit (+)**, and add the **NETMODsu** tile to your active Quick Settings panel.
