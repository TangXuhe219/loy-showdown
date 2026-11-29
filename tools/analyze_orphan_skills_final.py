# -*- coding: utf-8 -*-
"""
最终分析：用 can_changed 字段交叉验证，输出"真正需要复核"的清单。

关键发现：SKILL_CONF 中 can_changed=1 表示"玩家可学习/可更换技能"，
缺失此字段的技能是系统内部技能（应对！反击、首领、boss、状态反应等）。

import_bindata_v37.py 当前只过滤 ID>=7990000 和名字含测试关键词的技能，
未利用 can_changed 字段过滤，导致 307 个非玩家技能被导入 skills 表。

本脚本输出三类需人工复核的清单：
1. 孤立技能中 can_changed=1 的 13 条（疑似真实玩家技能被遗漏学习）
2. 已学习技能中 can_changed 缺失的 33 条（疑似被错误关联）
3. PETBASE 引用但未导入 pet_form_skills 的 12 条（疑似数据导入遗漏）
"""
import json
import os
import sqlite3
import csv

DB_PATH = r'D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite'
SKILL_CONF = r'D:\VScodeWorkspace\loy_showdown\temp_references\github_references\pak-public-kit\output\data\BinData\SKILL_CONF.json'
PETBASE_CONF = r'D:\VScodeWorkspace\loy_showdown\temp_references\github_references\pak-public-kit\output\data\BinData\PETBASE_CONF.json'
OUT_DIR = r'D:\VScodeWorkspace\loy_showdown\tools\reports'
os.makedirs(OUT_DIR, exist_ok=True)


