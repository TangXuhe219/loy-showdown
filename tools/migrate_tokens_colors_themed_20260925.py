#!/usr/bin/env python3
"""一次性迁移脚本（2026-09-25）：Tokens.Colors.X -> LoyThemeColors.X（主题感知语义色）。

背景：夜间模式下 Tokens.Colors.*（生成器浅色常量）被 148 文件 / 2694 处直接消费，
暗色文字恒为黑色不可读。本脚本做确定性机械替换并注入 import、清理孤立 import。
跑完即归档，不参与日常构建。UTF-8 读写（git-safety 编码红线）。
"""
import re
from pathlib import Path

REPO = Path(r"D:/VScodeWorkspace/loy_showdown/android")
MEMBERS = [
    "PrimarySoft", "Primary", "SurfaceSecondaryStrong", "SurfaceSecondary", "Surface",
    "BackgroundSecondary", "Background", "TextSecondary", "TextTertiary", "TextPrimary",
    "TextFourth", "DividerStrong", "Divider", "Secondary", "Accent",
    "Success", "WarningBg", "Warning", "ErrorBg", "Error",
]
PATTERN = re.compile(r"\bTokens\.Colors\.(" + "|".join(MEMBERS) + r")\b")
IMPORT_LINE = "import com.loyshowdown.core.ui.theme.LoyThemeColors"

changed_files = 0
total_refs = 0
for path in list(REPO.glob("app/src/**/*.kt")) + list(REPO.glob("feature/**/*.kt")) + list(REPO.glob("core/ui/src/**/*.kt")):
    if "build" in path.parts:
        continue
    text = path.read_text(encoding="utf-8")
    new_text, n = PATTERN.subn(r"LoyThemeColors.\1", text)
    if n == 0:
        continue
    total_refs += n
    # 注入 import（core.ui.theme 同包文件无需 import）
    if 'package com.loyshowdown.core.ui.theme' not in new_text and IMPORT_LINE not in new_text:
        lines = new_text.splitlines(keepends=True)
        insert_at = None
        for i, line in enumerate(lines):
            if line.startswith("import com.loyshowdown.core.ui.theme."):
                insert_at = i
                break
        if insert_at is None:
            for i, line in enumerate(lines):
                if line.startswith("import "):
                    insert_at = i
            if insert_at is None:
                for i, line in enumerate(lines):
                    if line.startswith("package "):
                        insert_at = i + 1
                        break
        lines.insert(insert_at, IMPORT_LINE + "\n")
        new_text = "".join(lines)
    # 清理孤立 Tokens import（替换后无其他 Tokens. 引用才删）
    if re.search(r"\bTokens\.", new_text) is None:
        new_text = re.sub(r"^import com\.loyshowdown\.core\.ui\.theme\.Tokens\r?\n", "", new_text, flags=re.M)
    path.write_text(new_text, encoding="utf-8", newline="")
    changed_files += 1

print(f"files_changed={changed_files} refs_replaced={total_refs}")
