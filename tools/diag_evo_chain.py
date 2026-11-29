# -*- coding: utf-8 -*-
"""诊断 evolves_from_uid 链的完整性，为 family_id 重算做准备。"""
import sqlite3
from pathlib import Path
from collections import defaultdict

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SEED_DB = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'


def main():
    conn = sqlite3.connect(str(SEED_DB), timeout=5)
    cur = conn.cursor()

    print('='*70)
    print('evolves_from_uid 链完整性诊断')
    print('='*70)

    # 1. 总行数与 form_type 分布
    cur.execute(
        'SELECT form_type, COUNT(*) FROM pet_forms GROUP BY form_type '
        'ORDER BY form_type'
    )
    print('\nform_type 分布:')
    for ft, cnt in cur.fetchall():
        print(f'  {ft}: {cnt}')

    # 2. evolves_from_uid 为 NULL 的行
    cur.execute(
        'SELECT form_type, COUNT(*) FROM pet_forms '
        'WHERE evolves_from_uid IS NULL GROUP BY form_type'
    )
    print('\nevolves_from_uid 为 NULL 的行:')
    for ft, cnt in cur.fetchall():
        print(f'  {ft}: {cnt}')

    # 3. evolves_from_uid 指向不存在的 form_uid（悬空引用）
    cur.execute(
        'SELECT COUNT(*) FROM pet_forms pf '
        'WHERE pf.evolves_from_uid IS NOT NULL '
        'AND pf.evolves_from_uid NOT IN '
        '(SELECT form_uid FROM pet_forms)'
    )
    dangling = cur.fetchone()[0]
    print(f'\n悬空引用（evolves_from_uid 指向不存在的 form_uid）: {dangling}')

    # 4. 跨 pokedex_no 引用统计（正常情况：variant 指向同 pno default，default 指向不同 pno 的父阶）
    cur.execute(
        'SELECT pf.pokedex_no AS cur_pno, pf2.pokedex_no AS from_pno, '
        'COUNT(*) AS cnt '
        'FROM pet_forms pf LEFT JOIN pet_forms pf2 '
        'ON pf.evolves_from_uid = pf2.form_uid '
        'WHERE pf.evolves_from_uid IS NOT NULL '
        'GROUP BY pf.pokedex_no, pf2.pokedex_no '
        'ORDER BY pf.pokedex_no, pf2.pokedex_no'
    )
    cross_refs = cur.fetchall()
    same_pno = sum(1 for c, f, _ in cross_refs if c == f)
    diff_pno = sum(1 for c, f, _ in cross_refs if c != f)
    print(f'\nevolves_from_uid 引用统计:')
    print(f'  同 pokedex_no 引用（variant→default, leader→default/variant）: {same_pno}')
    print(f'  跨 pokedex_no 引用（default→父阶 default）: {diff_pno}')

    # 5. 同 pokedex_no 的形态是否都被归入同一 evolves_from_uid 子图
    # 用并查集按 evolves_from_uid + 同 pokedex_no 合并
    cur.execute(
        'SELECT form_uid, pokedex_no, pet_name, form_name, form_type, '
        'evolves_from_uid FROM pet_forms ORDER BY pokedex_no, form_name'
    )
    rows = cur.fetchall()
    uid_to_row = {r[0]: r for r in rows}

    # 并查集
    parent = {r[0]: r[0] for r in rows}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(x, y):
        rx, ry = find(x), find(y)
        if rx != ry:
            parent[rx] = ry

    # 按 evolves_from_uid 合并
    for r in rows:
        uid, pno, name, fname, ftype, evo_from = r
        if evo_from and evo_from in uid_to_row:
            union(uid, evo_from)

    # 按同 pokedex_no 合并（兜底：同 pno 的所有形态应归入同一家族）
    pno_to_uids = defaultdict(list)
    for r in rows:
        pno_to_uids[r[1]].append(r[0])
    for pno, uids in pno_to_uids.items():
        if len(uids) > 1:
            base = uids[0]
            for u in uids[1:]:
                union(base, u)

    # 统计分组
    groups = defaultdict(list)
    for r in rows:
        root = find(r[0])
        groups[root].append(r)

    print(f'\n并查集分组统计（evolves_from_uid + 同 pokedex_no 兜底）:')
    print(f'  总分组数: {len(groups)}')
    print(f'  总形态数: {len(rows)}')

    # 检查每个分组内是否所有形态的 pokedex_no 都已知
    group_pnos = {}
    for root, members in groups.items():
        pnos = sorted(set(m[1] for m in members))
        group_pnos[root] = pnos

    # 按分组的 min(pokedex_no) 排序
    sorted_groups = sorted(groups.items(), key=lambda x: min(m[1] for m in x[1]))
    print(f'\n按 min(pokedex_no) 排序的前 20 个分组:')
    print(f'  {"min_pno":>6} | {"max_pno":>6} | {"count":>5} | pokedex_nos | sample_names')
    print(f'  {"-"*80}')
    for root, members in sorted_groups[:20]:
        pnos = sorted(set(m[1] for m in members))
        names = sorted(set(m[2] for m in members))[:3]
        print(f'  {pnos[0]:>6} | {pnos[-1]:>6} | {len(members):>5} | {pnos} | {names}')

    # 验证：同 pokedex_no 是否都被合并到同一组
    pno_to_roots = defaultdict(set)
    for root, members in groups.items():
        for m in members:
            pno_to_roots[m[1]].add(root)
    multi_group_pnos = {pno: len(roots) for pno, roots in pno_to_roots.items() if len(roots) > 1}
    if multi_group_pnos:
        print(f'\n⚠️  同 pokedex_no 被分到多个组的有 {len(multi_group_pnos)} 个:')
        for pno, cnt in sorted(multi_group_pnos.items())[:10]:
            print(f'    pokedex_no={pno}: {cnt} 个组')
    else:
        print(f'\n✅ 同 pokedex_no 的所有形态都被合并到同一组')

    conn.close()


if __name__ == '__main__':
    main()
