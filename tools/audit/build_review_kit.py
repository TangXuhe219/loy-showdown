#!/usr/bin/env python3
"""T2′ 审查套件生成器(CORR-BATTLE-010:真实阵容左右互搏 + 人工审日志)。

产出:
1. docs/data/技能特性覆盖矩阵_20260924.{md,csv} —— T1「阵容构造地图」
2. tools/ml/training_data/review/lineups_v1.json —— 覆盖导向阵容库
   (--teams-file 快照格式;label/targets 供人工审日志对照)

实现位点检测为源码静态文本匹配(诚实标注:命中≠实现正确,只证明「有位点」)。
"""
import csv
import json
import re
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def safe(rel: str) -> Path:
    """规范化并校验路径,限制在仓库根目录内(禁 ../ 越界)。"""
    q = (ROOT / rel).resolve()
    if not q.is_relative_to(ROOT):
        raise SystemExit(f'路径越界被拒: {q}')
    return q


DB = safe('.dev_data/loy_showdown.sqlite')
BC = safe('core/battle-core/src')


# ── Rust 实现位点提取(静态文本匹配) ──────────────────────────────

def extract_trait_regs():
    src = (BC / 'abilities' / 'trait_registry.rs').read_text(encoding='utf-8')
    regs = {}
    for m in re.finditer(r'reg\.register\("([^"]+)",\s*Box::new\(super::(\w+)', src):
        name, impl_type = m.group(1), m.group(2)
        regs[name] = (impl_type, impl_type == 'NoTrait')
    return regs


def extract_special_channel_names():
    """特殊通道实现探测:不走 TraitRegistry、但在 battle-core 源码中以字面量
    出现的特性名(如「正模标本」= pre_turn 复活判定,ADR-042)。"""
    names = set()
    for p in BC.rglob('*.rs'):
        txt = p.read_text(encoding='utf-8', errors='ignore')
        names.update(re.findall(r'"([^"]{2,8})"', txt))
    return names


def extract_skill_effect_names():
    src = (BC / 'abilities' / 'skill_effect_registry.rs').read_text(encoding='utf-8')
    return set(re.findall(r'register(?:_passive_watcher)?\("([^"]+)"', src))


def extract_handler_names():
    src = (BC / 'engine' / 'skill_effect_handler.rs').read_text(encoding='utf-8')
    names = set()
    for line in src.splitlines():
        if '=>' in line and '"' in line.split('=>')[0]:
            names.update(re.findall(r'"([^"]+)"', line.split('=>')[0]))
    return names


# ── 数据拉取 ────────────────────────────────────────────────────

def load_data():
    db = sqlite3.connect(str(DB))
    cur = db.cursor()
    cur.execute("""
        SELECT name, season, has_effects, category, counter_type, qiao_bian_scope,
               is_charge_skill, is_combo, is_interrupt, is_swift, power_value, cost_base, priority,
               max_hits
        FROM skills""")
    skills = [
        {
            'name': r[0], 'season': r[1] or '-', 'has_effects': r[2] == 1,
            'category': r[3], 'counter_type': r[4] or 'none', 'qiao_bian': bool(r[5]),
            'charge': r[6] == 1, 'combo': r[7] == 1, 'interrupt': r[8] == 1,
            'swift': r[9] == 1, 'power': r[10] or 0, 'cost': r[11] or 0,
            'priority': r[12] or 0, 'max_hits': r[13],
        }
        for r in cur.fetchall()
    ]
    cur.execute("""
        SELECT form_uid, pet_name, form_name, pokedex_no, form_type,
               trait_name, evolution_stage, primary_type, secondary_type,
               hp, attack, magic_attack, defense, magic_defense, speed
        FROM pet_forms WHERE form_type != 'leader'""")
    forms = {}
    for r in cur.fetchall():
        forms[r[0]] = {
            'form_uid': r[0], 'pet_name': r[1], 'form_name': r[2] or '',
            'pokedex': r[3], 'trait': r[5], 'stage': r[6] or 1,
            't1': r[7], 't2': r[8],
            'stats': [r[9], r[10], r[11], r[12], r[13], r[14]],
        }
    cur.execute("""
        SELECT l.pet_form_uid, s.name FROM pet_form_skills l
        JOIN skills s ON s.skill_uid = l.skill_uid""")
    learnsets = {}
    for uid, sname in cur.fetchall():
        learnsets.setdefault(uid, set()).add(sname)
    cur.execute("""SELECT name, type, category, cost_base, power_value, priority, max_hits,
        has_effects, transmission, has_burst, counter_type, is_combo, is_interrupt,
        is_charge_skill, is_swift, is_common, qiao_bian_scope FROM skills""")
    skill_rows = {r[0]: r for r in cur.fetchall()}
    db.close()
    return skills, forms, learnsets, skill_rows


