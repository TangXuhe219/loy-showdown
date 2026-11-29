"""自动修复 leader 形态的 evolution_stage，使其符合"最高级+1"方案。

规则：
1. 对每个 pokedex_no，找出非 leader 形态的最高 evolution_stage
2. 把 leader 形态的 evolution_stage 更新为 最高+1
3. 同时更新数据库和 CSV 文件

使用方法：
  python tools/fix_leader_stage.py --dry-run    # 预览
  python tools/fix_leader_stage.py              # 实际执行
"""
import argparse
import sqlite3
import csv
import shutil
from pathlib import Path
from datetime import datetime
from collections import defaultdict

DB_PATH = Path(r'D:\VScodeWorkspace\loy_showdown\loy_showdown.sqlite')
CSV_PATH = Path(r'D:\VScodeWorkspace\loy_showdown\tools\csv_export\pet_forms.csv')


def fix_database(dry_run=False):
    """修复数据库中的 leader evolution_stage。"""
    conn = sqlite3.connect(str(DB_PATH), timeout=30)
    cur = conn.cursor()

    # 查询所有有 leader 形态的 pokedex_no
    cur.execute(
        'SELECT DISTINCT pokedex_no FROM pet_forms WHERE form_type="leader" ORDER BY pokedex_no'
    )
    leader_pnos = [r[0] for r in cur.fetchall()]

    updates = []  # [(id, pokedex_no, pet_name, old_stage, new_stage), ...]

    for pno in leader_pnos:
        cur.execute(
            'SELECT id, pet_name, form_name, form_type, evolution_stage '
            'FROM pet_forms WHERE pokedex_no=? ORDER BY evolution_stage, form_type',
            (pno,)
        )
        rows = cur.fetchall()

        # 找非 leader 的最高 stage
        non_leader_stages = [r[4] for r in rows if r[3] != 'leader' and r[4] is not None]
        max_default_stage = max(non_leader_stages) if non_leader_stages else 0
        expected_leader_stage = max_default_stage + 1

        # 找需要更新的 leader 行
        for id_, pet_name, form_name, form_type, stage in rows:
            if form_type == 'leader' and stage != expected_leader_stage:
                updates.append((id_, pno, pet_name, form_name, stage, expected_leader_stage))

    print(f'需修复的 leader 形态: {len(updates)} 个')
    if not updates:
        conn.close()
        return []

    # 显示变更明细
    print(f'\n{"id":>4} | {"pno":>4} | {"name":<14} | {"form_name":<16} | {"old":>4} → {"new":>4}')
    print('-' * 70)
    for id_, pno, name, fname, old, new in updates:
        print(f'{id_:>4} | {pno:>4} | {name:<14} | {fname or "NULL":<16} | {old or "NULL":>4} → {new:>4}')

    if not dry_run:
        cur.execute('BEGIN')
        try:
            for id_, pno, name, fname, old, new in updates:
                cur.execute(
                    'UPDATE pet_forms SET evolution_stage=? WHERE id=?',
                    (new, id_)
                )
            cur.execute('COMMIT')
            print(f'\n✅ 数据库已更新 {len(updates)} 行')
        except Exception as e:
            cur.execute('ROLLBACK')
            print(f'\n❌ 失败已回滚: {e}')
            conn.close()
            return []
    else:
        print(f'\n[DRY-RUN] 未实际修改数据库')

    conn.close()
    return updates


def fix_csv(updates):
    """同步更新 CSV 文件中的 evolution_stage。"""
    if not updates:
        return

    # 备份 CSV
    bak = CSV_PATH.with_suffix(f'.csv.bak_{datetime.now():%Y%m%d_%H%M%S}')
    shutil.copy2(CSV_PATH, bak)
    print(f'CSV 备份: {bak}')

    # 读取 CSV
    with open(CSV_PATH, 'r', encoding='utf-8-sig', newline='') as f:
        reader = csv.DictReader(f)
        fieldnames = reader.fieldnames
        rows = list(reader)

    # 构建 id → new_stage 映射
    update_map = {id_: new_stage for id_, pno, name, fname, old, new_stage in updates}

    # 更新 CSV 行
    csv_updated = 0
    for row in rows:
        row_id = row.get('id', '')
        if row_id and int(row_id) in update_map:
            old_stage = row.get('evolution_stage', '')
            new_stage = update_map[int(row_id)]
            if old_stage != str(new_stage):
                row['evolution_stage'] = str(new_stage)
                csv_updated += 1

    # 写回 CSV
    with open(CSV_PATH, 'w', encoding='utf-8-sig', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    print(f'✅ CSV 已更新 {csv_updated} 行')


def main():
    parser = argparse.ArgumentParser(description='修复 leader 形态的 evolution_stage')
    parser.add_argument('--dry-run', action='store_true', help='预览模式，不实际修改')
    args = parser.parse_args()

    print('=' * 60)
    print(f'Leader evolution_stage 修复任务 {datetime.now().isoformat(timespec="seconds")}')
    print(f'规则：leader.evolution_stage = max(default/variant.evolution_stage) + 1')
    print('=' * 60)

    updates = fix_database(dry_run=args.dry_run)

    if updates and not args.dry_run:
        fix_csv(updates)

    print('\n完成')


if __name__ == '__main__':
    main()
