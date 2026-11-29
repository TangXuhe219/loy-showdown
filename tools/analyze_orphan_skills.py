# -*- coding: utf-8 -*-
"""
分析 skills 表中未被 pet_form_skills 关联的"孤立技能"。

背景：用户发现 skills 表里有些技能没被任何精灵形态引用（pet_form_skills 中没有对应行），
怀疑这些是数据提取数据包中的测试技能或 PVE 技能。本脚本：
1. 列出所有"孤立技能"（skills 中存在但 pet_form_skills 中未引用）
2. 多维度分析它们的来源特征（is_common、game_skill_id、命名模式、是否在 game_skill_id_maps 中等）
3. 输出 CSV 报告，便于人工确认分类（测试/PVE/通用技能/真实技能遗漏）

注意：只读分析，不修改数据库。
"""
import sqlite3
import csv
import os
import re
from collections import Counter

DB_PATH = r'D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite'
OUT_DIR = r'D:\VScodeWorkspace\loy_showdown\tools\reports'
os.makedirs(OUT_DIR, exist_ok=True)
OUT_CSV = os.path.join(OUT_DIR, 'orphan_skills_analysis.csv')
SUMMARY_TXT = os.path.join(OUT_DIR, 'orphan_skills_summary.txt')


def main():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # 0. 表结构 sanity check
    print("=" * 80)
    print("【0】表结构 sanity check")
    print("=" * 80)
    for tbl in ['skills', 'pet_form_skills', 'game_skill_id_maps']:
        cur.execute(f"PRAGMA table_info({tbl})")
        cols = [(r['name'], r['type']) for r in cur.fetchall()]
        print(f"{tbl}: {cols}")
    print()

    # 1. 基础计数
    cur.execute("SELECT COUNT(*) AS c FROM skills")
    total_skills = cur.fetchone()['c']
    cur.execute("SELECT COUNT(*) AS c FROM pet_form_skills")
    total_links = cur.fetchone()['c']
    cur.execute("SELECT COUNT(DISTINCT skill_uid) AS c FROM pet_form_skills")
    linked_distinct = cur.fetchone()['c']
    cur.execute("SELECT COUNT(*) AS c FROM game_skill_id_maps")
    total_maps = cur.fetchone()['c']

    print("=" * 80)
    print("【1】基础计数")
    print("=" * 80)
    print(f"skills 表总技能数            : {total_skills}")
    print(f"pet_form_skills 总关联行数   : {total_links}")
    print(f"pet_form_skills 去重技能数   : {linked_distinct}")
    print(f"game_skill_id_maps 映射行数  : {total_maps}")
    print(f"推算孤立技能数（total - linked_distinct）: {total_skills - linked_distinct}")
    print()

    # 2. 提取孤立技能
    cur.execute("""
        SELECT s.*
        FROM skills s
        LEFT JOIN (SELECT DISTINCT skill_uid FROM pet_form_skills) p
          ON s.skill_uid = p.skill_uid
        WHERE p.skill_uid IS NULL
        ORDER BY s.game_skill_id
    """)
    orphan_rows = cur.fetchall()
    orphan_uids = [r['skill_uid'] for r in orphan_rows]

    print("=" * 80)
    print(f"【2】孤立技能列表（共 {len(orphan_rows)} 条）")
    print("=" * 80)
    for r in orphan_rows:
        print(f"  game_skill_id={r['game_skill_id']:>10} | uid={r['skill_uid']} | "
              f"name={r['name']:<20} | type={r['type']:<10} | category={r['category']:<10} | "
              f"usage={r['usage']:<10} | is_common={r['is_common']} | "
              f"power={r['power_type']}|{r['power_value']} | desc={r['description'][:40]}")
    print()

    # 3. 多维度分析
    print("=" * 80)
    print("【3】孤立技能多维度分析")
    print("=" * 80)

    # 3.1 is_common 分布
    common_dist = Counter(r['is_common'] for r in orphan_rows)
    print(f"3.1 is_common 分布: {dict(common_dist)}")

    # 3.2 usage 分布
    usage_dist = Counter(r['usage'] for r in orphan_rows)
    print(f"3.2 usage 分布   : {dict(usage_dist)}")

    # 3.3 category 分布
    cat_dist = Counter(r['category'] for r in orphan_rows)
    print(f"3.3 category 分布: {dict(cat_dist)}")

    # 3.4 type 分布
    type_dist = Counter(r['type'] for r in orphan_rows)
    print(f"3.4 type 分布    : {dict(type_dist)}")

    # 3.5 命名模式分析
    test_patterns = [
        (re.compile(r'^test', re.IGNORECASE), 'test前缀'),
        (re.compile(r'测试', re.IGNORECASE), '含测试'),
        (re.compile(r'^调试', re.IGNORECASE), '调试前缀'),
        (re.compile(r'副本', re.IGNORECASE), '含副本'),
        (re.compile(r'NPC', re.IGNORECASE), '含NPC'),
        (re.compile(r'PVE', re.IGNORECASE), '含PVE'),
        (re.compile(r'BOSS', re.IGNORECASE), '含BOSS'),
        (re.compile(r'boss', re.IGNORECASE), '含boss'),
        (re.compile(r'首领', re.IGNORECASE), '含首领'),
        (re.compile(r'^技能\d+$'), '技能+数字'),
        (re.compile(r'^\d+$'), '纯数字'),
        (re.compile(r'未命名', re.IGNORECASE), '含未命名'),
        (re.compile(r'unknown', re.IGNORECASE), '含unknown'),
        (re.compile(r'临时', re.IGNORECASE), '含临时'),
        (re.compile(r'dummy', re.IGNORECASE), '含dummy'),
        (re.compile(r'占位', re.IGNORECASE), '含占位'),
        (re.compile(r'废弃', re.IGNORECASE), '含废弃'),
    ]
    pattern_counter = Counter()
    for r in orphan_rows:
        name = r['name'] or ''
        matched = False
        for pat, label in test_patterns:
            if pat.search(name):
                pattern_counter[label] += 1
                matched = True
        if not matched:
            pattern_counter['（无明显测试特征）'] += 1
    print(f"3.5 命名模式匹配: {dict(pattern_counter)}")

    # 3.6 game_skill_id 段位分析
    gid_buckets = Counter()
    for r in orphan_rows:
        gid = r['game_skill_id']
        if gid is None:
            gid_buckets['NULL'] += 1
        else:
            bucket = (gid // 100000) * 100000
            gid_buckets[f'{bucket}-{bucket+99999}'] += 1
    print(f"3.6 game_skill_id 段位: {dict(sorted(gid_buckets.items()))}")

    # 3.7 是否在 game_skill_id_maps 中
    cur.execute("""
        SELECT COUNT(DISTINCT m.local_skill_uid) AS c
        FROM game_skill_id_maps m
        WHERE m.local_skill_uid IN ({})
    """.format(','.join('?' * len(orphan_uids))), orphan_uids)
    in_maps_count = cur.fetchone()['c']
    print(f"3.7 孤立技能出现在 game_skill_id_maps 的数量: {in_maps_count} / {len(orphan_uids)}")

    # 进一步：每个孤立技能对应的 game_skill_id_maps 行数（看是否一对多）
    if orphan_uids:
        qmarks = ','.join('?' * len(orphan_uids))
        cur.execute(f"""
            SELECT m.local_skill_uid, COUNT(*) AS cnt,
                   GROUP_CONCAT(m.game_skill_id) AS gids,
                   GROUP_CONCAT(m.is_player_version) AS pvs
            FROM game_skill_id_maps m
            WHERE m.local_skill_uid IN ({qmarks})
            GROUP BY m.local_skill_uid
            ORDER BY cnt DESC
        """, orphan_uids)
        map_rows = cur.fetchall()
        print(f"     其中在映射表中有记录的孤立技能数: {len(map_rows)}")
        if map_rows:
            print("     TOP 10（按映射条目数降序）:")
            for mr in map_rows[:10]:
                print(f"       uid={mr['local_skill_uid']} | 映射条目数={mr['cnt']} | "
                      f"game_skill_ids={mr['gids']} | is_player_versions={mr['pvs']}")

    # 3.8 game_skill_id 是否在玩家版本范围内
    # 通常玩家版本技能 game_skill_id 较大（70xxxx 等），测试/PVE 技能可能 ID 段不同
    print("\n3.8 孤立技能 game_skill_id 明细（按升序）:")
    for r in sorted(orphan_rows, key=lambda x: (x['game_skill_id'] is None, x['game_skill_id'])):
        gid = r['game_skill_id']
        print(f"     gid={gid:>10} | name={r['name']:<25} | is_common={r['is_common']} | "
              f"desc={(r['description'] or '')[:50]}")

    # 4. 输出 CSV
    with open(OUT_CSV, 'w', newline='', encoding='utf-8-sig') as f:
        writer = csv.writer(f)
        writer.writerow([
            'game_skill_id', 'skill_uid', 'name', 'type', 'category', 'usage',
            'is_common', 'cost_base', 'power_type', 'power_value', 'max_hits',
            'description', 'in_game_skill_id_maps', 'map_count', 'map_gids',
            'suggested_category'
        ])
        # 预查询每个孤立技能的映射信息
        map_info = {}
        if orphan_uids:
            qmarks = ','.join('?' * len(orphan_uids))
            cur.execute(f"""
                SELECT local_skill_uid, COUNT(*) AS cnt,
                       GROUP_CONCAT(game_skill_id) AS gids
                FROM game_skill_id_maps
                WHERE local_skill_uid IN ({qmarks})
                GROUP BY local_skill_uid
            """, orphan_uids)
            for mr in cur.fetchall():
                map_info[mr['local_skill_uid']] = (mr['cnt'], mr['gids'])

        for r in sorted(orphan_rows, key=lambda x: (x['game_skill_id'] is None, x['game_skill_id'])):
            name = r['name'] or ''
            cnt, gids = map_info.get(r['skill_uid'], (0, ''))
            # 启发式分类
            suggested = '待人工确认'
            if r['is_common'] == 1:
                suggested = '通用技能（is_common=1，运行时注入）'
            elif any(p.search(name) for p, _ in test_patterns):
                suggested = '疑似测试/PVE/占位技能（命名模式）'
            elif r['game_skill_id'] is not None and r['game_skill_id'] < 100000:
                suggested = '疑似占位/迁移临时 ID（< 100000）'
            elif cnt == 0:
                suggested = '无 game_skill_id_maps 映射（可能从未被任何阵容引用）'
            writer.writerow([
                r['game_skill_id'], r['skill_uid'], r['name'], r['type'],
                r['category'], r['usage'], r['is_common'], r['cost_base'],
                r['power_type'], r['power_value'], r['max_hits'],
                r['description'], cnt > 0, cnt, gids, suggested
            ])

    # 5. 汇总报告
    with open(SUMMARY_TXT, 'w', encoding='utf-8') as f:
        f.write(f"skills 表总数: {total_skills}\n")
        f.write(f"被 pet_form_skills 引用的去重技能数: {linked_distinct}\n")
        f.write(f"孤立技能数（未被引用）: {len(orphan_rows)}\n")
        f.write(f"占比: {len(orphan_rows) / total_skills * 100:.1f}%\n\n")
        f.write(f"is_common 分布: {dict(common_dist)}\n")
        f.write(f"usage 分布   : {dict(usage_dist)}\n")
        f.write(f"category 分布: {dict(cat_dist)}\n")
        f.write(f"type 分布    : {dict(type_dist)}\n")
        f.write(f"命名模式匹配: {dict(pattern_counter)}\n")
        f.write(f"game_skill_id 段位: {dict(sorted(gid_buckets.items()))}\n")
        f.write(f"在 game_skill_id_maps 中有记录的孤立技能数: {in_maps_count}\n")

    print()
    print("=" * 80)
    print(f"报告已生成:")
    print(f"  CSV  : {OUT_CSV}")
    print(f"  TXT  : {SUMMARY_TXT}")
    print("=" * 80)

    conn.close()


if __name__ == '__main__':
    main()