# ── 覆盖目标 ────────────────────────────────────────────────────

def build_targets(skills):
    def mech(s):
        return (s['counter_type'] != 'none' or s['qiao_bian'] or s['charge']
                or s['combo'] or s['interrupt'] or s['swift'])

    targets = {}
    for s in skills:
        reasons = []
        if s['has_effects']:
            reasons.append('效果技')
        if s['season'] in ('S2', 'S3', 'S4'):
            reasons.append(f"新赛季{s['season']}")
        if mech(s):
            reasons.append('机制标记')
        if s['counter_type'] != 'none':
            reasons.append('应对类')
        if s['qiao_bian']:
            reasons.append('巧变')
        if reasons:
            targets[s['name']] = reasons
    return targets


# ── 阵容构造 ────────────────────────────────────────────────────

def snap_skill(row):
    (name, type_, category, cost, power, priority, max_hits, has_fx, trans,
     burst, counter, combo, interrupt, charge, swift, common, qbs) = row
    return {
        'name': name, 'power': power or 0, 'type': type_ or 'normal',
        'category': category or 'status', 'priority': priority or 0,
        'energy_cost': cost or 0, 'max_hits': max_hits,
        'has_additional_effects': (has_fx or 0) == 1, 'transmission': trans or 0,
        'has_burst': (burst or 0) == 1, 'counter_type': counter or 'none',
        'is_combo': (combo or 0) == 1, 'is_interrupt': (interrupt or 0) == 1,
        'is_charge_skill': (charge or 0) == 1, 'is_swift': (swift or 0) == 1,
        'is_common': (common or 0) == 1,
        'qiao_bian_scope': json.loads(qbs) if qbs else None,
    }


def snap_pet(form, carried_names, skill_rows):
    t = [form['t1']] + ([form['t2']] if form['t2'] else [])
    st = form['stats']
    return {
        'name': form['pet_name'], 'form_uid': form['form_uid'], 'types': t,
        'trait_name': form['trait'], 'level': 100, 'hp': st[0],
        'skills': [snap_skill(skill_rows[n]) for n in carried_names if n in skill_rows],
        'attack': st[1], 'magic_attack': st[2], 'defense': st[3],
        'magic_defense': st[4], 'speed': st[5],
        'nature_name': None, 'bloodline_element': None, 'bloodline_type': None,
        'has_branch_evolution': False, 'leader_forms': None, 'leader_form_infos': [],
        'ball_type': None, 'devolution_chain': [], 'initial_evolution_index': None,
        'is_placeholder': False,
        'base_stats': {'hp': st[0], 'attack': st[1], 'magic_attack': st[2],
                       'defense': st[3], 'magic_defense': st[4], 'speed': st[5]},
    }


