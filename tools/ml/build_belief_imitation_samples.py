#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""双视角信念语料 → 模仿学习数据集（`belief_imitation_sample/v1` · ADR-503）。

## 当前实际实现效果
把 ADR-487 Batch D 的 `decision_sample_dual/v2`（带 `belief_summary_a/b`）与
`input_complete` 数据侧代理闸（`gated_v2.jsonl`，由 `input_complete_gate.py` 口径
生成）按 `(game_uid, round, decision)` 逐行对齐，抽取 **行动选择技能主决策**
（`decision=action_selection`，标签首动作为技能且在己方技能栏内、且该侧
`input_complete` 通过）的逐侧样本：

- **观测口径（防跨视角泄漏）**：每一行的己方字段只读 `state.side_{a,b}`（己方配置与
  己方面板对玩家公开）；对手字段只读本视角公开观测 `state.visible_from_{a,b}` 与
  `belief_summary_{a,b}`。**禁止**读取对侧视角的 `side_{other}`（其中含对侧 my 侧
  f14 面板/nature 等隐藏真值）或合并 `vitals` 中的对手簇——selftest 用「篡改对手隐藏
  真值后行不变」锁定该口径（ADR-140 / ADR-179 observed 红线）。
- **数据侧代理闸（本文件内置单点）**：每侧要求 `on_field` / HP / 能量 / 己方技能栏 /
  队伍非空，且标签主技能在己方技能栏内（`label_not_in_bar` 计数不静默）；本闸是
  **数据侧代理**，生产 `input_complete` 仍以引擎/语料闸为准（L1-019）。
- **信念特征**：`belief_summary_{a,b}` 经 `belief_features` 校验（`belief_summary/v1`
  schema / mask 封闭 / 未知不填点值）；行内仅保留已知特征（`belief_known` 字典），
  训练侧按 catalog 固定键序编码为 `[scaled_value, mask]` 列（缩放单源
  `belief_features.py`）。无效摘要不静默通过：跳过并计入报告（`skipped_invalid_belief`）。
- **切分**：沿用 `build_human_clone_prior.is_held_out`（`human_clone_split_v1`，
  `fnv1a64("human_clone_split_v1:"+game_uid)%5<1` ⇒ held-out）单一真相源；
  报告只给 uid 计数与重叠数，不输出原始 uin/昵称（ADR-479 D2 / ADR-487 D6）。
- **输出**：`--out` 紧凑样本 JSONL + `--report` 数据卡 JSON（输入/闸计数/mask 覆盖/
  动态列/uid 重叠/输出 sha256）。同一输入重复运行逐字节一致。

用法（仓库根）：
    python -I tools/ml/build_belief_imitation_samples.py \
        --corpus <decision_dual_v2_belief.jsonl> \
        --gate <gated_v2.jsonl> \
        --out <belief_imitation_samples.jsonl> \
        --report <belief_imitation_dataset_report.json>
    python -I tools/ml/build_belief_imitation_samples.py --selftest

退出码：0 成功；2 对齐失配 / 空数据集 / 输入缺失（显式失败，不产出静默空报告）；
其余参数/环境错误为非 0。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import belief_features as bf  # noqa: E402
import build_human_clone_prior as hcp  # noqa: E402  （human_clone_split_v1 单一真相源）

SAMPLE_SCHEMA = "belief_imitation_sample/v1"
REPORT_SCHEMA = "belief_imitation_dataset_report/v1"
DATASET_VERSION = "belief-imitation-dataset-v1"
SPLIT_RULE = "fnv1a64('human_clone_split_v1:' + game_uid) % 5 < 1 => held_out"
NUMERIC_FIELDS = [
    "my_level/100",
    "opp_level/100",
    "my_hp_ratio",
    "opp_hp_ratio (-1=unknown)",
    "my_energy/100",
    "opp_energy/100 (-1=unknown)",
    "my_speed/500",
    "round/50",
    "my_skill_count/10",
    "opp_revealed_skill_count/10",
]


