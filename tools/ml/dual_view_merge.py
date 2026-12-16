"""双视角决策样本聚合（decision_sample_dual/v2 · 数据管道，不含协议解析）。

把 `battle_decision_cli` 的逐视角 JSONL（`decision_sample/v1` 或 `/v2`，两个视角
`*_v0` / `*_v1` 混在同一输入文件里）聚合成双视角样本。收编自 ADR-479 试点工作台
（2026-12-14，原 `_loy_teardown/dual_view_merge.py`），并做 v2 感知升级：

- **决策点分流**：`decision=action_selection` 与 `decision=forced_switch` 分开聚合，
  不再互相覆盖（v1 无分型，旧行为 = 全部按行动选择处理）。
- **玩家标签过滤（ADR-479 D7）**：标签只收 `counts_as_turn_action` 为 true 的动作
  ——迅捷自动释放（`swift_auto_release`，CORR-BATTLE-014：引擎自动释放、不占玩家
  行动位）单独记为 `swift_a` / `swift_b` 事实字段，不计入玩家标签。换人×技能互斥
  违规计数（`xor_violation_*`）随流携带。v1 输入（无规则字段）保持旧行为。
- **ForcedSwitch 配对**：按 (game_uid, round, dead_id) 跨视角配对；缺标签不插补
  （ADR-479 D2），双侧 `label_present` 各记。
- **共鸣事实**：`resonance_observed_uses`（决策时刻累计）与本回合 `resonance_*`
  计数随流携带；本脚本不解释限次规则（数值单源 = 引擎，L1-018）。
- **信念摘要（ADR-487 D5 · additive）**：逐视角输入若带 `belief_summary`
  （`belief_summary/v1`），合并样本按观察者写入 `belief_summary_a`（v0 的 my 侧）/
  `belief_summary_b`（v1 的 my 侧）；输入缺该键时不写（旧输入/旧输出字节兼容），
  不重算/不改写（摘要来源 = 逐视角 enrich 单点）。

用法：
    python -I tools/ml/dual_view_merge.py <samples.jsonl> <out.jsonl> [report.json]
    python -I tools/ml/dual_view_merge.py --selftest
"""
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

SKILL = "skill"
SWITCH = "switch"


def _tags(a):
    return a.get("rule_tags") or []


def _is_swift(a):
    return "swift_auto_release" in _tags(a)


def clean_actions(sample):
    """玩家标签动作：被观战方（my）侧、玩家发起。

    v2 口径：技能须在栏内且 `counts_as_turn_action` 不为 false（迅捷自动释放
    不占玩家行动位，剔除）；换人须 `is_cmd=true`。v1 样本无规则字段时按旧行为
    （栏内技能 / is_cmd 换人）全收。
    """
    out = []
    for a in sample["actions"]:
        if a.get("side") != "my":
            continue
        if a.get("kind") == SKILL:
            if a.get("in_skill_bar") is True and not _is_swift(a) \
                    and a.get("counts_as_turn_action") is not False:
                out.append(a)
        elif a.get("kind") == SWITCH and a.get("is_cmd") is True:
            out.append(a)
    return out


def swift_actions(sample):
    """迅捷自动释放事实（不计入玩家标签，供训练侧显式建模）。"""
    return [a for a in sample["actions"] if _is_swift(a) and a.get("side") == "my"]


def forced_actions(sample):
    """强制换人选择（is_cmd 非 true 的换人 / 阵亡后的补给换入；v2 带 forced_switch_choice 标签）。"""
    return [
        a
        for a in sample["actions"]
        if a.get("side") == "my"
        and a.get("kind") in (SWITCH, "supply")
        and (a.get("is_cmd") is not True or "forced_switch_choice" in _tags(a))
    ]


def faints(sample):
    return [a for a in sample["actions"] if a.get("kind") == "faint"]


def uins(sample):
    p = sample["state"].get("players") or {}
    return p.get("my_uin"), p.get("enemy_uin")


