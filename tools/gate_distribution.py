#!/usr/bin/env python3
"""闸 3 · 分布一致性（ADR-308 S4）：自对弈产物 vs 真实对局。

## 为什么需要

自对弈能造无限数据，但**造出来的分布未必是真实对局的分布**。分布一旦偏了，
模型学到的「好棋」在真实环境里不成立——而且这种偏差不会报错，只会让胜率悄悄变差。

## 本版本能算的（1/5）

- **局长分布**：两侧逐局回合数 → 分桶（<8 / 8–20 / >20）→ TVD。
  真实侧取自语料（`battle_replay_gate` 的 `turns_observed`），自对弈侧取自 CSV。

## 本版本**算不出**的（显式 UNVERIFIED，不编造）

| 指标 | 缺什么 |
|---|---|
| 动作类型边缘分布 | 自对弈侧是**技能名**、协议侧是**技能 id**，缺同一映射 |
| 换人率 / 低血换人占比 | 真实侧需从 0x1324 换人事件抽取，尚未接线 |
| 技能 top-10 覆盖率 | 同上 id 映射 |
| 共鸣使用率 | 自对弈 CSV 不记录共鸣动作 |

## 门槛

ADR-308 D4：TVD ≤ `max(基线 + 0.05, 0.15)`。**基线尚未建立**（真实侧样本远不足），
因此本工具当前只出数字，结论恒为 UNVERIFIED，退出码 3。

## 用法

```
python tools/gate_distribution.py --corpus _tmp_corpus \
    --selfplay tools/ml/training_data/self_play/protogate_20261016_ab_shard000.csv
```

退出码：`0` PASS / `1` FAIL / `3` UNVERIFIED（样本不足或指标不可得）
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

import gate_selfplay  # noqa: E402  （同目录工具复用，不复制分析逻辑）
import sqlite3  # noqa: E402
import replay_corpus  # noqa: E402

ROOT = TOOLS.parent
EXIT_PASS, EXIT_FAIL, EXIT_UNVERIFIED = 0, 1, 3

#: 真实侧最小样本（ADR-308 §4.3：holdout 200 局；不足则结论只能 UNVERIFIED）。
MIN_REAL_GAMES = 50
#: TVD 临时阈值（基线建起来之前只能先定上限）。
TVD_CEILING = 0.15



#: 自对弈队伍来源分类 —— 决定「能不能和真实局比」。
#:
#: 2026-11-10 事故：第一版拿 `teams_file=None`（全部降级随机）的批次去比真实局，
#: 得到 TVD=0.80 并误判为「引擎终局判早了」。实际是**随机队伍本来就死得快**
#: （avg_turns 9.27 vs 真实 25）。这类混淆必须由工具拦住，而不是靠人记得。
TEAM_SOURCE_REAL = "real_teams"
TEAM_SOURCE_RANDOM = "random_teams"
TEAM_SOURCE_MIXED = "mixed"
TEAM_SOURCE_UNKNOWN = "unknown"


def find_manifest(csv_path: Path) -> dict | None:
    """在 CSV 同级目录里找声明了该 shard 的 manifest。"""
    for cand in sorted(csv_path.parent.glob("*manifest*.json")):
        try:
            m = json.loads(cand.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        for shard in m.get("shards") or []:
            if shard.get("file") == csv_path.name:
                return m
    return None


def classify_team_source(manifest: dict | None) -> tuple[str, dict]:
    """返回（队伍来源分类, 证据）。随机/空队伍池 ⇒ 与真实局**不可比**。"""
    if manifest is None:
        return TEAM_SOURCE_UNKNOWN, {"reason": "未找到 manifest，无法确认队伍来源"}
    args = manifest.get("args") or {}
    teams_file = args.get("teams_file")
    pairs = {}
    for shard in manifest.get("shards") or []:
        for k, v in (shard.get("source_pair") or {}).items():
            pairs[k] = pairs.get(k, 0) + int(v.get("games") or 0)
    evidence = {
        "teams_file": teams_file,
        "source_pair": pairs,
        "avg_turns": manifest.get("avg_turns"),
    }
    if teams_file is None:
        return TEAM_SOURCE_RANDOM, evidence
    random_games = sum(n for k, n in pairs.items() if "random" in k)
    real_games = sum(n for k, n in pairs.items() if "random" not in k)
    if random_games == 0:
        return TEAM_SOURCE_REAL, evidence
    if real_games == 0:
        return TEAM_SOURCE_RANDOM, evidence
    return TEAM_SOURCE_MIXED, evidence




#: 协议侧通用技能 id（数据表无行，引擎内建）。
#:
#: `7000010` 在 271 局真实数据里出现 290 次、是频次第一的技能；`skills` 表查不到它，
#: 而引擎的「聚能」是**不在数据表里的通用技能**（`common_skill.rs`）。
#: 因此这里按 **推断** 映射，并在报告里标 `inferred`——不能当已证事实用（L1-019）。
INFERRED_SKILL_NAMES = {7000010: "聚能"}


def real_skill_counts_from_payloads(path: Path) -> Counter:
    """从 `pvp_battle_records.payload_json` 的 `skillUsage[].f2` 聚合真实技能使用。"""
    c: Counter = Counter()
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue
        for e in d.get("skillUsage") or []:
            sid = e.get("f2")
            if isinstance(sid, int) and sid >= 1_000_000:
                c[sid] += 1
    return c


def load_skill_names(db_path: Path) -> dict[int, str]:
    """种子库 `skills` 表：`game_skill_id` → 名字。协议侧技能 id 即该键。"""
    if not db_path.exists():
        return {}
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        return {
            int(gid): name
            for gid, name in con.execute(
                "select game_skill_id, name from skills where name is not null and name != ''"
            )
        }
    finally:
        con.close()


def real_action_stats(gate_report: dict) -> dict:
    """从闸 1 的观测聚合出真实侧的动作构成与技能分布。"""
    skills: Counter = Counter()
    specials: Counter = Counter()
    total = 0
    for g in gate_report.get("games", []):
        b = g.get("b_class", {})
        total += int(b.get("actions_total") or 0)
        for k, v in (b.get("action_specials") or {}).items():
            specials[k] += int(v)
        for sid, n in b.get("top_skills") or []:
            skills[int(sid)] += int(n)
    switch = sum(v for k, v in specials.items() if "换人" in k)
    skill_n = sum(skills.values())
    return {
        "actions": total,
        "skill_actions": skill_n,
        "switch_actions": switch,
        "switch_rate": round(switch / total, 4) if total else 0.0,
        "specials": dict(specials),
        "skill_counts": skills,
    }


def top_names(counts: Counter, names: dict[int, str], n: int = 10) -> list[str]:
    out = []
    for sid, _ in counts.most_common(n):
        nm = names.get(sid)
        out.append(nm if nm else f"#{sid}")
    return out


def bucket(turns: int) -> str:
    if turns <= 0:
        return "unknown"
    if turns < 8:
        return "lt8"
    if turns <= 20:
        return "8_20"
    return "gt20"


def dist(turns: list[int]) -> dict[str, float]:
    c = Counter(bucket(t) for t in turns)
    total = sum(c.values()) or 1
    return {k: round(v / total, 4) for k, v in sorted(c.items())}


def tvd(a: dict[str, float], b: dict[str, float]) -> float:
    keys = set(a) | set(b)
    return round(0.5 * sum(abs(a.get(k, 0.0) - b.get(k, 0.0)) for k in keys), 4)


def pct(values: list[int], q: float) -> int:
    if not values:
        return 0
    s = sorted(values)
    return s[min(len(s) - 1, int(len(s) * q))]


def main() -> int:
    parser = argparse.ArgumentParser(description="闸 3 · 分布一致性（ADR-308 S4）")
    parser.add_argument("--corpus", required=True, help="真实对局语料根目录")
    parser.add_argument("--selfplay", required=True, help="自对弈 CSV 或目录")
    parser.add_argument(
        "--real-payloads", default=None,
        help="可选：pvp_battle_records payload_json 的 JSONL（真实技能分布用 271 局而非 5 局语料）",
    )
    parser.add_argument(
        "--db", default=str(ROOT / ".dev_data" / "loy_showdown.sqlite"),
        help="种子库（用于协议技能 id → 名字映射）",
    )
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    # ── 真实侧：复用闸 1 的回合观测（同一份分母口径）──
    gate = replay_corpus.run_gate(Path(args.corpus))
    if gate is None:
        return EXIT_UNVERIFIED
    real_turns = [
        int(g.get("b_class", {}).get("turns_observed") or 0) for g in gate.get("games", [])
    ]
    real_turns = [t for t in real_turns if t > 0]

    # ── 真实侧动作/技能分布（闸 1 观测 + 种子库名字映射）──
    names = load_skill_names(Path(args.db))
    names.update({k: v for k, v in INFERRED_SKILL_NAMES.items() if k not in names})
    real_act = real_action_stats(gate)
    real_skill_source = "corpus"
    real_skill_counts = real_act["skill_counts"]
    payloads = Path(args.real_payloads) if args.real_payloads else None
    if payloads and payloads.exists():
        real_skill_counts = real_skill_counts_from_payloads(payloads)
        real_skill_source = f"pvp_battle_records({len(payloads.read_text(encoding='utf-8').splitlines())} 行)"
    real_top10 = top_names(real_skill_counts, names, 10)

    # ── 自对弈侧：复用闸 2 的逐局回合数 ──
    files = gate_selfplay.collect_csvs(Path(args.selfplay))
    if not files:
        print(f"UNVERIFIED：{args.selfplay} 下没有 self-play CSV", file=sys.stderr)
        return EXIT_UNVERIFIED
    sp = gate_selfplay.analyze(files)
    if sp.get("status") != "computed":
        print("UNVERIFIED：自对弈 CSV 无法解析")
        return EXIT_UNVERIFIED
    # 只用「自然结束」的局：截断局会把分布右尾拉长，比了不是同一件事。
    sp_turns = [t for t in sp.get("turns_per_game_ended", []) if t > 0]
    sp_skill = Counter(sp.get("skill_counts") or {})
    sp_top10 = list(sp_skill.most_common(10))
    sp_top10_names = [n for n, _ in sp_top10]
    overlap = sorted(set(real_top10) & set(sp_top10_names))
    unmapped = sum(1 for k in real_skill_counts if k not in names)
    # 覆盖率比 top-10 更有信息量：自对弈用到的技能里，有多少在真实数据中出现过。
    real_name_set = {names.get(k, f"#{k}") for k in real_skill_counts}
    sp_name_set = set(sp_skill)
    covered = sp_name_set & real_name_set
    covered_casts = sum(v for k, v in sp_skill.items() if k in real_name_set)
    sp_total_casts = sum(sp_skill.values()) or 1
    sp_truncated = int(sp.get("truncated_games") or 0)

    if not real_turns or not sp_turns:
        print("UNVERIFIED：任一侧没有可用的局长样本")
        return EXIT_UNVERIFIED

    d_real, d_sp = dist(real_turns), dist(sp_turns)
    distance = tvd(d_real, d_sp)
    enough = len(real_turns) >= MIN_REAL_GAMES

    # 队伍来源混淆：随机队伍 vs 真实队伍，局长天然不同，比了也没意义。
    manifest = find_manifest(files[0]) if files else None
    team_source, team_evidence = classify_team_source(manifest)
    comparable = team_source in (TEAM_SOURCE_REAL, TEAM_SOURCE_MIXED)

    out = {
        "schema": "battle_replay_gate3/v1",
        "real": {
            "games": len(real_turns),
            "p50": pct(real_turns, 0.5),
            "p90": pct(real_turns, 0.9),
            "buckets": d_real,
        },
        "selfplay": {
            "games": len(sp_turns),
            "truncated_excluded": sp_truncated,
            "p50": pct(sp_turns, 0.5),
            "p90": pct(sp_turns, 0.9),
            "buckets": d_sp,
        },
        "length_tvd": distance,
        "action_mix_real": {
            "actions": real_act["actions"],
            "skill_actions": real_act["skill_actions"],
            "switch_actions": real_act["switch_actions"],
            "switch_rate": real_act["switch_rate"],
            "specials": real_act["specials"],
            "note": "自对弈 CSV 不记录换人动作 ⇒ 换人率只有真实侧（单侧指标）",
        },
        "skill_top10": {
            "real_source": real_skill_source,
            "real": real_top10,
            "selfplay": sp_top10_names,
            "overlap": overlap,
            "overlap_count": len(overlap),
            "unmapped_real_ids": unmapped,
            "inferred_real_ids": sum(1 for k in real_skill_counts if k in INFERRED_SKILL_NAMES),
            "distinct_coverage": {
                "selfplay_skills": len(sp_name_set),
                "present_in_real": len(covered),
                "ratio": round(len(covered) / len(sp_name_set), 4) if sp_name_set else 0.0,
                "cast_weighted_ratio": round(covered_casts / sp_total_casts, 4),
                "real_distinct": len(real_name_set),
            },
            "note": "真实侧 id→名 用种子库 skills.game_skill_id；#开头 = 未映射",
        },
        "threshold_ceiling": TVD_CEILING,
        "selfplay_team_source": team_source,
        "selfplay_team_evidence": team_evidence,
        "status": (
            "incomparable"
            if not comparable
            else ("computed" if enough else "unverified")
        ),
        "unverified_metrics": {
            # 已接通（2026-11-10）：动作构成（真实侧）、技能 Top-10 重合。
            "action_type_tvd": "自对弈 CSV 不记录换人动作 ⇒ 只能单侧统计，做不了双向 TVD",
            "switch_rate_pair": "同上：真实侧 9.9% 已可算，自对弈侧缺列",
            "low_hp_switch": "需换人时刻 HP（0x1324 换人事件 + 血量配对），尚未接线",
            "resonance_rate": "自对弈 CSV 不记录共鸣动作",
        },
        "min_real_games": MIN_REAL_GAMES,
    }

    print(
        f"闸 3（分布一致性·局长分布）：真实 {len(real_turns)} 局 "
        f"p50={out['real']['p50']} p90={out['real']['p90']} | "
        f"自对弈 {len(sp_turns)} 局 p50={out['selfplay']['p50']} p90={out['selfplay']['p90']}"
    )
    print(f"  长度桶：真实 {d_real}")
    print(f"          自对弈 {d_sp}")
    print(f"  TVD = {distance:.3f}（临时上限 {TVD_CEILING}）")
    am = out["action_mix_real"]
    print(
        f"  真实侧动作构成：{am['actions']} 次（技能 {am['skill_actions']} / "
        f"换人 {am['switch_actions']}，换人率 {am['switch_rate']:.1%}；{am['specials']}）"
    )
    st = out["skill_top10"]
    print(
        f"  技能 Top-10 重合：{st['overlap_count']}/10"
        f"（未映射 id {st['unmapped_real_ids']} 个；真实源 {st['real_source']}）"
    )
    print(f"    真实 {st['real']}")
    print(f"    自对弈 {st['selfplay']}")
    dc = st["distinct_coverage"]
    print(
        f"  技能覆盖率（比 top-10 更有信息量）：自对弈 {dc['selfplay_skills']} 种技能中 "
        f"{dc['present_in_real']} 种在真实出现过 = {dc['ratio']:.1%}；"
        f"按施放次数加权 = {dc['cast_weighted_ratio']:.1%}；真实侧共 {dc['real_distinct']} 种"
    )
    if st["inferred_real_ids"]:
        print(f"  [注] 有 {st['inferred_real_ids']} 个真实技能 id 用推断名（通用技能不在数据表）")
    if not comparable:
        print(
            f"  结论 INCOMPARABLE：自对弈队伍来源 = {team_source}"
            f"（teams_file={team_evidence.get('teams_file')}, "
            f"source_pair={team_evidence.get('source_pair')}）"
        )
        print(
            "    ⇒ 随机/降级队伍本来死得快，局长差异不能归因于策略或引擎；"
            "先用 plaza/ranked 队伍池重跑 self-play 再比"
        )
    elif not enough:
        print(
            f"  结论 UNVERIFIED：真实侧仅 {len(real_turns)} 局 < {MIN_REAL_GAMES} 局门槛，"
            f"分布不具代表性 —— 数字可见，但不可据此下结论"
        )
    print("  其余 4 项指标 UNVERIFIED：")
    for k, v in out["unverified_metrics"].items():
        print(f"    - {k}：{v}")
    if args.json:
        print(json.dumps(out, ensure_ascii=False, indent=2))

    if not comparable or not enough:
        return EXIT_UNVERIFIED
    return EXIT_FAIL if distance > TVD_CEILING else EXIT_PASS


if __name__ == "__main__":
    sys.exit(main())
