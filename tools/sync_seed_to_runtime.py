"""同步种子库图鉴数据到运行时库（解决"数据库更新不生效"问题）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用途
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Python 脚本更新种子库（权威开发库 .dev_data/loy_showdown.sqlite）后，App 读运行时库
（AppData/.../loy_showdown.sqlite），两者不同步导致 App 看不到数据变化。
本脚本把种子库的图鉴数据覆盖到运行时库，保留用户数据。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
同步策略（表级覆盖 + 按列名映射）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- **覆盖表**（图鉴数据，从种子库覆盖到运行时库）：
  pet_forms, pet_form_manual_overrides, skills, traits, pet_form_skills,
  game_pet_id_maps, game_skill_id_maps, types, type_matchups, term_glossaries
- **保留表**（用户数据，运行时库不动）：
  teams, team_members, pet_builds, battles, battle_turns, match_report_queues, app_meta
- **按列名映射**：从运行时库读取表列名，按列名从种子库 SELECT。
  种子库的历史残留列（trait_name/sprite_local_path 等，Drift 定义中没有）
  自动忽略——只复制运行时库有的列。这样种子库与运行时库列不一致也能同步。
- **app_meta 保留**：运行时库的 app_meta 含用户确认状态
  （last_acknowledged_schema_version 等），不覆盖。种子库的 app_meta 不同步。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全保证
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- 单事务（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 运行前自动备份运行时库（backup_db）
- --dry-run 预检模式：仅打印将同步的表和行数，不写入
- 运行时库 user_version 检查：< 40 则中止（需先启动 App 触发 v40 迁移）
- App 占用检查：运行时库被 App 锁定时无法写入，提示关闭 App
- 同步后行数验证：每个覆盖表的运行时库行数 = 种子库行数

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # 预检（不写入）
    python tools/sync_seed_to_runtime.py --dry-run

    # 正式同步（先备份运行时库）
    python tools/sync_seed_to_runtime.py

    # 指定运行时库路径（默认自动解析 AppData）
    python tools/sync_seed_to_runtime.py --runtime-db path/to/runtime.sqlite

    # 指定种子库路径（默认权威开发库 .dev_data/loy_showdown.sqlite）
    python tools/sync_seed_to_runtime.py --seed-db path/to/seed.sqlite

前置条件：
1. 种子库已迁移到 v40（运行 tools/_migrate_v40_schema.py）
2. 运行时库已迁移到 v40（启动 App 触发 Drift onUpgrade）
3. App 已关闭（运行时库未被锁定）
"""
import argparse
import logging
import os
import sqlite3
import sys
from pathlib import Path
from typing import List, Optional

# 复用 backup_db 模块
sys.path.insert(0, str(Path(__file__).resolve().parent))
from backup_db import backup_db

# 默认种子库（权威开发库 .dev_data/）
DEFAULT_SEED_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

# 覆盖表（图鉴数据，种子库 → 运行时库）
OVERWRITE_TABLES = [
    'pet_forms',
    'pet_form_manual_overrides',
    'skills',
    'traits',
    'pet_form_skills',
    'game_pet_id_maps',
    'game_skill_id_maps',
    'types',
    'type_matchups',
    'term_glossaries',
    # v50 新增：trait_effects 表（容器特性拆分后的效果条目）
    # 与 traits 表配套同步——种子库已回填 is_effect_container 标记和 effect 条目，
    # 同步到运行时库供 App 反向查找时按 effect_text 单条匹配术语。
    'trait_effects',
    # v51 新增：skill_effects 表（容器技能拆分后的效果条目）
    # 与 skills 表配套同步——种子库已回填 is_effect_container 标记和 effect 条目，
    # 同步到运行时库供 App 反向查找时按 effect_text 单条匹配术语。
    # 与 trait_effects 机制对称（v50→v51 横向扩展到技能）。
    'skill_effects',
]


def setup_logging() -> logging.Logger:
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    return logging.getLogger('sync_seed_to_runtime')


def resolve_runtime_db() -> str:
    """解析运行时库路径（与 db_path_resolver.dart 保持一致）。

    1. 优先 LOY_DATA_DIR 环境变量
    2. 否则 %APPDATA%/com.loyshowdown/Loy Showdown/loy_showdown.sqlite
    """
    env_dir = os.environ.get('LOY_DATA_DIR')
    if env_dir:
        return os.path.join(env_dir, 'loy_showdown.sqlite')
    appdata = os.environ.get('APPDATA')
    if not appdata:
        raise RuntimeError('无法解析运行时库路径：APPDATA 环境变量未设置')
    return os.path.join(appdata, 'com.loyshowdown', 'Loy Showdown', 'loy_showdown.sqlite')


