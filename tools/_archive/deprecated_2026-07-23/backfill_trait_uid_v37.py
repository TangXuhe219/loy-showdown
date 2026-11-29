"""backfill_trait_uid_v37.py
T3.4-post: 回填 36 条缺失 trait_uid 的 pet_forms 行。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
回填策略
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. 同精灵回填（34 条）：
   缺失 trait_uid 的形态，从同 (pokedex_no, pet_name) 的其他已有 trait_uid
   的形态复制 trait_uid。优先级：default > variant > leader。
   依据：洛克王国中同一精灵的不同形态（含首领形态）共享同一特性。

2. 未知特性兜底（2 条）：
   #117 伊里斯/'首领形态' 和 #146 权杖-V/'' 在 Bwiki 中完全无数据，
   创建 "未知" trait 条目（trait_uid = SHA-256("未知|")[:16]），
   分配给这 2 条形态。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 红线字段（pokedex_no/pet_name/form_name）绝对不修改
- 仅更新 trait_uid 字段

用法：
    python tools/backfill_trait_uid_v37.py --dry-run
    python tools/backfill_trait_uid_v37.py
"""
import argparse
import hashlib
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
    return logging.getLogger('backfill_trait_uid')


def compute_trait_uid(name: str, description: str = '') -> str:
    """计算 trait_uid（SHA-256 前 16 位 hex）。

    严格对齐 Dart 端 packet_importer.dart 的 computeTraitUid：
        trait_uid = sha256(f'{name}|{description}').hexdigest()[:16]
    """
    raw = f'{name or ""}|{description or ""}'
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:16]


