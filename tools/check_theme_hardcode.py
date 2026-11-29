#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
check_theme_hardcode.py — 主题硬编码门禁（ADR-274 §7.6）

背景：主题只能替换「令牌值」。页面里散落的 hex / rgba / Color(0x…) 会绕过令牌，
导致换主题「换一半」。本脚本把硬编码变成**可下降的基线**，阻止新增。

规则：
  - 扫描 .ts/.tsx/.kt，统计「颜色字面量」出现次数：
      hex（#rgb / #rrggbb / #rrggbbaa，须为独立词边界）、rgb()/rgba()、Kotlin Color(0x…)
  - 跳过：注释行、生成产物（*.generated.*）、主题引擎自身、tokens 文件、测试
  - 豁免：文件前 8 行含 `@theme-fixed: <理由>`（计入 exempt，不计入基线）

用法：
  python tools/check_theme_hardcode.py            # 与基线比对（CI 用；新增即非零退出）
  python tools/check_theme_hardcode.py --update    # 重写基线（只允许下降或持平后提交）
  python tools/check_theme_hardcode.py --detail    # 打印每个文件计数（定位用）
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
BASELINE = REPO / "tools" / "theme_hardcode_baseline.json"

ROOTS = [
    "desktop/web/packages/shared-ui/src",
    "desktop/web/packages/web-app/src",
    "desktop/web/packages/desktop-app/src",
    "android/app/src/main/java",
    "android/core/ui/src/main/java",
]

SKIP_PARTS = {
    "tokens.generated.ts",
    "builtinThemes.generated.ts",
    "BuiltinThemes.kt",
    "Tokens.kt",
    "Tokens.ets",
    "themeTypes.ts",
    "resolveTheme.ts",
    "validateTheme.ts",
    "applyThemeVars.ts",
    "themeColor.ts",
    "themeStore.ts",
    "typeColors.ts",
    "tokens.ts",
}
SKIP_DIR_PARTS = {"tests", "__tests__", "node_modules", "dist", "build"}

HEX_RE = re.compile(r"(?<![\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![\w-])")
# 排除 `Color.rgb(...)` / `AndroidColor.rgb(...)` 这类平台 API 调用（非 CSS 字面量）
RGBA_RE = re.compile(r"(?<![\w.])rgba?\(")
KOTLIN_COLOR_RE = re.compile(r"\bColor\(0x[0-9A-Fa-f]{6,8}\)")
EXEMPT_RE = re.compile(r"@theme-fixed:\s*\S.{3,}")  # 必须带理由（≥4 字），空标记不算豁免

COMMENT_PREFIXES = ("//", "*", "/*", "#")


def is_comment(line: str) -> bool:
    s = line.strip()
    return s.startswith(COMMENT_PREFIXES)


def is_fixed_line(line: str) -> bool:
    """行级豁免：该行显式声明 @theme-fixed 且带理由（用于「同一文件里只有个别值必须固定」）。"""
    return bool(EXEMPT_RE.search(line))


def count_colors(path: Path) -> int:
    try:
        text = path.read_text(encoding="utf-8")
    except (UnicodeDecodeError, OSError):
        return 0
    total = 0
    for line in text.splitlines():
        if is_comment(line) or is_fixed_line(line):
            continue
        total += len(HEX_RE.findall(line))
        total += len(RGBA_RE.findall(line))
        total += len(KOTLIN_COLOR_RE.findall(line))
    return total


def exemption_reason(path: Path) -> str:
    """取 @theme-fixed 后的理由（用于明细展示，评审时看清「凭什么豁免」）。"""
    try:
        head = "\n".join(path.read_text(encoding="utf-8").splitlines()[:10])
    except (UnicodeDecodeError, OSError):
        return ""
    m = re.search(r"@theme-fixed://s*(.+)", head)
    return (m.group(1).strip() if m else "")[:60]


def is_exempt(path: Path) -> bool:
    try:
        head = "\n".join(path.read_text(encoding="utf-8").splitlines()[:10])
    except (UnicodeDecodeError, OSError):
        return False
    return bool(EXEMPT_RE.search(head))


