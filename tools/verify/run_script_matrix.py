#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""执行「剧本模板 × 机制」固定 seed 回归矩阵（ADR-513 P2 / RM-LINEUP-007）。

只做两件事：
1. 从 `script_template_matrix_v1.json` 的 ready 格汇总出可跑臂（team × skeleton）；
2. 对每个臂按固定 dev/holdout seeds 调 `advisor_pool`，把逐局 `game_outcomes` 聚成
   JSONL + 描述性 summary（不设阈值、不作正式 pass/fail；正式实验须先预登记）。

当前矩阵可跑臂（2026-12-23）：
  - snow_corpus × authored_snow_v1（4 个 authored 机制格）
  - snow_corpus × mined_e137_v0（4 个 mined 适配格）
  - corpus_control × mined_e15_v0（2 个 mined 适配格）

用法：
  python -I tools/verify/run_script_matrix.py --dry-run
  python -I tools/verify/run_script_matrix.py --bin core/target/release/advisor_pool.exe \
      --out .local/script_matrix_runs
  python -I tools/verify/run_script_matrix.py --selftest
"""

from __future__ import annotations

import argparse
import collections
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_MATRIX = ROOT / "docs/evals/advisor/script_template_matrix_v1.json"
DEFAULT_POOL = ROOT / "docs/evals/ai-bench/pool_v2.json"
DEFAULT_OPP_TEMPLATE = ROOT / "docs/evals/ai-bench/pool_v2_scriptval_s1a.json"
DEFAULT_OUT = Path(".local/script_matrix_runs")
ANALYSIS_OPPONENTS = ("mcts_100", "rule_based")


def _load(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def group_arms(matrix_report: dict[str, Any]) -> list[dict[str, Any]]:
    """把矩阵 ready 格归并成去重臂（team × skeleton）。"""
    arms: dict[tuple[str, str], dict[str, Any]] = {}
    for cell in (matrix_report.get("matrix") or {}).get("cells") or []:
        if not isinstance(cell, dict):
            continue
        status = cell.get("status")
        team = str(cell.get("team_id", ""))
        goal = str(cell.get("goal", ""))
        if status == "ready_authored":
            skeletons = cell.get("authored_templates") or []
            kind = "authored"
        elif status == "ready_mined_adapter":
            sid = cell.get("mined_skeleton_id")
            skeletons = [sid] if sid else []
            kind = "mined_adapter"
        else:
            continue
        for sid in skeletons:
            key = (team, str(sid))
            entry = arms.setdefault(
                key,
                {
                    "arm_id": f"{team}__{sid}",
                    "team_id": team,
                    "skeleton": str(sid),
                    "kind": kind,
                    "goals": [],
                },
            )
            if goal and goal not in entry["goals"]:
                entry["goals"].append(goal)
    out = list(arms.values())
    for a in out:
        a["goals"] = sorted(a["goals"])
    out.sort(key=lambda a: a["arm_id"])
    return out


def build_pool_config(
    arm: dict[str, Any],
    pool_doc: dict[str, Any],
    opp_template: dict[str, Any],
) -> dict[str, Any]:
    """为单个臂构造 advisor_pool 配置（单队伍镜像 bench；沿用既有模板对手集）。"""
    team_id = arm["team_id"]
    teams = [
        t
        for t in (pool_doc.get("teams") or [])
        if isinstance(t, dict) and t.get("id") == team_id
    ]
    if len(teams) != 1:
        raise ValueError(f"pool 中找不到唯一队伍 {team_id}")
    opponents = opp_template.get("opponents") or []
    if len(opponents) < 6:
        raise ValueError("对手模板需要至少 6 个对手（PoolConfig 校验要求）")
    return {
        "version": 2,
        "name": f"script-matrix-{arm['arm_id']}",
        "db": opp_template.get("db") or ".dev_data/loy_showdown.sqlite",
        "notes": [
            f"ADR-513 P2 回归矩阵臂：team={team_id} skeleton={arm['skeleton']} kind={arm['kind']}",
            "固定 seed 来自 script_template_matrix_v1；仅描述性基线，不做正式 pass/fail（正式实验先预登记）。",
            "对手集沿用 pool_v2_scriptval_s1a 模板（mcts_100/rule_based 分析；filler_rule_* 仅满足 ≥6 校验，不解释）。",
        ],
        "teams": teams,
        "bench_teams": [team_id],
        "rollout_turns": opp_template.get("rollout_turns", 20),
        "self": [
            {
                "id": arm["arm_id"],
                "kind": "gamescript_plan",
                "team": team_id,
                "skeleton": arm["skeleton"],
                "label": f"matrix arm {team_id} / {arm['skeleton']}",
            }
        ],
        "opponents": opponents,
    }


def summarize_reports(
    arm: dict[str, Any],
    report: dict[str, Any],
    split: str,
    seed: int,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """从一份 hidden_info_pool 报告提取逐局行与按对手汇总。"""
    rows: list[dict[str, Any]] = []
    summary: dict[str, Any] = {
        "arm_id": arm["arm_id"],
        "team_id": arm["team_id"],
        "skeleton": arm["skeleton"],
        "split": split,
        "seed": seed,
        "opponents": {},
    }
    by_opp: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    for row in report.get("matrix") or []:
        if not isinstance(row, dict):
            continue
        if row.get("self") != arm["arm_id"]:
            continue
        opp = str(row.get("opponent", ""))
        if opp not in ANALYSIS_OPPONENTS:
            continue
        for g in row.get("game_outcomes") or []:
            if not isinstance(g, dict):
                continue
            rec = {
                "arm_id": arm["arm_id"],
                "team_id": arm["team_id"],
                "skeleton": arm["skeleton"],
                "split": split,
                "seed": seed,
                "opponent": opp,
                "world_index": g.get("world_index", 0),
                "g": g.get("g"),
                "winner_idx": g.get("winner_idx"),
                "end_reason": g.get("end_reason"),
                "total_turns": g.get("total_turns"),
            }
            if g.get("gamescript_self") is not None:
                rec["gamescript_self"] = g.get("gamescript_self")
            rows.append(rec)
            by_opp[opp].append(rec)
    for opp, games in sorted(by_opp.items()):
        n = len(games)
        wins = sum(1 for x in games if x.get("winner_idx") == 0)
        turns = [
            x["total_turns"]
            for x in games
            if isinstance(x.get("total_turns"), (int, float))
        ]
        summary["opponents"][opp] = {
            "games": n,
            "wins_side0": wins,
            "win_rate_side0": round(wins / n, 4) if n else None,
            "timeouts": sum(1 for x in games if x.get("end_reason") == "max_turns"),
            "avg_turns": round(sum(turns) / len(turns), 2) if turns else None,
        }
    return rows, summary


def build_run_plan(
    matrix_report: dict[str, Any],
    pool_doc: dict[str, Any],
    opp_template: dict[str, Any],
    split: str = "both",
    seeds_override: list[int] | None = None,
    games_override: int | None = None,
) -> list[dict[str, Any]]:
    arms = group_arms(matrix_report)
    splits = (matrix_report.get("matrix") or {}).get("splits") or {}
    split_names = ["dev", "holdout"] if split == "both" else [split]
    plan: list[dict[str, Any]] = []
    for arm in arms:
        cfg = build_pool_config(arm, pool_doc, opp_template)
        for split_name in split_names:
            sp = splits.get(split_name) or {}
            seeds = seeds_override if seeds_override is not None else sp.get("seeds") or []
            games = games_override if games_override is not None else sp.get("games_per_seed", 1)
            for seed in seeds:
                plan.append(
                    {
                        "arm_id": arm["arm_id"],
                        "team_id": arm["team_id"],
                        "skeleton": arm["skeleton"],
                        "split": split_name,
                        "seed": int(seed),
                        "games_per_matchup": int(games),
                        "config": cfg,
                    }
                )
    return plan


def _write_plan(out_dir: Path, plan: list[dict[str, Any]]) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    configs = out_dir / "configs"
    configs.mkdir(exist_ok=True)
    seen: set[str] = set()
    for item in plan:
        if item["arm_id"] in seen:
            continue
        seen.add(item["arm_id"])
        (configs / f"{item['arm_id']}.json").write_text(
            json.dumps(item["config"], ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    light = [{k: v for k, v in x.items() if k != "config"} for x in plan]
    (out_dir / "plan.json").write_text(
        json.dumps(light, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def selftest() -> int:
    matrix = {
        "matrix": {
            "splits": {
                "dev": {"seeds": [1, 2], "games_per_seed": 2},
                "holdout": {"seeds": [3], "games_per_seed": 2},
            },
            "cells": [
                {
                    "team_id": "t1",
                    "goal": "sweep",
                    "status": "ready_authored",
                    "authored_templates": ["sk1"],
                    "mined_entry_index": None,
                    "mined_skeleton_id": None,
                },
                {
                    "team_id": "t1",
                    "goal": "pivot",
                    "status": "ready_authored",
                    "authored_templates": ["sk1"],
                    "mined_entry_index": None,
                    "mined_skeleton_id": None,
                },
                {
                    "team_id": "t2",
                    "goal": "energy_bank",
                    "status": "ready_mined_adapter",
                    "authored_templates": [],
                    "mined_entry_index": 15,
                    "mined_skeleton_id": "mined_e15_v0",
                },
                {
                    "team_id": "t3",
                    "goal": "stall",
                    "status": "missing_plan_asset",
                    "authored_templates": [],
                    "mined_entry_index": None,
                    "mined_skeleton_id": None,
                },
            ],
        }
    }
    arms = group_arms(matrix)
    assert len(arms) == 2, arms
    assert arms[0]["arm_id"] == "t1__sk1" and arms[0]["goals"] == ["pivot", "sweep"]
    assert arms[1]["arm_id"] == "t2__mined_e15_v0" and arms[1]["kind"] == "mined_adapter"
    pool = {"teams": [{"id": "t1", "pets": []}, {"id": "t2", "pets": []}]}
    opp = {
        "db": ".dev_data/test.sqlite",
        "rollout_turns": 20,
        "opponents": [{"id": f"o{i}", "kind": "rule_based"} for i in range(6)],
    }
    plan = build_run_plan(matrix, pool, opp, split="both")
    assert len(plan) == 6, len(plan)
    assert all(x["games_per_matchup"] == 2 for x in plan)
    cfg = build_pool_config(arms[0], pool, opp)
    assert cfg["self"][0]["skeleton"] == "sk1" and cfg["bench_teams"] == ["t1"]
    report = {
        "matrix": [
            {
                "self": "t1__sk1",
                "opponent": "mcts_100",
                "game_outcomes": [
                    {
                        "winner_idx": 0,
                        "end_reason": "lives_depleted",
                        "total_turns": 10,
                        "g": 0,
                        "world_index": 0,
                    },
                    {
                        "winner_idx": 1,
                        "end_reason": "max_turns",
                        "total_turns": 100,
                        "g": 1,
                        "world_index": 0,
                    },
                ],
            },
            {
                "self": "t1__sk1",
                "opponent": "filler_rule_2",
                "game_outcomes": [
                    {
                        "winner_idx": 0,
                        "end_reason": "lives_depleted",
                        "total_turns": 5,
                        "g": 0,
                        "world_index": 0,
                    }
                ],
            },
        ]
    }
    rows, summ = summarize_reports(arms[0], report, "dev", 1)
    assert len(rows) == 2 and len(summ["opponents"]) == 1, (rows, summ)
    assert summ["opponents"]["mcts_100"] == {
        "games": 2,
        "wins_side0": 1,
        "win_rate_side0": 0.5,
        "timeouts": 1,
        "avg_turns": 55.0,
    }
    print("[selftest] PASS")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="执行固定 seed 剧本模板回归矩阵")
    ap.add_argument("--matrix", default=str(DEFAULT_MATRIX))
    ap.add_argument("--pool", default=str(DEFAULT_POOL))
    ap.add_argument("--opponents-template", default=str(DEFAULT_OPP_TEMPLATE))
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--bin", default="", help="advisor_pool 可执行文件（非 dry-run 必填）")
    ap.add_argument("--split", choices=["dev", "holdout", "both"], default="both")
    ap.add_argument(
        "--games-per-matchup",
        type=int,
        default=None,
        help="覆盖矩阵 games_per_seed（冒烟用）",
    )
    ap.add_argument("--seeds", default="", help="逗号分隔覆盖 seeds（冒烟用）")
    ap.add_argument("--only-arm", default="", help="只跑指定 arm_id")
    ap.add_argument("--threads", type=int, default=0)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError):
        pass
    if args.selftest:
        return selftest()
    matrix = _load(Path(args.matrix))
    pool = _load(Path(args.pool))
    opp = _load(Path(args.opponents_template))
    seeds_override = (
        [int(x) for x in args.seeds.split(",") if x.strip()] if args.seeds else None
    )
    plan = build_run_plan(
        matrix,
        pool,
        opp,
        split=args.split,
        seeds_override=seeds_override,
        games_override=args.games_per_matchup,
    )
    if args.only_arm:
        plan = [x for x in plan if x["arm_id"] == args.only_arm]
    out_dir = Path(args.out)
    _write_plan(out_dir, plan)
    print(
        f"[plan] {len(plan)} runs, {len({x['arm_id'] for x in plan})} arms -> "
        f"{out_dir / 'plan.json'}"
    )
    if args.dry_run:
        for x in plan:
            print(
                f"  {x['arm_id']} split={x['split']} seed={x['seed']} "
                f"games={x['games_per_matchup']}"
            )
        return 0
    if not args.bin:
        print(
            "[error] 非 dry-run 必须给 --bin <advisor_pool 可执行文件>",
            file=sys.stderr,
        )
        return 2
    bin_path = Path(args.bin)
    if not bin_path.is_file():
        print(f"[error] 二进制不存在: {bin_path}", file=sys.stderr)
        return 2
    configs_dir = out_dir / "configs"
    all_rows: list[dict[str, Any]] = []
    all_summaries: list[dict[str, Any]] = []
    for item in plan:
        cfg_path = configs_dir / f"{item['arm_id']}.json"
        seed_out = out_dir / "runs" / item["arm_id"] / item["split"] / f"seed{item['seed']}"
        seed_out.mkdir(parents=True, exist_ok=True)
        tag = f"{item['arm_id']}_{item['split']}_s{item['seed']}"
        subprocess.run(
            [
                str(bin_path),
                "--config",
                str(cfg_path),
                "--games-per-matchup",
                str(item["games_per_matchup"]),
                "--seed",
                str(item["seed"]),
                "--threads",
                str(args.threads),
                "--out",
                str(seed_out),
                "--tag",
                tag,
            ],
            check=True,
        )
        report_path = seed_out / f"hidden_info_pool_{tag}_seed{item['seed']}.json"
        report = _load(report_path)
        rows, summary = summarize_reports(
            {
                "arm_id": item["arm_id"],
                "team_id": item["team_id"],
                "skeleton": item["skeleton"],
            },
            report,
            item["split"],
            item["seed"],
        )
        all_rows.extend(rows)
        all_summaries.append(summary)
    jsonl_path = out_dir / "matrix_results.jsonl"
    with jsonl_path.open("w", encoding="utf-8") as fh:
        for row in all_rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    summary_path = out_dir / "matrix_summary.json"
    summary_path.write_text(
        json.dumps(
            {
                "schema": "script_matrix_runs/v1",
                "matrix_schema": matrix.get("schema"),
                "note": "描述性基线，不设阈值/不判 pass-fail；正式实验须先预登记。",
                "runs": len(plan),
                "game_rows": len(all_rows),
                "per_run": all_summaries,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(f"[done] rows={len(all_rows)} jsonl={jsonl_path} summary={summary_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
