#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 ADR-479 双视角决策语料生成人类行为克隆臂 v1 的小体积聚合先验（仅内部评测）。

## 当前实际实现效果（v1 · 频率型行为先验）
- 输入：`decision_dual_v2.jsonl`（`tools/ml/dual_view_merge.py` 产出的双视角聚合样本）。
- 输出：`human_clone_prior/v1` JSON（只有物种名 / 技能名 / 槽位计数，不含 uin、昵称等原文标识）：
  - `species[species].skill_counts` / `switch_count`：训练分组内的「当前出战物种 → 玩家动作」频率；
  - `global_skill_counts` / `action_kind_counts`：训练分组内全局回退频率；
  - `switch_slot_counts` / `forced_slot_counts`：换人/强制补位的目标槽位频率（槽位 0..5）；
  - `held_out_eval`：按 `game_uid` 分组切分后的离线代理指标（kind 准确率、技能 top-1、
    强制补位 top-1 与覆盖率；只用于诚实披露模型强度，不是引擎对局指标）。
- 分组切分（沿用 ADR-479 D2 的 uid 分组口径）：
  `fnv1a64("human_clone_split_v1:" + game_uid) % 5 == 0` ⇒ held-out，其余为 train。
  所有聚合计数只来自 train；held-out 只用于算离线指标，不回流模型。
- 显式降级：
  - 物种按 `state.side_*.on_field[].conf_id → pet_forms.game_pet_id → pet_name`
    做**物种级**映射（不区分形态；多形态物种合并统计）；
  - 技能 id → 名依次查种子库 `skills.game_skill_id`、`counter_skill_ids.json`、
    `effect_names_generated.rs` / `skill_names_extra_generated.rs`；仍未命中的标签显式跳过
    并写入 `source.skill_label_unmapped`；
  - 强制换人槽位从 `labels_owner[].pets[].pet_id` 反推（1..6→0..5 或 401..406→0..5）；
  - 只统计「当前出战槽」的动作：技能的 `actor_slot` / 换人的 `from_cluster` 必须等于
    `on_field[0].cluster`（非出战槽的附加动作计数进 `stats.*_not_active_slot` 并跳过）；
  - 本产物只服务评测（ADR-486 隐藏信息池），不进入产品运行路径；仅内部评测、单列统计。

用法（仓库根）：
    python -I tools/ml/build_human_clone_prior.py \
      --corpus <decision_dual_v2.jsonl> --db <seed.sqlite> \
      --out docs/evals/advisor/human_clone_prior_v1.json
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from collections import Counter, defaultdict
from pathlib import Path

SCHEMA = "human_clone_prior/v1"
GENERATOR_VERSION = "human-clone-prior-v1"
SPLIT_PREFIX = "human_clone_split_v1:"
SPLIT_MOD = 5
HELDOUT_BUCKETS = 1


def fnv1a64(data: bytes) -> int:
    h = 0xCBF29CE484222325
    for b in data:
        h ^= b
        h = (h * 1099511628211) & 0xFFFFFFFFFFFFFFFF
    return h


def split_bucket(game_uid: str) -> int:
    return fnv1a64((SPLIT_PREFIX + game_uid).encode("utf-8")) % SPLIT_MOD


def is_held_out(game_uid: str) -> bool:
    return split_bucket(game_uid) < HELDOUT_BUCKETS


def cluster_to_slot(cluster) -> int | None:
    """协议 cluster（1..6 或 401..406）→ 槽位下标 0..5；其他返回 None（不猜）。"""
    if cluster is None:
        return None
    try:
        c = int(cluster)
    except (TypeError, ValueError):
        return None
    if 1 <= c <= 6:
        return c - 1
    if 401 <= c <= 406:
        return c - 401
    return None


