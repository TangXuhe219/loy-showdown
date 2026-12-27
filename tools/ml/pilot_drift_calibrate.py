# -*- coding: utf-8 -*-
"""ADR-569 批3：规则漂移候选反解器（离线、只读、不改码——拍板权在人）。

输入 = triage 逐组收集（`pilot_a_table2_triage.analyze(collect_groups=True)`，
与账单生成器同源）。对每个出现 diff 组的技能做**比例反解**：

  引擎公式 raw 对有效威力线性 ⇒ 存在倍率 r 使 floor(raw_g × r) == 观测_g。
  对该技能在语料里的**所有**组（含精确组）求区间交集
  r ∈ ∩[O_g/raw_g, (O_g+1)/raw_g)：
  - 交集非空 ⇒ 存在单一比例解释该技能全部可比组 ⇒ 候选成立
    （r>1 = 游戏比引擎高（如档位表改版），r<1 = 反之）；
  - 交集为空 ⇒ 该技能的偏差不是单一比例能解释（多因/需逐例归因）。

判定语义（离线口径同 triage）：diff==0 = exact；|diff|≤1 = within1（rounding）；
其余 = diff。候选必须：修掉至少一个 diff 组、不把任何 exact 组打坏。
多段/多事件组不进线性反解（无法线性化），登记为 unverified。

产物：
- `docs/evals/lineup/drift_calibration_candidates_v1.json`（机器可读 + 证据组）
- 同名 `.md`（人读候选表；确认后走引擎修复，修完重跑对拍自动关桶）。

用法：
    python tools/ml/pilot_drift_calibrate.py                # 全量
    python tools/ml/pilot_drift_calibrate.py --min-diff 1   # 至少修 N 组才算候选
"""

from __future__ import annotations

import argparse
import collections
import json
import math
import sys
from pathlib import Path

import pilot_a_table2_triage as triage
import pilot_a_table2_spike as spike

OUT_JSON = spike.ROOT / "docs/evals/lineup/drift_calibration_candidates_v1.json"
OUT_MD = spike.ROOT / "docs/evals/lineup/drift_calibration_candidates_v1.md"


def _linear_groups(groups: list[dict]) -> list[dict]:
    """可线性反解的组：kind∈{exact,diff}、单事件（hit_count==1，三段以上另归 unverified）、
    且 formula 齐全（rawDamage>0）。within1 的 rounding 组也算 diff 侧证据（修好即消失）。"""
    out = []
    for g in groups:
        if g.get("kind") not in ("exact", "diff"):
            continue
        f = g.get("formula") or {}
        raw = f.get("rawDamage")
        if not isinstance(raw, (int, float)) or raw <= 0:
            continue
        if g.get("hit_count") != 1:
            continue
        out.append(g)
    return out


def _ratio_interval(raw: float, target: int) -> tuple[float, float]:
    """floor(raw × r) == target 的 r 区间 [lo, hi)。"""
    return target / raw, (target + 1) / raw


def _intersect(a: tuple[float, float], b: tuple[float, float]) -> tuple[float, float] | None:
    lo, hi = max(a[0], b[0]), min(a[1], b[1])
    return (lo, hi) if lo < hi else None


