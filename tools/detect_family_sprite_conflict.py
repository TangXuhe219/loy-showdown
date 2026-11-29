#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""家族内立绘错配检查（B4-8 数据正确性批 · 2026-11-03）。

判据：**同一家族内不同精灵**（如魔力猫 / 叶冕魔力猫 / 武斗酷猫）的立绘应当互不相同；
若映射解析出的两张图 dhash 完全相同，则至少有一个指错（实证案例：
`武斗酷猫|leader|` → `JL_wudoukumao_f3158.webp`，该文件实为魔力猫）。

排除：同一精灵的不同形态（default / leader / variant / _yise）本就可能共用图
（形态专属立绘缺失时的资源债），不计入错配。

用法：python tools/detect_family_sprite_conflict.py [--md out.md]
"""
from __future__ import annotations

import argparse
import re
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SPRITE_DIR = ROOT / "assets" / "images" / "sprites" / "pets"
DB = ROOT / "assets" / "seed_data" / "seed_rust.db"
MAP_KT = ROOT / "android" / "core" / "data" / "src" / "main" / "java" / "com" / "loyshowdown" / "core" / "data" / "constants" / "PetAssetMap.kt"
MAP_LINE = re.compile(r'"([^"|]+)\|([^"|]*)\|([^"|]*)"\s+to\s+"([^"]+)"')


def dhash(path: Path, size: int = 8) -> int | None:
    try:
        with Image.open(path) as im:
            im = im.convert("L").resize((size + 1, size), Image.Resampling.LANCZOS)
            px = list(im.get_flattened_data()) if hasattr(im, "get_flattened_data") else list(im.getdata())
    except Exception:
        return None
    bits = 0
    i = 0
    for row in range(size):
        for col in range(size):
            if px[row * (size + 1) + col] > px[row * (size + 1) + col + 1]:
                bits |= 1 << i
            i += 1
    return bits


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--md")
    args = ap.parse_args()

    # family → {pet_name}
    con = sqlite3.connect(DB)
    fam_pets: dict[str, set[str]] = defaultdict(set)
    for fam, name in con.execute("select distinct family_id, pet_name from pet_forms"):
        if fam:
            fam_pets[fam].add(name)
    con.close()

    # PetAssetMap：key → pinyin
    entries = [
        (m.group(1), m.group(2), m.group(4))
        for m in MAP_LINE.finditer(MAP_KT.read_text(encoding="utf-8"))
    ]

    hashes: dict[str, int | None] = {}
    def h(p: str) -> int | None:
        if p not in hashes:
            f = SPRITE_DIR / f"JL_{p}.webp"
            hashes[p] = dhash(f) if f.exists() else None
        return hashes[p]

    conflicts = []
    for fam, pets in fam_pets.items():
        if len(pets) < 2:
            continue
        # 该家族每个精灵 → 其各形态解析出的 pinyin 集合
        per_pet: dict[str, set[str]] = defaultdict(set)
        for name, _ftype, pinyin in entries:
            if name in pets:
                per_pet[name].add(pinyin)
        names = sorted(per_pet)
        for i, a in enumerate(names):
            for b in names[i + 1:]:
                for pa in per_pet[a]:
                    for pb in per_pet[b]:
                        ha, hb = h(pa), h(pb)
                        if ha is None or hb is None or ha != hb:
                            continue
                        conflicts.append((fam, a, pa, b, pb))

    print(f"家族 {len(fam_pets)} 个；跨精灵同图冲突 {len(conflicts)} 组")
    for fam, a, pa, b, pb in conflicts[:40]:
        print(f"  {fam}: {a}({pa})  ==  {b}({pb})")

    if args.md:
        out = Path(args.md)
        lines = [
            "# 家族内立绘错配检查（自动生成）",
            "",
            f"- 家族：{len(fam_pets)}；**同家族不同精灵指向同一张图：{len(conflicts)} 组**",
            "",
            "> 判据：同家族不同精灵的立绘不应相同；相同则至少一方指错。",
            "> 同精灵多形态共用图属资源债，不在本表。",
            "",
            "| 家族 | 精灵 A | 图 A | 精灵 B | 图 B |",
            "|---|---|---|---|---|",
        ]
        for fam, a, pa, b, pb in conflicts:
            lines.append(f"| {fam} | {a} | `{pa}` | {b} | `{pb}` |")
        out.write_text("\n".join(lines) + "\n", encoding="utf-8")
        print(f"\n报告：{out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
