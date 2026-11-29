#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""对位矩阵人审抽样件生成（ADR-068 P1 段一 · CORR-BATTLE-010 人审口径）。

从 matchup_pairs.csv 分层抽样 + 克制表对照，产出 matchup_review_sample.md：
- upset 行：克制表不利方反而获胜（引擎 vs 类型期望的偏离点，人审重点）
- stomp 行：最快击杀（数值压制直证）
- grind 行：最长拉锯（接近均势的对位）
- stride 行：等距步进对照（确定性抽样，不用 RNG 保证可复现）

安全口径：全部路径 Path.resolve() 绝对化（消解 .. 序列）后校验存在性。

用法：python tools/ml/matchup_review_kit.py --pairs <csv> --pool <json> --db <sqlite> --out <md>
"""
import argparse
import csv
import json
import sqlite3
from collections import defaultdict
from pathlib import Path


def resolve_existing(raw: str) -> Path:
    p = Path(raw).resolve()
    if not p.is_file():
        raise SystemExit(f"文件不存在: {p}")
    return p


def resolve_outdir(raw: str) -> Path:
    p = Path(raw).resolve()
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def load_type_chart(db_path: Path):
    conn = sqlite3.connect(str(db_path))
    chart = defaultdict(dict)
    for atk, dfn, mult in conn.execute(
        "select attacking_type, defending_type, multiplier from type_matchups"
    ):
        chart[atk][dfn] = mult
    conn.close()
    return chart


def best_multiplier(skills, defender_types, chart):
    """该精灵对防守方的最佳技能克制倍率（power=0 的状态技跳过）。"""
    best, best_skill = 0.0, ""
    for s in skills or []:
        if not s.get("power"):
            continue
        m = 1.0
        for t in defender_types:
            m *= chart.get(s.get("type", "normal"), {}).get(t, 1.0)
        if m > best:
            best, best_skill = m, s.get("name", "")
    return best, best_skill


def stride_sample(items, n):
    """等距步进抽样（确定性，无 RNG）。"""
    if len(items) <= n:
        return list(items)
    step = len(items) / n
    return [items[min(len(items) - 1, int(i * step))] for i in range(n)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pairs", required=True)
    ap.add_argument("--pool", required=True)
    ap.add_argument("--db", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    pairs_path = resolve_existing(args.pairs)
    pool_path = resolve_existing(args.pool)
    db_path = resolve_existing(args.db)
    out_path = resolve_outdir(args.out)

    chart = load_type_chart(db_path)
    pool = json.loads(pool_path.read_text(encoding="utf-8"))
    rows = list(csv.DictReader(open(pairs_path, encoding="utf-8")))

    # 附类型期望
    enriched = []
    for r in rows:
        pet_a = pool[int(r["i"])]["pets"][int(r["a"])]
        pet_b = pool[int(r["j"])]["pets"][int(r["b"])]
        mult_a, _ = best_multiplier(pet_a["skills"], pet_b.get("types", []), chart)
        mult_b, _ = best_multiplier(pet_b["skills"], pet_a.get("types", []), chart)
        r["mult_a"], r["mult_b"] = mult_a, mult_b
        r["types_a"] = "/".join(pet_a.get("types", []))
        r["types_b"] = "/".join(pet_b.get("types", []))
        winner = int(r["winner"])
        # upset：胜方最佳克制倍率 < 败方（类型不利却赢了）
        r["upset"] = (winner == 0 and mult_a < mult_b) or (winner == 1 and mult_b < mult_a)
        enriched.append(r)

    decided = [r for r in enriched if r["winner"] in ("0", "1")]
    by_margin = sorted(decided, key=lambda r: abs(int(r["damage_a"]) - int(r["damage_b"])))
    by_turns = sorted(decided, key=lambda r: -int(r["turns"]))

    def fmt(r):
        w = r["pet_a"] if r["winner"] == "0" else r["pet_b"]
        return (
            f"| {r['label_i']} #{int(r['a'])+1} {r['pet_a']}（{r['trait_a']}·{r['types_a']}）"
            f" | {r['label_j']} #{int(r['b'])+1} {r['pet_b']}（{r['trait_b']}·{r['types_b']}）"
            f" | {r['mult_a']:.2f} / {r['mult_b']:.2f}"
            f" | **{w}** | {r['turns']}"
            f" | {r['damage_a']} / {r['damage_b']}"
            f" | {r['top_skill_a']} / {r['top_skill_b']} |"
        )

    sample_upset = [r for r in decided if r["upset"]][:8]
    sample_stomp = by_margin[:6]
    sample_grind = by_turns[:6]
    sample_stride = stride_sample(decided, 6)

    header = (
        "| 我方（阵容#槽 特性·属性） | 敌方（阵容#槽 特性·属性） "
        "| 克制期望(我/敌) | 引擎判胜 | 回合 | 总伤(我/敌) | 最高伤技能(我/敌) |"
    )
    lines = [
        "# 对位矩阵人审抽样件（ADR-068 P1 段一）",
        "",
        f"- 数据源：`{pairs_path}`（{len(rows)} 单挑）",
        "- 请逐行核对：**引擎判定的胜方是否符合你对游戏规则的理解**；不符合的行请标注并说明疑点（将以黄金回放逐机制复核）。",
        "- 「克制期望」列 = 双方最佳攻击技能对该防守方属性组合的克制倍率（克制表为准）；",
        "  upset 行 = 类型不利方获胜，是**特性/机制干预**的候选证据（非必然错误）。",
        "",
        "## A. 类型偏离行（upset · 人审重点）",
        "",
        header,
        "|---|---|---|---|---|---|---|",
        *[fmt(r) for r in sample_upset],
        "",
        "## B. 数值压制行（stomp · 最大伤害差）",
        "",
        header,
        "|---|---|---|---|---|---|---|",
        *[fmt(r) for r in sample_stomp],
        "",
        "## C. 拉锯行（grind · 最长回合）",
        "",
        header,
        "|---|---|---|---|---|---|---|",
        *[fmt(r) for r in sample_grind],
        "",
        "## D. 等距对照行（stride）",
        "",
        header,
        "|---|---|---|---|---|---|---|",
        *[fmt(r) for r in sample_stride],
    ]
    out_path.write_text("\n".join(lines), encoding="utf-8")
    print(f"人审抽样件 → {out_path}（upset {len(sample_upset)} / stomp {len(sample_stomp)} / grind {len(sample_grind)} / stride {len(sample_stride)}）")
    print(f"upset 总数：{sum(1 for r in decided if r['upset'])} / {len(decided)}")


if __name__ == "__main__":
    main()
