"""Extend the New Asia print subset from the upstream Noto Sans TC variable TTF."""

import argparse
import json
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("font", type=Path, help="Path to NotoSansTC-VF.ttf")
    args = parser.parse_args()

    root = Path(__file__).resolve().parents[1]
    output = root / "public/fonts/na-print-chinese.woff"
    with TTFont(output) as previous:
        codepoints = set(previous.getBestCmap())

    campuses = [json.loads((root / f"public/data/{campus_id}.json").read_text(encoding="utf-8"))
                for campus_id in ("hkstp", "cuhk", "csw")]
    names = (feature.get(key) or "" for campus in campuses for feature in campus["features"]
             if feature["kind"] == "building" for key in ("name", "localName"))
    print_ui = (root / "components/na-college-print.tsx").read_text(encoding="utf-8")
    landing_zh = json.loads((root / "app/i18n/zh.json").read_text(encoding="utf-8"))
    landing_en = json.loads((root / "app/i18n/en.json").read_text(encoding="utf-8"))
    landing_ui = json.dumps(landing_zh, ensure_ascii=False) + landing_en["langSwitch"]["to"]
    vi_hk = json.loads((root / "public/data/vi-hk.json").read_text(encoding="utf-8"))
    vi_zh = "".join(
        f"{d['zh']}{d['broadAreaZh']}"
        + "".join(f"{o['zh']}{o['categoryZh']}{o['zhAddress']}" for o in d["orgs"])
        for d in vi_hk["districts"]
    )
    cctv = json.loads((root / "public/data/td-cctv.json").read_text(encoding="utf-8"))
    cctv_zh = "".join(camera.get("localName") or "" for camera in cctv["cameras"])
    codepoints.update(ord(char) for char in "".join(names) + print_ui + "涼亭" + landing_ui + vi_zh + cctv_zh if ord(char) > 127)

    with TTFont(args.font, recalcTimestamp=False) as font:
        if missing := codepoints - font.getBestCmap().keys():
            parser.error("Missing glyphs in source font: " + "".join(map(chr, sorted(missing))))
        instantiateVariableFont(font, {"wght": 500}, inplace=True)
        subsetter = subset.Subsetter()
        subsetter.populate(unicodes=codepoints)
        subsetter.subset(font)
        font.flavor = "woff"
        font.save(output)


if __name__ == "__main__":
    main()