def scan(verbose: bool = False):
    per_root: dict[str, int] = {}
    exempt: dict[str, int] = {}
    files: list[tuple[str, int]] = []
    exempt_files: list[tuple[str, int, str]] = []
    for root in ROOTS:
        base = REPO / root
        if not base.exists():
            continue
        total = 0
        exempt_total = 0
        for path in base.rglob("*"):
            if not path.is_file() or path.suffix not in {".ts", ".tsx", ".kt"}:
                continue
            if path.name in SKIP_PARTS or SKIP_DIR_PARTS & set(path.parts):
                continue
            n = count_colors(path)
            if n == 0:
                continue
            rel = str(path.relative_to(REPO)).replace("\\", "/")
            if is_exempt(path):
                exempt_total += n
                exempt_files.append((rel, n, exemption_reason(path)))
                continue
            total += n
            files.append((rel, n))
        per_root[root] = total
        exempt[root] = exempt_total
    files.sort(key=lambda x: -x[1])
    exempt_files.sort(key=lambda x: -x[1])
    return per_root, exempt, files, exempt_files


def main() -> int:
    update = "--update" in sys.argv
    detail = "--detail" in sys.argv
    per_root, exempt, files, exempt_files = scan()

    baseline: dict[str, int] = {}
    baseline_exempt: dict[str, int] = {}
    if BASELINE.exists():
        raw = json.loads(BASELINE.read_text(encoding="utf-8"))
        baseline = raw.get("counts", {})
        baseline_exempt = raw.get("exempt", {})

    total = sum(per_root.values())
    exempt_total = sum(exempt.values())
    print("主题硬编码统计（hex + rgb/rgba + Color(0x)，已跳过注释/生成物/豁免文件）")
    for root, n in per_root.items():
        base = baseline.get(root)
        delta = "" if base is None else f"（基线 {base}，Δ {n - base:+d}）"
        print(f"  {root:52s} {n:5d}{delta}")
    for root, n in exempt.items():
        if n:
            print(f"  {'  └ 已登记 @theme-fixed':50s} {n:5d}（固定视觉语境，不计入基线）")
    print(f"  {'合计':52s} {total:5d}   豁免文件内 {exempt_total} 处")
    if detail and exempt_files:
        print("\n已登记豁免（按处数）：")
        for rel, n, reason in exempt_files[:15]:
            print(f"  {n:4d}  {rel}  ← {reason}")
    if detail:
        print("\nTop 20 文件：")
        for rel, n in files[:20]:
            print(f"  {n:4d}  {rel}")

    if update:
        BASELINE.write_text(
            json.dumps(
                {"note": "ADR-274 §7.6 基线；counts 与 exempt 都只允许下降（新增豁免需评审）",
                 "counts": per_root, "exempt": exempt},
                ensure_ascii=False, indent=2)
            + "\n",
            encoding="utf-8",
        )
        print(f"\n基线已更新：{BASELINE.relative_to(REPO)}")
        return 0

    if not baseline:
        print("\n未找到基线文件；先运行 --update 生成。", file=sys.stderr)
        return 2

    exempt_regressions = {r: n - baseline_exempt.get(r, 0) for r, n in exempt.items() if n > baseline_exempt.get(r, 0)}
    if exempt_regressions:
        print("\n豁免面积扩大（@theme-fixed 只能用于固定视觉语境，需评审后 --update）：", file=sys.stderr)
        for root, d in exempt_regressions.items():
            print(f"  {root}: +{d}", file=sys.stderr)
        return 1

    regressions = {r: n - baseline.get(r, n) for r, n in per_root.items() if n > baseline.get(r, n)}
    if regressions:
        print("\n硬编码新增（违反 ADR-274 §7.6 / L1-007）：", file=sys.stderr)
        for root, d in regressions.items():
            print(f"  {root}: +{d}", file=sys.stderr)
        print("改用 colors.* / tint() / 令牌变量；确需固定值请加 `// @theme-fixed: 理由` 并登记。", file=sys.stderr)
        return 1
    print("\n通过：无新增硬编码。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
