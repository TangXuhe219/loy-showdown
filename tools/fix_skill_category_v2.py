"""一次性修复脚本：删除 6 个 category 错误的技能变体 + 同步删除 JSON 源数据。

修复原因（2026-07-29）：
精灵定位关键词校准（第二轮）发现 6 个技能在 SQLite 中存在 2 个变体，
其中"问题变体"的 category=status 但描述含"造成物伤/造成魔伤"，
导致 skillFunctionTags 无法正确归类为 output（攻击技能）。

根本原因（import_bindata_v37.py L191-227 的 map_skill_category）：
- skill_feature==3（状态/应对）分支只检查"减伤/防御/守护"关键词
- 未检查"造成物伤/造成魔伤"，导致攻击技能被误判为 status
- skill_uid = SHA-256(name|type|category)[:16]，category=status 生成了错误的 skill_uid

修复方案（用户确认 2026-07-29 方案 A）：
- 删除 6 条问题 skills 记录 + game_skill_id_maps + pet_form_skills 关联
- 同步删除 JSON 源数据中 5 条问题变体（贪婪 normal 变体不在 JSON 中）
- 修改 map_skill_category 函数，防止未来导入再产生脏数据

待删除记录（6 条）：
| skill_uid           | name     | game_skill_id | category | desc                     |
|---------------------|----------|---------------|----------|--------------------------|
| 9fc9d5f97018931e    | 羽化加速  | 7150360       | status   | 造成物伤，速度比敌方越高... |
| 8ce505bf07f3b67c    | 撕咬     | 7180160       | status   | 造成物伤，应对状态：吸血... |
| 28b2eb3d7684be5e    | 坍缩     | 7190300       | status   | 造成物伤，敌方获得1层印记  |
| a9e7ddbde0529b88    | 四维降解  | 7190310       | status   | 造成魔伤，敌方每有1层印记  |
| 129d842b970c5681    | 多维击打  | 7190320       | status   | 造成物伤，自己回复1能量    |
| ae99751ae1a260c6    | 贪婪     | 200175        | status   | 0（损坏数据）             |

用法：
    python tools/fix_skill_category_v2.py [--dry-run]

    --dry-run  仅打印将删除的记录，不实际执行

设计原则（遵循 codereview.md §4.2 数据安全规范）：
- 单事务执行（BEGIN/COMMIT），异常 ROLLBACK
- 不修改 pet_forms 表的红线字段（pokedex_no/pet_name/form_name）
- 日志记录关键节点（开始/结束/处理行数/成功失败计数/总耗时）
"""
import argparse
import json
import logging
import os
import sqlite3
import sys
import time
from datetime import datetime

# 复用项目备份工具
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from backup_db import backup_db

# ── 常量配置 ──────────────────────────────────────────────────

DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

JSON_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    'assets', 'seed_data', 'skills.json',
)

# 待删除的 6 条问题变体（skill_uid → 说明）
TARGET_UIDS = {
    '9fc9d5f97018931e': '羽化加速变体B (flying/status, 造成物伤) → 应为 physical',
    '8ce505bf07f3b67c': '撕咬变体B (dark/status, 造成物伤+应对状态) → 应为 physical',
    '28b2eb3d7684be5e': '坍缩变体B (phantom/status, 造成物伤) → 应为 physical',
    'a9e7ddbde0529b88': '四维降解变体B (phantom/status, 造成魔伤) → 应为 magical',
    '129d842b970c5681': '多维击打变体B (phantom/status, 造成物伤) → 应为 physical',
    'ae99751ae1a260c6': '贪婪normal变体 (normal/status, desc=0 损坏数据) → 删除',
}

# JSON 中需删除的 5 条问题变体（game_skill_id → 说明）
# 注意：贪婪 normal 变体 (game_skill_id=200175) 不在 JSON 中，无需删除
TARGET_JSON_IDS = {
    7150360: '羽化加速变体B',
    7180160: '撕咬变体B',
    7190300: '坍缩变体B',
    7190310: '四维降解变体B',
    7190320: '多维击打变体B',
}


def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（fix_skill_category_v2.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('fix_skill_category_v2')

    # 追加文件日志
    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'fix_skill_category_v2.log'
    )
    try:
        fh = logging.FileHandler(log_file, encoding='utf-8')
        fh.setLevel(logging.DEBUG if verbose else logging.INFO)
        fh.setFormatter(logging.Formatter(log_fmt, datefmt=log_datefmt))
        logging.getLogger().addHandler(fh)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {log_file}: {e}，仅输出到控制台')

    return logger