def main():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    with open(SKILL_CONF, 'r', encoding='utf-8') as f:
        raw = json.load(f)
    skill_conf = raw['RocoDataRows'] if 'RocoDataRows' in raw else raw

    # 取所有 skills 表的 game_skill_id 与 skill_uid 映射
    cur.execute("SELECT game_skill_id, skill_uid, name FROM skills")
    all_db_skills = {r['game_skill_id']: dict(r) for r in cur.fetchall()}

    # 标记每个 skill_uid 是否被学习
    cur.execute("SELECT DISTINCT skill_uid FROM pet_form_skills")
    learned_uids = {r['skill_uid'] for r in cur.fetchall()}

    # ============ 1. 用 can_changed 字段做交叉统计 ============
    print("=" * 80)
    print("【1】can_changed 字段 × 是否被学习 交叉表")
    print("=" * 80)
    # 4 个象限：
    #   A: can_changed=1 且 被学习  → 玩家技能，正确
    #   B: can_changed=1 且 未学习   → 疑似遗漏（应该被学习但没关联）
    #   C: can_changed 缺失 且 被学习 → 疑似错误关联（不应被学习但被关联）
    #   D: can_changed 缺失 且 未学习 → 系统内部技能，正确未关联
    quad_A = []  # can_changed=1 + learned
    quad_B = []  # can_changed=1 + orphan
    quad_C = []  # no can_changed + learned
    quad_D = []  # no can_changed + orphan

    for gid, db_skill in all_db_skills.items():
        key = str(gid)
        conf_data = skill_conf.get(key, {})
        has_cc = 'can_changed' in conf_data and conf_data.get('can_changed') == 1
        is_learned = db_skill['skill_uid'] in learned_uids
        if has_cc and is_learned:
            quad_A.append((db_skill, conf_data))
        elif has_cc and not is_learned:
            quad_B.append((db_skill, conf_data))
        elif not has_cc and is_learned:
            quad_C.append((db_skill, conf_data))
        else:
            quad_D.append((db_skill, conf_data))

    print(f"  A: can_changed=1 + 被学习  = {len(quad_A)} 条  （玩家技能，正确）")
    print(f"  B: can_changed=1 + 未学习  = {len(quad_B)} 条  （疑似遗漏，需复核）")
    print(f"  C: 无 can_changed + 被学习 = {len(quad_C)} 条  （疑似错误关联，需复核）")
    print(f"  D: 无 can_changed + 未学习 = {len(quad_D)} 条  （系统内部技能，正确未关联）")

    # ============ 2. 输出 B 象限（疑似遗漏的玩家技能）============
    print()
    print("=" * 80)
    print(f"【2】B 象限：can_changed=1 但未被学习的技能（{len(quad_B)} 条，疑似真实遗漏）")
    print("=" * 80)
    quad_B_sorted = sorted(quad_B, key=lambda x: x[0]['game_skill_id'])
    for db_skill, conf in quad_B_sorted:
        print(f"  gid={db_skill['game_skill_id']:>10} | name={db_skill['name']:<20} | "
              f"Skill_Type={conf.get('Skill_Type')} | dam_type={conf.get('skill_dam_type')} | "
              f"dam_para={conf.get('dam_para')} | desc={(conf.get('desc') or '')[:40]}")

    # ============ 3. 输出 C 象限（疑似错误关联）============
    print()
    print("=" * 80)
    print(f"【3】C 象限：无 can_changed 但被学习的技能（{len(quad_C)} 条，疑似错误关联）")
    print("=" * 80)
    quad_C_sorted = sorted(quad_C, key=lambda x: x[0]['game_skill_id'])
    for db_skill, conf in quad_C_sorted:
        # 查被多少形态学习
        cur.execute("SELECT COUNT(*) AS c FROM pet_form_skills WHERE skill_uid = ?", (db_skill['skill_uid'],))
        learned_cnt = cur.fetchone()['c']
        print(f"  gid={db_skill['game_skill_id']:>10} | name={db_skill['name']:<20} | "
              f"learned_cnt={learned_cnt} | Skill_Type={conf.get('Skill_Type')} | "
              f"desc={(conf.get('desc') or '')[:40]}")

    # ============ 4. PETBASE 引用但未导入 pet_form_skills 的孤立技能 ============
    print()
    print("=" * 80)
    print("【4】PETBASE_CONF 引用但未导入 pet_form_skills 的孤立技能（疑似数据导入遗漏）")
    print("=" * 80)
    with open(PETBASE_CONF, 'r', encoding='utf-8') as f:
        pb_raw = json.load(f)
    petbase = pb_raw.get('RocoDataRows', pb_raw)
    petbase_str = json.dumps(petbase, ensure_ascii=False)

    # 找出所有孤立技能中，gid 被 PETBASE 字符串引用的
    orphan_gids_in_petbase = []
    cur.execute("""
        SELECT s.* FROM skills s
        LEFT JOIN (SELECT DISTINCT skill_uid FROM pet_form_skills) p
          ON s.skill_uid = p.skill_uid
        WHERE p.skill_uid IS NULL
        ORDER BY s.game_skill_id
    """)
    for r in cur.fetchall():
        gid = r['game_skill_id']
        if str(gid) in petbase_str:
            orphan_gids_in_petbase.append(r)

    print(f"  共 {len(orphan_gids_in_petbase)} 条孤立技能被 PETBASE 字符串引用:")
    for r in orphan_gids_in_petbase:
        # 进一步看 PETBASE 中哪些精灵引用了它
        gid_str = str(r['game_skill_id'])
        referencing_pets = []
        for pid, pdata in petbase.items():
            if isinstance(pdata, dict):
                # 把整个 pdata 序列化查 gid_str
                if gid_str in json.dumps(pdata, ensure_ascii=False):
                    pet_name = pdata.get('name', '?')
                    # 找引用此 gid 的字段名
                    ref_fields = []
                    for k, v in pdata.items():
                        if isinstance(v, list) and gid_str in json.dumps(v, ensure_ascii=False):
                            ref_fields.append(k)
                        elif isinstance(v, (str, int)) and str(v) == gid_str:
                            ref_fields.append(k)
                    referencing_pets.append((pid, pet_name, ref_fields))
        print(f"\n  gid={r['game_skill_id']} | name={r['name']} | desc={r['description'] or ''}")
        print(f"    被 {len(referencing_pets)} 只精灵引用:")
        for pid, pname, fields in referencing_pets[:10]:
            print(f"      pet_id={pid} | name={pname} | 字段={fields}")

    # ============ 5. D 象限按子类细分（系统内部技能分类）============
    print()
    print("=" * 80)
    print(f"【5】D 象限：无 can_changed 且 未学习的系统内部技能（{len(quad_D)} 条）按子类细分")
    print("=" * 80)
    import re
    sub_cats = {
        '应对！反击技能': lambda n: n.startswith('应对！'),
        '首领/BOSS技能': lambda n: any(kw in n for kw in ['首领', '超级', '黑魔法', '恶魔']),
        'X1/X2/X3基础攻击': lambda n: bool(re.match(r'^[一-龥]+[123]$', n)),
        '内部状态/反应技能': lambda n: n in ['积蓄', '等待', '引力', '逃跑', '偷懒', '叛逆', '睡眠',
                                          '更换', '埋地', '静止', '幻化', '迷茫', '潜水', '尾随',
                                          '精神紧张', '黑雾', '圣光', '轻伤', '受伤', '虚弱',
                                          '守护', '研磨', '加水', '烧热', '解药', '癫狂', '将军',
                                          '药炉', '疗愈', '希望超新星', '熵增', '聚变', '对撞',
                                          '星系团', '星星的祈愿', '威压', '利爪', '泄愤', '亵渎',
                                          '伙伴的支援', '友谊的治愈', '怨恨', '珂赛特', '裘卡',
                                          '希露德', '羁绊的力量', '骑士突袭', '骑士敕令',
                                          '骑士裁决', '骑士领域', '毒气弥漫', '龙舞', '蓄力',
                                          '闪电步', '电容循环', '灵质化', '侵蚀风刃', '侵蚀龙卷',
                                          '颠簸', '脱离', '吹飞', '致盲', '应激', '植物吸收',
                                          '聚焰', '能量衰退', '生命燃烧', '水泡能量', '悠游自在',
                                          '赋予破绽', '野蛮生长', '伺机爆发', '深呼吸', '暗魔法',
                                          '能量汲取', '能量加速', '超级休息', '倦怠', '切断能源',
                                          '记忆痕迹', '念头涌现', '顺摄抑制', '突触失活',
                                          '爆炸种子', '草光冲击', '乱花葬', '喷砂', '飞沙走石',
                                          '石梭', '意念飞石', '泥涌', '唤雪', '冰化', '冰刺',
                                          '冰之花', '魔法雪球', '静电', '愿力冲击',
                                          '北冥之歌', '升华', '光合治愈', '愿力强化', '闪焰爆发',
                                          '节流术', '遁逃术', '噩梦纠缠', '进化之力', '唤名',
                                          '召唤亚瑟', '机警', '疯狂生长', '青草场地',
                                          '奇怪的种子弹', '潜水遁逃'],
        'NPC名作为技能': lambda n: n in ['珂赛特', '裘卡', '希露德'],
        '含废弃/测试': lambda n: '废弃' in n or '测试' in n,
    }
    cat_counts = {}
    cat_examples = {}
    for db_skill, conf in quad_D:
        name = db_skill['name']
        matched = False
        for cat, pred in sub_cats.items():
            if pred(name):
                cat_counts[cat] = cat_counts.get(cat, 0) + 1
                cat_examples.setdefault(cat, []).append(db_skill)
                matched = True
                break
        if not matched:
            cat_counts['其他/未分类'] = cat_counts.get('其他/未分类', 0) + 1
            cat_examples.setdefault('其他/未分类', []).append(db_skill)
    for cat, cnt in sorted(cat_counts.items(), key=lambda x: -x[1]):
        print(f"  {cat}: {cnt} 条")
        for ex in cat_examples[cat][:3]:
            print(f"    样本: gid={ex['game_skill_id']} | name={ex['name']}")

    # ============ 6. 输出复核 CSV ============
    out_csv = os.path.join(OUT_DIR, 'orphan_skills_review.csv')
    with open(out_csv, 'w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f)
        writer.writerow([
            'quadrant', 'game_skill_id', 'skill_uid', 'name', 'type', 'category',
            'power_type', 'power_value', 'is_common', 'can_changed', 'Skill_Type',
            'skill_dam_type', 'skill_feature', 'in_petbase', 'description',
            'suggested_action'
        ])
        # B 象限
        for db_skill, conf in quad_B_sorted:
            in_pb = str(db_skill['game_skill_id']) in petbase_str
            writer.writerow([
                'B-疑似遗漏', db_skill['game_skill_id'], db_skill['skill_uid'],
                db_skill['name'], db_skill['type'], db_skill['category'],
                db_skill['power_type'], db_skill['power_value'], db_skill['is_common'],
                conf.get('can_changed'), conf.get('Skill_Type'),
                conf.get('skill_dam_type'), conf.get('skill_feature'),
                in_pb, db_skill['description'] or '',
                '复核：can_changed=1 但无精灵学习，确认是否应补充 pet_form_skills 关联'
            ])
        # C 象限
        for db_skill, conf in quad_C_sorted:
            in_pb = str(db_skill['game_skill_id']) in petbase_str
            writer.writerow([
                'C-疑似错误关联', db_skill['game_skill_id'], db_skill['skill_uid'],
                db_skill['name'], db_skill['type'], db_skill['category'],
                db_skill['power_type'], db_skill['power_value'], db_skill['is_common'],
                conf.get('can_changed'), conf.get('Skill_Type'),
                conf.get('skill_dam_type'), conf.get('skill_feature'),
                in_pb, db_skill['description'] or '',
                '复核：无 can_changed 但被学习，确认是否应移除 pet_form_skills 关联'
            ])

    # D 象限完整列表
    out_d_csv = os.path.join(OUT_DIR, 'orphan_skills_D_internal.csv')
    with open(out_d_csv, 'w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f)
        writer.writerow([
            'game_skill_id', 'skill_uid', 'name', 'type', 'category',
            'power_type', 'power_value', 'Skill_Type', 'skill_dam_type',
            'skill_feature', 'description', '建议处理'
        ])
        for db_skill, conf in sorted(quad_D, key=lambda x: x[0]['game_skill_id']):
            writer.writerow([
                db_skill['game_skill_id'], db_skill['skill_uid'], db_skill['name'],
                db_skill['type'], db_skill['category'], db_skill['power_type'],
                db_skill['power_value'], conf.get('Skill_Type'),
                conf.get('skill_dam_type'), conf.get('skill_feature'),
                db_skill['description'] or '', '保留（系统内部技能，建议新增 is_player_skill=0 字段标记）'
            ])

    print()
    print("=" * 80)
    print(f"复核 CSV 已生成:")
    print(f"  B/C 象限复核表: {out_csv}")
    print(f"  D 象限完整列表: {out_d_csv}")
    print("=" * 80)

    conn.close()


if __name__ == '__main__':
    main()