def view_slot(view):
    return view.rsplit("_v", 1)[-1] if "_v" in view else ""


def add_belief_summaries(entry, v0, v1, stats):
    """additive：逐视角 `belief_summary` → `belief_summary_a` / `belief_summary_b`。

    v0 的 my 侧 = 观察者 A（`belief_summary_a`），v1 的 my 侧 = 观察者 B
    （`belief_summary_b`）。不重算、不改写；缺失时不写键（旧输出字节兼容）。
    """
    for key, sample in (("a", v0), ("b", v1)):
        bs = sample.get("belief_summary")
        if bs is None:
            stats[f"belief_summary_{key}_missing"] += 1
            continue
        entry[f"belief_summary_{key}"] = bs
        stats[f"belief_summary_{key}"] += 1


def merge_action_selection(groups, stats, skill_agree_counter):
    """聚合行动选择决策点：key=(game_uid, round)，每视角一条。"""
    merged = []
    hp_mismatch = 0
    outcome_pairs = Counter()
    for (gid, rnd), pair in sorted(groups.items()):
        v0, v1 = pair.get("0"), pair.get("1")
        if v0 is None or v1 is None:
            stats["missing_view"] += 1
            continue
        a_uin, b_uin = uins(v0)
        b_uin2, a_uin2 = uins(v1)
        if {a_uin, b_uin} != {a_uin2, b_uin2} or a_uin is None or b_uin is None:
            stats["uin_mismatch"] += 1
            continue
        la = [dict(a, uin=a_uin) for a in clean_actions(v0)]
        lb = [dict(b, uin=b_uin) for b in clean_actions(v1)]
        sa = [dict(a, uin=a_uin) for a in swift_actions(v0)]
        sb = [dict(b, uin=b_uin) for b in swift_actions(v1)]
        fa = forced_actions(v0)
        fb = forced_actions(v1)

        def skill_ids(actions, side):
            return sorted(
                a["skill_id"]
                for a in actions
                if a.get("kind") == SKILL and a.get("side") == side and a.get("skill_id") is not None
            )
        for x, y in ((skill_ids(v0["actions"], "enemy"), skill_ids(v1["actions"], "my")),
                     (skill_ids(v1["actions"], "enemy"), skill_ids(v0["actions"], "my"))):
            if x or y:
                skill_agree_counter["compare"] += 1
                if x == y:
                    skill_agree_counter["agree"] += 1

        va = dict(v0["state"].get("vitals") or {})
        vb = dict(v1["state"].get("vitals") or {})
        for k, x in vb.items():
            if k not in va:
                va[k] = x
            else:
                for f in ("hp", "energy"):
                    if f in x and f not in va[k]:
                        va[k][f] = x[f]
                    elif f in x and f in va[k] and x[f] != va[k][f]:
                        hp_mismatch += 1
        o0, o1 = v0.get("outcome"), v1.get("outcome")
        pair_codes = ((o0 or {}).get("result_code"), (o1 or {}).get("result_code"))
        if pair_codes != (None, None):
            outcome_pairs[pair_codes] += 1
        comp0 = v0.get("completeness") or {}
        state = {
            "players": {
                "a_uin": a_uin,
                "b_uin": b_uin,
                "a_name": (v0["state"].get("players") or {}).get("my_name"),
                "b_name": (v0["state"].get("players") or {}).get("enemy_name"),
            },
            "side_a": {
                "on_field": v0["state"].get("my_on_field"),
                "team": v0["state"].get("lineup_my"),
                "skill_pools": v0["state"].get("skill_pools"),
                "init_skill_bars": v0["state"].get("init_skill_bars"),
                "skill_bars": v0["state"].get("skill_bars"),
                "resonance_observed_uses": (v0["state"].get("resonance_observed_uses") or {}).get("my"),
            },
            "side_b": {
                "on_field": v1["state"].get("my_on_field"),
                "team": v1["state"].get("lineup_my"),
                "skill_pools": v1["state"].get("skill_pools"),
                "init_skill_bars": v1["state"].get("init_skill_bars"),
                "skill_bars": v1["state"].get("skill_bars"),
                "resonance_observed_uses": (v1["state"].get("resonance_observed_uses") or {}).get("my"),
            },
            "visible_from_a": v0["state"].get("enemy"),
            "visible_from_b": v1["state"].get("enemy"),
            "vitals": va,
            "vitals_source": "dual-view: v0 preferred, v1 fills missing",
        }
        comp = {
            "state_both_sides": bool(state["side_a"]["on_field"] and state["side_b"]["on_field"]),
            "label_a": bool(la),
            "label_b": bool(lb),
            "labels_both": bool(la) and bool(lb),
            "swift_a": len(sa),
            "swift_b": len(sb),
            "xor_violation_a": comp0.get("xor_violation_switch_skill", 0),
            "forced_a": len(fa),
            "forced_b": len(fb),
            "faint_a": len(faints(v0)),
            "faint_b": len(faints(v1)),
        }
        stats["samples"] += 1
        stats["labels_a"] += 1 if la else 0
        stats["labels_b"] += 1 if lb else 0
        stats["labels_both"] += 1 if comp["labels_both"] else 0
        stats["state_both"] += 1 if comp["state_both_sides"] else 0
        stats["swift_a"] += len(sa)
        stats["swift_b"] += len(sb)
        entry = {
            "schema": "decision_sample_dual/v2",
            "game_uid": gid,
            "round": rnd,
            "decision": "action_selection",
            "action_semantics": "executed",
            "label_basis": "skill_bar_no_swift",
            "state": state,
            "labels_a": la,
            "labels_b": lb,
            "swift_a": sa,
            "swift_b": sb,
            "forced_a": fa,
            "forced_b": fb,
            "completeness": comp,
            "outcome_a": o0,
            "outcome_b": o1,
            "outcome_pair": {"a": pair_codes[0], "b": pair_codes[1]},
        }
        add_belief_summaries(entry, v0, v1, stats)
        merged.append(entry)
    return merged, hp_mismatch, outcome_pairs


