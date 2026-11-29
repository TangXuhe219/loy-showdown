#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""立绘资源补齐（B4-8 像素级对齐批 · D1 · 2026-11-03）。

背景：`assets/sprites/pets/*.png` 是立绘的**旧路径**（74 个），资源迁移到标准路径
`assets/images/sprites/pets/*.webp` 时漏了一批（52 个未进标准路径），其中包含 S5 新精灵
（滴廿豚/滴溜豚等）。Android `PetSpriteImage` 只认 `images/sprites/pets/JL_{pinyin}.webp`，
故这些精灵在列表/队伍/广场全部回退灰爪印（用户「观感差」的最大单点）。

本脚本：读旧路径 png → 转 webp（保持原像素尺寸、无损以外的高质量）→ 写入标准路径。
已存在同名 webp 则跳过（不覆盖既有资源）。幂等，可重复运行。

用法：
    python tools/migrate_legacy_sprites.py --dry-run   # 只列清单
    python tools/migrate_legacy_sprites.py             # 实际转换
退出码：0 成功（含 0 个待转）。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
LEGACY_DIR = ROOT / "assets" / "sprites" / "pets"
TARGET_DIR = ROOT / "assets" / "images" / "sprites" / "pets"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true", help="只列出待转换文件")
    ap.add_argument("--quality", type=int, default=90, help="webp 质量（默认 90）")
    args = ap.parse_args()

    if not LEGACY_DIR.is_dir():
        print(f"[skip] 旧路径不存在：{LEGACY_DIR}")
        return 0
    TARGET_DIR.mkdir(parents=True, exist_ok=True)

    pending: list[Path] = []
    for png in sorted(LEGACY_DIR.glob("*.png")):
        target = TARGET_DIR / (png.stem + ".webp")
        if not target.exists():
            pending.append(png)

    print(f"旧路径 png：{len(list(LEGACY_DIR.glob('*.png')))} 个")
    print(f"标准路径已有 webp：{len(list(TARGET_DIR.glob('*.webp')))} 个")
    print(f"待补齐：{len(pending)} 个")

    if args.dry_run:
        for p in pending:
            print(f"  → {p.stem}.webp")
        return 0

    ok = failed = 0
    for png in pending:
        target = TARGET_DIR / (png.stem + ".webp")
        try:
            with Image.open(png) as im:
                # 保留原始像素尺寸（不缩放：立绘由调用方按容器 contain）
                im.save(target, "WEBP", quality=args.quality, method=6)
            ok += 1
        except Exception as exc:  # noqa: BLE001 —— 单文件失败不阻断整批
            failed += 1
            print(f"[fail] {png.name}: {exc}")

    print(f"完成：转换 {ok} 个，失败 {failed} 个 → {TARGET_DIR}")
    print("下一步：运行 tools/sync_android_asset_maps.py 同步 Kotlin 映射表")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