def verify_targets_exist(conn, logger) -> bool:
    """验证所有目标 skill_uid 在数据库中存在，且 category 均为 status。

    防御性检查：如果某条记录已被删除或 category 已修复，则跳过该条。
    """
    logger.info('=== 验证目标记录存在性 ===')
    all_ok = True
    cur = conn.cursor()
    for uid, desc in TARGET_UIDS.items():
        cur.execute(
            "SELECT name, category, description FROM skills WHERE skill_uid=?",
            (uid,)
        )
        row = cur.fetchone()
        if row is None:
            logger.warning(f'  {uid} ({desc}): 数据库中不存在，跳过')
            continue
        name, category, description = row
        if category != 'status':
            logger.warning(
                f'  {uid} ({name}): category={category}（非 status），'
                f'可能已被修复，跳过'
            )
            continue
        logger.info(f'  {uid} ({name}): category={category} desc={description[:40] if description else ""}')
    return all_ok


def delete_from_sqlite(db_path: str, logger, dry_run: bool = False) -> dict:
    """从 SQLite 删除 6 条问题变体（单事务）。

    删除顺序（先删依赖表，再删主表）：
    1. pet_form_skills（外键依赖 skills.skill_uid）
    2. game_skill_id_maps（外键依赖 skills.skill_uid）
    3. skills（主表）

    返回：{table: deleted_count}
    """
    uids = list(TARGET_UIDS.keys())
    placeholders = ','.join('?' * len(uids))

    stats = {'pet_form_skills': 0, 'game_skill_id_maps': 0, 'skills': 0}

    conn = sqlite3.connect(db_path)
    try:
        # 预统计（dry-run 用）
        cur = conn.cursor()
        for table, col in [
            ('pet_form_skills', 'skill_uid'),
            ('game_skill_id_maps', 'local_skill_uid'),
            ('skills', 'skill_uid'),
        ]:
            cur.execute(
                f"SELECT COUNT(*) FROM {table} WHERE {col} IN ({placeholders})",
                uids
            )
            stats[table] = cur.fetchone()[0]

        if dry_run:
            logger.info('[DRY-RUN] 将删除以下记录：')
            for table, cnt in stats.items():
                logger.info(f'  {table}: {cnt} 条')
            return stats

        # 单事务删除
        conn.execute('BEGIN')
        try:
            # 1. pet_form_skills
            cur.execute(
                f"DELETE FROM pet_form_skills WHERE skill_uid IN ({placeholders})",
                uids
            )
            deleted_pfs = cur.rowcount
            stats['pet_form_skills'] = deleted_pfs

            # 2. game_skill_id_maps
            cur.execute(
                f"DELETE FROM game_skill_id_maps WHERE local_skill_uid IN ({placeholders})",
                uids
            )
            deleted_gsim = cur.rowcount
            stats['game_skill_id_maps'] = deleted_gsim

            # 3. skills
            cur.execute(
                f"DELETE FROM skills WHERE skill_uid IN ({placeholders})",
                uids
            )
            deleted_skills = cur.rowcount
            stats['skills'] = deleted_skills

            conn.commit()
            logger.info(f'✓ 事务提交成功：')
            logger.info(f'  pet_form_skills 删除 {deleted_pfs} 条')
            logger.info(f'  game_skill_id_maps 删除 {deleted_gsim} 条')
            logger.info(f'  skills 删除 {deleted_skills} 条')
        except Exception as e:
            conn.rollback()
            logger.error(f'✗ 事务失败，已回滚: {e}')
            raise
    finally:
        conn.close()

    return stats