def build_lineups(skills, forms, learnsets, skill_rows, targets):
    by_name = {s['name']: s for s in skills}
    carriers = {}
    for uid, learned in learnsets.items():
        if uid not in forms:
            continue
        for sname in learned:
            if sname in targets:
                carriers.setdefault(sname, []).append(uid)
    trait_carriers = {}
    for uid, f in forms.items():
        if f['trait']:
            trait_carriers.setdefault(f['trait'], []).append(uid)
    for lst in carriers.values():
        lst.sort()
    for lst in trait_carriers.values():
        lst.sort()

    todo_skills = sorted(targets.keys())
    todo_traits = sorted(trait_carriers.keys())
    used_pokedex = set()
    covered_skills, covered_traits = set(), set()
    teams = []

    def carrier_score(uid):
        f = forms[uid]
        learned = learnsets.get(uid, set())
        return (len([s for s in learned if s in targets]), f['trait'] in todo_traits)

    while (todo_traits or todo_skills) and len(teams) < 60:
        members, member_pokedex = [], set()
        targets_here = []
        while todo_traits and len(members) < 6:
            trait = todo_traits[0]
            pick = None
            for uid in trait_carriers.get(trait, []):
                if forms[uid]['pokedex'] in member_pokedex or forms[uid]['pokedex'] in used_pokedex:
                    continue
                pick = uid
                break
            if pick is None:
                todo_traits.pop(0)
                continue
            todo_traits.remove(trait)
            covered_traits.add(trait)
            member_pokedex.add(forms[pick]['pokedex'])
            members.append(pick)
            targets_here.append(trait)
        while todo_skills and len(members) < 6:
            sname = todo_skills[0]
            pick = None
            for uid in sorted(carriers.get(sname, []), key=carrier_score, reverse=True):
                if forms[uid]['pokedex'] in member_pokedex or forms[uid]['pokedex'] in used_pokedex:
                    continue
                pick = uid
                break
            if pick is None:
                todo_skills.pop(0)
                continue
            todo_skills.remove(sname)
            covered_skills.add(sname)
            member_pokedex.add(forms[pick]['pokedex'])
            members.append(pick)
            targets_here.append(sname)
        if not members:
            break
        used_pokedex |= member_pokedex
        pets = []
        for uid in members:
            f = forms[uid]
            learned = sorted(learnsets.get(uid, set()))
            t_skills = [s for s in learned if s in targets]
            fillers = [s for s in learned if s not in t_skills and by_name.get(s, {}).get('has_effects')]
            fillers += [s for s in learned if s not in t_skills and s not in fillers]
            pets.append(snap_pet(f, (t_skills + fillers)[:4], skill_rows))
        teams.append({
            'source': 'plaza',
            'label': f'覆盖队{len(teams) + 1:02d}',
            'targets': '/'.join(targets_here[:12]),
            'pets': pets,
            'resonance_magic': None,
        })
    return teams, covered_skills, covered_traits


