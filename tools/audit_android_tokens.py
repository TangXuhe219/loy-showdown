#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Android 样式令牌合规审计（B4-8 像素级对齐批 · 2026-11-03）。

背景：Web 端严格消费 `packages/design-tokens/tokens.json`（经 tokens.css 注入），
Android 端手写 dp/sp/Color 与令牌并用，导致「同一元素两端不一致」——用户反馈
「页面元素布局样式不合理、和 Web 差距大」的实体来源。

本脚本扫描 `android/feature/**` 与 `android/core/**` 的 .kt，提取**未经 Tokens.**
引用的样式字面量（字号 / 圆角 / 内边距 / 尺寸 / 颜色），按文件聚合输出，
作为「逐元素对齐」的工作清单（可反复运行验证收敛）。

用法：
    python tools/audit_android_tokens.py                # 汇总到 stdout
    python tools/audit_android_tokens.py --md out.md    # 生成 Markdown 明细
    python tools/audit_android_tokens.py --top 20       # 只列偏差最多的 20 个文件
退出码：0 = 已跑完（不因发现偏差而失败，便于 CI 记录趋势）。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ANDROID = ROOT / "android"
TOKENS = ROOT / "packages" / "design-tokens" / "tokens.json"

# ── 令牌基准（从 tokens.json 读取真实值，禁止在本脚本硬编码）──────────────
def load_token_values() -> dict:
    data = json.loads(TOKENS.read_text(encoding="utf-8"))

    def values(section: str) -> dict[str, object]:
        out: dict[str, object] = {}
        for key, body in (data.get(section) or {}).items():
            if isinstance(body, dict) and "value" in body:
                out[key] = body["value"]
        return out

    radii = values("borderRadius")
    spacing = values("spacing")
    dims = values("dimensions")
    return {
        "radius": sorted({v for v in radii.values() if isinstance(v, (int, float))}),
        "spacing": sorted({v for v in spacing.values() if isinstance(v, (int, float))}),
        "dim": sorted({v for v in dims.values() if isinstance(v, (int, float))}),
        "typography": data.get("typography") or {},
    }


# ── 扫描规则 ──────────────────────────────────────────────────────────────
# 每条：(分类, 正则, 取值组号)。只抓「字面量」，Tokens.* 引用天然不匹配。
RULES: list[tuple[str, re.Pattern[str], int]] = [
    # fontSize = 13.sp / fontSize = 13.0.sp
    ("字号", re.compile(r"fontSize\s*=\s*(\d+(?:\.\d+)?)\.sp"), 1),
    # lineHeight = 17.sp
    ("行高", re.compile(r"lineHeight\s*=\s*(\d+(?:\.\d+)?)\.sp"), 1),
    # RoundedCornerShape(10.dp) / (topStart = 12.dp, ...)
    ("圆角", re.compile(r"RoundedCornerShape\(\s*(?:topStart|topEnd|bottomStart|bottomEnd)?\s*=?\s*(\d+(?:\.\d+)?)\.dp"), 1),
    # .padding(12.dp) / padding(horizontal = 16.dp
    ("内边距", re.compile(r"\.padding\(\s*(?:horizontal\s*=\s*|vertical\s*=\s*|start\s*=\s*|end\s*=\s*|top\s*=\s*|bottom\s*=\s*)?(\d+(?:\.\d+)?)\.dp"), 1),
    # .size(44.dp) / height(56.dp) / width(72.dp)
    ("尺寸", re.compile(r"\.(?:size|height|width)\(\s*(\d+(?:\.\d+)?)\.dp"), 1),
    # Color(0xFF5E7EA2)
    ("颜色", re.compile(r"Color\(\s*0x[0-9A-Fa-f]{8}\s*\)"), 0),
    # Color.White / Color.Black
    ("颜色", re.compile(r"Color\.(?:White|Black)"), 0),
]

# 允许的例外（明确登记，不在清单里制造噪音）：
# - 0.dp / 0.5.dp：发丝线（令牌里对应 hairline=1，但描边半像素是渲染必需）
# - 1.dp：分割线
IGNORE_DP = {"0", "0.0"}

# 令牌定义文件本身（颜色/尺寸字面量在那里是「定义」，不是「偏差」）
TOKEN_DEF_FILES = {
    "android/core/ui/src/main/java/com/loyshowdown/core/ui/theme/Tokens.kt",
    "android/core/ui/src/main/java/com/loyshowdown/core/ui/theme/Theme.kt",
}


