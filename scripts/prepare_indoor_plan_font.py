"""Build or check the indoor viewer's Noto Sans CJK TC subset."""

import argparse
import json
from pathlib import Path
from unicodedata import category

from fontTools import subset
from fontTools.ttLib import TTFont


def label_codepoints(data):
    labels = []
    for file in ("cuhk-indoor.json", "cuhk-mtr-indoor.json"):
        snapshot = json.loads((data / file).read_text(encoding="utf-8"))
        labels.extend(snapshot.get("venue", {}).get(key) or "" for key in ("name", "localName"))
        for venue in snapshot.get("venues", []):
            labels.append(venue["name"])
            for building in venue["buildings"]:
                labels.extend(building.get("names", {}).get(key) or "" for key in ("en", "zh-Hant"))
        for feature in snapshot["features"]:
            props = feature["properties"]
            if props["kind"] in ("floor", "unit", "place", "gate"):
                labels.extend(props.get(key) or "" for key in ("name", "localName", "name:zh-Hant"))
    return {ord(char) for label in labels for char in label if ord(char) > 127 and category(char) != "Cf"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--source", type=Path, help="Path to NotoSansCJKtc-Regular.otf")
    action.add_argument("--check", action="store_true", help="Verify the committed subset covers the snapshots")
    args = parser.parse_args()

    public = Path(__file__).resolve().parents[1] / "public"
    output = public / "fonts/indoor-plan-chinese.woff"
    codepoints = label_codepoints(public / "data")
    with TTFont(output if args.check else args.source, recalcTimestamp=False) as font:
        if missing := codepoints - font.getBestCmap().keys():
            parser.error("Missing glyphs: " + "".join(map(chr, sorted(missing))))
        if not args.check:
            subsetter = subset.Subsetter()
            subsetter.populate(unicodes=codepoints)
            subsetter.subset(font)
            font.flavor = "woff"
            font.save(output)


if __name__ == "__main__":
    main()