def own_skill_ids(side: dict, cluster) -> set[int]:
    """己方当前宠技能栏并集（dynamic_skills + carried + 决策前累计/初始栏 + 技能池）。"""
    out: set[int] = set()
    on = side.get("on_field") or []
    if not on:
        return out
    creature = on[0]
    for d in creature.get("dynamic_skills") or []:
        sid = d.get("skill_id")
        if isinstance(sid, int):
            out.add(sid)
    for sid in creature.get("carried_skill_ids") or []:
        if isinstance(sid, int):
            out.add(sid)
    for sid in (side.get("skill_bars") or {}).get(str(cluster), []) or []:
        if isinstance(sid, int):
            out.add(sid)
    for sid in (side.get("init_skill_bars") or {}).get(str(cluster), []) or []:
        if isinstance(sid, int):
            out.add(sid)
    for pool in side.get("skill_pools") or []:
        if pool.get("cluster") == cluster:
            for sid in (pool.get("all") or []) + (pool.get("equipped") or []):
                if isinstance(sid, int):
                    out.add(sid)
    return out


def own_team_conf_ids(side: dict) -> list[int]:
    out: list[int] = []
    for c in side.get("team") or []:
        cid = c.get("conf_id")
        if isinstance(cid, int) and cid > 0:
            out.append(cid)
    return out


def primary_label_action(labels: list) -> dict | None:
    """顺序上第一个 skill/switch 动作（输入执行顺序）。"""
    for a in labels or []:
        if isinstance(a, dict) and a.get("kind") in ("skill", "switch"):
            return a
    return None


def gate_side(side: dict, vitals: dict, labels: list) -> tuple[list[str], dict | None]:
    """数据侧 input_complete 代理闸（单侧）；返回 (reasons, primary_action)。"""
    reasons: list[str] = []
    on = side.get("on_field") or []
    if not on:
        return ["no_on_field"], primary_label_action(labels)
    primary = primary_label_action(labels)
    cluster = on[0].get("cluster")
    v = vitals.get(str(cluster)) or {}
    if v.get("hp") is None:
        reasons.append("no_hp")
    if v.get("energy") is None:
        reasons.append("no_energy")
    skills = own_skill_ids(side, cluster)
    if not skills:
        reasons.append("no_skill_bar")
    if primary is not None and primary.get("kind") == "skill":
        sid = primary.get("skill_id")
        if isinstance(sid, int) and sid not in skills:
            reasons.append("label_not_in_bar")
    if not (side.get("team") or []):
        reasons.append("no_team")
    return reasons, primary


def _num(val, default: float = -1.0) -> float:
    try:
        x = float(val)
        return x if math.isfinite(x) else default
    except (TypeError, ValueError):
        return default


