#!/usr/bin/env python3
"""应对专项探针阵容生成(CORR-BATTLE-010 定向批)。

思路:规则 AI 只在没有攻击技时才选状态/防御技 ⇒ 常规批里应对触发天然稀少。
本工具**强制构造**触发场景:
- A 型队「应对方」:每只携带 ≥1 应对技能 + 非攻击填充(制造"我方出应对")
- B 型队「触发方」:每只只带状态/防御类(无攻击技)⇒ 规则 AI 被迫每回合出状态/防御
  (对齐"对手出状态/防御 → 我方应对触发"的文本条件)

复用 build_review_kit 的快照构建(单一实现,L2-011)。
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_review_kit as kit  # noqa: E402

COUNTER_CATEGORY = {'counter_status': 'status', 'counter_defense': 'defense', 'counter_attack': 'physical'}


def main():
    skills, forms, learnsets, skill_rows = kit.load_data()
    by_name = {s['name']: s for s in skills}
    counter_skills = [s for s in skills if s['counter_type'] != 'none']
    print(f'应对技能 {len(counter_skills)} 个:', {t: sum(1 for s in counter_skills if s["counter_type"] == t)
                                            for t in COUNTER_CATEGORY})

    # 非攻击技索引(状态/防御;含聚能等通用技)
    non_attack = [s['name'] for s in skills if s['category'] in ('status', 'defense')]

    # 载体:A 型(带应对技)与 B 型(全非攻击)
    a_carriers, b_carriers = {}, {}
    for uid, learned in learnsets.items():
        if uid not in forms:
            continue
        cnt = [s for s in learned if by_name.get(s, {}).get('counter_type', 'none') != 'none']
        nan = [s for s in learned if s in non_attack]
        if cnt:
            a_carriers[uid] = sorted(cnt)
        if len(nan) >= 2:
            b_carriers[uid] = sorted(nan)

    a_uids = sorted(a_carriers)
    b_uids = sorted(b_carriers)

    # 分配 78 个应对技能到 A 型队员(每人最多 4,择优=可学数多者)
    pending = [s['name'] for s in counter_skills]
    touched = {}   # uid → [counter skill names]
    for name in pending:
        best = None
        for uid in a_uids:
            if name in a_carriers.get(uid, []) and uid not in touched:
                best = uid
                break
        if best is None:
            for uid in a_uids:
                if name in a_carriers.get(uid, []) and len(touched.get(uid, [])) < 3:
                    best = uid
                    break
        if best is None and a_uids:
            # 允许一只携带多个(队内去重按物种在组队时处理)
            for uid in a_uids:
                if name in a_carriers.get(uid, []):
                    best = uid
                    break
        if best is not None:
            touched.setdefault(best, []).append(name)

    teams = []
    # A 型队:每 6 只一组,队内 pokedex 去重
    members, seen = [], set()
    for uid, cnt_skills in sorted(touched.items()):
        f = forms[uid]
        if f['pokedex'] in seen:
            continue
        seen.add(f['pokedex'])
        learned = sorted(learnsets.get(uid, set()))
        fill = [s for s in learned if s in non_attack and s not in cnt_skills]
        fill += [s for s in learned if s not in cnt_skills and s not in fill]
        members.append(kit.snap_pet(f, (cnt_skills + fill)[:4], skill_rows))
        if len(members) == 6:
            teams.append({'source': 'plaza', 'label': f'应对队{len(teams) + 1:02d}-A',
                          'targets': '/'.join([s for m in members for s in [m['name']]]),
                          'pets': members, 'resonance_magic': None})
            members, seen = [], set()
    if members:
        teams.append({'source': 'plaza', 'label': f'应对队{len(teams) + 1:02d}-A',
                      'targets': '应对残留', 'pets': members, 'resonance_magic': None})

    # B 型队:全非攻击(触发方),凑与 A 型队数相当
    n_b = max(4, len(teams) // 2)
    members, seen = [], set()
    for uid in b_uids:
        f = forms[uid]
        if f['pokedex'] in seen:
            continue
        seen.add(f['pokedex'])
        learned = sorted(learnsets.get(uid, set()))
        fill = [s for s in learned if s in non_attack]
        members.append(kit.snap_pet(f, fill[:4], skill_rows))
        if len(members) == 6:
            teams.append({'source': 'plaza', 'label': f'触发队{len(teams) + 1:02d}-B',
                          'targets': '对手用状态/防御以触发应对', 'pets': members, 'resonance_magic': None})
            members, seen = [], set()
            if len([t for t in teams if t['label'].endswith('-B')]) >= n_b:
                break

    out = kit.safe('tools/ml/training_data/review/lineups_counter.json')
    out.write_text(json.dumps(teams, ensure_ascii=False), encoding='utf-8')
    a_teams = sum(1 for t in teams if t['label'].endswith('-A'))
    print(f'应对专项阵容: {len(teams)} 队(A={a_teams} / B={len(teams) - a_teams}) → {out}')


if __name__ == '__main__':
    main()