def merge_forced_switch(groups, stats):
    """聚合强制换人决策点：key=(game_uid, round, dead_id)，每视角一条 forced_switch 样本。

    决策归属：一个阵亡决策点只属于**阵亡宠的主人**（v0 的 dead_side 决定 A/B）；
    补位动作的 uin 按该视角 dead_side 取 my_uin / enemy_uin（此前恒取 my_uin 是错的）。
    """
    merged = []
    for (gid, rnd, dead_id), pair in sorted(groups.items()):
        v0, v1 = pair.get("0"), pair.get("1")
        if v0 is None or v1 is None:
            stats["forced_missing_view"] += 1
            continue

        def choice_uin(sample):
            p = (sample.get("state") or {}).get("players") or {}
            ds = sample.get("decision_state") or {}
            return p.get("my_uin") if ds.get("dead_side") == "my" else p.get("enemy_uin")

        def choice(sample):
            if not sample.get("label_present"):
                return []
            return [dict(a, uin=choice_uin(sample)) for a in (sample.get("actions") or [])]

        owner = "a" if ((v0.get("decision_state") or {}).get("dead_side") == "my") else "b"
        labels_owner = choice(v0) or choice(v1)
        entry = {
            "schema": "decision_sample_dual/v2",
            "game_uid": gid,
            "round": rnd,
            "decision": "forced_switch",
            "action_semantics": "executed",
            "dead_id": dead_id,
            "decision_owner": owner,
            "decision_state_a": v0.get("decision_state"),
            "decision_state_b": v1.get("decision_state"),
            "labels_owner": labels_owner,
            "labels_a": choice(v0),
            "labels_b": choice(v1),
            "label_present_a": bool(v0.get("label_present")),
            "label_present_b": bool(v1.get("label_present")),
            "label_round_a": v0.get("label_round"),
            "label_round_b": v1.get("label_round"),
        }
        add_belief_summaries(entry, v0, v1, stats)
        merged.append(entry)
        stats["forced_merged"] += 1
        stats["forced_label_a"] += 1 if v0.get("label_present") else 0
        stats["forced_label_b"] += 1 if v1.get("label_present") else 0
        stats[f"forced_owner_{owner}"] += 1
    return merged