def load_skill_names(db_path: Path, repo_root: Path) -> tuple[dict[int, str], dict[str, int]]:
    """返回 (技能 id→名, 来源统计)。优先级：种子库 > counter_skill_ids > 生成表。"""
    names: dict[int, str] = {}
    source_stats = Counter()

    def put(sid: int, name: str | None, source: str) -> None:
        if not name:
            return
        if sid not in names:
            names[sid] = name
            source_stats[source] += 1

    con = sqlite3.connect(str(db_path))
    try:
        rows = con.execute(
            "select game_skill_id, name from skills where game_skill_id is not null"
        ).fetchall()
    finally:
        con.close()
    for sid, name in rows:
        try:
            put(int(sid), str(name), "db.skills")
        except (TypeError, ValueError):
            pass

    counter_path = repo_root / "assets" / "seed_data" / "counter_skill_ids.json"
    if counter_path.exists():
        try:
            arr = json.loads(counter_path.read_text(encoding="utf-8"))
            for item in arr if isinstance(arr, list) else []:
                if isinstance(item, dict) and item.get("id") is not None:
                    try:
                        put(int(item["id"]), item.get("name"), "counter_skill_ids")
                    except (TypeError, ValueError):
                        pass
        except Exception as exc:  # 显式记录，不静默
            source_stats["counter_skill_ids_read_error"] = 1
            print(f"[human-clone] counter_skill_ids 读取失败: {exc}", file=sys.stderr)

    for rel in (
        "core/protocol-wire/src/effect_names_generated.rs",
        "core/protocol-wire/src/skill_names_extra_generated.rs",
    ):
        path = repo_root / rel
        if not path.exists():
            source_stats[f"{rel}:missing"] = 1
            continue
        text = path.read_text(encoding="utf-8")
        for sid, name in re.findall(r'\(\s*(\d+)\s*,\s*"([^"]+)"\s*\)', text):
            put(int(sid), name, path.name)

    return names, dict(sorted(source_stats.items()))


def load_pet_names(db_path: Path) -> tuple[dict[int, str], int]:
    """game_pet_id → pet_name；同一 id 多物种名时取排序第一个并计歧义。"""
    con = sqlite3.connect(str(db_path))
    try:
        rows = con.execute(
            "select distinct game_pet_id, pet_name from pet_forms where game_pet_id is not null"
        ).fetchall()
    finally:
        con.close()
    by_id: dict[int, list[str]] = defaultdict(list)
    for gid, name in rows:
        try:
            by_id[int(gid)].append(str(name))
        except (TypeError, ValueError):
            continue
    out: dict[int, str] = {}
    ambiguous = 0
    for gid, names in by_id.items():
        uniq = sorted(set(names))
        if len(uniq) > 1:
            ambiguous += 1
        out[gid] = uniq[0]
    return out, ambiguous


def sorted_counts(counter: Counter) -> dict:
    return {str(k): int(counter[k]) for k in sorted(counter, key=lambda x: str(x))}


