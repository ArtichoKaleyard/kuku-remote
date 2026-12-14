#!/usr/bin/env bash
set -euo pipefail

# Packages a single `kuku-remote-lite` macOS binary into a signed `KuKu Remote Lite.app`
# bundle (`LSMinimumSystemVersion = 11.0`), creates an HFS+ `.dmg`, and optionally packs `.app.tar.gz`.
#
# Usage:
#   scripts/package-macos-lite-dmg.sh <binary_path> <output_dmg_path> [output_app_tar_gz_path]

BIN_PATH="${1:?Usage: package-macos-lite-dmg.sh <binary_path> <output_dmg_path> [output_app_tar_gz_path]}"
OUT_DMG="${2:?Usage: package-macos-lite-dmg.sh <binary_path> <output_dmg_path> [output_app_tar_gz_path]}"
OUT_TAR="${3:-}"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_VERSION="${KUKU_APP_VERSION:-$(tr -d '[:space:]' < "$REPO_ROOT/VERSION" 2>/dev/null || echo '0.1.0')}"
SHORT_VERSION="$(cut -d. -f1-3 <<<"$APP_VERSION")"
BUNDLE_ID="com.kukuvm.remote.lite"
MIN_SYS_VER="${MACOSX_DEPLOYMENT_TARGET:-11.0}"

if [[ ! -f "$BIN_PATH" ]]; then
  echo "ERROR: kuku-remote-lite binary not found at $BIN_PATH" >&2
  exit 1
fi

if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  SIGN_IDENTITY="$APPLE_SIGNING_IDENTITY"
elif [[ -f "$REPO_ROOT/scripts/ensure-macos-codesign-cert.sh" ]]; then
  SIGN_IDENTITY="$(bash "$REPO_ROOT/scripts/ensure-macos-codesign-cert.sh")"
else
  SIGN_IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | awk '/"/{print $2; exit}')"
  if [[ -z "$SIGN_IDENTITY" || "$SIGN_IDENTITY" == "-" ]]; then
    echo "ERROR: APPLE_SIGNING_IDENTITY is required (ad-hoc '-' signing breaks macOS TCC permissions)." >&2
    exit 1
  fi
fi

ICON_SRC=""
for cand in \
  "$REPO_ROOT/kuku-remote/src-tauri/icons/icon.icns" \
  "$REPO_ROOT/src-tauri/icons/icon.icns" \
  "$REPO_ROOT/assets/icon.icns"
do
  if [[ -f "$cand" ]]; then
    ICON_SRC="$cand"
    break
  fi
done

mkdir -p "$(dirname "$OUT_DMG")"
WORK_DIR="$(mktemp -d "$(dirname "$OUT_DMG")/.kuku-lite-dmg-stage.XXXXXX")"
VERIFY_MNT=""
cleanup() {
  if [[ -n "$VERIFY_MNT" ]] && mount | grep -q "$VERIFY_MNT"; then
    hdiutil detach "$VERIFY_MNT" -force >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK_DIR" ${VERIFY_MNT:+"$VERIFY_MNT"}
}
trap cleanup EXIT

APP_NAME="KuKu Remote Lite.app"
APP_DIR="$WORK_DIR/$APP_NAME"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

install -m 0755 "$BIN_PATH" "$APP_DIR/Contents/MacOS/kuku-remote-lite"
if [[ -n "$ICON_SRC" ]]; then
  cp "$ICON_SRC" "$APP_DIR/Contents/Resources/icon.icns"
fi

cat > "$APP_DIR/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>English</string>
  <key>CFBundleDisplayName</key>
  <string>KuKu Remote Lite</string>
  <key>CFBundleExecutable</key>
  <string>kuku-remote-lite</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>KuKu Remote Lite</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${SHORT_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${APP_VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>${MIN_SYS_VER}</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
  <key>NSScreenCaptureUsageDescription</key>
  <string>KuKu Remote Lite requires Screen Recording access to share this Mac screen during remote support sessions.</string>
  <key>NSAppleEventsUsageDescription</key>
  <string>KuKu Remote Lite requires accessibility and input control permissions for remote keyboard and mouse control.</string>
</dict>
</plist>
PLIST

export COPYFILE_DISABLE=1
find "$APP_DIR" \( -name '._*' -o -name '.DS_Store' \) -delete 2>/dev/null || true

echo "==> Signing KuKu Remote Lite.app (Identifier=${BUNDLE_ID}, LSMinimumSystemVersion=${MIN_SYS_VER})..."
codesign --force --deep --sign "$SIGN_IDENTITY" --identifier "$BUNDLE_ID" "$APP_DIR"
codesign --verify --deep --strict --verbose=2 "$APP_DIR"

CS_INFO="$(codesign -dvvv "$APP_DIR" 2>&1)"
if ! grep -q "Identifier=${BUNDLE_ID}" <<<"$CS_INFO"; then
  echo "ERROR: KuKu Remote Lite.app Identifier mismatch!" >&2
  exit 1
fi
if grep -q "Info.plist=not bound" <<<"$CS_INFO"; then
  echo "ERROR: KuKu Remote Lite.app Info.plist is not bound!" >&2
  exit 1
fi

if [[ -n "$OUT_TAR" ]]; then
  mkdir -p "$(dirname "$OUT_TAR")"
  tar -cf - -C "$WORK_DIR" "$APP_NAME" | gzip -n -6 > "$OUT_TAR"
fi

ln -s /Applications "$WORK_DIR/Applications"
bash "$REPO_ROOT/scripts/dmg/build.sh" "$WORK_DIR" "KuKu Remote Lite"

VERIFY_MNT="$(mktemp -d "/tmp/kuku-lite-dmg-verify.XXXXXX")"
hdiutil attach -readonly -nobrowse -mountpoint "$VERIFY_MNT" "$WORK_DIR/installer.dmg" >/dev/null
cmp "$WORK_DIR/.DS_Store" "$VERIFY_MNT/.DS_Store"
cmp "$WORK_DIR/.background.tiff" "$VERIFY_MNT/.background.tiff"
[[ "$(readlink "$VERIFY_MNT/Applications")" == /Applications ]]
codesign --verify --deep --strict --verbose=2 "$VERIFY_MNT/$APP_NAME"
hdiutil detach "$VERIFY_MNT" >/dev/null 2>&1 || hdiutil detach "$VERIFY_MNT" -force >/dev/null 2>&1 || true
rmdir "$VERIFY_MNT" 2>/dev/null || true
VERIFY_MNT=""

mv -f "$WORK_DIR/installer.dmg" "$OUT_DMG"
ls -lh "$OUT_DMG"
