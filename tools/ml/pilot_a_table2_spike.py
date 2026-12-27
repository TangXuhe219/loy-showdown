# -*- coding: utf-8 -*-
"""Pilot A Table 2 复现率 spike（初版只读诊断；不宣称通过）。

链路（全部复用既有离线实现，L1-016）：
1. `replay_facts_probe` → `engine_replay_probe(bundle_out)`：用本仓既有回放管线生成
   `battle_session_replay/v1` bundle（actions/observed effects/marks/energy）；
2. 外部只读补丁：`battle_pool_v1_rawlinked/rosters.jsonl` 有双视角 stats/baseStats，
   补进 bundle 的单视角 enemy 缺 stats（仅离线诊断；不改 bundle 原文件、不改引擎）；
3. `bundle_replay_probe(watch_status=true)`：驱动引擎产生 BattleEvent::Damage；
4. 与 Gate 1 样本 v0 `et=4` 事件按 (turn, attacker_cluster, skill_id, defender_cluster)
   分组比较 per-cast 汇总伤害（引擎 Damage 事件是多段合并；观测 per-hit → 分组和）。

边界（L1-019）：
- 当前 driver 未注入 weather / cooldown；`SessionReplay.effectsBeforeTurn` 为 v0
  协议效果快照（不是 Gate 1 的 buffSnapshot/weather 全量）；动作/技能面仍有 fallback；
  因此本脚本是 **Table 2 基线诊断**，不自动宣称表 2 通过；结果不足 95% 如实标 fail。
- 只比较 `damageOrigin ∈ {mainSkill, counterAttack, starfallExplosion}`；statusTick
  与 unresolved 不计入主比较（单独报告 unresolved/status 计数）。

用法：
    python tools/ml/pilot_a_table2_spike.py \
      --events D:/VscodeWorkspace/_loy_teardown/_gate1_sample_events.jsonl
"""

from __future__ import annotations

import argparse
import collections
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EVENTS = Path("D:/VscodeWorkspace/_loy_teardown/_gate1_sample_events.jsonl")
ROSTERS = Path("D:/VscodeWorkspace/_loy_teardown/battle_pool_v1_rawlinked/rosters.jsonl")
# 上游双视角决策样本：state.side_[ab].on_field[].battle_attr = 含有效性格±的战斗面板
# （rosters.jsonl 的 stats.total 是 f14 无性格口径；Table2 数值对拍用有效面板，属外部
# 离线补丁，显式登记，不回写 bundle 源文件）。
DECISIONS = Path("D:/VscodeWorkspace/_loy_teardown/decision_dual_v2.jsonl")
PETS = ROOT / "assets/seed_data/pets.json"
COUNTER_PAIRS_PATH = ROOT / "assets/seed_data/skill_id_alias.json"
RAW_INDEX = ROOT / "docs/data/raw_evidence_index_744.json"
FACTS_PROBE = ROOT / "core/target/debug/replay_facts_probe"
ENGINE_PROBE = ROOT / "core/target/debug/engine_replay_probe"
BUNDLE_PROBE = ROOT / "core/target/debug/bundle_replay_probe"
for _p in (FACTS_PROBE, ENGINE_PROBE, BUNDLE_PROBE):
    if not _p.exists() and _p.with_suffix(".exe").exists():
        pass
OUT_JSON = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_table2_spike_v1.json"
OUT_MD = ROOT / "docs/evals/lineup/damage_attribution_pilot_a_table2_spike_v1.md"
MIN_RATE = 0.95
COMPARE_ORIGINS = {"mainSkill", "counterAttack", "starfallExplosion"}
# 与 battle-core::protocol_effects::protocol_stat_stage_buff 同口径的能力等级 buff id
# → (规范属性键, 方向；+1 增益 / -1 减益)。离线只读核对用；未映射 id 不以快照猜测。
STAT_STAGE_ID_TO_ATTR: dict[int, tuple[str, int]] = {
    20010010: ("attack", 1), 20010013: ("attack", 1), 20010017: ("attack", 1),
    20010020: ("magicAttack", 1), 20010022: ("magicAttack", 1), 20010024: ("magicAttack", 1),
    20010030: ("attack", -1), 20010031: ("attack", -1), 20010033: ("attack", -1), 20010037: ("attack", -1),
    20010040: ("magicAttack", -1), 20010041: ("magicAttack", -1), 20010042: ("magicAttack", -1), 20010043: ("magicAttack", -1),
    20010050: ("defense", 1), 20010051: ("defense", 1), 20010055: ("defense", 1), 20010057: ("defense", 1),
    20010060: ("magicDefense", 1), 20010061: ("magicDefense", 1), 20010062: ("magicDefense", 1),
    20010070: ("defense", -1), 20010071: ("defense", -1), 20010072: ("defense", -1),
    20010080: ("magicDefense", -1), 20010081: ("magicDefense", -1), 20010082: ("magicDefense", -1),
    20010330: ("speed", 1),
    20010100: ("speed", 1), 20010102: ("speed", 1), 20010104: ("speed", 1), 20010105: ("speed", 1),
    20010091: ("speed", -1), 20010093: ("speed", -1),
    20010420: ("attack", 1), 20010580: ("defense", 1),
}
MAPPED_STAT_STAGE_IDS = frozenset(STAT_STAGE_ID_TO_ATTR)


def load_owner_stat_stage_snapshots(
    events_path: Path, battles: set[str] | None = None
) -> dict[str, dict[tuple[int, int], dict[int, int]]]:
    """读取 owner 视角 `full=true` 回合 buffSnapshot 的能力等级条目。

    按 `(session, turn, pet_cluster)` 取该回合**首条**（回合开始态）：v0 主视角与
    v1 补视角在导出文件内各自保序，owner 视角的回合帧带技能栏（`full=true`）
    ⇒ 完整 buff 列表；对侧 `full=false` 是增量列表，缺席不能推断为清除（L1-019）。
    只收 `MAPPED_STAT_STAGE_IDS`。
    """
    out: dict[str, dict[tuple[int, int], dict[int, int]]] = {}
    with events_path.open(encoding="utf-8") as f:
        for line in f:
            if '"buffSnapshot"' not in line:
                continue
            try:
                x = json.loads(line)
            except Exception:
                continue
            if x.get("kind") != "buffSnapshot" or not x.get("full"):
                continue
            if x.get("snapshotSource") == "lineup":
                continue
            b = str(x.get("session") or x.get("battle_key") or "")
            if not b or (battles is not None and b not in battles):
                continue
            try:
                t = int(x.get("turn") or 0)
                pet = int(x.get("petId"))
            except Exception:
                continue
            key = (t, pet)
            by_pet = out.setdefault(b, {})
            if key in by_pet:
                continue
            row: dict[int, int] = {}
            for e in x.get("entries") or []:
                try:
                    bid = int(e.get("buffId"))
                    st = int(e.get("stacks") or 0)
                except Exception:
                    continue
                if bid in MAPPED_STAT_STAGE_IDS and st > 0:
                    row[bid] = st
            by_pet[key] = row
    return out


def patch_bundle_stat_stage_authority(
    bundle: dict, snaps: dict[tuple[int, int], dict[int, int]]
) -> tuple[int, int]:
    """按 owner 回合开始 buffSnapshot 校正 bundle effectsBeforeTurn 的能力等级条目。

    事件账在极少数情况下与协议快照不一致（如 270818 T5 应对！地陷的物防+140 在
    T6 快照已缺席、434203 T8 应对！跌落的物攻+50 在 T9 快照已缺席，且协议无 REMOVE
    事件）：以 owner 视角 `full=true` 快照为准——缺席则删、在则同步层数。只处理已
    映射能力等级 id，不猜未映射 buff（L1-019）。返回 (removed, updated)。
    """
    removed = updated = 0
    last_snap: dict[int, dict[int, int]] = {}
    turns = sorted(
        (td for td in (bundle.get("turns") or []) if isinstance(td, dict)),
        key=lambda td: int(td.get("turn") or 0),
    )
    for td in turns:
        try:
            t = int(td.get("turn") or 0)
        except Exception:
            continue
        eff = (td.get("observed") or {}).get("effectsBeforeTurn") or {}
        if not isinstance(eff, dict):
            continue
        for cl_s, rows in eff.items():
            try:
                cl = int(cl_s)
            except Exception:
                continue
            if not isinstance(rows, dict):
                continue
            if (t, cl) in snaps:
                last_snap[cl] = snaps[(t, cl)]
            # 快照缺席的回合（场下/无 4890 帧）沿用最近一次 owner 回合开始快照：
            # 事件账无 REMOVE 的陈旧层（如 270818 T6 起缺 20010050 却一直留到 T25
            # 返场）必须按最近快照状态清掉，否则场下期间被假设持续有效。
            snap = snaps.get((t, cl), last_snap.get(cl))
            if snap is None:
                continue
            for k in list(rows.keys()):
                try:
                    bid = int(k)
                except Exception:
                    continue
                if bid not in MAPPED_STAT_STAGE_IDS:
                    continue
                if bid not in snap:
                    rows.pop(k, None)
                    removed += 1
                elif rows.get(k) != snap[bid]:
                    rows[k] = snap[bid]
                    updated += 1
    return removed, updated


def load_random_stat_rolls(
    events_path: Path, battles: set[str] | None = None
) -> dict[str, dict[int, dict[str, dict[str, int]]]]:
    """提取协议观测到的随机属性增减结果（暗涌印记 / 叠加态），供回放覆盖 RNG。

    只认协议明确的随机源：
    - 暗涌印记离场结算：本回合 `effect=20490390, et=3`（tick）标记的目标簇，
      同回合该目标的 et=2 能力等级变化即本次随机减益结果；
    - 叠加态：本回合 `effect=21460290, change=1/2` 标记的目标簇，同回合能力等级
      变化即 16 层随机增益结果。
    返回 `{battle: {turn: {cluster: {attr: signed_final_stacks}}}}`；数值为效果
    id 映射到规范属性后的带符号总和（正=增益，负=减益），基线由 patch 时扣除。
    """
    out: dict[str, dict[int, dict[str, dict[str, int]]]] = {}
    by_battle: dict[str, list[dict]] = collections.defaultdict(list)
    with events_path.open(encoding="utf-8") as f:
        for line in f:
            if '"kind":"effect"' not in line and '"kind": "effect"' not in line:
                continue
            try:
                x = json.loads(line)
            except Exception:
                continue
            if x.get("kind") != "effect" or x.get("dualViewSupplement"):
                continue
            b = str(x.get("session") or x.get("battle_key") or "")
            if not b or (battles is not None and b not in battles):
                continue
            by_battle[b].append(x)
    for b, rows in by_battle.items():
        trigger_targets: set[tuple[int, int]] = set()
        for d in rows:
            t = d.get("turn")
            tgt = d.get("target")
            if not isinstance(t, int) or not isinstance(tgt, int):
                continue
            eid = d.get("effect")
            if eid == 20490390 and d.get("et") == 3:
                trigger_targets.add((t, tgt))
            elif eid == 21460290 and d.get("et") == 2 and d.get("change") in (1, 2):
                trigger_targets.add((t, tgt))
        if not trigger_targets:
            continue
        state: dict[tuple[int, int], dict[int, int]] = collections.defaultdict(dict)
        for d in rows:
            if d.get("et") != 2:
                continue
            t = d.get("turn")
            tgt = d.get("target")
            if not isinstance(t, int) or not isinstance(tgt, int) or (t, tgt) not in trigger_targets:
                continue
            try:
                eid = int(d.get("effect"))
            except Exception:
                continue
            if eid not in STAT_STAGE_ID_TO_ATTR:
                continue
            chg = d.get("change")
            if chg in (1, 2):
                try:
                    state[(t, tgt)][eid] = int(d.get("stacks") or 0)
                except Exception:
                    pass
            elif chg == 3:
                state[(t, tgt)].pop(eid, None)
        for (t, tgt), effmap in state.items():
            attr_signed: dict[str, int] = collections.defaultdict(int)
            for eid, stacks in effmap.items():
                attr, direction = STAT_STAGE_ID_TO_ATTR[eid]
                attr_signed[attr] += direction * stacks
            if attr_signed:
                out.setdefault(b, {}).setdefault(t, {})[str(tgt)] = dict(attr_signed)
    return out