def extract_side_row(dual: dict, side: str, keys: list[str]) -> tuple[dict | None, str | None]:
    """从双视角合并样本抽取一侧的模仿学习行。

    返回 `(row, skip_reason)`；skip_reason 非空表示未形成样本（调用方计数）。
    """
    state = dual.get("state") or {}
    side_key = "side_a" if side == "a" else "side_b"
    vis_key = "visible_from_a" if side == "a" else "visible_from_b"
    bs_key = "belief_summary_a" if side == "a" else "belief_summary_b"
    lab_key = "labels_a" if side == "a" else "labels_b"
    side_obj = state.get(side_key) or {}
    vitals = state.get("vitals") or {}
    labels = dual.get(lab_key) or []

    reasons, primary = gate_side(side_obj, vitals, labels)
    if reasons:
        return None, "gate:" + ",".join(reasons)
    if primary is None or primary.get("kind") != "skill":
        return None, "not_skill_primary"
    label = primary.get("skill_id")
    if not isinstance(label, int):
        return None, "label_not_int"

    on = side_obj.get("on_field") or []
    me = on[0]
    cluster = me.get("cluster")
    v = vitals.get(str(cluster)) or {}
    stats = me.get("stats") or []
    if len(stats) < 6:
        return None, "own_stats_missing"
    hp_max = _num(stats[0].get("total"), 0.0)
    speed = _num(stats[5].get("total"), 0.0)
    if hp_max <= 0 or speed <= 0:
        return None, "own_stats_invalid"
    hp = _num(v.get("hp"), 0.0)
    energy = _num(v.get("energy"), 0.0)
    my_skills = sorted(own_skill_ids(side_obj, cluster))
    if label not in my_skills:
        return None, "label_not_in_bar"
    team = own_team_conf_ids(side_obj)
    if not team:
        return None, "no_team"

    # 对手观测：只读本视角公开观测 visible_from_{a,b}；绝不读 side_{other}。
    vis = state.get(vis_key) or []
    opp_active = None
    for e in vis:
        if isinstance(e, dict) and e.get("on_field"):
            opp_active = e
            break
    if opp_active is None:
        # 未见在场对手时不回退到槽 0（避免把非在场/陈旧槽当 active）；显式跳过计数。
        return None, "no_visible_active_opponent"
    ba = opp_active.get("battle_attr") or []
    opp_conf = opp_active.get("conf_id")
    opp_conf = int(opp_conf) if isinstance(opp_conf, int) else 0
    opp_level = _num(opp_active.get("live_level") or opp_active.get("level"), 0.0)
    opp_max_hp = _num(ba[1], 0.0) if len(ba) > 1 else 0.0
    opp_hp = _num(ba[25], -1.0) if len(ba) > 25 else -1.0
    opp_energy = _num(ba[26], -1.0) if len(ba) > 26 else -1.0
    opp_hp_ratio = (opp_hp / opp_max_hp) if (opp_hp >= 0 and opp_max_hp > 0) else -1.0
    opp_energy_v = (opp_energy / 100.0) if opp_energy >= 0 else -1.0
    opp_team: list[int] = []
    opp_skill_set: set[int] = set()
    for e in vis:
        if not isinstance(e, dict):
            continue
        cid = e.get("conf_id")
        if isinstance(cid, int) and cid > 0:
            opp_team.append(cid)
        for d in e.get("dynamic_skills") or []:
            sid = d.get("skill_id")
            if isinstance(sid, int):
                opp_skill_set.add(sid)
    opp_skills = sorted(opp_skill_set)

    bs = dual.get(bs_key)
    errs = bf.validate_summary(bs, keys) if bs is not None else ["belief_summary 缺失"]
    if errs:
        return None, "invalid_belief:" + errs[0]
    known = bf.known_values(bs)

    round_no = int(dual.get("round") or 0)
    my_conf = me.get("conf_id")
    my_conf = int(my_conf) if isinstance(my_conf, int) else 0
    my_level = _num(me.get("live_level") or me.get("level"), 0.0)
    numeric = [
        my_level / 100.0,
        opp_level / 100.0,
        hp / hp_max,
        opp_hp_ratio,
        energy / 100.0,
        opp_energy_v,
        speed / 500.0,
        float(round_no) / 50.0,
        float(len(my_skills)) / 10.0,
        float(len(opp_skills)) / 10.0,
    ]
    row = {
        "schema": SAMPLE_SCHEMA,
        "game_uid": str(dual.get("game_uid")),
        "round": round_no,
        "side": side,
        "split": "held_out" if hcp.is_held_out(str(dual.get("game_uid"))) else "train",
        "label_skill_id": int(label),
        "my_conf_id": my_conf,
        "opp_conf_id": opp_conf,
        "team_conf_ids": team[:6],
        "opp_team_conf_ids": opp_team[:6],
        "my_skill_ids": my_skills,
        "opp_revealed_skill_ids": opp_skills,
        "numeric": numeric,
        "belief_known": known,
        "belief_summary_hash": bs.get("summary_hash"),
        "belief_degraded": bool(bs.get("degraded")),
    }
    return row, None