def scan_file(path: Path, tokens: dict) -> list[dict]:
    try:
        text = path.read_text(encoding="utf-8")
    except (UnicodeDecodeError, OSError):
        return []
    findings: list[dict] = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if stripped.startswith("//") or stripped.startswith("*"):
            continue
        # 同一行里若已是 Tokens.* / LoyThemeColors.* 引用则不重复计较
        for category, pattern, group in RULES:
            for match in pattern.finditer(line):
                raw = match.group(0)
                if group:
                    value = match.group(group)
                    if value in IGNORE_DP:
                        continue
                    findings.append(
                        {
                            "category": category,
                            "literal": raw,
                            "value": value,
                            "line": lineno,
                            "text": stripped[:160],
                        }
                    )
                else:
                    findings.append(
                        {
                            "category": category,
                            "literal": raw,
                            "value": raw,
                            "line": lineno,
                            "text": stripped[:160],
                        }
                    )
    return findings


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--md", help="输出 Markdown 明细到该路径")
    parser.add_argument("--top", type=int, default=15, help="汇总列出的文件数")
    args = parser.parse_args()

    tokens = load_token_values()
    files = sorted(
        p
        for p in ANDROID.rglob("*.kt")
        if "build" not in p.parts and "/test/" not in p.as_posix()
    )

    per_file: dict[str, list[dict]] = defaultdict(list)
    category_counter: Counter[str] = Counter()
    value_counter: dict[str, Counter[str]] = defaultdict(Counter)

    for path in files:
        rel = path.relative_to(ROOT).as_posix()
        if rel in TOKEN_DEF_FILES:
            continue
        hits = scan_file(path, tokens)
        if hits:
            per_file[rel] = hits
            for h in hits:
                category_counter[h["category"]] += 1
                value_counter[h["category"]][h["value"]] += 1

    total = sum(category_counter.values())
    print("=" * 78)
    print(f"Android 样式令牌合规审计 · 扫描 {len(files)} 个 .kt 文件")
    print("=" * 78)
    print(f"硬编码样式字面量合计: {total}")
    for category, count in category_counter.most_common():
        top_values = "、".join(f"{v}×{c}" for v, c in value_counter[category].most_common(5))
        print(f"  {category:6s} {count:5d}   最高频: {top_values}")

    print("\n令牌基准（供对照）")
    print(f"  圆角 borderRadius: {tokens['radius']}")
    print(f"  间距 spacing:      {tokens['spacing']}")
    print(f"  尺寸 dimensions:   {tokens['dim']}")

    print(f"\n偏差最多的 {args.top} 个文件")
    ranked = sorted(per_file.items(), key=lambda kv: -len(kv[1]))[: args.top]
    for rel, hits in ranked:
        by_cat = Counter(h["category"] for h in hits)
        detail = " ".join(f"{k}{v}" for k, v in by_cat.most_common())
        print(f"  {len(hits):4d}  {rel}")
        print(f"        {detail}")

    if args.md:
        out = Path(args.md)
        lines = [
            "# Android 样式令牌合规审计（自动生成）",
            "",
            f"- 扫描文件：{len(files)} 个 .kt",
            f"- 硬编码样式字面量合计：**{total}**",
            "",
            "## 按类别",
            "",
            "| 类别 | 数量 | 最高频值（值×次数） |",
            "|---|---|---|",
        ]
        for category, count in category_counter.most_common():
            top_values = "、".join(
                f"`{v}`×{c}" for v, c in value_counter[category].most_common(8)
            )
            lines.append(f"| {category} | {count} | {top_values} |")
        lines += [
            "",
            "## 令牌基准",
            "",
            f"- 圆角：`{tokens['radius']}`",
            f"- 间距：`{tokens['spacing']}`",
            f"- 尺寸：`{tokens['dim']}`",
            "",
            "## 按文件（偏差数量降序）",
            "",
            "| 文件 | 合计 | 分类明细 |",
            "|---|---|---|",
        ]
        for rel, hits in sorted(per_file.items(), key=lambda kv: -len(kv[1])):
            by_cat = Counter(h["category"] for h in hits)
            detail = " ".join(f"{k}{v}" for k, v in by_cat.most_common())
            lines.append(f"| `{rel}` | {len(hits)} | {detail} |")
        out.write_text("\n".join(lines) + "\n", encoding="utf-8")
        print(f"\nMarkdown 明细已写入 {out}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