def build(corpus: Path, db_path: Path, repo_root: Path) -> dict:
    skill_names, skill_map_sources = load_skill_names(db_path, repo_root)
    pet_names, pet_ambiguous = load_pet_names(db_path)

    train_groups: set[str] = set()
    heldout_groups: set[str] = set()
    train_skill: dict[str, Counter] = defaultdict(Counter)
    train_switch: Counter = Counter()
    global_skill: Counter = Counter()
    global_switch = 0
    global_kind: Counter = Counter()
    switch_slots: Counter = Counter()
    forced_slots: Counter = Counter()

    # held-out 侧原始观测（只在切分后评估，不参与计数）
    ho_kind: list[tuple[str | None, str]] = []  # (species, kind)
    ho_skill: list[tuple[str | None, str]] = []  # (species, skill_name)
    ho_forced: list[int] = []

    stats = Counter()
    action_selection_samples = 0
    forced_switch_samples = 0

    with corpus.open("r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                o = json.loads(line)
            except json.JSONDecodeError:
                stats["bad_json_lines"] += 1
                continue
            decision = o.get("decision")
            game_uid = str(o.get("game_uid") or "")
            if not game_uid:
                stats["missing_game_uid"] += 1
                continue
            held = is_held_out(game_uid)
            (heldout_groups if held else train_groups).add(game_uid)

            if decision == "action_selection":
                action_selection_samples += 1
                state = o.get("state") or {}
                completeness = o.get("completeness") or {}
                if not completeness.get("state_both_sides", False):
                    stats["action_state_not_both"] += 1
                    continue
                for side in ("a", "b"):
                    if not completeness.get(f"label_{side}", False):
                        stats[f"action_label_{side}_missing"] += 1
                        continue
                    sd = state.get(f"side_{side}") or {}
                    on_field = sd.get("on_field") or []
                    species = None
                    active_cluster = None
                    if on_field:
                        conf_id = on_field[0].get("conf_id")
                        active_cluster = on_field[0].get("cluster")
                        if conf_id is not None:
                            try:
                                species = pet_names.get(int(conf_id))
                            except (TypeError, ValueError):
                                species = None
                        if species is None:
                            stats["species_unmapped"] += 1
                    labels = o.get(f"labels_{side}") or []
                    if not labels:
                        stats[f"action_labels_{side}_empty"] += 1
                    for lab in labels:
                        kind = lab.get("kind")
                        if kind == "skill":
                            stats["skill_labels_total"] += 1
                            actor_slot = lab.get("actor_slot")
                            if (
                                active_cluster is not None
                                and actor_slot is not None
                                and actor_slot != active_cluster
                            ):
                                stats["skill_labels_not_active_slot"] += 1
                                continue
                            sid = lab.get("skill_id")
                            name = None
                            if sid is not None:
                                try:
                                    name = skill_names.get(int(sid))
                                except (TypeError, ValueError):
                                    name = None
                            if name is None:
                                stats["skill_labels_unmapped"] += 1
                                continue
                            if held:
                                ho_kind.append((species, "skill"))
                                ho_skill.append((species, name))
                            else:
                                global_skill[name] += 1
                                global_kind["skill"] += 1
                                if species is not None:
                                    train_skill[species][name] += 1
                        elif kind == "switch":
                            stats["switch_labels_total"] += 1
                            from_cluster = lab.get("from_cluster")
                            if (
                                active_cluster is not None
                                and from_cluster is not None
                                and from_cluster != active_cluster
                            ):
                                stats["switch_labels_not_active_slot"] += 1
                                continue
                            slot = cluster_to_slot(lab.get("to_cluster"))
                            if held:
                                ho_kind.append((species, "switch"))
                                if slot is not None:
                                    pass  # held-out 目标槽位不计入模型，只记 kind
                            else:
                                global_switch += 1
                                global_kind["switch"] += 1
                                if species is not None:
                                    train_switch[species] += 1
                                if slot is not None:
                                    switch_slots[str(slot)] += 1
                        else:
                            stats[f"label_kind_other:{kind}"] += 1
            elif decision == "forced_switch":
                forced_switch_samples += 1
                owner = o.get("decision_owner")
                labels = o.get("labels_owner") or []
                if not labels and owner in ("a", "b"):
                    labels = o.get(f"labels_{owner}") or []
                for lab in labels:
                    if lab.get("kind") not in ("supply", "switch"):
                        continue
                    for pet in lab.get("pets") or []:
                        slot = cluster_to_slot(pet.get("pet_id"))
                        if slot is None:
                            stats["forced_slot_unmapped"] += 1
                            continue
                        if held:
                            ho_forced.append(slot)
                        else:
                            forced_slots[str(slot)] += 1
                        stats["forced_labels_total"] += 1
            else:
                stats[f"decision_other:{decision}"] += 1

    # ── held-out 离线代理指标（train 模型；无支持时不计入分母，覆盖率单列）──
    species_totals = {
        sp: sum(c.values()) + train_switch.get(sp, 0) for sp, c in train_skill.items()
    }
    global_total = sum(global_skill.values()) + global_switch

    def kind_posterior(species: str | None) -> tuple[float, float]:
        if species in train_skill or species in train_switch:
            sk = sum(train_skill.get(species, Counter()).values())
            sw = train_switch.get(species, 0)
            tot = sk + sw
            if tot > 0:
                return sk / tot, sw / tot
        if global_total > 0:
            return sum(global_skill.values()) / global_total, global_switch / global_total
        return 0.5, 0.5

    kind_n = 0
    kind_correct = 0
    for species, true_kind in ho_kind:
        if species is not None and (species in train_skill or species in train_switch):
            stats["heldout_kind_species_supported"] += 1
        p_skill, p_switch = kind_posterior(species)
        pred = "skill" if p_skill >= p_switch else "switch"
        kind_n += 1
        if pred == true_kind:
            kind_correct += 1

    # 技能 top-1：候选限定为该物种在 train 中出现过的技能（无物种条目则用全局）；
    # 无任何支持 ⇒ unsupported（不计入准确率分母）。
    global_top = max(global_skill, key=lambda k: (global_skill[k], k)) if global_skill else None
    species_top = {
        sp: max(c, key=lambda k: (c[k], k)) for sp, c in train_skill.items() if c
    }
    skill_n = 0
    skill_supported = 0
    skill_correct = 0
    for species, name in ho_skill:
        skill_n += 1
        if species is not None and species in species_top:
            skill_supported += 1
            if name == species_top[species]:
                skill_correct += 1
        elif species is not None and species not in train_skill and global_top is not None:
            # 物种无支持 ⇒ 回退全局模型
            skill_supported += 1
            if name == global_top:
                skill_correct += 1
        elif global_top is not None:
            skill_supported += 1
            if name == global_top:
                skill_correct += 1

    forced_top = None
    if forced_slots:
        forced_top = max(forced_slots, key=lambda k: (forced_slots[k], k))
    forced_n = len(ho_forced)
    forced_correct = 0
    if forced_top is not None:
        for slot in ho_forced:
            if str(slot) == forced_top:
                forced_correct += 1

    def rate(num: int, den: int) -> float | None:
        return None if den == 0 else num / den

    artifact = {
        "schema": SCHEMA,
        "generator_version": GENERATOR_VERSION,
        "source": {
            "corpus_file": corpus.name,
            "usage_policy": "internal_eval_only_single_listed",
            "games_total": len(train_groups) + len(heldout_groups),
            "train_groups": len(train_groups),
            "heldout_groups": len(heldout_groups),
            "action_selection_samples": action_selection_samples,
            "forced_switch_samples": forced_switch_samples,
            "split_rule": "fnv1a64('human_clone_split_v1:' + game_uid) % 5 < 1 => held_out",
            "skill_map_sources": skill_map_sources,
            "skill_labels_total": stats["skill_labels_total"],
            "skill_labels_unmapped": stats["skill_labels_unmapped"],
            "skill_label_coverage": rate(
                stats["skill_labels_total"] - stats["skill_labels_unmapped"],
                stats["skill_labels_total"],
            ),
            "pet_id_ambiguous_species": pet_ambiguous,
            "stats": dict(sorted(stats.items())),
        },
        "model": {
            "global_skill_counts": sorted_counts(global_skill),
            "global_switch_count": int(global_switch),
            "action_kind_counts": sorted_counts(global_kind),
            "switch_slot_counts": sorted_counts(switch_slots),
            "forced_slot_counts": sorted_counts(forced_slots),
            "species": {
                sp: {
                    "skill_counts": sorted_counts(train_skill.get(sp, Counter())),
                    "switch_count": int(train_switch.get(sp, 0)),
                    "total": int(species_totals.get(sp, 0)),
                }
                for sp in sorted(set(train_skill) | set(train_switch))
            },
        },
        "held_out_eval": {
            "note": (
                "离线代理指标（按 game_uid 分组 held-out；train 模型）；非引擎对局指标。"
                "技能 top-1 = 该物种 train 最高频技能（物种无条目回退全局最高频）；"
                "无支持样本不计入准确率分母。"
            ),
            "action_kind": {
                "n": kind_n,
                "correct": kind_correct,
                "accuracy": rate(kind_correct, kind_n),
            },
            "skill_top1": {
                "n": skill_n,
                "model_supported": skill_supported,
                "coverage": rate(skill_supported, skill_n),
                "correct": skill_correct,
                "accuracy_on_supported": rate(skill_correct, skill_supported),
            },
            "forced_switch_top1": {
                "n": forced_n,
                "predicted_slot": forced_top,
                "correct": forced_correct,
                "accuracy": rate(forced_correct, forced_n),
            },
        },
    }
    return artifact


def main() -> int:
    parser = argparse.ArgumentParser(description="生成 human_clone_prior/v1 聚合先验")
    parser.add_argument("--corpus", required=True, type=Path)
    parser.add_argument("--db", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parents[2]
    artifact = build(args.corpus, args.db, repo_root)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(
        json.dumps(artifact, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    model = artifact["model"]
    print(
        "[human-clone] schema={} species={} skills={} forced_slots={} train/test groups={}/{}".format(
            artifact["schema"],
            len(model["species"]),
            len(model["global_skill_counts"]),
            len(model["forced_slot_counts"]),
            artifact["source"]["train_groups"],
            artifact["source"]["heldout_groups"],
        )
    )
    print(
        "[human-clone] skill coverage={:.4f} heldout kind acc={} skill top1={}".format(
            artifact["source"]["skill_label_coverage"] or 0.0,
            artifact["held_out_eval"]["action_kind"]["accuracy"],
            artifact["held_out_eval"]["skill_top1"]["accuracy_on_supported"],
        )
    )
    print(f"[human-clone] out={args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
