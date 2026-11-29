"""第三轮审计批（DBT-ENGINE-011 全量：P0/P1 + 确定性 + 克制口径 + 体重管线 + CSV v2）配对回归。

同 seed（20260923）× 同 threads（8）与 corr12 基线（9/24）配对：
采样面除 skills.max_hits（打雪仗 0→2，刻意的数据修复，不影响采样选择）
外逐行一致 ⇒ 同 game_index 双方阵容相同，逐局差异归因于引擎语义变更。

行结构（CSV v2）：game_index,turn,side_idx,winner_idx,end_reason,label,
chosen_skill,final_skill,skill_choice,f0..f311（skill 列索引 6/7/8）。

输出：逐局胜者翻转、回合数变化分布、end_reason/回合直方图、技能施放 Top 变化。
"""

import csv
import json
import sys
from collections import Counter

ROOT = r"D:\VScodeWorkspace\loy_showdown\tools\ml\training_data"
OLD_DIR = ROOT + r"\self_play_corr12"
NEW_DIR = ROOT + r"\self_play_audit_r3"
NEW_PREFIX = "self_play"
N = 20000  # 全量配对（20k 局，rule vs rule 仅 20 秒）


def load_games(paths, max_game=None):
    games = {}
    skill_counter = Counter()
    choice_counter = Counter()
    reselect_diff = 0
    for path in paths:
        with open(path, newline="", encoding="utf-8") as f:
            reader = csv.reader(f)
            next(reader)  # header
            for row in reader:
                g = int(row[0])
                if max_game is not None and g >= max_game:
                    continue
                turn = int(row[1])
                winner = int(row[3])
                endr = row[4]
                chosen = row[6]
                final = row[7]
                choice = row[8] if len(row) > 8 else ""
                rec = games.get(g)
                if rec is None:
                    rec = games[g] = {"turns": 0, "winner": winner, "end": endr, "skills": Counter()}
                if turn > rec["turns"]:
                    rec["turns"] = turn
                rec["winner"] = winner
                rec["end"] = endr
                if chosen:
                    rec["skills"][chosen] += 1
                    skill_counter[chosen] += 1
                if final and final != chosen:
                    reselect_diff += 1
                if choice:
                    choice_counter[choice] += 1
    return games, skill_counter, choice_counter, reselect_diff


def dist_stats(games, tag):
    n = len(games)
    wins0 = sum(1 for r in games.values() if r["winner"] == 0)
    turns = [r["turns"] for r in games.values()]
    ends = Counter(r["end"] for r in games.values())
    avg = sum(turns) / n
    hist = Counter(turns)
    print(f"[{tag}] n={n} wins0={wins0}({wins0/n*100:.1f}%) avg_turns={avg:.3f} "
          f"max={max(turns)} end={dict(ends)}")
    return {"n": n, "wins0": wins0, "avg": avg, "turns": turns, "hist": hist, "ends": ends}


def main():
    old_shards = [OLD_DIR + rf"\self_play_corr12_shard{i:03d}.csv" for i in range(8)]
    new_shards = [NEW_DIR + rf"\{NEW_PREFIX}_shard{i:03d}.csv" for i in range(8)]
    old_games, old_skills, _, _ = load_games(old_shards)
    new_games, new_skills, choice_counter, reselect_diff = load_games(new_shards)
    print(f"old games={len(old_games)} new games={len(new_games)}")

    so = dist_stats(old_games, "corr12_baseline")
    sn = dist_stats(new_games, "audit_r3")

    common = sorted(set(old_games) & set(new_games))
    flipped = [g for g in common if old_games[g]["winner"] != new_games[g]["winner"]]
    turn_delta = [new_games[g]["turns"] - old_games[g]["turns"] for g in common]
    nd = len(turn_delta)
    avg_d = sum(turn_delta) / nd
    up = sum(1 for d in turn_delta if d > 0)
    down = sum(1 for d in turn_delta if d < 0)
    big_up = sorted((d for d in turn_delta if d > 0), reverse=True)[:10]
    big_down = sorted(d for d in turn_delta if d < 0)[:10]
    print(f"\n[paired] n={nd} 胜者翻转 {len(flipped)} 局（{len(flipped)/nd*100:.2f}%）")
    print(f"[paired] 回合数变化: 均 {avg_d:+.3f}  变长 {up} 局 / 变短 {down} 局 / 不变 {nd-up-down} 局")
    print(f"[paired] 单局最大变长 Top: {big_up}")
    print(f"[paired] 单局最大变短 Top: {big_down}")

    # end_reason 迁移
    end_shift = Counter()
    for g in common:
        if old_games[g]["end"] != new_games[g]["end"]:
            end_shift[(old_games[g]["end"], new_games[g]["end"])] += 1
    print(f"[paired] end_reason 变化 Top: {end_shift.most_common(6)}")

    # 技能施放计数变化（Top 20）
    print("\n[skills] 施放次数变化 Top 20（new-old）:")
    all_skills = set(old_skills) | set(new_skills)
    deltas = sorted(
        ((new_skills.get(s, 0) - old_skills.get(s, 0), s) for s in all_skills),
        key=lambda x: -abs(x[0]),
    )[:20]
    for d, s in deltas:
        print(f"  {s}: {old_skills.get(s, 0)} -> {new_skills.get(s, 0)} ({d:+d})")

    # CSV v2 新增列实证
    print(f"\n[csvv2] skill_choice 非空行数={sum(choice_counter.values())} dist={dict(choice_counter)}")
    print(f"[csvv2] chosen≠final（重选发生）行数={reselect_diff}")

    # 超长局占比（换人死区观察）
    over200 = sum(1 for r in new_games.values() if r["turns"] > 200)
    print(f"[dist] 超 200 回合截断局: {over200}（{over200/len(new_games)*100:.2f}%）")
    over200_old = sum(1 for r in old_games.values() if r["turns"] > 200)
    print(f"[dist] 基线超 200 回合截断局: {over200_old}（{over200_old/len(old_games)*100:.2f}%）")

    # 机器可读摘要
    summary = {
        "paired_n": nd,
        "flipped": len(flipped),
        "flip_rate": len(flipped) / nd,
        "avg_turn_delta": avg_d,
        "turns_longer": up,
        "turns_shorter": down,
        "end_reason_shifts": {f"{a}->{b}": c for (a, b), c in end_shift.items()},
        "old": {"avg": so["avg"], "wins0": so["wins0"], "ends": dict(so["ends"])},
        "new": {"avg": sn["avg"], "wins0": sn["wins0"], "ends": dict(sn["ends"])},
        "csvv2": {"choice_rows": sum(choice_counter.values()), "reselect_rows": reselect_diff},
    }
    with open(NEW_DIR + r"\paired_summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print(f"\n[out] 摘要已写 {NEW_DIR}\\paired_summary.json")


if __name__ == "__main__":
    sys.exit(main())
