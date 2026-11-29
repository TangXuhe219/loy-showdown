#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""同名特性「不同效果」体检（B4-8 数据正确性批 · 2026-11-03）。

背景（用户反馈）：「滴廿豚/滴溜豚的特性是不一样的，为什么这里是一样的」。
核实结果：两只特性**同名**「游戏的本质」，但 Bwiki 上：
- 滴溜豚：入场随机获得 1~6 点（trait key `trait-dc5g_b94c4ce38083a1`）
- 滴廿豚：入场随机获得 1~20 点（trait key `trait-dc5g_cde402e5e70b3f`）
种子库 `traits` 表按**名字唯一**（`select name,count(*) ... having n>1` 为空），
`pet_forms.trait_name` 只存名字 ⇒ 后写入的描述覆盖前一只，共用成一份。

本脚本用 Bwiki 抓取缓存（`tools/cache/bwiki/pages/pets/*.html`）做全库体检：
按特性名分组，比较同组内 **trait key / 描述** 是否一致，列出「同名不同效果」的真实集合。

用法：
    python tools/audit_trait_same_name.py [--md out.md]
退出码 0（报告型）。
"""
from __future__ import annotations

import argparse
import html
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CACHE_DIR = ROOT / "tools" / "cache" / "bwiki" / "pages" / "pets"

TRAIT_BLOCK = re.compile(
    r'data-sd-p-skill="(trait-[^"]+)"[^>]*aria-label="([^"]+)特性详情".*?'
    r'sd-p-trait-name">([^<]+)</div><div class="sd-p-trait-description">([^<]*)',
    re.S,
)


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--md", help="输出 Markdown 报告")
    args = ap.parse_args()

    if not CACHE_DIR.is_dir():
        print(f"[fail] 缓存目录不存在：{CACHE_DIR}")
        return 1

    # trait 名 → [(pet_name, key, desc)]
    by_name: dict[str, list[tuple[str, str, str]]] = defaultdict(list)
    pages = sorted(CACHE_DIR.glob("nrc__*.html"))
    parsed = 0
    for page in pages:
        pet = page.stem.replace("nrc__", "")
        try:
            text = page.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        m = TRAIT_BLOCK.search(text)
        if not m:
            continue
        key, _label, trait_name, desc = m.groups()
        by_name[html.unescape(trait_name).strip()].append(
            (pet, key, html.unescape(desc).strip())
        )
        parsed += 1

    print(f"扫描页面 {len(pages)} 个，解析出特性 {parsed} 条")

    conflicts: list[tuple[str, list[tuple[str, str, str]]]] = []
    for trait_name, rows in by_name.items():
        if len(rows) < 2:
            continue
        descs = {r[2] for r in rows}
        keys = {r[1] for r in rows}
        if len(descs) > 1 or len(keys) > 1:
            conflicts.append((trait_name, rows))

    conflicts.sort(key=lambda x: -len(x[1]))
    print(f"\n[同名不同效果] {len(conflicts)} 个特性名")
    for trait_name, rows in conflicts[:25]:
        print(f"\n  「{trait_name}」（{len(rows)} 只 / {len({r[1] for r in rows})} 个 key）")
        for pet, key, desc in rows[:6]:
            print(f"    - {pet:12s} key={key:28s} {desc[:56]}")

    if args.md:
        out = Path(args.md)
        lines = [
            "# 同名特性「不同效果」体检（自动生成）",
            "",
            f"- 扫描缓存页面：{len(pages)}；解析出特性：{parsed}",
            f"- **同名但效果/key 不同：{len(conflicts)} 个特性名**",
            "",
            "> 种子库 `traits` 表按名字唯一，这些同名不同效果的条目会被合并成一份，",
            "> 后写入者覆盖前者（L1-019 数据口径近似债）。",
            "",
        ]
        for trait_name, rows in conflicts:
            lines.append(f"## 「{trait_name}」（{len(rows)} 只）")
            lines.append("")
            lines.append("| 精灵 | trait key | 描述 |")
            lines.append("|---|---|---|")
            for pet, key, desc in rows:
                lines.append(f"| {pet} | `{key}` | {desc} |")
            lines.append("")
        out.write_text("\n".join(lines) + "\n", encoding="utf-8")
        print(f"\nMarkdown 报告：{out}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
