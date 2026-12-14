#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 4 ]]; then
  echo "Usage: $0 <binary-path> <version> <amd64|arm64> <output-deb-path>" >&2
  exit 2
fi

BIN_PATH="$1"
VERSION="$2"
DEB_ARCH="$3"
OUT_DEB="$4"

if [[ ! -f "$BIN_PATH" ]]; then
  echo "ERROR: Binary not found: $BIN_PATH" >&2
  exit 1
fi

case "$DEB_ARCH" in
  amd64|arm64) ;;
  *)
    echo "ERROR: Unsupported Debian architecture '$DEB_ARCH' (expected amd64 or arm64)" >&2
    exit 1
    ;;
esac

# Normalize 4-segment X.Y.Z.BBBB into Debian-safe version string
DEB_VER="$(printf '%s' "$VERSION" | tr -cd '0-9A-Za-z.+:~-' | sed 's/^[^0-9]*/0.1.8./')"
PKG_ROOT="$(mktemp -d)"
trap 'rm -rf "$PKG_ROOT"' EXIT

mkdir -p \
  "$PKG_ROOT/DEBIAN" \
  "$PKG_ROOT/usr/bin" \
  "$PKG_ROOT/usr/share/applications" \
  "$PKG_ROOT/usr/share/icons/hicolor/scalable/apps"

install -m 0755 "$BIN_PATH" "$PKG_ROOT/usr/bin/kuku-remote-lite"

cat > "$PKG_ROOT/usr/share/applications/kuku-remote-lite.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=KuKu Remote Lite
Name[zh_CN]=KuKu 远程 Lite
GenericName=Remote Desktop Host & Controller
GenericName[zh_CN]=轻量远程控制与被控端
Comment=CPU-rendered lightweight KuKu Remote desktop client (zero WebKitGTK, glibc 2.31+)
Comment[zh_CN]=免 WebKitGTK 的轻量级远程桌面主控与被控端（兼容银河麒麟 V10 / 统信 UOS）
Exec=/usr/bin/kuku-remote-lite
Icon=kuku-remote-lite
Terminal=false
Categories=Network;RemoteAccess;Utility;
StartupNotify=true
EOF

cat > "$PKG_ROOT/usr/share/icons/hicolor/scalable/apps/kuku-remote-lite.svg" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="28" fill="#2563EB"/>
  <path d="M38 30h16v30l28-30h20L70 64l34 34H84L54 66v32H38V30z" fill="#FFFFFF"/>
</svg>
EOF

INSTALLED_KB="$(du -sk "$PKG_ROOT/usr" | awk '{print $1}')"

cat > "$PKG_ROOT/DEBIAN/control" <<EOF
Package: kuku-remote-lite
Version: ${DEB_VER}
Section: net
Priority: optional
Architecture: ${DEB_ARCH}
Maintainer: KuKuVM Team <support@kukuvm.com>
Installed-Size: ${INSTALLED_KB}
Depends: libc6 (>= 2.31), libx11-6, libfontconfig1
Homepage: https://remote.kukuvm.com
Description: Lightweight CPU-rendered KuKu Remote desktop host & controller
 Zero WebKitGTK/GTK3 runtime dependency; compatible with Kylin V10 SP1,
 UOS, openKylin, and Ubuntu 20.04+ (glibc >= 2.31).
EOF

chmod 0755 "$PKG_ROOT/DEBIAN"
mkdir -p "$(dirname "$OUT_DEB")"
dpkg-deb --build --root-owner-group "$PKG_ROOT" "$OUT_DEB"
echo "Built $OUT_DEB ($(du -h "$OUT_DEB" | awk '{print $1}'))"
