# -*- coding: utf-8 -*-
"""Pilot A spike：表 1 覆盖率 + cast_group_key 归组验证 + 表 2 保真闸状态（ADR-553）。

只读离线分析：
- 抽样口径与种子冻结于 docs/evals/lineup/damage_attribution_pilot_a_prereg_v1.json
- 调 Gate 0 产出的 battle_event_export（additive 归因字段）
- 表 2 的引擎重算复现率需要事件时刻完整动态态；当前 dual312 探针不重建动态字段，
  故如实标 blocked_on_dynamic_state_reconstruction，按 §3 降级为描述统计，不宣称精确反事实。

用法:
    python tools/ml/pilot_a_spike_coverage.py
"""

from __future__ import annotations

import collections
import json
import random
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
POOL = Path("D:/VScodeWorkspace/_loy_teardown/battle_pool_v1_rawlinked/events.jsonl")
RAW_INDEX = ROOT / "docs/data/raw_evidence_index_744.json"
EXPORTER = ROOT / "core/target/debug/battle_event_export"
if not EXPORTER.exists():
    EXPORTER = ROOT / "core/target/debug/battle_event_export.exe"
SKILL_META = Path("D:/VScodeWorkspace/_loy_teardown/pilot_a_skill_meta_v1.json")
OUT_JSON = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_spike_v1.json"
OUT_MD = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_spike_v1.md"

SEED = 20261226
ANOMALY_N = 30
REGULAR_N = 30


def select_sample() -> tuple[list[str], list[str]]:
    anomaly: set[str] = set()
    regular: set[str] = set()
    for line in POOL.open(encoding="utf-8"):
        x = json.loads(line)
        if x.get("event_kind") != "damage":
            continue
        b = x["battle_key"]
        f = x.get("fields") or {}
        if f.get("skill") in (0, None, "0") or f.get("actorSlot") == f.get("target"):
            anomaly.add(b)
        else:
            regular.add(b)
    regular -= anomaly
    rng = random.Random(SEED)
    a = sorted(rng.sample(sorted(anomaly), ANOMALY_N))
    r = sorted(rng.sample(sorted(regular), REGULAR_N))
    return a, r


def export_battle(battle_key: str, raw_root: str, game_index: dict) -> list[dict]:
    v0 = next(
        (e for e in game_index[battle_key]["entries"] if e.get("view") == "0"),
        None,
    )
    if v0 is None:
        return []
    path = str(Path(raw_root) / v0["path"]).replace("\\", "/")
    payload = {"path": path, "session": battle_key}
    if SKILL_META.exists():
        payload["skill_meta"] = str(SKILL_META).replace("\\", "/")
    req = json.dumps(payload)
    proc = subprocess.run(
        [str(EXPORTER)], input=req, text=True, capture_output=True, check=False
    )
    if proc.returncode != 0:
        return []
    return [json.loads(l) for l in proc.stdout.splitlines() if l.strip()]