def calibrate_skill(groups: list[dict]) -> dict:
    """对单技能做比例反解。返回候选记录（verdict: candidate|no_single_ratio|insufficient）。"""
    lin = _linear_groups(groups)
    diff_groups = [g for g in lin if g["kind"] == "diff" and not g.get("within1")]
    unverified = [
        {"turn": g["turn"], "reason": "multi_hit_or_no_formula"}
        for g in groups
        if g not in lin and g.get("kind") in ("exact", "diff")
    ]
    if not diff_groups or not lin:
        return {"verdict": "insufficient", "diff_groups": len(diff_groups), "linear_groups": len(lin),
                "unverified": unverified}

    # 交集从所有可比组（exact + diff + within1）出发：候选必须解释全部。
    inter: tuple[float, float] | None = None
    for g in lin:
        raw = g["formula"]["rawDamage"]
        target = int(g["observed"])
        itv = _ratio_interval(raw, target)
        inter = itv if inter is None else _intersect(inter, itv)
        if inter is None:
            break

    exact_n = sum(1 for g in lin if g["kind"] == "exact")
    fixed = sum(1 for g in diff_groups if not g.get("within1"))
    within1_n = sum(1 for g in lin if g.get("within1"))

    result: dict = {
        "linear_groups": len(lin),
        "exact_groups": exact_n,
        "diff_groups": len(diff_groups),
        "within1_groups": within1_n,
        "fixable_diff_groups": fixed,
        "unverified": unverified,
    }
    if inter is None:
        result["verdict"] = "no_single_ratio"
        return result

    lo, hi = inter
    # 中位数式代表值：取区间内 0.05 粒度居中点（人读用；区间本身才是数学真值）。
    mid = (lo + hi) / 2
    result["verdict"] = "candidate" if fixed >= 1 else "no_fix_needed"
    result["ratio_interval"] = {"lo": lo, "hi": hi, "mid": mid}
    # 隐含有效威力（比例 × 引擎 ep）区间，供对到「档位/固定威力」规则改动人读。
    result["examples"] = [
        {
            "turn": g["turn"],
            "actor": g.get("actor"),
            "defender": g.get("defender"),
            "engine": g.get("engine"),
            "observed": g.get("observed"),
            "kind": g.get("kind"),
            "within1": bool(g.get("within1")),
            "formula": g.get("formula"),
            "tags": g.get("tags"),
            "unmapped_present": g.get("unmapped_present"),
        }
        for g in lin[:12]
    ]
    return result


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--events", type=Path, default=spike.EVENTS)
    ap.add_argument("--decisions", type=Path, default=spike.DECISIONS)
    ap.add_argument("--cache-dir", type=Path, default=triage.DEFAULT_CACHE)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--min-fix", type=int, default=1, help="至少修 N 个 diff 组才列候选")
    args = ap.parse_args()

    triage_args = argparse.Namespace(
        events=args.events, decisions=args.decisions, cache_dir=args.cache_dir,
        limit=args.limit, rosters=spike.ROSTERS,
        out_json=Path("D:/VscodeWorkspace/_loy_teardown/_calib_triage_tmp.json"),
        out_md=Path("D:/VscodeWorkspace/_loy_teardown/_calib_triage_tmp.md"),
    )
    out = triage.analyze(triage_args, collect_groups=True)
    group_details = out.get("group_details") or {}

    # 技能键 → 组列表（跨局聚合；键 = 归一技能 id）。
    by_skill: dict[str, dict] = collections.defaultdict(
        lambda: {"skill_name": None, "groups": []})
    for b, groups in group_details.items():
        for g in groups:
            if g.get("kind") not in ("exact", "diff"):
                continue
            key = str(g.get("skill_key"))
            entry = by_skill[key]
            entry["groups"].append({**g, "battle": b})
            if not entry["skill_name"] and g.get("skill_name"):
                entry["skill_name"] = g["skill_name"]

    candidates = []
    rejected = []
    for key, entry in by_skill.items():
        res = calibrate_skill(entry["groups"])
        rec = {"skill_key": key, "skill_name": entry["skill_name"], **res}
        if res["verdict"] == "candidate" and res.get("fixable_diff_groups", 0) >= args.min_fix:
            candidates.append(rec)
        elif res["verdict"] == "candidate":
            rejected.append({**rec, "reject_reason": f"fix<{args.min_fix}"})
        else:
            rejected.append(rec)

    candidates.sort(key=lambda c: -(c.get("fixable_diff_groups") or 0))
    res_out = {
        "schema": "drift_calibration_candidates/v1",
        "generated": "2026-12-27",
        "status": "read_only_candidate_generation_not_autofix",
        "sample": {
            "skills_with_diff": sum(1 for r in by_skill.values()
                                    if any(g["kind"] == "diff" for g in r["groups"])),
            "candidates": len(candidates),
            "rejected": len(rejected),
        },
        "candidates": candidates,
        "rejected": rejected,
        "compliance": "✅ L1-019（反解只出候选+证据，不改码；拍板权在人）",
    }
    OUT_JSON.write_text(json.dumps(res_out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    lines = [
        "# ADR-569 批3 · 规则漂移候选反解（人读候选表）",
        "",
        f"- 有 diff 的技能 {res_out['sample']['skills_with_diff']} 个；"
        f"单一比例候选 **{len(candidates)}** 个；其余 {len(rejected)} 个（多因/证据不足/低于阈值）。",
        "- 候选语义：存在倍率 r 使 `floor(引擎raw × r) == 观测` 对该技能**全部可比组**成立"
        "（含精确组不被打坏）——r 即「游戏当前数值 / 引擎当前数值」的隐含比例，"
        "人工确认对应哪条规则改动后修引擎，修完重跑对拍自动关桶。",
        "- 只读候选生成：不自动改码（L1-019）；多段/多事件组标 unverified 不进反解。",
        "",
        "## 候选表（按可修 diff 组数降序）",
        "",
        "| 技能 | 比例区间 | 可修 diff | exact 保持 | within1 | 组数 |",
        "|---|---|---:|---:|---:|---:|",
    ]
    for c in candidates[:40]:
        itv = c.get("ratio_interval") or {}
        lines.append(
            f"| {c.get('skill_name') or c['skill_key']} "
            f"| {itv.get('lo', 0):.4f} ~ {itv.get('hi', 0):.4f} "
            f"| {c.get('fixable_diff_groups', 0)} | {c.get('exact_groups', 0)} "
            f"| {c.get('within1_groups', 0)} | {c.get('linear_groups', 0)} |"
        )
    lines += [
        "",
        "## 落选原因分布",
        "",
    ]
    by_verdict = collections.Counter(r["verdict"] for r in rejected)
    for v, n in by_verdict.most_common():
        lines.append(f"- `{v}`：{n}")
    lines += ["", res_out["compliance"], ""]
    OUT_MD.write_text("\n".join(lines), encoding="utf-8")

    sys.stdout.reconfigure(encoding="utf-8")
    print(f"skills_with_diff={res_out['sample']['skills_with_diff']} "
          f"candidates={len(candidates)} rejected={len(rejected)}")
    for c in candidates[:12]:
        itv = c.get("ratio_interval") or {}
        print(f"  [candidate] {c.get('skill_name') or c['skill_key']}: "
              f"r∈[{itv.get('lo', 0):.4f},{itv.get('hi', 0):.4f}) "
              f"fix={c.get('fixable_diff_groups')} exact={c.get('exact_groups')}")
    print(f"out -> {OUT_JSON}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
