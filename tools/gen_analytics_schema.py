#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
gen_analytics_schema.py — 运营埋点事件字典多端产物生成器（L1-016 单一真相源，ADR-048 AD-2）

单一真相源：packages/analytics-schema/events.json
生成产物（全部幂等、无时间戳，可反复重跑）：
  1. android/core/data/.../analytics/TrackEvents.kt                     —— Android 事件名常量
  2. desktop/web/packages/web-app/src/analytics/trackEvents.generated.ts —— Web / Windows 事件名常量
  3. core/battle-server/src/analytics_events.rs                          —— 服务端事件名白名单 + 名称合法性校验
  4. packages/analytics-schema/generated/TrackEvents.ets                 —— 鸿蒙 ArkTS 常量（鸿蒙工程落地后随包取用）

用法：
  python tools/gen_analytics_schema.py           # 生成/刷新全部产物
  python tools/gen_analytics_schema.py --check   # 只校验产物是否过期（checkpoint / CI 用，过期 exit 1）

设计约定（照 tools/gen_tokens.py 同构，ADR-046 生成链先例）：
  - 产物**禁止手改**；改事件先改 events.json → 重跑本生成器 → 各端引用。
  - 事件名三端同源，防止各端手抄分叉（分叉会让看板聚合静默失真，映射 L1-019）。
  - 服务端**不做未知事件名硬拒绝**：新旧客户端与服务端发布不同步时硬拒绝会丢数据；
    改为「格式合法即接受 + 未知名告警」，兼顾兼容性与错别字发现（ADR-048 AD-6 / §四 4.1）。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SCHEMA_JSON = REPO / "packages" / "analytics-schema" / "events.json"

KT_OUT = (
    REPO / "android" / "core" / "data" / "src" / "main" / "java"
    / "com" / "loyshowdown" / "core" / "data" / "analytics" / "TrackEvents.kt"
)
TS_OUT = REPO / "desktop" / "web" / "packages" / "web-app" / "src" / "analytics" / "trackEvents.generated.ts"
RS_OUT = REPO / "core" / "battle-server" / "src" / "analytics_events.rs"
ETS_OUT = REPO / "packages" / "analytics-schema" / "generated" / "TrackEvents.ets"

BANNER = "此文件由 tools/gen_analytics_schema.py 自动生成，勿手改；改 packages/analytics-schema/events.json 后重跑生成器。"

VALID_LAYERS = ("L0", "L1", "L2", "L3")
VALID_STATUS = ("active", "planned", "deprecated")
VALID_PROP_TYPES = ("string", "int", "bool", "enum")


# ── 载入与校验 ──────────────────────────────────────────────────────────────

class SchemaError(Exception):
    pass