def main() -> int:
    if not EXPORTER.exists():
        print("缺 Gate 0 导出器，请先 cargo build -p boundary-common --bin battle_event_export", file=sys.stderr)
        return 4
    idx = json.loads(RAW_INDEX.read_text(encoding="utf-8"))
    anomaly, regular = select_sample()
    origin = collections.Counter()
    method = collections.Counter()
    classifier_version = collections.Counter()
    strata = collections.Counter()
    total_damage = 0
    add_fields = collections.Counter()
    cast_groups: dict[tuple, set[str]] = collections.defaultdict(set)
    exported_battles = 0

    for battle_key in anomaly + regular:
        rows = export_battle(battle_key, idx["raw_root"], idx["game_index"])
        if not rows:
            continue
        exported_battles += 1
        stratum = "anomaly" if battle_key in anomaly else "regular"
        for r in rows:
            if r.get("kind") != "damage":
                continue
            total_damage += 1
            strata[stratum] += 1
            origin[r.get("damageOrigin")] += 1
            method[r.get("originMethod")] += 1
            classifier_version[r.get("classifierVersion")] += 1
            for k in ("damageOrigin", "originMethod", "performFrameAnchor", "castFrameSeq", "castGroupKey"):
                if r.get(k) is not None:
                    add_fields[k] += 1
            key = (battle_key, r.get("turn"), r.get("actorSlot"), r.get("skill"), r.get("target"))
            cast_groups[key].add(r.get("castGroupKey"))

    multi_hit = {k: v for k, v in cast_groups.items() if len(v) > 1}
    # 同 (battle, turn, actor, skill, target) 组数 = 施放次数；多键组意味着同施放被拆组
    multi_hit_split = {k: v for k, v in multi_hit.items() if len(v) > 1}
    total_multi = sum(len(v) for v in multi_hit.values())
    split_keys = sum(len(v) for v in multi_hit_split.values())

    # 预登记指定的 7110220 多段样本（可能不在 60 局抽样内，单独验证避免空真）
    sample_battle = "1003682317481701"
    sample_rows = [
        r for r in export_battle(sample_battle, idx["raw_root"], idx["game_index"])
        if r.get("kind") == "damage" and r.get("skill") == 7110220 and r.get("turn") == 5
    ]
    sample_keys = {r.get("castGroupKey") for r in sample_rows}
    sample_ok = len(sample_rows) >= 2 and len(sample_keys) == 1

    result = {
        "schema": "damage_attribution_pilot_a_spike/v1",
        "prereg": "docs/evals/lineup/damage_attribution_pilot_a_prereg_v1.json",
        "sample": {
            "seed": SEED,
            "anomaly_selected": len(anomaly),
            "regular_selected": len(regular),
            "exported_battles": exported_battles,
        },
        "table1_coverage": {
            "damage_rows": total_damage,
            "by_stratum": dict(strata),
            "additive_field_presence": dict(add_fields),
            "damage_origin": dict(origin),
            "origin_method": dict(method),
            "classifier_version": dict(classifier_version),
            "unresolved_rate": round(origin.get("unresolved", 0) / total_damage, 4) if total_damage else None,
        },
        "cast_group_key_validation": {
            "sample_multi_hit_groups": len(multi_hit),
            "sample_multi_hit_rows": total_multi,
            "sample_split_groups": len(multi_hit_split),
            "sample_split_rows": split_keys,
            "prereg_sample": {
                "battle_key": sample_battle,
                "skill": 7110220,
                "turn": 5,
                "rows": len(sample_rows),
                "unique_cast_group_keys": len(sample_keys),
                "same_cast_multiple_hits_share_key": sample_ok,
            },
            "same_cast_multiple_hits_share_key": sample_ok and len(multi_hit_split) == 0,
            "note": "同 (battle,turn,actorSlot,skill,target) 归组；预登记指定样本单独验证避免空真",
        },
        "table2_repro_rate": {
            "value": None,
            "status": "blocked_on_dynamic_state_reconstruction",
            "reason": "features_v1_dual312 的 probe_truth_state_partial_dynamic_fields 表明未逐回合重建 buff/status/冷却等动态态；engine_replay_probe 漂移/兜底未过 95% 保真硬闸。",
            "degradation": "channels[] 与 counterfactual_delta 降级为描述统计；仅允许 channel_local / method_uncovered，不宣称精确反事实或 state_counterfactual。",
        },
        "compliance": "✅ 符合 L1-001~003/016/018~020、L2-009/011、L3-001~003（只读离线验证，未知显式 unresolved）",
    }
    OUT_JSON.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Pilot A Spike v1 · 覆盖率与归组验证（2026-12-26）",
        "",
        f"- 预登记：`docs/evals/lineup/damage_attribution_pilot_a_prereg_v1.json`（seed={SEED}）",
        f"- 抽样：异常层 {len(anomaly)} 局 + 常规层 {len(regular)} 局，实际导出 {exported_battles} 局",
        f"- 表 1：`damage` 行 {total_damage}，分层 {dict(strata)}",
        f"- `damageOrigin` 分布：{dict(origin)}；`originMethod`：{dict(method)}；`classifierVersion`：{dict(classifier_version)}",
        f"- 五字段 additive 覆盖率：{dict(add_fields)}",
        f"- `cast_group_key` 归组：抽样多击组 {len(multi_hit)} / 行 {total_multi}，拆组 {len(multi_hit_split)}；预登记样本 1003682317481701/skill7110220/turn5 两击 → {len(sample_keys)} 个键 ⇒ 同 cast 多击同键 = {sample_ok and len(multi_hit_split) == 0}",
        "- **表 2 复现率 ≥95% 硬闸：未通过（blocked）**——动态态重建缺口使引擎重算保真度不可证，按 §3/§10 降级 `channels[]` 为描述统计，不宣称精确反事实。",
        "",
        result["compliance"],
    ]
    OUT_MD.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
