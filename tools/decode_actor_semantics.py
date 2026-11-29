# -*- coding: utf-8 -*-
"""
actor 字段离线解码（F-63 专项 · 2026-10-10）：三局手动语料 × [v3影子]/[cast原始] 逐条 join，
一次定案 actor 语义或定案「不可用」。只读，不改任何文件。

用法：python tools/decode_actor_semantics.py [--log <path>]
"""
import argparse
import io
import json
import re
from pathlib import Path

DEFAULT_LOG = Path(r"C:/Users/Administrator/AppData/Local/com.loyshowdown.desktop/logs/assistant.log")


def parse(p: Path):
    """返回 games: [{header, header_i, rounds}], casts: [(game_idx, ts, skill, actor, target, v3side, v3pet, cur_side, cur_pet)],
    deaths: [(game_idx, raw_enemy, raw_my, owner, dead_side, dead_name)]"""
    games, casts, deaths = [], [], []
    cur = None
    gidx = -1
    with io.open(p, encoding="utf-8", errors="replace") as f:
        for i, line in enumerate(f):
            if "[manual-log] header " in line:
                try:
                    header = json.loads(line.split("[manual-log] header ", 1)[1])
                except Exception:
                    continue
                cur = {"header": header, "header_i": i, "rounds": []}
                games.append(cur)
                gidx += 1
                continue
            if cur is not None and "[manual-log] round " in line:
                try:
                    cur["rounds"].append(json.loads(line.split("[manual-log] round ", 1)[1]))
                except Exception:
                    pass
                continue
            if cur is None:
                continue
            m = re.search(
                r"\[v3影子\] skill=(\d+) actor簇(\d+) → (我|敌) ([^\s｜]+)｜现行=(.*?)｜(一致|分歧)",
                line,
            )
            if m:
                casts.append(
                    (gidx, line[1:20], int(m.group(1)), int(m.group(2)), None,
                     "my" if m.group(3) == "我" else "enemy", m.group(4), m.group(5))
                )
                continue
            m = re.search(r"\[cast原始\] skill=(\d+) actor=(-?\d+).*链判=(我|敌)?\s*([^\s（]*).*?槽(\d+)=(\S*)", line)
            if m:
                casts.append(
                    (gidx, line[1:20], int(m.group(1)), int(m.group(2)), None,
                     "my" if m.group(3) == "我" else ("enemy" if m.group(3) == "敌" else "?"), m.group(4) or "", None)
                )
                continue
            m = re.search(r"死亡原子：raw\(敌(\d+)/我(\d+) owner=(\d+)\) ⇒ dead=(我|敌)(\d+)→槽(\d+)→(\S+?)（", line)
            if m:
                deaths.append(
                    (gidx, int(m.group(1)), int(m.group(2)), int(m.group(3)),
                     m.group(4), int(m.group(5)), int(m.group(6)), m.group(7))
                )
    return games, casts, deaths


def manual_pairs(g: dict):
    """手动记录 → [(side, pet, skill), ...]（展开多技能行）。"""
    out = []
    for r in g["rounds"]:
        for side, pk, sk in (("my", "myPet", "mySkill"), ("enemy", "enemyPet", "enemySkill")):
            pet = r.get(pk)
            skills = r.get(sk) or ""
            for s in re.split(r"\s*/\s*", skills):
                s = s.strip()
                if not s or s.startswith("换人"):
                    continue
                out.append((side, pet, s))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--log", default=str(DEFAULT_LOG))
    args = ap.parse_args()
    games, casts, deaths = parse(Path(args.log))
    print(f"局数={len(games)} casts={len(casts)} deaths={len(deaths)}")
    for gi, g in enumerate(games):
        print(f"\n===== 局 {gi}（{len(g['rounds'])} 回合）我={g['header'].get('my', [])[:3]}… 敌={g['header'].get('enemy', [])[:3]}…")
        my = g["header"].get("my", [])
        en = g["header"].get("enemy", [])
        gc = [c for c in casts if c[0] == gi]
        gd = [d for d in deaths if d[0] == gi]
        # 假设检验 A：actor = 施放者槽位（我 1-6 / 敌 401-406）
        hitA = missA = hitB = missB = 0
        for (_, _, skill, actor, _, v3s, v3p, cur) in gc:
            if actor < 1 or actor > 406 or 6 < actor < 401:
                continue
            # A: 低=我
            sideA = "my" if actor <= 6 else "enemy"
            slotA = (actor - 1) if actor <= 6 else (actor - 401)
            nameA = (my if sideA == "my" else en)[slotA] if slotA < 6 else ""
            # B: 低=敌
            sideB = "enemy" if actor <= 6 else "my"
            slotB = (actor - 1) if actor <= 6 else (actor - 401)
            nameB = (my if sideB == "my" else en)[slotB] if slotB < 6 else ""
            # 与 v3 影子的「现行归属」对比（现行=池/图鉴链，大致可信侧别）
            if v3s and v3s != "?":
                if v3s == sideA: hitA += 1
                else: missA += 1
                if v3s == sideB: hitB += 1
                else: missB += 1
        print(f"  casts={len(gc)} | 假设A(低=我): 命中{hitA}/错{missA} | 假设B(低=敌): 命中{hitB}/错{missB}")
        # 死亡侧位证据
        for (_, re_, rm, owner, dside, did, slot, name) in gd:
            print(f"  death: raw(敌{re_}/我{rm}) dead={dside}{did}→{name} | 死方id段={'低' if did<400 else '高'} 另一方敌id段={'低' if re_<400 else '高'} 我id段={'低' if rm<400 else '高'}")
        # actor 值分布
        from collections import Counter
        c = Counter(a for (_, _, _, a, _, _, _, _) in gc)
        print(f"  actor 分布: {dict(sorted(c.items()))}")


if __name__ == "__main__":
    main()
