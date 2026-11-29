# -*- coding: utf-8 -*-
"""
直接读取真正的 SKILL_CONF.json，验证 72 段、78 段、'应对！' 系列技能是否在原始 pak 数据中。
并查找 pet 学习表的来源（PETBASE_CONF），看看为什么这些技能没被关联。
"""
import json
import os
import sqlite3

DB_PATH = r'D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite'
SKILL_CONF = r'D:\VScodeWorkspace\loy_showdown\temp_references\github_references\pak-public-kit\output\data\BinData\SKILL_CONF.json'


def main():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # 1. 读 SKILL_CONF
    with open(SKILL_CONF, 'r', encoding='utf-8') as f:
        skill_conf = json.load(f)
    # 应该是 dict: {sid_str: data}
    print(f"SKILL_CONF.json 顶层类型: {type(skill_conf).__name__}, 条目数: {len(skill_conf)}")
    sample_keys = list(skill_conf.keys())[:5]
    print(f"样本 key: {sample_keys}")
    if sample_keys:
        sample = skill_conf[sample_keys[0]]
        if isinstance(sample, dict):
            print(f"样本字段: {list(sample.keys())}")
            print(f"样本值: {json.dumps(sample, ensure_ascii=False)[:300]}")

    # 2. 取孤立技能
    cur.execute("""
        SELECT s.* FROM skills s
        LEFT JOIN (SELECT DISTINCT skill_uid FROM pet_form_skills) p
          ON s.skill_uid = p.skill_uid
        WHERE p.skill_uid IS NULL
        ORDER BY s.game_skill_id
    """)
    orphan_rows = cur.fetchall()

    # 3. 验证每个孤立技能的 game_skill_id 是否在 SKILL_CONF 中
    in_conf = 0
    not_in_conf = 0
    in_conf_but_filtered = []  # 在 conf 里但应该被过滤
    for r in orphan_rows:
        key = str(r['game_skill_id'])
        if key in skill_conf:
            in_conf += 1
        else:
            not_in_conf += 1
    print(f"\n孤立技能在 SKILL_CONF 中存在: {in_conf} / {len(orphan_rows)}")
    print(f"孤立技能不在 SKILL_CONF 中: {not_in_conf} / {len(orphan_rows)}")

    # 4. 重点检查 72 段、78 段、'应对！' 是否在 conf
    print()
    print("=" * 80)
    print("【4】各类孤立技能在 SKILL_CONF 中的存在性")
    print("=" * 80)
    categories = [
        ('72段(7200000-7299999)', lambda r: 7200000 <= r['game_skill_id'] < 7300000),
        ('78段(7800000-7899999)', lambda r: 7800000 <= r['game_skill_id'] < 7900000),
        ("'应对！'前缀", lambda r: r['name'].startswith('应对！')),
        ('首领/BOSS关键词', lambda r: any(kw in r['name'] for kw in ['首领', '超级', '黑魔法'])),
        ('7000xxx段(基础状态)', lambda r: 7000000 <= r['game_skill_id'] < 7010000),
    ]
    for label, pred in categories:
        subset = [r for r in orphan_rows if pred(r)]
        in_cnt = sum(1 for r in subset if str(r['game_skill_id']) in skill_conf)
        print(f"  {label}: 共 {len(subset)} 条, 在 SKILL_CONF 中: {in_cnt} 条")

    # 5. SKILL_CONF 中 id >= 7990000 的"测试技能"统计
    test_threshold_cnt = sum(1 for k in skill_conf.keys()
                             if k.isdigit() and int(k) >= 7990000)
    print(f"\nSKILL_CONF 中 id >= 7990000 的条目数: {test_threshold_cnt}")

    # 6. SKILL_CONF 中 id < 7990000 但未被任何 pet 学习的技能（也就是孤立技能的源头）
    # 同时统计 SKILL_CONF 中所有 < 7990000 的条目数
    below_threshold = [(k, v) for k, v in skill_conf.items()
                       if k.isdigit() and int(k) < 7990000]
    print(f"SKILL_CONF 中 id < 7990000 的条目数: {len(below_threshold)}")

    # 7. SKILL_CONF 字段分析：看是否有 is_player / skill_type / owner_type 等字段区分玩家技能
    print()
    print("=" * 80)
    print("【7】SKILL_CONF 字段分析 — 寻找区分玩家/NPC技能的字段")
    print("=" * 80)
    if below_threshold and isinstance(below_threshold[0][1], dict):
        all_fields = set()
        for _, v in below_threshold[:200]:
            all_fields.update(v.keys())
        print(f"  前 200 条样本的所有字段: {sorted(all_fields)}")

        # 看几个孤立技能的原始数据
        print(f"\n  孤立技能原始 SKILL_CONF 数据样本（前 5 条）:")
        for r in orphan_rows[:5]:
            key = str(r['game_skill_id'])
            if key in skill_conf:
                print(f"    gid={r['game_skill_id']} (name={r['name']}):")
                raw = skill_conf[key]
                if isinstance(raw, dict):
                    for k, v in raw.items():
                        vstr = str(v)[:80] if not isinstance(v, (list, dict)) else f'{type(v).__name__} len={len(v)}'
                        print(f"      {k} = {vstr}")

        # 对比：随机 3 条已被学习的技能的原始数据
        print(f"\n  已学习技能原始 SKILL_CONF 数据样本（前 3 条）:")
        cur.execute("""
            SELECT DISTINCT s.game_skill_id, s.name FROM skills s
            JOIN pet_form_skills p ON s.skill_uid = p.skill_uid
            LIMIT 3
        """)
        for row in cur.fetchall():
            key = str(row['game_skill_id'])
            if key in skill_conf:
                print(f"    gid={row['game_skill_id']} (name={row['name']}):")
                raw = skill_conf[key]
                if isinstance(raw, dict):
                    for k, v in raw.items():
                        vstr = str(v)[:80] if not isinstance(v, (list, dict)) else f'{type(v).__name__} len={len(v)}'
                        print(f"      {k} = {vstr}")

    # 8. PETBASE_CONF 学习表 — 检查为什么 72 段技能未被学习
    print()
    print("=" * 80)
    print("【8】PETBASE_CONF 学习表分析")
    print("=" * 80)
    petbase_paths = [
        r'D:\VScodeWorkspace\loy_showdown\temp_references\github_references\pak-public-kit\output\data\BinData\PETBASE_CONF.json',
        r'D:\VScodeWorkspace\loy_showdown\temp_references\github_references\pak-public-kit\output\data\tables\PETBASE_CONF.json',
    ]
    petbase = None
    for p in petbase_paths:
        if os.path.exists(p):
            petbase = p
            break
    if not petbase:
        # 在整个 pak 目录里找
        for root, dirs, files in os.walk(r'D:\VScodeWorkspace\loy_showdown\temp_references\github_references\pak-public-kit'):
            for f in files:
                if 'PETBASE' in f.upper() and f.lower().endswith('.json'):
                    petbase = os.path.join(root, f)
                    break
            if petbase:
                break
    if petbase:
        print(f"  PETBASE_CONF 路径: {petbase}")
        # 只读前 100KB 防止 OOM
        with open(petbase, 'r', encoding='utf-8') as f:
            content = f.read(200000)
        try:
            petbase_data = json.loads(content)
        except json.JSONDecodeError:
            # 截断的，尝试找第一个完整条目
            petbase_data = None
            print(f"  文件过大或截断，跳过完整解析")
        if petbase_data:
            print(f"  PETBASE_CONF 类型: {type(petbase_data).__name__}, 条目数: {len(petbase_data)}")
            if isinstance(petbase_data, dict) and petbase_data:
                first_key = list(petbase_data.keys())[0]
                print(f"  样本 key: {first_key}")
                sample = petbase_data[first_key]
                if isinstance(sample, dict):
                    print(f"  样本字段: {list(sample.keys())}")
    else:
        print("  未找到 PETBASE_CONF 文件")

    conn.close()


if __name__ == '__main__':
    main()
