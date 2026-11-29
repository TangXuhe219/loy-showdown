#!/usr/bin/env python
"""识别域零权级闸（L1-020）：视觉/OCR 不得写入真值字段。

规则来源：`.trae/rules/整体.md` L1-020 + `codereview.md` 10.12。
背景：CORR-BATTLE-045 旧表述「视觉只在协议缺席时填补缺口」把视觉登记为最低权级真值，
与用户口径（零权级、只校准不赋值）相反，导致同一错误被重复实现——规则文档能约束
"读到的人"，约束不了"读不到的人"，故加本闸：让违规在提交阶段失败。

判定（只看**新增行**，不追溯历史欠账）：
1. 新增行同时命中「写入口标识」+「视觉来源标识」 ⇒ **违规**（exit 1）。
   允许的写法是在同一行标注 `provenance:protocol|engine|config|evidence`——
   其中 evidence = 只进证据/展示通道、不进真值。
2. 新增行命中写入口但没有 `provenance:` 标注 ⇒ **提示**（不阻断），督促后续补齐来源。

用法：
  python -I tools/guards/vision_write_guard.py --staged   # 提交闸（默认）
  python -I tools/guards/vision_write_guard.py --all      # 全仓体检（只报告）
  python -I tools/guards/vision_write_guard.py --self-test
"""

from __future__ import annotations

import os
import re
import subprocess
import sys

# 写入口：把数据写进引擎 / 真相账 / 名单 / 技能面的调用点。
WRITE_CALLS = (
    "setcarriedskills",
    "set_carried_skills",
    # 2026-11-10 修正：原为 "upsertsitepet"（拼写错误，camelCase 实际是 upsertsidepet），
    # 导致本闸对 TS/JS 的 `upsertSidePet(...)` 调用**全盲**（desktop-app 有 6+ 处调用点，
    # 是出现频率最高的写入口）；snake_case（Rust/FFI/Kotlin 侧）一直正常。
    "upsertsidepet",
    "upsert_side_pet",
    "battle_override_state",
    "battleoverridestate",
    "adoptenginesnapshot",
    "truth_new_battle",
    "truthreveal",
    "truth_reveal",
    "store_roster_cache",
    "replace_runtime_skill",
    "replaceruntimeskill",
    "setskillface",
    "set_skill_face",
    # 2026-11-10 补充：引擎侧技能面真值的**实际写入点**（`PetBattleState::set_skill_face_source`）。
    # 原清单只有 `set_skill_face`（桌面端取技能面），而引擎写入口叫 `set_skill_face_source`，
    # 词尾 `_source` 让 `\bset_skill_face\b` 对不上——技能面这一 L1-020 主战场因此逃过闸。
    "set_skill_face_source",
    "mergeskills",
    "merge_skills",
)

# 视觉来源标识（小写匹配）。
VISION_TOKENS = (
    "vision",
    "ocr",
    "visualskill",
    "visual_skill",
    "popupskills",
    "popup_skills",
    "ocrname",
    "ocr_name",
    "visualskills",
    "visual_skills",
    "avatartruth",
    "avatar_truth",
)

# 允许的来源标注（同一行）；`provenance:vision` 不允许。
PROVENANCE_RE = re.compile(r"provenance\s*:\s*([a-z_]+)", re.IGNORECASE)
ALLOWED_PROVENANCE = {"protocol", "engine", "config", "evidence"}

SOURCE_EXT = (".ts", ".tsx", ".js", ".jsx", ".kt", ".rs", ".dart", ".swift")

COMMENT_PREFIXES = ("//", "///", "#", "*", "/*", "--")


def _is_comment(line: str) -> bool:
    s = line.strip()
    if not s:
        return True
    if s.startswith(COMMENT_PREFIXES):
        return True
    return s.startswith("/*") and s.endswith("*/")


