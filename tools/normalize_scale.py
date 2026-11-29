#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
normalize_scale.py — 把「不在令牌刻度上」的间距/字号字面量归一到最近刻度（ADR-274 §9.33）

只改三类：`padding|margin|gap` 里的 px、`fontSize: <n>`。
跳过：注释行、`@theme-fixed` 行、calc()/var()、> 64 的值（多为布局尺寸而非节奏）。

用法：
  python tools/normalize_scale.py            # dry-run，只报告
  python tools/normalize_scale.py --apply    # 实际写入，并输出变更日志
  python tools/normalize_scale.py --log docs/scale-normalize-log.md --apply
"""
from __future__ import annotations

import json
import re
import sys
from fractions import Fraction
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
ROOTS = [
    REPO / "desktop/web/packages/shared-ui/src",
    REPO / "desktop/web/packages/web-app/src",
    REPO / "desktop/web/packages/desktop-app/src",
]
TOKENS = json.loads((REPO / "packages/design-tokens/tokens.json").read_text(encoding="utf-8"))
SPACE_SET = sorted({float(t["value"]) for t in TOKENS["spacing"].values() if isinstance(t, dict)})
FONT_SET = sorted({
    float(t["value"]["fontSize"]) for t in TOKENS["typography"].values()
    if isinstance(t, dict) and isinstance(t.get("value"), dict) and "fontSize" in t["value"]
})

SPACE_RE = re.compile(r"((?:padding|margin|gap)(?:Top|Right|Bottom|Left|Inline|Block)?\s*:\s*')([^']+)(')")
FONT_RE = re.compile(r"(fontSize\s*:\s*'?)(\d+(?:\.\d+)?)(px'?|\b)")
PX_RE = re.compile(r"(-?\d+(?:\.\d+)?)px")


def nearest(value: float, scale: list[float], tie_bigger: bool) -> float:
    if value in scale:
        return value
    best = min(scale, key=lambda s: (abs(s - value), -s if tie_bigger else s))
    return best


def process(text: str, rel: str, changes: list[tuple[str, int, str, float, float]]):
    out_lines = []
    for idx, line in enumerate(text.split("\n"), 1):
        if line.lstrip().startswith(("//", "*", "/*")) or "@theme-fixed" in line:
            out_lines.append(line)
            continue
        new = line

        def space_sub(m: re.Match) -> str:
            body = m.group(2)
            if "calc(" in body or "var(" in body:
                return m.group(0)

            def px_sub(mm: re.Match) -> str:
                v = float(mm.group(1))
                if v <= 0 or v > 64:
                    return mm.group(0)
                nv = nearest(v, SPACE_SET, tie_bigger=True)
                if nv != v:
                    changes.append((rel, idx, "space", v, nv))
                    return f"{nv:g}px"
                return mm.group(0)

            return m.group(1) + PX_RE.sub(px_sub, body) + m.group(3)

        new = SPACE_RE.sub(space_sub, new)

        def font_sub(m: re.Match) -> str:
            v = float(m.group(2))
            if v <= 0 or v > 64:
                return m.group(0)
            nv = nearest(v, FONT_SET, tie_bigger=False)
            if nv != v:
                changes.append((rel, idx, "font", v, nv))
                return f"{m.group(1)}{nv:g}{m.group(3)}"
            return m.group(0)

        new = FONT_RE.sub(font_sub, new)
        out_lines.append(new)
    return "\n".join(out_lines)


def main() -> int:
    apply = "--apply" in sys.argv
    log_path = None
    if "--log" in sys.argv:
        log_path = Path(sys.argv[sys.argv.index("--log") + 1])
    changes: list[tuple[str, int, str, float, float]] = []
    touched = 0
    for root in ROOTS:
        for p in sorted(root.rglob("*")):
            if p.suffix not in (".ts", ".tsx") or "generated" in p.name:
                continue
            text = p.read_text(encoding="utf-8")
            rel = p.relative_to(REPO).as_posix()
            before = len(changes)
            new_text = process(text, rel, changes)
            if len(changes) > before:
                touched += 1
                if apply:
                    p.write_text(new_text, encoding="utf-8", newline="\n")

    space_n = sum(1 for c in changes if c[2] == "space")
    font_n = sum(1 for c in changes if c[2] == "font")
    print(f"{'已写入' if apply else 'dry-run'}：{len(changes)} 处 / {touched} 文件（间距 {space_n}，字号 {font_n}）")
    if log_path:
        lines = ["# 刻度归一化变更日志\n",
                 f"> `python tools/normalize_scale.py --apply --log {log_path.as_posix()}`\n",
                 "| 文件 | 行 | 维度 | 原值 | 新值 |", "|---|---:|---|---:|---:|"]
        for rel, ln, kind, old, new in changes:
            lines.append(f"| `{rel}` | {ln} | {kind} | {old:g} | {new:g} |")
        log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        print("日志：", log_path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
