#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
gen_tools_hub_registry.py — 工具页入口目录多端产物生成器（L1-016 单一真相源，ADR-386）

单一真相源：packages/tools-hub/registry.json
生成产物（全部幂等、无时间戳，可反复重跑）：
  1. desktop/web/packages/web-app/src/config/toolsHub.generated.ts
     —— Web/Windows 入口 id 联合类型 + 静态基线顺序
  2. core/battle-server/src/tools_hub_registry_generated.rs
     —— 服务端「平台页键 → 入口 id」映射 + 基线顺序（热度聚合用）

用法：
  python tools/gen_tools_hub_registry.py           # 生成/刷新产物
  python tools/gen_tools_hub_registry.py --check   # 只校验产物是否过期（exit 1）

设计约定（照 tools/gen_analytics_schema.py 同构）：
  - 产物**禁止手改**；改入口先改 registry.json → 重跑本生成器 → 各端引用。
  - Web 与 Android 的 page_key 口径不同（Web=标题键，Android=路由模板），
    映射只存在于本注册表一处，禁止各端手抄（分叉会让热度聚合静默失真，L1-019）。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
REGISTRY_JSON = REPO / "packages" / "tools-hub" / "registry.json"

TS_OUT = REPO / "desktop" / "web" / "packages" / "web-app" / "src" / "config" / "toolsHub.generated.ts"
RS_OUT = REPO / "core" / "battle-server" / "src" / "tools_hub_registry_generated.rs"

BANNER = "此文件由 tools/gen_tools_hub_registry.py 自动生成，勿手改；改 packages/tools-hub/registry.json 后重跑生成器。"

ID_PATTERN = re.compile(r"^[a-z][a-z0-9_]*$")


class RegistryError(Exception):
    pass


