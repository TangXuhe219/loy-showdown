#!/usr/bin/env python3
"""生成「技能类别表」（脱离类 / 迅捷类）——单一源 = 种子库 `skills`（2026-11-04）。

## 为什么要生成而不是手写

回合归属要区分两类换人：

- **脱离类**（遁地/掩护/泡沫幻影/恶意逃离/吓退/击鼓传花…）：技能先结算、**换人行在回合末
  甚至下一帧才到** ⇒ 换人行必须回溯到该技能所在回合；
- **迅捷类**（`is_swift=1`，翼击/龙卷风/风墙/飞羽…）：**先换人后技能**同回合 ⇒ 换人行
  属于新回合，**绝不能**回溯。

这份清单若靠人手维护，加一个新技能就会静默判错（用户 2026-11-04 实机：遁地换人落到
下一回合）。故从种子库描述派生：`description` 含「脱离/返场」= 脱离类；`is_swift=1` = 迅捷类。

## 产物（同一份数据，两端消费；禁止各写一份）

- `core/protocol-wire/src/skill_classes_generated.rs`（Rust：FFI/WASM 共用）
- `desktop/web/packages/desktop-app/src/lib/skillClasses.generated.ts`（TS 浮窗/主窗）

## 用法

```
python tools/gen_skill_classes.py           # 重生成
python tools/gen_skill_classes.py --check   # 校验产物是否过期（CI/checkpoint 可接）
```
"""

from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SEED = ROOT / "assets/seed_data/seed_rust.db"
OUT_RS = ROOT / "core/protocol-wire/src/skill_classes_generated.rs"
OUT_TS = ROOT / "desktop/web/packages/desktop-app/src/lib/skillClasses.generated.ts"

# 「脱离/返场」判定词：命中即该技能会让**自己（或使敌方）离场**，换人行必然跨到回合后。
DETACH_MARKERS = ("脱离", "返场")


def load_classes() -> tuple[list[tuple[int, str]], list[tuple[int, str]]]:
    if not SEED.exists():
        raise SystemExit(f"种子库不存在：{SEED}")
    db = sqlite3.connect(SEED)
    rows = db.execute("select id, name, is_swift, ifnull(description,'') from skills").fetchall()
    detach: list[tuple[int, str]] = []
    swift: list[tuple[int, str]] = []
    for sid, name, is_swift, desc in rows:
        if not name:
            continue
        if any(m in desc for m in DETACH_MARKERS):
            detach.append((int(sid), str(name)))
        if int(is_swift or 0) == 1:
            swift.append((int(sid), str(name)))
    detach.sort()
    swift.sort()
    return detach, swift


def render_rs(detach: list[tuple[int, str]], swift: list[tuple[int, str]]) -> str:
    def table(name: str, rows: list[tuple[int, str]]) -> str:
        body = "\n".join(f'    ({sid}, "{n}"),' for sid, n in rows)
        return f"pub const {name}: &[(u32, &str)] = &[\n{body}\n];\n"

    return (
        "// 本文件由 tools/gen_skill_classes.py 从种子库生成，**禁止手改**。\n"
        "// 重新生成：python tools/gen_skill_classes.py\n"
        "//\n"
        "// 判定口径（与 TS 产物同源，见 tools/gen_skill_classes.py 模块头）：\n"
        "// - DETACH：description 含「脱离/返场」⇒ 技能结算后离场，换人行跨回合到账，\n"
        "//   回合归属需回溯到该技能所在回合；\n"
        "// - SWIFT：is_swift=1 ⇒ 先换人后技能同回合，**禁止**回溯。\n\n"
        + table("DETACH_SKILLS", detach)
        + "\n"
        + table("SWIFT_SKILLS", swift)
        + "\n/// 技能名是否属「脱离/返场」类（换人行需回溯到该技能回合）。\n"
        + "pub fn is_detach_skill(name: &str) -> bool {\n"
        + '    DETACH_SKILLS.iter().any(|(_, n)| *n == name)\n'
        + "}\n\n"
        + "/// 技能名是否属「迅捷」类（先换人后技能，换人行属于新回合）。\n"
        + "pub fn is_swift_skill(name: &str) -> bool {\n"
        + '    SWIFT_SKILLS.iter().any(|(_, n)| *n == name)\n'
        + "}\n"
    )


def render_ts(detach: list[tuple[int, str]], swift: list[tuple[int, str]]) -> str:
    def arr(rows: list[tuple[int, str]]) -> str:
        return "[\n" + "\n".join(f"  [{sid}, {n!r}]," for sid, n in rows) + "\n]"

    return (
        "// 本文件由 tools/gen_skill_classes.py 从种子库生成，**禁止手改**。\n"
        "// 重新生成：python tools/gen_skill_classes.py\n"
        "// 判定口径与 Rust 产物（core/protocol-wire/src/skill_classes_generated.rs）同源。\n\n"
        f"export const DETACH_SKILLS: ReadonlyArray<readonly [number, string]> = {arr(detach)};\n\n"
        f"export const SWIFT_SKILLS: ReadonlyArray<readonly [number, string]> = {arr(swift)};\n\n"
        "const DETACH = new Set(DETACH_SKILLS.map(([, n]) => n));\n\n"
        "const SWIFT = new Set(SWIFT_SKILLS.map(([, n]) => n));\n\n"
        "const DETACH_IDS = new Set(DETACH_SKILLS.map(([id]) => id));\n\n"
        "const SWIFT_IDS = new Set(SWIFT_SKILLS.map(([id]) => id));\n\n"
        "/** 脱离/返场类：换人行需回溯到该技能所在回合。 */\n"
        "export function isDetachSkill(name: string | null | undefined): boolean {\n"
        "  return !!name && DETACH.has(name);\n"
        "}\n\n"
        "/** 迅捷类：先换人后技能同回合，禁止回溯。 */\n"
        "export function isSwiftSkill(name: string | null | undefined): boolean {\n"
        "  return !!name && SWIFT.has(name);\n"
        "}\n\n"
        "/** 按技能 id 判定脱离/返场类（协议行只有 id 时用这个）。 */\n"
        "export function isDetachSkillId(id: number | null | undefined): boolean {\n"
        "  return typeof id === 'number' && DETACH_IDS.has(id);\n"
        "}\n\n"
        "/** 按技能 id 判定迅捷类。 */\n"
        "export function isSwiftSkillId(id: number | null | undefined): boolean {\n"
        "  return typeof id === 'number' && SWIFT_IDS.has(id);\n"
        "}\n"
    )


def main() -> int:
    ap = argparse.ArgumentParser(description="生成技能类别表（脱离/迅捷）")
    ap.add_argument("--check", action="store_true", help="只校验产物是否过期")
    args = ap.parse_args()

    detach, swift = load_classes()
    outputs = {OUT_RS: render_rs(detach, swift), OUT_TS: render_ts(detach, swift)}

    stale = [p for p, text in outputs.items() if not p.exists() or p.read_text(encoding="utf-8") != text]
    if args.check:
        if stale:
            for p in stale:
                print(f"过期：{p.relative_to(ROOT)}")
            return 1
        print(f"技能类别表最新（脱离 {len(detach)} / 迅捷 {len(swift)}）")
        return 0

    for p, text in outputs.items():
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8", newline="\n")
        print(f"写入 {p.relative_to(ROOT)}")
    print(f"脱离类 {len(detach)} 条；迅捷类 {len(swift)} 条")
    return 0


if __name__ == "__main__":
    sys.exit(main())
