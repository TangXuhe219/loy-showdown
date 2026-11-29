# -*- coding: utf-8 -*-
"""分析 named_only 51 张素材的升格可行性（映射表 value 反查 → 图鉴 form）。"""
import csv
import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def parse_ts_val2key(path):
    text = Path(path).read_text(encoding="utf-8")
    pat = re.compile(r"'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'")
    return {v.strip(): k.strip() for k, v in pat.findall(text)}


def main():
    val2key_big = parse_ts_val2key(REPO / "desktop/web/packages/web-app/src/data/petHeadBigMap.ts")
    val2key_head = parse_ts_val2key(REPO / "desktop/web/packages/web-app/src/data/petHeadMap.ts")
    pets = json.loads((REPO / "assets/seed_data/pets.json").read_text(encoding="utf-8"))["pets"]
    form_by_key = {}
    for fam in pets:
        for f in fam["forms"]:
            form_by_key[f"{f['pet_name']}|{f['form_type']}|{f.get('form_name') or ''}"] = f

    named = list(csv.DictReader(open(REPO / "exports/ml_avatar_pack_v1/audit/named_only_manifest.csv",
                                     encoding="utf-8-sig")))
    upgraded, remaining = [], []
    for r in named:
        stem = r["source_file"].split("/")[-1].replace(".webp", "")
        stem256 = stem if stem.startswith("headicon_256_") else stem.replace("headicon_", "headicon_256_", 1)
        key = val2key_big.get(stem256) or val2key_head.get(stem)
        if key and key in form_by_key:
            f = form_by_key[key]
            upgraded.append((r["label_file"], r["pet_name"], r["form_name"],
                             f["id"], f["form_name"], f.get("game_base_conf_id")))
        else:
            remaining.append((r["label_file"], r["pet_name"], stem))

    print(f"named 可升格: {len(upgraded)}/51")
    for u in upgraded:
        print("  ", u)
    print(f"\n仍挂不上: {len(remaining)}")
    import collections
    print("  按精灵:", dict(collections.Counter(p for _, p, _ in remaining)))
    for r in remaining:
        print("  ", r)


if __name__ == "__main__":
    main()