def main():
    skills, forms, learnsets, skill_rows = load_data()
    trait_regs = extract_trait_regs()
    special_names = extract_special_channel_names()
    skill_fx = extract_skill_effect_names()
    handler_names = extract_handler_names()
    targets = build_targets(skills)

    out_csv = safe('docs/data/技能特性覆盖矩阵_20260924.csv')
    out_md = safe('docs/data/技能特性覆盖矩阵_20260924.md')
    out_lineups = safe('tools/ml/training_data/review/lineups_v1.json')
    out_csv.parent.mkdir(parents=True, exist_ok=True)
    out_lineups.parent.mkdir(parents=True, exist_ok=True)

    with out_csv.open('w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['kind', 'name', 'season', 'flags', 'impl_site', 'impl_status', 'carriers', 'target'])
        for s in skills:
            sites = []
            if s['name'] in skill_fx:
                sites.append('skill_effect_registry')
            if s['name'] in handler_names:
                sites.append('skill_effect_handler')
            mech = ','.join([x for x, on in [('应对', s['counter_type'] != 'none'), ('巧变', s['qiao_bian']),
                                             ('蓄力', s['charge']), ('连击', s['combo']),
                                             ('打断', s['interrupt']), ('迅捷', s['swift'])] if on])
            impl = '+'.join(sites) if sites else ('纯数值技' if not s['has_effects'] else '效果技无位点')
            w.writerow(['skill', s['name'], s['season'], mech, '+'.join(sites), impl,
                        sum(1 for ls in learnsets.values() if s['name'] in ls),
                        '/'.join(targets.get(s['name'], []))])
        trait_count = {}
        for f in forms.values():
            if f['trait']:
                trait_count[f['trait']] = trait_count.get(f['trait'], 0) + 1
        for t in sorted(trait_count):
            reg = trait_regs.get(t)
            if reg:
                status = '白板' if reg[1] else '注册'
            elif t in special_names:
                status = '注册(特殊通道)'
            else:
                status = '未注册'
            w.writerow(['trait', t, '-', '', reg[0] if reg else '', status, trait_count[t], '特性覆盖'])

    n_effect = sum(1 for s in skills if s['has_effects'])
    def generic_carried(s):
        # 效果由引擎通用机制承载(连击/打断/蓄力/迅捷/巧变/先手字段),无需专位点
        return bool(s['qiao_bian'] or s['combo'] or s['interrupt'] or s['charge']
                    or s['swift'] or s['priority'] != 0 or s['max_hits'])

    no_site = [s['name'] for s in skills
               if s['has_effects'] and s['name'] not in skill_fx
               and s['name'] not in handler_names and not generic_carried(s)]
    generic_list = [s['name'] for s in skills
                    if s['has_effects'] and s['name'] not in skill_fx
                    and s['name'] not in handler_names and generic_carried(s)]
    s234 = [s for s in skills if s['season'] in ('S2', 'S3', 'S4')]
    counter_skills = [s['name'] for s in skills if s['counter_type'] != 'none']
    qiao_skills = [s['name'] for s in skills if s['qiao_bian']]
    all_traits = {f['trait'] for f in forms.values() if f['trait']}
    unreg_traits = sorted(t for t in all_traits if t not in trait_regs and t not in special_names)
    bait_traits = sorted(t for t in all_traits if trait_regs.get(t, (None, False))[1])

    with out_md.open('w', encoding='utf-8') as f:
        f.write('# 技能特性覆盖矩阵(2026-09-24 · T1 阵容构造地图)\n\n')
        f.write('> 生成: `tools/audit/build_review_kit.py`。实现位点 = 源码静态文本匹配')
        f.write('(**命中≠实现正确**,只证明「有位点」;行为正确性由 T2′ 左右互搏人工审查裁决,CORR-BATTLE-010)。\n\n')
        f.write('## 总览\n\n| 项 | 数 |\n|---|---|\n')
        f.write(f'| 技能总数 | {len(skills)} |\n| 效果技(has_effects) | {n_effect} |\n')
        f.write(f'| 效果技无实现位点 | {len(no_site)} |\n')
        f.write(f'| 新赛季 S2~S4 | {len(s234)} |\n| 应对类技能 | {len(counter_skills)} |\n| 巧变技能 | {len(qiao_skills)} |\n')
        f.write(f'| 特性种类 | {len(all_traits)} |\n| 未注册特性 | {len(unreg_traits)} |\n| 白板特性 | {len(bait_traits)} |\n\n')
        f.write('## 效果技无实现位点(优先审查)\n\n')
        f.write('、'.join(no_site) if no_site else '(无)')
        f.write('\n\n## 通用机制承载(效果由连击/打断/蓄力/迅捷/巧变/先手字段实现,非专位点)\n\n')
        f.write('、'.join(generic_list) if generic_list else '(无)')
        f.write('\n\n## 白板特性\n\n' + ('、'.join(bait_traits) if bait_traits else '(无)'))
        f.write('\n\n## 未注册特性\n\n' + ('、'.join(unreg_traits) if unreg_traits else '(无)'))
        f.write('\n\n## 新赛季 S2~S4 技能(逐名点名审查)\n\n')
        for s in s234:
            f.write(f"- **{s['name']}**({s['season']},{s['category']})\n")
        f.write('\n## 应对类技能(DBT-ENGINE-006/007 债区)\n\n' + '、'.join(counter_skills))
        f.write('\n\n## 巧变技能\n\n' + '、'.join(qiao_skills) + '\n')

    teams, cov_s, cov_t = build_lineups(skills, forms, learnsets, skill_rows, targets)
    out_lineups.write_text(json.dumps(teams, ensure_ascii=False), encoding='utf-8')
    print('覆盖矩阵 →', out_md)
    print(f'效果技无位点 {len(no_site)} | 未注册特性 {len(unreg_traits)} | 白板 {len(bait_traits)}')
    print(f'阵容库: {len(teams)} 队 →', out_lineups)
    print(f'覆盖: 目标技能 {len(cov_s)}/{len(targets)} · 特性 {len(cov_t)}/{len(all_traits)}')


if __name__ == '__main__':
    main()
