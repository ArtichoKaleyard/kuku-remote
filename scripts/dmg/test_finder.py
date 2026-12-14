"""Read both layouts with independent parsers (test dependencies only)."""

import io
import struct
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from ds_store import DSStore
from mac_alias import Alias

import finder

ART = Path(__file__).resolve().parents[2] / "assets" / "dmg"
ROOT = SimpleNamespace(st_birthtime=1767225600, st_ino=2)
IMAGE = SimpleNamespace(st_birthtime=1767225629, st_ino=458)


class FinderTest(unittest.TestCase):
    def test_full_and_lite(self):
        for volume in ("KuKu Remote", "KuKu Remote Lite"):
            with self.subTest(volume=volume):
                data = finder.layout(volume, ROOT, IMAGE)
                with DSStore.open(io.BytesIO(data), "r") as db:
                    self.assertEqual(db["."]["bwsp"]["WindowBounds"], "{{180, 120}, {660, 390}}")
                    self.assertFalse(db["."]["bwsp"]["ShowToolbar"])
                    self.assertEqual(db["."]["icvl"], (b"type", b"icnv"))
                    icons = db["."]["icvp"]
                    self.assertEqual(icons["iconSize"], 112)
                    self.assertEqual(icons["arrangeBy"], "none")
                    self.assertEqual(icons["backgroundType"], 2)
                    self.assertEqual(db[volume + ".app"]["Iloc"], (161, 192))
                    self.assertEqual(db["Applications"]["Iloc"], (499, 192))
                    raw = icons["backgroundImageAlias"]
                    alias = Alias.from_bytes(raw)
                    self.assertEqual(alias.to_bytes(), raw)
                    self.assertEqual(alias.volume.name, volume)
                    self.assertEqual(alias.volume.posix_path, "/Volumes/" + volume)
                    self.assertEqual(alias.volume.creation_date.timestamp(), ROOT.st_birthtime)
                    self.assertEqual(alias.target.posix_path, "/.background.tiff")
                    self.assertEqual(alias.target.creation_date.timestamp(), IMAGE.st_birthtime)
                    self.assertEqual(alias.target.folder_cnid, ROOT.st_ino)
                    self.assertEqual(alias.target.cnid, IMAGE.st_ino)

    def test_retina_pair(self):
        for name, scale in (("install.png", 1), ("install@2x.png", 2)):
            data = (ART / name).read_bytes()
            self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
            self.assertEqual(struct.unpack_from(">II", data, 16), (660 * scale, 390 * scale))
            x, y, unit = struct.unpack_from(">IIB", data, data.index(b"pHYs") + 4)
            self.assertEqual((x, unit), (y, 1))
            self.assertAlmostEqual(x * 0.0254, 72 * scale, delta=0.1)

    def test_reject_unexpected_volume_and_oversized_record(self):
        with self.assertRaises(ValueError):
            finder.layout("other", ROOT, IMAGE)
        with self.assertRaises(ValueError):
            finder.store([(".", b"icvp", b"blob", bytes(4096))])

    def test_unmounted_stage_is_not_the_image(self):
        with tempfile.TemporaryDirectory() as stage, self.assertRaises(ValueError):
            finder.mounted_layout(Path(stage), "KuKu Remote")


if __name__ == "__main__":
    unittest.main()
