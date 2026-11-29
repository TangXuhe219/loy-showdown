"""从数据包 skills.json 填充 skills.qiao_bian_scope 列。

背景：
- v33 迁移新增 skills.qiao_bian_scope 列（TEXT NULL），存储巧变范围 JSON
- 数据包 skills.json 已更新，11 个原生巧变技能包含 qiao_bian_scope 字段
- 本脚本将数据包中的 qiao_bian_scope 导入到本地 DB

数据流：
skills.json (数据包) → 读取 qiao_bian_scope → JSON 字符串 → skills.qiao_bian_scope

安全规范：
- 单事务执行，异常自动回滚
- 不修改 pokedex_no / pet_name / form_name（本脚本不涉及 pet_forms 表）
- 仅更新 qiao_bian_scope 实际变化的行（避免无谓写入）
- 打印详细修改明细和计数

用法：
    python tools/update_qiao_bian_scope.py [--db DB_PATH] [--packet PACKET_PATH] [--dry-run]
"""
import argparse
import json
import os
import sqlite3
import sys
from datetime import datetime


def main():
    parser = argparse.ArgumentParser(
        description='从数据包 skills.json 填充 skills.qiao_bian_scope 列'
    )
    project_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    parser.add_argument(
        '--db',
        default=os.path.join(project_root, '.dev_data', 'loy_showdown.sqlite'),
        help='数据库路径（默认: 权威开发库 .dev_data/loy_showdown.sqlite）',
    )
    parser.add_argument(
        '--packet',
        default=os.path.join(project_root, 'data_packet_v2', 'skills.json'),
        help='数据包 skills.json 路径',
    )
    parser.add_argument('--dry-run', action='store_true', help='仅打印不写文件')
    args = parser.parse_args()

    start = datetime.now()

    # 1. 读取数据包 skills.json
    print(f'读取数据包: {args.packet}')
    with open(args.packet, 'r', encoding='utf-8') as f:
        packet = json.load(f)

    # 收集 qiao_bian_scope 映射（按技能名索引）
    scope_map = {}
    for skill in packet.get('skills', []):
        name = skill.get('name', '')
        scope = skill.get('qiao_bian_scope')
        if name and scope:
            scope_map[name] = json.dumps(scope, ensure_ascii=False)

    print(f'数据包中 {len(scope_map)} 个技能有 qiao_bian_scope')
    if not scope_map:
        print('WARNING: 数据包中无 qiao_bian_scope 数据，退出')
        return

    # 2. 连接数据库
    if not os.path.exists(args.db):
        print(f'ERROR: 数据库不存在: {args.db}')
        sys.exit(1)

    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row

    # 检查 qiao_bian_scope 列是否存在
    cur = conn.execute('PRAGMA table_info(skills)')
    existing_cols = {row['name'] for row in cur.fetchall()}
    if 'qiao_bian_scope' not in existing_cols:
        print('ERROR: skills 表无 qiao_bian_scope 列，请先运行 app 触发 v33 迁移')
        sys.exit(1)

    # 3. 查询当前 DB 中的技能
    cur = conn.execute('SELECT id, name, qiao_bian_scope FROM skills')
    db_skills = {row['name']: dict(row) for row in cur.fetchall()}

    # 4. 计算需要更新的行
    updates = []
    skipped_same = 0
    skipped_missing = 0
    for name, scope_json in scope_map.items():
        if name not in db_skills:
            print(f'  SKIP (DB 无此技能): {name}')
            skipped_missing += 1
            continue
        current = db_skills[name]['qiao_bian_scope']
        if current == scope_json:
            skipped_same += 1
            continue
        updates.append((scope_json, db_skills[name]['id'], name))

    print(f'\n更新计划: {len(updates)} 行')
    print(f'  跳过（DB 无此技能）: {skipped_missing}')
    print(f'  跳过（值相同）: {skipped_same}')

    if not updates:
        print('无需更新，退出')
        conn.close()
        return

    for scope_json, skill_id, name in updates:
        print(f'  UPDATE skills SET qiao_bian_scope={scope_json} WHERE id={skill_id} ({name})')

    if args.dry_run:
        print('\n[--dry-run] 未写入数据库')
        conn.close()
        return

    # 5. 单事务执行更新
    try:
        conn.execute('BEGIN')
        for scope_json, skill_id, name in updates:
            conn.execute(
                'UPDATE skills SET qiao_bian_scope = ? WHERE id = ?',
                (scope_json, skill_id),
            )
        conn.commit()
        print(f'\n成功更新 {len(updates)} 行')
    except Exception as e:
        conn.rollback()
        print(f'\nERROR: 更新失败，已回滚: {e}')
        sys.exit(1)
    finally:
        conn.close()

    elapsed = (datetime.now() - start).total_seconds()
    print(f'总耗时: {elapsed:.2f}s')


if __name__ == '__main__':
    main()
