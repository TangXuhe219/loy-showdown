#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""剧本/阵容模板资产盘点 + 固定 seed 回归矩阵清单（ADR-513 P2 / RM-LINEUP-007）。

只读盘点：
  - authored 骨架（GamescriptAgent 可直接加载）→ 步骤 / goal / 动作 / 指纹；
  - mined 库（gamescript_library.json，148 条）→ 覆盖 / 支持度 / 缺口（经
    `mined_e<idx>_v<variant>` 适配器可被 GamescriptAgent 加载；低支持/截断/动作跳过
    以 warning 显式登记）；
  - pool_v2 阵容模板 → 由 pets.json 解析指纹（有 form_uid 用精确形态；否则唯一
    confId 或 primary form；歧义/找不到则显式 unresolved，不猜）；
  - 「阵容模板 × 剧本机制」固定 seed 回归矩阵清单：dev/holdout seed 固定、每格
    标注 ready_authored / ready_mined_adapter / missing_plan_asset。

本工具不跑对局、不改资产、不设阈值；正式实验阈值/判定仍须先预登记（L1-019）。

用法：
  python -I tools/verify/script_template_matrix.py
  python -I tools/verify/script_template_matrix.py --out-json <json> --md <md>
  python -I tools/verify/script_template_matrix.py --selftest