def build_from_pairs(pairs, keys: list[str]):
    """流式消费 (dual, gate) 对齐对；返回 (rows, stats)。"""
    stats = {
        "pairs": 0,
        "alignment_mismatches": 0,
        "gate_samples": 0,
        "state_a": 0,
        "state_b": 0,
        "state_both": 0,
        "label_a": 0,
        "label_b": 0,
        "complete_a": 0,
        "complete_b": 0,
        "complete_both": 0,
        "complete_side_rows": 0,
        "gate_flag_disagreement": 0,
        "gate_reasons": Counter(),
        "skipped": Counter(),
    }
    rows: list[dict] = []
    uins_train: set = set()
    uins_held: set = set()
    for dual, gate in pairs:
        stats["pairs"] += 1
        key = (str(dual.get("game_uid")), dual.get("round"), dual.get("decision"))
        gkey = (str(gate.get("game_uid")), gate.get("round"), gate.get("decision"))
        if key != gkey:
            stats["alignment_mismatches"] += 1
            continue
        if dual.get("decision") != "action_selection":
            continue
        stats["gate_samples"] += 1
        state = dual.get("state") or {}
        vitals = state.get("vitals") or {}
        ic = gate.get("input_complete") or {}
        reasons = {}
        labels_present = {}
        for side, lab_key, key_name in (("a", "labels_a", "a"), ("b", "labels_b", "b")):
            side_obj = state.get("side_a" if side == "a" else "side_b") or {}
            labels = dual.get(lab_key) or []
            reasons[side], _ = gate_side(side_obj, vitals, labels)
            labels_present[side] = bool(labels)
            for r in reasons[side]:
                stats["gate_reasons"][f"{key_name}_{r}"] += 1
            if not labels_present[side]:
                stats["gate_reasons"][f"{key_name}_no_label"] += 1
            stats[f"state_{side}"] += int(not reasons[side])
            stats[f"label_{side}"] += int(labels_present[side])
        state_both = (not reasons["a"]) and (not reasons["b"])
        # 与 input_complete_gate.py 同口径：comp_x = state_both and label_x。
        complete = {s: state_both and labels_present[s] for s in ("a", "b")}
        stats["state_both"] += int(state_both)
        for side in ("a", "b"):
            stats[f"complete_{side}"] += int(complete[side])
        stats["complete_both"] += int(complete["a"] and complete["b"])
        side_ok = complete
        for side in ("a", "b"):
            if ic and bool(ic.get(side)) != complete[side]:
                stats["gate_flag_disagreement"] += 1

        players = state.get("players") or {}
        uins = {u for u in (players.get("a_uin"), players.get("b_uin")) if u is not None}
        for side in ("a", "b"):
            if not side_ok[side]:
                continue
            stats["complete_side_rows"] += 1
            row, skip = extract_side_row(dual, side, keys)
            if row is None:
                stats["skipped"][skip or "unknown"] += 1
                continue
            rows.append(row)
            (uins_held if row["split"] == "held_out" else uins_train).update(uins)

    total = stats["gate_samples"] or 1
    stats["ratios"] = {
        k: round(stats[k] / total, 4)
        for k in ("state_a", "state_b", "state_both", "label_a", "label_b",
                  "complete_a", "complete_b", "complete_both")
    }
    stats["gate_reasons"] = dict(stats["gate_reasons"].most_common())
    stats["skipped"] = dict(stats["skipped"].most_common())
    stats["rows"] = len(rows)
    stats["uin_distinct_train"] = len(uins_train)
    stats["uin_distinct_held_out"] = len(uins_held)
    stats["uin_overlap"] = len(uins_train & uins_held)
    return rows, stats


def summarize_rows(rows: list[dict], keys: list[str]) -> dict:
    """数据卡：行/局计数、按侧、mask 覆盖、动态列、数值范围。"""
    train = [r for r in rows if r["split"] == "train"]
    held = [r for r in rows if r["split"] == "held_out"]
    per_key = {}
    known_any = 0
    for key in keys:
        known_rows = 0
        vals = set()
        lo = hi = None
        for r in rows:
            known = r.get("belief_known") or {}
            if key in known:
                known_rows += 1
                x = float(known[key])
                lo = x if lo is None else min(lo, x)
                hi = x if hi is None else max(hi, x)
                vals.add(round(x, 6))
        if known_rows:
            known_any += 1
        per_key[key] = {
            "known_rows": known_rows,
            "known_rate": round(known_rows / max(len(rows), 1), 4),
            "distinct_values_all": len(vals),
            "min": lo,
            "max": hi,
            "scale_group": bf.scale_group(key),
        }
    dynamic_keys = bf.dynamic_belief_keys(train, keys)
    return {
        "rows_train": len(train),
        "rows_held_out": len(held),
        "games_train": len({r["game_uid"] for r in train}),
        "games_held_out": len({r["game_uid"] for r in held}),
        "rows_by_side": {
            "a": sum(1 for r in rows if r["side"] == "a"),
            "b": sum(1 for r in rows if r["side"] == "b"),
        },
        "labels_train_distinct": len({r["label_skill_id"] for r in train}),
        "my_skills_train_distinct": len({s for r in train for s in r["my_skill_ids"]}),
        "belief_keys_total": len(keys),
        "belief_keys_known_any_row": known_any,
        "belief_known_any_row_rate": round(known_any / max(len(keys), 1), 4),
        "belief_dynamic_keys_train": dynamic_keys,
        "belief_constant_or_unused_keys": [k for k in keys if k not in set(dynamic_keys)],
        "belief_per_key": per_key,
    }


