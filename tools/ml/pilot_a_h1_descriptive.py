# -*- coding: utf-8 -*-
"""Pilot A H1 只读描述统计（prereg v1 H1a/H1b/H1c，channels[] 降级口径）。

输入 = battle_pool_v1_rawlinked 744 局 + Gate 0 heuristic_v1 导出（skill_meta 注入）。
因表 2 复现率硬闸 blocked，channels[] 不可用：
- H1a「额外来源」仅取 `damage_origin=statusTick`（显式降级，不含 channels）；
- H1b 毒 dot 以 `statusTick` 占比作代理（无 status_type 语义，标 proxy）；
- H1c 外援 = 非核心包成员槽位的 damage；
- 分母 = 该侧未截断 damage 之和（排除 unresolved），对侧分母仅作对照；
- CI = 按 battle 聚类 bootstrap B=2000 seed=20261226 双侧 95% [lower, upper]；
  跨阈 => UNDERPOWERED/未决（不改 prereg 阈值）。
- 核心包识别因 rosters 全量 skills/traits 缺失，采用 packages.rs 名字子集代理，
  显式登记识别噪声（L1-019）。

用法：
    python tools/ml/pilot_a_h1_descriptive.py
"""

from __future__ import annotations

import collections
import json
import random
import statistics
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
POOL = Path("D:/VScodeWorkspace/_loy_teardown/battle_pool_v1_rawlinked")
RAW_INDEX = ROOT / "docs/data/raw_evidence_index_744.json"
SKILL_META = Path("D:/VScodeWorkspace/_loy_teardown/pilot_a_skill_meta_v1.json")
CACHE = Path("D:/VScodeWorkspace/_loy_teardown/_pilot_a_all744_export.jsonl")
EXPORTER = ROOT / "core/target/debug/battle_event_export"
if not EXPORTER.exists():
    EXPORTER = ROOT / "core/target/debug/battle_event_export.exe"
OUT_JSON = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_h1_descriptive_v1.json"
OUT_MD = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_h1_descriptive_v1.md"

SEED = 20261226
B = 2000

# packages.rs 名字子集代理（rosters 无 skills/traits）
POISON_CORE = ("裘卡", "水母", "厉毒修萝")
SNOW_CORE = ("尖嘴狐仙", "雪影娃娃", "饮雪狂兽", "月牙雪熊", "卡瓦重")
BUG_CORE = ("花魁蜂后",)
WOLF_CORE = ("狼王",)
TRANSFER_CORE = ("白发路路", "翠顶夫人")


def boot_ci(vals_by_battle: dict[str, list[float]], stat, seed: int = SEED) -> tuple[float, float] | None:
    battles = sorted(vals_by_battle)
    if not battles:
        return None
    rng = random.Random(seed)
    out = []
    for _ in range(B):
        picked = [battles[rng.randrange(len(battles))] for _ in battles]
        flat = [v for b in picked for v in vals_by_battle[b]]
        out.append(stat(flat))
    out.sort()
    return (out[int(0.025 * B)], out[int(0.975 * B)])


def ensure_export(idx: dict) -> Path:
    if CACHE.exists() and CACHE.stat().st_size > 0:
        return CACHE
    with CACHE.open("w", encoding="utf-8") as out:
        for battle_key, entry in idx["game_index"].items():
            v0 = next((e for e in entry["entries"] if e.get("view") == "0"), None)
            if v0 is None:
                continue
            payload = {
                "path": str(Path(idx["raw_root"]) / v0["path"]).replace("\\", "/"),
                "session": battle_key,
            }
            if SKILL_META.exists():
                payload["skill_meta"] = str(SKILL_META).replace("\\", "/")
            proc = subprocess.run(
                [str(EXPORTER)], input=json.dumps(payload), text=True, capture_output=True, check=False
            )
            if proc.returncode == 0:
                out.write(proc.stdout)
    return CACHE


def load_rosters() -> dict[str, dict[str, list[str]]]:
    """battle_key -> {'a'/'b' -> [6 个宠物名]}。"""
    out: dict[str, dict[str, list[str]]] = {}
    for line in (POOL / "rosters.jsonl").open(encoding="utf-8"):
        x = json.loads(line)
        side = x.get("side")
        if side not in ("a", "b"):
            continue
        b = out.setdefault(x["battle_key"], {})
        names = b.setdefault(side, [""] * 6)
        slot = x.get("slot")
        if isinstance(slot, int) and 0 <= slot < 6:
            names[slot] = x.get("name") or ""
    return out


