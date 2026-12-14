#!/usr/bin/env bash
# Shared by Full and Lite. Input is the existing private staging directory,
# with a signed .app and the Applications symlink. Neither is rewritten.
set -euo pipefail
stage="${1:?Missing staging directory}"
volume="${2:?Missing volume name}"
here="$(cd "$(dirname "$0")" && pwd)"
art="$here/../../assets/dmg"
scratch="$(mktemp -d "$(dirname "$stage")/.kuku-dmg-work.XXXXXX")"
mnt=""
attached=0
cleanup() {
  if [[ "$attached" == 1 ]]; then
    hdiutil detach "$mnt" >/dev/null || {
      echo "Could not detach $mnt; left temporary image at $scratch" >&2
      return
    }
  fi
  # Never recursively remove a mount point.
  if [[ -n "$mnt" ]]; then rmdir "$mnt" 2>/dev/null || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT

# Keep both scale factors in one image and reserve space on the writable disk.
tiffutil -cathidpicheck "$art/install.png" "$art/install@2x.png" -out "$stage/.background.tiff"
dd if=/dev/zero of="$stage/.DS_Store" bs=16388 count=1 2>/dev/null
hdiutil create -volname "$volume" -srcfolder "$stage" -fs HFS+ -format UDRW "$scratch/layout.dmg" >/dev/null
mnt="$(mktemp -d /tmp/kuku-dmg-view.XXXXXX)"
hdiutil attach -readwrite -nobrowse -noautoopen -mountpoint "$mnt" "$scratch/layout.dmg" >/dev/null
attached=1
# Bind the alias to the actual HFS+ file IDs and creation dates. There is
# no need for a logged-in desktop, Finder automation or a network download.
python3 -I "$here/finder.py" "$mnt" "$volume" > "$stage/.DS_Store"
cp "$stage/.DS_Store" "$mnt/.DS_Store"
hdiutil detach "$mnt" >/dev/null
attached=0
hdiutil convert "$scratch/layout.dmg" -format UDZO -imagekey zlib-level=6 -o "$stage/installer.dmg" >/dev/null
hdiutil verify "$stage/installer.dmg"
