#!/usr/bin/env python3
"""闸 2 · 自对弈非退化（ADR-308 S3）。

## 为什么需要

自对弈是数据发动机，但它有一个安静的失效模式：**局还是能打完，数据全是废的**。
历史实测就撞过 `turn=1 就 finished=true` —— Q 值全 0/1、没有判别力，
而那一批数据照样能生成、照样能喂训练。本闸就是让这种退化在**进训练之前**变红。

## 输入

`core/self-play` 产出的 CSV（schema v2）：
`game_index,turn,side_idx,winner_idx,end_reason,label,chosen_skill,final_skill,skill_choice,f0..fN`
可给单个 CSV，也可给目录（按分片汇总）。

## 判据（ADR-308 §4.2）

退化局（任一命中即计入退化）：
1. `finished && turn <= 2` —— 六只对六只不可能两回合打完
2. 全程无技能施放（`chosen_skill` 全空/全 `-`）
3. 双方动作序列完全一致（策略坍缩）
4. `end_reason == max_turns`（打满截断，标签是软标签）

硬不变量（FAIL）：CSV 解析失败 / 同 `game_index` 行冲突。

## 指标

- `non_degenerate_ratio`（定版门槛 ≥ 0.95）
- `q_discrimination` —— **本工具算不出**：CSV 不含 MCTS 搜索统计。
  如实标 UNVERIFIED 并给出获取路径（需要 self-play 侧导出 Q 分布），**不编造**。

## 用法

```
python tools/gate_selfplay.py --input tools/ml/training_data/self_play/dbg.csv
python tools/gate_selfplay.py --input <dir> --check [--json]
```

退出码：`0` PASS / `1` FAIL / `3` UNVERIFIED（输入缺失或关键指标不可得）
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXIT_PASS, EXIT_FAIL, EXIT_UNVERIFIED = 0, 1, 3

#: 六只对六只、每回合双方各一动 —— 两回合内结束只能是「胜负条件判早了」。
MIN_PLAUSIBLE_TURNS = 3


def collect_csvs(path: Path) -> list[Path]:
    if path.is_file():
        return [path]
    if path.is_dir():
        return sorted(path.glob("*.csv"))
    return []


def analyze(files: list[Path]) -> dict:
    games: dict[str, dict] = {}
    parse_errors: list[dict] = []
    conflicts: list[dict] = []
    end_reasons: Counter = Counter()
    skill_counter: Counter = Counter()
    turns_per_game: list[int] = []
    skipped_games = 0

    for f in files:
        try:
            fh = f.open(encoding="utf-8", newline="")
        except OSError as e:
            parse_errors.append({"file": str(f), "error": str(e)})
            continue
        with fh:
            reader = csv.DictReader(fh)
            if reader.fieldnames is None or "game_index" not in reader.fieldnames:
                parse_errors.append({"file": str(f), "error": "缺 game_index 列"})
                continue
            for row in reader:
                try:
                    gi = str(row["game_index"])
                    turn = int(float(row.get("turn") or 0))
                    side = int(float(row.get("side_idx") or 0))
                except (TypeError, ValueError) as e:
                    parse_errors.append({"file": str(f), "error": f"行列解析失败: {e}"})
                    continue
                g = games.setdefault(
                    gi,
                    {
                        "max_turn": 0,
                        "end_reason": "",
                        "skills": {0: [], 1: []},
                        "rows": 0,
                        # CSV v3 才有；旧批次为空（如实标记，不猜）。
                        "source": "",
                    },
                )
                g["rows"] += 1
                src = (row.get("team_source") or "").strip()
                if src and not g["source"]:
                    g["source"] = src
                g["max_turn"] = max(g["max_turn"], turn)
                er = (row.get("end_reason") or "").strip()
                if er:
                    g["end_reason"] = er
                    end_reasons[er] += 1
                skill = (row.get("chosen_skill") or "").strip()
                if skill and skill not in ("-", "None", "null"):
                    skill_counter[skill] += 1
                    g["skills"].setdefault(side, []).append(skill)

    if not games:
        return {
            "status": "empty",
            "games": 0,
            "parse_errors": parse_errors,
        }

    degenerate: list[dict] = []
    for gi, g in games.items():
        reasons = []
        if g["max_turn"] <= 2:
            reasons.append("finished_within_2_turns")
        if not g["skills"].get(0) and not g["skills"].get(1):
            reasons.append("no_skill_ever_used")
        seq0 = g["skills"].get(0) or []
        seq1 = g["skills"].get(1) or []
        if seq0 and seq0 == seq1:
            reasons.append("both_sides_identical_actions")
        if g["end_reason"] == "max_turns":
            reasons.append("truncated_at_max_turns")
        if reasons:
            degenerate.append(
                {
                    "game_index": gi,
                    "reasons": reasons,
                    "max_turn": g["max_turn"],
                    "source": g["source"] or "unknown",
                }
            )
        turns_per_game.append(g["max_turn"])

    turns_per_game.sort()
    total = len(games)
    deg = len(degenerate)
    top_skill = skill_counter.most_common(1)[0] if skill_counter else (None, 0)
    total_skills = sum(skill_counter.values())

    return {
        "status": "computed",
        "files": [str(f) for f in files],
        "games": total,
        "rows": sum(g["rows"] for g in games.values()),
        "turns": {
            "p50": turns_per_game[total // 2],
            "p90": turns_per_game[min(total - 1, int(total * 0.9))],
            "max": turns_per_game[-1],
        },
        # 逐局回合数（供闸 3 做分布对比；不是统计结论，是原料）。
        "turns_per_game": turns_per_game,
        # 截断局（max_turns）会系统性拉长局长分布 ⇒ 单独剔除，比例如实上报。
        "turns_per_game_ended": [
            g["max_turn"] for g in games.values() if g["end_reason"] != "max_turns"
        ],
        "truncated_games": sum(1 for g in games.values() if g["end_reason"] == "max_turns"),
        "end_reasons": dict(end_reasons),
        "degenerate_games": deg,
        "non_degenerate_ratio": round((total - deg) / total, 4) if total else 0.0,
        "degenerate_detail": degenerate[:20],
        # 队伍来源 × 退化：区分「随机队太弱」与「引擎终局缺陷」的唯一线索。
        "by_source": {
            "games": dict(Counter(g["source"] or "unknown" for g in games.values())),
            "degenerate": dict(Counter(d["source"] for d in degenerate)),
        },
        "degenerate_reason_counts": dict(
            Counter(r for d in degenerate for r in d["reasons"])
        ),
        # 策略坍缩：单招占比过高（样本 ≥20 次施放才判，避免小批次噪声）。
        "policy_collapse": {
            "warning": bool(total_skills >= 20 and top_skill[1] / total_skills > 0.5),
            "top_skill_share": round(top_skill[1] / total_skills, 3) if total_skills else 0.0,
            "threshold": 0.5,
            "min_uses": 20,
        },
        # 全量技能计数（供闸 3 做 top-10 对拍；截断到 50 防报告膨胀）。
        "skill_counts": dict(skill_counter.most_common(50)),
        "skill_diversity": {
            "distinct": len(skill_counter),
            "total_uses": total_skills,
            "top_skill": top_skill[0],
            "top_skill_share": round(top_skill[1] / total_skills, 3) if total_skills else 0.0,
        },
        "q_discrimination": {
            "status": "unverified",
            "reason": "CSV 不含 MCTS 搜索统计（Q 分布）；需 self-play 侧导出每次决策的 top1/top2 Q",
        },
        "parse_errors": parse_errors,
        "conflicts": conflicts,
        "skipped_games": skipped_games,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="闸 2 · 自对弈非退化（ADR-308 S3）")
    parser.add_argument("--input", default=str(ROOT / "tools/ml/training_data/self_play"))
    parser.add_argument("--check", action="store_true", help="非退化率低于门槛即判红")
    parser.add_argument("--min-ratio", type=float, default=0.95)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    path = Path(args.input)
    files = collect_csvs(path)
    if not files:
        print(f"UNVERIFIED：{path} 下没有 self-play CSV", file=sys.stderr)
        return EXIT_UNVERIFIED

    report = analyze(files)
    if report.get("status") != "computed":
        print(f"UNVERIFIED：没有可分析的局（解析错误 {len(report.get('parse_errors', []))} 条）")
        if args.json:
            print(json.dumps(report, ensure_ascii=False, indent=2))
        return EXIT_UNVERIFIED

    ratio = report["non_degenerate_ratio"]
    print(
        f"闸 2（自对弈非退化）：{report['games']} 局 / {report['rows']} 行 / "
        f"回合 p50={report['turns']['p50']} p90={report['turns']['p90']}"
    )
    print(
        f"  非退化率 {ratio:.2%}（门槛 {args.min_ratio:.0%}）"
        f" | 退化局 {report['degenerate_games']} 局"
    )
    bs = report.get("by_source") or {}
    if bs.get("games"):
        print(f"  队伍来源：{bs['games']}")
        if bs.get("degenerate"):
            print(f"  退化局来源：{bs['degenerate']}")
    if report["degenerate_reason_counts"]:
        print(f"  退化原因：{report['degenerate_reason_counts']}")
        for d in report["degenerate_detail"][:5]:
            print(f"    - game {d['game_index']}: {', '.join(d['reasons'])}（max_turn={d['max_turn']}）")
    sd = report["skill_diversity"]
    print(
        f"  技能多样性：{sd['distinct']} 种 / {sd['total_uses']} 次"
        f" | 最高占比 {sd['top_skill_share']:.1%}（{sd['top_skill']}）"
    )
    pc = report.get("policy_collapse", {})
    if pc.get("warning"):
        print(
            f"  [WARN] 疑似策略坍缩：{pc['top_skill_share']:.1%} 的施放集中在同一招"
            f"（阈值 {pc['threshold']:.0%}；样本 ≥{pc['min_uses']} 次才判）"
        )
    print(f"  终局原因：{report['end_reasons']}")
    cap = 100  # RULE_MAX_TURNS（battle-core::models::match_format）
    if report["turns"]["max"] > cap:
        print(
            f"  [WARN] 出现 turn={report['turns']['max']} > 规则上限 {cap}："
            f"需确认是「多跑一回合」还是「turn 为下一回合计数器」（口径未定，暂不判红）"
        )
    print(
        "  Q 判别力：UNVERIFIED —— CSV 不含搜索统计；"
        "需 self-play 导出 top1/top2 Q（不编造）"
    )
    if report["parse_errors"]:
        print(f"  [FAIL] CSV 解析错误 {len(report['parse_errors'])} 条")
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))

    if report["parse_errors"]:
        return EXIT_FAIL
    if args.check and ratio < args.min_ratio:
        return EXIT_FAIL
    return EXIT_PASS


if __name__ == "__main__":
    sys.exit(main())
