#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
gen_lineup_tables.py — 阵容码协议枚举表生成器（ADR-064 D3/D5）

单一真相源：`core/lineup-code`（`loy-showdown-lineup-code` crate）——表数据由该 crate 的
`examples/dump_tables.rs` 导出为稳定 JSON（键序稳定、pretty 2 空格、末尾换行，可逐字节 diff）。

生成产物（幂等、无时间戳，可反复重跑）：
  1. desktop/web/packages/web-app/src/core/lineupTables.generated.json
       —— dump 快照（陈旧闸门做**键级 diff** 的中间产物，`check_lineup_tables_fresh.py` 消费）
  2. desktop/web/packages/web-app/src/core/lineupTables.generated.ts
       —— Web / Windows(经 `@web/*`) 消费的 TS 常量，**渲染路径同步可用**
          （`NatureStatSelector` 等无法 await，故表不走 WASM 运行期，见 ADR-064 D3）

用法：
  python tools/gen_lineup_tables.py            # 重新生成（写盘）
  python tools/gen_lineup_tables.py --check    # 只校验是否过期（过期 exit 1；等价于 check_lineup_tables_fresh.py）
  python tools/gen_lineup_tables.py --print    # 只跑 dump 并打印 JSON（诊断）

设计约定：
  - **禁止手改生成物**（L1-016 / 知识库生成层同一治理）：改表 → 改 `core/lineup-code/src/tables.rs`
    → 重跑本脚本；
  - 生成物入库、随 checkpoint 提交；陈旧判定由 `tools/check_lineup_tables_fresh.py` 与
    `--check` 共用同一比较逻辑（单一实现）；
  - 导出名 = Web 既有消费名（`lineupCodeCore.ts` 原同名常量），值形态逐一对齐
    （`NATURE_ID_TO_MODIFIER` 为 `[increase, decrease]` 元组等），消费方 import 路径不变。
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
CORE = REPO / "core"
WEB_CORE = REPO / "desktop" / "web" / "packages" / "web-app" / "src" / "core"
OUT_JSON = WEB_CORE / "lineupTables.generated.json"
OUT_TS = WEB_CORE / "lineupTables.generated.ts"

#: dump 工具（crate 侧 examples/dump_tables.rs；stdout 为纯 JSON）
DUMP_CMD = [
    "cargo",
    "run",
    "-q",
    "--manifest-path",
    str(CORE / "Cargo.toml"),
    "-p",
    "loy-showdown-lineup-code",
    "--example",
    "dump_tables",
]