def check_added_line(path: str, lineno: int, code: str):
    """返回 (violation_reason|None, warn_reason|None)。"""
    low = code.lower()
    if not any(w in low for w in WRITE_CALLS):
        return None, None
    if _is_comment(code):
        return None, None

    prov = PROVENANCE_RE.search(code)
    prov_value = prov.group(1).lower() if prov else None

    if any(t in low for t in VISION_TOKENS):
        if prov_value in ALLOWED_PROVENANCE:
            # 来源标注与视觉标识并存：说明是"以协议/证据为主 + 视觉参与"的混用，
            # 仍需人工确认视觉是否真的没入值（L1-020 零权级）。
            return (
                f"写入口出现视觉来源且标注 provenance:{prov_value}——"
                "视觉零权级，若确有视觉入值必须改为 evidence 通道或删除该入值",
                None,
            )
        return (
            "写入口出现视觉/OCR 来源（L1-020：视觉只校准不赋值）",
            None,
        )

    if prov_value is None:
        return None, "写入口缺少 provenance 标注（protocol|engine|config|evidence）"
    if prov_value == "vision":
        return "provenance:vision 不允许（L1-020 视觉零权级）", None
    return None, None


def _iter_diff_added(diff_text: str):
    """从 `git diff -U0` 文本产出 (path, lineno, code)。"""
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
            if path and path.endswith(SOURCE_EXT):
                yield path, new_line, raw[1:]
            new_line += 1


def check_text(diff_text: str):
    violations, warns = [], []
    for path, lineno, code in _iter_diff_added(diff_text):
        v, w = check_added_line(path, lineno, code)
        if v:
            violations.append(f"{path}:{lineno}: {v} :: {code.strip()[:160]}")
        elif w:
            warns.append(f"{path}:{lineno}: {w} :: {code.strip()[:160]}")
    return violations, warns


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
    violations, warns = [], []
    for base, dirs, files in os.walk(root):
        dirs[:] = [
            d
            for d in dirs
            if d not in {".git", "node_modules", "target", "dist", "build", ".venv", "__pycache__"}
        ]
        for name in files:
            if not name.endswith(SOURCE_EXT):
                continue
            p = os.path.join(base, name)
            try:
                with open(p, encoding="utf-8", errors="replace") as fh:
                    for i, line in enumerate(fh, 1):
                        v, w = check_added_line(p, i, line)
                        rel = os.path.relpath(p, root)
                        if v:
                            violations.append(f"{rel}:{i}: {v} :: {line.strip()[:160]}")
                        elif w:
                            warns.append(f"{rel}:{i}: {w} :: {line.strip()[:160]}")
            except OSError:
                continue
    return violations, warns


def self_test() -> int:
    cases = [
        ("const ids = visualSkills.map(x => x.id); setCarriedSkills(side, idx, ids);", True),
        ("setCarriedSkills(side, idx, protoIds); // provenance:protocol", False),
        ("setCarriedSkills(side, idx, ocrIds, 'vision');", True),
        ("upsertSidePet(enemyIdx, idx, JSON.stringify(pet));", False),  # 仅提示
        ("// 视觉不得写入 setCarriedSkills（说明性注释）", False),
    ]
    failed = 0
    for code, expect_violation in cases:
        v, _ = check_added_line("x.ts", 1, code)
        if bool(v) != expect_violation:
            print(f"FAIL: {code} -> {v}")
            failed += 1
    print(f"self-test: {len(cases) - failed}/{len(cases)} passed")
    return 1 if failed else 0


def main(argv) -> int:
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    if "--self-test" in argv:
        return self_test()
    if "--all" in argv:
        violations, warns = scan_all(root)
        for w in warns[:20]:
            print(f"WARN {w}")
        for v in violations:
            print(f"FAIL {v}")
        print(f"summary: violations={len(violations)} warns={len(warns)}")
        return 1 if violations else 0

    violations, warns = check_text(staged_diff())
    for w in warns[:10]:
        print(f"WARN {w}")
    for v in violations:
        print(f"FAIL {v}")
    if violations:
        print(
            "识别域零权级闸（L1-020）：视觉/OCR 不得写入名单/技能面/出战/揭示等真值字段。\n"
            "  允许：协议帧 / 引擎 / 用户配置；视觉只能进 evidence（证据、冲突检测）通道。\n"
            "  规则：.trae/rules/整体.md L1-020；审查：codereview.md 10.12。"
        )
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
