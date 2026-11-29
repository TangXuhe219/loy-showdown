"""T2' 回归配对对比：旧基线（9/23, 20k）前 2000 局 vs 新引擎 2000 局。

同 seed + 采样面一致 ⇒ 同 game_index 的双方阵容完全相同，逐局配对，
差异可全部归因于 CORR-BATTLE-012 引擎语义批（70eb5687..8817cc63）。

输出：
1. 逐局配对：胜者翻转数、回合数变化分布
2. 分布层：胜负、平均回合、end_reason、回合数直方图
3. 技能使用：计数对比 Top 变化（施放次数）
4. 参照噪声带：旧基线 20k 整体统计（判断 2000 样本的抖动范围）
"""

import csv
import json
import sys
from collections import Counter

ROOT = r"D:\VScodeWorkspace\loy_showdown\tools\ml\training_data"
OLD_DIR = ROOT + r"\self_play"
NEW_DIR = ROOT + r"\self_play_corr12"
N = 2000


def load_games(paths, max_game=None):
    """读 CSV 前几列，按 game_index 聚合出每局 (turns, winner, end_reason, skill计数)。

    行结构：game_index,turn,side_idx,winner_idx,end_reason,label,chosen_skill,f0...
    每回合每侧各一行；end_reason/winner_idx 在局内重复。
    """
    games = {}
    skill_counter = Counter()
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
                skill = row[6]
                rec = games.get(g)
                if rec is None:
                    rec = games[g] = {"turns": 0, "winner": winner, "end": endr, "skills": Counter()}
                if turn > rec["turns"]:
                    rec["turns"] = turn
                rec["winner"] = winner
                rec["end"] = endr
                if skill:
                    rec["skills"][skill] += 1
                    skill_counter[skill] += 1
    return games, skill_counter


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
    old_games, old_skills = load_games([OLD_DIR + r"\self_play_shard000.csv"], max_game=N)
    new_shards = [NEW_DIR + rf"\spc12_2k_shard{i:03d}.csv" for i in range(8)]
    new_games, new_skills = load_games(new_shards, max_game=N)
    print(f"old games={len(old_games)} new games={len(new_games)}")

    so = dist_stats(old_games, "old_2k")
    sn = dist_stats(new_games, "new_2k")

    # 逐局配对
    common = sorted(set(old_games) & set(new_games))
    flipped = [g for g in common if old_games[g]["winner"] != new_games[g]["winner"]]
    turn_delta = [new_games[g]["turns"] - old_games[g]["turns"] for g in common]
    nd = len(turn_delta)
    avg_d = sum(turn_delta) / nd
    up = sum(1 for d in turn_delta if d > 0)
    down = sum(1 for d in turn_delta if d < 0)
    big_up = sorted((d for d in turn_delta if d > 0), reverse=True)[:10]
    big_down = sorted(d for d in turn_delta if d < 0)[:10]
    print(f"\n[paired] n={nd} 胜者翻转 {len(flipped)} 局（{len(flipped)/nd*100:.1f}%）")
    print(f"[paired] 回合数变化: 均 {avg_d:+.3f}  变长 {up} 局 / 变短 {down} 局 / 不变 {nd-up-down} 局")
    print(f"[paired] 单局最大变长 Top: {big_up}")
    print(f"[paired] 单局最大变短 Top: {big_down}")

    # 回合数直方图对比（关键分位）
    print("\n[hist] turn -> old/new (前2000局)")
    for t in sorted(set(so["hist"]) | set(sn["hist"])):
        a, b = so["hist"].get(t, 0), sn["hist"].get(t, 0)
        if abs(a - b) >= 10 or t in (1, 2, 3, 50, 60, 80, 100):
            print(f"  t={t:>3}: {a:>5} -> {b:>5}  ({b-a:+d})")

    # 技能使用 Top 变化
    print("\n[skills] 施放次数变化 Top20（|Δ|>=20）")
    allsk = set(old_skills) | set(new_skills)
    deltas = [(s, new_skills.get(s, 0) - old_skills.get(s, 0),
               old_skills.get(s, 0), new_skills.get(s, 0)) for s in allsk]
    deltas.sort(key=lambda x: -abs(x[1]))
    shown = 0
    for s, d, o, n in deltas:
        if abs(d) < 20 and shown >= 20:
            break
        if abs(d) < 5:
            break
        print(f"  {s:<12} {o:>6} -> {n:>6}  ({d:+d})")
        shown += 1
        if shown >= 25:
            break
    tot_o = sum(old_skills.values())
    tot_n = sum(new_skills.values())
    print(f"[skills] 总施放 {tot_o} -> {tot_n} ({tot_n-tot_o:+d})  技能种类 {len(old_skills)} -> {len(new_skills)}")

    # 胜者翻转局的回合变化（是否有异常长局聚集）
    if flipped:
        ft = [(new_games[g]["turns"], old_games[g]["turns"]) for g in flipped[:15]]
        print(f"\n[flipped] 前15局 (new_turns, old_turns): {ft}")

    # 旧 20k 参照带
    old_full = json.load(open(OLD_DIR + r"\self_play_manifest.json", encoding="utf-8"))
    tf = old_full["totals"]
    print(f"\n[ref] 旧20k: wins0={tf['wins0']}({tf['wins0']/tf['games_ok']*100:.1f}%) "
          f"avg={old_full['avg_turns']} end={tf['end_reasons']}")


if __name__ == "__main__":
    sys.exit(main())