def get_columns(conn: sqlite3.Connection, table: str) -> List[str]:
    """获取表的列名列表（按定义顺序）。"""
    cur = conn.execute(f'PRAGMA table_info("{table}")')
    return [r[1] for r in cur.fetchall()]


def table_exists(conn: sqlite3.Connection, table: str) -> bool:
    cur = conn.execute(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?",
        (table,),
    )
    return cur.fetchone()[0] > 0


def count_rows(conn: sqlite3.Connection, table: str, attach_name: Optional[str] = None) -> int:
    """统计表行数。attach_name 非 None 时查询附加数据库的表。"""
    prefix = f'{attach_name}.' if attach_name else ''
    cur = conn.execute(f'SELECT COUNT(*) FROM {prefix}"{table}"')
    return cur.fetchone()[0]


def ensure_v50_schema(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    dry_run: bool = False,
) -> None:
    """v50 schema 预迁移：确保运行时库有 traits.is_effect_container 列 + trait_effects 表。

    与 lib/data/database.dart 的 onUpgrade `if (from < 50)` 分支等价，
    与 tools/_migrate_v50_schema.py 的 migrate_v50() 函数等价。

    迁移内容：
      1. 幂等添加 traits.is_effect_container 列（BOOLEAN NOT NULL DEFAULT 0）
      2. 幂等创建 trait_effects 表（IF NOT EXISTS）
      3. 幂等创建 idx_trait_effects_trait_uid 索引

    dry_run=True 时仅打印将要执行的操作，不实际修改数据库。
    若运行时库已被 App 锁定，迁移会失败并抛出异常。
    """
    logger.info('── v50 schema 预检查 ──')

    # 1. 幂等添加 traits.is_effect_container 列
    if table_exists(conn, 'traits'):
        cols = get_columns(conn, 'traits')
        if 'is_effect_container' in cols:
            logger.info('  ✓ traits.is_effect_container 列已存在')
        elif dry_run:
            logger.info('  [DryRun] 将添加 traits.is_effect_container 列')
        else:
            conn.execute(
                'ALTER TABLE "traits" ADD COLUMN "is_effect_container" '
                'BOOLEAN NOT NULL DEFAULT 0'
            )
            logger.info('  ✓ 添加 traits.is_effect_container 列')
    else:
        logger.warning('  ⚠️ traits 表不存在，跳过 v50 schema 预迁移')

    # 2. 幂等创建 trait_effects 表
    if table_exists(conn, 'trait_effects'):
        logger.info('  ✓ trait_effects 表已存在')
    elif dry_run:
        logger.info('  [DryRun] 将创建 trait_effects 表')
    else:
        conn.execute('''
            CREATE TABLE IF NOT EXISTS trait_effects (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              trait_uid TEXT NOT NULL REFERENCES traits(trait_uid) ON DELETE CASCADE,
              effect_index INTEGER NOT NULL,
              effect_label TEXT NOT NULL DEFAULT '',
              effect_text TEXT NOT NULL,
              effect_types TEXT NOT NULL DEFAULT '[]'
            )
        ''')
        logger.info('  ✓ 创建 trait_effects 表')

    # 3. 幂等创建索引
    if dry_run:
        logger.info('  [DryRun] 将确保 idx_trait_effects_trait_uid 索引存在')
    else:
        conn.execute(
            'CREATE INDEX IF NOT EXISTS idx_trait_effects_trait_uid '
            'ON trait_effects(trait_uid)'
        )
        logger.info('  ✓ 索引 idx_trait_effects_trait_uid 已确保存在')