def main():
    if len(sys.argv) >= 2 and sys.argv[1] == "--selftest":
        selftest()
        return
    src = Path(sys.argv[1])
    out = Path(sys.argv[2])
    report_path = Path(sys.argv[3]) if len(sys.argv) > 3 else None
    rows = [json.loads(line) for line in src.read_text(encoding="utf-8").splitlines() if line.strip()]

    action_groups = defaultdict(dict)
    forced_groups = defaultdict(dict)
    for r in rows:
        slot = view_slot(r.get("view", ""))
        if slot not in ("0", "1"):
            continue
        if r.get("decision", "action_selection") == "forced_switch":
            dead = (r.get("decision_state") or {}).get("dead_id")
            if dead is not None:
                forced_groups[(r["game_uid"], r["round"], dead)][slot] = r
        else:
            action_groups[(r["game_uid"], r["round"])][slot] = r

    stats = Counter()
    agree = Counter()
    merged_actions, hp_mismatch, outcome_pairs = merge_action_selection(action_groups, stats, agree)
    merged_forced = merge_forced_switch(forced_groups, stats)
    merged = merged_actions + merged_forced

    out.write_text(
        "\n".join(json.dumps(x, ensure_ascii=True) for x in merged) + ("\n" if merged else ""),
        encoding="utf-8",
    )
    report = {
        "schema": "decision_dual_report/v2",
        "input_samples": len(rows),
        "merged_action_selection": len(merged_actions),
        "merged_forced_switch": len(merged_forced),
        "stats": dict(stats),
        "labels_both_ratio": round(stats["labels_both"] / stats["samples"], 4) if stats["samples"] else None,
        "state_both_ratio": round(stats["state_both"] / stats["samples"], 4) if stats["samples"] else None,
        "skill_agreement": round(agree["agree"] / agree["compare"], 4) if agree["compare"] else None,
        "skill_compare": agree["compare"],
        "vital_field_mismatches": hp_mismatch,
        "outcome_pairs": {f"{k[0]}/{k[1]}": v for k, v in outcome_pairs.most_common()},
    }
    if report_path:
        report_path.write_text(json.dumps(report, ensure_ascii=True, indent=1), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=True, indent=1))


# ── 自测（合成样本，不依赖语料）─────────────────────────────────────────────

def _sample(view, rnd, actions, decision="action_selection", **extra):
    base = {
        "schema": "decision_sample/v2",
        "game_uid": "g1",
        "view": view,
        "round": rnd,
        "decision": decision,
        "action_semantics": "executed",
        "state": {
            "players": {"my_uin": 1, "enemy_uin": 2, "my_name": "A", "enemy_name": "B"},
            "my_on_field": [{"cluster": 401}],
            "lineup_my": [], "skill_pools": [], "vitals": {"401": {"hp": 10, "energy": 5}},
            "resonance_observed_uses": {"my": 0, "enemy": 0},
        },
        "actions": actions,
        "completeness": {"xor_violation_switch_skill": 0},
    }
    base.update(extra)
    return base


