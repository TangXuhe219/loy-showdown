#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""enemy_prediction_rows.jsonl 对账：军师敌方预测 vs 实际动作的命中率/校准报告。

2026-12-23 命中素材批（用户拍板「预测命中作为长期素材」）的读侧——只读观测，
不回写任何文件；红线（ADR-140/179 observed）：敌方实际动作只作评估真值/教师标签，
不进学生输入特征。

用法：
  python tools/ml/prediction_hit_report.py                # 默认路径（%APPDATA%/com.loyshowdown.desktop）
  python tools/ml/prediction_hit_report.py --rows <jsonl> # 显式指定行文件（候选包/隔离根取证常用）
  python tools/ml/prediction_hit_report.py --json         # 机读输出（登记/趋势图消费）

行 schema（与 desktop/src-tauri/src/assistant_prediction_rows.rs 的闸同源）：
  predict: {ts, session, seq, turn, proto_round?, fp?, kind, source, predictions[]}
  actual : {ts, session, seq, turn, proto_round?, fp?, kind, source,
            enemy_actual{action_id,name}, hit_top1, hit_rank}
join key = (session, seq)。hit 已在落行时算好（hit_top1/hit_rank）；本脚本复核 +
聚合：缺口（predict 无 actual）、hit@1/@k、top1 置信分桶校准、按 session 分解。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import defaultdict
from typing import Any

DEFAULT_DATA_DIR = os.path.join(
    os.environ.get("APPDATA", os.path.expanduser("~")), "com.loyshowdown.desktop"
)
ROWS_FILE = "enemy_prediction_rows.jsonl"

# top1 置信分桶（校准看「说 60% 的那批实际对了多少」）。
CONF_BUCKETS = [(0.0, 0.3), (0.3, 0.5), (0.5, 0.7), (0.7, 0.9), (0.9, 1.01)]