"""

from __future__ import annotations

import argparse
import collections
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_AUTHORED = ROOT / "assets/seed_data/gamescript_authored_v1.json"
DEFAULT_LIBRARY = ROOT / "assets/seed_data/gamescript_library.json"
DEFAULT_VOCAB = ROOT / "assets/seed_data/gamescript_goal_vocab.json"
DEFAULT_POOL = ROOT / "docs/evals/ai-bench/pool_v2.json"
DEFAULT_PETS = ROOT / "assets/seed_data/pets.json"
DEFAULT_OUT_JSON = ROOT / "docs/evals/advisor/script_template_matrix_v1.json"
DEFAULT_OUT_MD = ROOT / "docs/evals/advisor/script_template_matrix_v1.md"

# 固定回归划分（首次定义，先于任何结果；正式实验另立预登记）
SPLITS = {
    "dev": {"seeds": [20261801, 20261802, 20261803, 20261804], "games_per_seed": 16},
    "holdout": {"seeds": [20261805, 20261806, 20261807, 20261808], "games_per_seed": 16},
}


def _load(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _fingerprint_key(fp: list[int]) -> tuple[int, ...]:
    return tuple(sorted(int(x) for x in fp))


def _resolve_team_fingerprint(
    team: dict[str, Any], forms_by_name: dict[str, list[dict[str, Any]]]
) -> tuple[list[int] | None, dict[str, Any]]:
    """由队伍配置解析六槽 game_base_conf_id 指纹；歧义/缺项显式 unresolved。"""
    confs: list[int] = []
    unresolved: list[dict[str, Any]] = []
    for pet in team.get("pets", []) or []:
        if not isinstance(pet, dict):
            unresolved.append({"pet": pet, "reason": "pet_not_object"})
            continue
        name = str(pet.get("name") or "").strip()
        form_uid = pet.get("form_uid")
        candidates = forms_by_name.get(name, [])
        if form_uid:
            candidates = [f for f in candidates if f.get("form_uid") == form_uid]
        cids = sorted(
            {
                int(f["game_base_conf_id"])
                for f in candidates
                if f.get("game_base_conf_id") is not None
            }
        )
        if len(cids) > 1:
            prim = sorted(
                {
                    int(f["game_base_conf_id"])
                    for f in candidates
                    if f.get("is_primary_form") and f.get("game_base_conf_id") is not None
                }
            )
            if len(prim) == 1:
                cids = prim
        if len(cids) != 1:
            unresolved.append(
                {
                    "pet": name,
                    "reason": "form_ambiguous" if len(cids) > 1 else "form_unresolved",
                    "candidate_conf_ids": cids,
                }
            )
            continue
        confs.append(cids[0])
    if unresolved:
        return None, {"status": "unresolved", "details": unresolved}
    return sorted(confs), {"status": "resolved", "slots": len(confs)}


def _action_counts(steps: list[dict[str, Any]]) -> collections.Counter[str]:
    counts: collections.Counter[str] = collections.Counter()
    for step in steps:
        for action in step.get("actions") or []:
            if isinstance(action, dict):
                counts[str(action.get("type", "unknown"))] += 1
    return counts


def build_inventory(
    authored_doc: dict[str, Any],
    library_doc: dict[str, Any],
    vocab_doc: dict[str, Any],
    pool_doc: dict[str, Any],
    pets_doc: dict[str, Any],
) -> dict[str, Any]:
    """纯函数：输入四份资产/配置 doc，输出 inventory + matrix 清单。"""
    goals = [
        {"id": str(g.get("id", "")), "name": str(g.get("name", ""))}
        for g in vocab_doc.get("goals", [])
        if isinstance(g, dict) and g.get("id")
    ]
    goal_ids = [g["id"] for g in goals]

    # ── authored 骨架 ─────────────────────────────────────────────────────
    authored_items: list[dict[str, Any]] = []
    authored_goal_counts: collections.Counter[str] = collections.Counter()
    authored_action_counts: collections.Counter[str] = collections.Counter()
    for sk in authored_doc.get("skeletons", []) or []:
        if not isinstance(sk, dict):
            continue
        steps = [s for s in (sk.get("steps") or []) if isinstance(s, dict)]
        sk_goals = [str(s.get("goal", "")) for s in steps]
        authored_goal_counts.update(sk_goals)
        ac = _action_counts(steps)
        authored_action_counts.update(ac)
        fp = [int(x) for x in (sk.get("fingerprint") or [])]
        authored_items.append(
            {
                "id": str(sk.get("id", "")),
                "name": str(sk.get("name", "")),
                "provenance": str(sk.get("provenance", "")),
                "vocab_version": str(sk.get("vocab_version", "")),
                "fingerprint": fp,
                "steps_total": len(steps),
                "goal_sequence": sk_goals,
                "goal_set": sorted(set(sk_goals)),
                "action_counts": dict(sorted(ac.items())),
                "members_total": sum(1 for s in steps if s.get("member")),
                "loadable_by_gamescript_agent": True,
            }
        )

    # ── mined 库 ──────────────────────────────────────────────────────────
    entries = [e for e in (library_doc.get("entries", []) or []) if isinstance(e, dict)]
    mined_goal_counts: collections.Counter[str] = collections.Counter()
    mined_action_counts: collections.Counter[str] = collections.Counter()
    support_dist: collections.Counter[str] = collections.Counter()
    variants_total = 0
    with_actions = 0
    for entry in entries:
        variants = [v for v in (entry.get("variants") or []) if isinstance(v, dict)]
        variants_total += len(variants)
        support_dist[str(entry.get("support", 0))] += 1
        entry_has_actions = False
        for variant in variants:
            steps = [s for s in (variant.get("steps") or []) if isinstance(s, dict)]
            for step in steps:
                mined_goal_counts[str(step.get("goal", ""))] += 1
            ac = _action_counts(steps)
            mined_action_counts.update(ac)
            if sum(ac.values()) > 0:
                entry_has_actions = True
        if entry_has_actions:
            with_actions += 1

    lib_by_fp: dict[tuple[int, ...], dict[str, Any]] = {}
    for idx, entry in enumerate(entries):
        fp = entry.get("fingerprint") or []
        fp_key = _fingerprint_key(fp)
        if not fp_key or fp_key in lib_by_fp:
            continue
        variants = [v for v in (entry.get("variants") or []) if isinstance(v, dict)]
        v0 = variants[0] if variants else {}
        steps = [s for s in (v0.get("steps") or []) if isinstance(s, dict)]
        goals_in_entry = sorted({str(s.get("goal", "")) for s in steps})
        lib_by_fp[fp_key] = {
            "entry_index": idx,
            "support": int(entry.get("support", 0) or 0),
            "sample_insufficient": bool(entry.get("sample_insufficient", False)),
            "variants": len(variants),
            "goals": goals_in_entry,
        }
    mined_loadable_entries = sum(
        1
        for entry in entries
        if any(isinstance(v, dict) for v in (entry.get("variants") or []))
    )

    # ── 队伍指纹解析 ──────────────────────────────────────────────────────
    forms_by_name: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    for pet in pets_doc.get("pets", []) or []:
        if not isinstance(pet, dict):
            continue
        for form in pet.get("forms") or []:
            if not isinstance(form, dict):
                continue
            for nm in {pet.get("name"), form.get("pet_name"), form.get("form_name")}:
                if nm:
                    forms_by_name[str(nm)].append(form)

    authored_by_fp: dict[tuple[int, ...], list[str]] = collections.defaultdict(list)
    for item in authored_items:
        if item["fingerprint"]:
            authored_by_fp[_fingerprint_key(item["fingerprint"])].append(item["id"])

    teams_report: list[dict[str, Any]] = []
    cells: list[dict[str, Any]] = []
    for team in pool_doc.get("teams", []) or []:
        if not isinstance(team, dict):
            continue
        team_id = str(team.get("id", ""))
        pet_names = [
            str(p.get("name", ""))
            for p in (team.get("pets") or [])
            if isinstance(p, dict)
        ]
        fp, resolution = _resolve_team_fingerprint(team, forms_by_name)
        fp_key = _fingerprint_key(fp) if fp else None
        authored_matches = authored_by_fp.get(fp_key, []) if fp_key else []
        mined_match = lib_by_fp.get(fp_key) if fp_key else None
        mined_goal_set = set(mined_match["goals"]) if mined_match else set()
        teams_report.append(
            {
                "team_id": team_id,
                "pet_names": pet_names,
                "fingerprint": fp,
                "fingerprint_resolution": resolution,
                "authored_templates": sorted(authored_matches),
                "mined_entry_index": mined_match["entry_index"] if mined_match else None,
                "mined_entry_support": mined_match["support"] if mined_match else None,
                "mined_variants": mined_match["variants"] if mined_match else 0,
                "mined_goals": sorted(mined_goal_set),
            }
        )
        for goal_id in goal_ids:
            covering_authored = [
                item["id"]
                for item in authored_items
                if item["id"] in authored_matches and goal_id in item["goal_set"]
            ]
            mined_covers = goal_id in mined_goal_set
            if covering_authored:
                status = "ready_authored"
            elif mined_covers:
                status = "ready_mined_adapter"
            else:
                status = "missing_plan_asset"
            mined_entry_index = mined_match["entry_index"] if mined_covers else None
            cells.append(
                {
                    "team_id": team_id,
                    "goal": goal_id,
                    "status": status,
                    "authored_templates": covering_authored,
                    "mined_entry_index": mined_entry_index,
                    "mined_entry_support": mined_match["support"] if mined_covers else None,
                    "mined_skeleton_id": (
                        f"mined_e{mined_entry_index}_v0"
                        if mined_entry_index is not None
                        else None
                    ),
                }
            )

    status_counts = collections.Counter(c["status"] for c in cells)
    per_team_counts: dict[str, dict[str, int]] = {}
    for team in teams_report:
        tid = team["team_id"]
        cnt = collections.Counter(c["status"] for c in cells if c["team_id"] == tid)
        per_team_counts[tid] = dict(sorted(cnt.items()))
    goal_covered_authored = sorted(
        {c["goal"] for c in cells if c["status"] == "ready_authored"}
    )
    goal_covered_mined_only = sorted(
        {c["goal"] for c in cells if c["status"] == "ready_mined_adapter"}
    )
    # 全资产（authored + mined）都没有覆盖的机制；与「某队缺资产」区分。
    all_plan_goals = set(authored_goal_counts) | set(mined_goal_counts)
    goal_missing_global = sorted(set(goal_ids) - all_plan_goals)
    return {
        "schema": "script_template_matrix/v1",
        "inventory": {
            "authored": {
                "count": len(authored_items),
                "items": authored_items,
                "goal_counts": dict(sorted(authored_goal_counts.items())),
                "action_counts": dict(sorted(authored_action_counts.items())),
            },
            "mined": {
                "count": len(entries),
                "variants_total": variants_total,
                "entries_with_actions": with_actions,
                "entries_without_actions": len(entries) - with_actions,
                "support_dist": dict(sorted(support_dist.items(), key=lambda kv: int(kv[0]))),
                "sample_insufficient": sum(
                    1 for e in entries if bool(e.get("sample_insufficient", False))
                ),
                "unresolved_conf_nonempty": sum(
                    1 for e in entries if bool(e.get("unresolved_conf"))
                ),
                "unique_fingerprints": len(lib_by_fp),
                "goal_counts": dict(sorted(mined_goal_counts.items())),
                "action_counts": dict(sorted(mined_action_counts.items())),
                "loadable_by_gamescript_agent": mined_loadable_entries,
                "adapter": "mined_e<entry_index>_v<variant_index>（gamescript_agent::load_mined_skeleton；warning 显式）",
            },
            "teams": teams_report,
        },
        "matrix": {
            "splits": SPLITS,
            "cells": cells,
            "summary": {
                "cells_total": len(cells),
                "status_counts": dict(sorted(status_counts.items())),
                "per_team_status_counts": per_team_counts,
                "goals_covered_authored": goal_covered_authored,
                "goals_covered_mined_only": goal_covered_mined_only,
                "goals_missing_global": goal_missing_global,
                "teams_total": len(teams_report),
                "teams_fingerprint_resolved": sum(
                    1
                    for t in teams_report
                    if t["fingerprint_resolution"].get("status") == "resolved"
                ),
            },
            "notes": [
                "固定 seed 划分只是清单预定义，未跑任何对局；正式实验阈值/判定须先预登记（L1-019）。",
                "mined 条目经 mined→AuthoredSkeletonEntry 适配（mined_e<idx>_v<variant>）可跑 GamescriptAgent；低支持/截断/动作跳过以 warning 显式登记。",
                "队伍指纹解析：显式 form_uid 优先；否则唯一 confId 或 primary form；歧义显式 unresolved 不猜。",
            ],
        },
    }


def render_md(report: dict[str, Any]) -> str:
    inv = report["inventory"]
    mat = report["matrix"]
    s = mat["summary"]
    lines = [
        "# 剧本/阵容模板资产盘点 + 固定 seed 回归矩阵（v1）",
        "",
        "> 工具：`python -I tools/verify/script_template_matrix.py`（只读盘点，不跑对局、不设阈值）",
        "",
        "## 盘点摘要",
        "",
        "| 项 | 值 |",
        "|---|---|",
        f"| authored 骨架 | {inv['authored']['count']}（可直接加载） |",
        f"| mined 条目 | {inv['mined']['count']} 条 / {inv['mined']['variants_total']} 变体（可适配加载 {inv['mined']['loadable_by_gamescript_agent']} 条） |",
        f"| mined 有动作条目 | {inv['mined']['entries_with_actions']} / 空动作 {inv['mined']['entries_without_actions']} |",
        f"| mined support 分布 | `{json.dumps(inv['mined']['support_dist'], ensure_ascii=False)}` |",
        f"| 队伍模板 | {s['teams_total']}（指纹可解析 {s['teams_fingerprint_resolved']}） |",
        f"| 矩阵格 | {s['cells_total']}（`{json.dumps(s['status_counts'], ensure_ascii=False)}`） |",
        "",
        "## authored 骨架",
        "",
    ]
    for item in inv["authored"]["items"]:
        lines.append(
            f"- **{item['id']}** · {item['name']} · provenance={item['provenance']} · "
            f"steps={item['steps_total']} · goals={', '.join(item['goal_set'])} · "
            f"actions=`{json.dumps(item['action_counts'], ensure_ascii=False)}`"
        )
    lines += ["", "## 队伍模板指纹与资产匹配", ""]
    for t in inv["teams"]:
        res = t["fingerprint_resolution"]
        fp = t["fingerprint"]
        lines.append(
            f"- **{t['team_id']}** · fp=`{fp}`（{res.get('status')}）· "
            f"authored={t['authored_templates'] or '无'} · "
            f"mined_entry={t['mined_entry_index'] if t['mined_entry_index'] is not None else '无'}"
            + (
                f"（support={t['mined_entry_support']}，variants={t['mined_variants']}，goals={len(t['mined_goals'])}）"
                if t["mined_entry_index"] is not None
                else ""
            )
        )
        if res.get("status") != "resolved":
            lines.append(f"  - 解析缺口：`{json.dumps(res.get('details'), ensure_ascii=False)}`")
    lines += [
        "",
        "## 固定 seed 划分（预定义，未运行）",
        "",
        f"- dev: `{json.dumps(mat['splits']['dev'])}`",
        f"- holdout: `{json.dumps(mat['splits']['holdout'])}`",
        "",
        "## 阵容模板 × 剧本机制矩阵",
        "",
        "| team | goal | status | authored | mined_entry | mined_skeleton |",
        "|---|---|---|---|---|---|",
    ]
    for cell in mat["cells"]:
        lines.append(
            f"| {cell['team_id']} | {cell['goal']} | {cell['status']} | "
            f"{', '.join(cell['authored_templates']) or '-'} | "
            f"{cell['mined_entry_index'] if cell['mined_entry_index'] is not None else '-'} | "
            f"{cell['mined_skeleton_id'] or '-'} |"
        )
    lines += [
        "",
        "## 缺口 / 下一步",
        "",
        f"- 含 authored 覆盖的机制（任一队 ready）：`{', '.join(s['goals_covered_authored']) or '无'}`",
        f"- 仅 mined 覆盖的格（经 mined 适配器可跑，warning 显式）：`{', '.join(s['goals_covered_mined_only']) or '无'}`",
        f"- 全资产均无覆盖的机制：`{', '.join(s['goals_missing_global']) or '无'}`",
        "- 下一步：按本矩阵跑固定 dev/holdout 回归并回填结果；正式实验先预登记。",
    ]
    return "\n".join(lines) + "\n"


def selftest() -> int:
    authored = {
        "schema_version": 1,
        "skeletons": [
            {
                "id": "sk_a",
                "name": "A",
                "provenance": "authored",
                "vocab_version": "v1",
                "fingerprint": [10, 20],
                "steps": [
                    {"goal": "sweep", "actions": [{"type": "skill", "ref": 1}]},
                    {"goal": "pivot", "actions": [{"type": "switch_in"}]},
                ],
            }
        ],
    }
    library = {
        "entries": [
            {
                "fingerprint": [10, 20],
                "provenance": "mined",
                "sample_insufficient": True,
                "support": 3,
                "variants": [
                    {
                        "steps": [
                            {"goal": "pivot", "actions": [{"type": "skill", "ref": 2}]},
                        ]
                    }
                ],
            }
        ]
    }
    vocab = {
        "goals": [
            {"id": "sweep", "name": "收割"},
            {"id": "pivot", "name": "换人"},
            {"id": "setup_weather", "name": "天气"},
        ]
    }
    pool = {
        "teams": [
            {"id": "t1", "pets": [{"name": "P1"}, {"name": "P2"}]},
        ]
    }
    pets = {
        "pets": [
            {
                "name": "P1",
                "forms": [
                    {"pet_name": "P1", "game_base_conf_id": 20, "is_primary_form": True}
                ],
            },
            {
                "name": "P2",
                "forms": [{"pet_name": "P2", "game_base_conf_id": 10}],
            },
        ]
    }
    report = build_inventory(authored, library, vocab, pool, pets)
    cells = {(c["team_id"], c["goal"]): c["status"] for c in report["matrix"]["cells"]}
    checks = [
        report["inventory"]["authored"]["count"] == 1,
        report["inventory"]["mined"]["count"] == 1,
        report["inventory"]["mined"]["entries_with_actions"] == 1,
        report["inventory"]["mined"]["loadable_by_gamescript_agent"] == 1,
        report["inventory"]["teams"][0]["fingerprint"] == [10, 20],
        cells.get(("t1", "sweep")) == "ready_authored",
        cells.get(("t1", "pivot")) == "ready_authored",
        cells.get(("t1", "setup_weather")) == "missing_plan_asset",
        json.dumps(report, sort_keys=True, ensure_ascii=False)
        == json.dumps(build_inventory(authored, library, vocab, pool, pets), sort_keys=True, ensure_ascii=False),
    ]
    if not all(checks):
        for idx, ok in enumerate(checks):
            if not ok:
                print(f"[selftest] FAIL check#{idx}")
        return 1
    # 仅 mined 覆盖、无 authored 覆盖 ⇒ ready_mined_adapter
    authored2 = {**authored, "skeletons": []}
    report2 = build_inventory(authored2, library, vocab, pool, pets)
    cells2 = {(c["team_id"], c["goal"]): c["status"] for c in report2["matrix"]["cells"]}
    ok2 = cells2.get(("t1", "pivot")) == "ready_mined_adapter"
    if not ok2:
        print(f"[selftest] FAIL mined_status cells={cells2}")
    print(f"[selftest] {'PASS' if ok2 else 'FAIL'}")
    return 0 if ok2 else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="剧本/阵容模板盘点和固定 seed 回归矩阵")
    ap.add_argument("--authored", default=str(DEFAULT_AUTHORED))
    ap.add_argument("--library", default=str(DEFAULT_LIBRARY))
    ap.add_argument("--vocab", default=str(DEFAULT_VOCAB))
    ap.add_argument("--pool", default=str(DEFAULT_POOL))
    ap.add_argument("--pets", default=str(DEFAULT_PETS))
    ap.add_argument("--out-json", default="", help=f"默认 {DEFAULT_OUT_JSON}")
    ap.add_argument("--md", default="", help=f"默认 {DEFAULT_OUT_MD}")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError):
        pass
    if args.selftest:
        return selftest()
    report = build_inventory(
        _load(Path(args.authored)),
        _load(Path(args.library)),
        _load(Path(args.vocab)),
        _load(Path(args.pool)),
        _load(Path(args.pets)),
    )
    out_json = Path(args.out_json) if args.out_json else DEFAULT_OUT_JSON
    out_md = Path(args.md) if args.md else DEFAULT_OUT_MD
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_md.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    out_md.write_text(render_md(report), encoding="utf-8")
    print(json.dumps(report["matrix"]["summary"], ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
