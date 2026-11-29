#!/usr/bin/env python
"""Android UI 基座闸（B54 / RM-AND-006 W3）：页面不得裸用 M3 控件与硬编码色。

规则来源：ADR-201 D1（Android 视觉基准 = Web 现行 shared-ui）、ADR-342（W0 组件层）、
`docs/reviews/审查意见_队伍页Android与WebUI差距_20261104.md` Batch 1/4。

**为什么需要这道闸**：M3 的 `MaterialTheme` 只能携带 colorScheme / typography / shapes，
`ButtonDefaults`、`OutlinedTextField` 的 56dp 固有高度、`FilterChipDefaults.Height` 都是
组件内常量，**没有 CompositionLocal 可改**（ADR-342 §2.3 实测结论）。因此「不写样式 = 设计稿」
无法靠主题默认值实现，只能靠：① 基座组件（`Loy*`）；② 本闸拦住回流。

判定（只看**新增行**，不追溯历史欠账）：
1. 新增行出现裸 M3 控件 ⇒ **违规**：
   - `OutlinedTextField(` / `FilterChip(` / `ElevatedCard(` / `OutlinedCard(` / `Card(`
     （基座对应：`LoyTextField` / `LoyFilterPill` / `LoyChip` / `LoyCard`）
2. 新增行出现 `Color(0x…)` 字面量且未标注 `@theme-fixed` ⇒ **违规**
   （令牌化：`LoyThemeColors.*` / `Tokens.*`；确属固定视觉语境需显式登记）。
3. 例外：行内含 `ui-lint:allow` 标记（须写理由，如 `// ui-lint:allow 无边框内联设计`），
   或文件登记在 `android_ui_lint_allowlist.json`（存量例外，含理由）。

用法：
  python -I tools/guards/android_ui_lint.py --staged     # 提交闸（默认）
  python -I tools/guards/android_ui_lint.py --all        # 全仓体检（只报告，仍 exit 1 便于收账）
  python -I tools/guards/android_ui_lint.py --self-test  # 自测（证明闸会咬）
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys

# 只扫 Android UI 源码（其它端有各自的视觉基准与闸）。
TARGET_PREFIX = "android/"
TARGET_EXT = ".kt"

# 生成/主题实现目录：由 tokens.json 生成，必然含 Color(0x…)，不参与本闸。
SKIP_PATH_PARTS = (
    "/core/ui/src/main/java/com/loyshowdown/core/ui/theme/",
    "/build/",
)

# 裸 M3 控件（负向断言排除 Loy*/Harmony*/Responsive* 等基座与自研组件）。
BARE_CONTROL_RE = re.compile(
    r"(?<![A-Za-z0-9_.])(OutlinedTextField|FilterChip|ElevatedCard|OutlinedCard|Card)\("
)
# 允许的同名前缀（基座/自研组件）。
SAFE_PREFIX_RE = re.compile(r"(Loy|Harmony|Responsive|Utility|Shared|Pet|Team|Article|Skill|Comment)[A-Za-z]*$")

COLOR_LITERAL_RE = re.compile(r"Color\(0x[0-9A-Fa-f]+\)")
THEME_FIXED_RE = re.compile(r"@theme-fixed")
INLINE_ALLOW_RE = re.compile(r"ui-lint:allow", re.IGNORECASE)

COMMENT_PREFIXES = ("//", "/*", "*", "#")

ALLOWLIST_FILE = "tools/guards/android_ui_lint_allowlist.json"


def _is_comment(line: str) -> bool:
    s = line.strip()
    if not s:
        return True
    if s.startswith(COMMENT_PREFIXES):
        return True
    return False


def load_allowlist(root: str) -> dict:
    p = os.path.join(root, ALLOWLIST_FILE)
    if not os.path.isfile(p):
        return {}
    try:
        with open(p, encoding="utf-8") as fh:
            data = json.load(fh)
        return data.get("files", {}) if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def check_added_line(path: str, code: str, allowlist: dict):
    """返回违规原因（None = 通过）。path 为仓库相对路径（正斜杠）。"""
    if not path.startswith(TARGET_PREFIX) or not path.endswith(TARGET_EXT):
        return None
    if any(part in path for part in SKIP_PATH_PARTS):
        return None
    if path in allowlist:
        return None
    if _is_comment(code):
        return None
    if INLINE_ALLOW_RE.search(code):
        return None

    m = BARE_CONTROL_RE.search(code)
    if m:
        # 取匹配位置前的标识符前缀，判断是否基座组件
        start = m.start()
        head = code[:start]
        ident = re.search(r"([A-Za-z0-9_]+)$", head)
        prefix = ident.group(1) if ident else ""
        if not SAFE_PREFIX_RE.search(prefix):
            # 误报防护（2026-11-11 实测）：枚举常量/普通函数重名（如 `enum class PetViewMode { Card(R.string.x) }`）
            # 首参是 `R.` 引用或数字 ⇒ 不是 Composable 控件调用，跳过。
            after = code[m.end():m.end() + 40]
            if re.match(r"\s*(R\.|R$|\d)", after):
                return None
            name = m.group(1)
            suggestion = {
                "OutlinedTextField": "LoyTextField",
                "FilterChip": "LoyFilterPill",
                "Card": "LoyCard",
                "ElevatedCard": "LoyCard(Elevated)",
                "OutlinedCard": "LoyCard(Outlined)",
            }[name]
            return f"裸用 M3 {name}( -> 改用基座 {suggestion}（ADR-201 D1 / ADR-342）"

    if COLOR_LITERAL_RE.search(code) and not THEME_FIXED_RE.search(code):
        return "硬编码色字面量 Color(0x...) -> 改用 LoyThemeColors / Tokens；固定视觉语境需标 @theme-fixed"

    return None


def _iter_diff_added(diff_text: str):
    path = None
    new_line = 0
    for raw in diff_text.splitlines():
        if raw.startswith("+++ "):
            p = raw[4:].strip()
            path = p[2:] if p.startswith("b/") else p
            continue
        m = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@", raw)
        if m:
            new_line = int(m.group(1))
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            if path:
                yield path.replace("\\", "/"), new_line, raw[1:]
            new_line += 1


def check_text(diff_text: str, allowlist: dict):
    violations = []
    for path, lineno, code in _iter_diff_added(diff_text):
        reason = check_added_line(path, code, allowlist)
        if reason:
            violations.append(f"{path}:{lineno}: {reason} :: {code.strip()[:140]}")
    return violations


def staged_diff() -> str:
    return subprocess.run(
        ["git", "diff", "--cached", "-U0", "--", "."],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    ).stdout


def scan_all(root: str):
    allowlist = load_allowlist(root)
    hits = []
    for base, dirs, files in os.walk(os.path.join(root, "android")):
        dirs[:] = [d for d in dirs if d not in {".git", "build", ".gradle", "__pycache__"}]
        for name in files:
            if not name.endswith(TARGET_EXT):
                continue
            p = os.path.join(base, name)
            rel = os.path.relpath(p, root).replace("\\", "/")
            try:
                with open(p, encoding="utf-8", errors="replace") as fh:
                    for i, line in enumerate(fh, 1):
                        reason = check_added_line(rel, line, allowlist)
                        if reason:
                            hits.append(f"{rel}:{i}: {reason} :: {line.strip()[:140]}")
            except OSError:
                continue
    return hits


def self_test() -> int:
    allow = {"android/x/Skipped.kt": "reason"}
    cases = [
        ("android/app/A.kt", "            OutlinedTextField(value = x, onValueChange = {})", True),
        ("android/app/A.kt", "            LoyTextField(value = x, onValueChange = {})", False),
        ("android/app/A.kt", "                FilterChip(selected = true, onClick = {})", True),
        ("android/app/A.kt", "                LoyFilterPill(text = t, selected = true, onClick = {})", False),
        ("android/app/A.kt", "    Card(shape = RoundedCornerShape(1.dp)) { }", True),
        ("android/app/A.kt", "    LoyCard(variant = LoyCardVariant.Elevated) { }", False),
        ("android/app/A.kt", "    ResponsiveCardGrid(items) { }", False),
        ("android/app/A.kt", "    val c = Color(0xFF112233)", True),
        ("android/app/A.kt", "    val c = Color(0xFF112233) // @theme-fixed: 遮罩", False),
        ("android/app/A.kt", "    // 原实现是 FilterChip( 说明性注释", False),
        ("android/app/A.kt", "    FilterChip(x) // ui-lint:allow 必须用 M3 语义", False),
        ("android/core/ui/src/main/java/com/loyshowdown/core/ui/theme/Tokens.kt", "    val x = Color(0xFF000000)", False),
        ("desktop/web/x.ts", "const a = Card(", False),
        ("android/x/Skipped.kt", "    Card(", False),
        # 枚举常量同名（实测误报）：Card(R.string.x) 不是 Composable 调用
        ("android/feature/tools/PetViewMode.kt", "    Card(R.string.pet_view_mode_card),", False),
        ("android/feature/tools/X.kt", "    Card(shape = RoundedCornerShape(1.dp)) { }", True),
    ]
    failed = 0
    for path, code, expect in cases:
        got = check_added_line(path, code, allow) is not None
        if got != expect:
            print(f"FAIL: [{path}] {code.strip()} -> violation={got}, expect={expect}")
            failed += 1
    print(f"self-test: {len(cases) - failed}/{len(cases)} passed")
    return 1 if failed else 0


def main(argv) -> int:
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    if "--self-test" in argv:
        return self_test()

    allowlist = load_allowlist(root)

    if "--all" in argv:
        hits = scan_all(root)
        for h in hits[:60]:
            print(h)
        print(f"summary: violations={len(hits)}（全仓体检；存量欠账不阻断提交，但应逐条消化）")
        return 1 if hits else 0

    violations = check_text(staged_diff(), allowlist)
    for v in violations[:40]:
        print(f"FAIL {v}")
    if violations:
        print(
            "Android UI 基座闸（B54 / W3）：新代码不得裸用 M3 控件或硬编码色。\n"
            "  改用：LoyTextField / LoyFilterPill / LoyChip / LoyCard / LoyButton / LoySearchField；\n"
            "  色值走 LoyThemeColors / Tokens；确属固定视觉语境标 @theme-fixed 并写明理由。\n"
            "  存量例外见 tools/guards/android_ui_lint_allowlist.json；单行临时豁免写 // ui-lint:allow <理由>。\n"
            "  规则：.trae/rules/codereview.md 10.9 · ADR-201 D1 · ADR-342。"
        )
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
