#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""技能分能耗锚定分析（探索性只读，2026-10-22）。

假设（用户 2026-10-22 提出）：MOBA 装备定价（长剑 300 块 = 15 攻）之所以能换算，
是因为开发者用统一货币（金币）给一切标了价；洛克王国里开发者唯一统一标价的资源是
**能耗**（584 技全部有 cost）。因此可以：
  1. 用「真白板技能」（只有基础数值、无任何附加效果）锚定「能耗 → 基准价值」汇率；
  2. 其余技能的价值 = 同能耗基准价值 + 效果溢价；
  3. 用 ADR-115 三态反馈（low/ok/high）交叉验证溢价是否被公式系统性低估/高估。

本脚本是**探索性分析**（只读 skills.json / skill_scores.json / 反馈 TSV，不改任何产品
代码、不回写数据）；结论只作校准依据，常数修订仍走 ADR-115 P2 人工拍板。

用法：
  python tools/skill_energy_anchor_analysis.py \
      --feedback tools/_out/skill_calib_20261022/skill_feedback.tsv
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKILLS_JSON = ROOT / "assets" / "seed_data" / "skills.json"
SCORES_JSON = ROOT / "assets" / "seed_data" / "skill_scores.json"

# 真白板描述白名单：只允许「纯伤害句」或「纯减伤+应对攻击句」，其余（含隐藏机制）一律出局。
# 实际语料两种句式：「对敌方精灵造成物理伤害。」/「造成物伤。」
PURE_ATTACK_DESC = re.compile(r"^(对敌方精灵)?造成(物理|魔法|物|魔)伤(害)?。?$")
PURE_DEFENSE_DESC = re.compile(r"^减伤(\d+)%，<desc_id=1016>应对攻击</>。?$")


def load_json(path: Path):
    with path.open(encoding="utf-8") as f:
        return json.load(f)


def power_of(skill: dict):
    p = skill.get("power")
    return p.get("value") if isinstance(p, dict) else p


def is_plain_attack(skill: dict) -> bool:
    """结构化字段全空 + 描述是纯伤害句（排除彗星/重击/山火类隐藏机制）。"""
    return (
        skill["category"] in ("physical", "magical")
        and power_of(skill)
        and not skill.get("max_hits")
        and skill.get("priority", 0) == 0
        and skill.get("self_cooldown", 0) == 0
        and skill.get("counter_type", "none") == "none"
        and not skill.get("has_additional_effects")
        and not skill.get("has_burst")
        and not skill.get("is_combo")
        and not skill.get("is_interrupt")
        and not skill.get("is_charge_skill")
        and not skill.get("is_swift")
        and skill.get("transmission", 0) == 0
        and PURE_ATTACK_DESC.match(skill.get("description", "").strip()) is not None
    )


def is_plain_defense(skill: dict) -> bool:
    """减伤+应对攻击、无第三句（排除硬化/不动如山/无畏之心等附加机制）。"""
    return (
        skill["category"] == "defense"
        and not skill.get("has_additional_effects")
        and skill.get("counter_type", "none") == "none"
        and skill.get("self_cooldown", 0) == 0
        and PURE_DEFENSE_DESC.match(skill.get("description", "").strip()) is not None
    )


