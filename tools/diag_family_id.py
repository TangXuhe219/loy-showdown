# -*- coding: utf-8 -*-
"""诊断 family_id 在三个数据源中的状态。

数据源：
1. 种子库 loy_showdown.sqlite
2. 运行时库（AppData）
3. assets/seed_data/pets.json

输出：
- 每个数据源的 family_id 分布统计
- family_id 是否按图鉴顺序（min pokedex_no）排列
- 三个数据源之间的一致性检查
"""
import json
import os
import sqlite3
import sys
from pathlib import Path
from collections import defaultdict

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SEED_DB = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'
PETS_JSON = PROJECT_ROOT / 'assets' / 'seed_data' / 'pets.json'


def resolve_runtime_db():
    env_dir = os.environ.get('LOY_DATA_DIR')
    if env_dir:
        return Path(env_dir) / 'loy_showdown.sqlite'
    appdata = os.environ.get('APPDATA')
    if not appdata:
        return None
    return Path(appdata) / 'com.loyshowdown' / 'Loy Showdown' / 'loy_showdown.sqlite'


def diag_db(db_path, label):
    print(f'\n{"="*70}')
    print(f'数据库: {label} ({db_path})')
    print(f'{"="*70}')
    if not db_path.exists():
        print(f'  ❌ 文件不存在')
        return None
    try:
        conn = sqlite3.connect(str(db_path), timeout=5)
        cur = conn.cursor()
        # user_version
        cur.execute('PRAGMA user_version')
        ver = cur.fetchone()[0]
        print(f'  user_version: {ver}')
        # 总行数
        cur.execute('SELECT COUNT(*) FROM pet_forms')
        total = cur.fetchone()[0]
        print(f'  pet_forms 总行数: {total}')
        # family_id 统计
        cur.execute(
            'SELECT family_id, COUNT(*) FROM pet_forms '
            'WHERE family_id IS NOT NULL GROUP BY family_id '
            'ORDER BY family_id'
        )
        families = cur.fetchall()
        print(f'  family_id 数量: {len(families)}')
        # 检查是否按图鉴顺序排列
        cur.execute(
            'SELECT family_id, MIN(pokedex_no) AS min_pno, '
            'COUNT(*) AS member_count, '
            'GROUP_CONCAT(DISTINCT pet_name) AS sample_names '
            'FROM pet_forms WHERE family_id IS NOT NULL '
            'GROUP BY family_id ORDER BY MIN(pokedex_no)'
        )
        ordered_by_pno = cur.fetchall()
        print(f'\n  按 min(pokedex_no) 排序的前 20 个家族:')
        print(f'  {"family_id":<14} | {"min_pno":>6} | {"count":>5} | sample_names')
        print(f'  {"-"*70}')
        family_id_sequence = []
        for fam, min_pno, cnt, names in ordered_by_pno[:20]:
            sample = (names or '')[:40]
            print(f'  {str(fam):<14} | {min_pno:>6} | {cnt:>5} | {sample}')
            family_id_sequence.append((fam, min_pno))
        # 检查 family_id 编号是否按图鉴顺序排列
        print(f'\n  检查 family_id 编号是否按图鉴顺序排列:')
        is_ordered = True
        prev_num = 0
        mismatches = []
        for fam, min_pno, _cnt, _names in ordered_by_pno:
            try:
                num = int(fam.replace('family_', ''))
            except (ValueError, AttributeError):
                continue
            if num != prev_num + 1:
                is_ordered = False
                mismatches.append((prev_num, num, min_pno, fam))
            prev_num = num
        if is_ordered:
            print(f'  ✅ family_id 编号连续且按图鉴顺序排列')
        else:
            print(f'  ❌ family_id 编号未按图鉴顺序排列，前 10 个不连续点:')
            for prev, curr, pno, fam in mismatches[:10]:
                print(f'    期望 family_{prev+1}，实际 {fam} (min_pno={pno})')
        # 检查 family_id 为 NULL 的行
        cur.execute(
            'SELECT COUNT(*) FROM pet_forms WHERE family_id IS NULL'
        )
        null_cnt = cur.fetchone()[0]
        print(f'\n  family_id 为 NULL 的行数: {null_cnt}')
        # 检查同 pokedex_no 是否归入同一家族
        cur.execute(
            'SELECT pokedex_no, COUNT(DISTINCT family_id) AS fam_cnt '
            'FROM pet_forms WHERE family_id IS NOT NULL '
            'GROUP BY pokedex_no HAVING fam_cnt > 1 '
            'ORDER BY pokedex_no LIMIT 10'
        )
        multi_fam = cur.fetchall()
        if multi_fam:
            print(f'\n  ⚠️  同 pokedex_no 归入多个家族的前 10 个:')
            for pno, cnt in multi_fam:
                print(f'    pokedex_no={pno}: {cnt} 个不同 family_id')
        else:
            print(f'\n  ✅ 同 pokedex_no 的形态都归入同一家族')
        conn.close()
        return ordered_by_pno
    except sqlite3.Error as e:
        print(f'  ❌ 数据库错误: {e}')
        return None