def load_rows(path: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    bad = 0
    with open(path, "r", encoding="utf-8") as f:
        for ln, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                bad += 1
                print(f"[warn] 第 {ln} 行不是合法 JSON，跳过", file=sys.stderr)
                continue
            if not isinstance(obj, dict) or "kind" not in obj or "session" not in obj:
                bad += 1
                print(f"[warn] 第 {ln} 行缺 kind/session，跳过", file=sys.stderr)
                continue
            rows.append(obj)
    if bad:
        print(f"[warn] 共 {bad} 行损坏/不合规被跳过", file=sys.stderr)
    return rows


def build_report(rows: list[dict[str, Any]]) -> dict[str, Any]:
    predicts: dict[tuple[str, Any], dict[str, Any]] = {}
    dup_predicts = 0
    actuals: list[dict[str, Any]] = []
    per_session: dict[str, dict[str, int]] = defaultdict(lambda: {"predict": 0, "paired": 0, "hit1": 0})

    for r in rows:
        if r.get("kind") == "predict":
            per_session[str(r.get("session"))]["predict"] += 1
            key = (r.get("session"), r.get("seq"))
            if key in predicts:
                # 同键重复 predict = 落盘缺陷（TS 侧已按 seq 去重）；保留首行、计数告警。
                dup_predicts += 1
                continue
            predicts[key] = r
        elif r.get("kind") == "actual":
            actuals.append(r)

    paired = 0
    unpaired_actuals = 0
    hit1 = 0
    hitk: dict[int, int] = defaultdict(int)
    ranks: list[int] = []
    miss = 0
    # 校准：实际动作在榜内的「预测概率」均值 + top1 置信分桶。
    prob_of_actual: list[float] = []
    bucket_hit: dict[str, int] = defaultdict(int)
    bucket_total: dict[str, int] = defaultdict(int)
    proto_round_mismatch = 0

    for a in actuals:
        key = (a.get("session"), a.get("seq"))
        p = predicts.pop(key, None)
        if p is None:
            unpaired_actuals += 1
            continue
        paired += 1
        s = per_session[str(key[0])]
        s["paired"] += 1
        pr, ar = p.get("proto_round"), a.get("proto_round")
        if pr is not None and ar is not None and pr != ar:
            proto_round_mismatch += 1
        if a.get("hit_top1") is True:
            hit1 += 1
            s["hit1"] += 1
        rank = a.get("hit_rank")
        if isinstance(rank, int) and rank >= 1:
            ranks.append(rank)
            for k in (2, 3):
                if rank <= k:
                    hitk[k] += 1
            preds = p.get("predictions") or []
            if 1 <= rank <= len(preds):
                prob = preds[rank - 1].get("probability")
                if isinstance(prob, (int, float)):
                    prob_of_actual.append(float(prob))
        else:
            miss += 1
        # top1 置信分桶（配对行才进——校准必须对着实际结果算；桶中点近似「声明置信」）。
        preds = p.get("predictions") or []
        if preds:
            top = preds[0].get("probability")
            if isinstance(top, (int, float)):
                for lo, hi in CONF_BUCKETS:
                    if lo <= float(top) < hi:
                        b = f"{lo:.1f}-{hi:.1f}"
                        bucket_total[b] += 1
                        if a.get("hit_top1") is True:
                            bucket_hit[b] += 1
                        break
    gaps = len(predicts)  # 剩余未配 predict = 缺口（错过收束窗口/收束归一失败被丢弃）

    calibration = []
    for lo, hi in CONF_BUCKETS:
        b = f"{lo:.1f}-{hi:.1f}"
        n = bucket_total[b]
        calibration.append({
            "bucket": b,
            "n": n,
            "claimed_top1_mid": round((lo + min(hi, 1.0)) / 2, 2),
            "empirical_hit1": round(bucket_hit[b] / n, 4) if n else None,
        })

    return {
        "rows_total": len(rows),
        "predict_rows": sum(1 for r in rows if r.get("kind") == "predict"),
        "actual_rows": len(actuals),
        "dup_predict_rows": dup_predicts,
        "paired": paired,
        "gap_predict_without_actual": gaps,
        "unpaired_actual": unpaired_actuals,
        "proto_round_mismatch": proto_round_mismatch,
        "hit_at_1": hit1,
        "hit_at_1_rate": round(hit1 / paired, 4) if paired else None,
        "hit_at_2": hitk[2],
        "hit_at_3": hitk[3],
        "hit_at_3_rate": round(hitk[3] / paired, 4) if paired else None,
        "miss_out_of_list": miss,
        "mean_rank_when_listed": round(sum(ranks) / len(ranks), 3) if ranks else None,
        "mean_prob_of_actual": round(sum(prob_of_actual) / len(prob_of_actual), 4) if prob_of_actual else None,
        "calibration_top1": calibration,
        "per_session": {k: v for k, v in sorted(per_session.items())},
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="军师敌方预测 vs 实际动作对账报告（只读）")
    ap.add_argument("--rows", default=os.path.join(DEFAULT_DATA_DIR, ROWS_FILE),
                    help="enemy_prediction_rows.jsonl 路径（默认 %%APPDATA%% 数据根下；候选包/隔离根取证请显式传）")
    ap.add_argument("--json", action="store_true", help="机读 JSON 输出")
    args = ap.parse_args()

    if not os.path.isfile(args.rows):
        print(f"[error] 找不到行文件：{args.rows}（还没打过局/未出包验证属正常）", file=sys.stderr)
        return 2
    rows = load_rows(args.rows)
    p = build_report(rows)
    if args.json:
        print(json.dumps(p, ensure_ascii=False, indent=2))
        return 0
    print(f"行文件：{args.rows}")
    print(f"predict 行：{p['predict_rows']}（重复 {p['dup_predict_rows']}）｜actual 行：{p['actual_rows']}")
    print(f"配对：{p['paired']}｜缺口（predict 无 actual）：{p['gap_predict_without_actual']}｜孤立 actual：{p['unpaired_actual']}｜proto_round 不一致：{p['proto_round_mismatch']}")
    if p["paired"]:
        print(f"hit@1：{p['hit_at_1']}/{p['paired']} = {p['hit_at_1_rate']:.1%}｜hit@3：{p['hit_at_3']}/{p['paired']} = {(p['hit_at_3_rate'] or 0):.1%}｜未入榜：{p['miss_out_of_list']}")
        print(f"榜内平均名次：{p['mean_rank_when_listed']}｜实际动作的平均预测概率：{p['mean_prob_of_actual']}")
        print("top1 置信校准（声明 vs 实测）：")
        for c in p["calibration_top1"]:
            if c["n"]:
                print(f"  {c['bucket']}：n={c['n']} 声明≈{c['claimed_top1_mid']} 实测={c['empirical_hit1']:.1%}")
    if p["per_session"]:
        print("按 session：")
        for s, v in p["per_session"].items():
            if v["predict"]:
                print(f"  {s}：predict={v['predict']} paired={v['paired']} hit1={v['hit1']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
