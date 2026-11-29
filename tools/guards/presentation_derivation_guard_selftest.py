# -*- coding: utf-8 -*-
"""`presentation_derivation_guard.py` 自测（ADR-351 D5① · P3 Batch D-1）。

形态仿 build_path_guard_selftest，但被测闸是**文件树谓词**（非 stdin 钩子），故用临时
目录造样例树 + 子进程跑闸（与正式入口完全同路径，防自测与实战分叉）。

断言四类（任务口径）：
  1. 干净树 PASS；
  2. 注入六条禁止模式各一例 ⇒ FAIL 且报对文件（含 P1a 同函数体判定、
     P3 多行 Set 窗口、watch 薄壳新增表）；
  3. allowlist 豁免生效（函数粒度 + line_contains 粒度）；
  4. 注释行 / ADR-351 墓碑行不误报；
  附加：管控文件缺失 ⇒ FAIL（防检测面静默缩水）；--check 二次运行幂等。

用法：python tools/guards/presentation_derivation_guard_selftest.py
门禁：退出码 0 = 全通过。
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
GUARD = os.path.join(HERE, "presentation_derivation_guard.py")

# 与闸内清单一致的相对路径（自测树必须把它们全部造出来）
FILES = {
    "overlayroot": "desktop/web/packages/desktop-app/src/overlay/OverlayRoot.tsx",
    "inference": "desktop/web/packages/desktop-app/src/overlay/InferencePage.tsx",
    "battlehud": "desktop/web/packages/desktop-app/src/overlay/BattleHud.tsx",
    "hudlayout": "desktop/web/packages/desktop-app/src/overlay/hudLayout.ts",
    "skillpool": "desktop/web/packages/desktop-app/src/overlay/SkillPoolWindow.tsx",
    "settings": "desktop/web/packages/desktop-app/src/pages/SettingsPage.tsx",
    "hud": "android/app/src/main/kotlin/com/loyshowdown/app/overlay/hud/HudController.kt",
    "ovw": "android/app/src/main/kotlin/com/loyshowdown/app/overlay/BattleOverlayWindow.kt",
    "shell_ts": "desktop/web/packages/desktop-app/src/lib/skillNameGuards.ts",
    "shell_kt": "android/app/src/main/kotlin/com/loyshowdown/app/overlay/SkillNameGuards.kt",
}

CLEAN_TS = """\
import React from 'react';
export function CleanView(props: { hp: number }): React.ReactElement {
  const label = `hp ${props.hp}`;
  return <div>{label}</div>;
}
"""
CLEAN_KT = """\
package com.loyshowdown.app.overlay
class Clean {
    fun layout(x: Int): Int = x + 1
}
"""
# 注意：干净薄壳样例**刻意避开** isPlaceholder* 词干（真实壳的谓词名在真实 allowlist 豁免），
# 使 T1 空白名单即可通过；薄壳新增表/谓词的拦截由 T2d2 单独构造。
CLEAN_SHELL_TS = """\
export function placeholderCheck(name: string | null | undefined): boolean {
  return !(name ?? '').trim();
}
"""
CLEAN_SHELL_KT = """\
package com.loyshowdown.app.overlay
internal object SkillNameGuards {
    fun placeholderCheck(name: String?): Boolean = name.isNullOrBlank()
}
"""


def build_tree(root: str | Path) -> None:
    for key, rel in FILES.items():
        p = Path(root) / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        if key == "shell_ts":
            text = CLEAN_SHELL_TS
        elif key == "shell_kt":
            text = CLEAN_SHELL_KT
        elif rel.endswith(".kt"):
            text = CLEAN_KT
        else:
            text = CLEAN_TS
        p.write_text(text, encoding="utf-8", newline="\n")


def append(root: str | Path, key: str, snippet: str) -> None:
    p = Path(root) / FILES[key]
    p.write_text(p.read_text(encoding="utf-8") + snippet, encoding="utf-8", newline="\n")


def run_gate(root: str | Path, allowlist: str | Path) -> tuple[int, str]:
    p = subprocess.run(
        [sys.executable, GUARD, "--check", "--root", str(root), "--allowlist", str(allowlist)],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    return p.returncode, (p.stdout or "") + (p.stderr or "")


def write_allowlist(path: str | Path, entries: list[dict]) -> None:
    Path(path).write_text(json.dumps(
        {"version": 1, "updated": "2026-11-17", "note": "selftest", "entries": entries},
        ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="pd_guard_st_"))
    passed = failed = 0

    def report(name: str, ok: bool, detail: str = "") -> None:
        nonlocal passed, failed
        if ok:
            passed += 1
            print(f"[pd-guard-selftest] PASS {name}")
        else:
            failed += 1
            print(f"[pd-guard-selftest] FAIL {name} {detail}")

    def fresh(case: str) -> tuple[Path, Path]:
        root = tmp / case
        allow = tmp / f"{case}_allow.json"
        build_tree(root)
        write_allowlist(allow, [])
        return root, allow

    # ── T1 干净树 PASS（含 2 个观察薄壳干净形态）──
    root, allow = fresh("t01_clean")
    rc, out = run_gate(root, allow)
    report("T1 干净树通过", rc == 0, f"rc={rc} out={out[:200]}")

    # ── T2a hp-max-arithmetic：BattleHud 折算行 ──
    root, allow = fresh("t02a")
    append(root, "battlehud", "function probeA(hpMax: number): number {\n  return 100 / hpMax;\n}\n")
    rc, out = run_gate(root, allow)
    report("T2a hp-max-arithmetic 报对文件", rc == 2 and "BattleHud.tsx" in out and "hp-max-arithmetic" in out,
           f"rc={rc} out={out[:300]}")

    # ── T2a2 接收者/局部变量形态（/ side.hpMax、/ myHpMax）──
    root, allow = fresh("t02a2")
    append(root, "hudlayout", "const probeA2 = (side: { hp: number; hpMax: number }) => (side.hp / side.hpMax) * 100;\n")
    rc, out = run_gate(root, allow)
    report("T2a2 接收者形态 / side.hpMax 命中", rc == 2 and "hudLayout.ts" in out and "hp-max-arithmetic" in out,
           f"rc={rc} out={out[:300]}")

    # ── T2b damage-pct-abs：同函数体 hpPct 算术 + mostLikely ──
    root, allow = fresh("t02b")
    append(root, "overlayroot",
           "function probeB(sk: { hpPct: number; mostLikely: number }): number {\n"
           "  const abs = Math.round((sk.mostLikely / sk.hpPct) * 100);\n"
           "  return abs;\n"
           "}\n")
    rc, out = run_gate(root, allow)
    report("T2b damage-pct-abs 命中", rc == 2 and "OverlayRoot.tsx" in out and "damage-pct-abs" in out,
           f"rc={rc} out={out[:300]}")

    # ── T2b2 负对照：hpPct 算术但同函数体无 mostLikely ⇒ 不按本规则报 ──
    root, allow = fresh("t02b2")
    append(root, "overlayroot", "function probeB2(p: { hpPct: number }): number {\n  return p.hpPct * 100;\n}\n")
    rc, out = run_gate(root, allow)
    report("T2b2 无 mostLikely 不按 damage-pct-abs 误报", rc == 0, f"rc={rc} out={out[:300]}")

    # ── T2c speed-range-text：obs/theory token 拼区间 ──
    root, allow = fresh("t02c")
    append(root, "inference",
           "function probeC(r: { enemyObsMin: number; enemyObsMax: number }): string {\n"
           "  return `${r.enemyObsMin}~${r.enemyObsMax}?`;\n"
           "}\n")
    rc, out = run_gate(root, allow)
    report("T2c speed-range-text 命中", rc == 2 and "InferencePage.tsx" in out and "speed-range-text" in out,
           f"rc={rc} out={out[:300]}")

    # ── T2c2 负对照：纯字段归一（无 ~ / 模板拼接）不报 ──
    root, allow = fresh("t02c2")
    append(root, "inference",
           "function probeC2(r: { enemyObsMin?: number }): number {\n"
           "  return typeof r.enemyObsMin === 'number' ? r.enemyObsMin : 0;\n"
           "}\n")
    rc, out = run_gate(root, allow)
    report("T2c2 字段归一不误报", rc == 0, f"rc={rc} out={out[:300]}")

    # ── T2d placeholder-set：多行 new Set 含占位名（管控文件内新表）──
    root, allow = fresh("t02d")
    append(root, "skillpool", "const LOCAL_HIDDEN = new Set([\n  '撞击',\n  '聚能',\n]);\n")
    rc, out = run_gate(root, allow)
    report("T2d placeholder-set（多行 Set 窗口）命中", rc == 2 and "SkillPoolWindow.tsx" in out and "placeholder-set" in out,
           f"rc={rc} out={out[:300]}")

    # ── T2d2 watch 薄壳内另起第二张 Kotlin 表 ⇒ 也拦 ──
    root, allow = fresh("t02d2")
    append(root, "shell_kt", "    private val SECOND_TABLE = setOf(\n        \"撞击\",\n    )\n")
    rc, out = run_gate(root, allow)
    report("T2d2 观察薄壳新增第二张表被拦", rc == 2 and "SkillNameGuards.kt" in out and "placeholder-set" in out,
           f"rc={rc} out={out[:300]}")

    # ── T2e frozen-hp-concat：Kotlin 模板拼「N层冻结」 ──
    root, allow = fresh("t02e")
    append(root, "hud", "    fun probeE(n: Int): String {\n        return \"${n}层冻结\"\n    }\n")
    rc, out = run_gate(root, allow)
    report("T2e frozen-hp-concat 命中", rc == 2 and "HudController.kt" in out and "frozen-hp-concat" in out,
           f"rc={rc} out={out[:300]}")

    # ── T2f derivation-fn-def：渲染层新定义 hpLine/frozenLayers 等 ──
    root, allow = fresh("t02f")
    append(root, "ovw", "    fun frozenLayers(n: Int): Int = n\n")
    rc, out = run_gate(root, allow)
    report("T2f derivation-fn-def 命中", rc == 2 and "BattleOverlayWindow.kt" in out and "derivation-fn-def" in out,
           f"rc={rc} out={out[:300]}")

    # ── T2f2 渲染层新定义 isPlaceholderSpeed ⇒ 也拦（词干前缀）──
    root, allow = fresh("t02f2")
    append(root, "settings", "function isPlaceholderSpeedName(n: string): boolean {\n  return n.startsWith('S');\n}\n")
    rc, out = run_gate(root, allow)
    report("T2f2 isPlaceholder* 新定义被拦", rc == 2 and "SettingsPage.tsx" in out and "derivation-fn-def" in out,
           f"rc={rc} out={out[:300]}")

    # ── T3 allowlist 豁免：line_contains 粒度 + 函数粒度 ──
    root, allow = fresh("t03")
    append(root, "battlehud", "function beliefSummaryX(hpMax: number): number {\n  return 100 / hpMax;\n}\n")
    write_allowlist(allow, [{
        "file": FILES["battlehud"], "rule": "hp-max-arithmetic",
        "line_contains": "return 100 / hpMax;",
        "reason": "selftest: 排版豁免演练",
    }])
    rc, out = run_gate(root, allow)
    report("T3 line_contains 豁免生效", rc == 0, f"rc={rc} out={out[:300]}")

    root, allow = fresh("t03b")
    append(root, "battlehud", "function beliefSummary(hpMax: number): number {\n  return 100 / hpMax;\n}\n")
    write_allowlist(allow, [{
        "file": FILES["battlehud"], "rule": "*",
        "function": "beliefSummary",
        "reason": "selftest: B4 函数粒度豁免演练",
    }])
    rc, out = run_gate(root, allow)
    report("T3b 函数粒度豁免生效（rule=*）", rc == 0, f"rc={rc} out={out[:300]}")

    root, allow = fresh("t03c")
    append(root, "battlehud", "function beliefSummary(hpMax: number): number {\n  return 100 / hpMax;\n}\n")
    write_allowlist(allow, [{
        "file": FILES["battlehud"], "rule": "*",
        "function": "otherFunction",
        "reason": "selftest: 不匹配的函数名不得豁免",
    }])
    rc, out = run_gate(root, allow)
    report("T3c 不匹配的函数名不豁免", rc == 2, f"rc={rc} out={out[:200]}")

    # ── T4 注释 / ADR-351 墓碑不误报 ──
    root, allow = fresh("t04")
    append(root, "battlehud",
           "// 旧实现：const x = 100 / hpMax;（墓碑示例）\n"
           "// ADR-351 B3：旧 const per = mostLikely / hpPct * 100 已删\n"
           "/* const frozen = `${n}层冻结`; */\n"
           "const okLine = `tpl ${'撞击'}`; // 注释里的 聚能 不算\n")
    rc, out = run_gate(root, allow)
    report("T4 注释/墓碑行零误报", rc == 0, f"rc={rc} out={out[:300]}")

    # ── T5 管控文件缺失 ⇒ FAIL（防检测面缩水）──
    root, allow = fresh("t05")
    os.remove(Path(root) / FILES["settings"])
    rc, out = run_gate(root, allow)
    report("T5 管控文件缺失退出非零", rc == 2 and "缺失" in out and "SettingsPage.tsx" in out,
           f"rc={rc} out={out[:300]}")

    # ── T6 --check 幂等：同树二次运行结果一致 ──
    root, allow = fresh("t06")
    rc1, out1 = run_gate(root, allow)
    rc2, out2 = run_gate(root, allow)
    report("T6 --check 幂等", rc1 == rc2 == 0 and out1 == out2, f"rc={rc1}/{rc2}")

    # ── T7 allowlist 损坏（缺 reason）⇒ FAIL 而非静默放行 ──
    root, allow = fresh("t07")
    write_allowlist(allow, [{"file": FILES["battlehud"], "rule": "*", "function": "x"}])
    rc, out = run_gate(root, allow)
    report("T7 损坏 allowlist 退出非零", rc == 2 and "reason" in out, f"rc={rc} out={out[:300]}")

    shutil.rmtree(tmp, ignore_errors=True)
    print(f"[pd-guard-selftest] {passed} pass / {failed} fail（负例：T2a-T2f2/T3c/T5/T7）")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