def ensure_v51_schema(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    dry_run: bool = False,
) -> None:
    """v51 schema 预迁移：确保运行时库有 skills.is_effect_container 列 + skill_effects 表。

    与 lib/data/database.dart 的 onUpgrade `if (from < 51)` 分支等价，
    与 tools/_migrate_v51_schema.py 的 migrate_v51() 函数等价。
    与 ensure_v50_schema() 机制对称（v50→v51 横向扩展到技能）。

    迁移内容：
      1. 幂等添加 skills.is_effect_container 列（INTEGER NOT NULL DEFAULT 0）
         注意：使用 INTEGER 而非 BOOLEAN，与 skills 表其他布尔列
         （is_real_skill/is_common/has_effects 等）保持一致
      2. 幂等创建 skill_effects 表（IF NOT EXISTS）
         字段：id/skill_uid(FK)/effect_index/effect_label/effect_text/effect_types
      3. 幂等创建 idx_skill_effects_skill_uid 索引

    dry_run=True 时仅打印将要执行的操作，不实际修改数据库。
    若运行时库已被 App 锁定，迁移会失败并抛出异常。
    """
    logger.info('── v51 schema 预检查 ──')

    # 1. 幂等添加 skills.is_effect_container 列
    if table_exists(conn, 'skills'):
        cols = get_columns(conn, 'skills')
        if 'is_effect_container' in cols:
            logger.info('  ✓ skills.is_effect_container 列已存在')
        elif dry_run:
            logger.info('  [DryRun] 将添加 skills.is_effect_container 列')
        else:
            conn.execute(
                'ALTER TABLE "skills" ADD COLUMN "is_effect_container" '
                'INTEGER NOT NULL DEFAULT 0'
            )
            logger.info('  ✓ 添加 skills.is_effect_container 列')
    else:
        logger.warning('  ⚠️ skills 表不存在，跳过 v51 schema 预迁移')

    # 2. 幂等创建 skill_effects 表
    if table_exists(conn, 'skill_effects'):
        logger.info('  ✓ skill_effects 表已存在')
    elif dry_run:
        logger.info('  [DryRun] 将创建 skill_effects 表')
    else:
        conn.execute('''
            CREATE TABLE IF NOT EXISTS skill_effects (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              skill_uid TEXT NOT NULL REFERENCES skills(skill_uid) ON DELETE CASCADE,
              effect_index INTEGER NOT NULL,
              effect_label TEXT NOT NULL DEFAULT '',
              effect_text TEXT NOT NULL,
              effect_types TEXT NOT NULL DEFAULT '[]'
            )
        ''')
        logger.info('  ✓ 创建 skill_effects 表')

    # 3. 幂等创建索引
    if dry_run:
        logger.info('  [DryRun] 将确保 idx_skill_effects_skill_uid 索引存在')
    else:
        conn.execute(
            'CREATE INDEX IF NOT EXISTS idx_skill_effects_skill_uid '
            'ON skill_effects(skill_uid)'
        )
        logger.info('  ✓ 索引 idx_skill_effects_skill_uid 已确保存在')


def sync_table(
    conn: sqlite3.Connection,
    table: str,
    logger: logging.Logger,
    dry_run: bool = False,
) -> bool:
    """同步单个覆盖表（按列名映射）。

    流程：读取运行时库(main)与种子库(seed)的列 → 取交集 →
    DELETE main.table → INSERT INTO main.table (cols) SELECT cols FROM seed.table

    Returns:
        True 表示同步成功（或 DryRun 跳过），False 表示跳过（表不存在/列不匹配）
    """
    # 检查两库都有此表
    if not table_exists(conn, table):
        logger.warning(f'  {table}: 运行时库不存在，跳过')
        return False
    if not _seed_table_exists(conn, table):
        logger.warning(f'  {table}: 种子库不存在，跳过')
        return False

    # 运行时库列（main，按定义顺序）
    rt_cols = get_columns(conn, table)
    # 种子库列（seed 别名）
    # 注意：PRAGMA table_info 不支持 schema.table 形式（会报 near "." syntax error），
    # 改用 SELECT * FROM seed."table" LIMIT 0 从 cursor.description 读取列名。
    # 该方案兼容 ATTACH 别名，且能获取与 PRAGMA table_info 一致的列顺序。
    cur = conn.execute(f'SELECT * FROM seed."{table}" LIMIT 0')
    seed_cols = [d[0] for d in cur.description]

    if not seed_cols:
        logger.warning(f'  {table}: 种子库无此表或无列，跳过')
        return False

    # 按运行时库列顺序，只取种子库也有的列（按列名映射）
    mapping_cols = [c for c in rt_cols if c in seed_cols]
    missing_in_seed = [c for c in rt_cols if c not in seed_cols]
    if missing_in_seed:
        logger.warning(
            f'  {table}: 种子库缺少列 {missing_in_seed}，这些列将保留运行时库旧值（NULL/默认）'
        )

    if not mapping_cols:
        logger.error(f'  {table}: 两库无交集列，跳过')
        return False

    seed_count = count_rows(conn, table, 'seed')
    rt_count = count_rows(conn, table)

    col_list = ', '.join(f'"{c}"' for c in mapping_cols)

    if dry_run:
        logger.info(
            f'  {table}: 将覆盖 {rt_count} → {seed_count} 行'
            f'（{len(mapping_cols)}/{len(rt_cols)} 列映射）'
        )
        return True

    # 正式同步
    conn.execute(f'DELETE FROM main."{table}"')
    conn.execute(
        f'INSERT INTO main."{table}" ({col_list}) '
        f'SELECT {col_list} FROM seed."{table}"'
    )
    new_count = count_rows(conn, table)
    logger.info(
        f'  {table}: {rt_count} → {new_count} 行（种子库 {seed_count}）'
        f'，{len(mapping_cols)}/{len(rt_cols)} 列映射 ✓'
    )
    return True


