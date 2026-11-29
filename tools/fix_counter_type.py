"""修复 skills 表 counter_type 字段。

背景：
- 数据库 skills 表 counter_type 字段全为 'none'（496 条）
- 实际有 41 个攻击技能描述含"应对状态"，应为 counter_status
- 实际有 26 个状态技能描述含"应对防御"，应为 counter_defense
- 防御技能（defense 类别）应对攻击技能是引擎内置规则，counter_type 保持 none

修复规则：
1. category IN ('physical', 'magical') AND description LIKE '%应对状态%'
   → counter_type = 'counter_status'
2. category = 'status' AND description LIKE '%应对防御%'
   → counter_type = 'counter_defense'
3. 其他保持 none

安全规范：
- 单事务执行，异常自动回滚
- 不修改 pokedex_no / pet_name / form_name（本脚本不涉及 pet_forms 表）
- 打印详细修改明细和计数
- 仅更新 counter_type 实际变化的行（避免无谓写入）

用法：
    python tools/fix_counter_type.py [--db DB_PATH] [--dry-run]
"""
import argparse
import io
import sqlite3
import os
import sys
from datetime import datetime


def expected_counter_type(category, description):
    """派生规则（与 main 内两条 SQL 规则同义，供 JSON 层对账复用）：

    - 攻击类（physical/magical）描述含「应对状态」→ counter_status
    - 状态类（status）描述含「应对防御」→ counter_defense
    - 其余 → none（防御类「应对攻击」由引擎内置规则覆盖，不标注）
    """
    desc = description or ''
    if category in ('physical', 'magical') and ('应对状态' in desc or '應對狀態' in desc):
        return 'counter_status'
    if category == 'status' and ('应对防御' in desc or '應對防禦' in desc):
        return 'counter_defense'
    return 'none'


def check_json(json_path):
    """数据包 skills.json 的 counter_type 对账（0 差异 → 返回 0）。"""
    import json

    with io.open(json_path, encoding='utf-8') as fh:
        data = json.load(fh)
    items = data if isinstance(data, list) else data.get('skills', [])
    bad = []
    for s in items:
        want = expected_counter_type(s.get('category'), s.get('description'))
        have = s.get('counter_type') or 'none'
        if have != want:
            bad.append((s.get('name'), have, want))
    print(f'JSON 对账: {json_path}｜技能 {len(items)} 条｜不一致 {len(bad)} 条')
    for name, have, want in bad[:20]:
        print(f'  {name}: counter_type={have!r} → 应为 {want!r}')
    if bad:
        print('[CHECK-JSON] 对账失败')
        return 1
    print('[CHECK-JSON] 对账通过')
    return 0


