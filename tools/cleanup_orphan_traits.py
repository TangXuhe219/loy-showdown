"""cleanup_orphan_traits.py
清理 traits 表中未被 pet_forms 引用的冗余特性。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

每只精灵有且仅有一个固有特性（pet_forms.trait_uid → traits.trait_uid）。
traits 表中未被任何 pet_forms 引用的记录属于冗余数据，来源：

1. fix_pak_traits_pets.py 盲目导入 SkillIconIndex.json 全量特性
   - 20xxxx/27xxxx/28xxxx: pak 中声明但无 implemented=true 精灵携带的特性
   - 298xxx: 首领战斗机制特性（[特殊]/[全体]/[入梦] 等），
     不是任何精灵的固有特性，pet_forms 不引用
   - 299xxx: 占位符（？？？）和内部测试条目（赋予效果用技能）

2. 这些数据不参与任何业务逻辑（Dart 端通过 pet_forms.trait_uid 查询特性，
   未被引用的 trait 永远不会被访问）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 仅删除未被 pet_forms.trait_uid 引用的 traits 行
- 不修改 pet_forms 表
- 删除前备份数据库

用法：
    python tools/cleanup_orphan_traits.py --dry-run
    python tools/cleanup_orphan_traits.py
"""
import argparse
import logging
import sqlite3
import sys
from pathlib import Path

# 复用 backup_db 模块
sys.path.insert(0, str(Path(__file__).resolve().parent))
from backup_db import backup_db, DEFAULT_DB


def setup_logging(verbose: bool = False) -> logging.Logger:
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    return logging.getLogger('cleanup_orphan_traits')


def analyze_orphan_traits(conn: sqlite3.Connection) -> dict:
    """分析冗余特性，返回分类统计和详细列表。

    Returns:
        {
            'total_traits': int,           # traits 表总数
            'referenced_traits': int,      # 被 pet_forms 引用的不同 trait_uid 数
            'orphan_traits': int,          # 未被引用的冗余特性数
            'by_prefix': dict,             # {id前缀: 冗余数量}
            'orphan_details': list,        # [(trait_id, trait_name, description, trait_uid)]
            'referenced_by_prefix': dict,  # {id前缀: 引用数量}
        }
    """
    cur = conn.cursor()

    # 总数
    cur.execute('SELECT COUNT(*) FROM traits')
    total_traits = cur.fetchone()[0]

    # 被引用的不同 trait_uid 数
    cur.execute(
        'SELECT COUNT(DISTINCT trait_uid) FROM pet_forms '
        'WHERE trait_uid IS NOT NULL AND trait_uid != ""'
    )
    referenced_traits = cur.fetchone()[0]

    # 冗余特性详情
    cur.execute(
        'SELECT t.trait_id, t.trait_name, t.description, t.trait_uid '
        'FROM traits t '
        'LEFT JOIN pet_forms pf ON t.trait_uid = pf.trait_uid '
        'WHERE pf.trait_uid IS NULL '
        'ORDER BY t.trait_id'
    )
    orphan_details = cur.fetchall()

    # 按 trait_id 前缀分类统计
    by_prefix = {}
    for trait_id, _, _, _ in orphan_details:
        prefix = str(trait_id)[:2]
        by_prefix[prefix] = by_prefix.get(prefix, 0) + 1

    # 被引用的特性按前缀分类
    cur.execute(
        'SELECT substr(CAST(t.trait_id AS TEXT), 1, 2) AS prefix, '
        'COUNT(DISTINCT t.trait_uid) AS cnt '
        'FROM traits t '
        'INNER JOIN pet_forms pf ON t.trait_uid = pf.trait_uid '
        'GROUP BY prefix ORDER BY prefix'
    )
    referenced_by_prefix = {row[0]: row[1] for row in cur.fetchall()}

    return {
        'total_traits': total_traits,
        'referenced_traits': referenced_traits,
        'orphan_traits': len(orphan_details),
        'by_prefix': by_prefix,
        'orphan_details': orphan_details,
        'referenced_by_prefix': referenced_by_prefix,
    }


def classify_orphan(trait_id: int) -> str:
    """根据 trait_id 分类冗余特性的来源类别。"""
    if 299000 <= trait_id < 300000:
        return 'test_placeholder'  # 占位符/测试条目（？？？/赋予效果用技能）
    elif 298000 <= trait_id < 299000:
        return 'leader_mechanic'  # 首领战斗机制特性（[特殊]/[全体]/[入梦]）
    elif 200000 <= trait_id < 300000:
        return 'pak_unused'  # pak 定义但无精灵使用的特性
    else:
        return 'other'