def diag_pets_json():
    print(f'\n{"="*70}')
    print(f'pets.json: {PETS_JSON}')
    print(f'{"="*70}')
    if not PETS_JSON.exists():
        print(f'  ❌ 文件不存在')
        return None
    with open(PETS_JSON, encoding='utf-8') as f:
        data = json.load(f)
    pets = data.get('pets', data if isinstance(data, list) else [])
    print(f'  精灵总数: {len(pets)}')
    # 检查 family_id 是否存在
    if pets and 'family_id' not in pets[0]:
        print(f'  ❌ pets.json 中没有 family_id 字段')
        return None
    # 按 family_id 分组
    fam_to_pnos = defaultdict(list)
    for pet in pets:
        fam = pet.get('family_id')
        pno = pet.get('id')
        fam_to_pnos[fam].append(pno)
    print(f'  family_id 数量: {len(fam_to_pnos)}')
    # 按 min(pno) 排序
    ordered = sorted(fam_to_pnos.items(), key=lambda x: min(x[1]) if x[1] else 9999)
    print(f'\n  按 min(pokedex_no) 排序的前 20 个家族:')
    print(f'  {"family_id":<14} | {"min_pno":>6} | {"count":>5} | sample_names')
    print(f'  {"-"*70}')
    # 构建 pno -> pet_name 映射
    pno_to_name = {pet['id']: pet.get('name', '') for pet in pets}
    for fam, pnos in ordered[:20]:
        min_pno = min(pnos)
        sample = ', '.join(pno_to_name.get(p, str(p)) for p in sorted(pnos)[:3])
        print(f'  {str(fam):<14} | {min_pno:>6} | {len(pnos):>5} | {sample}')
    # 检查编号是否连续
    print(f'\n  检查 family_id 编号是否按图鉴顺序排列:')
    is_ordered = True
    prev_num = 0
    mismatches = []
    for fam, pnos in ordered:
        if fam is None:
            continue
        try:
            num = int(fam.replace('family_', ''))
        except (ValueError, AttributeError):
            continue
        if num != prev_num + 1:
            is_ordered = False
            mismatches.append((prev_num, num, min(pnos), fam))
        prev_num = num
    if is_ordered:
        print(f'  ✅ family_id 编号连续且按图鉴顺序排列')
    else:
        print(f'  ❌ family_id 编号未按图鉴顺序排列，前 10 个不连续点:')
        for prev, curr, pno, fam in mismatches[:10]:
            print(f'    期望 family_{prev+1}，实际 {fam} (min_pno={pno})')
    return ordered


def compare_sources(seed_families, json_families):
    """对比种子库与 pets.json 的 family_id 一致性。"""
    print(f'\n{"="*70}')
    print(f'种子库 vs pets.json 一致性检查')
    print(f'{"="*70}')
    if seed_families is None or json_families is None:
        print(f'  ⚠️  数据源缺失，跳过对比')
        return
    # 构建 min_pno -> family_id 映射
    seed_map = {min_pno: fam for fam, min_pno, _, _ in seed_families}
    json_map = {min(pnos): fam for fam, pnos in json_families if pnos}
    common_pnos = sorted(set(seed_map.keys()) & set(json_map.keys()))
    mismatches = []
    for pno in common_pnos:
        if seed_map[pno] != json_map[pno]:
            mismatches.append((pno, seed_map[pno], json_map[pno]))
    if not mismatches:
        print(f'  ✅ 种子库与 pets.json 的 family_id 完全一致 ({len(common_pnos)} 个家族)')
    else:
        print(f'  ❌ 不一致: {len(mismatches)} 个家族（共 {len(common_pnos)} 个）')
        print(f'  前 10 个不一致:')
        print(f'  {"min_pno":>6} | {"seed":<14} | {"json":<14}')
        print(f'  {"-"*40}')
        for pno, s, j in mismatches[:10]:
            print(f'  {pno:>6} | {s:<14} | {j:<14}')


def main():
    print('='*70)
    print('family_id 状态诊断')
    print('='*70)
    # 种子库
    seed_families = diag_db(SEED_DB, '种子库')
    # 运行时库
    runtime_db = resolve_runtime_db()
    if runtime_db:
        rt_families = diag_db(runtime_db, '运行时库')
    else:
        print(f'\n  ⚠️  无法解析运行时库路径（非 Windows 或无 APPDATA）')
        rt_families = None
    # pets.json
    json_families = diag_pets_json()
    # 对比
    compare_sources(seed_families, json_families)
    if rt_families is not None and seed_families is not None:
        print(f'\n{"="*70}')
        print(f'种子库 vs 运行时库 一致性检查')
        print(f'{"="*70}')
        seed_map = {min_pno: fam for fam, min_pno, _, _ in seed_families}
        rt_map = {min_pno: fam for fam, min_pno, _, _ in rt_families}
        common_pnos = sorted(set(seed_map.keys()) & set(rt_map.keys()))
        mismatches = []
        for pno in common_pnos:
            if seed_map[pno] != rt_map[pno]:
                mismatches.append((pno, seed_map[pno], rt_map[pno]))
        if not mismatches:
            print(f'  ✅ 种子库与运行时库的 family_id 完全一致 ({len(common_pnos)} 个家族)')
        else:
            print(f'  ❌ 不一致: {len(mismatches)} 个家族（共 {len(common_pnos)} 个）')
            print(f'  前 10 个不一致:')
            print(f'  {"min_pno":>6} | {"seed":<14} | {"runtime":<14}')
            print(f'  {"-"*40}')
            for pno, s, r in mismatches[:10]:
                print(f'  {pno:>6} | {s:<14} | {r:<14}')


if __name__ == '__main__':
    main()
