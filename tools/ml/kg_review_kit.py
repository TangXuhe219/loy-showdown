#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""段二剧本人审材料导出（ADR-068 P2 人审闸 · P1 人审同款格式）。

从 kgfull_engineplan_report.json 分层抽样：质变对（Δ≥0.99）/ 高价值对
（0.3≤Δ<0.99）/ 轻微过拟合对（Δ<0）/ 随机对照，各取 Top-N，产 markdown。
人审问题：①最优序是否符合你的游戏理解；②0%→100% 的翻盘机制是否真实
（首发克制规避）；③过拟合对的剧本是否「看着就不对」。
"""
import argparse
import json
from pathlib import Path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--kg", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--top-n", type=int, default=12)
    args = ap.parse_args()

    kg = json.loads(Path(args.kg).resolve().read_text(encoding="utf-8"))
    pbs = kg["playbooks"]

    qcd = sorted([p for p in pbs if p["delta"] >= 0.99], key=lambda p: -p["delta"])
    high = sorted([p for p in pbs if 0.3 <= p["delta"] < 0.99], key=lambda p: -p["delta"])
    neg = sorted([p for p in pbs if p["delta"] < 0], key=lambda p: p["delta"])
    rest = [p for p in pbs if 0 < p["delta"] < 0.3]
    stride = rest[:: max(1, len(rest) // 6)][:6]

    def fmt(p):
        return (
            f"| {p['label_i']}（#{p['i']}） | {p['label_j']}（#{p['j']}） "
            f"| {'→'.join(map(str, p['best_order']))} "
            f"| {p['slot_win_rate']:.0%} | **{p['best_win_rate']:.0%}** "
            f"| {p['delta']:+.2f} | {p['sweep_turns']} |"
        )

    header = "| 我方（阵容） | 敌方（阵容） | 剧本序（首发→换人序） | 槽序胜率 | 剧本胜率 | Δ | 扫描局回合 |"
    sep = "|---|---|---|---|---|---|---|"

    lines = [
        "# 段二出场序剧本 · 人审材料（ADR-068 P2）",
        "",
        f"- 数据源：`{Path(args.kg).name}`（{len(pbs)} 阵容对，60 队池全两两；",
        "  受控协议 = 同引擎同种子仅出场序不同，评估 = 10 配对种子样本外胜率）",
        "- 请复核：① 剧本序是否符合你的游戏理解（首发避克 / 养杀序）；",
        "  ② 质变对（槽序 0%→剧本 100%）的翻盘机制是否真实；",
        "  ③ 负 Δ 行的剧本是否「看着就不对」（扫描过拟合样本）。",
        "",
        f"## A. 质变对 Δ≥0.99（{len(qcd)} 对，取 Top {args.top_n}）",
        "",
        header,
        sep,
        *[fmt(p) for p in qcd[: args.top_n]],
        "",
        f"## B. 高价值对 0.3≤Δ<0.99（{len(high)} 对，取 Top {args.top_n}）",
        "",
        header,
        sep,
        *[fmt(p) for p in high[: args.top_n]],
        "",
        f"## C. 轻微过拟合对 Δ<0（{len(neg)} 对，全量）",
        "",
        header,
        sep,
        *[fmt(p) for p in neg[: args.top_n * 2]],
        "",
        "## D. 等距对照（0<Δ<0.3）",
        "",
        header,
        sep,
        *[fmt(p) for p in stride],
    ]
    Path(args.out).resolve().write_text("\n".join(lines), encoding="utf-8")
    print(f"人审材料 → {args.out}")
    print(
        f"分布: 质变 {len(qcd)} / 高价值 {len(high)} / 负Δ {len(neg)} / "
        f"微正 {len(rest)} / 持平(Δ=0) {sum(1 for p in pbs if p['delta'] == 0)}"
    )


if __name__ == "__main__":
    main()