def run_cleanup(db_path: str, dry_run: bool = False, skip_backup: bool = False):
    logger = setup_logging()
    logger.info('=' * 60)
    logger.info('清理 traits 表冗余特性')
    logger.info('=' * 60)
    logger.info('数据库: %s', db_path)
    logger.info('模式: %s', '预览(dry-run)' if dry_run else '正式执行')

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row

    # ── 分析 ──
    analysis = analyze_orphan_traits(conn)

    logger.info('')
    logger.info('── 分析结果 ──')
    logger.info('traits 表总数: %d', analysis['total_traits'])
    logger.info('被 pet_forms 引用的不同特性: %d', analysis['referenced_traits'])
    logger.info('冗余特性: %d', analysis['orphan_traits'])

    if analysis['orphan_traits'] == 0:
        logger.info('✅ 无冗余特性，无需清理')
        conn.close()
        return

    # 按前缀展示
    logger.info('')
    logger.info('冗余特性按 trait_id 前缀分布:')
    for prefix, cnt in sorted(analysis['by_prefix'].items()):
        ref_cnt = analysis['referenced_by_prefix'].get(prefix, 0)
        logger.info('  %sxxxx: 冗余 %d, 被引用 %d', prefix, cnt, ref_cnt)

    # 按类别分类
    category_counts = {}
    category_examples = {}
    for trait_id, trait_name, desc, trait_uid in analysis['orphan_details']:
        cat = classify_orphan(trait_id)
        category_counts[cat] = category_counts.get(cat, 0) + 1
        if cat not in category_examples:
            category_examples[cat] = []
        if len(category_examples[cat]) < 5:
            category_examples[cat].append((trait_id, trait_name))

    category_labels = {
        'pak_unused': 'pak 定义但无精灵使用的特性 (20xxxx/27xxxx/28xxxx)',
        'leader_mechanic': '首领战斗机制特性 (298xxx)',
        'test_placeholder': '占位符/测试条目 (299xxx)',
        'other': '其他',
    }

    logger.info('')
    logger.info('冗余特性按类别:')
    for cat, cnt in sorted(category_counts.items(), key=lambda x: -x[1]):
        label = category_labels.get(cat, cat)
        logger.info('  %s: %d 条', label, cnt)
        for tid, tname in category_examples.get(cat, []):
            logger.info('    - %d: %s', tid, tname)
        if category_counts[cat] > 5:
            logger.info('    ... 及其他 %d 条', category_counts[cat] - 5)

    # ── 验证 pet_forms 关联完整性 ──
    cur = conn.execute(
        'SELECT COUNT(*) FROM pet_forms pf '
        'LEFT JOIN traits t ON pf.trait_uid = t.trait_uid '
        'WHERE pf.trait_uid IS NOT NULL AND pf.trait_uid != "" AND t.trait_uid IS NULL'
    )
    dangling = cur.fetchone()[0]
    if dangling > 0:
        logger.error(
            '❌ 存在 %d 条 pet_forms.trait_uid 悬空引用（引用不存在的 traits），'
            '请先修复关联完整性！', dangling
        )
        conn.close()
        return
    logger.info('✅ pet_forms.trait_uid → traits.trait_uid 关联完整性通过')

    # ── 获取待删除的 trait_uid 列表 ──
    orphan_uids = [uid for _, _, _, uid in analysis['orphan_details']]

    if dry_run:
        logger.info('')
        logger.info('[预览模式] 将删除 %d 条冗余特性（不实际执行）', len(orphan_uids))
        logger.info('清理后 traits 表记录数: %d', analysis['total_traits'] - len(orphan_uids))
        conn.close()
        return

    # ── 备份 ──
    if not skip_backup:
        logger.info('')
        logger.info('备份数据库...')
        backup_path = backup_db(db_path)
        logger.info('备份完成: %s', backup_path)

    # ── 正式执行：单事务删除 ──
    logger.info('')
    logger.info('开始删除 %d 条冗余特性...', len(orphan_uids))

    try:
        conn.execute('BEGIN')

        # 批量删除：使用临时表存储待删除的 trait_uid
        conn.execute('CREATE TEMP TABLE _orphan_trait_uids (trait_uid TEXT NOT NULL)')
        conn.executemany(
            'INSERT INTO _orphan_trait_uids VALUES (?)',
            [(uid,) for uid in orphan_uids],
        )

        conn.execute(
            'DELETE FROM traits WHERE trait_uid IN '
            '(SELECT trait_uid FROM _orphan_trait_uids)'
        )
        deleted = conn.total_changes  # 注意：total_changes 是累计值

        conn.execute('DROP TABLE _orphan_trait_uids')
        conn.execute('COMMIT')

        logger.info('✅ 事务提交成功')

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error('❌ 事务回滚: %s', e)
        raise
    finally:
        conn.commit()

    # ── 验证 ──
    logger.info('')
    logger.info('── 清理后验证 ──')

    cur = conn.execute('SELECT COUNT(*) FROM traits')
    new_total = cur.fetchone()[0]
    logger.info('traits 表记录数: %d → %d (删除 %d)',
                analysis['total_traits'], new_total,
                analysis['total_traits'] - new_total)

    # 验证：所有 pet_forms.trait_uid 仍能找到对应 trait
    cur = conn.execute(
        'SELECT COUNT(*) FROM pet_forms pf '
        'LEFT JOIN traits t ON pf.trait_uid = t.trait_uid '
        'WHERE pf.trait_uid IS NOT NULL AND pf.trait_uid != "" AND t.trait_uid IS NULL'
    )
    dangling = cur.fetchone()[0]
    if dangling == 0:
        logger.info('✅ pet_forms.trait_uid → traits.trait_uid 关联完整性通过')
    else:
        logger.error('❌ 存在 %d 条悬空引用！', dangling)

    # 验证：traits 表中无冗余
    cur = conn.execute(
        'SELECT COUNT(*) FROM traits t '
        'LEFT JOIN pet_forms pf ON t.trait_uid = pf.trait_uid '
        'WHERE pf.trait_uid IS NULL'
    )
    remaining_orphans = cur.fetchone()[0]
    if remaining_orphans == 0:
        logger.info('✅ 无冗余特性，清理完成')
    else:
        logger.warning('⚠️ 仍有 %d 条冗余特性', remaining_orphans)

    conn.close()
    logger.info('')
    logger.info('清理完成')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='清理 traits 表冗余特性')
    parser.add_argument('--db', default=DEFAULT_DB, help='数据库路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--skip-backup', action='store_true', help='跳过备份')
    parser.add_argument('--verbose', action='store_true', help='详细日志')
    args = parser.parse_args()

    run_cleanup(args.db, args.dry_run, args.skip_backup)