def load_registry() -> dict:
    if not REGISTRY_JSON.exists():
        raise RegistryError(f"找不到真相源 {REGISTRY_JSON}")
    try:
        data = json.loads(REGISTRY_JSON.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise RegistryError(f"{REGISTRY_JSON} JSON 解析失败：{e}") from e

    entries = data.get("entries")
    if not isinstance(entries, list) or not entries:
        raise RegistryError("entries 必须是非空数组")

    seen_ids: set[str] = set()
    seen_web: set[str] = set()
    seen_android: set[str] = set()
    for i, e in enumerate(entries):
        where = f"entries[{i}]"
        entry_id = e.get("id") or ""
        web_key = e.get("web_page_key") or ""
        android_route = e.get("android_route")
        if not ID_PATTERN.match(entry_id):
            raise RegistryError(f"{where}: id 非法（要求 snake_case）：{entry_id!r}")
        if entry_id in seen_ids:
            raise RegistryError(f"{where}: id 重复：{entry_id}")
        seen_ids.add(entry_id)
        if not web_key:
            raise RegistryError(f"{where}: web_page_key 缺失")
        if web_key in seen_web:
            raise RegistryError(f"{where}: web_page_key 重复：{web_key}")
        seen_web.add(web_key)
        if android_route is not None:
            if not isinstance(android_route, str) or not android_route:
                raise RegistryError(f"{where}: android_route 必须是非空字符串或 null")
            if android_route in seen_android:
                raise RegistryError(f"{where}: android_route 重复：{android_route}")
            seen_android.add(android_route)
    return data


def gen_ts(entries: list[dict]) -> str:
    ids = ", ".join(f"'{e['id']}'" for e in entries)
    order = ",\n  ".join(f"'{e['id']}'" for e in entries)
    return (
        "/**\n"
        f" * {BANNER}\n"
        " *\n"
        " * 入口目录单一真相源：packages/tools-hub/registry.json（ADR-386）\n"
        " */\n\n"
        f"export const TOOLS_HUB_IDS = [{ids}] as const;\n\n"
        "export type ToolsHubEntryId = (typeof TOOLS_HUB_IDS)[number];\n\n"
        "/** 静态基线顺序（= registry.json 数组顺序） */\n"
        f"export const TOOLS_HUB_DEFAULT_ORDER: readonly ToolsHubEntryId[] = [\n  {order},\n];\n"
    )


def _android_route_expr(entry: dict) -> str:
    route = entry.get("android_route")
    return f'Some("{route}")' if route else "None"


def gen_rs(entries: list[dict]) -> str:
    rows = "\n".join(
        "    ToolsHubRegistryEntry {\n"
        f"        id: \"{e['id']}\",\n"
        f"        web_page_key: \"{e['web_page_key']}\",\n"
        f"        android_route: {_android_route_expr(e)},\n"
        "    },"
        for e in entries
    )
    order = ", ".join(f"\"{e['id']}\"" for e in entries)
    return (
        f"//! {BANNER}\n"
        "//!\n"
        "//! 入口目录单一真相源：packages/tools-hub/registry.json（ADR-386）。\n\n"
        "#[derive(Debug, Clone, Copy)]\n"
        "pub struct ToolsHubRegistryEntry {\n"
        "    pub id: &'static str,\n"
        "    pub web_page_key: &'static str,\n"
        "    pub android_route: Option<&'static str>,\n"
        "}\n\n"
        "pub const TOOLS_HUB_ENTRIES: &[ToolsHubRegistryEntry] = &[\n"
        f"{rows}\n"
        "];\n\n"
        "/** 静态基线顺序（= registry.json 数组顺序） */\n"
        f"pub const TOOLS_HUB_DEFAULT_ORDER: &[&str] = &[{order}];\n\n"
        "/// 平台页键 → 入口 id。\n"
        "///\n"
        "/// - Web：`resolveRouteTitleKey` 的标题键，精确匹配；\n"
        "/// - Android：NavHost 路由模板（如 `transmission?form={form}&from={from}`），\n"
        "///   按 `?` 前的基础段匹配。\n"
        "pub fn tools_hub_entry_id_for_page_key(page_key: &str) -> Option<&'static str> {\n"
        "    let base = page_key.split('?').next().unwrap_or(page_key);\n"
        "    TOOLS_HUB_ENTRIES.iter().find_map(|e| {\n"
        "        if e.web_page_key == page_key {\n"
        "            return Some(e.id);\n"
        "        }\n"
        "        if e.android_route == Some(base) {\n"
        "            return Some(e.id);\n"
        "        }\n"
        "        None\n"
        "    })\n"
        "}\n"
    )


def write_ts(content: str, results: list[str], check: bool) -> None:
    if TS_OUT.exists() and TS_OUT.read_text(encoding="utf-8") == content:
        results.append("  [ok] desktop/web/packages/web-app/src/config/toolsHub.generated.ts")
        return
    if check:
        results.append("  [STALE] desktop/web/packages/web-app/src/config/toolsHub.generated.ts")
        return
    TS_OUT.parent.mkdir(parents=True, exist_ok=True)
    TS_OUT.write_text(content, encoding="utf-8", newline="\n")
    results.append("  [written] desktop/web/packages/web-app/src/config/toolsHub.generated.ts")


def write_rs(content: str, results: list[str], check: bool) -> None:
    if RS_OUT.exists() and RS_OUT.read_text(encoding="utf-8") == content:
        results.append("  [ok] core/battle-server/src/tools_hub_registry_generated.rs")
        return
    if check:
        results.append("  [STALE] core/battle-server/src/tools_hub_registry_generated.rs")
        return
    RS_OUT.parent.mkdir(parents=True, exist_ok=True)
    RS_OUT.write_text(content, encoding="utf-8", newline="\n")
    results.append("  [written] core/battle-server/src/tools_hub_registry_generated.rs")


def main() -> int:
    check = "--check" in sys.argv
    try:
        registry = load_registry()
    except RegistryError as e:
        print(f"入口注册表校验失败：{e}", file=sys.stderr)
        return 2

    entries = registry["entries"]
    results: list[str] = []
    write_ts(gen_ts(entries), results, check)
    write_rs(gen_rs(entries), results, check)

    print(f"工具入口注册表 version={registry.get('version')}：共 {len(entries)} 项")
    print("\n".join(results))

    if check and any("[STALE]" in r for r in results):
        print("产物过期：请运行 python tools/gen_tools_hub_registry.py 后提交。", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
