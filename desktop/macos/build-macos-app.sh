#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
APP_DIR="$ROOT_DIR/dist/TokRank.app"
MACOS_DIR="$APP_DIR/Contents/MacOS"
RES_DIR="$APP_DIR/Contents/Resources"
DMG_STAGE="$ROOT_DIR/dist/dmg-stage"
DMG_OUT="$ROOT_DIR/dist/TokRank-macOS.dmg"

echo "Building TypeScript CLI..."
cd "$ROOT_DIR"
npm run build

echo "Compiling native macOS Menu Bar app (TokRank.app)..."
rm -rf "$APP_DIR" "$DMG_STAGE" "$DMG_OUT"
mkdir -p "$MACOS_DIR" "$RES_DIR/tokrank-cli/dist"

swiftc \
  -O \
  -parse-as-library \
  -framework AppKit \
  -framework SwiftUI \
  -framework Combine \
  -framework Security \
  "$ROOT_DIR/desktop/macos/TokRankApp.swift" \
  -o "$MACOS_DIR/TokRank"

# Bundle the compiled zero-dependency CLI inside the .app so it is self-contained
cp -R "$ROOT_DIR/dist/cli" "$ROOT_DIR/dist/parsers" "$ROOT_DIR/dist/shared" "$ROOT_DIR/dist/server" "$RES_DIR/tokrank-cli/dist/"
cp "$ROOT_DIR/package.json" "$RES_DIR/tokrank-cli/package.json"

cat > "$APP_DIR/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>TokRank</string>
  <key>CFBundleDisplayName</key><string>TokRank</string>
  <key>CFBundleIdentifier</key><string>dev.valox.tokrank</string>
  <key>CFBundleVersion</key><string>1.0.0</string>
  <key>CFBundleShortVersionString</key><string>1.0.0</string>
  <key>CFBundleExecutable</key><string>TokRank</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
PLIST

# Ad-hoc sign so Gatekeeper handles local launches cleanly
codesign --force --deep --sign - "$APP_DIR" 2>/dev/null || true

# Build drag-and-drop DMG installer with /Applications link
mkdir -p "$DMG_STAGE"
cp -R "$APP_DIR" "$DMG_STAGE/TokRank.app"
ln -s /Applications "$DMG_STAGE/Applications"
hdiutil create -volname "TokRank" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_OUT" >/dev/null
rm -rf "$DMG_STAGE"

echo "Built native app: $APP_DIR"
echo "Built DMG installer: $DMG_OUT"
