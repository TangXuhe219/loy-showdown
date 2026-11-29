# -*- coding: utf-8 -*-
"""修正版：SKILL_CONF.json 顶层是 {'RocoDataRows': {sid_str: data}}"""
import json
import os
import sqlite3
from collections import Counter

DB_PATH = r'D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite'
SKILL_CONF = r'D:\VScodeWorkspace\loy_showdown\temp_references\github_references\pak-public-kit\output\data\BinData\SKILL_CONF.json'
PETBASE_CONF = r'D:\VScodeWorkspace\loy_showdown\temp_references\github_references\pak-public-kit\output\data\BinData\PETBASE_CONF.json'


def main():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    with open(SKILL_CONF, 'r', encoding='utf-8') as f:
        raw = json.load(f)
    skill_conf = raw['RocoDataRows'] if 'RocoDataRows' in raw else raw
    print(f"SKILL_CONF 真实条目数: {len(skill_conf)}")

    # 1. 验证孤立技能在 SKILL_CONF 中的存在性
    cur.execute("""
        SELECT s.* FROM skills s
        LEFT JOIN (SELECT DISTINCT skill_uid FROM pet_form_skills) p
          ON s.skill_uid = p.skill_uid
        WHERE p.skill_uid IS NULL
        ORDER BY s.game_skill_id
    """)
    orphan_rows = cur.fetchall()
    in_conf = sum(1 for r in orphan_rows if str(r['game_skill_id']) in skill_conf)
    print(f"孤立技能在 SKILL_CONF 中存在: {in_conf} / {len(orphan_rows)}")

    # 2. SKILL_CONF 中 id >= 7990000 的测试技能
    test_in_conf = [k for k in skill_conf.keys() if k.isdigit() and int(k) >= 7990000]
    print(f"SKILL_CONF 中 id >= 7990000 的条目数: {len(test_in_conf)}")

    # 3. SKILL_CONF 字段对比 — 孤立技能 vs 已学习技能
    print()
    print("=" * 80)
    print("【3】SKILL_CONF 字段对比 — 孤立技能 vs 已学习技能")
    print("=" * 80)
    # 取 5 条孤立技能 + 5 条已学习技能
    sample_orphan = orphan_rows[:5]
    cur.execute("""
        SELECT DISTINCT s.* FROM skills s
        JOIN pet_form_skills p ON s.skill_uid = p.skill_uid
        LIMIT 5
    """)
    sample_learned = cur.fetchall()

    print("\n--- 孤立技能样本 SKILL_CONF 原始数据 ---")
    for r in sample_orphan:
        key = str(r['game_skill_id'])
        if key in skill_conf:
            print(f"\n  gid={r['game_skill_id']} | name={r['name']} | "
                  f"db.power={r['power_type']}|{r['power_value']}")
            print(f"  原始字段:")
            raw_data = skill_conf[key]
            for k, v in raw_data.items():
                if isinstance(v, (list, dict)):
                    vstr = f'{type(v).__name__}={v}' if len(str(v)) < 100 else f'{type(v).__name__} len={len(v)}'
                else:
                    vstr = str(v)[:80]
                print(f"    {k} = {vstr}")

    print("\n--- 已学习技能样本 SKILL_CONF 原始数据 ---")
    for r in sample_learned:
        key = str(r['game_skill_id'])
        if key in skill_conf:
            print(f"\n  gid={r['game_skill_id']} | name={r['name']} | "
                  f"db.power={r['power_type']}|{r['power_value']}")
            print(f"  原始字段:")
            raw_data = skill_conf[key]
            for k, v in raw_data.items():
                if isinstance(v, (list, dict)):
                    vstr = f'{type(v).__name__}={v}' if len(str(v)) < 100 else f'{type(v).__name__} len={len(v)}'
                else:
                    vstr = str(v)[:80]
                print(f"    {k} = {vstr}")

    # 4. 全字段值分布对比
    print()
    print("=" * 80)
    print("【4】全字段值分布对比（孤立 vs 已学习）")
    print("=" * 80)
    # 收集所有字段名
    all_fields = set()
    for k, v in skill_conf.items():
        if isinstance(v, dict):
            all_fields.update(v.keys())
    print(f"SKILL_CONF 所有字段: {sorted(all_fields)}")

    # 对比每个字段的值分布
    orphan_uid_set = {r['skill_uid'] for r in orphan_rows}
    cur.execute("""
        SELECT s.game_skill_id, s.skill_uid, s.name FROM skills s
        JOIN pet_form_skills p ON s.skill_uid = p.skill_uid
    """)
    learned_uid_set = {r['skill_uid'] for r in cur.fetchall()}

    # 用 game_skill_id 反查 SKILL_CONF
    cur.execute("SELECT game_skill_id, skill_uid, name FROM skills")
    all_skills = cur.fetchall()

    for field in sorted(all_fields):
        orphan_vals = Counter()
        learned_vals = Counter()
        for s in all_skills:
            key = str(s['game_skill_id'])
            if key not in skill_conf:
                continue
            v = skill_conf[key].get(field)
            # 标量化
            if isinstance(v, list):
                v_key = f'list:{v[0] if v else "empty"}'
            elif isinstance(v, dict):
                v_key = 'dict'
            else:
                v_key = str(v)
            if s['skill_uid'] in orphan_uid_set:
                orphan_vals[v_key] += 1
            elif s['skill_uid'] in learned_uid_set:
                learned_vals[v_key] += 1
        # 只输出有显著差异的字段（top 3 each）
        orphan_top = orphan_vals.most_common(3)
        learned_top = learned_vals.most_common(3)
        # 计算孤立与已学习的分布差异
        if orphan_top != learned_top or field in ('skill_feature', 'skill_dam_type', 'type', 'damage_type', 'contact_type', 'target_type'):
            print(f"\n  字段 '{field}':")
            print(f"    孤立 top3: {orphan_top}")
            print(f"    已学习 top3: {learned_top}")

    # 5. PETBASE_CONF 分析 — 检查 72 段技能是否真的没有任何精灵学习
    print()
    print("=" * 80)
    print("【5】PETBASE_CONF 学习表分析 — 72 段技能是否被任何精灵学习")
    print("=" * 80)
    if os.path.exists(PETBASE_CONF):
        print(f"  PETBASE_CONF 路径: {PETBASE_CONF}")
        print(f"  文件大小: {os.path.getsize(PETBASE_CONF)} bytes")
        # 完整读取（大文件但能处理）
        with open(PETBASE_CONF, 'r', encoding='utf-8') as f:
            petbase_raw = json.load(f)
        petbase = petbase_raw.get('RocoDataRows', petbase_raw)
        print(f"  PETBASE_CONF 条目数: {len(petbase)}")
        if petbase:
            first_key = next(iter(petbase))
            print(f"  样本 key: {first_key}")
            sample = petbase[first_key]
            if isinstance(sample, dict):
                print(f"  样本字段: {list(sample.keys())}")

        # 找 72 段孤立技能
        seg72_orphan = [r for r in orphan_rows if 7200000 <= r['game_skill_id'] < 7300000]
        seg72_gids = {r['game_skill_id'] for r in seg72_orphan}

        # 在 PETBASE_CONF 中扫描所有字段值，看是否引用了这些 gid
        # PETBASE 中的学习技能列表通常是某个字段（如 learn_skill / skill_list）
        # 用 stringify 全部数据后查 gid 字符串
        print(f"\n  扫描 PETBASE_CONF 中是否引用 72 段 gid ({len(seg72_gids)} 个 gid)...")
        referenced_gids = set()
        # 把 petbase 序列化为一个大字符串
        petbase_str = json.dumps(petbase, ensure_ascii=False)
        for gid in seg72_gids:
            gid_str = str(gid)
            if gid_str in petbase_str:
                referenced_gids.add(gid)
        print(f"  72 段孤立技能 gid 被 PETBASE_CONF 字符串引用的数量: {len(referenced_gids)} / {len(seg72_gids)}")
        if referenced_gids:
            print(f"    被引用的 gid: {sorted(referenced_gids)[:20]}")

        # 同样查 78 段（NPC 段）
        seg78_gids = {r['game_skill_id'] for r in orphan_rows if 7800000 <= r['game_skill_id'] < 7900000}
        referenced_78 = set()
        for gid in seg78_gids:
            if str(gid) in petbase_str:
                referenced_78.add(gid)
        print(f"  78 段孤立技能 gid 被 PETBASE_CONF 字符串引用的数量: {len(referenced_78)} / {len(seg78_gids)}")

        # 查所有 307 个孤立 gid
        all_orphan_gids = {r['game_skill_id'] for r in orphan_rows}
        referenced_all = set()
        for gid in all_orphan_gids:
            if str(gid) in petbase_str:
                referenced_all.add(gid)
        print(f"  所有 307 个孤立技能 gid 被 PETBASE_CONF 字符串引用的数量: {len(referenced_all)} / {len(all_orphan_gids)}")
        if referenced_all:
            print(f"    被引用的 gid（前 30 个）: {sorted(referenced_all)[:30]}")

    conn.close()


if __name__ == '__main__':
    main()
