# macOS installer artwork

The two macOS packagers keep real Finder items for the signed app and
`/Applications`. Only the instructions, arrow and signal lines are artwork.
The light paper leaves both filename areas clear, including the Lite suffix.
No Finder automation, external download or additional release dependency is
needed. The view is written on the temporary HFS+ image before UDZO compression,
so the background alias refers to that filesystem, not the CI workspace.

To change the artwork, edit `install.svg` (Noto Sans CJK SC Bold and Inter
Regular) and regenerate the two checked-in rasters from this directory:

```sh
for size in 660 1320; do
  file=install.png
  if [ "$size" = 1320 ]; then file=install@2x.png; fi
  inkscape install.svg -w "$size" --export-png-use-dithering=false \
    --export-png-compression=9 --export-png-color-mode=RGB_8 -o "$file"
done
```

For the independent format tests only (Python 3.11+, from the repo root):

```sh
envdir="$(mktemp -d)"
python3 -m venv "$envdir"
"$envdir/bin/pip" install ds-store==1.3.4 mac-alias==2.2.4
"$envdir/bin/python" scripts/dmg/test_finder.py
```

For native validation run the existing signed Full and Lite packagers. Each
compares Finder metadata and artwork against the read-only image, checks the
Applications symlink and verifies the app signature before replacing the output.
Open both images in Finder on a clean Mac, check light and dark appearances,
standard and Retina scaling, Chinese and English labels, and drag the real app
to Applications. Do not treat a rendering or a parser test as a Finder test.

Format references: [Finder records and allocation](https://metacpan.org/dist/Mac-Finder-DSStore/view/DSStoreFormat.pod),
[alias records](https://github.com/dmgbuild/mac_alias),
[dmgbuild window settings](https://github.com/dmgbuild/dmgbuild/blob/main/src/dmgbuild/core.py).
