# -*- coding: utf-8 -*-
"""
深度分析：验证孤立技能的几个假设
1. "应对！XXX" 前缀技能 vs 已学习技能中带 counter_type 的技能的关联
2. is_player_version 分布（在 game_skill_id_maps 中）
3. 78 段（7800000-7899999）是否都是 BOSS/首领段
4. 检查孤立技能的 skill_uid 在 battles/teams 等运行时表中是否被引用
"""
import sqlite3
import re
from collections import Counter

DB_PATH = r'D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite'


def main():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # 取孤立技能
    cur.execute("""
        SELECT s.*
        FROM skills s
        LEFT JOIN (SELECT DISTINCT skill_uid FROM pet_form_skills) p
          ON s.skill_uid = p.skill_uid
        WHERE p.skill_uid IS NULL
        ORDER BY s.game_skill_id
    """)
    orphan_rows = cur.fetchall()

    # ============ 1. "应对！" 前缀分析 ============
    print("=" * 80)
    print("【1】'应对！' 前缀技能分析")
    print("=" * 80)
    counter_orphan = [r for r in orphan_rows if r['name'].startswith('应对！')]
    print(f"孤立技能中以 '应对！' 开头的数量: {len(counter_orphan)}")

    # 取其前缀去"应对！"后的名字，看是否能匹配到已学习技能
    cur.execute("SELECT DISTINCT s.name, s.skill_uid, s.counter_type, s.counter_damage_multiplier FROM skills s JOIN pet_form_skills p ON s.skill_uid = p.skill_uid")
    learned_skills = cur.fetchall()
    learned_names = {r['name']: r for r in learned_skills}

    matched = 0
    unmatched_examples = []
    for r in counter_orphan:
        base_name = r['name'][len('应对！'):]
        if base_name in learned_names:
            matched += 1
        else:
            unmatched_examples.append((r['name'], base_name))

    print(f"  去掉'应对！'后能匹配到已学习技能的数量: {matched} / {len(counter_orphan)}")
    print(f"  未匹配示例（前 15 条）:")
    for name, base in unmatched_examples[:15]:
        print(f"    {name}  ->  base='{base}'")

    # 反向：已学习技能中带 counter_type != 'none' 的，是否有对应的"应对！XXX"在孤立技能中？
    cur.execute("""
        SELECT DISTINCT s.name, s.skill_uid, s.counter_type, s.counter_power_bonus
        FROM skills s
        JOIN pet_form_skills p ON s.skill_uid = p.skill_uid
        WHERE s.counter_type != 'none'
    """)
    counter_learned = cur.fetchall()
    print(f"\n  已学习技能中 counter_type != 'none' 的数量: {len(counter_learned)}")
    # 看这些 counter 学习技能，其"应对！XXX"是否在孤立技能中
    orphan_names = {r['name']: r for r in orphan_rows}
    has_counter_pair = 0
    no_counter_pair = []
    for cl in counter_learned:
        counter_name = '应对！' + cl['name']
        if counter_name in orphan_names:
            has_counter_pair += 1
        else:
            no_counter_pair.append(cl['name'])
    print(f"    其对应 '应对！XXX' 出现在孤立技能中的数量: {has_counter_pair} / {len(counter_learned)}")
    print(f"    未找到对应'应对！XXX'的已学习 counter 技能示例（前 15 条）: {no_counter_pair[:15]}")

    # ============ 2. is_player_version 分布 ============
    print()
    print("=" * 80)
    print("【2】孤立技能在 game_skill_id_maps 中的 is_player_version 分布")
    print("=" * 80)
    cur.execute("""
        SELECT s.skill_uid, s.name, s.game_skill_id, m.is_player_version
        FROM skills s
        LEFT JOIN game_skill_id_maps m ON s.skill_uid = m.local_skill_uid
        WHERE s.skill_uid IN (
            SELECT s2.skill_uid FROM skills s2
            LEFT JOIN (SELECT DISTINCT skill_uid FROM pet_form_skills) p
              ON s2.skill_uid = p.skill_uid
            WHERE p.skill_uid IS NULL
        )
    """)
    rows = cur.fetchall()
    pv_dist = Counter(r['is_player_version'] for r in rows)
    print(f"is_player_version 分布: {dict(pv_dist)}")
    pv1_rows = [r for r in rows if r['is_player_version'] == 1]
    print(f"  is_player_version=1 的孤立技能（共 {len(pv1_rows)} 条，可能是玩家技能但未关联到学习表）:")
    for r in pv1_rows:
        print(f"    gid={r['game_skill_id']:>10} | name={r['name']:<25}")

    # ============ 3. game_skill_id 段位语义分析 ============
    print()
    print("=" * 80)
    print("【3】game_skill_id 段位语义分析（按段位聚类）")
    print("=" * 80)
    # 按段位分组，输出每段前 5 个名称样本
    seg = {}
    for r in orphan_rows:
        gid = r['game_skill_id']
        bucket = (gid // 100000) * 100000
        seg.setdefault(bucket, []).append(r)
    for bucket in sorted(seg.keys()):
        rows = seg[bucket]
        print(f"\n  段位 {bucket}-{bucket+99999}: {len(rows)} 条")
        print(f"    样本（前 8 个）:")
        for r in rows[:8]:
            print(f"      gid={r['game_skill_id']} | name={r['name']:<25} | "
                  f"power={r['power_type']}|{r['power_value']} | desc={(r['description'] or '')[:30]}")
        # 统计此段位"应对！"前缀数量
        cnt_counter = sum(1 for r in rows if r['name'].startswith('应对！'))
        cnt_no_power = sum(1 for r in rows if r['power_type'] is None)
        print(f"    此段统计: '应对！'前缀={cnt_counter}, 无威力(power_type=NULL)={cnt_no_power}")

    # ============ 4. 在运行时表中的引用检查 ============
    print()
    print("=" * 80)
    print("【4】孤立技能在运行时表中的引用检查")
    print("=" * 80)
    # 列出所有表
    cur.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    all_tables = [r['name'] for r in cur.fetchall()]
    print(f"所有表: {all_tables}")

    # 取孤立 skill_uid 列表
    orphan_uids = [r['skill_uid'] for r in orphan_rows]
    qmarks = ','.join('?' * len(orphan_uids))

    # 检查每个表是否有 skill_uid / skill_uids / skills 类列
    candidates = []
    for tbl in all_tables:
        cur.execute(f"PRAGMA table_info({tbl})")
        cols = [r['name'] for r in cur.fetchall()]
        for c in cols:
            if 'skill' in c.lower() and 'uid' in c.lower():
                candidates.append((tbl, c))
            elif c.lower() in ('skills', 'skill_uids', 'skill_list'):
                candidates.append((tbl, c))
    print(f"\n候选引用列 (tbl, col): {candidates}")

    # 针对候选列做引用扫描
    for tbl, col in candidates:
        try:
            cur.execute(f"SELECT COUNT(*) AS c FROM {tbl}")
            total = cur.fetchone()['c']
            if total == 0:
                continue
            # 如果是 TEXT 列且存储的是 JSON 数组或单 uid
            cur.execute(f"PRAGMA table_info({tbl})")
            col_type = next((r['type'] for r in cur.fetchall() if r['name'] == col), '')
            if col_type.upper() == 'TEXT':
                # 尝试 LIKE 匹配（任意孤立 uid 出现）
                # 用 OR LIKE
                # 但 307 个 uid 太多，分批
                hit_count = 0
                hit_examples = []
                for uid in orphan_uids:
                    cur.execute(f"SELECT COUNT(*) AS c FROM {tbl} WHERE {col} LIKE ?", (f'%{uid}%',))
                    c = cur.fetchone()['c']
                    if c > 0:
                        hit_count += c
                        if len(hit_examples) < 3:
                            hit_examples.append((uid, c))
                if hit_count > 0:
                    print(f"  表 {tbl}.{col} (TEXT, total_rows={total}): 命中 {hit_count} 行")
                    for uid, c in hit_examples:
                        print(f"    uid={uid} 命中 {c} 行")
                else:
                    print(f"  表 {tbl}.{col} (TEXT, total_rows={total}): 无命中")
            else:
                cur.execute(f"SELECT COUNT(*) AS c FROM {tbl} WHERE {col} IN ({qmarks})", orphan_uids)
                c = cur.fetchone()['c']
                print(f"  表 {tbl}.{col} ({col_type}, total_rows={total}): 命中 {c} 行")
        except Exception as e:
            print(f"  表 {tbl}.{col}: 查询失败 - {e}")

    # ============ 5. type=normal + 无威力 + 无描述 的"三无"技能 ============
    print()
    print("=" * 80)
    print("【5】'三无'技能（type=normal + power_type=NULL + description=空）")
    print("=" * 80)
    triple_null = [r for r in orphan_rows
                   if r['type'] == 'normal'
                   and r['power_type'] is None
                   and (r['description'] is None or r['description'].strip() == '')]
    print(f"三无孤立技能数: {len(triple_null)} / {len(orphan_rows)}")
    print(f"占孤立技能比例: {len(triple_null) / len(orphan_rows) * 100:.1f}%")
    print(f"占 skills 表总比例: {len(triple_null) / 860 * 100:.1f}%")

    # 三无技能中按命名模式细分
    test_pat = re.compile(r'^(test|测试|调试|废弃|dummy|占位|临时|未命名|unknown)', re.IGNORECASE)
    boss_pat = re.compile(r'(首领|BOSS|boss|黑魔法|超级)')
    counter_pat = re.compile(r'^应对！')
    base_atk_pat = re.compile(r'^[一-龥_a-zA-Z]+[12]$')  # 如 "水1"、"火2"

    cats = Counter()
    for r in triple_null:
        name = r['name']
        if counter_pat.match(name):
            cats['应对！反击技能'] += 1
        elif test_pat.search(name):
            cats['测试/废弃/占位'] += 1
        elif boss_pat.search(name):
            cats['首领/BOSS相关'] += 1
        elif base_atk_pat.match(name):
            cats['基础属性攻击（X1/X2）'] += 1
        else:
            cats['其他状态/反应/内部技能'] += 1
    print(f"三无技能细分: {dict(cats)}")

    conn.close()


if __name__ == '__main__':
    main()