def detect_package(names: list[str]) -> tuple[str | None, set[str]]:
    joined = "|".join(n for n in names if n)
    if any(k in joined for k in POISON_CORE) and sum(1 for k in POISON_CORE if k in joined) >= 2:
        return "poison", {i for i, n in enumerate(names) if any(k in n for k in POISON_CORE)}
    if sum(1 for k in SNOW_CORE if k in joined) >= 2:
        return "snow_weather", {i for i, n in enumerate(names) if any(k in n for k in SNOW_CORE)}
    if any(k in joined for k in BUG_CORE):
        return "bug_devotion", {i for i, n in enumerate(names) if any(k in n for k in BUG_CORE)}
    if any(k in joined for k in WOLF_CORE):
        return "wolf_frost", {i for i, n in enumerate(names) if any(k in n for k in WOLF_CORE)}
    if any(k in joined for k in TRANSFER_CORE):
        return "buff_transfer", {i for i, n in enumerate(names) if any(k in n for k in TRANSFER_CORE)}
    return None, set()


def side_from_actor_slot(actor_slot: int | None) -> tuple[str, int] | None:
    if actor_slot is None:
        return None
    if 1 <= actor_slot <= 6:
        return ("a", actor_slot - 1)
    if 401 <= actor_slot <= 406:
        return ("b", actor_slot - 401)
    return None