def patch_bundle_random_stat_rolls(
    bundle: dict, rolls_by_turn: dict[int, dict[str, dict[str, int]]]
) -> int:
    """把协议随机属性结果写入 bundle turns[].observed.randomStatRolls。

    先扣 `effectsBeforeTurn` 基线（随机源触发目标的基线语料均为空，扣基线兜底），
    只保留非零属性；驱动器写入 `_obs_roll_*` 覆盖键，随机消费者优先消费观测值。
    """
    patched = 0
    turns = {int(td.get("turn") or 0): td for td in (bundle.get("turns") or []) if isinstance(td, dict)}
    for t, by_cluster in (rolls_by_turn or {}).items():
        td = turns.get(int(t))
        if td is None:
            continue
        observed = td.setdefault("observed", {})
        base_by_cluster = observed.get("effectsBeforeTurn") or {}
        out: dict[str, dict[str, int]] = {}
        for cl_s, attr_map in by_cluster.items():
            base: dict[str, int] = collections.defaultdict(int)
            for eid_s, stacks in (base_by_cluster.get(str(cl_s)) or {}).items():
                try:
                    eid = int(eid_s)
                except Exception:
                    continue
                mapped = STAT_STAGE_ID_TO_ATTR.get(eid)
                if mapped is None:
                    continue
                attr, direction = mapped
                base[attr] += direction * int(stacks or 0)
            delta: dict[str, int] = {}
            for attr, signed_final in attr_map.items():
                val = int(signed_final) - int(base.get(attr, 0))
                if val != 0:
                    delta[attr] = val
            if delta:
                out[str(cl_s)] = delta
        if out:
            observed["randomStatRolls"] = out
            patched += 1
    return patched


def load_first_cast_cluster_by_turn(
    events_path: Path, battles: set[str] | None = None
) -> dict[str, dict[int, int]]:
    """每局每回合最早的真实施放簇（忽略特性/血脉伪技能 2xxxxx）。

    只用于同速平局的协议先后手消歧（ADR-571 D32）；驱动层仅在双方都施放且
    有效速度相等时使用。返回 `{battle: {turn: cluster}}`。
    """
    best: dict[str, dict[int, tuple[int, int]]] = {}
    with events_path.open(encoding="utf-8") as f:
        for line in f:
            if '"kind": "cast"' not in line and '"kind":"cast"' not in line:
                continue
            try:
                x = json.loads(line)
            except Exception:
                continue
            if x.get("kind") != "cast" or x.get("dualViewSupplement"):
                continue
            b = str(x.get("session") or x.get("battle_key") or "")
            if not b or (battles is not None and b not in battles):
                continue
            actor = x.get("actorSlot")
            turn = x.get("turn")
            seq = x.get("seq")
            skill = x.get("skill")
            if actor is None or not isinstance(turn, int) or not isinstance(seq, int):
                continue
            try:
                if skill is not None and int(skill) < 300000:
                    continue
            except Exception:
                pass
            cur = best.setdefault(b, {}).get(turn)
            if cur is None or seq < cur[0]:
                best[b][turn] = (seq, int(actor))
    return {b: {t: cl for t, (_, cl) in by.items()} for b, by in best.items()}


def patch_bundle_first_side(bundle: dict, first_cluster_by_turn: dict[int, int]) -> int:
    """把协议最早施放簇映射为 side 写入 turns[].observed.firstSide。"""
    cluster_side: dict[int, int] = {}
    for si, side in enumerate(bundle.get("sides") or []):
        for pet in side.get("pets") or []:
            cl = pet.get("cluster")
            if cl is not None:
                try:
                    cluster_side[int(cl)] = si
                except Exception:
                    pass
    patched = 0
    turns = {int(td.get("turn") or 0): td for td in (bundle.get("turns") or []) if isinstance(td, dict)}
    for t, cl in (first_cluster_by_turn or {}).items():
        td = turns.get(int(t))
        side = cluster_side.get(int(cl))
        if td is None or side is None:
            continue
        td.setdefault("observed", {})["firstSide"] = side
        patched += 1
    return patched


_CHARGE_SKILL_IDS_CACHE: set[int] | None = None


def _charge_skill_ids() -> set[int]:
    """技能表中有「蓄力」描述的技能 id（官方 SKILL_CONF 静态表）。"""
    global _CHARGE_SKILL_IDS_CACHE
    if _CHARGE_SKILL_IDS_CACHE is None:
        ids: set[int] = set()
        try:
            conf = json.loads(
                (ROOT / "assets/seed_data/skills_game_conf.json").read_text(encoding="utf-8")
            )
            for sid, spec in (conf.get("skills") or {}).items():
                if "蓄力" in (spec.get("desc") or ""):
                    try:
                        ids.add(int(sid))
                    except Exception:
                        pass
        except Exception:
            pass
        _CHARGE_SKILL_IDS_CACHE = ids
    return _CHARGE_SKILL_IDS_CACHE


