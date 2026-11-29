"""T2' 回归全量对比：旧基线 20k vs 新引擎 20k（CORR-BATTLE-012 批后）。

同 seed(20260923) + 采样面一致 ⇒ 逐局同阵容配对。
另做确定性交叉验证：新 20k 前 2000 局 vs 新 2k 快速批逐局一致。
"""

import csv
import json
from collections import Counter

ROOT = r"D:\VScodeWorkspace\loy_showdown\tools\ml\training_data"
OLD_DIR = ROOT + r"\self_play"
NEW_DIR = ROOT + r"\self_play_corr12"


def load_dir(directory, prefix, shards, max_game=None):
    games = {}
    skill_counter = Counter()
    total_rows = 0
    for i in range(shards):
        path = rf"{directory}\{prefix}_shard{i:03d}.csv"
        with open(path, newline="", encoding="utf-8") as f:
            reader = csv.reader(f)
            next(reader)
            for row in reader:
                g = int(row[0])
                if max_game is not None and g >= max_game:
                    continue
                total_rows += 1
                rec = games.setdefault(g, {"turns": 0, "winner": int(row[3]), "end": row[4]})
                if int(row[1]) > rec["turns"]:
                    rec["turns"] = int(row[1])
                rec["winner"] = int(row[3])
                rec["end"] = row[4]
                skill = row[6]
                if skill:
                    skill_counter[skill] += 1
    return games, skill_counter, total_rows


def stats(games, skills, tag):
    n = len(games)
    wins0 = sum(1 for r in games.values() if r["winner"] == 0)
    turns = [r["turns"] for r in games.values()]
    ends = Counter(r["end"] for r in games.values())
    print(f"[{tag}] n={n} rows={sum(1 for _ in ())or ''}wins0={wins0}({wins0/n*100:.2f}%) "
          f"avg={sum(turns)/n:.4f} max={max(turns)} end={dict(ends)}")
    print(f"[{tag}] 技能总施放={sum(skills.values())} 种类={len(skills)}")
    return {"wins0": wins0, "avg": sum(turns) / n, "ends": ends,
            "turn_hist": Counter(turns)}


def main():
    print("加载旧基线 20k（8 分片）...")
    old, old_sk, old_rows = load_dir(OLD_DIR, "self_play", 8)
    print("加载新 20k（8 分片）...")
    new, new_sk, new_rows = load_dir(NEW_DIR, "self_play_corr12", 8)
    so = stats(old, old_sk, "old_20k")
    sn = stats(new, new_sk, "new_20k")

    # 逐局配对（全量）
    common = sorted(set(old) & set(new))
    flipped = [g for g in common if old[g]["winner"] != new[g]["winner"]]
    td = [new[g]["turns"] - old[g]["turns"] for g in common]
    unchanged = sum(1 for d in td if d == 0)
    up = sum(1 for d in td if d > 0)
    print(f"\n[paired] n={len(common)} 胜者翻转={len(flipped)}({len(flipped)/len(common)*100:.2f}%) "
          f"回合不变={unchanged}({unchanged/len(common)*100:.1f}%) 变长={up} 变短={len(td)-up-unchanged}")
    print(f"[paired] 平均回合变化 {sn['avg']-so['avg']:+.4f}")
    for tag, hist in [("old", so["turn_hist"]), ("new", sn["turn_hist"])]:
        over100 = sum(c for t, c in hist.items() if t > 100)
        print(f"[{tag}] >100回合局数={over100} ({over100/20000*100:.2f}%)")

    # end_reason 对比
    print("\n[end] 旧 -> 新")
    for k in sorted(set(so["ends"]) | set(sn["ends"])):
        print(f"  {k}: {so['ends'].get(k,0)} -> {sn['ends'].get(k,0)} ({sn['ends'].get(k,0)-so['ends'].get(k,0):+d})")

    # 技能使用：Top 变化
    print("\n[skills] 施放次数变化 Top25")
    deltas = []
    for s in set(old_sk) | set(new_sk):
        o, n2 = old_sk.get(s, 0), new_sk.get(s, 0)
        deltas.append((s, n2 - o, o, n2))
    deltas.sort(key=lambda x: -abs(x[1]))
    for s, d, o, n2 in deltas[:25]:
        print(f"  {s:<14} {o:>6} -> {n2:>6}  ({d:+d})")
    print(f"[skills] 总施放 {sum(old_sk.values())} -> {sum(new_sk.values())} "
          f"({sum(new_sk.values())-sum(old_sk.values()):+d})  种类 {len(old_sk)} -> {len(new_sk)}")

    # 确定性交叉验证：新 20k 前 2000 局 vs 新 2k 批
    print("\n加载新 2k 快速批（交叉验证）...")
    chk, _, chk_rows = load_dir(NEW_DIR, "spc12_2k", 8, max_game=2000)
    mism = [g for g in chk if chk[g] != new[g]]
    print(f"[xcheck] 前2000局逐局比对: {'全部一致 ✓' if not mism else f'不一致 {len(mism)} 局: {mism[:10]}'}")

    # 胜者翻转局的 end 形态（异常涌现检查：翻转是否聚集在超长局）
    ft = [new[g]["turns"] for g in flipped]
    print(f"\n[flipped] 翻转局回合分布: <=10:{sum(1 for t in ft if t<=10)} "
          f"11-20:{sum(1 for t in ft if 10<t<=20)} 21-100:{sum(1 for t in ft if 20<t<=100)} "
          f">100:{sum(1 for t in ft if t>100)}")


if __name__ == "__main__":
    main()
