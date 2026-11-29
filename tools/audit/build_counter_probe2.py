#!/usr/bin/env python3
"""应对专项 v2:CORR-BATTLE-010 定向批(强制重启实弹场景 + 5 个未上场技能补齐)。

构造原理(2026-09-25 侦察):
- 恶意逃离(category=status,「脱离」)/ 踏雷(category=status,「回合结束返场」)
  是**状态类别**的脱离技能 ⇒ 敌方用它们即同时满足:
  ① 我方「强制重启」的应对状态触发条件(对手用状态技);
  ② 敌方自身进入脱离态(给 force_return_enemy 提供拽回目标)。
- B 型队全员只带状态技 ⇒ 规则 AI 被迫每回合出状态(提高触发密度)。

A 型队(应对方): 强制重启 + 5 个未上场应对技能(无风/热身/盛开/破绽/重金属粉尘)。
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_review_kit as kit  # noqa: E402

A_TARGETS = ['强制重启', '无风', '热身', '盛开', '破绽', '重金属粉尘']
B_TARGETS = ['恶意逃离', '踏雷']


def main():
    skills, forms, learnsets, skill_rows = kit.load_data()
    by_name = {s['name']: s for s in skills}
    non_attack = [s['name'] for s in skills if s['category'] in ('status', 'defense')]

    def carriers_of(name, pool_uids):
        return sorted(uid for uid in pool_uids if name in learnsets.get(uid, set()))

    all_uids = [u for u in forms if u in learnsets]

    teams = []
    # A 型:强制重启 + 未上场技能,各自组队(优先技能载体,队内 pokedex 去重)
    for target in A_TARGETS:
        members, seen, used = [], set(), set()
        for uid in carriers_of(target, all_uids):
            f = forms[uid]
            if f['pokedex'] in seen:
                continue
            seen.add(f['pokedex'])
            learned = sorted(learnsets.get(uid, set()))
            extra = [s for s in learned if s in A_TARGETS and s != target and s not in used]
            # 关键:填充**仅限非攻击技** ⇒ 目标技能成为该宠唯一攻击技,
            # 规则 AI(按伤害选招)必然使用它(此前被同队更强攻击技挤掉,实弹零使用)
            fill = [s for s in learned if s not in A_TARGETS and s in non_attack]
            if not fill:
                fill = [s for s in learned if s != target and s not in A_TARGETS][:1]
            carried = ([target] + extra + fill)[:4]
            used.update(extra)
            members.append(kit.snap_pet(f, carried, skill_rows))
            if len(members) == 6:
                break
        if members:
            teams.append({'source': 'plaza', 'label': f'重启队{len(teams) + 1:02d}-{target}',
                          'targets': target, 'pets': members, 'resonance_magic': None})

    # B 型:全员状态/防御(强制每回合出状态 → 触发应对 + 自身脱离)
    for target in B_TARGETS:
        members, seen = [], set()
        for uid in carriers_of(target, all_uids):
            f = forms[uid]
            if f['pokedex'] in seen:
                continue
            seen.add(f['pokedex'])
            learned = sorted(learnsets.get(uid, set()))
            carried = ([target] + [s for s in learned if s in non_attack and s != target])[:4]
            if not carried:
                continue
            members.append(kit.snap_pet(f, carried, skill_rows))
            if len(members) == 6:
                break
        if members:
            teams.append({'source': 'plaza', 'label': f'脱离队{len(teams) + 1:02d}-{target}',
                          'targets': target, 'pets': members, 'resonance_magic': None})

    out = kit.safe('tools/ml/training_data/review/lineups_counter2.json')
    out.write_text(json.dumps(teams, ensure_ascii=False), encoding='utf-8')
    print(f'专项 v2 阵容: {len(teams)} 队 → {out}')
    for t in teams:
        print(' ', t['label'], '→', t['targets'], f"({len(t['pets'])} 只)")


if __name__ == '__main__':
    main()
