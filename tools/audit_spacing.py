#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
audit_spacing.py — 间距/字号硬编码审计（ADR-274 P5 地基）

目标：把「颜色之外」的硬编码也量化出来，先有账本再谈收敛。
只读，不修改代码。

统计口径：
  - 间距：`padding|margin|gap` 内的 px 字面量（含 '8px 12px' 多值）
  - 字号：`fontSize: <数字>` 或 `fontSize: '<数字>px'`
  - 圆角：`borderRadius: <数字>`（绕过 tokens 的）
    * 只统计「不在 4px 网格上」的值（网格档：1,2,3,4,6,8,10,12,14,16,18,20,24,28,32,36,40,48）

用法：python tools/audit_spacing.py [--json]
"""
from __future__ import annotations

import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
ROOTS = [
    ("shared-ui", REPO / "desktop/web/packages/shared-ui/src"),
    ("web-app", REPO / "desktop/web/packages/web-app/src"),
    ("desktop-app", REPO / "desktop/web/packages/desktop-app/src"),
]

# 合法值集合直接来自 tokens.json（唯一真相源，别在审计脚本里另造一套）
_TOKENS = json.loads((REPO / "packages/design-tokens/tokens.json").read_text(encoding="utf-8"))
SPACE_SET = {float(t["value"]) for k, t in _TOKENS["spacing"].items() if isinstance(t, dict)}
FONT_SET = {
    float(t["value"]["fontSize"])
    for t in _TOKENS["typography"].values()
    if isinstance(t, dict) and isinstance(t.get("value"), dict) and "fontSize" in t["value"]
}
RADIUS_SET = {float(t["value"]) for k, t in _TOKENS["borderRadius"].items() if isinstance(t, dict)}
GRID = SPACE_SET | FONT_SET
SPACE_RE = re.compile(r"(?:padding|margin|gap)(?:Top|Right|Bottom|Left|Inline|Block)?\s*:\s*'([^']+)'")
PX_RE = re.compile(r"(-?\d+(?:\.\d+)?)px")
FONT_RE = re.compile(r"fontSize\s*:\s*(?:'(\d+(?:\.\d+)?)px'|(\d+(?:\.\d+)?))")
RADIUS_RE = re.compile(r"borderRadius\s*:\s*(\d+(?:\.\d+)?)\b")


def scan() -> dict:
    stats = {
        "space": Counter(),
        "font": Counter(),
        "radius": Counter(),
        "by_file": defaultdict(lambda: {"space": 0, "font": 0, "radius": 0}),
        "offgrid_examples": [],
    }
    for label, root in ROOTS:
        for p in sorted(root.rglob("*")):
            if p.suffix not in (".ts", ".tsx"):
                continue
            if "generated" in p.name:
                continue
            text = p.read_text(encoding="utf-8")
            rel = f"{label}/{p.relative_to(root).as_posix()}"
            for line_no, line in enumerate(text.splitlines(), 1):
                if line.lstrip().startswith(("//", "*", "/*")):
                    continue
                for m in SPACE_RE.finditer(line):
                    for px in PX_RE.findall(m.group(1)):
                        v = float(px)
                        stats["space"][v] += 1
                        stats["by_file"][rel]["space"] += 1
                        if v not in FONT_SET and len(stats["offgrid_examples"]) < 40:
                            stats["offgrid_examples"].append((rel, line_no, "space", v))
                for m in FONT_RE.finditer(line):
                    v = float(m.group(1) or m.group(2))
                    stats["font"][v] += 1
                    stats["by_file"][rel]["font"] += 1
                    if v not in GRID and len(stats["offgrid_examples"]) < 40:
                        stats["offgrid_examples"].append((rel, line_no, "font", v))
                for m in RADIUS_RE.finditer(line):
                    v = float(m.group(1))
                    stats["radius"][v] += 1
                    stats["by_file"][rel]["radius"] += 1
    return stats


BASELINE = REPO / "tools/spacing_baseline.json"


def main() -> int:
    stats = scan()
    off_space = sum(n for v, n in stats["space"].items() if v not in SPACE_SET)
    off_font = sum(n for v, n in stats["font"].items() if v not in FONT_SET)

    if "--update" in sys.argv:
        BASELINE.write_text(
            json.dumps({"space": off_space, "font": off_font, "tokensVersion": _TOKENS["version"]},
                       ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"基线已更新：space={off_space} font={off_font}")
        return 0

    if "--check" in sys.argv:
        if not BASELINE.exists():
            print("缺少基线：先运行 python tools/audit_spacing.py --update")
            return 1
        base = json.loads(BASELINE.read_text(encoding="utf-8"))
        bad = False
        for label, cur, old in (("间距", off_space, base["space"]), ("字号", off_font, base["font"])):
            delta = cur - old
            flag = "✅" if delta <= 0 else "❌"
            print(f"  {label}越界字面量 {cur}（基线 {old}，Δ {delta:+d}）{flag}")
            if delta > 0:
                bad = True
        if bad:
            print("\n发现新增越界值：请改用 tokens 刻度，或先评审后 --update。")
            return 1
        print("\n通过：无新增越界间距/字号。")
        return 0

    total_space = sum(stats["space"].values())
    total_font = sum(stats["font"].values())
    total_radius = sum(stats["radius"].values())
    offgrid_space = sum(n for v, n in stats["space"].items() if v not in SPACE_SET)
    offgrid_font = sum(n for v, n in stats["font"].items() if v not in FONT_SET)

    if "--json" in sys.argv:
        print(json.dumps(
            {
                "space": {str(k): v for k, v in stats["space"].most_common()},
                "font": {str(k): v for k, v in stats["font"].most_common()},
                "radius": {str(k): v for k, v in stats["radius"].most_common()},
                "by_file": {k: v for k, v in sorted(
                    stats["by_file"].items(), key=lambda kv: -(kv[1]["space"] + kv[1]["font"]))[:30]},
            },
            ensure_ascii=False,
            indent=2,
        ))
        return 0

    print("# 间距 / 字号硬编码审计\n")
    print(f"> 生成：`python tools/audit_spacing.py` · 间距档 {sorted(SPACE_SET)} · 字号档 {sorted(FONT_SET)}\n")
    print("| 维度 | 总数 | 网格外 | 占比 |")
    print("|---|---:|---:|---:|")
    for name, total, off in (("间距", total_space, offgrid_space), ("字号", total_font, offgrid_font)):
        pct = f"{off / total * 100:.1f}%" if total else "—"
        print(f"| {name} | {total} | {off} | {pct} |")
    print(f"| 圆角（数字直写） | {total_radius} | — | — |")
    print()

    for name, key in (("间距值分布", "space"), ("字号值分布", "font"), ("圆角值分布", "radius")):
        print(f"## {name}\n")
        print("| 值 | 次数 | 是否在网格 |")
        print("|---:|---:|:--:|")
        for v, n in stats[key].most_common(15):
            allowed = SPACE_SET if key == "space" else FONT_SET if key == "font" else RADIUS_SET
            print(f"| {v:g} | {n} | {'✅' if v in allowed else '❌'} |")
        print()

    print("## 热点文件（间距+字号）\n")
    print("| 文件 | 间距 | 字号 | 圆角 |")
    print("|---|---:|---:|---:|")
    ranked = sorted(stats["by_file"].items(), key=lambda kv: -(kv[1]["space"] + kv[1]["font"]))
    for rel, c in ranked[:20]:
        print(f"| `{rel}` | {c['space']} | {c['font']} | {c['radius']} |")
    print()

    if stats["offgrid_examples"]:
        print("## 网格外样例（可作规范化候选）\n")
        print("| 位置 | 维度 | 值 |")
        print("|---|---|---:|")
        for rel, ln, kind, v in stats["offgrid_examples"][:20]:
            print(f"| `{rel}:{ln}` | {kind} | {v:g} |")
    return 0


if __name__ == "__main__":
    sys.exit(main())