def _selftest_summary(keys: list[str], known: dict[str, float]) -> dict:
    mask = {k: (k in known) for k in keys}
    return {
        "schema_version": bf.SUMMARY_SCHEMA,
        "summary_hash": "0123456789abcdef",
        "features": dict(known),
        "mask": mask,
        "degraded": True,
        "degradations": ["test:stub"],
    }


def _selftest_sample(game_uid: str, round_no: int, keys: list[str]) -> tuple[dict, dict]:
    def creature(cluster, conf, hp_max, hp, energy, atk, matk, df, mdf, spd, skills):
        return {
            "cluster": cluster,
            "conf_id": conf,
            "live_level": 60,
            "level": 60,
            "on_field": True,
            "battle_attr": [0, hp_max, atk, matk, df, mdf, spd] + [0] * 19 + [hp, energy],
            "dynamic_skills": [{"skill_id": s, "slot": i + 1} for i, s in enumerate(skills)],
            "carried_skill_ids": [],
            "stats": [
                {"total": hp_max}, {"total": atk}, {"total": matk},
                {"total": df}, {"total": mdf}, {"total": spd},
            ],
        }

    side_a = {
        "on_field": [creature(1, 1001, 400, 350, 8, 150, 140, 130, 120, 180, [7000001, 7000002])],
        "team": [{"conf_id": 1001}, {"conf_id": 1002}, {"conf_id": 1003}],
        "skill_bars": {"1": [7000001, 7000002]},
        "init_skill_bars": {},
        "skill_pools": [],
    }
    side_b = {
        "on_field": [creature(401, 2001, 420, 300, 6, 160, 150, 140, 130, 190, [7100001])],
        "team": [{"conf_id": 2001}, {"conf_id": 2002}],
        "skill_bars": {"401": [7100001]},
        "init_skill_bars": {},
        "skill_pools": [],
    }
    vis_a = [{
        "cluster": 401, "conf_id": 2001, "live_level": 60, "on_field": True,
        "battle_attr": [0, 420] + [0] * 23 + [300, 6],
        "dynamic_skills": [{"skill_id": 7100001}],
    }]
    vis_b = [{
        "cluster": 1, "conf_id": 1001, "live_level": 60, "on_field": True,
        "battle_attr": [0, 400] + [0] * 23 + [350, 8],
        "dynamic_skills": [{"skill_id": 7000002}],
    }]
    dual = {
        "schema": "decision_sample_dual/v2",
        "game_uid": game_uid,
        "round": round_no,
        "decision": "action_selection",
        "state": {
            "players": {"a_uin": 11, "b_uin": 22, "a_name": "A", "b_name": "B"},
            "side_a": side_a,
            "side_b": side_b,
            "visible_from_a": vis_a,
            "visible_from_b": vis_b,
            "vitals": {
                "1": {"hp": 350, "energy": 8},
                "401": {"hp": 300, "energy": 6},
            },
        },
        "labels_a": [{"kind": "skill", "skill_id": 7000001, "side": "my"}],
        "labels_b": [{"kind": "skill", "skill_id": 7100001, "side": "my"}],
        "belief_summary_a": _selftest_summary(keys, {"opp.active.hp": 300.0, "opp.active.max_hp": 420.0}),
        "belief_summary_b": _selftest_summary(keys, {"opp.active.hp": 350.0, "opp.active.max_hp": 400.0}),
    }
    gate = {
        "game_uid": game_uid,
        "round": round_no,
        "decision": "action_selection",
        "input_complete": {"state_a": True, "state_b": True, "label_a": True, "label_b": True,
                           "a": True, "b": True, "both": True},
    }
    return dual, gate


