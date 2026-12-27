#!/bin/zsh
# Builds release/Mouse Control.app (Apple Silicon + Intel) with the web UI inside, plus a zip to copy to another Mac.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/bin:$PATH"

(cd web && npm test && npm run build)

# The app's dongle allowlist must accept every write the page can build, and refuse the rest (sends nothing).
swiftc -target arm64-apple-macos13 launcher/hid.swift probe/allowlist-test/main.swift -o release-allowtest 2>/dev/null
(cd web && node --experimental-strip-types ../probe/allowlist-test/cases.ts) | ./release-allowtest
rm -f release-allowtest
# When the low-battery notification fires.
swiftc -target arm64-apple-macos13 launcher/alert.swift probe/low-battery-test/main.swift -o release-lowtest 2>/dev/null
./release-lowtest
rm -f release-lowtest

APP="release/Mouse Control.app"
rm -rf release && mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp -R web/dist "$APP/Contents/Resources/web"

for arch in arm64 x86_64; do
  swiftc -O -target $arch-apple-macos13 launcher/main.swift launcher/ble.swift launcher/apps.swift launcher/hid.swift launcher/hidswitch.swift launcher/battery.swift launcher/alert.swift launcher/dpi.swift launcher/login.swift launcher/window.swift -o "release/launcher-$arch"
done
lipo -create release/launcher-arm64 release/launcher-x86_64 -output "$APP/Contents/MacOS/MouseControl"
rm release/launcher-*

# App icon: render the 1024px artwork, then every size macOS wants, into AppIcon.icns.
ICONSET=release/AppIcon.iconset && mkdir -p $ICONSET
swift launcher/icon.swift release/icon-1024.png 2>/dev/null
for s in 16 32 128 256 512; do
  sips -z $s $s release/icon-1024.png --out $ICONSET/icon_${s}x${s}.png >/dev/null
  sips -z $((s*2)) $((s*2)) release/icon-1024.png --out $ICONSET/icon_${s}x${s}@2x.png >/dev/null
done
iconutil -c icns $ICONSET -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf $ICONSET release/icon-1024.png

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Mouse Control</string>
  <key>CFBundleDisplayName</key><string>Mouse Control</string>
  <key>CFBundleIdentifier</key><string>local.mousecontrol.launcher</string>
  <key>CFBundleExecutable</key><string>MouseControl</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.4.0</string>
  <key>CFBundleVersion</key><string>4</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSUIElement</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>NSBluetoothAlwaysUsageDescription</key><string>Mouse Control uses Bluetooth to change your Razer mouse's settings when it's connected over Bluetooth.</string>
</dict></plist>
PLIST

# Sign with the local "Mouse Control Local Signing" certificate when it exists (login keychain), so macOS keeps the
# Input Monitoring / Bluetooth permissions across rebuilds; otherwise ad-hoc (permissions reset on every build).
SIGN_ID=$(security find-identity -p codesigning 2>/dev/null | awk '/"Mouse Control Local Signing"/ {print $2; exit}')
# Folders synced by iCloud/File Provider add extended attributes that codesign refuses ("detritus"): strip them first.
xattr -cr "$APP"
codesign --force --deep -s "${SIGN_ID:--}" "$APP"
echo "signed: ${SIGN_ID:-ad-hoc}"
(cd release && ditto -c -k --keepParent "Mouse Control.app" "Mouse Control.zip")

# Disk image for installing on another Mac: the app next to an Applications shortcut, to drag one onto the other.
# Staged outside the project: iCloud would put its attributes back on the app and break the strict signature check.
DMG_SRC=$(mktemp -d)
ditto --noextattr --norsrc "$APP" "$DMG_SRC/Mouse Control.app"
codesign --verify --strict "$DMG_SRC/Mouse Control.app"
ln -s /Applications "$DMG_SRC/Applications"
cat > "$DMG_SRC/If macOS blocks it.txt" <<'TXT'
Mouse Control isn't signed with a paid Apple Developer ID, so the first time you open it macOS says it can't check it.

1. Drag Mouse Control onto Applications, then open it from Applications.
2. On the warning, click Done.
3. Open System Settings > Privacy & Security, scroll down to "Mouse Control was blocked", click Open Anyway.
   (Or in Terminal: xattr -dr com.apple.quarantine "/Applications/Mouse Control.app")

Then quit Razer Synapse if it's installed. Mouse Control opens its window and connects to the mouse.
For the HyperSpeed dongle or the USB cable it needs Input Monitoring: System Settings > Privacy & Security > Input Monitoring >
turn on Mouse Control, then quit and reopen it. (Bluetooth works without it.)
TXT
hdiutil create -quiet -volname "Mouse Control" -srcfolder "$DMG_SRC" -ov -format UDZO "release/Mouse Control.dmg"
rm -rf "$DMG_SRC"
echo "built: $PWD/$APP"
echo "zip:   $PWD/release/Mouse Control.zip"
echo "dmg:   $PWD/release/Mouse Control.dmg"
