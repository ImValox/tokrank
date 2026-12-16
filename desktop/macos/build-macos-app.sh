#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
APP_DIR="$ROOT_DIR/dist/TokRank.app"
MACOS_DIR="$APP_DIR/Contents/MacOS"
RES_DIR="$APP_DIR/Contents/Resources"
DMG_STAGE="$ROOT_DIR/dist/dmg-stage"
DMG_OUT="$ROOT_DIR/dist/TokRank-macOS.dmg"
SIGN_ID="${TOKRANK_CODESIGN_IDENTITY:--}"

echo "Building TypeScript CLI..."
cd "$ROOT_DIR"
npm run build

echo "Compiling native macOS Menu Bar app (TokRank.app)..."
rm -rf "$APP_DIR" "$DMG_STAGE" "$DMG_OUT"
mkdir -p "$MACOS_DIR" "$RES_DIR/tokrank-cli/dist"

if swiftc -O -parse-as-library -target arm64-apple-macos13.0 \
     -framework AppKit -framework SwiftUI -framework Combine -framework Security \
     "$ROOT_DIR/desktop/macos/TokRankApp.swift" -o /tmp/TokRank-arm64 \
   && swiftc -O -parse-as-library -target x86_64-apple-macos13.0 \
     -framework AppKit -framework SwiftUI -framework Combine -framework Security \
     "$ROOT_DIR/desktop/macos/TokRankApp.swift" -o /tmp/TokRank-x64; then
  lipo -create /tmp/TokRank-arm64 /tmp/TokRank-x64 -output "$MACOS_DIR/TokRank"
  rm -f /tmp/TokRank-arm64 /tmp/TokRank-x64
  echo "Built Universal binary (arm64 + x86_64)"
else
  swiftc -O -parse-as-library \
    -framework AppKit -framework SwiftUI -framework Combine -framework Security \
    "$ROOT_DIR/desktop/macos/TokRankApp.swift" -o "$MACOS_DIR/TokRank"
fi

# Bundle the compiled zero-dependency CLI inside the .app so it is self-contained
cp -R "$ROOT_DIR/dist/cli" "$ROOT_DIR/dist/parsers" "$ROOT_DIR/dist/shared" "$ROOT_DIR/dist/server" "$RES_DIR/tokrank-cli/dist/"
cp "$ROOT_DIR/package.json" "$RES_DIR/tokrank-cli/package.json"

cat > "$APP_DIR/Contents/Info.plist" <<'EOF_PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>TokRank</string>
  <key>CFBundleDisplayName</key>
  <string>TokRank</string>
  <key>CFBundleIdentifier</key>
  <string>dev.valox.tokrank</string>
  <key>CFBundleVersion</key>
  <string>1.0.0</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleExecutable</key>
  <string>TokRank</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
EOF_PLIST

plutil -lint "$APP_DIR/Contents/Info.plist"

if [ "$SIGN_ID" = "-" ]; then
  codesign --force --deep --sign - "$APP_DIR"
else
  codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$MACOS_DIR/TokRank"
  codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$APP_DIR"
fi

codesign --verify --deep --strict --verbose=2 "$APP_DIR"

# Build drag-and-drop DMG installer with /Applications link
mkdir -p "$DMG_STAGE"
cp -R "$APP_DIR" "$DMG_STAGE/TokRank.app"
ln -s /Applications "$DMG_STAGE/Applications"
hdiutil create -volname "TokRank" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_OUT" >/dev/null
rm -rf "$DMG_STAGE"

if [ "$SIGN_ID" != "-" ]; then
  codesign --force --timestamp --sign "$SIGN_ID" "$DMG_OUT"
fi

echo "Built native app: $APP_DIR"
echo "Built DMG installer: $DMG_OUT"