def run_dump() -> str:
    """运行 crate 的 dump_tables 导出，返回 JSON 文本（原样，含末尾换行）。"""
    proc = subprocess.run(
        DUMP_CMD,
        cwd=str(REPO),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if proc.returncode != 0:
        raise SystemExit(
            "dump_tables 运行失败（先确认 `cargo build -p loy-showdown-lineup-code` 可用）：\n"
            f"{proc.stderr.strip()}"
        )
    text = proc.stdout
    if not text.strip():
        raise SystemExit("dump_tables 输出为空（stdout 应为 JSON）")
    # 防御：确认是 JSON 对象再落盘（防 cargo 噪声混入产物）
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:  # pragma: no cover - 防御分支
        raise SystemExit(f"dump_tables 输出不是合法 JSON：{exc}") from exc
    if not isinstance(parsed, dict) or "schemaVersion" not in parsed:
        raise SystemExit("dump_tables 输出缺少 schemaVersion（表结构契约不符）")
    return text


def _ts_object(entries: list[tuple[str, str]], indent: str = "  ") -> str:
    """把 (键, 值字面量) 列表渲染为 TS 对象体（保持入参顺序 = dump 的稳定键序）。"""
    return "\n".join(f"{indent}{key}: {value}," for key, value in entries)


def _quote(value: str) -> str:
    """TS 单引号字符串字面量（转义 `\\` 与 `'`；本表内容无其它需转义字符）。"""
    escaped = value.replace("\\", "\\\\").replace("'", "\\'")
    return f"'{escaped}'"


def render_ts(dump: dict) -> str:
    """dump JSON → `lineupTables.generated.ts` 文本（导出名 = Web 既有消费名）。"""
    schema = dump["schemaVersion"]
    head = f"""/**
 * lineupTables.generated.ts — 阵容码协议枚举表（DRY 生成物，**禁止手改**）。
 *
 * 生成器：`tools/gen_lineup_tables.py`（调用 `core/lineup-code` 的 `dump_tables`，ADR-064 D3/D5）
 * 单一真相源：`core/lineup-code/src/tables.rs`（schemaVersion {schema}）
 * 改表流程：改 Rust 表 → `python tools/gen_lineup_tables.py` → 提交生成物；
 * 陈旧校验：`python tools/check_lineup_tables_fresh.py`（`--check`，接入 checkpoint）。
 *
 * 为何是构建期生成而非 WASM 运行期查询：`NatureStatSelector` 等**渲染路径**需同步表查询，
 * 无法 await（ADR-064 D3）；编解码协议逻辑本身一律走 WASM（`core/lineupCodeCore.ts` 门面）。
 * 值形态与导出名沿用 `lineupCodeCore.ts` 原有同名常量，消费方 import 路径不变。
 */
"""
    parts: list[str] = [head]

    # 性格 id → 中文名（30 项；键序 = 协议 id 序）
    entries = [(k, _quote(v)) for k, v in dump["natureIdToName"].items()]
    parts.append(
        "\n/** 游戏性格 ID → 中文名（30 项） */\n"
        "export const NATURE_ID_TO_NAME: Record<number, string> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )

    # 性格 id → [增益, 减益]（tuple 形态，与旧 TS 常量逐字一致）
    entries = [
        (k, f"[{_quote(v['increase'])}, {_quote(v['decrease'])}]")
        for k, v in dump["natureIdToModifier"].items()
    ]
    parts.append(
        "\n/** 游戏性格 ID → [增加属性, 减少属性]（英文 stat key） */\n"
        "export const NATURE_ID_TO_MODIFIER: Record<number, [string, string]> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )

    # 性格名 → id（反表）
    entries = [(f"{_quote(k)}", str(v)) for k, v in dump["natureNameToId"].items()]
    parts.append(
        "\n/** 性格中文名 → 游戏性格 ID（反表；由单一数据源派生） */\n"
        "export const NATURE_NAME_TO_ID: Record<string, number> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )

    # 血脉 id → 中文血脉名（Kotlin `bloodIdToBloodlineName` 形态）
    entries = [(k, _quote(v)) for k, v in dump["bloodIdToBloodlineName"].items()]
    parts.append(
        "\n/** 血脉 ID → 中文血脉名（CORR-LINEUP-001：属性中文名 + 「系血脉」） */\n"
        "export const BLOOD_ID_TO_BLOODLINE_NAME: Record<number, string> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )

    # 血脉 id → 标识（leader / type:<属性>）
    entries = [(k, _quote(v)) for k, v in dump["bloodIdToIdentifier"].items()]
    parts.append(
        "\n/** 血脉 ID → 本地血脉标识（`leader` / `type:<属性>`；Web 队伍槽位形态） */\n"
        "export const BLOOD_ID_TO_IDENTIFIER: Record<number, string> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )

    # 两套属性编码空间（不可混用：natureData=PERCENT / posAttr-negAttr=非 PERCENT）
    entries = [(k, _quote(v)) for k, v in dump["nonPercentAttrToStat"].items()]
    parts.append(
        "\n/** 非 PERCENT 属性（posAttr / negAttr 段，1-6）→ stat key */\n"
        "export const NON_PERCENT_ATTR_TO_STAT: Record<number, string> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )
    entries = [(f"{_quote(k)}", str(v)) for k, v in dump["statToNonPercentAttr"].items()]
    parts.append(
        "\n/** stat key → 非 PERCENT 属性类型（posAttr / negAttr 段编码用） */\n"
        "export const STAT_TO_NON_PERCENT_ATTR: Record<string, number> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )
    entries = [(k, _quote(v)) for k, v in dump["percentAttrToStat"].items()]
    parts.append(
        "\n/**\n"
        " * PERCENT 属性（natureData 段 / IV 加点，79-84）→ stat key。\n"
        " *\n"
        " * **仅用于 natureData 段解码**：与 posAttr / negAttr 段（非 PERCENT 1-6）是两个编码空间，\n"
        " * 用 1-6 表解 79-84 会全部 miss → 个体配置静默丢失（2026-09-21 修复）。\n"
        " */\n"
        "export const PERCENT_ATTR_TO_STAT: Record<number, string> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )
    entries = [(f"{_quote(k)}", str(v)) for k, v in dump["statToPercentAttr"].items()]
    parts.append(
        "\n/** stat key → PERCENT 属性类型（natureData 段 IV 编码用） */\n"
        "export const STAT_TO_PERCENT_ATTR: Record<string, number> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )

    # 共鸣魔法
    entries = [(f"{_quote(k)}", str(v)) for k, v in dump["magicNameToId"].items()]
    parts.append(
        "\n/** 共鸣魔法本地枚举名 → 道具 itemId（即阵容码 magicId 段引用值） */\n"
        "export const MAGIC_NAME_TO_ID: Record<string, number> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )
    entries = [(k, _quote(v)) for k, v in dump["magicIdToName"].items()]
    parts.append(
        "\n/** 共鸣魔法道具 itemId → 本地枚举名 */\n"
        "export const MAGIC_ID_TO_NAME: Record<number, string> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )

    # 随机槽 unit_type ↔ 属性
    entries = [(f"{_quote(k)}", str(v)) for k, v in dump["elementToGameUnitType"].items()]
    parts.append(
        "\n/** 本地属性英文枚举名 → 游戏 unit_type（导出随机槽位编码用） */\n"
        "export const ELEMENT_TO_GAME_UNIT_TYPE: Record<string, number> = {\n"
        + _ts_object(entries)
        + "\n};\n"
    )

    # 随机精灵哨兵常量
    constants = dump["constants"]
    parts.append(
        "\n/** 随机精灵 baseConfId 基准（实际值 = 10000 + 游戏 unit_type）。 */\n"
        f"export const RANDOM_PET_BASE = {constants['randomPetBase']};\n"
    )
    parts.append(
        "\n/** 随机技能哨兵 game_skill_id（阵容码中随机精灵 4 个技能槽均为该值）。 */\n"
        f"export const RANDOM_SKILL_GAME_ID = {constants['randomSkillGameId']};\n"
    )
    parts.append(
        "\n/** 随机精灵个体资质哨兵值（阵容码 natureData 段解码为 3380，UI 展示 ???）。 */\n"
        f"export const RANDOM_IV_SENTINEL = {constants['randomIvSentinel']};\n"
    )

    return "".join(parts)


def build_outputs() -> tuple[str, str]:
    """返回 (json 文本, ts 文本)。"""
    raw = run_dump()
    if not raw.endswith("\n"):
        raw += "\n"
    dump = json.loads(raw)
    return raw, render_ts(dump)


def write_if_changed(path: Path, content: str, results: list[str], check: bool) -> None:
    """内容一致 → [ok]；--check 且不一致 → [STALE]（不写盘）；否则写盘 → [written]。"""
    if path.exists() and path.read_text(encoding="utf-8") == content:
        results.append(f"  [ok] {path.relative_to(REPO)}")
        return
    if check:
        results.append(f"  [STALE] {path.relative_to(REPO)}")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    results.append(f"  [written] {path.relative_to(REPO)}")


def main(argv: list[str]) -> int:
    if "--print" in argv:
        sys.stdout.write(run_dump())
        return 0

    check = "--check" in argv
    json_text, ts_text = build_outputs()
    results: list[str] = []
    write_if_changed(OUT_JSON, json_text, results, check)
    write_if_changed(OUT_TS, ts_text, results, check)
    print("\n".join(results))
    if check and any("[STALE]" in r for r in results):
        print(
            "阵容码表产物过期：请运行 python tools/gen_lineup_tables.py 后提交"
            "（或先看 python tools/check_lineup_tables_fresh.py 的键级差异摘要）。",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
