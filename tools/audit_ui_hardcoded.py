#!/usr/bin/env python3
"""A4 · 五个高危 UI 文件硬编码审计（中文文案 / 色值）。

范围（A4 验收指定）：
  BattleOverlayPanel / InferencePage / SpeedLinePage / AdvisorPage / BattleOverlayWindow

口径：
- 中文**文案**：字符串字面量含 CJK，且不是日志/注释/数据串前缀。
- 色值：`0xFF......` / `Color(0x...)`。
- 已知例外（白名单，逐条有理由）：
  1. `sideLabelsFor` 的非 Compose 语义回退（保留给单测/非 UI 调用）；
  2. 协议/引擎**数据串**匹配（`contains("我方")`、`startsWith("技能#")`、`"本服"` 等）；
  3. `Log.*` / `diagLog` / `TAG` 行。

只做静态事实对拍，不做 AST；误报以 `--json` 逐条人工复核。
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILES = [
    ROOT / "android/app/src/main/kotlin/com/loyshowdown/app/overlay/BattleOverlayPanel.kt",
    ROOT / "android/app/src/main/kotlin/com/loyshowdown/app/overlay/InferencePage.kt",
    ROOT / "android/app/src/main/kotlin/com/loyshowdown/app/overlay/SpeedLinePage.kt",
    ROOT / "android/app/src/main/kotlin/com/loyshowdown/app/overlay/AdvisorPage.kt",
    ROOT / "android/app/src/main/kotlin/com/loyshowdown/app/overlay/BattleOverlayWindow.kt",
]

CJK = re.compile(r"[\u4e00-\u9fff]")
STRING = re.compile(r'"(?:\\.|[^"\\])*"')
HEX = re.compile(r"0x[0-9A-Fa-f]{6,8}|Color\(\s*0x")

# 数据串/占位名：不是 UI 文案，改了会破协议匹配。
DATA_PREFIXES = ("我方", "敌方", "我", "敌", "未收录", "技能#", "未代入", "已", "本服", "效果#")


def strip_comments(text: str) -> str:
    return re.sub(r"/\*.*?\*/", "", text, flags=re.S)


def scan_file(path: Path) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    text = strip_comments(path.read_text(encoding="utf-8", errors="replace"))
    for lineno, line in enumerate(text.splitlines(), 1):
        code = line.split("//", 1)[0]
        if any(marker in line for marker in ("Log.", "diagLog(", "println(", "TAG")):
            continue
        for match in STRING.finditer(code):
            literal = match.group(0)
            if not CJK.search(literal):
                continue
            value = literal.strip('"')
            if line.lstrip().startswith("else SideLabels(") or "SideLabels(\"" in line:
                kind = "fallback"
            elif any(value == p or value.startswith(p) for p in DATA_PREFIXES) and (
                "contains(" in line or "startsWith(" in line or "endsWith(" in line
            ):
                kind = "data"
            else:
                kind = "ui"
            rows.append({"file": str(path.relative_to(ROOT)), "line": lineno, "kind": kind, "text": literal})
        for match in HEX.finditer(code):
            rows.append(
                {
                    "file": str(path.relative_to(ROOT)),
                    "line": lineno,
                    "kind": "hex",
                    "text": match.group(0),
                }
            )
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description="A4 五文件硬编码审计")
    parser.add_argument("--json", action="store_true", help="机读输出")
    parser.add_argument("--strict", action="store_true", help="ui/hex 非空即退出 1")
    args = parser.parse_args()

    rows: list[dict[str, object]] = []
    for path in FILES:
        if path.exists():
            rows.extend(scan_file(path))

    violations = [r for r in rows if r["kind"] in ("ui", "hex")]
    summary = {
        "files": len([p for p in FILES if p.exists()]),
        "ui": len([r for r in rows if r["kind"] == "ui"]),
        "fallback": len([r for r in rows if r["kind"] == "fallback"]),
        "data": len([r for r in rows if r["kind"] == "data"]),
        "hex": len([r for r in rows if r["kind"] == "hex"]),
        "violations": violations,
    }
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(f"扫描 {summary['files']} 个文件：UI 文案 {summary['ui']} · 回退 {summary['fallback']} · 数据串 {summary['data']} · 色值 {summary['hex']}")
        for row in violations:
            print(f"  [{row['kind']}] {row['file']}:{row['line']}  {row['text']}")
    return 1 if args.strict and violations else 0


if __name__ == "__main__":
    raise SystemExit(main())
