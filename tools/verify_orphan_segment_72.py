# -*- coding: utf-8 -*-
"""
针对 72 段（7200000-7299999）的 16 个孤立技能做进一步验证：
这些技能看起来是真实的玩家技能（power=fixed|100），但未被 pet_form_skills 关联。
检查它们：
1. 是否在 Bwiki 数据中存在（说明是真实技能）
2. 是否在原 pak 数据提取数据 SKILL_CONF.json 中存在
3. 是否有同名的 skills 表记录（可能是 skill_uid 不同但名字相同的"重名技能"）

并对比 78 段（7800000-7899999）的 NPC 技能，确认它们的特征差异。
"""
import sqlite3
import os
import json

DB_PATH = r'D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite'

# 假设 pak-public-kit 数据提取数据可能在以下位置
PAK_CANDIDATES = [
    r'D:\VScodeWorkspace\loy_showdown\temp_references\github_references',
    r'D:\VScodeWorkspace\loy_showdown\.dev_data',
    r'D:\VScodeWorkspace\loy_showdown\tools\cache',
]


def find_skill_conf():
    for base in PAK_CANDIDATES:
        if not os.path.exists(base):
            continue
        for root, dirs, files in os.walk(base):
            for fn in files:
                if 'SKILL_CONF' in fn.upper() and fn.lower().endswith('.json'):
                    return os.path.join(root, fn)
    return None


def main():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # 取 72 段和 78 段孤立技能
    cur.execute("""
        SELECT s.* FROM skills s
        LEFT JOIN (SELECT DISTINCT skill_uid FROM pet_form_skills) p
          ON s.skill_uid = p.skill_uid
        WHERE p.skill_uid IS NULL
          AND s.game_skill_id >= 7200000 AND s.game_skill_id < 7300000
        ORDER BY s.game_skill_id
    """)
    seg72 = cur.fetchall()

    cur.execute("""
        SELECT s.* FROM skills s
        LEFT JOIN (SELECT DISTINCT skill_uid FROM pet_form_skills) p
          ON s.skill_uid = p.skill_uid
        WHERE p.skill_uid IS NULL
          AND s.game_skill_id >= 7800000 AND s.game_skill_id < 7900000
        ORDER BY s.game_skill_id
    """)
    seg78 = cur.fetchall()

    print("=" * 80)
    print(f"【A】72 段孤立技能（{len(seg72)} 条）— 疑似真实玩家技能遗漏")
    print("=" * 80)
    for r in seg72:
        print(f"  gid={r['game_skill_id']} | name={r['name']:<15} | "
              f"type={r['type']:<10} | power={r['power_type']}|{r['power_value']} | "
              f"desc={r['description']}")

    # 检查这些 72 段技能名是否在 skills 表里有同名兄弟（不同 skill_uid）
    print(f"\n  【A.1】72 段技能名的同名技能查询（看是否存在另一个版本的 skill_uid 已被学习）:")
    for r in seg72:
        cur.execute("""
            SELECT s.skill_uid, s.game_skill_id, s.power_type, s.power_value,
                   (SELECT COUNT(*) FROM pet_form_skills p WHERE p.skill_uid = s.skill_uid) AS learned_cnt
            FROM skills s
            WHERE s.name = ?
        """, (r['name'],))
        rows = cur.fetchall()
        if len(rows) > 1:
            print(f"    '{r['name']}' 存在 {len(rows)} 条同名记录:")
            for x in rows:
                print(f"      uid={x['skill_uid']} | gid={x['game_skill_id']} | "
                      f"power={x['power_type']}|{x['power_value']} | learned_cnt={x['learned_cnt']}")
        else:
            print(f"    '{r['name']}' 仅 1 条记录，未学习")

    print()
    print("=" * 80)
    print(f"【B】78 段孤立技能（{len(seg78)} 条）— 疑似 NPC/BOSS 内部技能")
    print("=" * 80)
    for r in seg78:
        print(f"  gid={r['game_skill_id']} | name={r['name']:<25} | "
              f"type={r['type']:<10} | power={r['power_type']}|{r['power_value']} | "
              f"desc={(r['description'] or '')[:30]}")

    # 在 SKILL_CONF 中查 72 段的 game_skill_id
    print()
    print("=" * 80)
    print("【C】在 pak SKILL_CONF.json 中查找 72 段 game_skill_id")
    print("=" * 80)
    skill_conf_path = find_skill_conf()
    if not skill_conf_path:
        print(f"  未找到 SKILL_CONF.json 文件（在 {PAK_CANDIDATES} 中搜索无果）")
    else:
        print(f"  找到 SKILL_CONF: {skill_conf_path}")
        with open(skill_conf_path, 'r', encoding='utf-8') as f:
            data = json.load(f)
        # 可能是 list 或 dict
        if isinstance(data, dict):
            items = list(data.values())
        else:
            items = data
        print(f"  SKILL_CONF 总条目数: {len(items)}")

        # 取第一条样本看字段
        if items:
            print(f"  样本字段: {list(items[0].keys()) if isinstance(items[0], dict) else type(items[0])}")

        # 找 72 段 game_skill_id
        target_gids = {r['game_skill_id'] for r in seg72}
        target_names = {r['name'] for r in seg72}
        found_by_gid = 0
        found_by_name = 0
        gid_field = None
        name_field = None
        # 探测字段名
        if items and isinstance(items[0], dict):
            for k in items[0].keys():
                if 'id' in k.lower() and gid_field is None:
                    gid_field = k
                if k.lower() == 'name' or k.lower() == 'skillname':
                    name_field = k
        print(f"  探测到字段: gid_field={gid_field}, name_field={name_field}")

        for it in items:
            if not isinstance(it, dict):
                continue
            gid = it.get(gid_field) if gid_field else None
            nm = it.get(name_field) if name_field else None
            if gid in target_gids:
                found_by_gid += 1
            if nm in target_names:
                found_by_name += 1
        print(f"  72 段 gid 命中 SKILL_CONF 条目数: {found_by_gid} / {len(target_gids)}")
        print(f"  72 段 name 命中 SKILL_CONF 条目数: {found_by_name} / {len(target_names)}")

    conn.close()


if __name__ == '__main__':
    main()
