# -*- coding: utf-8 -*-
"""Pilot A Table 2 剩余差异只读归因（v1）。

目的：在 Table 2 per-cast 基线 42.22%（380/900）之后，**不猜、不补映射**，先把
`only_observed` / `only_engine` / `diff` 与 `fallback_actions` 按可复核的机械规则分桶，
定位下一步最值得修的结构问题。

设计：
- 复用 `pilot_a_table2_spike.py` 的缓存链路（facts_probe → engine_replay_probe →
  有效面板/特性补丁 → bundle_replay_probe），但把每局中间产物落盘到 `--cache-dir`
  （默认仓库外 `_loy_teardown/_table2_triage_cache`），归因阶段不再重跑探针；
- 比较键与分母与 spike 完全一致（per-cast `(turn, attacker_cluster, skill_id,
  defender_cluster)`，仅 `mainSkill/counterAttack/starfallExplosion`）；
- 归因只做只读统计 + 例子抽取，不改引擎/契约/阈值；分类规则显式输出在 JSON/MD。

用法：
    python tools/ml/pilot_a_table2_triage.py --build
    python tools/ml/pilot_a_table2_triage.py --analyze
    python tools/ml/pilot_a_table2_triage.py --build --analyze --limit 60
"""

from __future__ import annotations

import argparse
import collections
import json
import sys
from pathlib import Path

import pilot_a_table2_spike as spike


DEFAULT_CACHE = Path("D:/VscodeWorkspace/_loy_teardown/_table2_triage_cache")
OUT_JSON = spike.ROOT / "docs/evals/lineup/damage_attribution_pilot_a_table2_triage_v1.json"
OUT_MD = spike.ROOT / "docs/evals/lineup/damage_attribution_pilot_a_table2_triage_v1.md"
COMPARE_ORIGINS = spike.COMPARE_ORIGINS
LOG_HINTS = {
    "actor_fainted": ("已阵亡", "阵亡", "无法行动"),
    "immune_or_blocked": ("免疫", "守住", "未命中", "挡下", "无效"),
    "energy_or_cd": ("能量不足", "冷却", "无法使用"),
    "skip_phase": ("跳过", "跳过技能阶段"),
}


def exe_or_path(p: Path) -> Path:
    return spike.exe(p)