def run_backfill(db_path: str, dry_run: bool = False, skip_backup: bool = False):
    logger = setup_logging()
    logger.info('=' * 60)
    logger.info('T3.4-post: trait_uid 回填')
    logger.info('=' * 60)
    logger.info(f'数据库: {db_path}')
    logger.info(f'模式: {"预览(dry-run)" if dry_run else "正式执行"}')

    if not dry_run and not skip_backup:
        logger.info('备份数据库...')
        backup_path = backup_db(db_path)
        logger.info(f'备份完成: {backup_path}')

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row

    # 获取缺失 trait_uid 的形态
    cur = conn.execute(
        "SELECT pokedex_no, pet_name, form_name, form_type, form_uid "
        "FROM pet_forms WHERE trait_uid IS NULL OR trait_uid = '' "
        "ORDER BY pokedex_no"
    )
    missing = cur.fetchall()
    logger.info(f'缺失 trait_uid 的形态: {len(missing)} 条')

    if not missing:
        logger.info('✅ 所有形态都有 trait_uid，无需回填')
        conn.close()
        return

    # 分类处理
    fallback_filled = 0
    unknown_filled = 0
    unknown_trait_uid = None

    # 步骤 1: 同精灵回填
    logger.info('\n--- 步骤 1: 同精灵 trait_uid 回填 ---')
    updates = []

    for r in missing:
        # 查找同 (pokedex_no, pet_name) 的已有 trait_uid 的形态
        cur = conn.execute(
            "SELECT form_name, form_type, trait_uid FROM pet_forms "
            "WHERE pokedex_no = ? AND pet_name = ? "
            "AND trait_uid IS NOT NULL AND trait_uid != '' "
            "ORDER BY CASE form_type "
            "WHEN 'default' THEN 0 WHEN 'variant' THEN 1 WHEN 'leader' THEN 2 END",
            (r['pokedex_no'], r['pet_name'])
        )
        candidates = cur.fetchall()

        if candidates:
            source = candidates[0]
            updates.append({
                'target': r,
                'trait_uid': source['trait_uid'],
                'source_form_name': source['form_name'],
                'source_form_type': source['form_type'],
                'method': 'same_pet_fallback',
            })
            fallback_filled += 1
            logger.debug(
                f'  #{r["pokedex_no"]} {r["pet_name"]}/{r["form_name"]!r} '
                f'← {source["form_name"]!r} ({source["form_type"]})'
            )

    # 步骤 2: 未知特性兜底
    remaining = [r for r in missing if not any(
        u['target']['form_uid'] == r['form_uid'] for u in updates
    )]

    if remaining:
        logger.info(f'\n--- 步骤 2: 未知特性兜底 ({len(remaining)} 条) ---')
        unknown_trait_uid = compute_trait_uid('未知', '')
        logger.info(f'  未知特性 trait_uid: {unknown_trait_uid}')

        for r in remaining:
            updates.append({
                'target': r,
                'trait_uid': unknown_trait_uid,
                'source_form_name': None,
                'source_form_type': None,
                'method': 'unknown_trait',
            })
            unknown_filled += 1
            logger.info(
                f'  #{r["pokedex_no"]} {r["pet_name"]}/{r["form_name"]!r} '
                f'← 未知特性'
            )

    # 执行更新
    logger.info(f'\n回填统计:')
    logger.info(f'  同精灵回填: {fallback_filled} 条')
    logger.info(f'  未知特性兜底: {unknown_filled} 条')
    logger.info(f'  总计: {len(updates)} 条')

    if dry_run:
        logger.info('\n[预览模式] 不写入数据库')
        conn.close()
        return

    # 正式执行：单事务
    try:
        conn.execute('BEGIN')

        # 插入未知特性 trait（如果需要）
        if unknown_filled > 0:
            cur = conn.execute(
                "SELECT COUNT(*) FROM traits WHERE trait_uid = ?",
                (unknown_trait_uid,)
            )
            if cur.fetchone()[0] == 0:
                # 获取下一个 trait_id
                cur = conn.execute('SELECT COALESCE(MAX(trait_id), 0) + 1 FROM traits')
                next_trait_id = cur.fetchone()[0]
                conn.execute(
                    "INSERT INTO traits (trait_id, trait_uid, trait_name, description) "
                    "VALUES (?, ?, ?, ?)",
                    (next_trait_id, unknown_trait_uid, '未知', '该形态暂无特性数据')
                )
                logger.info(f'  插入未知特性 trait: id={next_trait_id} uid={unknown_trait_uid}')

        # 更新 pet_forms.trait_uid
        for u in updates:
            conn.execute(
                "UPDATE pet_forms SET trait_uid = ? "
                "WHERE pokedex_no = ? AND pet_name = ? AND form_name = ?",
                (
                    u['trait_uid'],
                    u['target']['pokedex_no'],
                    u['target']['pet_name'],
                    u['target']['form_name'],
                )
            )

        conn.execute('COMMIT')
        logger.info('✅ 事务提交成功')

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'❌ 事务回滚: {e}')
        raise
    finally:
        conn.commit()

    # 验证
    logger.info('\n--- 回填后验证 ---')
    cur = conn.execute(
        "SELECT COUNT(*) FROM pet_forms WHERE trait_uid IS NULL OR trait_uid = ''"
    )
    still_missing = cur.fetchone()[0]
    if still_missing == 0:
        logger.info('✅ 所有 pet_forms 都有 trait_uid')
    else:
        logger.warning(f'⚠️ 仍有 {still_missing} 条缺失 trait_uid')

    cur = conn.execute(
        "SELECT COUNT(*) FROM pet_forms WHERE trait_uid IS NOT NULL AND trait_uid != ''"
    )
    total_ok = cur.fetchone()[0]
    cur = conn.execute('SELECT COUNT(*) FROM pet_forms')
    total = cur.fetchone()[0]
    logger.info(f'  trait_uid 非空: {total_ok}/{total} ({total_ok/total*100:.1f}%)')

    # trait_uid 关联完整性
    cur = conn.execute(
        "SELECT COUNT(*) FROM pet_forms pf "
        "LEFT JOIN traits t ON pf.trait_uid = t.trait_uid "
        "WHERE pf.trait_uid IS NOT NULL AND pf.trait_uid != '' AND t.trait_uid IS NULL"
    )
    dangling = cur.fetchone()[0]
    if dangling == 0:
        logger.info('✅ trait_uid 关联完整性通过 (pet_forms.trait_uid → traits.trait_uid)')
    else:
        logger.error(f'❌ trait_uid 悬空引用: {dangling} 条')

    conn.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='T3.4-post: trait_uid 回填')
    parser.add_argument('--db', default=DEFAULT_DB, help='数据库路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--skip-backup', action='store_true', help='跳过备份')
    parser.add_argument('--verbose', action='store_true', help='详细日志')
    args = parser.parse_args()

    run_backfill(args.db, args.dry_run, args.skip_backup)