def selftest():
    skill = {"kind": "skill", "side": "my", "skill_id": 7, "in_skill_bar": True,
             "counts_as_turn_action": True, "actor_slot": 401}
    swift = {"kind": "skill", "side": "my", "skill_id": 8, "in_skill_bar": True,
             "counts_as_turn_action": False, "rule_tags": ["swift_auto_release"], "actor_slot": 401}
    switch = {"kind": "switch", "side": "my", "is_cmd": True, "to_cluster": 401,
              "counts_as_turn_action": True}
    forced = {"kind": "switch", "side": "my", "is_cmd": False, "to_cluster": 402,
              "counts_as_turn_action": False, "rule_tags": ["forced_switch_choice"]}
    faint = {"kind": "faint", "side": "my", "dead_id": 401}

    # ① 迅捷不进玩家标签、单独成事实字段；换人进标签；belief_summary additive 透传。
    fake_summary = {"schema_version": "belief_summary/v1", "summary_hash": "0000000000000000"}
    v0 = _sample("gameA_v0", 2, [switch, swift], belief_summary=fake_summary)
    v1 = _sample("gameA_v1", 2, [switch, swift])
    v1["state"]["players"] = {"my_uin": 2, "enemy_uin": 1, "my_name": "B", "enemy_name": "A"}
    assert [a["kind"] for a in clean_actions(v0)] == ["switch"], clean_actions(v0)
    assert len(swift_actions(v0)) == 1
    rows = [v0, v1]
    action_groups = defaultdict(dict)
    for r in rows:
        action_groups[(r["game_uid"], r["round"])][view_slot(r["view"])] = r
    stats, agree = Counter(), Counter()
    merged, _, _ = merge_action_selection(action_groups, stats, agree)
    assert len(merged) == 1
    assert merged[0]["label_basis"] == "skill_bar_no_swift"
    assert merged[0]["completeness"]["swift_a"] == 1
    assert [a["kind"] for a in merged[0]["labels_a"]] == ["switch"]
    assert merged[0]["belief_summary_a"] == fake_summary
    assert "belief_summary_b" not in merged[0], "缺失不写键（旧输入/输出字节兼容）"
    assert stats["belief_summary_a"] == 1 and stats["belief_summary_b_missing"] == 1

    # ② ForcedSwitch 按 dead_id 配对，缺标签不插补（无 belief_summary 时不写键）。
    f0 = _sample("gameA_v0", 2, [forced], decision="forced_switch", label_present=True,
                 decision_state={"basis": "faint_packet_sync_vitals", "dead_id": 401,
                                 "dead_side": "my", "dead_cluster": 401, "vitals_at_faint": {}})
    f1 = _sample("gameA_v1", 2, [], decision="forced_switch", label_present=False,
                 decision_state={"basis": "faint_packet_sync_vitals", "dead_id": 401,
                                 "dead_side": "enemy", "dead_cluster": 401, "vitals_at_faint": {}})
    f1["state"]["players"] = {"my_uin": 2, "enemy_uin": 1, "my_name": "B", "enemy_name": "A"}
    fg = defaultdict(dict)
    for r in (f0, f1):
        fg[(r["game_uid"], r["round"], r["decision_state"]["dead_id"])][view_slot(r["view"])] = r
    fm = merge_forced_switch(fg, Counter())
    assert len(fm) == 1 and fm[0]["decision"] == "forced_switch"
    assert fm[0]["decision_owner"] == "a", fm[0]["decision_owner"]
    assert fm[0]["label_present_a"] is True and fm[0]["label_present_b"] is False
    assert len(fm[0]["labels_a"]) == 1 and fm[0]["labels_b"] == []
    assert fm[0]["labels_owner"] == fm[0]["labels_a"]
    assert fm[0]["labels_a"][0]["uin"] == 1, "补位动作 uin = 阵亡宠主人（my_uin）"

    # ③ v1 输入（无规则字段）回退旧行为：技能标签照收。
    v1row = {"game_uid": "g2", "view": "g2_v0", "round": 1, "decision": "action_selection",
             "state": {"players": {"my_uin": 1, "enemy_uin": 2}, "my_on_field": [{}],
                       "vitals": {}, "lineup_my": [], "skill_pools": []},
             "actions": [{"kind": "skill", "side": "my", "skill_id": 9, "in_skill_bar": True}],
             "completeness": {}}
    assert len(clean_actions(v1row)) == 1
    print("selftest OK")


if __name__ == "__main__":
    main()
