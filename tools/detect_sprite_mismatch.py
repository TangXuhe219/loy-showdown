#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""立绘错配检测（B4-8 数据正确性批 · 2026-11-03）。

背景（用户反馈）：「滴廿豚/滴溜豚特性一样」「武斗酷猫等部分首领形态立绘不对」。
立绘一侧已验证：`JL_wudoukumao.webp` 是真正的武斗酷猫，而映射表把
`武斗酷猫|leader|` 指向 `JL_wudoukumao_f3158.webp`（该文件实为魔力猫的图）⇒ 显示错配。

本脚本用感知哈希（dhash）找出两类可疑项：
1. **跨精灵同图**：两个不同拼音的立绘文件视觉相同 —— 大概率是抓取/搬迁时串了
   （排除同家族默认形态与 _yise 异色这类「本该相似」的情况仅做提示，不自动判定）；
2. **_f{id} 版本与自身默认形态同图**：形态专属立绘抓成了默认形态图（如 f3158 案例）。

用法：
    python tools/detect_sprite_mismatch.py            # 列可疑组
    python tools/detect_sprite_mismatch.py --md out.md
退出码 0（仅报告，不阻断）。
"""
from __future__ import annotations

import argparse
import re
import sys
from collections import defaultdict
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SPRITE_DIR = ROOT / "assets" / "images" / "sprites" / "pets"
MAP_KT = ROOT / "android" / "core" / "data" / "src" / "main" / "java" / "com" / "loyshowdown" / "core" / "data" / "constants" / "PetAssetMap.kt"

# 映射行形如：  "武斗酷猫|leader|" to "wudoukumao_f3158",
MAP_LINE = re.compile(r'"([^"|]+)\|([^"|]*)\|([^"|]*)"\s+to\s+"([^"]+)"')


def dhash(path: Path, size: int = 8) -> int | None:
    """Difference hash：转灰度缩放到 (size+1, size)，比较相邻像素。"""
    try:
        with Image.open(path) as im:
            im = im.convert("L").resize((size + 1, size), Image.Resampling.LANCZOS)
            pixels = list(im.getdata())
    except Exception:
        return None
    bits = 0
    idx = 0
    for row in range(size):
        for col in range(size):
            left = pixels[row * (size + 1) + col]
            right = pixels[row * (size + 1) + col + 1]
            bits |= (1 << idx) if left > right else 0
            idx += 1
    return bits


def hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


def load_map() -> list[tuple[str, str, str, str]]:
    """返回 [(petName, formType, formName, pinyin)]。"""
    if not MAP_KT.exists():
        return []
    text = MAP_KT.read_text(encoding="utf-8")
    return [(m.group(1), m.group(2), m.group(3), m.group(4)) for m in MAP_LINE.finditer(text)]


def main() -> int:
    try:  # Windows 控制台 GBK 无法输出箭头/中文混排时兜底
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--md", help="输出 Markdown 报告")
    ap.add_argument("--threshold", type=int, default=0, help="dhash 汉明距离阈值（默认 0 = 视觉完全相同；白底同类风格会误报，勿放宽过大）")
    args = ap.parse_args()

    entries = load_map()
    if not entries:
        print(f"[fail] 未读取到映射：{MAP_KT}")
        return 1

    # 拼音 → 引用它的精灵（判断「跨精灵」用）
    pinyin_owners: dict[str, list[str]] = defaultdict(list)
    for pet, ftype, fname, pinyin in entries:
        pinyin_owners[pinyin].append(f"{pet}|{ftype}|{fname}")

    files = sorted(SPRITE_DIR.glob("*.webp"))
    hashes: dict[str, int] = {}
    for f in files:
        h = dhash(f)
        if h is not None:
            hashes[f.stem] = h

    print(f"映射条目 {len(entries)}；立绘文件 {len(files)}；已算哈希 {len(hashes)}")

    # ── 1. 跨精灵同图（不同拼音，视觉相同）──────────────────────────────
    stems = sorted(hashes)
    cross: list[tuple[str, str, int]] = []
    for i, a in enumerate(stems):
        for b in stems[i + 1:]:
            # 跳过「同族默认 + 异色」这类合理的近似（_yise / _fxxx 后缀同源）
            base_a = re.sub(r"(_yise|_f\d+)$", "", a)
            base_b = re.sub(r"(_yise|_f\d+)$", "", b)
            if base_a == base_b:
                continue
            d = hamming(hashes[a], hashes[b])
            if d <= args.threshold:
                cross.append((a, b, d))

    # ── 2. _f{id} 版本与自身无后缀版本同图（形态图抓成默认图）──────────
    self_dup: list[tuple[str, str, int]] = []
    for stem in stems:
        m = re.match(r"(.+)_f\d+$", stem)
        if not m:
            continue
        base = m.group(1)
        if base in hashes:
            d = hamming(hashes[stem], hashes[base])
            if d <= args.threshold:
                self_dup.append((stem, base, d))

    print(f"\n[可疑 A] 跨精灵同图（汉明<={args.threshold}）：{len(cross)} 组")
    for a, b, d in cross[:40]:
        owners_a = pinyin_owners.get(a, [])[:2]
        owners_b = pinyin_owners.get(b, [])[:2]
        print(f"  d={d:2d}  {a}  <->  {b}    [{','.join(owners_a)}] vs [{','.join(owners_b)}]")

    print(f"\n[可疑 B] _f{{id}} 形态图与默认形态同图：{len(self_dup)} 组")
    for a, b, d in self_dup[:40]:
        owners_a = pinyin_owners.get(a, [])[:2]
        print(f"  d={d:2d}  {a}  ==  {b}    [{','.join(owners_a)}]")

    if args.md:
        out = Path(args.md)
        lines = [
            "# 立绘错配检测（自动生成）",
            "",
            f"- 映射条目：{len(entries)}；立绘文件：{len(files)}",
            f"- 汉明阈值：≤{args.threshold}（dhash 64bit）",
            "",
            f"## A. 跨精灵同图（{len(cross)} 组，疑似抓取串图）",
            "",
            "| 距离 | 文件 A | 文件 B | 引用方 A | 引用方 B |",
            "|---|---|---|---|---|",
        ]
        for a, b, d in cross:
            lines.append(
                f"| {d} | `{a}` | `{b}` | {', '.join(pinyin_owners.get(a, [])[:2])} | {', '.join(pinyin_owners.get(b, [])[:2])} |"
            )
        lines += [
            "",
            f"## B. 形态图 == 默认形态图（{len(self_dup)} 组）",
            "",
            "| 距离 | 形态图 | 默认图 | 引用方 |",
            "|---|---|---|---|",
        ]
        for a, b, d in self_dup:
            lines.append(f"| {d} | `{a}` | `{b}` | {', '.join(pinyin_owners.get(a, [])[:2])} |")
        out.write_text("\n".join(lines) + "\n", encoding="utf-8")
        print(f"\nMarkdown 报告：{out}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