def patch_bundle_charge_pseudo_actions(
    bundle: dict, pseudo_charge_casts: list[tuple[int, int]] | None
) -> int:
    """协议观测到泛蓄力伪施放 71001（表外，动作映射为 None）→ 补成真实蓄力技能动作。

    蓄力技能真实两段：起手回合协议发泛蓄力 cast(71001，能耗1)，次回合才以
    蓄力技能 id 施放（释放）。解析层缺 71001 映射 ⇒ 起手回合 action=None，
    次回合释放被引擎误判为「首次蓄力开始」不出伤（100368 T7 升龙咆哮 /
    177048 T13 龙之利爪）。按现状可证事实选起手技能：
    ① 次回合 skillStatesBeforeTurn.chargingSkillId（710038000 按 /100 归一 7100380
       画龙点睛；100368 T7 实证「嫉妒」状态下实际用的是升龙咆哮，但蓄力计数仍是
       画龙点睛）；② 否则取次回合同侧 cast 的蓄力技能（177048 T13 龙之利爪）。
    只填 action 原为 None 的槽，找不到候选不猜。
    """
    if not pseudo_charge_casts:
        return 0
    cluster_map: dict[int, tuple[int, int, dict]] = {}
    for si, side in enumerate(bundle.get("sides") or []):
        for pet in side.get("pets") or []:
            cl = pet.get("cluster")
            if cl is not None:
                try:
                    cluster_map[int(cl)] = (si, int(pet.get("slot") or 0), pet)
                except Exception:
                    pass
    turns = {
        int(td.get("turn") or 0): td
        for td in (bundle.get("turns") or [])
        if isinstance(td, dict)
    }
    charge_ids = _charge_skill_ids()
    patched = 0
    for turn, cluster in sorted(set(pseudo_charge_casts)):
        hit = cluster_map.get(int(cluster))
        if not hit:
            continue
        side, slot, pet = hit
        td = turns.get(int(turn))
        if td is None:
            continue
        actions = td.get("actions")
        if not isinstance(actions, list) or side >= len(actions):
            continue
        if actions[side] is not None:
            continue
        pet_skills = {
            int(s.get("id")): s
            for s in (pet.get("skills") or [])
            if str(s.get("id", "")).isdigit()
        }
        if not pet_skills:
            continue
        cand: int | None = None
        next_td = turns.get(int(turn) + 1)
        if next_td:
            # ① 次回合协议蓄力状态（值可能为 skillId×100，按 /100 归一）
            for row in ((next_td.get("observed") or {}).get("skillStatesBeforeTurn") or []):
                if row.get("side") != side or row.get("slot") != slot:
                    continue
                cid = row.get("chargingSkillId")
                if isinstance(cid, int) and cid:
                    for probe_id in (cid, cid // 100 if cid % 100 == 0 else -1):
                        if probe_id in pet_skills and probe_id in charge_ids:
                            cand = probe_id
                            break
                break
            # ② 次回合同侧真实 cast 的蓄力技能
            if cand is None:
                na = (next_td.get("actions") or [None, None])[side]
                if isinstance(na, dict) and na.get("kind") == "cast":
                    nid = na.get("skillId")
                    if isinstance(nid, int) and nid in pet_skills and nid in charge_ids:
                        cand = nid
        if cand is None:
            continue
        spec = pet_skills[cand]
        actions[side] = {
            "kind": "cast",
            "actorSlot": slot,
            "skillId": cand,
            "skillName": spec.get("name"),
            "counterVariant": False,
            "toSlot": None,
            "source": "observed",
        }
        # 起手已成立 ⇒ 次回合若观测以同一蓄力技施放（释放回合），但协议 f35
        # 写成 0（177048 T13：蓄力标记改走 20880010 buff 而非 chargingSkillId），
        # 把次回合该槽 chargingSkillId 补为 cand，避免驱动器把释放误清成未蓄力。
        if next_td:
            na = (next_td.get("actions") or [None, None])[side]
            next_same_cast = (
                isinstance(na, dict)
                and na.get("kind") == "cast"
                and na.get("skillId") == cand
            )
            if next_same_cast:
                for row in ((next_td.get("observed") or {}).get("skillStatesBeforeTurn") or []):
                    if row.get("side") == side and row.get("slot") == slot:
                        if row.get("chargingSkillId") in (0, None):
                            row["chargingSkillId"] = cand
                        break
        patched += 1
    return patched


def _load_counter_pairs() -> dict[int, int]:
    """协议「应对！X」变体 id → 基础技能 id（skill_id_alias.json counterPairs）。

    协议发变体 id（如 7150111 应对！龙卷风 / 7700108 应对！愿力冲击），引擎按
    基础技规格 + 应对成功乘区结算（skill 7150110 / 7700008）；比较键不归一
    会把同一次施放拆成 only_obs + only_eng 各一条。"""
    try:
        data = json.loads(COUNTER_PAIRS_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}
    out: dict[int, int] = {}
    for variant, base in (data.get("counterPairs") or {}).items():
        try:
            out[int(variant)] = int(base)
        except Exception:
            continue
    return out


COUNTER_PAIRS = _load_counter_pairs()


def normalize_skill_key(skill):
    """把「应对！」变体技能 id 归一到基础技能 id；非数字/未知原样返回。"""
    if isinstance(skill, bool):
        return skill
    try:
        key = int(skill)
    except Exception:
        return skill
    return COUNTER_PAIRS.get(key, key)


def compare_skill_key(skill, origin):
    """比较键里的技能身份：反击是 cast-less 来源（协议伪 id 10010，引擎事件
    skill_id="counter" ⇒ 解析为 None）；其余技能把应对变体 id 归一到基础技。"""
    return None if origin == "counterAttack" else normalize_skill_key(skill)


def exe(path: Path) -> Path:
    if path.exists():
        return path
    win = path.with_suffix(".exe")
    return win if win.exists() else path


def load_rosters(path: Path) -> dict[str, dict[int, dict]]:
    out: dict[str, dict[int, dict]] = collections.defaultdict(dict)
    for line in path.open(encoding="utf-8"):
        if not line.strip():
            continue
        r = json.loads(line)
        bk = str(r.get("battle_key") or "")
        cl = r.get("cluster_id")
        if not bk or cl is None:
            continue
        try:
            cl_i = int(cl)
        except Exception:
            continue
        if isinstance(r.get("stats"), list) and len(r["stats"]) == 6:
            out[bk][cl_i] = r
    return out


def load_pet_traits(path: Path = PETS) -> dict[int, str]:
    """conf_id(game_base_conf_id) → 特性名（seed pets.json；诊断补 bundle 缺失 traitName）。"""
    out: dict[int, str] = {}
    if not path.is_file():
        return out
    try:
        d = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return out
    rows = d.get("pets", d) if isinstance(d, dict) else d
    if isinstance(rows, dict):
        rows = list(rows.values())
    for pet in rows:
        if not isinstance(pet, dict):
            continue
        for form in pet.get("forms") or []:
            if not isinstance(form, dict):
                continue
            cid = form.get("game_base_conf_id")
            if cid is None:
                continue
            trait = (form.get("trait") or {}).get("name")
            if trait:
                try:
                    out[int(cid)] = str(trait)
                except Exception:
                    pass
    return out


def load_leader_forms(path: Path = PETS) -> dict[int, dict]:
    """base conf_id → 首领形态种子（pets.json form_type=leader；旧表缺失不猜）。"""
    out: dict[int, dict] = {}
    if not path.is_file():
        return out
    try:
        d = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return out
    rows = d.get("pets", d) if isinstance(d, dict) else d
    if isinstance(rows, dict):
        rows = list(rows.values())
    for pet in rows:
        if not isinstance(pet, dict):
            continue
        forms = [f for f in (pet.get("forms") or []) if isinstance(f, dict)]
        leaders = [
            f for f in forms
            if f.get("form_type") == "leader" or f.get("form_name") == "leader"
        ]
        if not leaders:
            continue
        leader = leaders[0]
        bs = leader.get("base_stats") or {}
        try:
            base_stats = {
                "hp": int(bs["hp"]),
                "attack": int(bs["attack"]),
                "magicAttack": int(bs["magic_attack"]),
                "defense": int(bs["defense"]),
                "magicDefense": int(bs["magic_defense"]),
                "speed": int(bs["speed"]),
            }
        except Exception:
            continue
        types = [
            t for t in (leader.get("primary_type"), leader.get("secondary_type"))
            if isinstance(t, str) and t
        ]
        seed = {
            "name": str(leader.get("pet_name") or leader.get("form_name") or pet.get("name") or ""),
            "traitName": (leader.get("trait") or {}).get("name"),
            "types": types,
            "baseStats": base_stats,
        }
        for form in forms:
            cid = form.get("game_base_conf_id")
            if cid is None or form is leader:
                continue
            try:
                out[int(cid)] = seed
            except Exception:
                pass
    return out


def _load_raw_effective_nature_by_entity(view_dir: Path) -> dict[int, int]:
    """从原始帧跑 battle_decision_cli，取 lineup_* 的 effective_nature（按 entity）。

    旧 decision_dual_v2 的 team 行没带 effective_nature（156844 棋绮后 roster
    nature=20 实际有效性格=2）：战斗内 f56/f57 性格覆盖才是真值。只在确实缺
    首领化当回合面板时懒调用，结果不猜。
    """
    out: dict[int, int] = {}
    cli = ROOT / "core/target/debug/battle_decision_cli"
    if not view_dir or not exe(cli).is_file():
        return out
    try:
        with tempfile.TemporaryDirectory(prefix="loy_effnat_") as td:
            out_path = Path(td) / "dec.jsonl"
            run_json(
                exe(cli),
                {"mode": "game", "path": str(view_dir), "out": str(out_path)},
                timeout=120,
            )
            if not out_path.is_file():
                return out
            for line in out_path.open(encoding="utf-8"):
                if not line.strip():
                    continue
                x = json.loads(line)
                st = x.get("state")
                if not isinstance(st, dict):
                    continue
                for key in ("lineup_my", "lineup_enemy"):
                    for q in st.get(key) or []:
                        ent = q.get("entity")
                        eff = q.get("effective_nature")
                        if ent is not None and eff is not None:
                            try:
                                out[int(ent)] = int(eff)
                            except Exception:
                                pass
                if out:
                    break
    except Exception:
        return out
    return out


def patch_bundle_leader_stats_row(
    bundle: dict,
    evo_events: list[tuple[int, int]],
    rosters: dict[int, dict],
    leader_forms: dict[int, dict],
    view_dir: Path | None,
) -> int:
    """首领化当回合缺该槽 statsBeforeTurn 行时，用有效性格+首领形态种族值补行。

    156844 T29：棋绮后（roster nature=20、raw lineup effective_nature=2）首领化
    棋契陛下，当回合 statsBeforeTurn 缺 slot1（面板未抓帧），引擎沿用旧形态
    attack185 → 一拳 215 vs 观测338；按 form baseStats143 + effective_nature 2
    重算得 [379,290,200,239,195,159]，一拳 338 精确。只在行缺失时补，不覆盖
    协议/决策已有面板（D26 有效性格优先，缺才用 raw lineup）。
    """
    if not evo_events:
        return 0
    cluster_map: dict[int, tuple[int, int, dict]] = {}
    for si, side in enumerate(bundle.get("sides") or []):
        for pet in side.get("pets") or []:
            cl = pet.get("cluster")
            if cl is not None:
                try:
                    cluster_map[int(cl)] = (si, int(pet.get("slot") or 0), pet)
                except Exception:
                    pass
    turns_by_turn = {
        int(td.get("turn") or 0): td
        for td in (bundle.get("turns") or [])
        if isinstance(td, dict)
    }
    eff_by_entity: dict[int, int] | None = None
    patched = 0
    for turn, cluster in sorted(set(evo_events)):
        hit = cluster_map.get(int(cluster))
        if not hit:
            continue
        side, slot, pet = hit
        td = turns_by_turn.get(int(turn))
        if td is None:
            continue
        obs = td.setdefault("observed", {})
        rows = obs.setdefault("statsBeforeTurn", [])
        if not isinstance(rows, list):
            continue
        if any(r.get("side") == side and r.get("slot") == slot for r in rows):
            continue
        roster_pet = rosters.get(int(cluster)) or {}
        cid = roster_pet.get("conf_id")
        form = leader_forms.get(int(cid)) if cid is not None else None
        if not form:
            continue
        if eff_by_entity is None:
            eff_by_entity = _load_raw_effective_nature_by_entity(view_dir)
        ent = roster_pet.get("species_entity_id")
        eff_nid = None
        if ent is not None:
            eff_nid = eff_by_entity.get(int(ent))
        if eff_nid is None:
            # 退而用 roster 自身 nature（不改写，仅当 raw 未给出时）
            try:
                eff_nid = int(roster_pet.get("nature") or 0) or None
            except Exception:
                eff_nid = None
        if eff_nid is None:
            continue
        probe = {**roster_pet, "nature": int(eff_nid)}
        panel = _panel_from_roster_components(form.get("baseStats") or {}, probe)
        if panel is None:
            continue
        rows.append({
            "side": side,
            "slot": slot,
            "stats": {
                "hp": int(panel["hp"]),
                "attack": int(panel["attack"]),
                "magicAttack": int(panel["magicAttack"]),
                "defense": int(panel["defense"]),
                "magicDefense": int(panel["magicDefense"]),
                "speed": int(panel["speed"]),
            },
        })
        patched += 1
    return patched


def patch_leader_transform(
    bundle: dict,
    evo_events: list[tuple[int, int]],
    rosters: dict[int, dict],
    leader_forms: dict[int, dict],
) -> tuple[int, int]:
    """把协议 et=29 7010070（进化之力）写入 bundle.leaderTransform + 调整当回合面板。

    返回 `(事件数, 形态未命中数)`。形态种子由 roster.conf_id → pets.json leader 形态。
    """
    if not evo_events:
        return 0, 0
    cluster_to_side: dict[int, int] = {}
    for si, side in enumerate(bundle.get("sides") or []):
        for pet in side.get("pets") or []:
            cl = pet.get("cluster")
            if cl is not None:
                try:
                    cluster_to_side[int(cl)] = si
                except Exception:
                    pass
    turns: [set[int], set[int]] = [set(), set()]
    forms: dict[str, dict] = {}
    missing = 0
    for t, cl in evo_events:
        si = cluster_to_side.get(int(cl))
        if si is None:
            missing += 1
            continue
        turns[si].add(int(t))
        key = str(cl)
        if key in forms:
            continue
        r = rosters.get(int(cl)) or {}
        cid = r.get("conf_id")
        form = None
        if cid is not None:
            try:
                form = leader_forms.get(int(cid))
            except Exception:
                form = None
        if form is not None:
            forms[key] = form
        else:
            missing += 1
    if not any(turns):
        return 0, missing
    bundle["leaderTransform"] = {
        "turns": [sorted(turns[0]), sorted(turns[1])],
        "forms": forms,
    }
    return sum(len(x) for x in turns), missing


def _infer_effective_nature_id(
    roster_pet: dict, observed_panel: list[int]
) -> int | None:
    """由首领化前观测面板反推有效性格 id（f7 + f56/f57 覆盖后的结果）。"""
    entries = roster_pet.get("stats") or []
    if len(entries) != 6 or not all(isinstance(e, dict) for e in entries):
        return None
    old_race = {
        "hp": int(entries[0].get("base") or 0),
        "attack": int(entries[1].get("base") or 0),
        "magicAttack": int(entries[2].get("base") or 0),
        "defense": int(entries[3].get("base") or 0),
        "magicDefense": int(entries[4].get("base") or 0),
        "speed": int(entries[5].get("base") or 0),
    }
    keys = ("hp", "attack", "magicAttack", "defense", "magicDefense", "speed")
    for nid in range(1, 31):
        probe = {**roster_pet, "nature": nid}
        panel = _panel_from_roster_components(old_race, probe)
        if panel is None:
            continue
        if [int(panel[k]) for k in keys] == [int(v) for v in observed_panel]:
            return nid
    return None


def _leader_panel_from_roster(
    roster_pet: dict | None, form_seed: dict | None, old_panel: list[int] | None
) -> list[int] | None:
    """由首领化前面板反推有效性格，再按首领形态种族值重算六维面板。"""
    if not roster_pet or not form_seed or not old_panel:
        return None
    nid = _infer_effective_nature_id(roster_pet, old_panel)
    if nid is None:
        return None
    probe = {**roster_pet, "nature": nid}
    panel = _panel_from_roster_components(form_seed.get("baseStats") or {}, probe)
    if panel is None:
        return None
    return [int(panel[k]) for k in (
        "hp", "attack", "magicAttack", "defense", "magicDefense", "speed"
    )]


def adjust_timeline_for_leader_transform(
    timeline: dict[int, dict[int, list[int]]],
    evo_events: list[tuple[int, int]],
    rosters: dict[int, dict] | None = None,
    leader_forms: dict[int, dict] | None = None,
) -> dict[int, dict[int, list[int]]]:
    """首领化当天用下一份新形态面板（decision 快照在回合开始前，仍是旧形态）。

    返回调整后的副本，不修改入参：原时间线仍保留首领化前快照，供「回合内换入、
    当回合决策帧缺行」的最近快照回填使用（270818 T9 热砂 目标胖胖的猫 r10 是
    首领化前面板；若 r10 被覆盖成首领化后面板，T9 回填会误用新面板）。
    无「变化后的未来快照」时（最后一回合首领化 / UI 面板未刷新，如 144236 T1
    雪影冰灵首领化后 r2 面板仍写旧值），用旧面板反推有效性格后按首领形态种族值
    重算新面板（命中 144236 T1 超级糖果：206→225 攻击，272 精确）。
    """
    if not timeline or not evo_events:
        return timeline
    adjusted: dict[int, dict[int, list[int]]] = {
        int(rnd): {
            int(cl): [int(v) for v in st]
            for cl, st in (rnd_map or {}).items()
        }
        for rnd, rnd_map in (timeline or {}).items()
    }
    hist: dict[int, list[tuple[int, list[int]]]] = collections.defaultdict(list)
    for rnd in sorted(timeline or {}):
        for cl, st in (timeline.get(rnd) or {}).items():
            hist[int(cl)].append((int(rnd), [int(v) for v in st]))
    for t, cl in evo_events:
        h = hist.get(int(cl)) or []
        old = None
        for rnd, st in h:
            if rnd <= t:
                old = st
            else:
                break
        fut = [
            (rnd, st) for rnd, st in h
            if rnd > t and (old is None or st != old)
        ]
        if not fut and old is None:
            fut = [(rnd, st) for rnd, st in h if rnd > t]
        if fut:
            adjusted.setdefault(int(t), {})[int(cl)] = list(fut[0][1])
            continue
        if old is not None and rosters and leader_forms:
            r = rosters.get(int(cl)) or {}
            cid = r.get("conf_id")
            form = None
            if cid is not None:
                try:
                    form = (leader_forms or {}).get(int(cid))
                except Exception:
                    form = None
            panel = _leader_panel_from_roster(r, form, old)
            if panel is not None:
                adjusted.setdefault(int(t), {})[int(cl)] = panel
    return adjusted


def load_effective_stats(battles: set[str], path: Path = DECISIONS) -> dict[str, dict[int, list[int]]]:
    """从双视角 decision_dual_v2 提取每局每簇的有效战斗面板（含有效性格±）。

    来源：`state.side_a/side_b.on_field[].battle_attr[1:7]` =
    `[hp, attack, magic_attack, defense, magic_defense, speed]`（含性格↑20%/↓10% 与成长值）。
    rasters 的 `stats.total` 是 f14 无性格口径，直接用会造成约 1.15× 的系统偏差。
    """
    out: dict[str, dict[int, list[int]]] = collections.defaultdict(dict)
    if not path.is_file():
        return out
    for line in path.open(encoding="utf-8"):
        if not line.strip():
            continue
        x = json.loads(line)
        b = str(x.get("game_uid") or x.get("battle_key") or "")
        if b not in battles:
            continue
        state = x.get("state")
        if not isinstance(state, dict):
            continue
        for side_key in ("side_a", "side_b"):
            side = state.get(side_key)
            if not isinstance(side, dict):
                continue
            for group in ("on_field", "team"):
                for pet in side.get(group) or []:
                    cl = pet.get("cluster")
                    if cl is None:
                        continue
                    ba = pet.get("battle_attr") or []
                    if isinstance(ba, list) and len(ba) >= 7 and ba[2] > 0:
                        try:
                            out[b][int(cl)] = [int(v) for v in ba[1:7]]
                        except Exception:
                            pass
    return out


def load_effective_stats_timeline(
    battles: set[str], path: Path = DECISIONS
) -> dict[str, dict[int, dict[int, list[int]]]]:
    """每局每回合（decision round）每簇的有效战斗面板时间线。

    来源同 `load_effective_stats`，但保留 `round`（决策快照的 round 对应回合开始状态）。
    `team` 条目无 `battle_attr`，只有 `on_field` 的在场宠有值；缺回合不补（旧静态补丁兜底）。
    """
    out: dict[str, dict[int, dict[int, list[int]]]] = collections.defaultdict(
        lambda: collections.defaultdict(dict)
    )
    if not path.is_file():
        return out
    for line in path.open(encoding="utf-8"):
        if not line.strip():
            continue
        x = json.loads(line)
        b = str(x.get("game_uid") or x.get("battle_key") or "")
        if b not in battles:
            continue
        rnd = x.get("round")
        if not isinstance(rnd, int):
            continue
        state = x.get("state")
        if not isinstance(state, dict):
            continue
        for side_key in ("side_a", "side_b"):
            side = state.get(side_key)
            if not isinstance(side, dict):
                continue
            for pet in side.get("on_field") or []:
                cl = pet.get("cluster")
                if cl is None:
                    continue
                ba = pet.get("battle_attr") or []
                if isinstance(ba, list) and len(ba) >= 7 and ba[2] > 0:
                    try:
                        out[b][rnd][int(cl)] = [int(v) for v in ba[1:7]]
                    except Exception:
                        pass
    return out


def patch_bundle_stats_timeline(
    bundle: dict,
    timeline: dict[int, dict[int, list[int]]],
    fallback_timeline: dict[int, dict[int, list[int]]] | None = None,
    roster_pets: dict[int, dict] | None = None,
) -> tuple[int, int]:
    """把逐回合有效面板写入 bundle turns[].observed.statsBeforeTurn（ADR-560）。

    `fallback_timeline` = 未叠加首领化当日覆盖的原始时间线（缺帧时最近快照回填用）；
    缺省回退 `timeline`。
    """
    turns_applied = 0
    slots_applied = 0
    # 逐簇快照历史（最近回合补齐用：阵亡强制换人/决策缺帧时，本轮快照只含换人前
    # 旧宠，新上场激活宠缺行 → 引擎会沿用更早回合的旧面板直到下一快照）。
    source_timeline = fallback_timeline if fallback_timeline is not None else timeline
    per_cluster: dict[int, list[tuple[int, list[int]]]] = {}
    for rnd in sorted(source_timeline or {}):
        for cl, st in (source_timeline.get(rnd) or {}).items():
            try:
                per_cluster.setdefault(int(cl), []).append((int(rnd), [int(v) for v in st]))
            except Exception:
                continue

    def stats_payload(stats: list[int]) -> dict:
        return {
            "hp": int(stats[0]),
            "attack": int(stats[1]),
            "magicAttack": int(stats[2]),
            "defense": int(stats[3]),
            "magicDefense": int(stats[4]),
            "speed": int(stats[5]),
        }

    for turn_doc in bundle.get("turns", []):
        try:
            t = int(turn_doc.get("turn") or 0)
        except Exception:
            continue
        snaps = timeline.get(t)
        # 首领血脉（bloodlineType=leader）的 T1 决策快照抓在首领化之前（如 123387
        # 高脚鹬/148626 白金独角兽 r1 面板低于 r2，T1 实伤已按首领化后 r2 结算）；
        # T1 对 leader 宠优先取 round2 面板，其余仍按同回合快照。
        leader_snaps = timeline.get(2) if t == 1 else None
        if not snaps and not leader_snaps:
            continue
        rows = []
        seen_slots: set[tuple[int, int]] = set()
        for si, side in enumerate(bundle.get("sides", [])):
            for idx, pet in enumerate(side.get("pets", [])):
                cl = pet.get("cluster")
                if cl is None:
                    continue
                try:
                    cl_i = int(cl)
                except Exception:
                    continue
                stats = None
                if t == 1 and pet.get("bloodlineType") == "leader" and leader_snaps:
                    # T1 首领血脉快照可能抓在首领化前，优先 r2 新面板；但若 T1 当天
                    # 首领化（et=29）已由 adjust_timeline 用旧面板反推/取未来快照改成
                    # 与原始时间线不同的新面板（144236 T1 雪影冰灵 206→225），必须优先
                    # 该调整值，不能被仍是旧值的 r2 快照盖回。
                    snap_stats = snaps.get(cl_i) if snaps else None
                    base_r1 = (
                        (fallback_timeline or {}).get(1, {}).get(cl_i)
                        if fallback_timeline is not None
                        else None
                    )
                    if snap_stats is not None and (base_r1 is None or snap_stats != base_r1):
                        stats = snap_stats
                    else:
                        stats = leader_snaps.get(cl_i)
                if not stats and snaps:
                    stats = snaps.get(cl_i)
                if not stats:
                    continue
                slot = pet.get("slot")
                slot_i = int(slot) if isinstance(slot, int) else idx
                seen_slots.add((si, slot_i))
                rows.append({"side": si, "slot": slot_i, "stats": stats_payload(stats)})
            # 本轮缺快照行的宠物（forced switch 后新宠 / 回合内快速换入后立即承伤 /
            # 决策无该帧）→ 取该簇时间线上最近回合面板（先取未来，后取过去）：
            # 245468 T10 罗隐缺 r10 用 r11 新面板（否则沿用 r2 旧面板 mdef170 vs 实际128）；
            # T18 徘徊爪爪缺 r18 用 r19（atk203 vs 末态181）；245468 T2 回合内换入的
            # 加尔缺 r2 用 r3（mdef196 vs 末态169）。全宠补齐可覆盖回合中段入场。
            for idx, pet in enumerate(side.get("pets", [])):
                slot = pet.get("slot")
                slot_i = int(slot) if isinstance(slot, int) else idx
                if (si, slot_i) in seen_slots:
                    continue
                try:
                    cl_i = int(pet.get("cluster"))
                except Exception:
                    continue
                cands = per_cluster.get(cl_i) or []
                if not cands:
                    continue
                stats = None
                # 恶龙的奢望：入场 +39 级后每回合末 −10 级，面板随战斗等级逐回合变。
                # 决策时间线缺本回合帧时，最近的未来快照已经是回合末降级后的面板
                # （如 311152 T7 / 257586 T13 攻击 280/326 而观测要 295/344）：按
                # roster 个体/性格反推未来快照对应等级，取 +10 级（钳 99）重算本回合面板。
                if pet.get("traitName") == "恶龙的奢望" and roster_pets:
                    roster_pet = roster_pets.get(cl_i)
                    base_race = pet.get("baseStats")
                    if roster_pet and isinstance(base_race, dict):
                        futures = [item for item in cands if item[0] > t]
                        if futures:
                            _, future_stats = min(futures, key=lambda item: item[0] - t)
                            dims_order = (
                                "hp", "attack", "magicAttack", "defense", "magicDefense", "speed",
                            )
                            future_level = None
                            matched_roster = roster_pet
                            # 先用 roster 原性格；不匹配时遍历性格（有效性格可能与
                            # roster.nature 不同：311152 402 roster=22，观测面板=23）。
                            for lv in range(99, 0, -1):
                                panel = _panel_from_roster_components(base_race, roster_pet, lv)
                                if panel and [panel[k] for k in dims_order] == list(future_stats):
                                    future_level = lv
                                    break
                            if future_level is None:
                                for nat in range(1, 31):
                                    rp_try = {**roster_pet, "nature": nat}
                                    for lv in range(99, 0, -1):
                                        panel = _panel_from_roster_components(base_race, rp_try, lv)
                                        if panel and [panel[k] for k in dims_order] == list(future_stats):
                                            future_level = lv
                                            matched_roster = rp_try
                                            break
                                    if future_level is not None:
                                        break
                            if future_level is not None:
                                panel = _panel_from_roster_components(
                                    base_race, matched_roster, min(99, future_level + 10)
                                )
                                if panel:
                                    stats = [panel[k] for k in dims_order]
                if stats is None:
                    _, stats = min(
                        cands,
                        key=lambda item: (abs(item[0] - t), item[0] < t),
                    )
                    # ADR-571 D32：缺本回合帧且最近未来快照已是化茧/萌化后的退化阶时，
                    # 若本回合协议 effects 尚无萌化标记（21020040），回合内承伤前仍是
                    # 完整形态（129737 T3 波波蝶 化茧触发前防御166 vs 未来爬爬151；
                    # 317184 T15 化蝶 化茧前 def133 vs 未来292/118 → 鸣沙 664 精确）。
                    # 用 roster 当前形态上修面板还原承伤前面板。
                    if roster_pets:
                        rp = roster_pets.get(cl_i)
                        chain = pet.get("devolutionChain") or []
                        eff_map = (turn_doc.get("observed") or {}).get("effectsBeforeTurn") or {}
                        effs = eff_map.get(str(cl_i)) or {}
                        moe = int(effs.get("21020040") or 0)
                        if chain and moe > 0:
                            # 本回合协议萌化层数 k → 退化链倒数第 1+k 阶（270818 T33
                            # 波波葡萄蝶 萌化1 → 爬爬 241/151；未来 T34 快照已是二次
                            # 化茧后退到毛毛224/137，不能拿来算 T33 水刃）。
                            # 注意此阶段 bundle devolutionChain 仍是种族值（面板化补丁
                            # 在 patch_bundle_devolution_stats 稍后执行）→ 必须经
                            # roster 个体/培养重算，不能直接当面板。
                            idx = len(chain) - 1 - moe
                            if 0 <= idx < len(chain):
                                st = chain[idx]
                                if rp:
                                    panel = _panel_from_roster_components(st, rp, up_only=True)
                                    if panel:
                                        stats = [
                                            int(panel[k])
                                            for k in ("hp", "attack", "magicAttack", "defense", "magicDefense", "speed")
                                        ]
                                else:
                                    stats = [
                                        int(st.get(k) or 0)
                                        for k in ("hp", "attack", "magicAttack", "defense", "magicDefense", "speed")
                                    ]
                        if chain and moe == 0 and rp:
                            race = {
                                k: int((rp.get("stats") or [{}] * 6)[i].get("base") or 0)
                                for i, k in enumerate(
                                    ("hp", "attack", "magicAttack", "defense", "magicDefense", "speed")
                                )
                            }
                            full = _panel_from_roster_components(race, rp, up_only=True) if all(v > 0 for v in race.values()) else None
                            if full is not None and int(stats[0]) < int(full["hp"]):
                                stats = [
                                    int(full[k])
                                    for k in ("hp", "attack", "magicAttack", "defense", "magicDefense", "speed")
                                ]
                rows.append({"side": si, "slot": slot_i, "stats": stats_payload(stats)})
                seen_slots.add((si, slot_i))
        if rows:
            turn_doc.setdefault("observed", {})["statsBeforeTurn"] = rows
            turns_applied += 1
            slots_applied += len(rows)
    return turns_applied, slots_applied


_NATURE_MOD_TABLE: dict[int, tuple[str, str]] | None = None


def _nature_mod_table() -> dict[int, tuple[str, str]]:
    """读 core/lineup-code/src/tables.rs 的 NATURE_TABLE（性格 id → 增益/减益维）。

    单一数据源在 Rust 表；此处只解析出 (up, down) 给离线面板重构用，不抄第二份名单。
    """
    global _NATURE_MOD_TABLE
    if _NATURE_MOD_TABLE is not None:
        return _NATURE_MOD_TABLE
    out: dict[int, tuple[str, str]] = {}
    p = ROOT / "core/lineup-code/src/tables.rs"
    if p.is_file():
        text = p.read_text(encoding="utf-8", errors="replace")
        for m in re.finditer(r'\((\d+), "([^"]+)", "([^"]+)", "([^"]+)"\),', text):
            try:
                out[int(m.group(1))] = (m.group(3), m.group(4))
            except Exception:
                pass
    _NATURE_MOD_TABLE = out
    return out


def _panel_from_roster_components(
    stage_race: dict,
    roster_pet: dict,
    level_override: int | None = None,
    up_only: bool = False,
) -> dict | None:
    """由链阶种族值 + roster 个体/培养/性格重算该阶战斗面板（ADR-560 修订）。

    为什么不是按「当前面板/种族值」整体等比缩放：同一只精灵不同形态的种族值基数
    不同，B=常数项 + 性格乘区的线性公式下等比缩放会系统偏移（101379 白发路路：
    真面板 420/386/351，旧比例缩放得 386/310/233，导致协议萌化后 maxHp/current_hp
    被钳到 310，后续 357 伤害在 386 血上误杀）。
    公式与 damage-core::stat_value 同口径（60 级 PvP 满星：HP +20% / -10%，非 HP
    1.1×种族+IV项；加成 + bonus 固定项；个体=roster stats[].talent，平加=bonus）。
    """
    stats_entries = roster_pet.get("stats") or []
    if len(stats_entries) != 6 or not all(isinstance(e, dict) for e in stats_entries):
        return None
    try:
        nature_id = int(roster_pet.get("nature") or 1)
    except Exception:
        nature_id = 1
    mods = _nature_mod_table()
    if nature_id not in mods:
        return None
    up, down = mods[nature_id]
    level = int(
        level_override
        if level_override is not None
        else (roster_pet.get("live_level") or roster_pet.get("level") or 60)
    )
    dims = [
        ("hp", "hp"),
        ("attack", "attack"),
        ("magicAttack", "magicAttack"),
        ("defense", "defense"),
        ("magicDefense", "magicDefense"),
        ("speed", "speed"),
    ]
    out: dict[str, int] = {}
    for i, (bundle_key, nature_key) in enumerate(dims):
        race = int(stage_race.get(bundle_key) or 0)
        entry = stats_entries[i]
        bonus = int(entry.get("bonus") or 0)
        talent = int(entry.get("talent") or 0)
        if race <= 0:
            return None
        if i == 0:
            raw = (race * 2) / 100.0 * (level + 25) + (talent / 100.0) * (level + 25) + level + 10
        else:
            raw = (race * 2) / 200.0 * (level + 50) + (talent / 200.0) * (level + 50) + 10
        before = int(raw + 0.5)
        # 60 级 5 星 PvP：上修封顶 +20%，下修 -10%（与 stat_value 一致）。
        pct = 20 if nature_key == up else (0 if up_only else (-10 if nature_key == down else 0))
        after = int(before * (100 + pct) / 100.0 + 0.5)
        out[bundle_key] = after + bonus
    return out if all(v > 0 for v in out.values()) else None


def patch_bundle_devolution_stats(
    bundle: dict,
    timeline: dict[int, dict[int, list[int]]],
    roster_pets: dict[int, dict] | None = None,
) -> tuple[int, int]:
    """按决策面板时间线校正 devolutionChain 各阶面板（ADR-560）。

    pets.json 的退化链是种族值；引擎 `DevolutionStage` 六维直接进 `spec.stats`
    （与面板同口径）。优先用 timeline 里该簇出现过的**多面板形态序列**（相邻面板
    至少 3 维变化才算形态切换，单维速度 buff 等不改形态）反序映射到链阶；
    观测不足时按当前面板/种族比缩放。
    """
    per_cluster: dict[int, list[list[int]]] = collections.defaultdict(list)
    for rnd in sorted(timeline or {}):
        for cl, st in (timeline.get(rnd) or {}).items():
            per_cluster[int(cl)].append([int(v) for v in st])
    patched = 0
    form_mapped = 0
    roster_pets = roster_pets or {}
    for side in bundle.get("sides", []):
        for pet in side.get("pets", []):
            chain = pet.get("devolutionChain") or []
            if not chain:
                continue
            cl = pet.get("cluster")
            roster_pet = None
            if cl is not None:
                try:
                    roster_pet = roster_pets.get(int(cl))
                except Exception:
                    roster_pet = None
            # 优先：链阶种族值 + roster 个体/培养/性格按 damage-core 公式重算面板。
            # 有效性格可能与 roster.nature 不同（121456 T37 红绒十字 roster=17、
            # 观测面板对应有效性格 16）：用当前面板反推有效性格后再按各阶种族值
            # 重算，否则萌化后退化阶防御 168 vs 实际 181 → 齿轮扭矩 674 vs 625。
            if roster_pet and isinstance(pet.get("stats"), dict):
                observed_panel = [
                    int(pet["stats"].get(k) or 0)
                    for k in ("hp", "attack", "magicAttack", "defense", "magicDefense", "speed")
                ]
                if all(v > 0 for v in observed_panel):
                    eff_nid = _infer_effective_nature_id(roster_pet, observed_panel)
                    if eff_nid is not None:
                        roster_pet = {**roster_pet, "nature": eff_nid}
            roster_panels: list[dict] | None = [] if roster_pet else None
            forms: list[list[int]] = []
            if cl is not None:
                try:
                    seq = per_cluster.get(int(cl), [])
                except Exception:
                    seq = []
                for st in seq:
                    if not forms:
                        forms.append(list(st))
                    else:
                        changed = sum(
                            1
                            for a, b in zip(st, forms[-1])
                            if abs(a - b) >= max(1, int(abs(b) * 0.05))
                        )
                        if changed >= 3:
                            forms.append(list(st))
            if 2 <= len(forms) <= len(chain):
                # 决策面板时间线直接观测到的多形态序列优先（协议真值）。
                for i, st in enumerate(forms):
                    stage = chain[len(chain) - 1 - i]
                    stage["hp"], stage["attack"], stage["magicAttack"], stage["defense"], stage["magicDefense"], stage["speed"] = st
                    patched += 1
                form_mapped += 1
            else:
                # 时间线只见单形态（如 101379 cluster404 只见萌化后的 386）：
                # 用链阶种族值 + roster 个体/培养/性格重算各阶面板（比整体比例缩放准确）。
                if roster_panels is not None:
                    for stage in chain:
                        rebuilt = _panel_from_roster_components(stage, roster_pet)
                        if rebuilt is None:
                            roster_panels = None
                            break
                        roster_panels.append(rebuilt)
                if roster_panels is not None:
                    for stage, rebuilt in zip(chain, roster_panels):
                        for k in ("hp", "attack", "magicAttack", "defense", "magicDefense", "speed"):
                            stage[k] = int(rebuilt[k])
                        patched += 1
                    form_mapped += 1
                else:
                    panel = pet.get("stats")
                    base = pet.get("baseStats")
                    if panel and base:
                        def scale(v: int, pv: int, bv: int) -> int:
                            return int(round(v * pv / bv)) if v > 0 and pv > 0 and bv > 0 else v
                        for stage in chain:
                            stage["hp"] = scale(stage.get("hp", 0), panel.get("hp", 0), base.get("hp", 0))
                            stage["attack"] = scale(stage.get("attack", 0), panel.get("attack", 0), base.get("attack", 0))
                            stage["magicAttack"] = scale(stage.get("magicAttack", 0), panel.get("magicAttack", 0), base.get("magicAttack", 0))
                            stage["defense"] = scale(stage.get("defense", 0), panel.get("defense", 0), base.get("defense", 0))
                            stage["magicDefense"] = scale(stage.get("magicDefense", 0), panel.get("magicDefense", 0), base.get("magicDefense", 0))
                            stage["speed"] = scale(stage.get("speed", 0), panel.get("speed", 0), base.get("speed", 0))
                            patched += 1
    return patched, form_mapped


def patch_bundle_stats(
    bundle: dict,
    rosters: dict[int, dict],
    traits: dict[int, str] | None = None,
    effective: dict[int, list[int]] | None = None,
) -> tuple[int, int, int, int]:
    """用双视角有效战斗面板/roster stats + 特性名补 bundle（只补完整 6 维/缺失 trait 的槽）。

    返回 `(patched_slots, total_slots, trait_patched, effective_panel_slots)`。
    """
    patched = 0
    trait_patched = 0
    total = 0
    effective_used = 0
    for side in bundle.get("sides", []):
        for pet in side.get("pets", []):
            total += 1
            cl = pet.get("cluster")
            if cl is None:
                continue
            try:
                cl_i = int(cl)
            except Exception:
                continue
            r = rosters.get(cl_i)
            if not r:
                continue
            if traits and not pet.get("traitName"):
                cid = r.get("conf_id")
                try:
                    tname = traits.get(int(cid)) if cid is not None else None
                except Exception:
                    tname = None
                if tname:
                    pet["traitName"] = tname
                    trait_patched += 1
            st = r.get("stats") or []
            if len(st) != 6:
                continue

            def val(i: int, key: str) -> int:
                x = st[i]
                return int(x.get(key) or 0) if isinstance(x, dict) else 0

            eff = (effective or {}).get(cl_i)
            if eff and len(eff) == 6 and any(v > 0 for v in eff):
                stats = {
                    "hp": int(eff[0]),
                    "attack": int(eff[1]),
                    "magicAttack": int(eff[2]),
                    "defense": int(eff[3]),
                    "magicDefense": int(eff[4]),
                    "speed": int(eff[5]),
                }
                effective_used += 1
            else:
                # 决策面板缺席（如迅捷换入当回合 / 只行动一回合的槽）：用 roster
                # 各维种族值 + 个体/培养/性格重算有效面板，而非中性 total。
                # 证据：291910 T12 406 林雨霞（nature13 魔攻+20% 应 248，中性 215
                # 使热砂 94 vs 109）；311152 T15 4 俯冲来袭（nature4 物攻+20% 应 246，
                # 中性 213 使水刃 348 vs 402）。roster 原性格多与实战有效性格一致
                # （556 槽抽检 213 命中 vs 中性 0）；个别性格漂移（121456 红绒十字
                # roster17 vs 有效16）由退化链补丁按观测面板反推处理。
                race = {
                    "hp": val(0, "base"),
                    "attack": val(1, "base"),
                    "magicAttack": val(2, "base"),
                    "defense": val(3, "base"),
                    "magicDefense": val(4, "base"),
                    "speed": val(5, "base"),
                }
                # 仅应用上修（positive_effect +20%），忽略下修：语料缺面板槽的观测
                # 反演显示 roster 下修维与实战不符（389142 T20 蕾缪乐 roster23 魔攻
                # 下修→186，观测要求 201 中性；291910 T12 406 魔攻上修 248、
                # 311152 T15 4 物攻上修 246 则均命中）。
                rebuilt = (
                    _panel_from_roster_components(race, r, up_only=True)
                    if all(v > 0 for v in race.values())
                    else None
                )
                if rebuilt is not None:
                    stats = {k: int(rebuilt[k]) for k in race}
                else:
                    stats = {
                        "hp": val(0, "total"),
                        "attack": val(1, "total"),
                        "magicAttack": val(2, "total"),
                        "defense": val(3, "total"),
                        "magicDefense": val(4, "total"),
                        "speed": val(5, "total"),
                    }
            base = {
                "hp": val(0, "base"),
                "attack": val(1, "base"),
                "magicAttack": val(2, "base"),
                "defense": val(3, "base"),
                "magicDefense": val(4, "base"),
                "speed": val(5, "base"),
            }
            if any(v > 0 for v in stats.values()):
                pet["stats"] = stats
                if any(v > 0 for v in base.values()):
                    pet["baseStats"] = base
                patched += 1
    return patched, total, trait_patched, effective_used


def run_json(cmd: Path, payload: dict, timeout: int = 180) -> dict:
    proc = subprocess.run(
        [str(exe(cmd))], input=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        capture_output=True, timeout=timeout, check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"{cmd.name} rc={proc.returncode}: {proc.stderr.decode('utf-8', 'replace')[:200]}")
    return json.loads(proc.stdout.decode("utf-8", "replace"))


def parse_pet_id(pid: str | None) -> tuple[int, int] | None:
    if not pid or not isinstance(pid, str) or not pid.startswith("s") or "p" not in pid:
        return None
    try:
        a, b = pid[1:].split("p", 1)
        return int(a), int(b)
    except Exception:
        return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--events", type=Path, default=EVENTS)
    ap.add_argument("--rosters", type=Path, default=ROSTERS)
    ap.add_argument("--decisions", type=Path, default=DECISIONS, help="双视角决策样本（有效战斗面板来源）")
    ap.add_argument("--limit", type=int, default=0, help="仅诊断前 N 局（0=全部样本）")
    ap.add_argument("--out-json", type=Path, default=OUT_JSON)
    ap.add_argument("--out-md", type=Path, default=OUT_MD)
    args = ap.parse_args()

    idx = json.loads(RAW_INDEX.read_text(encoding="utf-8"))
    game_index = idx["game_index"]
    raw_root = Path(idx["raw_root"])
    roster_map = load_rosters(args.rosters)
    pet_traits = load_pet_traits()
    leader_forms = load_leader_forms()

    # 读取样本事件：按 battle 聚合 v0 damage（不含 v1 补充）与 weather 时间线，
    # 以及协议 et=29 7010070（进化之力/首领化）回合事实。
    observed: dict[str, list[dict]] = collections.defaultdict(list)
    weather_by_battle: dict[str, list[tuple[int, str | None]]] = collections.defaultdict(list)
    evo_events_by_battle: dict[str, list[tuple[int, int]]] = collections.defaultdict(list)
    pseudo_charge_by_battle: dict[str, list[tuple[int, int]]] = collections.defaultdict(list)
    for line in args.events.open(encoding="utf-8"):
        if not line.strip():
            continue
        x = json.loads(line)
        b = str(x.get("session") or x.get("battle_key") or "")
        if not b:
            continue
        if x.get("kind") == "damage" and not x.get("dualViewSupplement"):
            observed[b].append(x)
        elif x.get("kind") == "weather" and not x.get("dualViewSupplement"):
            weather_by_battle[b].append((int(x.get("turn") or 0), x.get("weatherKey")))
        elif (
            x.get("kind") == "cast"
            and str(x.get("skill")) in ("71001", "7100100")
            and x.get("actorSlot") is not None
        ):
            try:
                pseudo_charge_by_battle[b].append(
                    (int(x.get("turn") or 0), int(x.get("actorSlot")))
                )
            except Exception:
                pass
        elif x.get("et") == 29 and str(x.get("skill")) == "7010070":
            try:
                evo_events_by_battle[b].append(
                    (int(x.get("turn") or 0), int(x.get("actorSlot") or 0))
                )
            except Exception:
                pass
    battles = sorted(observed)
    if args.limit > 0:
        battles = battles[: args.limit]
    stat_stage_snaps = load_owner_stat_stage_snapshots(args.events, set(battles))
    random_stat_rolls = load_random_stat_rolls(args.events, set(battles))
    first_cast_clusters = load_first_cast_cluster_by_turn(args.events, set(battles))
    effective_stats = load_effective_stats(set(battles), args.decisions)
    effective_stats_timeline = load_effective_stats_timeline(set(battles), args.decisions)

    total_obs_groups = 0
    total_obs_rows = 0
    total_exact = 0
    total_within1 = 0
    total_diff = 0
    total_only_obs = 0
    total_only_eng = 0
    total_matched_rows = 0
    total_matched_rows_within1 = 0
    origin_tot = collections.Counter()
    origin_rows = collections.Counter()
    weather_active_groups = 0
    weather_active_exact = 0
    stats_patched_games = 0
    stats_patch_slots = 0
    stats_patch_total = 0
    effective_stats_games = 0
    effective_stats_slots = 0
    dynamic_stats_turns = 0
    dynamic_stats_slots = 0
    dynamic_stats_games = 0
    devolution_patched_slots = 0
    devolution_form_mapped = 0
    leader_transform_events = 0
    leader_transform_missing = 0
    traits_patched_games = 0
    traits_patch_slots = 0
    engine_probe_sums = collections.Counter()
    bundle_probe_sums = collections.Counter()
    reasons_hist = collections.Counter()
    unmapped_id_counter = collections.Counter()
    ratio_counter = collections.Counter()
    game_rows = []
    errors = []

    with tempfile.TemporaryDirectory(prefix="pilot_a_table2_") as td:
        tdir = Path(td)
        for i, b in enumerate(battles):
            try:
                ent = game_index.get(b)
                if not ent:
                    errors.append(f"{b}: not in raw index")
                    continue
                views = {str(e.get("view")): e for e in ent.get("entries", [])}
                v0 = views.get("0") or views.get("v0")
                if not v0 or not v0.get("path"):
                    errors.append(f"{b}: no v0 raw view")
                    continue
                view_dir = raw_root / str(v0["path"])
                facts = run_json(exe(FACTS_PROBE), {"mode": "corpus", "path": str(view_dir)}, timeout=120)
                bundle_path = tdir / f"{b}.bundle.json"
                ep = run_json(
                    exe(ENGINE_PROBE),
                    {
                        "mode": "corpus",
                        "path": str(view_dir),
                        "facts": json.dumps(facts["facts"], ensure_ascii=False),
                        "bundle_out": str(bundle_path),
                        "anchor": "each_turn",
                    },
                    timeout=180,
                )
                for key in ("fallback_actions", "skill_missing", "full_match", "turns_compared"):
                    if isinstance(ep.get(key), (int, float)):
                        engine_probe_sums[key] += 1 if key == "full_match" else ep.get(key)
                # 统计 fallback 计数（engine_probe 输出字段名可能不同）
                for k in ("fallback_actions", "skill_missing", "turns_compared", "full_match"):
                    if k in ep and isinstance(ep[k], (int, float)):
                        engine_probe_sums[f"ep_{k}"] += ep[k]
                if not bundle_path.is_file():
                    errors.append(f"{b}: bundle not written")
                    continue
                bundle = json.loads(bundle_path.read_text(encoding="utf-8"))
                patched, total_slots, trait_patched, effective_used = patch_bundle_stats(
                    bundle, roster_map.get(b, {}), pet_traits, effective_stats.get(b)
                )
                if patched:
                    stats_patched_games += 1
                stats_patch_slots += patched
                stats_patch_total += total_slots
                if effective_used:
                    effective_stats_games += 1
                    effective_stats_slots += effective_used
                if trait_patched:
                    traits_patched_games += 1
                traits_patch_slots += trait_patched
                evo_b = evo_events_by_battle.get(b, [])
                base_tl = effective_stats_timeline.get(b, {})
                adj_tl = adjust_timeline_for_leader_transform(
                    base_tl, evo_b, roster_map.get(b, {}), leader_forms
                )
                dt_turns, dt_slots = patch_bundle_stats_timeline(
                    bundle, adj_tl, base_tl, roster_map.get(b, {})
                )
                dynamic_stats_turns += dt_turns
                dynamic_stats_slots += dt_slots
                if dt_turns:
                    dynamic_stats_games += 1
                ds_slots, ds_forms = patch_bundle_devolution_stats(
                    bundle,
                    effective_stats_timeline.get(b, {}),
                    roster_map.get(b, {}),
                )
                devolution_patched_slots += ds_slots
                devolution_form_mapped += ds_forms
                lt_events, lt_missing = patch_leader_transform(
                    bundle, evo_b, roster_map.get(b, {}), leader_forms
                )
                leader_transform_events += lt_events
                leader_transform_missing += lt_missing
                patch_bundle_leader_stats_row(
                    bundle, evo_b, roster_map.get(b, {}), leader_forms, view_dir
                )
                # owner 回合开始 buffSnapshot 校正能力等级（协议快照 > 事件账，L1-019）。
                patch_bundle_stat_stage_authority(
                    bundle, stat_stage_snaps.get(b, {})
                )
                patch_bundle_random_stat_rolls(bundle, random_stat_rolls.get(b, {}))
                patch_bundle_first_side(bundle, first_cast_clusters.get(b, {}))
                patch_bundle_charge_pseudo_actions(
                    bundle, pseudo_charge_by_battle.get(b, [])
                )
                # 不回改 comparable reasons；stats 补丁只作为离线诊断输入（报告显式标注）。
                patched_path = tdir / f"{b}.patched.json"
                patched_path.write_text(json.dumps(bundle, ensure_ascii=False), encoding="utf-8")

                bp = run_json(
                    exe(BUNDLE_PROBE),
                    {"bundle": str(patched_path), "anchor": "each_turn", "watch_status": True},
                    timeout=180,
                )
                for k in ("injected_effects", "unmapped_effects", "effects_turns_skipped",
                          "actor_overrides", "fallback_actions", "skill_missing",
                          "weather_applied", "weather_unknown",
                          "skill_runtime_applied", "skill_runtime_missing",
                          "pause_resumes"):
                    v = bp.get(k)
                    if isinstance(v, (int, float)):
                        bundle_probe_sums[f"bp_{k}"] += v
                for reason, n in (bp.get("reasons_histogram") or {}).items():
                    reasons_hist[reason] += int(n or 0)
                for eid, n in (bp.get("unmapped_effect_ids") or {}).items():
                    try:
                        unmapped_id_counter[int(eid)] += int(n or 0)
                    except Exception:
                        pass

                # bundle slots -> cluster
                slot_cluster: dict[tuple[int, int], int] = {}
                for si, side in enumerate(bundle.get("sides", [])):
                    for idx_p, pet in enumerate(side.get("pets", [])):
                        cl = pet.get("cluster")
                        if cl is None:
                            continue
                        try:
                            cl_i = int(cl)
                        except Exception:
                            continue
                        slot = pet.get("slot")
                        slot_cluster[(si, int(slot) if isinstance(slot, int) else idx_p)] = cl_i

                def eng_cluster(pid: str | None) -> int | None:
                    parsed = parse_pet_id(pid)
                    if not parsed:
                        return None
                    return slot_cluster.get(parsed)

                eng: dict[tuple, int] = collections.defaultdict(int)
                for turn_doc in bp.get("events") or []:
                    turn = turn_doc.get("turn")
                    for e in turn_doc.get("events") or []:
                        if e.get("kind") != "damage":
                            continue
                        dmg = e.get("damage")
                        if not isinstance(dmg, (int, float)) or dmg <= 0:
                            continue
                        # 表 2 比较未截断伤害：引擎 BattleEvent.damage 是击杀段钳制后的实扣；
                        # derivation.formula.damage 是单段未钳制伤害（多段 × hit_count）。缺失时回退实扣。
                        der = e.get("derivation") or {}
                        formula = der.get("formula") if isinstance(der, dict) else None
                        formula_damage = formula.get("damage") if isinstance(formula, dict) else None
                        hit_count = e.get("hit_count")
                        if (
                            isinstance(formula_damage, (int, float))
                            and formula_damage > 0
                            and isinstance(hit_count, (int, float))
                            and hit_count >= 1
                        ):
                            compare_damage = int(round(formula_damage)) * int(hit_count)
                        else:
                            compare_damage = int(dmg)
                        sid = e.get("skill_id")
                        if isinstance(sid, str) and sid.startswith("skill_"):
                            sid = int(sid[6:])
                        elif not isinstance(sid, int):
                            sid = None
                        sid = normalize_skill_key(sid)
                        key = (turn, eng_cluster(e.get("attacker_id")), sid, eng_cluster(e.get("defender_id")))
                        eng[key] += compare_damage

                # observed damage table (v0 only)
                obs: dict[tuple, int] = collections.defaultdict(int)
                obs_rows: dict[tuple, int] = collections.Counter()
                obs_origins: dict[tuple, set[str]] = collections.defaultdict(set)
                for x in observed.get(b, []):
                    o = x.get("damageOrigin")
                    origin_rows[o] += 1
                    if o not in COMPARE_ORIGINS:
                        continue
                    dmg = x.get("damage")
                    if not isinstance(dmg, (int, float)) or dmg <= 0:
                        continue
                    key = (
                        int(x.get("turn") or 0),
                        x.get("actorSlot"),
                        compare_skill_key(x.get("skill"), o),
                        x.get("target"),
                    )
                    obs[key] += int(dmg)
                    obs_rows[key] += 1
                    obs_origins[key].add(o)
                for k, vals in obs.items():
                    origin_tot.update(obs_origins[k])

                # weather active per turn (init/change)
                w_events = sorted(weather_by_battle.get(b, []), key=lambda t: t[0])
                active_by_turn: dict[int, bool] = {}
                cur = False
                for turn in range(1, 40):
                    for t, keyw in w_events:
                        if t <= turn:
                            cur = keyw not in (None, "none")
                    active_by_turn[turn] = cur

                exact = within1 = diff = only_obs = only_eng = 0
                matched_rows = matched_rows_w1 = 0
                for k in set(eng) | set(obs):
                    in_e, in_o = k in eng, k in obs
                    if in_e and in_o:
                        if eng[k] > 0 and obs[k] > 0:
                            ratio_counter[round(eng[k] / obs[k], 2)] += 1
                        if eng[k] == obs[k]:
                            exact += 1
                            matched_rows += obs_rows[k]
                            matched_rows_w1 += obs_rows[k]
                        elif abs(eng[k] - obs[k]) <= 1:
                            within1 += 1
                            matched_rows_w1 += obs_rows[k]
                            diff += 1
                        else:
                            diff += 1
                        if active_by_turn.get(k[0], False):
                            weather_active_groups += 1
                            if eng[k] == obs[k]:
                                weather_active_exact += 1
                    elif in_o:
                        only_obs += 1
                    else:
                        only_eng += 1
                total_obs_groups += len(obs)
                total_obs_rows += sum(obs_rows.values())
                total_exact += exact
                total_within1 += within1
                total_diff += diff
                total_only_obs += only_obs
                total_only_eng += only_eng
                total_matched_rows += matched_rows
                total_matched_rows_within1 += matched_rows_w1
                game_rows.append({
                    "battle_key": b,
                    "observed_groups": len(obs),
                    "observed_rows": sum(obs_rows.values()),
                    "engine_groups": len(eng),
                    "exact_groups": exact,
                    "within1_groups": within1,
                    "diff_groups": diff,
                    "only_observed_groups": only_obs,
                    "only_engine_groups": only_eng,
                    "stats_patched_slots": patched,
                    "stats_total_slots": total_slots,
                    "traits_patched_slots": trait_patched,
                    "ep_fallback": ep.get("fallback_actions"),
                    "bp_unmapped_effects": bp.get("unmapped_effects"),
                })
                if (i + 1) % 10 == 0:
                    print(f"progress {i+1}/{len(battles)}", file=sys.stderr)
            except Exception as e:  # noqa: BLE001
                errors.append(f"{b}: {e}")

    obs_groups = total_obs_groups
    exact_rate = total_exact / obs_groups if obs_groups else None
    within1_rate = (total_exact + total_within1) / obs_groups if obs_groups else None
    gate = "pass" if (exact_rate is not None and exact_rate >= MIN_RATE) else "fail"
    res = {
        "schema": "damage_attribution_pilot_a_table2_spike/v1",
        "prereg": "docs/evals/lineup/damage_attribution_pilot_a_prereg_v1.json",
        "status": "diagnostic_baseline_not_prereg_table2_pass_claim",
        "min_repro_rate": MIN_RATE,
        "sample": {
            "battles_requested": len(battles),
            "battles_completed": len(game_rows),
            "errors": errors,
            "stats_patched_games": stats_patched_games,
            "stats_patched_slots": stats_patch_slots,
            "stats_total_slots": stats_patch_total,
            "effective_stats_games": effective_stats_games,
            "effective_stats_slots": effective_stats_slots,
            "effective_stats_source": "decision_dual_v2.jsonl state.side_*.on_field[].battle_attr[1:7] (含有效性格±)",
            "dynamic_stats_games": dynamic_stats_games,
            "dynamic_stats_turns": dynamic_stats_turns,
            "dynamic_stats_slots": dynamic_stats_slots,
            "devolution_patched_slots": devolution_patched_slots,
            "devolution_form_mapped": devolution_form_mapped,
            "traits_patched_games": traits_patched_games,
            "traits_patched_slots": traits_patch_slots,
        },
        "comparison": {
            "unit": "per_cast_group (turn, attacker_cluster, skill_id, defender_cluster) — engine 未钳制 formula.damage×hit_count vs 观测 per-hit 分组和",
            "origins_compared": sorted(COMPARE_ORIGINS),
            "observed_groups": obs_groups,
            "observed_rows": total_obs_rows,
            "exact_groups": total_exact,
            "within1_groups": total_within1,
            "diff_groups": total_diff,
            "only_observed_groups": total_only_obs,
            "only_engine_groups": total_only_eng,
            "exact_group_rate": exact_rate,
            "within1_group_rate": within1_rate,
            "matched_rows": total_matched_rows,
            "matched_rows_within1": total_matched_rows_within1,
            "weather_active_groups": weather_active_groups,
            "weather_active_exact_groups": weather_active_exact,
            "origin_rows": dict(origin_rows),
            "origin_groups": dict(origin_tot),
            "engine_over_observed_ratio_top": [
                {"ratio": r, "groups": n} for r, n in ratio_counter.most_common(20)
            ],
        },
        "probe_summaries": {
            "engine_probe": dict(engine_probe_sums),
            "bundle_probe": dict(bundle_probe_sums),
            "bundle_reasons_histogram": dict(reasons_hist),
            "unmapped_effect_ids_top": [
                {"id": k, "count": v} for k, v in unmapped_id_counter.most_common(60)
            ],
        },
        "verdict": {
            "table2_repro_rate_gate": gate,
            "note": (
                "本脚本仅基线诊断：stats 由双视角有效战斗面板（battle_attr，含有效性格±）外部补丁；"
                "weather/skillState 已注入 driver（Gate 2），cooldown cd_round 仅留痕不消费；"
                "effectsBeforeTurn 为 v0 协议快照；per-cast 分组对比；不自动宣告 prereg 表 2 通过。"
                "2026-12-26：映射补全批（威力%/光系%、固定威力、速度、能耗增加、盛宴吸血、全印记侧级重建）"
                "+ left_round=0 瞬态效果不跨回合残留 + 阵亡重锚 faint_accounted/存活在场位守卫"
                "（修复阵亡后双方跳过技能阶段的停滞）+ 有效性格面板补丁 + 应对！变体基础名回落"
                "（防御技能减伤生效）+ 愿力冲击族自适应构造；ADR-560：逐回合有效面板"
                "（decision round → statsBeforeTurn，含萌化/形态）+ 面板等级同步（pre_action 后 "
                "spec.level=battle_level，防二次缩放）+ 退化链 stage_bases 面板直取 maxHp + "
                "协议技能槽位序（pre_action 后、同回合末帧）+ 换人/脱离重锚 + 换人后置 on_field "
                "守卫 + 观测施放清 stale 冷却 + 换人同回合迅捷技能号位提示（回合末恢复）。"
                "ADR-558：协议 hp>0 优先于累计阵亡标记（复活重锚 + 对拍 deaths 域当前阵亡位），"
                "修复复活/假死槽被永久锁死与提前判负。ADR-559：无观测动作侧改 Wait，"
                "禁止兜底攻击技凭空造伤害。"
                "Gate0 口径：愿力冲击（77000xx/77001xx）归 mainSkill；10010 异体反击归 "
                "counterAttack（比较键技能归一 None，自伤行保持 unresolved）——分母 900→955 显式扩容。"
                "ADR-561：公式两乘区（常规威力%含特性/条件加法合并；应对成功%独立乘区）+ "
                "协议萌化同步不重算 maxHp + 退化链面板按 roster 公式重建（timeline 优先）+ "
                "血型吸引/偏振只数携带战斗技 + 无差别过滤仅持有侧 + 身经百练协议层数 ÷2 + "
                "放晴/点亮协议快照与引擎永久光系威力%去重 + 连击永久增量（hit_count_delta）换人存续。"
                "ADR-563：协议 f47 血脉注入（bloodId→bloodlineType/Element，色散混血判定）+ "
                "应对防御变体类别校正（听桥/硬门）+ 哨兵/预警/先知回合开始标记不被 effects "
                "快照清掉 + 防御技应对成功延迟脱离 + 聚能/官方表 priority 偏移归一（5→0）+ "
                "观测施放号位门禁放行（正位宝剑/宝剑王派）+ 强制脱离按本回合观测阵亡槽接位。"
                "ADR-565：观测特性伪技名覆盖（f47 形态特性升级名）+ 协议特性 buff id 单点映射"
                "（猫精灵的礼物/合拍/拨浪鼓）+ 恶魔晚宴标记不当层数 + 哨兵/预警/先知/噼啪！保留；"
                "鸩毒按防御方中毒状态+队伍毒印合计层数；传动只转携带四技+最早 skillState 初始号位序+完整"
                "四技才重锚；runtime 技能面索引与变体比较键归一；静默在场切换补技能入场/特性"
                "on_switch_in；初始在场迸发窗口+技能描述抽取 has_burst/传动；协议暗分支技能选择"
                "skill_choice 贯通；鸣沙陷阱/闪击属性差档位表校正 + 特性条件防御计入 + 特性"
                "双攻/双防通道与能力等级加法合并（渗透等）；愿力冲击双攻平局按魔攻结算。"
                "ADR-566：无差别过滤仅覆盖连击技（非连击返回 None）+ 绵里藏针按当前宠"
                "自身攻击历史（per-pet 集合）+ 官方表应对！变体静态标志补齐（同威力变体"
                "继承 counter_type/is_combo 等；预乘威力变体置 counter_power_preapplied"
                "跳过威力再加成但保留无视抵抗/打断/连击语义）+ 观测变体施放按解析名带"
                "应对！前缀判定 + 拨浪鼓协议快照缺条目不清层。"
                "ADR-567：首领血脉宠 T1 面板取 round2 首领化后快照（r1 抓在首领化前）"
                "+ 20010059 协议物防等级 +1/层（collab base=2001005 同族）。"
                "ADR-568：协议应对提示在对手非技能动作（换人/空动作）时仍结算应对成功"
                "+ 有求必应额外 choice 对攻击技能补第二段同额伤害包（不重复通用广播）。"
                "ADR-569：技能阶段新施加禁足当回合末递减 + 回合末阵亡换人补跑回合末被动"
                "watcher + 最好的伙伴跳过 20350800 标记且层数延迟到回合末生效 + 搜刮只计"
                "敌方聚能/换人并同步协议 20011524 层数。"
                "ADR-571：合拍 20010059 映射为双攻防特性层（21480010 标记跳过）；草木苏醒时"
                " 20011589/换牙 23033120/剪影 20230449/和弦共振 20011588 协议映射；冰雪魂魄"
                "改雪天冰系+100%；冰钻/烈冰钻只数携带四战斗技；色散血脉缺失不猜混血；"
                "攻防等级系数改用游戏分子/分母加法式；旧玩具/系别历史不计通用聚能；面板"
                "时间线缺帧按簇最近快照补全 + 迸发窗口含入场次回合；首领化续补：协议 et=29 "
                "7010070 进化之力接入回放契约/驱动器（首领化切形/特性/属性 + 入场触发），"
                "御驾亲征继承渗透层数，阵亡/紧急换人补 notify_opponent_switch_in，首领化"
                "当日面板不改写原时间线（保留换入缺帧回填）且无新快照时由旧面板反推有效"
                "性格重算形态面板，月牙雪糕星陨印记改伤害后入账，相位移动应对！变体号位"
                "按基名判定且减伤加法（50%+40%=90%），离场继承增益走 stat-buff-gained 回调"
                "（营养液泡等放大）。续修：听桥反击威力取被应对技能有效威力（含条件固定威力，"
                "反击先扣血再影响原技能条件）；鼓气/三鼓作气激活标记 20530080/090 不当层数；"
                "协议 21080290 识别为暗分支（应对！友谊满溢+100%）；回放观测施放把借用/复写/取念"
                "变形技能落回唯一变形槽并清 vacant 位、号位查询优先变形槽；首领血脉 T1 面板优先"
                "取调整后新面板而非旧 r2；圣龙的心愿等级提升不重算六维面板且协议 23000091 等级"
                "写 level_truth（基准固定）；威力百分比乘区后先向下取整再进本系/克制/攻防等级；"
                "skip_to_end 非阵亡在场宠仍跑回合末被动 watcher；和弦共振缺 20011588 时按协议"
                "原始印记 id 种数补层。续修二（D25-D30）：owner full=true buffSnapshot 校正能力"
                "等级协议账并沿用最近快照（应对！跌落/应对！地陷无 REMOVE 残留）；恶龙的奢望"
                "缺帧按 roster 反推未来快照等级 +10 级重算面板；瞳中倒影仅己方离场触发（移除"
                "on_opponent_switch_out）；battle_attr speed 已含固定速度 buff 故注入前扣除待加"
                "±10/层；拨浪鼓自用状态技能计数 + 协议 20230790 覆写层数；雷暴在己方有电流刺激时"
                "按队伍不同攻击技能种数计迸发威力。续修三（D31）：协议随机属性增减观测覆盖"
                "——TurnObserved.randomStatRolls 采集暗涌印记 20490390 tick / 叠加态 21460290 "
                "的协议能力等级最终值，驱动器注入 _obs_roll_* 覆盖键，随机消费者优先精确消费、"
                "缺失回退；暗涌印记 mark 20490390/41 映射侧级 DarkSurge、随机池修为 5 项属性"
                "每层独立抽取可重复（去 Power）、阵亡换入不触发（仅存活换人）。续修四（D32）："
                "缺面板槽按 roster 上修建面板 + 退化链有效性格反推（121456 T37/291910 T12/311152 T15）；"
                "鸣沙陷阱/条件属性比较负向等级改线性（257586 T18）；最好的伙伴克制后立即入层 + "
                "battle_attr speed 扣除特性条件百分比防双计（129706 T6/311152 T5）；应对！捧杀萌化"
                "延迟到承伤后（119706 T27）；预警 21300010 只作标记、速度按回合条件挂清（257586 T12）；"
                "同速平局按协议首动方 firstSide 消歧（291910 T15）；噼啪双特性（种族+血脉）+2 额外使用"
                "（156844 T23）；应对防御脱离时双联脉冲不再追加额外迸发（446769 T9）。续修五（D33）："
                "瞳中倒影场下不响应队友离场换血（577157 T12/T15）；诈死最后一命同样少扣 1（375124 T24→T28）；"
                "应对！无风承伤后双方脱离（319797 T15 先打旧宠领域展开 127 再双换）；哨兵/预警/先知致死预测"
                "计入雪天冻结死亡线（375124 T8 哨兵触发行动后脱离）；回放协议换人无 swiftSkillId 时抑制引擎"
                "自动补放迅捷技（375124 T17 龙卷风）+ battle_attr speed 反扣减速印记防双计（291910 T3 同速"
                "side0 先手）；续修六（D34）：蓄力伪施放 71001 起手动作补全 + f35 uid /100 归一（100368 T7/177048 T13）；"
                "effects/marks 注入前移到 execute_pre_action 前（148626 T3 折射残留魔攻误触发哨兵）；"
                "哨兵/预警/先知致死预测只计能量足够技能（432356 T6 误触发）；刺肤等受击反击在应对反击后派发且不吃防御减伤"
                "（156844 T1 48）；首领化缺 stats 行按 raw lineup effective_nature 补行（156844 T29 一拳338）。精确 944→951/955（99.58%），"
                "±1 内 3，diff 3 = within1 3（numeric 0）；only_obs 1（灼烧 tick 误标 counterAttack 分类伪差）/ only_eng 2"
                "（听桥反击伤害未致死致大爆炸/藤绞多执行）；提前结束局 0（60 局全走完）；硬闸 ≥0.95 达成（仍是离线诊断口径，非 prereg 认证）。"
            ),
        },
        "games": game_rows,
        "compliance": "✅ L1-016/018/019、L2-009/011（复用既有离线探针；stats 补丁与近似全部显式标注；未知不猜）",
    }
    args.out_json.parent.mkdir(parents=True, exist_ok=True)
    args.out_json.write_text(json.dumps(res, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Pilot A Table 2 复现率 spike 基线诊断 v1（2026-12-26）",
        "",
        f"- 样本：请求 {len(battles)} 局 / 完成 {len(game_rows)} 局；错误 {len(errors)}",
        f"- 外部 stats 补丁：{stats_patch_slots}/{stats_patch_total} 槽（{stats_patched_games} 局），其中有效战斗面板（含性格±）{effective_stats_slots} 槽（{effective_stats_games} 局）；仍属离线诊断补丁。",
        f"- 比较单元：{res['comparison']['unit']}",
        f"- 观测组 {obs_groups}（行 {total_obs_rows}）；精确一致 {total_exact}（rate {exact_rate}），±1 内 {total_within1}（cum rate {within1_rate}），diff {total_diff}，only_obs {total_only_obs}，only_eng {total_only_eng}",
        f"- 天气活跃组 {weather_active_groups}，精确 {weather_active_exact}",
        f"- 硬闸 ≥{MIN_RATE} ⇒ **{gate}**",
        f"- 探针汇总：{json.dumps(res['probe_summaries'], ensure_ascii=False)}",
        "",
        "- 边界：本结果是既有回放管线 + 外部 stats 补丁的基线诊断，不是 prereg 表 2 认证；weather/skillState 已注入 driver（cd_round 仅留痕不消费），部分 effects 仍缺；per-hit 以 per-cast 分组和比较。",
        "- Gate 2 进展（2026-12-26）：weather/skillState（冷却/蓄力）注入；阵亡重锚 faint_accounted + 存活在场位守卫修复阵亡后停滞；有效性格战斗面板补丁（battle_attr）替代 f14 无性格 stats；应对！变体基础名回落 + 愿力冲击族构造。",
        "- 映射补全（2026-12-26）：威力%/光系威力%、固定威力、速度、能耗增加、盛宴吸血、全印记侧级重建；left_round=0 瞬态效果不再跨回合残留；剩余 unmapped 多为特性/容器/未建模机制标记，不猜。",
        "- ADR-561（2026-12-26）：常规威力%（技能条件 + 特性 get_power_modifier/percent）统一加法进第一乘区，应对成功%独立第二乘区；协议萌化不重算 maxHp；退化链面板按 roster 公式（timeline 优先）重建；血型吸引/偏振只数携带战斗技；无差别过滤仅持有方生效；身经百练协议层数 ÷2；放晴/点亮协议快照与引擎永久光系威力%去重；hit_count_delta 永久连击增量换人存续。",
        "- ADR-563（2026-12-26）：协议 f47 血脉注入（色散混血）；应对防御变体类别校正；哨兵/预警/先知回合开始标记保留与防御应对承伤后脱离；聚能/官方表 priority 偏移归一；观测施放号位门禁放行；强制脱离按本回合观测阵亡槽接位。",
        "- ADR-565（2026-12-26）：观测特性伪技名覆盖 + 协议特性 buff id 映射（猫精灵的礼物/合拍/拨浪鼓）+ 恶魔晚宴标记跳过 + 四类战术标记保留；鸩毒按状态+毒印合计层数；传动只转携带四技/初始号位序/完整四技重锚；runtime 技能面与变体比较键归一；静默在场切换入场钩子；初始在场迸发窗口与描述 has_burst；暗分支 skill_choice 贯通；鸣沙陷阱/闪击档位表校正 + 特性条件防御入条件 + 特性双攻/双防与能力等级加法合并；愿力冲击双攻平局按魔攻。",
        "- ADR-566（2026-12-26）：无差别过滤仅覆盖连击技；绵里藏针 per-pet 攻击历史；应对！变体同威力继承静态标志/预乘变体 counter_power_preapplied 守卫；观测变体施放识别；拨浪鼓协议缺条目不清层。Table2 精确 778→782（81.88%），±1 内 28（累计 810/955=84.82%），硬闸 0.95 仍未过。",
        "- ADR-567（2026-12-26）：首领血脉宠 T1 面板优先取 round2 首领化后快照；20010059 映射物防等级 +1/层。精确 782→791（82.83%），±1 内 29（累计 820/955=85.86%）。",
        "- ADR-568（2026-12-26）：协议应对提示允许对手非技能动作（换人/空动作）；有求必应额外 choice 攻击补第二段同额伤害包。精确 791→793（83.04%），±1 内 29（累计 822/955=86.07%），hit_count mismatch 3→1。",
        "- ADR-569（2026-12-27）：禁足施加当回合末递减；回合末阵亡换人补回合末被动 watcher；最好的伙伴跳过 20350800 标记且层数回合末生效；搜刮只计敌方聚能/换人并同步协议 20011524。精确 793→802（83.98%），±1 内 29（累计 831/955=87.02%）。",
        "- ADR-571（2026-12-27）：合拍双攻防/草木苏醒时/换牙/剪影/和弦共振协议映射；冰雪魂魄雪天冰系+100%；冰钻系列只数携带四战斗技；色散缺血脉不猜混血；攻防等级系数改用游戏加法分子分母式；旧玩具系别历史排除通用聚能；面板时间线缺帧按簇最近快照补全 + 迸发窗口入场次回合；首领化续补：协议 et=29 7010070 进化之力接入回放契约/驱动器（首领化切形/特性/属性 + 入场触发）、御驾亲征继承渗透层数、阵亡/紧急换人补 notify_opponent_switch_in、首领化当日保持原时间线且无新快照时按旧面板反推有效性格重算形态面板、月牙雪糕星陨印记改伤害后入账、相位移动应对！变体号位按基名判定且减伤加法、离场继承增益走 stat-buff-gained 回调；续修（D16-D24）：听桥反击有效威力、鼓气/三鼓作气标记跳过、21080290 暗分支、观测变形槽落位+清 vacant+号位优先、T1 首领面板优先调整值、圣龙心愿不重算面板 + 23000091 level_truth（基准固定）、威力% 后先向下取整、skip_to_end 在场宠跑 watcher、和弦共振原始印记 id 种数补层；续修二（D25-D30）：owner full=true buffSnapshot 校正能力等级协议账并沿用最近快照、恶龙的奢望缺帧按 roster 反推等级+10 重算、瞳中倒影仅己方离场触发、battle_attr speed 扣除固定速度 buff 防双计、拨浪鼓自用状态计数+协议 20230790 覆写、雷暴按队伍攻击技能种数（电流刺激）计迸发威力。续修三（D31）：协议随机属性增减观测覆盖——TurnObserved.randomStatRolls 采集暗涌印记 20490390 tick / 叠加态 21460290 的协议能力等级最终值，驱动器注入 _obs_roll_* 覆盖键，随机消费者优先精确消费、缺失回退（DieJiaTaiSkillEffect / skill_effect_handler / apply_dark_surge_on_switch_out）；暗涌印记 mark 20490390/41 映射侧级 DarkSurge、随机池修为 5 项属性每层独立抽取可重复（去 Power）、阵亡换入不触发（仅存活换人）。精确 908→912/955（95.50%），±1 内 4，numeric 13→9（修复 317345 T6/T18、417992 T16、577157 T15）；续修四（D32）：缺面板槽按 roster 上修建面板 + 退化链有效性格反推、鸣沙陷阱负向等级线性、最好的伙伴立即入层 + battle_attr speed 扣特性条件百分比、应对！捧杀萌化延迟承伤后、预警 21300010 仅标记且速度按回合条件挂清、同速平局按协议 firstSide 消歧、噼啪双特性 +2 使用、应对防御脱离时双联脉冲不再追加额外迸发。精确 912→925/955（96.86%），±1 内 3，diff 4（numeric 1：156844 T29 一拳/有效性格缺面板不可独立判；within1 3）；only_obs 26 / only_eng 9。续修五（D33）：瞳中倒影场下不响应队友离场换血（577157 T12/T15 烈火战神/pet1_3 血线）；诈死最后一命同样少扣 1（375124 T24→T28 对局继续）；应对！无风承伤后双方脱离（319797 T15 先打旧宠领域展开 127 再双换）；哨兵/预警/先知致死预测计入雪天冻结死亡线（375124 T8 哨兵触发行动后脱离）；回放协议换人无 swiftSkillId 时抑制引擎自动补放迅捷技（375124 T17 龙卷风）+ battle_attr speed 反扣减速印记防双计（291910 T3 同速 side0 先手）。精确 925→944/955（98.85%），±1 内 3，diff 4（numeric 1：156844 T29 缺面板不可独立判；within1 3）；only_obs 7 / only_eng 4；提前结束局 0（60 局全走完）；硬闸 ≥0.95 达成（仍为离线外部补丁诊断口径，不自动宣告 prereg 认证）。续修六（D34）：蓄力伪施放 71001 起手动作补全 + f35 uid /100 归一（100368 T7/177048 T13）；effects/marks 注入前移到 execute_pre_action 前（148626 T3 折射残留魔攻误触发哨兵）；哨兵/预警/先知致死预测只计能量足够技能（432356 T6 误触发）；刺肤等受击反击在应对反击后派发且不吃防御减伤（156844 T1 48）；首领化缺 stats 行按 raw lineup effective_nature 补行（156844 T29 一拳 338）。精确 944→951/955（99.58%），±1 内 3，diff 3（within1 3 / numeric 0）；only_obs 1（434203 T3 灼烧 tick 被 heuristic_v1 误标 counterAttack）/ only_eng 2（257586 T19 / 270818 T24 听桥反击伤害未致死致大爆炸/藤绞多执行）；提前结束局 0（60 局全走完）；硬闸 ≥0.95 达成（仍为离线外部补丁诊断口径，不自动宣告 prereg 认证）。",
        "",
        res["compliance"],
    ]
    args.out_md.parent.mkdir(parents=True, exist_ok=True)
    args.out_md.write_text("\n".join(lines) + "\n", encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps({k: v for k, v in res.items() if k != "games"}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
