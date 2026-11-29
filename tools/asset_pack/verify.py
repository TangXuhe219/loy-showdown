# -*- coding: utf-8 -*-
"""素材包完整性校验：索引 ↔ 文件一致、文件名合法、图片可解码。

用法: python -I tools/asset_pack/verify.py [包目录]
"""
from __future__ import annotations

import csv
import os
import re
import sys
from collections import Counter
from pathlib import Path

from PIL import Image

ILLEGAL = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
MAX_NAME = 120


def main(pack_dir: str) -> int:
    base = Path(pack_dir).resolve()
    csv_path = base / "INDEX.csv"
    if not csv_path.is_file():
        print(f"FAIL 找不到索引: {csv_path}")
        return 1

    with open(csv_path, encoding="utf-8-sig") as fp:
        rows = list(csv.DictReader(fp))
    print(f"索引条目: {len(rows)}")

    problems: list[str] = []

    # 1) 索引 → 文件
    missing = [r["file"] for r in rows if not (base / r["file"]).is_file()]
    if missing:
        problems.append(f"缺失文件 {len(missing)} 个，示例 {missing[:3]}")

    # 2) 文件 → 索引（无多余图片）
    indexed = {r["file"] for r in rows}
    on_disk = {
        str(p.relative_to(base)).replace(os.sep, "/")
        for p in base.rglob("*")
        if p.suffix.lower() in (".webp", ".png")
    }
    extra = on_disk - indexed
    if extra:
        problems.append(f"索引外多余图片 {len(extra)} 个，示例 {sorted(extra)[:3]}")

    # 3) 文件名合法性
    bad_chars = [r["file"] for r in rows if ILLEGAL.search(Path(r["file"]).name)]
    if bad_chars:
        problems.append(f"非法字符文件名 {len(bad_chars)} 个，示例 {bad_chars[:3]}")
    too_long = [r["file"] for r in rows if len(Path(r["file"]).name) > MAX_NAME]
    if too_long:
        problems.append(f"超长文件名 {len(too_long)} 个，示例 {too_long[:3]}")

    # 4) 重复 file
    dup = [k for k, v in Counter(r["file"] for r in rows).items() if v > 1]
    if dup:
        problems.append(f"索引重复 file {len(dup)} 个")

    # 5) 必要字段
    no_name = [r["file"] for r in rows if not r.get("name")]
    if no_name:
        problems.append(f"缺 name 字段 {len(no_name)} 个")

    # 6) 图片可解码（全量，失败即报）
    broken = []
    dims = Counter()
    for rec in rows:
        path = base / rec["file"]
        if not path.is_file():
            continue
        try:
            with Image.open(path) as im:
                im.load()
                dims[f"{im.size[0]}x{im.size[1]}"] += 1
        except Exception as exc:  # noqa: BLE001
            broken.append(f"{rec['file']}: {exc}")
    if broken:
        problems.append(f"图片损坏 {len(broken)} 个，示例 {broken[:2]}")

    print("尺寸分布 top5:", dims.most_common(5))
    print("类别分布:", dict(Counter(r["category"] for r in rows)))

    if problems:
        for p in problems:
            print("FAIL", p)
        return 1
    print("PASS 索引/文件/命名/解码 全部一致")
    return 0


if __name__ == "__main__":
    target = sys.argv[1] if len(sys.argv) > 1 else "dist_asset_pack"
    raise SystemExit(main(target))
