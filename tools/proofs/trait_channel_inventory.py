#!/usr/bin/env python3
"""特性通道清单（ADR-434 · 把「协议能看见的特性」对到「引擎实现了哪些通道」）。

## 为什么

协议 `et=9` 能看见特性触发（C30，33 个高纯度 id），但对拍必须先知道**该特性在引擎里
走哪个通道**：属性加成 / 连击数 / 威力 / 减伤 / 能量 / 状态与转化 / 迅捷…… 拿「属性加成」
一个通道去比全部特性，会得到 1.4% 这种无意义数字（本批实测）。

本工具**机械扫描** `trait_registry.rs` 的注册表 + 每个特性实现覆写了哪些钩子，产出：
`特性 → 实现的通道（钩子列表）`。再叠加协议触发量，就能分出三档：

| 档 | 含义 |
|---|---|
| `modeled` | 协议看得见 + 引擎实现了至少一个钩子 → 可按通道对拍 |
| `no_hook` | 协议看得见、引擎**一个钩子都没覆写** → **候选缺口**（纯占位/只注册名字） |
| `unmapped` | 协议看得见、但注册表里没有同名特性 → 名字对不上（先修映射） |

## 覆盖的钩子族（按通道归类）

- 属性：`get_conditional_stat_bonus(_with_state)`
- 连击：`get_hit_count`、`get_hit_count_override`
- 威力：`get_power_percent_delta`、`get_power_modifier`、`get_fixed_power_modifier`
- 减伤/受击：`get_incoming_damage_modifier`
- 克制：`get_type_modifier_override`
- 先手/迅捷：`get_priority_modifier`、`check_swift`
- 能量：`get_energy_cost_*`、`on_energy_*`
- 生命周期：`on_turn_start/end`、`on_switch_in/out`、`on_after_skill_damage` 等

## 用法

```
python -I tools/proofs/trait_channel_inventory.py            # 全表
python -I tools/proofs/trait_channel_inventory.py --gaps     # 只看 no_hook / unmapped
```
"""

from __future__ import annotations

import argparse
import collections
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REGISTRY = ROOT / "core" / "battle-core" / "src" / "abilities" / "trait_registry.rs"
TRAITS_DIR = ROOT / "core" / "battle-core" / "src" / "abilities" / "traits"
LINK_MAP = ROOT / "docs" / "proofs" / "observations" / "trait_link_map.json"
EVENTS_FULL = ROOT / "docs" / "proofs" / "observations" / "events_full.jsonl"

CHANNEL_OF_HOOK = {
    "get_conditional_stat_bonus": "stat",
    "get_conditional_stat_bonus_with_state": "stat",
    "get_hit_count": "hit_count",
    "get_hit_count_override": "hit_count",
    "get_power_percent_delta": "power",
    "get_power_modifier": "power",
    "get_fixed_power_modifier": "power",
    "get_incoming_damage_modifier": "incoming",
    "get_type_modifier_override": "type",
    "get_priority_modifier": "priority",
    "check_swift": "priority",
    "on_after_skill_damage": "after_damage",
    "on_turn_start": "lifecycle",
    "on_turn_end": "lifecycle",
    "on_switch_in": "lifecycle",
    "on_switch_out": "lifecycle",
    "on_faint": "lifecycle",
    "on_opponent_status_applied": "reactive",
    "on_after_damage_taken": "incoming",
    "on_before_skill_damage": "power",
    "on_ally_after_skill_damage": "after_damage",
    "on_ally_faint": "lifecycle",
    "is_permanent": "meta",
    "apply_extra_starfall_stacks": "mark",
    "get_extra_starfall_stacks": "mark",
}


def load_registry() -> dict[str, str]:
    """特性名 → 结构体名（`reg.register("名", Box::new(super::XxxTrait))`）。"""
    text = REGISTRY.read_text(encoding="utf-8")
    out = {}
    for match in re.finditer(r'reg\.register\("([^"]+)",\s*Box::new\(super::([A-Za-z0-9_]+)\)\)', text):
        out[match.group(1)] = match.group(2)
    return out


def load_hooks() -> dict[str, list[str]]:
    """结构体名 → 覆写的钩子名列表（扫 `impl Trait for X` 块内的 fn 定义）。"""
    out: dict[str, list[str]] = {}
    for path in TRAITS_DIR.rglob("*.rs"):
        text = path.read_text(encoding="utf-8")
        for match in re.finditer(r"impl\s+Trait\s+for\s+([A-Za-z0-9_]+)\s*\{", text):
            name = match.group(1)
            start = match.end()
            depth = 1
            index = start
            while index < len(text) and depth > 0:
                if text[index] == "{":
                    depth += 1
                elif text[index] == "}":
                    depth -= 1
                index += 1
            body = text[start:index]
            hooks = re.findall(r"\n\s*fn\s+([a-z_0-9]+)\s*\(", body)
            out.setdefault(name, []).extend(hooks)
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="特性通道清单")
    parser.add_argument("--gaps", action="store_true")
    args = parser.parse_args()

    registry = load_registry()
    hooks = load_hooks()

    proto_hits: collections.Counter = collections.Counter()
    if LINK_MAP.is_file():
        link_map = json.loads(LINK_MAP.read_text(encoding="utf-8"))
        high = {e["linkId"]: e["trait"] for e in link_map.get("entries") or [] if e.get("confidence") == "high"}
        if EVENTS_FULL.is_file():
            for line in EVENTS_FULL.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                event = json.loads(line)
                if event.get("kind") == "skillLink" and event.get("skill") in high:
                    proto_hits[high[event["skill"]]] += 1

    rows = []
    for trait, count in proto_hits.most_common():
        struct = registry.get(trait)
        if struct is None:
            rows.append({"trait": trait, "proto": count, "status": "unmapped", "channels": [], "hooks": []})
            continue
        impl_hooks = hooks.get(struct, [])
        channels = sorted({CHANNEL_OF_HOOK[h] for h in impl_hooks if h in CHANNEL_OF_HOOK})
        status = "no_hook" if not impl_hooks else ("no_channel" if not channels else "modeled")
        rows.append(
            {
                "trait": trait,
                "struct": struct,
                "proto": count,
                "status": status,
                "channels": channels,
                "hooks": sorted(impl_hooks),
            }
        )

    print(f"特性通道清单（协议可见 {len(rows)} 个特性）")
    if args.gaps:
        rows = [r for r in rows if r["status"] != "modeled"]
    for row in rows:
        tag = {"modeled": "✓", "no_hook": "✗无钩子", "no_channel": "△钩子不在已知通道", "unmapped": "?名字未注册"}[row["status"]]
        chans = ",".join(row["channels"]) or "-"
        print(f"  {tag:<10} {row['trait']:<12} 协议触发 {row['proto']:<5} 通道[{chans}]")
    stats = collections.Counter(r["status"] for r in rows)
    print("\n小计：", dict(stats))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
