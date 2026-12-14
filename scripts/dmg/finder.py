"""Write the Finder view of an HFS+ installer without Apple Events or pip.

Only handles the two KuKu images: one background file at the volume root
and two visible items. See the protocol references in assets/dmg/README.md.
"""

import os
import plistlib
import sys
from pathlib import Path
from struct import pack

BACKGROUND = ".background.tiff"
VOLUMES = ("KuKu Remote", "KuKu Remote Lite")


def background_alias(volume, root, image):
    """A v2 alias bound to the mounted HFS+ catalog, never the CI staging path."""
    def tag(key, value):
        return pack(">hH", key, len(value)) + value + bytes(len(value) % 2)

    def unicode_name(name):
        return pack(">H", len(name)) + name.encode("utf-16-be")

    # HFS+ stores creation times in seconds from 1904, not 1970.
    created = int(root.st_birthtime) + 2082844800
    saved = int(image.st_birthtime) + 2082844800
    vol, name = volume.encode("ascii"), BACKGROUND.encode("ascii")
    # Target kind: file. Both the Finder type and creator are unset.
    body = pack(">H28pI2sHI64pII8xhh16x", 0, vol, created, b"H+", 0, root.st_ino,
                name, image.st_ino, saved, -1, -1)
    body += b"".join((
        tag(0, vol), tag(16, pack(">Q", created << 16)), tag(17, pack(">Q", saved << 16)),
        tag(2, vol + b":" + name),
        tag(14, unicode_name(BACKGROUND)), tag(15, unicode_name(volume)),
        tag(18, b"/" + name), tag(19, b"/Volumes/" + vol), tag(-1, b""),
    ))
    return pack(">4xHH", 8 + len(body), 2) + body


def store(records):
    """Serialize a single leaf of Finder records, not a general .DS_Store editor."""
    entries = []
    for filename, key, kind, value in records:
        name = filename.encode("utf-16-be")
        if kind == b"blob":
            value = pack(">I", len(value)) + value
        entries.append(pack(">I", len(name) // 2) + name + key + kind + value)
    count = len(entries)
    page = pack(">II", 0, count) + b"".join(entries)
    if len(page) > 4096:
        raise ValueError("Installer layout no longer fits in one Finder page")

    # Bud1 offsets start after its 4-byte version. Each block address has
    # log2(block capacity) in its low five bits. Block 0 = allocator,
    # block 1 = tree header, block 2 = leaf. No user .DS_Store is ever read.
    header = pack(">I4sIII16x", 1, b"Bud1", 2048, 2048, 2048)
    tree = pack(">5I", 2, 0, count, 1, 4096)
    blocks = pack(">5I", 3, 0, 2048 | 11, 32 | 5, 8192 | 13) + bytes(253 * 4)
    directory = pack(">I5sI", 1, b"\x04DSDB", 1)
    free = b"".join(pack(">II", 1, 1 << n) if 6 <= n <= 30 and n not in (11, 13)
                    else pack(">I", 0) for n in range(32))
    return ((header + tree).ljust(2048 + 4, b"\0")
            + (blocks + directory + free).ljust(8192 - 2048, b"\0")
            + page.ljust(8192, b"\0"))


def layout(volume, root, image):
    if volume not in VOLUMES:
        raise ValueError(f"Unexpected volume: {volume}")
    window = {
        "WindowBounds": "{{180, 120}, {660, 390}}",
        "ShowStatusBar": False, "ContainerShowSidebar": False, "ShowSidebar": False,
        "ShowTabView": False, "ShowToolbar": False, "ShowPathbar": False,
        "SidebarWidth": 0, "PreviewPaneVisibility": False,
    }
    icons = {
        "viewOptionsVersion": 1, "backgroundType": 2,
        "backgroundImageAlias": background_alias(volume, root, image),
        "iconSize": 112.0, "textSize": 13.0, "arrangeBy": "none",
        "labelOnBottom": True, "showItemInfo": False, "showIconPreview": True,
        "gridOffsetX": 0.0, "gridOffsetY": 0.0, "gridSpacing": 100.0,
        "scrollPositionX": 0.0, "scrollPositionY": 0.0,
    }

    def position(x):
        return pack(">II6s2x", x, 192, b"\xff" * 6)

    # Sorted by case-insensitive filename, then by key. Iloc uses icon centers.
    return store([
        (".", b"bwsp", b"blob", plistlib.dumps(window, fmt=plistlib.FMT_BINARY)),
        (".", b"icvl", b"type", b"icnv"),
        (".", b"icvp", b"blob", plistlib.dumps(icons, fmt=plistlib.FMT_BINARY)),
        (".", b"vSrn", b"long", pack(">I", 1)),
        (".", b"vstl", b"type", b"icnv"),
        ("Applications", b"Iloc", b"blob", position(499)),
        (volume + ".app", b"Iloc", b"blob", position(161)),
    ])


def mounted_layout(mount, volume):
    mount = mount.resolve(strict=True)
    image = mount / BACKGROUND
    app = mount / (volume + ".app")
    if (not mount.is_mount() or not app.is_dir() or app.is_symlink()
            or not image.is_file() or image.is_symlink() or not image.stat().st_size
            or os.readlink(mount / "Applications") != "/Applications"):
        raise ValueError("Invalid DMG mount, app, background or Applications shortcut")
    return layout(volume, mount.stat(), image.stat())


if __name__ == "__main__":
    # Write into staging. Only the packaging script copies it to its own image.
    sys.stdout.buffer.write(mounted_layout(Path(sys.argv[1]), sys.argv[2]))