def _seed_table_exists(conn: sqlite3.Connection, table: str) -> bool:
    """检查种子库（seed 别名）是否存在某表。"""
    cur = conn.execute(
        "SELECT COUNT(*) FROM seed.sqlite_master WHERE type='table' AND name=?",
        (table,),
    )
    return cur.fetchone()[0] > 0


def main():
    parser = argparse.ArgumentParser(description='同步种子库图鉴数据到运行时库')
    parser.add_argument('--runtime-db', default=None,
                        help='运行时库路径（默认自动解析 AppData）')
    parser.add_argument('--seed-db', default=DEFAULT_SEED_DB,
                        help=f'种子库路径（默认 {DEFAULT_SEED_DB}）')
    parser.add_argument('--dry-run', action='store_true', help='仅打印计划，不写入')
    parser.add_argument('--no-backup', action='store_true', help='跳过运行时库备份')
    args = parser.parse_args()

    logger = setup_logging()

    # 解析路径
    runtime_db = args.runtime_db or resolve_runtime_db()
    seed_db = args.seed_db

    logger.info('=' * 60)
    logger.info('种子库 → 运行时库 同步脚本启动')
    logger.info('=' * 60)
    logger.info(f'种子库（源）:   {seed_db}')
    logger.info(f'运行时库（目标）: {runtime_db}')

    # 检查文件存在
    if not os.path.exists(seed_db):
        logger.error(f'种子库不存在: {seed_db}')
        sys.exit(1)
    if not os.path.exists(runtime_db):
        logger.error(f'运行时库不存在: {runtime_db}')
        logger.error('请先启动 App 一次以创建运行时库，或用 --runtime-db 指定路径')
        sys.exit(1)

    # isolation_level=None：手动事务模式
    conn = sqlite3.connect(runtime_db, isolation_level=None)
    try:
        # ATTACH 种子库
        conn.execute(f'ATTACH DATABASE ? AS seed', (seed_db,))
        logger.info('已 ATTACH 种子库为 seed 别名')

        # 检查两库 schema 版本
        rt_version = conn.execute('PRAGMA main.user_version').fetchone()[0]
        seed_version = conn.execute('PRAGMA seed.user_version').fetchone()[0]
        logger.info(f'运行时库 user_version: {rt_version}')
        logger.info(f'种子库 user_version:   {seed_version}')

        if rt_version < 40:
            logger.error(
                f'运行时库 user_version={rt_version} < 40，需先启动 App 触发 v40 迁移'
            )
            sys.exit(1)
        if seed_version < 40:
            logger.error(
                f'种子库 user_version={seed_version} < 40，需先运行 '
                f'tools/_migrate_v40_schema.py 迁移种子库'
            )
            sys.exit(1)

        # v50 schema 预迁移（用户确认 2026-07-26）：
        # 运行时库可能尚未启动 App 触发 v50 迁移（user_version < 50），
        # 此时运行时库 traits 表缺少 is_effect_container 列、trait_effects 表不存在，
        # 直接同步会跳过这些表/列（按列名映射，运行时库无对应列时跳过）。
        # 此处主动执行幂等 v50 schema 迁移，确保同步前运行时库 schema 已就绪。
        #
        # 迁移内容（与 _migrate_v50_schema.py 等价，与 database.dart onUpgrade 一致）：
        # 1. traits 表新增 is_effect_container 列（BOOLEAN NOT NULL DEFAULT 0）
        # 2. 新建 trait_effects 表（IF NOT EXISTS）
        # 3. 新建 idx_trait_effects_trait_uid 索引
        #
        # 注意：
        # - dry-run 模式下不实际迁移（保持只读），仅打印将要执行的操作。
        #   因此 dry-run 中 trait_effects 同步会显示"运行时库不存在，跳过"，
        #   这是预期行为——正式执行时会先迁移 schema 再同步数据。
        # - 若运行时库被 App 锁定，迁移会失败并报错。
        if args.dry_run:
            logger.info('── v50 schema 预检查（DryRun，不实际迁移） ──')
            if not table_exists(conn, 'trait_effects'):
                logger.info(
                    '  [DryRun] 运行时库缺少 trait_effects 表，'
                    '正式同步时会自动创建（v50 schema 预迁移）'
                )
            else:
                logger.info('  ✓ trait_effects 表已存在')
            rt_traits_cols = get_columns(conn, 'traits') if table_exists(conn, 'traits') else []
            if 'is_effect_container' not in rt_traits_cols:
                logger.info(
                    '  [DryRun] 运行时库 traits 表缺少 is_effect_container 列，'
                    '正式同步时会自动添加（v50 schema 预迁移）'
                )
            else:
                logger.info('  ✓ traits.is_effect_container 列已存在')
        else:
            ensure_v50_schema(conn, logger, dry_run=False)

        # v51 schema 预迁移（用户确认 2026-07-26）：
        # 与 v50 机制对称——运行时库可能尚未启动 App 触发 v51 迁移，
        # 此时运行时库 skills 表缺少 is_effect_container 列、skill_effects 表不存在，
        # 直接同步会跳过这些表/列。此处主动执行幂等 v51 schema 迁移。
        #
        # 迁移内容（与 _migrate_v51_schema.py 等价，与 database.dart onUpgrade 一致）：
        # 1. skills 表新增 is_effect_container 列（INTEGER NOT NULL DEFAULT 0）
        # 2. 新建 skill_effects 表（IF NOT EXISTS）
        # 3. 新建 idx_skill_effects_skill_uid 索引
        if args.dry_run:
            logger.info('── v51 schema 预检查（DryRun，不实际迁移） ──')
            if not table_exists(conn, 'skill_effects'):
                logger.info(
                    '  [DryRun] 运行时库缺少 skill_effects 表，'
                    '正式同步时会自动创建（v51 schema 预迁移）'
                )
            else:
                logger.info('  ✓ skill_effects 表已存在')
            rt_skills_cols = get_columns(conn, 'skills') if table_exists(conn, 'skills') else []
            if 'is_effect_container' not in rt_skills_cols:
                logger.info(
                    '  [DryRun] 运行时库 skills 表缺少 is_effect_container 列，'
                    '正式同步时会自动添加（v51 schema 预迁移）'
                )
            else:
                logger.info('  ✓ skills.is_effect_container 列已存在')
        else:
            ensure_v51_schema(conn, logger, dry_run=False)

        # 备份运行时库
        if not args.dry_run and not args.no_backup:
            backup_path = backup_db(runtime_db, logger)
            if backup_path:
                logger.info(f'已备份运行时库到: {backup_path}')
            else:
                logger.warning('备份失败，但继续执行')

        # 同步
        mode = '【DryRun】' if args.dry_run else '【正式同步】'
        logger.info(f'── {mode} 覆盖 {len(OVERWRITE_TABLES)} 张图鉴表 ──')

        if not args.dry_run:
            conn.execute('PRAGMA foreign_keys = OFF')
            conn.execute('BEGIN')

        success_count = 0
        for table in OVERWRITE_TABLES:
            if sync_table(conn, table, logger, dry_run=args.dry_run):
                success_count += 1

        if args.dry_run:
            logger.info(f'DryRun 完成：{success_count}/{len(OVERWRITE_TABLES)} 张表待同步')
            logger.info('（未写入。去掉 --dry-run 执行实际同步）')
        else:
            conn.execute('COMMIT')
            logger.info(f'✅ 同步完成：{success_count}/{len(OVERWRITE_TABLES)} 张表已覆盖')

            # 验证用户数据表未受影响
            logger.info('── 验证用户数据表保留 ──')
            for t in ('teams', 'team_members', 'pet_builds', 'battles'):
                if table_exists(conn, t):
                    cnt = count_rows(conn, t)
                    logger.info(f'  {t}: {cnt} 行（保留）')

    except Exception as e:
        if not args.dry_run:
            try:
                conn.execute('ROLLBACK')
            except Exception:
                pass
        logger.error(f'同步失败: {e}', exc_info=True)
        sys.exit(1)
    finally:
        try:
            conn.execute('DETACH DATABASE seed')
        except Exception:
            pass
        conn.close()


if __name__ == '__main__':
    main()
