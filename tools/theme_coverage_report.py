#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
theme_coverage_report.py — 主题覆盖率报告（ADR-274 P4 的可执行路线图）

复用 check_theme_hardcode.py 的扫描逻辑（同一套排除/豁免规则），输出 Markdown：
  - 各端硬编码总量与基线差
  - 未收敛 Top N 文件（按处数），并按目录归类，便于「一次一个文件」推进
  - 已登记豁免清单（含理由）

用法：
  python tools/theme_coverage_report.py            # 打印到 stdout
  python tools/theme_coverage_report.py > docs/theme-coverage.md
"""
from __future__ import annotations

import sys
from collections import defaultdict
from datetime import date
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "tools"))

import check_theme_hardcode as gate  # noqa: E402  （复用扫描口径，避免两套规则）


def area_of(rel: str) -> str:
    parts = rel.split("/")
    if "pages" in parts:
        return "pages"
    if "components" in parts:
        idx = parts.index("components")
        return "components/" + (parts[idx + 1] if idx + 1 < len(parts) else "")
    if "overlay" in parts:
        return "overlay"
    if "lib" in parts:
        return "lib"
    return parts[-2] if len(parts) > 1 else "?"


def main() -> int:
    per_root, exempt, files, exempt_files = gate.scan()
    total = sum(per_root.values())
    exempt_total = sum(exempt.values())

    print("# 主题覆盖率报告（硬编码收敛路线图）")
    print()
    print(f"> 生成：`python tools/theme_coverage_report.py` · {date.today().isoformat()}")
    print("> 规则：`tools/check_theme_hardcode.py`（注释/生成物跳过；`@theme-fixed` 豁免不计入基线）")
    print()
    print("## 一、总量")
    print()
    print("| 端 | 未收敛 | 已登记豁免 |")
    print("|---|---:|---:|")
    label = {
        "desktop/web/packages/shared-ui/src": "shared-ui（组件库）",
        "desktop/web/packages/web-app/src": "web-app（Web）",
        "desktop/web/packages/desktop-app/src": "desktop-app（Windows）",
        "android/app/src/main/java": "Android app",
        "android/core/ui/src/main/java": "Android core:ui",
    }
    for root, n in per_root.items():
        print(f"| {label.get(root, root)} | {n} | {exempt.get(root, 0)} |")
    print(f"| **合计** | **{total}** | **{exempt_total}** |")
    print()

    print("## 二、未收敛 Top 30（建议按此顺序逐文件推进）")
    print()
    print("| 处数 | 文件 | 归类 |")
    print("|---:|---|---|")
    for rel, n in files[:30]:
        print(f"| {n} | `{rel}` | {area_of(rel)} |")
    print()

    print("### 按归类汇总")
    print()
    by_area: dict[str, int] = defaultdict(int)
    for rel, n in files:
        by_area[area_of(rel)] += n
    print("| 归类 | 处数 |")
    print("|---|---:|")
    for area, n in sorted(by_area.items(), key=lambda kv: -kv[1])[:20]:
        print(f"| {area} | {n} |")
    print()

    print("## 三、已登记豁免（固定视觉语境，`@theme-fixed`）")
    print()
    if exempt_files:
        print("| 处数 | 文件 | 理由 |")
        print("|---:|---|---|")
        for rel, n, reason in exempt_files:
            print(f"| {n} | `{rel}` | {reason} |")
    else:
        print("（无）")
    print()
    print("## 四、推进方式（约定）")
    print()
    print("1. 每次只改**一个文件**，改完跑 `tsc`/`gradle` + 门禁；")
    print("2. 值等价的字面量 → 换成对应令牌（视觉零变化）；值不等价的，先判断它属于「主题面」还是「固定视觉语境」；")
    print("3. 固定视觉语境 → 文件级或行级 `@theme-fixed: <理由>`（行级优先，避免整文件失去审计）；")
    print("4. 每轮结束 `python tools/check_theme_hardcode.py --update` 并提交基线（只允许下降）。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