def selftest() -> None:
    catalog = bf.load_catalog()
    keys = bf.catalog_keys(catalog)
    pairs = [_selftest_sample("game_alpha", 1, keys), _selftest_sample("game_beta", 2, keys)]
    rows, stats = build_from_pairs(pairs, keys)
    assert stats["alignment_mismatches"] == 0, stats
    assert stats["gate_samples"] == 2 and len(rows) == 4, (stats, len(rows))
    assert {r["side"] for r in rows} == {"a", "b"}
    row_a = next(r for r in rows if r["side"] == "a")
    assert row_a["label_skill_id"] == 7000001
    assert row_a["numeric"][2] == 350 / 400  # my hp ratio
    assert row_a["numeric"][3] == 300 / 420  # opp hp ratio (observed battle_attr)
    assert row_a["belief_known"] == {"opp.active.hp": 300.0, "opp.active.max_hp": 420.0}
    assert row_a["split"] == ("held_out" if hcp.is_held_out("game_alpha") else "train")

    # 观测口径泄漏不变性：篡改对侧视角（side_b 的 f14 stats / nature / 对手簇 vitals）后，
    # side_a 的行必须逐字段不变。
    dual, gate = _selftest_sample("game_alpha", 1, keys)
    mutation = json.loads(json.dumps(dual))
    mutation["state"]["side_b"]["on_field"][0]["stats"] = [{"total": 9999}] * 6
    mutation["state"]["side_b"]["on_field"][0]["nature"] = 25
    mutation["state"]["side_b"]["on_field"][0]["battle_attr"] = [9999] * 64
    mutation["state"]["vitals"]["401"] = {"hp": 4321, "energy": 99}
    row_a2, skip2 = extract_side_row(mutation, "a", keys)
    assert skip2 is None and row_a2 == row_a, "篡改对手隐藏真值不应影响 side_a 观测特征"

    # 闸：技能不在栏内 → 排除；缺能量 → 排除。
    bad = json.loads(json.dumps(dual))
    bad["labels_a"] = [{"kind": "skill", "skill_id": 9999999, "side": "my"}]
    assert extract_side_row(bad, "a", keys)[0] is None
    bad2 = json.loads(json.dumps(dual))
    bad2["state"]["vitals"]["1"] = {"hp": 350}
    assert extract_side_row(bad2, "a", keys)[0] is None

    # 对齐失配必须计数而不是静默错配。
    g2 = dict(gate)
    g2["round"] = 99
    _, st = build_from_pairs([(dual, g2)], keys)
    assert st["alignment_mismatches"] == 1 and st["rows"] == 0

    # 无效信念摘要不得静默通过。
    bad3 = json.loads(json.dumps(dual))
    bad3["belief_summary_a"]["features"]["opp.active.energy"] = 1.0
    row3, skip3 = extract_side_row(bad3, "a", keys)
    assert row3 is None and skip3 and skip3.startswith("invalid_belief")
    print("build_belief_imitation_samples selftest OK", stats["rows"], "rows")


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> None:
    if "--selftest" in sys.argv:
        selftest()
        return
    ap = argparse.ArgumentParser(description="双视角信念语料 → 模仿学习数据集（ADR-503）")
    ap.add_argument("--corpus", required=True, help="decision_dual_v2_belief.jsonl")
    ap.add_argument("--gate", required=True, help="gated_v2.jsonl（input_complete 标注）")
    ap.add_argument("--out", required=True, help="输出样本 JSONL")
    ap.add_argument("--report", required=True, help="输出数据卡报告 JSON")
    ap.add_argument("--catalog", default=str(bf.DEFAULT_CATALOG), help="belief summary catalog")
    args = ap.parse_args()

    corpus_path = Path(args.corpus)
    gate_path = Path(args.gate)
    if not corpus_path.is_file() or not gate_path.is_file():
        print("输入文件不存在", file=sys.stderr)
        raise SystemExit(2)
    catalog = bf.load_catalog(Path(args.catalog))
    keys = bf.catalog_keys(catalog)

    def pairs():
        with corpus_path.open(encoding="utf-8") as f1, gate_path.open(encoding="utf-8") as f2:
            n1 = n2 = 0
            while True:
                l1 = f1.readline()
                l2 = f2.readline()
                if not l1 and not l2:
                    break
                if not l1 or not l2:
                    print(
                        f"行数不一致：corpus={n1 + bool(l1)} gate={n2 + bool(l2)}",
                        file=sys.stderr,
                    )
                    raise SystemExit(2)
                n1 += 1
                n2 += 1
                if not l1.strip() and not l2.strip():
                    continue
                yield json.loads(l1), json.loads(l2)

    rows, stats = build_from_pairs(pairs(), keys)
    if stats["alignment_mismatches"] > 0:
        print(
            f"对齐失配 {stats['alignment_mismatches']} 条（corpus/gate 键不一致），拒绝产出数据集",
            file=sys.stderr,
        )
        raise SystemExit(2)
    if not rows:
        print("数据集为空（无可用样本），拒绝产出空报告", file=sys.stderr)
        raise SystemExit(2)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8", newline="\n") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=True, sort_keys=True) + "\n")

    card = summarize_rows(rows, keys)
    report = {
        "schema": REPORT_SCHEMA,
        "dataset_version": DATASET_VERSION,
        "feature_spec": bf.FEATURE_SPEC,
        "inputs": {
            "corpus": str(corpus_path),
            "gate": str(gate_path),
            "catalog_keys": len(keys),
            "catalog_sha256": _sha256(Path(args.catalog)),
            "pairs": stats["pairs"],
            "alignment_mismatches": stats["alignment_mismatches"],
        },
        "gate": {
            "samples_action_selection": stats["gate_samples"],
            "state_a": stats["state_a"],
            "state_b": stats["state_b"],
            "state_both": stats["state_both"],
            "label_a": stats["label_a"],
            "label_b": stats["label_b"],
            "complete_a": stats["complete_a"],
            "complete_b": stats["complete_b"],
            "complete_both": stats["complete_both"],
            "ratios": stats["ratios"],
            "reasons": stats["gate_reasons"],
            "complete_side_rows": stats["complete_side_rows"],
            "gate_flag_disagreement": stats["gate_flag_disagreement"],
            "skipped": stats["skipped"],
            "note": "数据侧 input_complete 代理闸；生产 input_complete 仍以引擎/语料闸为准",
        },
        "notes": [
            "行准入 = 重算代理闸（gate_side）；gated 文件的 input_complete 仅作逐行一致性核对（gate_flag_disagreement 计数，不作准入）。",
            "候选技能栏并集沿用既有 input_complete_gate/冒烟口径：dynamic_skills + carried + skill_bars + init_skill_bars + skill_pools.all；skill_pools.all 可能含未装备技能（既有近似，未改口径）。",
            "对手 active hp/energy 缺失时 numeric 用 -1.0 哨兵（NUMERIC_FIELDS 已标注）；未见在场对手的样本显式跳过。",
        ],
        "split": {
            "rule": SPLIT_RULE,
            "uin_distinct_train": stats["uin_distinct_train"],
            "uin_distinct_held_out": stats["uin_distinct_held_out"],
            "uin_overlap": stats["uin_overlap"],
        },
        "numeric_fields": NUMERIC_FIELDS,
        "rows": card,
        "output": {"rows": len(rows), "sha256": _sha256(out_path)},
    }
    report_path = Path(args.report)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=True, indent=1) + "\n", encoding="utf-8")
    print(json.dumps({
        "rows": len(rows),
        "rows_train": card["rows_train"],
        "rows_held_out": card["rows_held_out"],
        "games_train": card["games_train"],
        "games_held_out": card["games_held_out"],
        "belief_dynamic_keys_train": card["belief_dynamic_keys_train"],
        "gate_flag_disagreement": stats["gate_flag_disagreement"],
        "skipped": stats["skipped"],
        "uin_overlap": stats["uin_overlap"],
    }, ensure_ascii=True))


if __name__ == "__main__":
    main()