def main():
    parser = argparse.ArgumentParser(description='修复 skills 表 counter_type 字段')
    parser.add_argument(
        '--db',
        default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), '.dev_data', 'loy_showdown.sqlite'),
        help='数据库路径（默认: 权威开发库 .dev_data/loy_showdown.sqlite）',
    )
    parser.add_argument('--dry-run', action='store_true', help='仅打印不写文件')
    parser.add_argument(
        '--check',
        action='store_true',
        help='校验模式：只对账不写入；有待更新行即退出码 1（供回归/CI 复用，见 DBT-ENGINE-007）',
    )
    parser.add_argument(
        '--apply-all',
        action='store_true',
        help='同时把该派生应用到全部产物层（seed.db / seed_rust.db / skills.json 等），'
             '默认只改权威库（产物由数据管线统一重生成）',
    )
    parser.add_argument(
        '--check-json',
        metavar='JSON_PATH',
        help='对账数据包 skills.json（形态：{"skills": [...]} 或顶层数组）；'
             '与描述标记不一致即退出码 1',
    )
    args = parser.parse_args()

    if args.check_json:
        sys.exit(check_json(args.check_json))

    db_path = args.db
    if not os.path.exists(db_path):
        print(f'错误：数据库不存在: {db_path}')
        sys.exit(1)

    print(f'数据库: {db_path}')
    print(f'模式: {"DRY-RUN（仅打印）" if args.dry_run else "写入"}')
    print(f'开始时间: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    print('=' * 80)

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # 收集所有需要修改的技能
    updates = []  # [(pk, name, category, old_value, new_value, reason)]

    # 规则1：攻击技能描述含"应对状态" → counter_status
    cur.execute("""
        SELECT skill_uid AS pk, name, category, counter_type, description
        FROM skills
        WHERE category IN ('physical', 'magical')
          AND (description LIKE '%应对状态%' OR description LIKE '%应對狀態%')
        ORDER BY name
    """)
    for r in cur.fetchall():
        old_val = r['counter_type'] or 'none'
        if old_val != 'counter_status':
            updates.append((r['pk'], r['name'], r['category'], old_val, 'counter_status', '攻击技能+应对状态'))

    # 规则2：状态技能描述含"应对防御" → counter_defense
    cur.execute("""
        SELECT skill_uid AS pk, name, category, counter_type, description
        FROM skills
        WHERE category = 'status'
          AND (description LIKE '%应对防御%' OR description LIKE '%應對防禦%')
        ORDER BY name
    """)
    for r in cur.fetchall():
        old_val = r['counter_type'] or 'none'
        if old_val != 'counter_defense':
            updates.append((r['pk'], r['name'], r['category'], old_val, 'counter_defense', '状态技能+应对防御'))

    print(f'\n待修改技能数: {len(updates)}')
    print('-' * 80)

    # 按规则分组打印
    status_updates = [u for u in updates if u[5] == '攻击技能+应对状态']
    defense_updates = [u for u in updates if u[5] == '状态技能+应对防御']
    print(f'\n【规则1】攻击技能 → counter_status（{len(status_updates)} 条）')
    for u in status_updates:
        print(f'  id={u[0]:>3} | {u[1]:<8} | cat={u[2]:<9} | {u[3]!r:<8} → {u[4]!r}')

    print(f'\n【规则2】状态技能 → counter_defense（{len(defense_updates)} 条）')
    for u in defense_updates:
        print(f'  id={u[0]:>3} | {u[1]:<8} | cat={u[2]:<9} | {u[3]!r:<8} → {u[4]!r}')

    if args.check:
        if updates:
            print(f'\n[CHECK] 对账失败：仍有 {len(updates)} 条待派生（见上方明细）')
            conn.close()
            sys.exit(1)
        print('\n[CHECK] 对账通过：counter_type 已与描述标记一致（0 条待派生）')
        conn.close()
        return

    if args.dry_run:
        print('\n[DRY-RUN] 未写入数据库。移除 --dry-run 参数以实际执行。')
        conn.close()
        return

    # 单事务执行，异常自动回滚
    print('\n' + '=' * 80)
    print('开始写入...')
    success_count = 0
    try:
        cur.execute('BEGIN')
        for u in updates:
            cur.execute(
                'UPDATE skills SET counter_type = ? WHERE skill_uid = ?',
                (u[4], u[0]),
            )
            success_count += 1
        conn.commit()
        print(f'✓ 提交成功：共更新 {success_count} 条记录')
    except Exception as e:
        conn.rollback()
        print(f'✗ 失败，已回滚: {e}')
        sys.exit(1)
    finally:
        conn.close()

    # 验证：重新打开数据库查询
    print('\n' + '=' * 80)
    print('验证修改结果...')
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    cur.execute("""
        SELECT counter_type, COUNT(*) as cnt
        FROM skills
        GROUP BY counter_type
        ORDER BY cnt DESC
    """)
    print('修改后 counter_type 取值分布:')
    for row in cur.fetchall():
        print(f'  counter_type = {row[0]!r} : {row[1]} 条')
    conn.close()

    print(f'\n结束时间: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')


if __name__ == '__main__':
    main()