def load_observed_battles(events_path: Path, battles: set[str] | None = None):
    """一次扫事件文件，抽取每局 damage/weather/cast/switch 与最大回合。

    每局返回 dict:
      damage: 全部 damage 行（含 dualViewSupplement，归因时区分）
      weather: 天气行
      casts: et=1 cast 行
      switches: et=13 switch 行
      max_turn: 该局所有事件最大 turn
      event_counts: kind 计数
    """
    out: dict[str, dict] = collections.defaultdict(
        lambda: {
            "damage": [],
            "weather": [],
            "casts": [],
            "switches": [],
            "max_turn": 0,
            "event_counts": collections.Counter(),
        }
    )
    with events_path.open(encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            x = json.loads(line)
            b = str(x.get("session") or x.get("battle_key") or "")
            if not b or (battles is not None and b not in battles):
                continue
            row = out[b]
            kind = x.get("kind")
            row["event_counts"][kind] += 1
            try:
                t = int(x.get("turn") or 0)
                if t > row["max_turn"]:
                    row["max_turn"] = t
            except Exception:
                pass
            if kind == "damage":
                row["damage"].append(x)
            elif kind == "weather":
                row["weather"].append(x)
            elif kind == "cast":
                row["casts"].append(x)
            elif kind == "switch":
                row["switches"].append(x)
    return out


def load_stats_variability(path: Path, battles: set[str]) -> dict[str, set[int]]:
    """每局哪些簇的 battle_attr[1:7] 在决策快照间发生过变化（萌化/形态/面板变动）。

    当前 spike 的外部有效面板补丁按「最后一行」覆盖整局；若同一簇出现过多个
    面板（如化蝶 化茧 触发萌化退化），早期回合会错用末态面板。这里只做只读标记，
    用于 diff 归因（不改变既有补丁口径）。
    """
    seen: dict[str, dict[int, set[tuple]]] = collections.defaultdict(
        lambda: collections.defaultdict(set)
    )
    if not path.is_file():
        return {}
    with path.open(encoding="utf-8") as f:
        for line in f:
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
                        ba = pet.get("battle_attr") or []
                        if cl is None or not isinstance(ba, list) or len(ba) < 7 or ba[2] <= 0:
                            continue
                        try:
                            seen[b][int(cl)].add(tuple(int(v) for v in ba[1:7]))
                        except Exception:
                            pass
    return {b: {cl for cl, vals in d.items() if len(vals) > 1} for b, d in seen.items()}


def batch_battles(events_path: Path, limit: int = 0) -> list[str]:
    seen: list[str] = []
    seen_set: set[str] = set()
    with events_path.open(encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            x = json.loads(line)
            if x.get("kind") != "damage" or x.get("dualViewSupplement"):
                continue
            b = str(x.get("session") or x.get("battle_key") or "")
            if b and b not in seen_set:
                seen_set.add(b)
                seen.append(b)
    seen.sort()
    return seen[:limit] if limit > 0 else seen


def build_cache(args) -> None:
    cache_dir: Path = args.cache_dir
    cache_dir.mkdir(parents=True, exist_ok=True)
    idx = json.loads(spike.RAW_INDEX.read_text(encoding="utf-8"))
    game_index = idx["game_index"]
    raw_root = Path(idx["raw_root"])
    roster_map = spike.load_rosters(args.rosters)
    pet_traits = spike.load_pet_traits()
    leader_forms = spike.load_leader_forms()
    evo_events_by_battle = collections.defaultdict(list)
    for line in args.events.open(encoding="utf-8"):
        if "7010070" not in line:
            continue
        x = json.loads(line)
        if x.get("et") == 29 and str(x.get("skill")) == "7010070":
            b = str(x.get("session") or x.get("battle_key") or "")
            if b:
                try:
                    evo_events_by_battle[b].append(
                        (int(x.get("turn") or 0), int(x.get("actorSlot") or 0))
                    )
                except Exception:
                    pass
    battles = batch_battles(args.events, args.limit)
    observed_all = load_observed_battles(args.events, set(battles))
    stat_stage_snaps = spike.load_owner_stat_stage_snapshots(args.events, set(battles))
    random_stat_rolls = spike.load_random_stat_rolls(args.events, set(battles))
    first_cast_clusters = spike.load_first_cast_cluster_by_turn(args.events, set(battles))
    effective_stats = spike.load_effective_stats(set(battles), args.decisions)
    effective_timeline = spike.load_effective_stats_timeline(set(battles), args.decisions)
    print(f"battles={len(battles)}", file=sys.stderr)
    for i, b in enumerate(battles):
        out_bundle = cache_dir / f"{b}.bundle.json"
        out_bp = cache_dir / f"{b}.bp.json"
        out_obs = cache_dir / f"{b}.obs.json"
        out_meta = cache_dir / f"{b}.meta.json"
        if not args.force and out_bundle.is_file() and out_bp.is_file() and out_obs.is_file() and out_meta.is_file():
            continue
        try:
            ent = game_index.get(b)
            if not ent:
                raise RuntimeError("not in raw index")
            views = {str(e.get("view")): e for e in ent.get("entries", [])}
            v0 = views.get("0") or views.get("v0")
            if not v0 or not v0.get("path"):
                raise RuntimeError("no v0 raw view")
            view_dir = raw_root / str(v0["path"])
            facts = spike.run_json(
                exe_or_path(spike.FACTS_PROBE),
                {"mode": "corpus", "path": str(view_dir)},
                timeout=120,
            )
            engine_out = cache_dir / f"{b}.engine_bundle.json"
            ep = spike.run_json(
                exe_or_path(spike.ENGINE_PROBE),
                {
                    "mode": "corpus",
                    "path": str(view_dir),
                    "facts": json.dumps(facts["facts"], ensure_ascii=False),
                    "bundle_out": str(engine_out),
                    "anchor": "each_turn",
                },
                timeout=180,
            )
            if not engine_out.is_file():
                raise RuntimeError("bundle not written")
            bundle = json.loads(engine_out.read_text(encoding="utf-8"))
            patched, total_slots, trait_patched, effective_used = spike.patch_bundle_stats(
                bundle, roster_map.get(b, {}), pet_traits, effective_stats.get(b)
            )
            evo_b = evo_events_by_battle.get(b, [])
            base_tl = effective_timeline.get(b, {})
            adj_tl = spike.adjust_timeline_for_leader_transform(
                base_tl, evo_b, roster_map.get(b, {}), leader_forms
            )
            spike.patch_bundle_stats_timeline(bundle, adj_tl, base_tl, roster_map.get(b, {}))
            spike.patch_bundle_devolution_stats(
                bundle, effective_timeline.get(b, {}), roster_map.get(b, {})
            )
            spike.patch_leader_transform(
                bundle, evo_b, roster_map.get(b, {}), leader_forms
            )
            spike.patch_bundle_leader_stats_row(
                bundle, evo_b, roster_map.get(b, {}), leader_forms, view_dir
            )
            spike.patch_bundle_stat_stage_authority(
                bundle, stat_stage_snaps.get(b, {})
            )
            spike.patch_bundle_random_stat_rolls(bundle, random_stat_rolls.get(b, {}))
            spike.patch_bundle_first_side(bundle, first_cast_clusters.get(b, {}))
            pseudo_charge = [
                (int(x.get("turn") or 0), int(x.get("actorSlot")))
                for x in (observed_all.get(b, {}).get("casts") or [])
                if str(x.get("skill")) in ("71001", "7100100")
                and x.get("actorSlot") is not None
            ]
            spike.patch_bundle_charge_pseudo_actions(bundle, pseudo_charge)
            out_bundle.write_text(json.dumps(bundle, ensure_ascii=False), encoding="utf-8")
            bp = spike.run_json(
                exe_or_path(spike.BUNDLE_PROBE),
                {"bundle": str(out_bundle), "anchor": "each_turn", "watch_status": True},
                timeout=180,
            )
            out_bp.write_text(json.dumps(bp, ensure_ascii=False), encoding="utf-8")
            obs = observed_all.get(b, {})
            out_obs.write_text(
                json.dumps(
                    {
                        "battle": b,
                        "damage": obs.get("damage", []),
                        "weather": obs.get("weather", []),
                        "casts": obs.get("casts", []),
                        "switches": obs.get("switches", []),
                        "max_turn": obs.get("max_turn", 0),
                        "event_counts": dict(obs.get("event_counts", {})),
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            meta = {
                "battle": b,
                "stats_patched_slots": patched,
                "stats_total_slots": total_slots,
                "traits_patched_slots": trait_patched,
                "effective_stats_slots": effective_used,
                "effective_clusters": sorted(int(k) for k in (effective_stats.get(b) or {}).keys()),
                "ep": {
                    k: ep.get(k)
                    for k in (
                        "fallback_actions",
                        "skill_missing",
                        "turns_compared",
                        "full_match",
                        "unknown_actor",
                    )
                    if k in ep
                },
            }
            out_meta.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
            print(f"[{i+1}/{len(battles)}] {b} patched={patched} eff={effective_used}", file=sys.stderr)
        except Exception as e:  # noqa: BLE001
            print(f"[{i+1}/{len(battles)}] {b} ERROR {e}", file=sys.stderr)


def parse_skill_id(v):
    if isinstance(v, str) and v.startswith("skill_"):
        try:
            return int(v[6:])
        except Exception:
            return None
    if isinstance(v, int):
        return v
    return None


def build_slot_map(bundle: dict):
    slot_cluster: dict[tuple[int, int], int] = {}
    cluster_slot: dict[int, tuple[int, int]] = {}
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
            slot_i = int(slot) if isinstance(slot, int) else idx_p
            slot_cluster[(si, slot_i)] = cl_i
            cluster_slot[cl_i] = (si, slot_i)
    return slot_cluster, cluster_slot


def eng_cluster(pid, slot_cluster):
    parsed = spike.parse_pet_id(pid)
    if not parsed:
        return None
    return slot_cluster.get(parsed)


def turn_action_map(bundle: dict) -> dict[int, list]:
    out: dict[int, list] = {}
    for t in bundle.get("turns") or []:
        try:
            out[int(t.get("turn"))] = t.get("actions") or []
        except Exception:
            pass
    return out


def action_desc(act) -> dict:
    if not isinstance(act, dict):
        return {"kind": None, "source": None, "skillId": None, "actorSlot": None, "toSlot": None}
    return {
        "kind": act.get("kind"),
        "source": act.get("source"),
        "skillId": act.get("skillId"),
        "skillName": act.get("skillName"),
        "actorSlot": act.get("actorSlot"),
        "toSlot": act.get("toSlot"),
        "counterVariant": act.get("counterVariant"),
    }


def classify_logs(log_lines: list[str]) -> str | None:
    joined = "\n".join(log_lines or [])
    for label, hints in LOG_HINTS.items():
        if any(h in joined for h in hints):
            return label
    return None


def analyze(args, collect_groups: bool = False) -> dict:
    cache_dir: Path = args.cache_dir
    battles = batch_battles(args.events, args.limit)
    total_obs_groups = total_exact = total_within1 = total_diff = 0
    total_only_obs = total_only_eng = 0
    bucket_obs = collections.Counter()
    bucket_eng = collections.Counter()
    bucket_diff = collections.Counter()
    examples_obs: dict[str, list] = collections.defaultdict(list)
    examples_eng: dict[str, list] = collections.defaultdict(list)
    examples_diff: dict[str, list] = collections.defaultdict(list)
    fallback_buckets = collections.Counter()
    fallback_examples: dict[str, list] = collections.defaultdict(list)
    fallback_engine_damage_turns = collections.Counter()
    fallback_outcome = collections.Counter()
    diff_tags = collections.Counter()
    multi_cast_side_turns = 0
    multi_cast_groups = collections.Counter()
    multi_cast_residual = collections.Counter()
    early_end_games = []
    game_rows = []
    missing_cache = []
    on_field_compare = collections.Counter()
    on_field_examples: list = []
    fallback_obs_context = collections.Counter()
    fallback_obs_examples: dict[str, list] = collections.defaultdict(list)
    diff_stats_variable = collections.Counter()
    target_ctx = collections.Counter()
    target_ctx_examples: dict[str, list] = collections.defaultdict(list)
    wish_origin_counter = collections.Counter()
    wish_groups: set[tuple] = set()
    var_stats = load_stats_variability(args.decisions, set(battles))
    # ADR-569 批1：collect_groups=True 时逐组收集（含 exact），供漂移账单聚合；
    # 关闭时零开销、输出与既有 triage 完全一致。
    group_details: dict[str, list] = {}

    for b in battles:
        bundle_path = cache_dir / f"{b}.bundle.json"
        bp_path = cache_dir / f"{b}.bp.json"
        obs_path = cache_dir / f"{b}.obs.json"
        meta_path = cache_dir / f"{b}.meta.json"
        if not (bundle_path.is_file() and bp_path.is_file() and obs_path.is_file()):
            missing_cache.append(b)
            continue
        bundle = json.loads(bundle_path.read_text(encoding="utf-8"))
        bp = json.loads(bp_path.read_text(encoding="utf-8"))
        obsdoc = json.loads(obs_path.read_text(encoding="utf-8"))
        meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.is_file() else {}
        slot_cluster, cluster_slot = build_slot_map(bundle)
        actions_by_turn = turn_action_map(bundle)

        # bundle turns + observed actions (Gate 1 cast/switch)
        obs_casts_by_turn_side = collections.defaultdict(list)
        obs_cast_turn_actor = collections.defaultdict(list)
        for c in obsdoc.get("casts", []):
            cl = c.get("actorSlot")
            try:
                sk = int(c.get("skill") or 0)
            except Exception:
                sk = 0
            # 特性/效果触发行（6 位 trait id）不是玩家技能动作；动作期望只认真实技能 cast。
            if sk < 1_000_000:
                continue
            if cl is None:
                continue
            try:
                cl_i = int(cl)
            except Exception:
                continue
            cs = cluster_slot.get(cl_i)
            if not cs:
                continue
            side = cs[0]
            obs_casts_by_turn_side[(int(c.get("turn") or 0), side)].append(c)
            obs_cast_turn_actor[(int(c.get("turn") or 0), cl_i)].append(c)
        obs_switch_by_turn_side = collections.defaultdict(list)
        obs_switch_events: list[tuple] = []
        for s in obsdoc.get("switches", []):
            to = s.get("to")
            if to is None:
                continue
            try:
                cl_i = int(to)
            except Exception:
                continue
            cs = cluster_slot.get(cl_i)
            if cs:
                obs_switch_by_turn_side[(int(s.get("turn") or 0), cs[0])].append(s)
            try:
                fr_i = int(s.get("from")) if s.get("from") is not None else None
            except Exception:
                fr_i = None
            cs2 = cluster_slot.get(fr_i) if fr_i is not None else None
            if cs or cs2:
                side = (cs or cs2)[0]
                obs_switch_events.append(
                    (int(s.get("turn") or 0), side, fr_i, cl_i, bool(s.get("isCmd")))
                )
        for (turn, side), lst in obs_casts_by_turn_side.items():
            if len(lst) > 1:
                multi_cast_side_turns += 1
                multi_cast_groups[f"turn{turn}:side{side}:casts{len(lst)}"] += 1

        # engine events/groups
        eng = collections.defaultdict(int)
        eng_events = collections.defaultdict(list)
        eng_dmg_by_turn_actor = collections.defaultdict(list)  # (turn, actor_cluster) -> events
        eng_dmg_by_turn_actor_skill = collections.defaultdict(list)
        eng_damage_by_turn_side = collections.defaultdict(int)
        eng_faints_by_turn_actor = collections.defaultdict(list)  # (turn, cluster) -> [pet_id]
        engine_turns_seen: set[int] = set()
        eng_turns: set[int] = set()
        engine_max_turn = 0
        engine_end_line = ""
        for ld in bp.get("logs") or []:
            for line in ld.get("lines") or []:
                if "判负" in line:
                    engine_end_line = f"T{ld.get('turn')}: {line.strip()}"
        for turn_doc in bp.get("events") or []:
            turn = int(turn_doc.get("turn") or 0)
            evs = turn_doc.get("events") or []
            engine_turns_seen.add(turn)
            if evs:
                eng_turns.add(turn)
                engine_max_turn = max(engine_max_turn, turn)
            for e in evs:
                if e.get("kind") == "faint":
                    fcl = eng_cluster(e.get("pet_id"), slot_cluster)
                    if fcl is not None:
                        eng_faints_by_turn_actor[(turn, fcl)].append(e.get("pet_id"))
                if e.get("kind") != "damage":
                    continue
                acl = eng_cluster(e.get("attacker_id"), slot_cluster)
                dcl = eng_cluster(e.get("defender_id"), slot_cluster)
                sid = spike.normalize_skill_key(parse_skill_id(e.get("skill_id")))
                dmg = e.get("damage")
                der = e.get("derivation") or {}
                formula = der.get("formula") if isinstance(der, dict) else None
                fd = formula.get("damage") if isinstance(formula, dict) else None
                hc = e.get("hit_count")
                if isinstance(fd, (int, float)) and fd > 0 and isinstance(hc, (int, float)) and hc >= 1:
                    cmp_dmg = int(round(fd)) * int(hc)
                else:
                    cmp_dmg = int(dmg) if isinstance(dmg, (int, float)) else 0
                ev = {
                    "turn": turn,
                    "attacker_cluster": acl,
                    "defender_cluster": dcl,
                    "skill_id": sid,
                    "skill_name": e.get("skill_name"),
                    "damage": dmg,
                    "compare_damage": cmp_dmg,
                    "hit_count": hc,
                    "derivation": der,
                    "is_counter_success": e.get("is_counter_success"),
                    "phase": e.get("phase"),
                }
                if acl is not None:
                    eng_dmg_by_turn_actor[(turn, acl)].append(ev)
                    if sid is not None:
                        eng_dmg_by_turn_actor_skill[(turn, acl, sid)].append(ev)
                if not isinstance(dmg, (int, float)) or dmg <= 0:
                    continue
                pid = spike.parse_pet_id(e.get("attacker_id"))
                if pid and pid[0] in (0, 1):
                    eng_damage_by_turn_side[(turn, pid[0])] += 1
                key = (turn, acl, sid, dcl)
                eng[key] += cmp_dmg
                eng_events[key].append(ev)

        # observed groups
        obs = collections.defaultdict(int)
        obs_rows = collections.Counter()
        obs_row_detail = collections.defaultdict(list)
        obs_all_keys_any_origin = collections.defaultdict(int)
        max_obs_turn = int(obsdoc.get("max_turn") or 0)
        obs_damage_turns = set()
        obs_all_rows: list[dict] = []
        obs_rows_by_turn_actor_skill = collections.defaultdict(list)
        side_cluster_sets: dict[int, set[int]] = {0: set(), 1: set()}
        for (side_i, _slot_i), cl_i in slot_cluster.items():
            side_cluster_sets[side_i].add(cl_i)
        for x in obsdoc.get("damage", []):
            if x.get("dualViewSupplement"):
                continue
            turn = int(x.get("turn") or 0)
            obs_damage_turns.add(turn)
            origin = x.get("damageOrigin")
            key = (
                turn,
                x.get("actorSlot"),
                spike.compare_skill_key(x.get("skill"), origin),
                x.get("target"),
            )
            dmg = x.get("damage")
            try:
                sk_i = int(x.get("skill") or 0)
            except Exception:
                sk_i = 0
            if 7_700_000 <= sk_i <= 7_700_199:
                wish_origin_counter[origin] += 1
                wish_groups.add((b, turn, x.get("actorSlot"), x.get("skill"), x.get("target")))
            obs_all_rows.append(
                {
                    "turn": turn,
                    "actor": x.get("actorSlot"),
                    "skill": x.get("skill"),
                    "target": x.get("target"),
                    "damage": dmg,
                    "hpAfter": x.get("hpAfter"),
                    "origin": origin,
                }
            )
            obs_rows_by_turn_actor_skill[
                (turn, x.get("actorSlot"), spike.normalize_skill_key(x.get("skill")))
            ].append(
                {
                    "target": x.get("target"),
                    "damage": dmg,
                    "hpAfter": x.get("hpAfter"),
                    "origin": origin,
                    "damageOrigins": origin in COMPARE_ORIGINS,
                }
            )
            if isinstance(dmg, (int, float)) and dmg > 0:
                obs_all_keys_any_origin[key] += int(dmg)
            if origin not in COMPARE_ORIGINS:
                continue
            if not isinstance(dmg, (int, float)) or dmg <= 0:
                continue
            obs[key] += int(dmg)
            obs_rows[key] += 1
            obs_row_detail[key].append(
                {
                    "damage": dmg,
                    "hpAfter": x.get("hpAfter"),
                    "hpChange": x.get("hpChange"),
                    "overflow": x.get("overflow"),
                    "seq": x.get("seq"),
                    "castGroupKey": x.get("castGroupKey"),
                }
            )

        # 天气活跃时间线（与 spike 同口径：仅非 dualViewSupplement 行）
        w_events = sorted(
            [
                (int(w.get("turn") or 0), w.get("weatherKey"))
                for w in obsdoc.get("weather", [])
                if not w.get("dualViewSupplement")
            ],
            key=lambda t: t[0],
        )
        weather_active_by_turn: dict[int, bool] = {}
        cur_w = False
        for turn in range(1, 40):
            for wt, wk in w_events:
                if wt <= turn:
                    cur_w = wk not in (None, "none")
            weather_active_by_turn[turn] = cur_w

        # 观测 on_field 与「实际施放者槽」对照（驱动锚定 / 换人承接的直接输入）
        turn_by_num = {}
        for td in bundle.get("turns") or []:
            try:
                turn_by_num[int(td.get("turn"))] = td
            except Exception:
                pass
        effect_names = bundle.get("effectNames") or {}
        local_groups: list = []

        def _unmapped_at(turn_i: int, clusters) -> list:
            # 该回合这些簇 effectsBeforeTurn 里「bundle 无名」的效果 id——哨兵账本的
            # 现场未映射代理（逐局权威未映射账 = bp.unmapped_effect_ids，Rust 回执）。
            td = turn_by_num.get(turn_i) or {}
            ef = (td.get("observed") or {}).get("effectsBeforeTurn") or {}
            ids = set()
            for cl in clusters:
                for eid in (ef.get(str(cl)) or {}):
                    if not (effect_names.get(str(eid)) or effect_names.get(eid)):
                        ids.add(str(eid))
            return sorted(ids)
        for td in bundle.get("turns") or []:
            try:
                t_i = int(td.get("turn"))
            except Exception:
                continue
            o = td.get("observed") or {}
            acts = td.get("actions") or []
            for side_i, key_of in ((0, "myOnField"), (1, "enemyOnField")):
                a = acts[side_i] if side_i < len(acts) else None
                if not isinstance(a, dict) or a.get("kind") != "cast" or a.get("source") != "observed":
                    continue
                actor_slot = a.get("actorSlot")
                if actor_slot is None:
                    continue
                of = o.get(key_of)
                if of is None:
                    on_field_compare[(side_i, "none")] += 1
                    if len(on_field_examples) < 15:
                        on_field_examples.append(
                            {"battle": b, "turn": t_i, "side": side_i, "case": "none",
                             "obs_on_field": of, "action_actor_slot": actor_slot}
                        )
                elif int(of) == int(actor_slot):
                    on_field_compare[(side_i, "ok")] += 1
                else:
                    on_field_compare[(side_i, "wrong")] += 1
                    if len(on_field_examples) < 15:
                        on_field_examples.append(
                            {"battle": b, "turn": t_i, "side": side_i, "case": "wrong",
                             "obs_on_field": of, "action_actor_slot": actor_slot}
                        )

        # fallback action attribution on all bundle turns
        for turn, acts in actions_by_turn.items():
            if not isinstance(acts, list):
                continue
            for side in range(min(2, len(acts))):
                act = acts[side]
                if not isinstance(act, dict) or act.get("source") != "fallback":
                    continue
                casts = obs_casts_by_turn_side.get((turn, side), [])
                switches = obs_switch_by_turn_side.get((turn, side), [])
                if casts:
                    cat = "obs_cast_present_but_fallback"
                elif switches:
                    cat = "obs_switch_present_but_fallback"
                else:
                    cat = "no_obs_action_side_turn"
                fallback_buckets[cat] += 1
                has_eng_dmg = eng_damage_by_turn_side.get((turn, side), 0) > 0
                fallback_engine_damage_turns[cat] += 1 if has_eng_dmg else 0
                side_cls = side_cluster_sets.get(side, set())
                td = turn_by_num.get(turn) or {}
                obs_deaths_side = [
                    d for d in (td.get("observed") or {}).get("deaths", [])
                    if isinstance(d, dict) and d.get("side") == side
                ]
                side_dmg_rows = [
                    r for r in obs_all_rows
                    if r["turn"] == turn and r["target"] in side_cls
                ]
                if obs_deaths_side or any(
                    (r.get("hpAfter") == 0 and isinstance(r.get("damage"), (int, float)) and r["damage"] > 0)
                    for r in side_dmg_rows
                ):
                    ctx = "side_pet_died_this_turn"
                elif side_dmg_rows:
                    ctx = "side_pet_damaged_this_turn"
                else:
                    ctx = "no_observed_side_damage_this_turn"
                fallback_obs_context[ctx] += 1
                if len(fallback_obs_examples[ctx]) < 12:
                    fallback_obs_examples[ctx].append(
                        {
                            "battle": b,
                            "turn": turn,
                            "side": side,
                            "action": action_desc(act),
                            "engine_damage_from_side": eng_damage_by_turn_side.get((turn, side), 0),
                            "obs_deaths_side": obs_deaths_side,
                            "side_dmg_rows": side_dmg_rows[:3],
                        }
                    )
                if len(fallback_examples[cat]) < 12:
                    fallback_examples[cat].append(
                        {
                            "battle": b,
                            "turn": turn,
                            "side": side,
                            "action": action_desc(act),
                            "engine_damage_from_side": eng_damage_by_turn_side.get((turn, side), 0),
                            "obs_context": ctx,
                            "obs_casts": [
                                {"skill": c.get("skill"), "actorSlot": c.get("actorSlot")}
                                for c in casts
                            ],
                            "obs_switches": [
                                {"from": s.get("from"), "to": s.get("to")} for s in switches
                            ],
                        }
                    )

        # classify residual keys
        exact = within1 = diff = only_obs = only_eng = 0
        local_obs = collections.Counter()
        local_eng = collections.Counter()
        local_diff = collections.Counter()
        # 本局「曾观测 hp=0 / 进入 deaths，但之后回合 hp>0」的槽（不朽复活 / 化茧免疫回血）
        died_at: set[tuple] = set()
        revived_slots: set[tuple] = set()
        for td in bundle.get("turns") or []:
            o = td.get("observed") or {}
            for d in o.get("deaths", []) or []:
                if isinstance(d, dict):
                    died_at.add((d.get("side"), d.get("slot")))
            for h in o.get("hp", []) or []:
                if isinstance(h, dict) and (h.get("side"), h.get("slot")) in died_at and (h.get("hp") or 0) > 0:
                    revived_slots.add((h.get("side"), h.get("slot")))
        eff_set = set(meta.get("effective_clusters") or [])
        # 本轮开始时已被引擎/观测阵亡标记的簇（用于区分「action 对齐但引擎认为演员已死」）
        obs_death_clusters_by_turn: dict[int, set[int]] = collections.defaultdict(set)
        for td in bundle.get("turns") or []:
            try:
                ti = int(td.get("turn"))
            except Exception:
                continue
            for d in (td.get("observed") or {}).get("deaths", []) or []:
                if isinstance(d, dict):
                    cl = slot_cluster.get((d.get("side"), d.get("slot")))
                    if cl is not None:
                        obs_death_clusters_by_turn[ti].add(cl)
        eng_faint_clusters_by_turn: dict[int, set[int]] = collections.defaultdict(set)
        for (ft, fc) in eng_faints_by_turn_actor.keys():
            eng_faint_clusters_by_turn[ft].add(fc)
        dead_before_turn: dict[int, set[int]] = {}
        cum_dead: set[int] = set()
        all_turns_seen = sorted(eng_turns | set(obs_death_clusters_by_turn.keys()) | {1})
        max_t_all = max(all_turns_seen) if all_turns_seen else 1
        for ti in range(1, max_t_all + 2):
            dead_before_turn[ti] = set(cum_dead)
            cum_dead |= obs_death_clusters_by_turn.get(ti, set())
            cum_dead |= eng_faint_clusters_by_turn.get(ti, set())
        for k in set(eng) | set(obs):
            turn, actor_cl, sid, def_cl = k
            in_e, in_o = k in eng, k in obs
            cs = cluster_slot.get(actor_cl)
            side = cs[0] if cs else None
            slot = cs[1] if cs else None
            acts = actions_by_turn.get(turn) or []
            act = acts[side] if side is not None and side < len(acts) else None
            ad = action_desc(act)
            is_fallback_action = isinstance(act, dict) and act.get("source") == "fallback"
            if in_e and in_o:
                if is_fallback_action:
                    fallback_outcome["matched"] += 1
                if eng[k] == obs[k]:
                    exact += 1
                    if collect_groups:
                        # exact 组也带 formula/engine/observed/hit_count——批3 反解器
                        # 要求精确组进比例交集（候选不得打坏精确组）；漏带 = 假候选。
                        ev0x = (eng_events.get(k) or [{}])[0]
                        formula_x = (ev0x.get("derivation") or {}).get("formula") or {}
                        tags_x = []
                        if weather_active_by_turn.get(turn, False):
                            tags_x.append("weather_active")
                        if any(e.get("is_counter_success") for e in eng_events.get(k, [])):
                            tags_x.append("counter_success")
                        local_groups.append({
                            "kind": "exact", "turn": turn, "actor": actor_cl,
                            "skill_key": sid, "defender": def_cl,
                            "engine": eng[k], "observed": obs[k],
                            "skill_name": ev0x.get("skill_name"),
                            "hit_count": sum(int(e.get("hit_count") or 1) for e in eng_events.get(k, [])),
                            "formula": {
                                kk: formula_x.get(kk)
                                for kk in ("rawDamage", "effectivePower", "basePowerZone",
                                           "attackValue", "defenseValue", "levelCoefficient")
                            },
                            "tags": tags_x,
                            "unmapped_present": _unmapped_at(turn, [actor_cl, def_cl]),
                        })
                else:
                    diff += 1
                    e_hits_all = sum(int(e.get("hit_count") or 1) for e in eng_events.get(k, []))
                    o_hits_all = obs_rows[k]
                    if abs(eng[k] - obs[k]) <= 1:
                        within1 += 1
                        cat = "within1_rounding"
                    elif e_hits_all != o_hits_all:
                        cat = "hit_count_mismatch"
                    else:
                        cat = "numeric_diff"
                    bucket_diff[cat] += 1
                    local_diff[cat] += 1
                    tags = []
                    if is_fallback_action:
                        tags.append("action_fallback")
                    if actor_cl not in eff_set or def_cl not in eff_set:
                        tags.append("stats_roster_fallback")
                    if actor_cl in var_stats.get(b, set()) or def_cl in var_stats.get(b, set()):
                        tags.append("stats_variable_battle_attr")
                        diff_stats_variable["involved"] += 1
                    if weather_active_by_turn.get(turn, False):
                        tags.append("weather_active")
                    if any(e.get("is_counter_success") for e in eng_events.get(k, [])):
                        tags.append("counter_success")
                    for tg in tags:
                        diff_tags[tg] += 1
                    if len(examples_diff[cat]) < 15:
                        examples_diff[cat].append(
                            {
                                "battle": b,
                                "turn": turn,
                                "actor": actor_cl,
                                "skill": sid,
                                "defender": def_cl,
                                "engine": eng[k],
                                "observed": obs[k],
                                "ratio": round(eng[k] / obs[k], 3) if obs[k] else None,
                                "obs_rows": obs_rows[k],
                                "engine_hits": e_hits_all,
                                "tags": tags,
                                "action": ad,
                                "engine_events": [
                                    {
                                        "damage": e.get("damage"),
                                        "compare": e.get("compare_damage"),
                                        "hit_count": e.get("hit_count"),
                                        "counter": e.get("is_counter_success"),
                                        "phase": e.get("phase"),
                                    }
                                    for e in eng_events.get(k, [])[:2]
                                ],
                            }
                        )
                    if collect_groups:
                        ev0 = (eng_events.get(k) or [{}])[0]
                        formula0 = (ev0.get("derivation") or {}).get("formula") or {}
                        local_groups.append({
                            "kind": "diff", "within1": abs(eng[k] - obs[k]) <= 1,
                            "turn": turn, "actor": actor_cl, "skill_key": sid,
                            "defender": def_cl, "engine": eng[k], "observed": obs[k],
                            "skill_name": ev0.get("skill_name"),
                            "hit_count": sum(int(e.get("hit_count") or 1) for e in eng_events.get(k, [])),
                            "formula": {
                                kk: formula0.get(kk)
                                for kk in ("rawDamage", "effectivePower", "basePowerZone",
                                           "attackValue", "defenseValue", "levelCoefficient")
                            },
                            "tags": list(tags),
                            "unmapped_present": _unmapped_at(turn, [actor_cl, def_cl]),
                        })
                continue

            same_turn_actor_events = eng_dmg_by_turn_actor.get((turn, actor_cl), [])
            same_skill_events = eng_dmg_by_turn_actor_skill.get((turn, actor_cl, sid), [])
            obs_side_casts = obs_casts_by_turn_side.get((turn, side), []) if side is not None else []
            multi_cast = len(obs_side_casts) > 1

            if in_o and not in_e:
                only_obs += 1
                if is_fallback_action:
                    fallback_outcome["only_observed"] += 1
                if turn > engine_max_turn:
                    cat = "engine_ended_before_turn"
                elif turn not in eng_turns:
                    cat = "engine_turn_no_events"
                elif not isinstance(act, dict):
                    cat = "action_missing"
                elif act.get("source") == "fallback":
                    cat = "action_fallback"
                elif act.get("kind") == "switch":
                    if obs_cast_turn_actor.get((turn, actor_cl)):
                        cat = "switch_plus_observed_cast_same_actor"
                    else:
                        cat = "engine_switched_instead_of_cast"
                elif act.get("kind") == "cast":
                    askill = spike.normalize_skill_key(parse_skill_id(act.get("skillId")))
                    aactor = None
                    if act.get("actorSlot") is not None:
                        try:
                            aactor = slot_cluster.get((side, int(act.get("actorSlot"))))
                        except Exception:
                            aactor = None
                    if aactor is not None and aactor != actor_cl:
                        cat = "action_actor_slot_mismatch"
                    elif askill is not None and askill != sid:
                        cat = "action_different_skill"
                    else:
                        # same action: engine did not emit comparable damage for this key
                        if same_skill_events:
                            if any(e.get("defender_cluster") != def_cl for e in same_skill_events):
                                cat = "paired_target_mismatch"
                            else:
                                cat = "engine_event_nonpositive_or_filtered"
                        elif eng_faints_by_turn_actor.get((turn, actor_cl)):
                            cat = "engine_actor_fainted_before_action"
                        elif actor_cl in dead_before_turn.get(turn, set()):
                            cat = "actor_fainted_before_turn"
                        elif same_turn_actor_events:
                            cat = "engine_cast_other_skill"
                        else:
                            logs = []
                            for ld in bp.get("logs") or []:
                                if int(ld.get("turn") or 0) == turn:
                                    logs.extend(ld.get("lines") or [])
                            skill_desc = (act.get("skillName") or "").strip()
                            used_line = any(
                                f"使用 {skill_desc}" in ln or (
                                    skill_desc and f"使用 应对！{skill_desc}" in ln
                                )
                                for ln in logs
                            )
                            reject_hits = [
                                ln for ln in logs
                                if "[拒绝]" in ln and skill_desc and skill_desc in ln
                            ]
                            if reject_hits and not used_line:
                                # 冷却拒绝（跨回合上锁残留）≠ 特性槽位门禁
                                if any("冷却中" in ln for ln in reject_hits):
                                    cat = "engine_skill_on_cooldown_rejected"
                                else:
                                    cat = "trait_skill_slot_disabled"
                            elif skill_desc and used_line:
                                cat = "engine_skill_executed_zero_damage"
                            else:
                                hint = classify_logs(logs)
                                cat = f"engine_no_damage:{hint}" if hint else "engine_no_damage:other"
                else:
                    cat = "action_unknown"
                if cat == "paired_target_mismatch":
                    dcs = cluster_slot.get(def_cl)
                    dside, dslot = dcs if dcs else (None, None)
                    same_sw = [
                        x for x in obs_switch_events if x[0] == turn and x[1] == dside
                    ]
                    prev_sw = [
                        x for x in obs_switch_events if x[0] == turn - 1 and x[1] == dside
                    ]
                    acts_d = actions_by_turn.get(turn) or []
                    act_d = acts_d[dside] if dside is not None and dside < len(acts_d) else None
                    if any(not x[4] for x in same_sw):
                        ctx = "same_turn_forced_switch"
                    elif any(x[4] for x in same_sw) or (
                        isinstance(act_d, dict) and act_d.get("kind") == "switch"
                    ):
                        ctx = "same_turn_voluntary_switch"
                    elif prev_sw:
                        ctx = "prev_turn_switch"
                    elif any(r[0] == dside for r in revived_slots):
                        ctx = "defender_side_revive"
                    else:
                        ctx = "other_active_or_numeric_cascade"
                    target_ctx[ctx] += 1
                    if len(target_ctx_examples[ctx]) < 6:
                        target_ctx_examples[ctx].append(
                            {
                                "battle": b,
                                "turn": turn,
                                "actor": actor_cl,
                                "skill": sid,
                                "observed_defender": def_cl,
                                "same_turn_switches": same_sw,
                                "prev_turn_switches": prev_sw,
                                "revived_slots": sorted([list(x) for x in revived_slots]),
                            }
                        )
                if multi_cast:
                    cat += "|multi_cast_side_turn"
                    multi_cast_residual["only_observed"] += 1
                bucket_obs[cat] += 1
                local_obs[cat] += 1
                if len(examples_obs[cat]) < 12:
                    examples_obs[cat].append(
                        {
                            "battle": b,
                            "turn": turn,
                            "actor": actor_cl,
                            "skill": sid,
                            "defender": def_cl,
                            "observed": obs[k],
                            "obs_rows": obs_rows[k],
                            "action": ad,
                            "engine_max_turn": engine_max_turn,
                            "obs_side_casts": [
                                {"skill": c.get("skill"), "actorSlot": c.get("actorSlot")}
                                for c in obs_side_casts
                            ],
                            "same_turn_actor_engine_events": same_turn_actor_events[:2],
                        }
                    )
                if collect_groups:
                    local_groups.append({
                        "kind": "only_obs", "cat": cat, "turn": turn,
                        "actor": actor_cl, "skill_key": sid, "defender": def_cl,
                        "observed": obs[k], "skill_name": (ad or {}).get("skillName"),
                        "obs_rows": obs_row_detail.get(k, []),
                        "unmapped_present": _unmapped_at(turn, [actor_cl, def_cl]),
                    })
            else:  # in_e and not in_o
                only_eng += 1
                excluded = k in obs_all_keys_any_origin
                obs_same_actor_skill_rows = obs_rows_by_turn_actor_skill.get(
                    (turn, actor_cl, sid), []
                )
                obs_other_target_rows = [
                    r for r in obs_same_actor_skill_rows
                    if r.get("target") != def_cl and r.get("damageOrigins")
                ]
                ev_list = eng_events.get(k, [])
                is_engine_counter = any(
                    e.get("skill_name") in ("反击", "星陨", "星陨爆炸")
                    or e.get("skill_id") is None
                    for e in ev_list
                )
                if obs_other_target_rows:
                    cat = "paired_target_mismatch"
                elif excluded:
                    cat = "observed_same_key_excluded_origin"
                elif is_fallback_action:
                    cat = "action_fallback"
                    fallback_outcome["only_engine"] += 1
                elif is_engine_counter:
                    cat = "engine_counter_or_extra_damage"
                elif turn not in obs_damage_turns:
                    if turn > max_obs_turn:
                        cat = "engine_turn_after_observed_end"
                    else:
                        cat = "observed_turn_without_damage"
                elif not isinstance(act, dict):
                    cat = "action_missing"
                elif act.get("kind") == "cast":
                    askill = spike.normalize_skill_key(parse_skill_id(act.get("skillId")))
                    obs_casts = obs_cast_turn_actor.get((turn, actor_cl), [])
                    obs_cast_skills = {
                        spike.normalize_skill_key(int(c.get("skill") or 0)) for c in obs_casts
                    }
                    if askill is not None and askill != sid:
                        cat = "action_different_skill"
                    elif obs_same_actor_skill_rows:
                        cat = "observed_cast_but_no_obs_damage"
                    elif obs_cast_skills and sid not in obs_cast_skills:
                        cat = "engine_skill_not_observed_cast"
                    elif obs_cast_skills and sid in obs_cast_skills:
                        cat = "observed_cast_but_no_obs_damage"
                    else:
                        cat = "engine_damage_without_observed_cast"
                elif act.get("kind") == "switch":
                    cat = "action_switch_but_engine_damage"
                else:
                    cat = "action_unknown"
                if multi_cast:
                    cat += "|multi_cast_side_turn"
                    multi_cast_residual["only_engine"] += 1
                bucket_eng[cat] += 1
                local_eng[cat] += 1
                if len(examples_eng[cat]) < 12:
                    examples_eng[cat].append(
                        {
                            "battle": b,
                            "turn": turn,
                            "actor": actor_cl,
                            "skill": sid,
                            "defender": def_cl,
                            "engine": eng[k],
                            "engine_events": [
                                {
                                    "damage": e.get("damage"),
                                    "compare": e.get("compare_damage"),
                                    "hit_count": e.get("hit_count"),
                                    "counter": e.get("is_counter_success"),
                                    "phase": e.get("phase"),
                                    "skill_name": e.get("skill_name"),
                                }
                                for e in eng_events.get(k, [])[:2]
                            ],
                            "action": ad,
                            "obs_casts_this_actor_turn": [
                                {"skill": c.get("skill"), "actorSlot": c.get("actorSlot")}
                                for c in obs_cast_turn_actor.get((turn, actor_cl), [])
                            ],
                            "obs_damage_rows_any_origin": obs_all_keys_any_origin.get(k),
                        }
                    )
                if collect_groups:
                    ev0e = (eng_events.get(k) or [{}])[0]
                    local_groups.append({
                        "kind": "only_eng", "cat": cat, "turn": turn,
                        "actor": actor_cl, "skill_key": sid, "defender": def_cl,
                        "engine": eng[k], "skill_name": ev0e.get("skill_name"),
                        "unmapped_present": _unmapped_at(turn, [actor_cl, def_cl]),
                    })

        if collect_groups:
            group_details[b] = local_groups
        total_obs_groups += len(obs)
        total_exact += exact
        total_within1 += within1
        total_diff += diff
        total_only_obs += only_obs
        total_only_eng += only_eng
        if engine_max_turn != max_obs_turn:
            early_end_games.append(
                {
                    "battle": b,
                    "engine_max_turn": engine_max_turn,
                    "observed_max_turn": max_obs_turn,
                    "delta": engine_max_turn - max_obs_turn,
                    "engine_end_line": engine_end_line,
                    "only_obs": only_obs,
                    "only_eng": only_eng,
                    "exact": exact,
                    "diff": diff,
                    "observed_groups": len(obs),
                }
            )
        game_rows.append(
            {
                "battle": b,
                "observed_groups": len(obs),
                "observed_rows": sum(obs_rows.values()),
                "engine_turns": len(eng_turns),
                "engine_max_turn": engine_max_turn,
                "observed_max_turn": max_obs_turn,
                "exact": exact,
                "within1": within1,
                "diff": diff,
                "only_observed": only_obs,
                "only_engine": only_eng,
                "fallback_actions": meta.get("ep", {}).get("fallback_actions"),
                "effective_clusters": len(meta.get("effective_clusters") or []),
                "revived_slots": sorted([list(x) for x in revived_slots]),
                "only_observed_buckets": dict(local_obs),
                "only_engine_buckets": dict(local_eng),
                "diff_buckets": dict(local_diff),
            }
        )

    out = {
        "schema": "damage_attribution_pilot_a_table2_triage/v1",
        "status": "read_only_residual_attribution_not_prereg_verdict",
        "sample": {
            "battles": len(battles),
            "analyzed": len(game_rows),
            "missing_cache": missing_cache,
            "observed_groups": total_obs_groups,
            "exact": total_exact,
            "within1": total_within1,
            "diff": total_diff,
            "only_observed": total_only_obs,
            "only_engine": total_only_eng,
            "exact_rate": (total_exact / total_obs_groups) if total_obs_groups else None,
        },
        "only_observed_buckets": dict(bucket_obs.most_common()),
        "only_engine_buckets": dict(bucket_eng.most_common()),
        "diff_buckets": dict(bucket_diff.most_common()),
        "diff_tags": dict(diff_tags.most_common()),
        "diff_stats_variable": dict(diff_stats_variable),
        "stats_variable_games": len(var_stats),
        "stats_variable_clusters": sum(len(v) for v in var_stats.values()),
        "revive_games": sum(1 for g in game_rows if g.get("revived_slots")),
        "fallback_buckets": dict(fallback_buckets.most_common()),
        "fallback_engine_damage_turns": dict(fallback_engine_damage_turns.most_common()),
        "fallback_outcome": dict(fallback_outcome.most_common()),
        "fallback_obs_context": dict(fallback_obs_context.most_common()),
        "on_field_compare": {f"{k[0]}:{k[1]}": v for k, v in sorted(on_field_compare.items())},
        "target_mismatch_context": dict(target_ctx.most_common()),
        "revive_summary": {
            "games": sum(1 for g in game_rows if g.get("revived_slots")),
            "only_obs_in_revive_games": sum(g["only_observed"] for g in game_rows if g.get("revived_slots")),
            "only_eng_in_revive_games": sum(g["only_engine"] for g in game_rows if g.get("revived_slots")),
            "observed_groups_in_revive_games": sum(g["observed_groups"] for g in game_rows if g.get("revived_slots")),
        },
        "wish_strike_observed": {
            "rows": sum(wish_origin_counter.values()),
            "groups": len(wish_groups),
            "origins": dict(wish_origin_counter),
        },
        "multi_cast_side_turns": multi_cast_side_turns,
        "multi_cast_group_graph": dict(multi_cast_groups.most_common()),
        "multi_cast_residual": dict(multi_cast_residual.most_common()),
        "early_end_games": early_end_games,
        "early_end_summary": {
            "games": len(early_end_games),
            "only_obs_in_early_end": sum(g["only_obs"] for g in early_end_games),
            "only_eng_in_early_end": sum(g["only_eng"] for g in early_end_games),
            "observed_groups_in_early_end": sum(g["observed_groups"] for g in early_end_games),
        },
        "games": game_rows,
        "examples": {
            "only_observed": dict(examples_obs),
            "only_engine": dict(examples_eng),
            "diff": dict(examples_diff),
            "fallback": dict(fallback_examples),
            "fallback_obs_context": dict(fallback_obs_examples),
            "on_field": on_field_examples,
            "target_mismatch_context": dict(target_ctx_examples),
        },
        "compliance": "✅ L1-016/018/019（只读归因；复用既有离线探针；未知不猜）",
    }
    if collect_groups:
        out["group_details"] = group_details
    args.out_json.parent.mkdir(parents=True, exist_ok=True)
    args.out_json.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    md = render_md(out)
    args.out_md.parent.mkdir(parents=True, exist_ok=True)
    args.out_md.write_text(md, encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps({k: v for k, v in out.items() if k not in ("examples", "games", "group_details")}, ensure_ascii=False, indent=2))
    return out


def render_md(out: dict) -> str:
    s = out["sample"]
    lines = [
        "# Pilot A Table 2 剩余差异只读归因 v1（2026-12-26）",
        "",
        f"- 样本：{s['analyzed']}/{s['battles']} 局（cache 缺失 {len(s['missing_cache'])}）",
        f"- 观测组 {s['observed_groups']}：精确 {s['exact']}（{s['exact_rate']:.2%}），±1 内 {s['within1']}，"
        f"diff {s['diff']}，only_obs {s['only_observed']}，only_eng {s['only_engine']}",
        f"- 多施放侧回合（同侧同回合 >1 条真实技能 cast）：{out['multi_cast_side_turns']}，"
        f"关联差异组 {out['multi_cast_residual']}",
        f"- fallback 动作：{out['fallback_buckets']}；其中引擎实际产出伤害的回合侧 "
        f"{out['fallback_engine_damage_turns']}；fallback 关联对局结果 {out['fallback_outcome']}",
        f"- fallback 回合观测上下文：{out['fallback_obs_context']}",
        f"- 观测 on_field 与动作施放槽对照（ok/none/wrong）：{out['on_field_compare']}",
        f"- diff 标签：{out['diff_tags']}；battle_attr 多变簇涉及 diff：{out['diff_stats_variable']}；"
        f"多变局数/簇数：{out['stats_variable_games']}/{out['stats_variable_clusters']}",
        f"- 提前结束（引擎回合数少于观测）：{out['early_end_summary']}",
        f"- 复活/假死槽（观测先 hp=0 后 hp>0）：{out['revive_summary']}",
        f"- 目标错配上下文（only_observed 侧，按优先级互斥）：{out['target_mismatch_context']}",
        f"- 观测愿力冲击行（77000xx/77001xx，全部 origins 统计）：{out['wish_strike_observed']}",
        "",
        "## 关键结论（自动汇总）",
        "",
        f"- 剩余差异结构：only_obs {s['only_observed']} + only_eng {s['only_engine']} = "
        f"{s['only_observed'] + s['only_engine']}（对 {s['observed_groups']} 观测组），"
        f"matched 内 diff {s['diff']}（numeric {out['diff_buckets'].get('numeric_diff', 0)} / "
        f"within1 {out['diff_buckets'].get('within1_rounding', 0)} / hit_count "
        f"{out['diff_buckets'].get('hit_count_mismatch', 0)}）；当前精确率 {s['exact_rate']:.2%}，"
        f"{'达到 ≥0.95（离线诊断口径，不自动宣告 prereg 认证）' if s['exact_rate'] >= 0.95 else '0.95 硬门仍 fail'}。",
        f"- 目标错配（only_observed 上下文）：{out['target_mismatch_context']}；"
        f"paired_target_mismatch only_obs={out['only_observed_buckets'].get('paired_target_mismatch', 0)} / "
        f"only_eng={out['only_engine_buckets'].get('paired_target_mismatch', 0)}（同回合脱离/后置换人为主）。",
        f"- 提前结束：{out['early_end_summary']}；复活/假死槽：{out['revive_summary']}。",
        f"- 观测 on_field 与动作施放槽对照：{out['on_field_compare']}。",
        f"- diff 标签：{out['diff_tags']}（面板变异/缺失特性效果仍是非公式类大头）。",
        f"- 愿力冲击观测行分类：{out['wish_strike_observed']}；10010 反击行（actor!=target）已归 counterAttack"
        "（actor==target 的自伤行证据不足保持 unresolved）。",
        f"- fallback 动作：{out['fallback_buckets']}；无观测动作侧走 Wait（ADR-559），不再兜底攻击技造伤害。",
        "",
        "## only_observed 分桶",
        "",
    ]
    for k, v in out["only_observed_buckets"].items():
        lines.append(f"- `{k}`：{v}")
    lines += ["", "## only_engine 分桶", ""]
    for k, v in out["only_engine_buckets"].items():
        lines.append(f"- `{k}`：{v}")
    lines += ["", "## diff 分桶", ""]
    for k, v in out["diff_buckets"].items():
        lines.append(f"- `{k}`：{v}")
    lines += ["", "## fallback 分桶", ""]
    for k, v in out["fallback_buckets"].items():
        lines.append(f"- `{k}`：{v}")
    lines += [
        "",
        "## 边界",
        "",
        "- 只读归因，不改引擎/契约/阈值；分类是机械规则 + 例子抽取，部分桶需要人工看例子复核。",
        "- 比较口径同 spike：per-cast 分组和（非 prereg per-hit 主口径），"
        "prereg 三类 origins（mainSkill / counterAttack / starfallExplosion）；"
        "反击行比较键技能身份统一为 None（引擎 counter 无技能 id）。",
        "",
        out["compliance"],
    ]
    return "\n".join(lines) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--events", type=Path, default=spike.EVENTS)
    ap.add_argument("--rosters", type=Path, default=spike.ROSTERS)
    ap.add_argument("--decisions", type=Path, default=spike.DECISIONS)
    ap.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--build", action="store_true")
    ap.add_argument("--analyze", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--out-json", type=Path, default=OUT_JSON)
    ap.add_argument("--out-md", type=Path, default=OUT_MD)
    args = ap.parse_args()
    if not args.build and not args.analyze:
        args.build = True
        args.analyze = True
    if args.build:
        build_cache(args)
    if args.analyze:
        analyze(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
