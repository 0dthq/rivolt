#!/usr/bin/env python3
"""Builds ios/Rivolt/Icons.xcassets from web/src/icons/set/*.svg, the one place the UI icons are drawn (web and iPhone).

    python3 ios/design/generate_icons.py          # write the catalog and the licence
    python3 ios/design/generate_icons.py --check  # fail if they differ from the SVG files

One file per meaning, named as AppIcon (ios/Rivolt/Theme/AppIcon.swift) names it; `-on` is the selected state. To change the
icon set, change the SVG files and run this. A new meaning also needs an AppIcon case (AppIconTests checks the two agree).

Each icon is a custom symbol (a .symbolset), so it takes its size from the font as text does. The set has one weight, so
only the regular symbol is given, drawn the same at all three symbol scales (an image scale set around it must not lose or
resize it); its paths are the web's, placed in Apple's symbol template.
"""
import json
import pathlib
import re
import sys

root = pathlib.Path(__file__).resolve().parents[2]
source = root / "web" / "src" / "icons" / "set"
catalog = root / "ios" / "Rivolt" / "Icons.xcassets"
# In the app bundle for Settings > Acknowledgements.
licence = root / "ios" / "Rivolt" / "Resources" / "LICENSE-MingCute.txt"
# The template's measures at its 100 pt size: the set's 24-unit box is BOX units wide, centred on the middle of the capitals.
# AppIconView turns a box side in points into a font size with the same BOX / 100.
BOX, BASELINE, CAPLINE, LEFT = 106.0, 1126.0, 1055.54, 1391.3


def contents(extra: dict) -> str:
    return json.dumps({**extra, "info": {"author": "xcode", "version": 1}}, indent=2) + "\n"


def symbol(svg: str, name: str) -> str:
    paths = re.findall(r'<path\b[^>]*?\sd="([^"]*)"', svg)
    if 'viewBox="0 0 24 24"' not in svg or not paths or len(paths) != len(re.findall(r"<(?!/|svg\b)", svg)):
        sys.exit(f"{name}: not a 24x24 SVG of paths only")
    scale = BOX / 24
    right = LEFT + BOX
    drawn = "".join(f'      <path d="{d}"/>\n' for d in paths)
    guide = 'style="fill:none;stroke:#27aae1;stroke-width:0.5"'
    margin = 'style="fill:none;stroke:#00aeef;stroke-width:0.5"'
    guides, symbols = [], []
    # The template's scales, one baseline 430 below the other; each gets the same drawing.
    for size, baseline in (("S", BASELINE - 430), ("M", BASELINE), ("L", BASELINE + 430)):
        capline = baseline - (BASELINE - CAPLINE)
        top = (baseline + capline) / 2 - BOX / 2
        guides.append(f'    <line id="Baseline-{size}" x1="263" x2="3036" y1="{baseline:g}" y2="{baseline:g}" {guide}/>\n')
        guides.append(f'    <line id="Capline-{size}" x1="263" x2="3036" y1="{capline:g}" y2="{capline:g}" {guide}/>\n')
        for side, x in (("left", f"{LEFT}"), ("right", f"{right:.2f}")):
            guides.append(f'    <line id="{side}-margin-Regular-{size}" x1="{x}" x2="{x}" y1="{baseline - 96:g}" y2="{baseline + 24:g}" {margin}/>\n')
        symbols.append(f'    <g id="Regular-{size}" transform="matrix({scale:.5f} 0 0 {scale:.5f} {LEFT} {top:.2f})">\n{drawn}    </g>\n')
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="3300" height="2200">
  <g id="Notes">
    <rect id="artboard" x="0" y="0" width="3300" height="2200" style="fill:white"/>
    <text id="template-version" x="2000" y="1933">Template v.3.0</text>
  </g>
  <g id="Guides">
{"".join(guides)}  </g>
  <g id="Symbols">
{"".join(symbols)}  </g>
</svg>
"""


def wanted() -> dict:
    """Every file the generator owns, with its text."""
    svgs = sorted(source.glob("*.svg"))
    if not svgs:
        sys.exit(f"no SVG files in {source}")
    files = {
        catalog / "Contents.json": contents({}),
        # The namespace keeps names like "add" or "map" clear of every other asset: Image("Icons/add").
        catalog / "Icons" / "Contents.json": contents({"properties": {"provides-namespace": True}}),
        licence: (source / "LICENSE").read_text(),
    }
    for svg in svgs:
        folder = catalog / "Icons" / f"{svg.stem}.symbolset"
        files[folder / svg.name] = symbol(svg.read_text(), svg.name)
        files[folder / "Contents.json"] = contents({"symbols": [{"filename": svg.name, "idiom": "universal"}]})
    return files


def main() -> None:
    files = wanted()
    present = [p for p in catalog.rglob("*") if p.is_file() and p.name != ".DS_Store"]
    extra = [p for p in present if p not in files]
    changed = [p for p, text in files.items() if not p.is_file() or p.read_text() != text]
    if "--check" in sys.argv[1:]:
        if extra or changed:
            for p in changed:
                print(f"differs from the SVG files: {p.relative_to(root)}")
            for p in extra:
                print(f"has no SVG file: {p.relative_to(root)}")
            sys.exit("run python3 ios/design/generate_icons.py")
        print("the icon catalog matches the SVG files")
        return
    for p in extra:
        p.unlink()
    for p, text in files.items():
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)
    # A removed icon leaves its empty folder behind.
    for d in sorted((p for p in catalog.rglob("*") if p.is_dir()), reverse=True):
        if not any(d.iterdir()):
            d.rmdir()
    print(f"wrote {len(files)} files; {len(extra)} removed")


if __name__ == "__main__":
    main()
