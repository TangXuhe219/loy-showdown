# -*- coding: utf-8 -*-
"""把本地种子花名册同步进生产权威库（traits / skills / pet_forms / pet_form_skills）。

背景（2026-11-05）：生产权威库自 2026-09-19 未刷新（621 形态 / 243 特性），
S5 新精灵与其特性、技能在服务端不可见——特性评级题库按 `traits` + `pet_forms`
读取，云梦豚的「吐水」等特性因此不出现（台账 R-20261102-005）。

本脚本只做**增量 + 受限字段更新**，不整库替换、不动其它表：
  - traits：只插入生产缺失的特性名（权威库 name UNIQUE；同名多行先取一条）
  - skills：只插入生产缺失的技能
  - pet_forms：缺失 form_uid 插入；已存在的只更新
    trait_name / leader_trait_name / is_leader_form / family_id / evolution_stage /
    evolves_from_uid / form_type（不动种族值、身份、描述等既有值）
  - pet_form_skills：只给本次新插入的形态补学习面

用法：
    python tools/sync_authoritative_roster.py --auth <auth.sqlite> --dry-run
    python tools/sync_authoritative_roster.py --auth <auth.sqlite> --execute
"""
import argparse
import re
import sqlite3

SEED = 'assets/seed_data/seed_rust.db'

# 占位特性（游戏未揭示）：只存在于 pet_forms.trait_name，**禁止插入 traits 表**——
# 特性评级目录/每日题库按 traits + pet_forms 联合构建，插进去会让「？？？」成为
# 可评特性并进每日题（2026-12-12 涟漪白发路路同步时发现；评级目录无此行时读侧自然过滤）。
PLACEHOLDER_TRAIT_NAMES = {'？？？'}


def clean_desc(s: str) -> str:
    s = re.sub(r'<desc_id=\d+>|</>', '', s or '')
    return s.replace('\u200b', '')


def pick_traits(seed):
    """同名多行 → 取一条：优先无 markup/零宽字符，其次 id 最小。"""
    picked = {}
    for row in seed.execute(
        'SELECT id, name, description, icon_id FROM traits ORDER BY id'
    ):
        tid, name, desc, icon = row
        cur = picked.get(name)
        if cur is None:
            picked[name] = row
        elif clean_desc(desc) == desc and clean_desc(cur[2]) != cur[2]:
            picked[name] = row
    return picked


def load_seed_forms(seed):
    return list(seed.execute(
        'SELECT form_uid, pokedex_no, pet_name, form_name, primary_type, secondary_type, '
        'hp, attack, magic_attack, defense, magic_defense, speed, '
        'trait_name, leader_trait_name, is_leader_form, is_boss_form, description, '
        'evolves_from_uid, family_id, evolution_stage, '
        'height_min, height_max, weight_min, weight_max, form_type '
        'FROM pet_forms'
    ))


