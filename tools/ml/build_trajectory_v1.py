#!/usr/bin/env python3
"""训练轨迹统一格式（training_trajectory/v1）转换器。

契约：docs/contracts/training_trajectory_v1.md

支持两个源：
1. `teacher`：teacher_label/v3 批次目录（teacher_labels.jsonl + teacher_batch_manifest.json）。
   每局一行 JSONL；特征向量不复制入轨迹，只存 state_fingerprint + feature_ref
   （sample_id / encoder_version / feature_dim / features_field）。
2. `real`：真实双视角语料 decision_dual_v2.jsonl（decision_sample_dual/v2）。
   每局一行 JSONL；每轮 action_selection 双视角各一条决策 + forced_* 强制换人决策。

纪律（L1-019）：
- 源数据缺失的字段一律显式 null，并在该局 `degradations` 中登记原因码；禁止伪造。
- 近似/推断（如 teacher 无 decision_kind 字段 → 由候选动作集推断）登记原因码。
- 不做子进程调用；纯标准库 + 文件读写；无 numpy 依赖。

用法（仓库根）：
  python -I tools/ml/build_trajectory_v1.py --selftest
  python -I tools/ml/build_trajectory_v1.py --source teacher \
      --input .local/teacher_v10_g15000_s20261228 \
      --output .local/trajectory_v1/teacher_v10_g15000.jsonl
  python -I tools/ml/build_trajectory_v1.py --source real \
      --input D:/VscodeWorkspace/_loy_teardown/decision_dual_v2.jsonl \
      --output .local/trajectory_v1/real_dual_v2.jsonl
"""
from __future__ import annotations

import argparse
import json
import sys
import tempfile
from collections import Counter
from pathlib import Path

SCHEMA = "training_trajectory/v1"
TEACHER_SOURCE = "teacher_label/v3"

# 真实双视角语料协议结算码（与 tools/ml/build_belief_imitation_samples.py 同源）
WIN_RESULT_CODES = frozenset({2, 10, 18, 34, 66})
LOSE_RESULT_CODES = frozenset({4, 12, 68})

TEACHER_DEGRADATIONS = [
    "team_identifiers_absent_in_teacher_labels",
    "final_outcome_absent_in_teacher_labels",
    "actual_executed_action_absent_in_teacher_labels",
]
REAL_BASE_DEGRADATIONS = [
    "engine_rule_hash_absent_in_real_corpus",
    "state_fingerprint_absent_in_real_corpus",
    "legal_actions_absent_in_real_corpus",
    "feature_vector_absent_in_real_corpus",
]


def _dedup(seq):
    seen = set()
    out = []
    for x in seq:
        if x not in seen:
            seen.add(x)
            out.append(x)
    return out


def _clean_action_dict(a: dict) -> str:
    """真实语料单动作 → 稳定字符串 id。"""
    if not isinstance(a, dict):
        return "unknown"
    kind = a.get("kind")
    if kind == "skill":
        sid = a.get("skill_id")
        return f"skill:{sid}" if sid is not None else "skill:unknown"
    if kind == "switch":
        tc = a.get("to_cluster")
        return f"switch:{tc}" if tc is not None else "switch:unknown"
    if kind:
        return f"{kind}:unknown"
    return "unknown"


def _side_result(outcome: dict | None) -> tuple[str, str | None]:
    """协议 outcome 块 → (win/loss/timeout/unknown, result_name)。"""
    if not isinstance(outcome, dict):
        return "unknown", None
    code = outcome.get("result_code")
    name = outcome.get("result_name")
    name_u = str(name).upper() if name is not None else ""
    if isinstance(code, bool) or not isinstance(code, int):
        if "TIMEOUT" in name_u or "TIME_OUT" in name_u or "DRAW" in name_u:
            return "timeout", name
        return "unknown", name
    if code in WIN_RESULT_CODES:
        return "win", name
    if code in LOSE_RESULT_CODES:
        return "loss", name
    if "TIMEOUT" in name_u or "TIME_OUT" in name_u or "DRAW" in name_u:
        return "timeout", name
    return "unknown", name


def _return_of(result: str | None):
    if result == "win":
        return 1.0
    if result == "loss":
        return 0.0
    if result == "timeout":
        return 0.5
    return None


def _decision_kind_from_candidates(cands) -> str:
    """teacher_label/v3 无 decision_kind 字段：由候选集推断（登记为近似）。"""
    ks = {c.get("kind") for c in (cands or [])}
    if ks and ks == {"switch_pet"}:
        return "forced_switch"
    return "action_selection"


