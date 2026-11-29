#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
b5_replace_letterspacing_literals.py — B5 letterSpacing 字面量 → 令牌 批量替换（一次性迁移脚本）。

将 android/**/*.kt 中的 `letterSpacing = (X).sp` 字面量替换为 Tokens.Text.LetterSpacing.*
（tokens.json typography.letterSpacing 单一真相源，L1-007/L1-008），并按需补 Tokens import。

分档（拍板四档 + 编码宽距第五档，2026-10-28）：
  display -0.44（收敛 -0.44/-0.375/-0.5）· title -0.22（收敛 -0.3/-0.22/-0.2）
  body -0.14（收敛 -0.17~-0.13）· label -0.1（收敛 -0.12/-0.1）· code +4（房间码/邀请码宽距）

安全约束：
  - 路径白名单：仅处理 android/ 目录下的 .kt，逐个文件做包含校验（Android 根内）才改写；
  - 只替换 `letterSpacing = ` 赋值位（锚定赋值，不碰同形字面量的其它语义）；
  - 每文件改写前校验 git 工作区干净（防并行会话在途改动被卷入）；
  - UTF-8 严格读写（git-safety 编码红线），未映射值直接报错退出（禁止静默吞）；
  - ShowdownHubScreen.kt 由并行会话在改，本脚本跳过（其后单独摘 hunk 处理）。
"""
from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(r"D:\VScodeWorkspace\loy_showdown").resolve()
ANDROID_ROOT = (REPO / "android").resolve()
SKIP_FILES = {"ShowdownHubScreen.kt"}

MAPPING = {
    "-0.44": "Display",
    "-0.375": "Display",
    "-0.5": "Display",
    "-0.3": "Title",
    "-0.22": "Title",
    "-0.2": "Title",
    "-0.17": "Body",
    "-0.16": "Body",
    "-0.15": "Body",
    "-0.14": "Body",
    "-0.13": "Body",
    "-0.12": "Label",
    "-0.1": "Label",
    "4": "Code",
}

PATTERN = re.compile(r"letterSpacing = \((-?[\d.]+)\)\.sp|letterSpacing = (\d+(?:\.\d+)?)\.sp")
IMPORT_EXACT_RE = re.compile(r"^import com\.loyshowdown\.core\.ui\.theme\.Tokens$", re.M)
IMPORT_STAR_RE = re.compile(r"^import com\.loyshowdown\.core\.ui\.theme\.\*$", re.M)
LAST_IMPORT_RE = re.compile(r"^import [A-Za-z]", re.M)
IMPORT_LINE = "import com.loyshowdown.core.ui.theme.Tokens"


def under_android(p: Path) -> bool:
    """路径包含校验：必须位于 android/ 根内（禁止越出白名单目录）。"""
    resolved = Path(os.path.realpath(str(p)))
    return ANDROID_ROOT in resolved.parents or resolved == ANDROID_ROOT


def git_is_clean(rel_posix: str) -> bool:
    out = subprocess.run(
        ["git", "status", "--porcelain", "--", rel_posix],
        cwd=str(REPO), capture_output=True, text=True, encoding="utf-8",
    ).stdout.strip()
    return out == ""


def main() -> int:
    changed_total = 0
    files_changed = 0
    for p in sorted(ANDROID_ROOT.rglob("*.kt")):
        if not under_android(p):
            continue
        rel_posix = p.relative_to(REPO).as_posix()
        parts = p.relative_to(ANDROID_ROOT).parts
        if "libs" in parts or "build" in parts:
            continue
        if p.name in SKIP_FILES:
            print("[skip-parallel] " + rel_posix)
            continue
        try:
            text = p.read_text(encoding="utf-8")
        except (UnicodeDecodeError, UnicodeError):
            print("[skip-non-utf8] " + rel_posix)
            continue
        if "letterSpacing = " not in text:
            continue
        if not git_is_clean(rel_posix):
            print("[skip-dirty] " + rel_posix)
            continue

        counts: dict[str, int] = {}

        def repl(m: "re.Match[str]") -> str:
            raw = m.group(1) or m.group(2)
            if raw not in MAPPING:
                raise SystemExit("[abort-unmapped] " + rel_posix + ": " + raw)
            token = MAPPING[raw]
            counts[token] = counts.get(token, 0) + 1
            return "letterSpacing = Tokens.Text.LetterSpacing." + token

        new_text = PATTERN.sub(repl, text)
        if not counts:
            continue

        if not (IMPORT_EXACT_RE.search(new_text) or IMPORT_STAR_RE.search(new_text)):
            matches = list(LAST_IMPORT_RE.finditer(new_text))
            if not matches:
                raise SystemExit("[abort-no-imports] " + rel_posix)
            last = matches[-1]
            new_text = new_text[: last.end()] + "\n" + IMPORT_LINE + new_text[last.end():]

        with open(p, "w", encoding="utf-8", newline="") as f:
            f.write(new_text)
        total = sum(counts.values())
        changed_total += total
        files_changed += 1
        detail = ", ".join(k + "x" + str(v) for k, v in sorted(counts.items()))
        print("[done] " + rel_posix + "  " + str(total) + " (" + detail + ")")

    print("TOTAL " + str(changed_total) + " in " + str(files_changed) + " files")
    return 0


if __name__ == "__main__":
    sys.exit(main())