def load_schema() -> dict:
    if not SCHEMA_JSON.exists():
        raise SchemaError(f"找不到真相源 {SCHEMA_JSON}")
    try:
        data = json.loads(SCHEMA_JSON.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise SchemaError(f"{SCHEMA_JSON} JSON 解析失败：{e}") from e

    events = data.get("events")
    if not isinstance(events, list) or not events:
        raise SchemaError("events 必须是非空数组")

    pattern = re.compile(data["event_name_pattern"])
    domains = set(data.get("domains", []))
    max_len = int(data.get("event_name_max_length", 64))

    seen: set[str] = set()
    names: set[str] = set()
    for i, ev in enumerate(events):
        name = ev.get("name", "")
        names.add(name)
    for i, ev in enumerate(events):
        name = ev.get("name", "")
        where = f"events[{i}] ({name or '未命名'})"
        if not name:
            raise SchemaError(f"{where}: name 缺失")
        if not pattern.match(name):
            raise SchemaError(f"{where}: name 不符合 event_name_pattern")
        if len(name) > max_len:
            raise SchemaError(f"{where}: name 超过 {max_len} 字符")
        if name in seen:
            raise SchemaError(f"{where}: name 重复（事件名必须唯一）")
        seen.add(name)
        if ev.get("layer") not in VALID_LAYERS:
            raise SchemaError(f"{where}: layer 必须是 {VALID_LAYERS}")
        if ev.get("domain") not in domains:
            raise SchemaError(f"{where}: domain 未在顶层 domains 中声明")
        if ev.get("status") not in VALID_STATUS:
            raise SchemaError(f"{where}: status 必须是 {VALID_STATUS}")
        if ev.get("status") == "deprecated":
            # 弃用事件必须有下线日期与替代事件名（业界 tracking plan 的 deprecation 纪律）：
            # 历史数据在 sunset 前仍需按旧名解读，字典是唯一依据。
            if not ev.get("sunset"):
                raise SchemaError(f"{where}: deprecated 事件必须给 sunset（下线日期）")
            succ = ev.get("superseded_by")
            if not succ:
                raise SchemaError(f"{where}: deprecated 事件必须给 superseded_by（替代事件名）")
            if succ not in names:
                raise SchemaError(f"{where}: superseded_by 指向不存在的事件 {succ}")
        if not ev.get("description"):
            raise SchemaError(f"{where}: description 缺失（事件字典须自解释）")
        for p in ev.get("properties", []):
            pt = p.get("type")
            if pt not in VALID_PROP_TYPES:
                raise SchemaError(f"{where}: 属性 {p.get('name')} 类型必须是 {VALID_PROP_TYPES}")
            if pt == "enum" and not p.get("values"):
                raise SchemaError(f"{where}: 枚举属性 {p.get('name')} 缺少 values")
    return data


# ── 产物生成 ────────────────────────────────────────────────────────────────

def kotlin_const(name: str) -> str:
    return name.upper()


def active_events(schema: dict) -> list[dict]:
    return [e for e in schema["events"] if e["status"] == "active"]


def gen_kotlin(schema: dict) -> str:
    evs = active_events(schema)
    core = [e for e in evs if e.get("core_action")]
    L: list[str] = []
    L.append("package com.loyshowdown.core.data.analytics")
    L.append("")
    L.append("/**")
    L.append(f" * 运营埋点事件名常量（{BANNER}）")
    L.append(" *")
    L.append(f" * schema_version = {schema['schema_version']}")
    L.append(" * 事件字典：packages/analytics-schema/events.json")
    L.append(" */")
    L.append("object TrackEvents {")
    for e in evs:
        if e.get("description"):
            L.append(f"    /** {e['description'].splitlines()[0]} */")
        L.append(f"    const val {kotlin_const(e['name'])} = \"{e['name']}\"")
    L.append("")
    L.append("    /** 全部已声明事件名（上报前合法性自检用）。 */")
    L.append("    val ALL: Set<String> = setOf(")
    for e in evs:
        L.append(f"        {kotlin_const(e['name'])},")
    L.append("    )")
    L.append("")
    L.append("    /** 核心动作事件（北极星指标「周活跃有效用户」口径，ADR-048 AD-7）。 */")
    L.append("    val CORE_ACTIONS: Set<String> = setOf(")
    for e in core:
        L.append(f"        {kotlin_const(e['name'])},   // {e['name']}")
    L.append("    )")
    L.append("}")
    return "\n".join(L) + "\n"


def gen_ts(schema: dict) -> str:
    evs = active_events(schema)
    core = [e for e in evs if e.get("core_action")]
    L: list[str] = []
    L.append("/**")
    L.append(f" * 运营埋点事件名常量（{BANNER}）")
    L.append(" *")
    L.append(f" * schema_version = {schema['schema_version']}")
    L.append(" * 事件字典：packages/analytics-schema/events.json")
    L.append(" * Web 与 Windows 共用本产物（desktop-app 经 @web/* 别名复用 web-app 源码）。")
    L.append(" */")
    L.append("")
    L.append("export const TrackEvents = {")
    for e in evs:
        if e.get("description"):
            L.append(f"  /** {e['description'].splitlines()[0]} */")
        L.append(f"  {e['name'].upper()}: '{e['name']}',")
    L.append("} as const;")
    L.append("")
    L.append("export type TrackEventName = (typeof TrackEvents)[keyof typeof TrackEvents];")
    L.append("")
    L.append("/** 全部已声明事件名（上报前合法性自检用）。 */")
    L.append("export const ALL_TRACK_EVENTS: readonly string[] = [")
    for e in evs:
        L.append(f"  TrackEvents.{e['name'].upper()},")
    L.append("];")
    L.append("")
    L.append("/** 核心动作事件（北极星指标「周活跃有效用户」口径，ADR-048 AD-7）。 */")
    L.append("export const CORE_ACTION_EVENTS: readonly string[] = [")
    for e in core:
        L.append(f"  TrackEvents.{e['name'].upper()},")
    L.append("];")
    return "\n".join(L) + "\n"


def gen_rust(schema: dict) -> str:
    evs = active_events(schema)
    core = [e for e in evs if e.get("core_action")]
    max_len = int(schema["event_name_max_length"])
    pattern_escaped = schema["event_name_pattern"].replace("\\", "\\\\")
    L: list[str] = []
    L.append("//! 运营埋点事件名白名单与合法性校验（ADR-048 AD-6 / §四 4.1）。")
    L.append(f"//! {BANNER}")
    L.append("//!")
    L.append("//! **口径**：格式合法即接受，未知事件名不拒绝——新旧客户端与服务端发布不同步时")
    L.append("//! 硬拒绝会静默丢数据（映射 L1-019）。未知名由调用方 `tracing::warn!` 告警，")
    L.append("//! 用于发现拼写错误，而非阻断上报。")
    L.append("")
    L.append(f'/// 事件名合法格式（与 events.json 的 event_name_pattern 同源）：`{pattern_escaped}`')
    L.append("pub fn is_valid_event_name(name: &str) -> bool {")
    L.append("    if name.is_empty() || name.len() > EVENT_NAME_MAX_LENGTH {")
    L.append("        return false;")
    L.append("    }")
    L.append("    let mut chars = name.chars();")
    L.append("    let first = chars.next().unwrap_or(' ');")
    L.append("    if !first.is_ascii_lowercase() {")
    L.append("        return false;")
    L.append("    }")
    L.append("    chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')")
    L.append("}")
    L.append("")
    L.append(f"/// 事件名最大长度（与 events.json 的 event_name_max_length 同源）。")
    L.append(f"pub const EVENT_NAME_MAX_LENGTH: usize = {max_len};")
    L.append("")
    L.append("/// 已声明的全部事件名（`status = active`）。")
    L.append("pub const EVENT_NAMES: &[&str] = &[")
    for e in evs:
        L.append(f'    "{e["name"]}",')
    L.append("];")
    L.append("")
    L.append("/// 核心动作事件（北极星指标「周活跃有效用户」口径，ADR-048 AD-7）。")
    L.append("pub const CORE_ACTION_EVENTS: &[&str] = &[")
    for e in core:
        L.append(f'    "{e["name"]}",')
    L.append("];")
    L.append("")
    L.append("/// 事件名是否已在本字典中声明（未声明 ⇒ 调用方应告警，但**仍接受**）。")
    L.append("pub fn is_known_event(name: &str) -> bool {")
    L.append("    EVENT_NAMES.contains(&name)")
    L.append("}")
    return "\n".join(L) + "\n"


def gen_ets(schema: dict) -> str:
    evs = active_events(schema)
    L: list[str] = []
    L.append("/**")
    L.append(f" * 运营埋点事件名常量（{BANNER}）")
    L.append(" *")
    L.append(f" * schema_version = {schema['schema_version']}")
    L.append(" * 鸿蒙 ArkTS 产物：鸿蒙工程落地后随包取用（ADR-048 §4.5 登记为 [PENDING]）。")
    L.append(" */")
    L.append("export class TrackEvents {")
    for e in evs:
        L.append(f"  static readonly {kotlin_const(e['name'])}: string = '{e['name']}';")
    L.append("")
    L.append("  /** 全部已声明事件名（上报前合法性自检用）。 */")
    L.append("  static readonly ALL: string[] = [")
    for e in evs:
        L.append(f"    TrackEvents.{kotlin_const(e['name'])},")
    L.append("  ];")
    L.append("}")
    return "\n".join(L) + "\n"


# ── 主流程 ──────────────────────────────────────────────────────────────────

def write_if_changed(path: Path, content: str, results: list[str], check: bool) -> None:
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


def main() -> int:
    check = "--check" in sys.argv
    try:
        schema = load_schema()
    except SchemaError as e:
        print(f"事件字典校验失败：{e}", file=sys.stderr)
        return 2

    results: list[str] = []
    write_if_changed(KT_OUT, gen_kotlin(schema), results, check)
    write_if_changed(TS_OUT, gen_ts(schema), results, check)
    write_if_changed(RS_OUT, gen_rust(schema), results, check)
    write_if_changed(ETS_OUT, gen_ets(schema), results, check)

    evs = active_events(schema)
    core = [e for e in evs if e.get("core_action")]
    all_events = schema["events"]
    planned = sum(1 for e in all_events if e.get("status") == "planned")
    deprecated = sum(1 for e in all_events if e.get("status") == "deprecated")
    print(f"事件字典 schema_version={schema['schema_version']}："
          f"active {len(evs)} 个事件（其中核心动作 {len(core)} 个）"
          + (f"；planned {planned} / deprecated {deprecated} 不入产物" if planned or deprecated else ""))
    print("\n".join(results))

    if check and any("[STALE]" in r for r in results):
        print("产物过期：请运行 python tools/gen_analytics_schema.py 后提交。", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