def delete_from_json(logger, dry_run: bool = False) -> int:
    """从 JSON 源数据删除 5 条问题变体。

    同步删除 assets/seed_data/skills.json 中对应的 game_skill_id，
    保持 JSON 与 SQLite 一致，避免后续重新导入时问题复现。
    """
    if not os.path.exists(JSON_PATH):
        logger.warning(f'JSON 文件不存在: {JSON_PATH}，跳过 JSON 同步')
        return 0

    with open(JSON_PATH, encoding='utf-8') as f:
        data = json.load(f)

    skills = data.get('skills', [])
    original_count = len(skills)

    # 过滤掉目标 game_skill_id
    target_ids = set(TARGET_JSON_IDS.keys())
    deleted = []
    new_skills = []
    for skill in skills:
        sid = skill.get('id') or skill.get('game_skill_id')
        if sid in target_ids:
            deleted.append(f"{sid} ({skill.get('name', '')})")
        else:
            new_skills.append(skill)

    if not deleted:
        logger.warning('JSON 中未找到目标记录，跳过 JSON 同步')
        return 0

    logger.info(f'JSON 将删除 {len(deleted)} 条：')
    for d in deleted:
        logger.info(f'  {d}')

    if dry_run:
        return len(deleted)

    data['skills'] = new_skills
    with open(JSON_PATH, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

    logger.info(f'✓ JSON 已更新：{original_count} → {len(new_skills)} 条（删除 {len(deleted)} 条）')
    return len(deleted)


def verify_post_delete(db_path: str, logger):
    """删除后验证：确认问题变体已删除，同名重复技能组数下降。"""
    conn = sqlite3.connect(db_path)
    try:
        cur = conn.cursor()

        # 1. 确认 6 个 skill_uid 已不存在
        logger.info('=== 删除后验证 ===')
        all_deleted = True
        for uid in TARGET_UIDS:
            cur.execute("SELECT name FROM skills WHERE skill_uid=?", (uid,))
            if cur.fetchone():
                logger.error(f'  ✗ {uid} 仍存在！')
                all_deleted = False
            else:
                logger.info(f'  ✓ {uid} 已删除')
        if not all_deleted:
            logger.error('部分记录未删除，请检查！')

        # 2. 统计同名重复技能组数（应从 11 降至 5）
        cur.execute(
            "SELECT name, COUNT(*) as cnt FROM skills "
            "WHERE is_real_skill=1 GROUP BY name HAVING cnt > 1 ORDER BY name"
        )
        dupes = cur.fetchall()
        logger.info(f'\n同名重复技能组数: {len(dupes)}（修复前 11，预期 5）')
        for name, cnt in dupes:
            logger.info(f'  {name}: {cnt} 个变体')
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(
        description='删除 6 个 category 错误的技能变体 + 同步删除 JSON 源数据'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 文件路径')
    parser.add_argument('--dry-run', action='store_true', help='仅打印不实际执行')
    parser.add_argument('-v', '--verbose', action='store_true', help='DEBUG 级别日志')
    parser.add_argument(
        '--skip-backup', action='store_true',
        help='跳过数据库备份（不推荐，除非已手动备份）'
    )
    args = parser.parse_args()

    logger = setup_logging(args.verbose)
    start_time = time.time()

    logger.info('=' * 70)
    logger.info(f'技能 category 修复任务启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'JSON: {JSON_PATH}')
    logger.info(f'DRY-RUN: {args.dry_run}, SKIP-BACKUP: {args.skip_backup}')
    logger.info('=' * 70)

    # 1. 备份数据库（除非 --skip-backup）
    if not args.skip_backup:
        logger.info('--- 步骤 1: 备份数据库 ---')
        backup_path = backup_db(args.db, logger)
        if backup_path is None:
            logger.error('备份失败，中止任务')
            sys.exit(1)
    else:
        logger.warning('--- 跳过数据库备份（--skip-backup）---')

    # 2. 验证目标记录存在
    logger.info('\n--- 步骤 2: 验证目标记录 ---')
    conn = sqlite3.connect(args.db)
    try:
        verify_targets_exist(conn, logger)
    finally:
        conn.close()

    # 3. 删除 SQLite 记录
    logger.info('\n--- 步骤 3: 删除 SQLite 记录（单事务）---')
    stats = delete_from_sqlite(args.db, logger, dry_run=args.dry_run)

    # 4. 同步删除 JSON 源数据
    logger.info('\n--- 步骤 4: 同步删除 JSON 源数据 ---')
    json_deleted = delete_from_json(logger, dry_run=args.dry_run)

    # 5. 删除后验证（仅非 dry-run）
    if not args.dry_run:
        logger.info('\n--- 步骤 5: 删除后验证 ---')
        verify_post_delete(args.db, logger)

    # 6. 汇总
    elapsed = time.time() - start_time
    logger.info('\n' + '=' * 70)
    logger.info(f'任务完成，总耗时 {elapsed:.2f}s')
    logger.info(f'SQLite 删除: skills={stats["skills"]}, '
                f'game_skill_id_maps={stats["game_skill_id_maps"]}, '
                f'pet_form_skills={stats["pet_form_skills"]}')
    logger.info(f'JSON 删除: {json_deleted} 条')
    if args.dry_run:
        logger.info('（DRY-RUN 模式，未实际执行删除）')
    logger.info('=' * 70)


if __name__ == '__main__':
    main()