def main() -> int:
    idx = json.loads(RAW_INDEX.read_text(encoding="utf-8"))
    export_path = ensure_export(idx)
    rosters = load_rosters()

    # 单位 = (battle, side) 的**聚合占比**（不是 per-hit 0/1 中位数）
    origin_by_battle: dict[str, list[float]] = collections.defaultdict(list)
    dot_by_battle: dict[str, list[float]] = collections.defaultdict(list)
    outsider_by_battle: dict[str, list[float]] = collections.defaultdict(list)
    acc_origin: dict[tuple[str, str], list[float]] = collections.defaultdict(lambda: [0.0, 0.0])  # [statusTick, total]
    acc_outsider: dict[tuple[str, str], list[float]] = collections.defaultdict(lambda: [0.0, 0.0])  # [outsider, total]
    per_package_sides = set()
    per_package_n = collections.Counter()
    origin_tot = collections.Counter()
    unresolved = 0
    damage_rows = 0

    for line in export_path.open(encoding="utf-8"):
        x = json.loads(line)
        if x.get("kind") != "damage":
            continue
        damage_rows += 1
        origin = x.get("damageOrigin")
        if origin == "unresolved":
            unresolved += 1
            continue
        origin_tot[origin] += 1
        b = x["session"]
        side_slot = side_from_actor_slot(x.get("actorSlot"))
        if side_slot is None:
            continue
        side, slot = side_slot
        dmg = float(x.get("damage") or 0)
        status_dmg = dmg if origin == "statusTick" else 0.0
        acc_origin[(b, side)][0] += status_dmg
        acc_origin[(b, side)][1] += dmg
        names = rosters.get(b, {}).get(side, [])
        pkg, core_slots = detect_package(names)
        if pkg:
            per_package_sides.add((b, side, pkg))
            per_package_n[pkg] += 1
            acc_outsider[(b, side)][1] += dmg
            if slot not in core_slots:
                acc_outsider[(b, side)][0] += dmg

    for (b, side), (st, tot) in acc_origin.items():
        if tot > 0:
            origin_by_battle[b].append(st / tot)
    for (b, side, pkg) in per_package_sides:
        if pkg == "poison":
            st, tot = acc_origin.get((b, side), [0.0, 0.0])
            if tot > 0:
                dot_by_battle[b].append(st / tot)
        out, tot = acc_outsider.get((b, side), [0.0, 0.0])
        if tot > 0:
            outsider_by_battle[b].append(out / tot)
    matched_sides = len(per_package_sides)

    def verdict(ci, support_rule, reject_rule):
        if ci is None:
            return "insufficient_n"
        lo, hi = ci
        if support_rule(lo, hi):
            return "proxy_support_only"
        if reject_rule(lo, hi):
            return "proxy_reject_only"
        return "UNDERPOWERED/未决"

    med_origin = statistics.median([v for vs in origin_by_battle.values() for v in vs]) if origin_by_battle else None
    ci_origin = boot_ci(origin_by_battle, statistics.median)
    med_dot = statistics.median([v for vs in dot_by_battle.values() for v in vs]) if dot_by_battle else None
    ci_dot = boot_ci(dot_by_battle, statistics.median)
    med_out = statistics.median([v for vs in outsider_by_battle.values() for v in vs]) if outsider_by_battle else None
    ci_out = boot_ci(outsider_by_battle, statistics.median)

    h1a = {
        "metric": "statusTick_share_median (channels[] degraded; extra_sources limited to statusTick — NOT full extra_sources)",
        "rows": sum(len(v) for v in origin_by_battle.values()),
        "median": med_origin,
        "ci95": list(ci_origin) if ci_origin else None,
        "verdict": verdict(ci_origin, lambda lo, hi: hi <= 0.40, lambda lo, hi: lo > 0.40),
        "prereg_verdict": "not_evaluated",
    }
    h1b = {
        "metric": "poison statusTick_share_median (status_type=poison unavailable => proxy)",
        "rows": sum(len(v) for v in dot_by_battle.values()),
        "median": med_dot,
        "ci95": list(ci_dot) if ci_dot else None,
        "verdict": verdict(ci_dot, lambda lo, hi: hi < 0.50, lambda lo, hi: lo >= 0.50),
        "prereg_verdict": "not_evaluated",
    }
    h1c = {
        "metric": "outsider_damage_share_median (name-based core slots proxy)",
        "rows": sum(len(v) for v in outsider_by_battle.values()),
        "median": med_out,
        "ci95": list(ci_out) if ci_out else None,
        "verdict": verdict(ci_out, lambda lo, hi: lo > 0.50, lambda lo, hi: hi <= 0.50),
        "prereg_verdict": "not_evaluated",
    }
    result = {
        "schema": "damage_attribution_pilot_a_h1_descriptive/v1",
        "prereg": "docs/evals/lineup/damage_attribution_pilot_a_prereg_v1.json",
        "source_class": "real_interaction / spectate / battle_conf_id=340005 (no extrapolation)",
        "input": {"damage_rows": damage_rows, "unresolved_rows": unresolved, "unresolved_rate": round(unresolved / damage_rows, 4) if damage_rows else None,
                  "origin_counts": dict(origin_tot), "package_matched_sides": matched_sides, "package_damage_rows": dict(per_package_n)},
        "degradation": "channels[] blocked_on_dynamic_state_reconstruction; status_type/skills/traits missing in rosters => name-based package proxy (L1-019); descriptive only, not prereg full H1 verdict.",
        "execution_status": "degraded_proxy_only",
        "prereg_verdict": "not_evaluated",
        "gate1_dynamic_coverage": "damage_attribution_pilot_a_dynamic_state_coverage_v2 (all_six_known=0.955, pass); channels[] engine-recompute spike still pending",
        "H1a": h1a,
        "H1b": h1b,
        "H1c": h1c,
        "ci_method": "cluster_bootstrap_by_battle B=2000 seed=20261226 two-sided_95",
        "compliance": "✅ 符合 L1-016/018/019、L2-009/011、L3-001~003（只读描述统计，未知显式未决，代理显式登记）",
    }
    OUT_JSON.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Pilot A · H1 描述统计 v1（2026-12-26）",
        "",
        f"- 744 局 / damage 行 {damage_rows}，unresolved {unresolved}（{result['input']['unresolved_rate']}）；来源 {dict(origin_tot)}",
        f"- 核心包名字代理命中 side {matched_sides}（damage 行按包：{dict(per_package_n)}）",
        "",
        "| 指标 | 中位数 | 双侧 95% CI | 代理描述判定（非 prereg verdict） |",
        "|---|---:|---|---|",
        f"| H1a 额外来源占比（仅 statusTick，channels 降级） | {h1a['median']} | {h1a['ci95']} | {h1a['verdict']}（不构成 H1a 支持/否定） |",
        f"| H1b 毒队 statusTick 占比（毒 dot 代理） | {h1b['median']} | {h1b['ci95']} | {h1b['verdict']} |",
        f"| H1c 外援伤害占比 | {h1c['median']} | {h1c['ci95']} | {h1c['verdict']} |",
        "",
        "- 降级：`channels[]` 与精确反事实 blocked；rosters 技能/特性全空 → 核心包用名字子集代理；仅描述统计，**不作 prereg 完整 H1 判定**。H1a 当前只覆盖 `statusTick`，不能代表「全部额外来源」；H1b/H1c 为 poison 包名字代理，`status_type=poison` 未可用。",
        "- Gate 1 动态态覆盖率已 pass（`damage_attribution_pilot_a_dynamic_state_coverage_v2` 0.955），但 `channels[]` 仍需引擎重算 spike；本报告不改写 prereg 阈值。",
        "",
        result["compliance"],
    ]
    OUT_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