def load_seed_skills(seed):
    return list(seed.execute(
        'SELECT id, name, power, type, category, priority, cost, max_hits, '
        'has_additional_effects, transmission, has_burst, counter_type, '
        'defense_damage_reduction, counter_damage_multiplier, counter_power_bonus, '
        'counter_hit_multiplier, counter_hit_override, is_combo, is_interrupt, '
        'is_charge_skill, is_swift, is_common, description, '
        "'' AS name_en, '' AS description_en "
        'FROM skills'
    ))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--auth', required=True)
    ap.add_argument('--seed', default=SEED)
    ap.add_argument('--dry-run', action='store_true', help='预览（默认行为）')
    ap.add_argument('--execute', action='store_true')
    args = ap.parse_args()

    auth = sqlite3.connect(args.auth)
    seed = sqlite3.connect(args.seed)

    have_traits = {r[0] for r in auth.execute('SELECT name FROM traits')}
    picked_all = pick_traits(seed)
    # 占位特性不进 traits（见 PLACEHOLDER_TRAIT_NAMES 注释）；pet_forms 的 trait_name 照常同步
    #（prod 既有行本就带 '？？？' 且无 traits 行，评级读侧按 traits 主表过滤）。
    new_traits = [
        r for n, r in picked_all.items()
        if n not in have_traits and n not in PLACEHOLDER_TRAIT_NAMES
    ]
    skipped_placeholders = [n for n in picked_all if n in PLACEHOLDER_TRAIT_NAMES and n not in have_traits]
    if skipped_placeholders:
        print(f'占位特性（跳过不入 traits）：{skipped_placeholders}')
    print(f'traits: 生产 {len(have_traits)}，新增 {len(new_traits)}')
    for r in new_traits:
        print('  +', r[1])

    have_skills = {r[0] for r in auth.execute('SELECT name FROM skills')}
    seed_skills = load_seed_skills(seed)
    new_skills = [s for s in seed_skills if s[1] not in have_skills]
    print(f'skills: 生产 {len(have_skills)}，新增 {len(new_skills)}')

    seed_forms = load_seed_forms(seed)
    auth_forms = {r[1]: r[0] for r in auth.execute('SELECT id, form_uid FROM pet_forms')}
    new_forms = [f for f in seed_forms if f[0] not in auth_forms]
    print(f'pet_forms: 生产 {len(auth_forms)}，新增 {len(new_forms)}')
    for f in new_forms:
        print('  +', f[1], f[2], f[3])

    if not args.execute:
        print('\n[dry-run] 未写入')
        return

    auth.execute('BEGIN')
    try:
        for tid, name, desc, icon in new_traits:
            auth.execute(
                "INSERT INTO traits (id, name, description, is_permanent, is_leader_trait, "
                "initial_energy, energy_cap, initial_hp_percent, name_en, description_en, icon_id) "
                "VALUES (?, ?, ?, 0, 0, NULL, NULL, NULL, '', '', ?)",
                (tid, name, desc, icon or ''))

        for s in new_skills:
            auth.execute(
                "INSERT INTO skills (id, name, power, type, category, priority, cost, max_hits, "
                "has_additional_effects, transmission, has_burst, counter_type, "
                "defense_damage_reduction, counter_damage_multiplier, counter_power_bonus, "
                "counter_hit_multiplier, counter_hit_override, is_combo, is_interrupt, "
                "is_charge_skill, is_swift, is_common, description, name_en, description_en) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                s)

        for f in seed_forms:
            (uid, pno, pet, form, t1, t2, hp, atk, matk, df, mdf, spd,
             trait, leader_trait, is_leader, is_boss, desc, evolve_from, family, stage,
             hmin, hmax, wmin, wmax, form_type) = f
            if uid in auth_forms:
                auth.execute(
                    "UPDATE pet_forms SET trait_name=?, leader_trait_name=?, is_leader_form=?, "
                    "family_id=?, evolution_stage=?, evolves_from_uid=?, form_type=? "
                    "WHERE form_uid=?",
                    (trait, leader_trait, is_leader, family, stage, evolve_from, form_type, uid))
            else:
                auth.execute(
                    "INSERT INTO pet_forms (form_uid, pokedex_no, pet_name, form_name, "
                    "primary_type, secondary_type, hp, attack, magic_attack, defense, "
                    "magic_defense, speed, trait_name, leader_trait_name, is_leader_form, "
                    "is_boss_form, description, evolves_from_uid, family_id, evolution_stage, "
                    "height_min, height_max, weight_min, weight_max, form_type) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (uid, pno, pet, form, t1, t2, hp, atk, matk, df, mdf, spd,
                     trait, leader_trait, is_leader, is_boss, desc, evolve_from, family, stage,
                     hmin, hmax, wmin, wmax, form_type))

        new_uids = [f[0] for f in new_forms]
        n_links = 0
        if new_uids:
            auth_uid_to_id = {r[1]: r[0] for r in auth.execute('SELECT id, form_uid FROM pet_forms')}
            seed_uid_to_id = {r[1]: r[0] for r in seed.execute('SELECT id, form_uid FROM pet_forms')}
            for uid in new_uids:
                sid_new = auth_uid_to_id.get(uid)
                sid_old = seed_uid_to_id.get(uid)
                if not sid_new or not sid_old:
                    continue
                for lm, ll, sk in seed.execute(
                    'SELECT learn_method, learn_level, skill_id FROM pet_form_skills '
                    'WHERE form_id=?', (sid_old,)):
                    auth.execute(
                        "INSERT INTO pet_form_skills (form_id, skill_id, learn_method, learn_level) "
                        "VALUES (?, ?, ?, ?)", (sid_new, sk, lm or 'level_up', ll or 1))
                    n_links += 1
            print(f'pet_form_skills: 新增 {n_links} 行')
        auth.execute('COMMIT')
    except Exception:
        auth.execute('ROLLBACK')
        raise
    print('[execute] 已提交')


if __name__ == '__main__':
    main()
