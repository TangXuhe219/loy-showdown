# -*- coding: utf-8 -*-
"""
面板回归测试（F-72 专项 · 2026-10-10）：手动记录（金标准）× 自动面板输出 逐回合对账。

用法：
  python tools/regression_panel.py                    # 默认日志，全部局
  python tools/regression_panel.py --log <path>       # 指定日志
  python tools/regression_panel.py --game -1          # 只看某一局（-1=最新）

输出：每局逐回合 PASS/DIFF + 差异明细 + 全局汇总（按差异类型统计）。
只读，不改任何文件。
"""
import argparse
import io
import json
import re
from collections import Counter
from pathlib import Path

DEFAULT_LOG = Path(r"C:/Users/Administrator/AppData/Local/com.loyshowdown.desktop/logs/assistant.log")


def parse(p: Path):
    """返回 games=[{header, header_i, rounds}], finalize=[(game_idx, round_no, text)]"""
    games, finalize = [], []
    cur = None
    gidx = -1
    with io.open(p, encoding="utf-8", errors="replace") as f:
        for i, line in enumerate(f):
            if "[manual-log] header " in line:
                try:
                    header = json.loads(line.split("[manual-log] header ", 1)[1])
                except Exception:
                    continue
                cur = {"header": header, "header_i": i, "rounds": [], "_seen": set()}
                games.append(cur)
                gidx += 1
                continue
            if cur is not None and "[manual-log] round " in line:
                try:
                    r = json.loads(line.split("[manual-log] round ", 1)[1])
                    key = f"{r.get('round')}|{json.dumps(r, ensure_ascii=False, sort_keys=True)}"
                    if key not in cur["_seen"]:
                        cur["_seen"].add(key)
                        cur["rounds"].append(r)
                except Exception:
                    pass
                continue
            m = re.search(r"回合收束 → 回合 (\d+)（上回合动作 \d+ 条：(.*)）", line)
            if m and cur is not None:
                finalize.append((gidx, int(m.group(1)), m.group(2)))
    return games, finalize


def manual_pairs(r):
    """手动回合 → [(side, pet, skill), ...]；换人动作跳过（含宠物名不混淆）"""
    out = []
    for side, pk, sk in (("my", "myPet", "mySkill"), ("enemy", "enemyPet", "enemySkill")):
        pet = r.get(pk)
        skills = r.get(sk) or ""
        for s in re.split(r"\s*/\s*", skills):
            s = s.strip()
            if not s:
                continue
            # 跳过换人动作（"换人→X"、"换人/X"、"进化→X"）——X 是宠物名不是技能名
            if re.match(r"^(换人|进化)[→/]", s):
                continue
            core = s.replace("（换人）", "").strip()
            if core:
                out.append((side, pet, core))
    return out


def check_round(mr, auto_text, header):
    """检查一轮手动记录 vs 自动面板文本。返回差异列表。"""
    diffs = []
    my_names = set(header.get("my", []))
    en_names = set(header.get("enemy", []))

    # 1. 双方精灵在场
    if mr.get("myPet") and mr["myPet"] not in auto_text:
        diffs.append(f"我宠缺[{mr['myPet']}]")
    if mr.get("enemyPet") and mr["enemyPet"] not in auto_text:
        diffs.append(f"敌宠缺[{mr['enemyPet']}]")

    # 2. 技能出现（展开多技能行，跳过换人动作）
    for side, pet, skill in manual_pairs(mr):
        core = skill.replace("（换人）", "").strip()
        if core and core not in auto_text:
            diffs.append(f"{'我' if side == 'my' else '敌'}技缺[{core}]")

    # 3. 阵亡
    for d in mr.get("deaths") or []:
        name = d.get("name") if isinstance(d, dict) else str(d)
        if name and name not in auto_text:
            diffs.append(f"阵亡缺[{name}]")

    return diffs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--log", default=str(DEFAULT_LOG))
    ap.add_argument("--game", type=int, default=None)
    args = ap.parse_args()

    games, finalize = parse(Path(args.log))
    if not games:
        print("未找到手动记录。")
        return

    # 按局分组 finalize
    fin_by_game = {}
    for gidx, rn, text in finalize:
        fin_by_game.setdefault(gidx, {})[rn] = text

    selected = [args.game] if args.game is not None else range(len(games))
    total_pass = total_diff = 0
    diff_types = Counter()

    for gi in selected:
        if gi < -len(games) or gi >= len(games):
            continue
        g = games[gi]
        gi_abs = gi if gi >= 0 else len(games) + gi
        g = games[gi_abs]
        fin = fin_by_game.get(gi_abs, {})
        print(f"\n===== 局 {gi_abs}（{len(g['rounds'])} 回合）敌={','.join(g['header'].get('enemy', [])[:3])}…")
        for mr in g["rounds"]:
            rn = mr.get("round")
            if rn is None:
                continue
            auto_text = fin.get(rn, "")
            # ±1 容差：回合号可能有偏移
            if not auto_text:
                auto_text = fin.get(rn + 1, "") or fin.get(rn - 1, "")
            diffs = check_round(mr, auto_text, g["header"])
            if diffs:
                total_diff += 1
                print(f"  R{rn:<3} DIFF  {'；'.join(diffs)}")
                for d in diffs:
                    diff_types[d.split("[")[0]] += 1
            else:
                total_pass += 1

    print(f"\n===== 全局汇总 =====")
    print(f"  回合 PASS: {total_pass} / DIFF: {total_diff}")
    print(f"  差异类型分布:")
    for k, v in diff_types.most_common():
        print(f"    {k}: {v}")


if __name__ == "__main__":
    main()