def median_by_cost(skills: list[dict], value_fn) -> dict[int, dict]:
    buckets: dict[int, list[float]] = defaultdict(list)
    for s in skills:
        v = value_fn(s)
        if v is not None:
            buckets[s["cost"]["base"]].append(float(v))
    out = {}
    for c in sorted(buckets):
        vals = buckets[c]
        out[c] = {"n": len(vals), "median": statistics.median(vals),
                  "min": min(vals), "max": max(vals)}
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="技能分能耗锚定探索分析")
    ap.add_argument("--feedback", help="skill_feedback TSV（export_skill_feedback.py 产物）")
    ap.add_argument("--top", type=int, default=15, help="效果溢价 Top/Bottom 列表长度")
    args = ap.parse_args()

    skills = load_json(SKILLS_JSON)["skills"]
    scores_doc = load_json(SCORES_JSON)
    scores = {s["id"]: s for s in scores_doc["skills"]}
    print(f"skills={len(skills)}  score_version_unix={scores_doc.get('generated_at_unix')}")

    # ---- 1. 真白板锚圈定 ----
    anchors_atk = [s for s in skills if is_plain_attack(s)]
    anchors_def = [s for s in skills if is_plain_defense(s)]
    print(f"\n[1] 真白板锚：攻击 {len(anchors_atk)} / 防御 {len(anchors_def)}")

    atk_curve = median_by_cost(anchors_atk, power_of)
    def_curve = median_by_cost(anchors_def, lambda s: s.get("defense_damage_reduction"))
    util_curve_atk = median_by_cost(anchors_atk, lambda s: scores.get(s["id"], {}).get("utility"))
    util_curve_def = median_by_cost(anchors_def, lambda s: scores.get(s["id"], {}).get("utility"))

    print("\n[2] 攻击锚：能耗 → 威力（基准汇率）")
    print("  cost |  n  | 威力中位(min~max)   | 当前公式utility中位")
    for c, d in atk_curve.items():
        u = util_curve_atk.get(c, {})
        print(f"  {c:4d} | {d['n']:3d} | {d['median']:6.0f} ({d['min']:.0f}~{d['max']:.0f})"
              f"      | {u.get('median', float('nan')):.1f}")
    marg = []
    cs = sorted(atk_curve)
    for a, b in zip(cs, cs[1:]):
        dp = atk_curve[b]["median"] - atk_curve[a]["median"]
        marg.append(dp / (b - a))
    if marg:
        print(f"  边际汇率（相邻档威力中位差/能耗差）: "
              + ", ".join(f"{m:.0f}" for m in marg) + " 威力/能耗")

    print("\n[3] 防御锚：能耗 → 减伤比例")
    for c, d in def_curve.items():
        u = util_curve_def.get(c, {})
        print(f"  cost={c} n={d['n']} 减伤中位={d['median']:.2f} ({d['min']:.2f}~{d['max']:.2f})"
              f"  utility中位={u.get('median', float('nan')):.1f}")

    # ---- 4. 全量价值比：utility ÷ 同能耗基准 ----
    # 基准 = 真白板攻击锚同能耗 utility 中位（能耗=通用货币，跨类别可比，用户反馈
    # 「起码要比2能耗基准技能分高吧」即此口径）；防御技优先用防御锚（减伤型基准）。
    # 同能耗无锚时向最近能耗档取值。
    def nearest_utility(curve: dict, cost: int):
        if not curve:
            return None
        cs2 = sorted(curve)
        nearest = min(cs2, key=lambda c: (abs(c - cost), c))
        return curve[nearest]["median"]

    def baseline_utility(cat: str, cost: int):
        if cat == "defense" and util_curve_def:
            return nearest_utility(util_curve_def, cost), "def"
        if util_curve_atk:
            return nearest_utility(util_curve_atk, cost), "atk"
        return None, None

    rows = []
    for s in skills:
        sc = scores.get(s["id"])
        if not sc:
            continue
        bu, src = baseline_utility(s["category"], s["cost"]["base"])
        if bu is None or bu <= 0:
            continue
        rows.append({
            "id": s["id"], "name": s["name"], "cat": s["category"],
            "cost": s["cost"]["base"], "utility": sc["utility"], "score": sc["score"],
            "baseline_u": bu, "src": src, "ratio": sc["utility"] / bu,
            "premium": sc["utility"] - bu,
        })
    rows.sort(key=lambda r: -r["ratio"])
    print(f"\n[4] 价值比（utility÷同能耗锚基准）n={len(rows)}（状态技无锚未计）")
    print(f"  溢价 Top{args.top}:")
    for r in rows[:args.top]:
        print(f"    {r['ratio']:6.2f}x  cost={r['cost']} u={r['utility']:7.1f} base={r['baseline_u']:5.1f}"
              f"  {r['name']}（{r['cat']}）")
    print(f"  贬值 Bottom{args.top}:")
    for r in rows[-args.top:]:
        print(f"    {r['ratio']:6.2f}x  cost={r['cost']} u={r['utility']:7.1f} base={r['baseline_u']:5.1f}"
              f"  {r['name']}（{r['cat']}）")

    # ---- 5. 反馈交叉验证 ----
    if args.feedback:
        fb_path = Path(args.feedback)
        lines = fb_path.read_text(encoding="utf-8-sig").splitlines()
        hdr = lines[0].split("\t")
        fbs = [dict(zip(hdr, ln.split("\t"))) for ln in lines[1:] if ln.strip()]
        print(f"\n[5] 三态反馈交叉 n={len(fbs)}")
        by_v = defaultdict(list)
        for f in fbs:
            sid = int(f["skill_id"])
            r = next((x for x in rows if x["id"] == sid), None)
            sk = next((x for x in skills if x["id"] == sid), None)
            if r is None or sk is None:
                by_v[f["verdict"]].append((f, None, None))
                continue
            # 效果丰富度：效果原子非零计数
            eff = (scores.get(sid) or {}).get("effects") or {}
            eff_n = sum(
                1 for k, v in eff.items()
                if k not in ("skill_id", "skill_name", "registered") and v
                and v != {} and v != 0 and v != 0.0 and v is not False
            )
            by_v[f["verdict"]].append((f, r, eff_n))

        for v in ("low", "ok", "high"):
            group = by_v.get(v, [])
            ratios = [r["ratio"] for _, r, _ in group if r]
            prems = [r["premium"] for _, r, _ in group if r]
            effs = [e for _, _, e in group if e is not None]
            label = {"low": "评低了(公式分偏低)", "ok": "准", "high": "评高了(公式分偏高)"}[v]
            print(f"\n  [{v}] {label}: {len(group)} 条")
            if ratios:
                print(f"    价值比 mean={statistics.mean(ratios):.2f}  median={statistics.median(ratios):.2f}")
                print(f"    效果溢价 mean={statistics.mean(prems):.1f}  效果原子数 mean={statistics.mean(effs):.1f}")
            for f, r, e in group:
                if not r:
                    print(f"    ? {f['skill_name']}（不在锚定可比集） verdict={v} reason={f.get('reason','')[:40]}")
                else:
                    print(f"    ratio={r['ratio']:5.2f} prem={r['premium']:+7.1f} eff={e} "
                          f"cost={r['cost']} {r['name']} | seen={f.get('seen_score')} now={r['score']}"
                          f" | {f.get('reason', '')[:36]}")
        # 关键假设检验：verdict=low 的价值比是否低于 verdict=high（低=被低估应有高溢价潜力）
        lows = [r["ratio"] for _, r, _ in by_v.get("low", []) if r]
        highs = [r["ratio"] for _, r, _ in by_v.get("high", []) if r]
        if lows and highs:
            print(f"\n  [假设检验] low组价值比mean={statistics.mean(lows):.2f}"
                  f" vs high组={statistics.mean(highs):.2f}"
                  f"  （预期：low组偏低=效果被低估, high组偏高=白板/弱效果被高估）")
            lown = [e for _, _, e in by_v.get("low", []) if e is not None]
            highn = [e for _, _, e in by_v.get("high", []) if e is not None]
            print(f"           low组效果原子mean={statistics.mean(lown):.1f}"
                  f" vs high组={statistics.mean(highn):.1f}")

    print("\n[done] 本分析为探索性只读产物，不构成常数修订；修订走 ADR-115 P2 人工拍板。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