def _team_from_side(side_obj) -> list | None:
    if not isinstance(side_obj, dict):
        return None
    team = side_obj.get("team")
    if not isinstance(team, list) or not team:
        return None
    out = []
    for pet in team:
        if not isinstance(pet, dict):
            continue
        entry = {}
        for k in ("conf_id", "form_conf"):
            v = pet.get(k)
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                entry[k] = int(v)
        if entry:
            out.append(entry)
    return out or None


def build_teacher_trajectory(rows: list[dict], manifest: dict | None) -> dict:
    """一组同局 teacher_label/v3 行 → 一条 training_trajectory/v1。"""
    if not rows:
        raise ValueError("empty teacher game rows")
    rows = sorted(rows, key=lambda r: (int(r.get("decision_idx", 0)),
                                       int(r.get("root_side_idx", 0))))
    first = rows[0]
    manifest = manifest or {}
    enc = first.get("encoder_version") or manifest.get("encoder_version")
    fdim = None
    for r in rows:
        fv = r.get("features_observed")
        if fv is None:
            fv = r.get("features")
        if fv is not None:
            fdim = len(fv)
            break
    if fdim is None:
        fdim = manifest.get("feature_dim")
    src = (first.get("source") or manifest.get("source") or "").lower()
    source_class = "real_interaction" if src == "real" else "synthetic_selfplay"

    degs = list(TEACHER_DEGRADATIONS)
    decisions = []
    for r in rows:
        cands = r.get("candidates") or []
        dk = _decision_kind_from_candidates(cands)
        if "decision_kind_inferred_from_candidates" not in degs:
            degs.append("decision_kind_inferred_from_candidates")
        fv = r.get("features_observed")
        f_field = "features_observed"
        if fv is None:
            fv = r.get("features")
            f_field = "features"
        feature_ref = {
            "kind": "teacher_label_row",
            "sample_id": r.get("sample_id"),
            "features_field": f_field if fv is not None else None,
            "encoder_version": r.get("encoder_version") or enc,
            "feature_dim": len(fv) if fv is not None else None,
        }
        decisions.append({
            "turn": r.get("turn_no"),
            "side": int(r.get("root_side_idx", 0)) if r.get("root_side_idx") is not None else None,
            "decision_kind": dk,
            "state_fingerprint": r.get("state_fingerprint"),
            "feature_ref": feature_ref,
            "legal_action_count": len(cands),
            "actual_action_id": None,
            "actual_action_ids": None,
            "behavior_source": "teacher",
            "final_return": None,
        })

    return {
        "schema": SCHEMA,
        "game_id": first.get("game_id"),
        "source_class": source_class,
        "engine_rule_hash": first.get("engine_rule_hash") or manifest.get("engine_rule_hash"),
        "rule_anchor": {
            "engine_rule_hash": first.get("engine_rule_hash") or manifest.get("engine_rule_hash"),
            "rule_table_hash": first.get("rule_table_hash") or manifest.get("rule_table_hash"),
            "engine_git_sha": first.get("engine_git_sha") or manifest.get("engine_git_sha"),
            "encoder_version": enc,
            "feature_dim": fdim,
        },
        "teams": {"side0": None, "side1": None},
        "outcome": {
            "winner_side": None,
            "result": "unknown",
            "side1_result": "unknown",
            "end_reason": None,
            "total_turns": None,
        },
        "decisions": decisions,
        "degradations": _dedup(degs),
    }


def convert_teacher(input_dir: Path, output: Path | None,
                    limit_games: int | None = None) -> dict:
    input_dir = Path(input_dir)
    rows_path = input_dir / "teacher_labels.jsonl"
    if not rows_path.exists():
        raise SystemExit(f"缺少 teacher_labels.jsonl: {rows_path}")
    manifest_path = input_dir / "teacher_batch_manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}

    stats = Counter()
    out_f = None
    if output is not None:
        output = Path(output)
        output.parent.mkdir(parents=True, exist_ok=True)
        out_f = output.open("w", encoding="utf-8", newline="\n")

    def flush(gid, rows):
        traj = build_teacher_trajectory(rows, manifest)
        stats["games"] += 1
        stats["decisions"] += len(traj["decisions"])
        for d in traj["decisions"]:
            stats["decision_kind_" + str(d["decision_kind"])] += 1
        if out_f is not None:
            out_f.write(json.dumps(traj, ensure_ascii=False, separators=(",", ":")))
            out_f.write("\n")

    cur_gid = None
    cur_rows = []
    games_emitted = 0
    try:
        with rows_path.open(encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                r = json.loads(line)
                gid = r.get("game_id")
                if cur_gid is None:
                    cur_gid = gid
                if gid != cur_gid:
                    flush(cur_gid, cur_rows)
                    games_emitted += 1
                    if limit_games is not None and games_emitted >= limit_games:
                        cur_gid = None
                        cur_rows = []
                        break
                    cur_gid = gid
                    cur_rows = []
                cur_rows.append(r)
            if cur_gid is not None and cur_rows:
                flush(cur_gid, cur_rows)
    finally:
        if out_f is not None:
            out_f.close()
    return dict(stats)


def _build_real_game(game_uid: str, rows: list[dict], line_nos: list[int]) -> dict:
    """一组同局真实双视角语料行 → 一条 training_trajectory/v1。"""
    if not rows:
        raise ValueError("empty real game rows")
    first = rows[0]
    state = first.get("state") or {}
    side_a = state.get("side_a") if isinstance(state, dict) else None
    side_b = state.get("side_b") if isinstance(state, dict) else None
    teams = {"side0": _team_from_side(side_a), "side1": _team_from_side(side_b)}

    oa = first.get("outcome_a") if isinstance(first.get("outcome_a"), dict) else None
    ob = first.get("outcome_b") if isinstance(first.get("outcome_b"), dict) else None
    res0, name_a = _side_result(oa)
    res1, name_b = _side_result(ob)
    if res0 == "win" and res1 == "loss":
        winner_side = 0
    elif res1 == "win" and res0 == "loss":
        winner_side = 1
    elif res0 == "win" and res1 != "win":
        winner_side = 0
    elif res1 == "win" and res0 != "win":
        winner_side = 1
    else:
        winner_side = None
    # total_turns：优先协议 outcome.rounds，其次观测最大 round
    rounds = []
    for o in (oa, ob):
        if isinstance(o, dict) and isinstance(o.get("rounds"), (int, float)) and not isinstance(o.get("rounds"), bool):
            rounds.append(int(o["rounds"]))
    observed_rounds = [int(r.get("round")) for r in rows if isinstance(r.get("round"), int)]
    total_turns = max(rounds) if rounds else (max(observed_rounds) if observed_rounds else None)
    end_reason = name_a or name_b

    degs = list(REAL_BASE_DEGRADATIONS)
    if "unknown" in (res0, res1):
        degs.append("outcome_result_unknown_for_at_least_one_side")
    if winner_side is None:
        degs.append("winner_side_unresolved")
    if teams["side0"] is None:
        degs.append("team_side0_absent")
    if teams["side1"] is None:
        degs.append("team_side1_absent")

    decisions = []
    for r, line_no in zip(rows, line_nos):
        rnd = r.get("round")
        dk_raw = r.get("decision")
        if dk_raw not in ("action_selection", "forced_switch"):
            degs.append("decision_kind_unknown_mapped_to_null")
            dk = None
        else:
            dk = dk_raw
        feature_ref = {
            "kind": "source_row",
            "source": "decision_dual_v2.jsonl",
            "line": line_no,
            "round": rnd,
        }
        for side_idx, sid in ((0, "a"), (1, "b")):
            side_res = res0 if side_idx == 0 else res1
            ret = _return_of(side_res)
            # 主决策：action_selection（与语料行 decision 字段一致）
            labels = r.get(f"labels_{sid}") or []
            acts = [_clean_action_dict(a) for a in labels]
            primary = None
            if labels:
                for a in labels:
                    if isinstance(a, dict) and a.get("counts_as_turn_action") is True:
                        primary = _clean_action_dict(a)
                        break
                if primary is None:
                    primary = acts[0]
            else:
                degs.append("action_label_absent_for_side")
            if len(labels) > 1:
                degs.append("multiple_actions_per_round_primary_taken")
            decisions.append({
                "turn": rnd,
                "side": side_idx,
                "decision_kind": dk,
                "state_fingerprint": None,
                "feature_ref": feature_ref,
                "legal_action_count": None,
                "actual_action_id": primary,
                "actual_action_ids": acts if acts else None,
                "behavior_source": "human",
                "final_return": ret,
            })
            # 强制换人（forced_a/forced_b）：源行与主决策同 round，单独记一条决策点
            forced = r.get(f"forced_{sid}") or []
            for fa in forced:
                decisions.append({
                    "turn": rnd,
                    "side": side_idx,
                    "decision_kind": "forced_switch",
                    "state_fingerprint": None,
                    "feature_ref": feature_ref,
                    "legal_action_count": None,
                    "actual_action_id": _clean_action_dict(fa),
                    "actual_action_ids": None,
                    "behavior_source": "human",
                    "final_return": ret,
                })

    return {
        "schema": SCHEMA,
        "game_id": str(game_uid),
        "source_class": "real_interaction",
        "engine_rule_hash": None,
        "rule_anchor": {
            "engine_rule_hash": None,
            "rule_table_hash": None,
            "engine_git_sha": None,
            "encoder_version": None,
            "feature_dim": None,
        },
        "teams": teams,
        "outcome": {
            "winner_side": winner_side,
            "result": res0,
            "side1_result": res1,
            "end_reason": end_reason,
            "total_turns": total_turns,
        },
        "decisions": decisions,
        "degradations": _dedup(degs),
    }


def convert_real(input_path: Path, output: Path | None,
                 limit_games: int | None = None) -> dict:
    input_path = Path(input_path)
    if not input_path.exists():
        raise SystemExit(f"缺少真实语料: {input_path}")
    stats = Counter()
    out_f = None
    if output is not None:
        output = Path(output)
        output.parent.mkdir(parents=True, exist_ok=True)
        out_f = output.open("w", encoding="utf-8", newline="\n")

    games: dict[str, tuple[list[dict], list[int]]] = {}
    order: list[str] = []
    try:
        with input_path.open(encoding="utf-8") as f:
            for line_no, line in enumerate(f, 1):
                line = line.strip()
                if not line:
                    continue
                r = json.loads(line)
                gid = str(r.get("game_uid"))
                if gid not in games:
                    if limit_games is not None and len(order) >= limit_games:
                        continue
                    games[gid] = ([], [])
                    order.append(gid)
                games[gid][0].append(r)
                games[gid][1].append(line_no)
        for gid in order:
            rows, lnos = games[gid]
            traj = _build_real_game(gid, rows, lnos)
            stats["games"] += 1
            stats["decisions"] += len(traj["decisions"])
            for d in traj["decisions"]:
                stats["decision_kind_" + str(d["decision_kind"])] += 1
            for t in (traj["outcome"]["result"], traj["outcome"]["side1_result"]):
                stats["outcome_" + str(t)] += 1
            if out_f is not None:
                out_f.write(json.dumps(traj, ensure_ascii=False, separators=(",", ":")))
                out_f.write("\n")
    finally:
        if out_f is not None:
            out_f.close()
    return dict(stats)


# ────────────────────────────── selftest ──────────────────────────────


def _selftest() -> int:
    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        # 1) teacher 源：2 局（action_selection + forced_switch 推断）
        batch = td / "teacher_batch"
        batch.mkdir()
        manifest = {
            "schema_version": TEACHER_SOURCE,
            "batch_id": "selftest-batch",
            "engine_rule_hash": "deadbeef",
            "rule_table_hash": "cafe",
            "engine_git_sha": "abc123",
            "encoder_version": "v10-3159-rust",
            "feature_dim": 3159,
            "source": "selfplay",
        }
        (batch / "teacher_batch_manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        row0 = {
            "schema_version": TEACHER_SOURCE, "sample_id": "s0", "source": "selfplay",
            "game_id": "g0", "decision_idx": 0, "turn_no": 2, "root_side": "my",
            "root_side_idx": 0, "state_fingerprint": "fp0", "candidates": [
                {"kind": "use_skill", "skill_name": "聚能", "slot": 24},
                {"kind": "switch_pet", "slot": 50},
            ],
            "features": [0.0] * 16, "features_observed": [0.0] * 16,
            "encoder_version": "v10-3159-rust", "engine_rule_hash": "deadbeef",
            "rule_table_hash": "cafe", "engine_git_sha": "abc123",
        }
        row1 = dict(row0, sample_id="s1", decision_idx=1, root_side="enemy",
                    root_side_idx=1, state_fingerprint="fp1",
                    candidates=[{"kind": "switch_pet", "slot": 48}])
        row2 = dict(row0, sample_id="s2", game_id="g1", state_fingerprint="fp2")
        (batch / "teacher_labels.jsonl").write_text(
            "\n".join(json.dumps(r) for r in (row0, row1, row2)) + "\n", encoding="utf-8")
        out_t = td / "traj_teacher.jsonl"
        st = convert_teacher(batch, out_t)
        assert st["games"] == 2, st
        tlines = [json.loads(x) for x in out_t.read_text(encoding="utf-8").splitlines()]
        assert len(tlines) == 2
        t0 = tlines[0]
        assert t0["schema"] == SCHEMA and t0["source_class"] == "synthetic_selfplay"
        assert t0["engine_rule_hash"] == "deadbeef"
        assert t0["teams"] == {"side0": None, "side1": None}
        assert t0["outcome"]["result"] == "unknown" and t0["outcome"]["total_turns"] is None
        assert len(t0["decisions"]) == 2
        assert t0["decisions"][0]["decision_kind"] == "action_selection"
        assert t0["decisions"][1]["decision_kind"] == "forced_switch"
        assert t0["decisions"][0]["legal_action_count"] == 2
        assert t0["decisions"][0]["actual_action_id"] is None
        assert t0["decisions"][0]["final_return"] is None
        assert "final_outcome_absent_in_teacher_labels" in t0["degradations"]
        assert "decision_kind_inferred_from_candidates" in t0["degradations"]
        assert t0["decisions"][0]["feature_ref"]["feature_dim"] == 16

        # 2) real 源：1 局 1 轮（a 胜），含 forced_a 与多动作标签
        real = td / "dual.jsonl"
        line = {
            "schema": "decision_sample_dual/v2", "game_uid": 123456, "round": 3,
            "decision": "action_selection", "action_semantics": "executed",
            "state": {
                "side_a": {"team": [{"conf_id": 1, "form_conf": 100}, {"conf_id": 2, "form_conf": 200}]},
                "side_b": {"team": [{"conf_id": 3, "form_conf": 300}]},
            },
            "labels_a": [
                {"kind": "skill", "skill_id": 7001, "counts_as_turn_action": True},
                {"kind": "skill", "skill_id": 7002, "counts_as_turn_action": True},
            ],
            "labels_b": [{"kind": "switch", "to_cluster": 401, "counts_as_turn_action": True}],
            "forced_a": [], "forced_b": [{"kind": "switch", "to_cluster": 403}],
            "outcome_a": {"result_code": 66, "result_name": "WIN_HP", "rounds": 12},
            "outcome_b": {"result_code": 68, "result_name": "LOSE_HP", "rounds": 12},
        }
        real.write_text(json.dumps(line) + "\n", encoding="utf-8")
        out_r = td / "traj_real.jsonl"
        st2 = convert_real(real, out_r)
        assert st2["games"] == 1, st2
        r0 = json.loads(out_r.read_text(encoding="utf-8").splitlines()[0])
        assert r0["source_class"] == "real_interaction"
        assert r0["outcome"]["winner_side"] == 0
        assert r0["outcome"]["result"] == "win" and r0["outcome"]["side1_result"] == "loss"
        assert r0["outcome"]["total_turns"] == 12
        assert r0["teams"]["side0"] == [{"conf_id": 1, "form_conf": 100}, {"conf_id": 2, "form_conf": 200}]
        kinds = Counter((d["side"], d["decision_kind"]) for d in r0["decisions"])
        assert kinds[(0, "action_selection")] == 1 and kinds[(1, "action_selection")] == 1
        assert kinds[(1, "forced_switch")] == 1
        da = [d for d in r0["decisions"] if d["side"] == 0 and d["decision_kind"] == "action_selection"][0]
        assert da["actual_action_id"] == "skill:7001"
        assert da["actual_action_ids"] == ["skill:7001", "skill:7002"]
        assert da["final_return"] == 1.0
        db = [d for d in r0["decisions"] if d["side"] == 1 and d["decision_kind"] == "action_selection"][0]
        assert db["final_return"] == 0.0 and db["actual_action_id"] == "switch:401"
        assert "multiple_actions_per_round_primary_taken" in r0["degradations"]
        assert "engine_rule_hash_absent_in_real_corpus" in r0["degradations"]
        # 3) limit-games
        out_lim = td / "lim.jsonl"
        st3 = convert_teacher(batch, out_lim, limit_games=1)
        assert st3["games"] == 1
    print("SELFTEST OK: teacher + real conversion + degradation/null discipline")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="training_trajectory/v1 转换器")
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--source", choices=["teacher", "real"])
    ap.add_argument("--input", default=None)
    ap.add_argument("--output", default=None)
    ap.add_argument("--limit-games", type=int, default=None)
    args = ap.parse_args()
    if args.selftest:
        return _selftest()
    if not args.source or not args.input or not args.output:
        ap.error("需要 --source/--input/--output，或 --selftest")
    if args.source == "teacher":
        stats = convert_teacher(Path(args.input), Path(args.output), args.limit_games)
    else:
        stats = convert_real(Path(args.input), Path(args.output), args.limit_games)
    print(json.dumps({"source": args.source, "output": args.output, "stats": stats},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
