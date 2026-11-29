"""导出图鉴/技能类表为 CSV（手动备份/修改通道）。

设计原则：
- **只导出图鉴/技能类表**（5 张）：pet_forms / skills / pet_form_skills /
  game_skill_id_maps / game_pet_id_maps
- **不导出用户数据表**：teams / team_members / pet_builds / battles / battle_turns
  （用户数据是私有产物，不应被 CSV 批量覆盖；且有外键依赖关系，CSV 表达不友好）
- **CSV 首行注释**：记录 schema_version 和导出时间，便于导入时校验兼容性
- **NULL 值处理**：用空字符串表示 NULL（CSV 标准做法）
- **不修改数据库**：纯只读操作

输出位置：tools/csv_export/<table>.csv

用法：
    python tools/export_db_to_csv.py [--db DB_PATH] [--out-dir DIR] [--dry-run]

导入对应脚本：tools/import_csv_to_db.py
"""
import argparse
import csv
import logging
import os
import sqlite3
import sys
from datetime import datetime


# ── 常量配置 ──────────────────────────────────────────────────

DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

# 默认输出目录（与脚本同级的 csv_export/）
DEFAULT_OUT_DIR = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), 'csv_export'
)

# 当前数据库 schema 版本（与 lib/data/database.dart 的 schemaVersion 保持同步）
# 用于在 CSV 首行注释中记录，导入时校验兼容性
# 注意：每次 lib/data/database.dart 中 schemaVersion 升级后，必须同步更新此常量
CURRENT_SCHEMA_VERSION = 45

# 待导出的图鉴/技能类表清单（顺序即导出顺序）
# 注意：game_skill_id_maps / game_pet_id_maps 未注册到 @DriftDatabase，
# 但物理表存在（由 onUpgrade 用 customStatement 建立），可直接 SELECT
EXPORT_TABLES = [
    'pet_forms',
    'skills',
    'pet_form_skills',
    'game_skill_id_maps',
    'game_pet_id_maps',
    'term_glossaries',
]

# 表级默认 WHERE 过滤（用于排除不应进入 CSV 通道的行）。
# 设计动机（用户确认 2026-07-25）：
#   skills 表中 is_real_skill=0 的技能是系统内部技能（积蓄/等待/逃跑/首领BOSS技能等），
#   不应通过 CSV 通道（备份/手动修改/分析）流通。CSV 仅承载"玩家可学习的真实技能"，
#   与 backfill_is_real_skill.py 的判定规则（is_common=1 或被 pet_form_skills 引用）一致。
#   --include-system-skills 选项可覆盖此过滤（仅限调试/审计场景）。
# 判定依据：v41 schema 新增 is_real_skill 字段（DEFAULT 1），
#   由 tools/backfill_is_real_skill.py 根据 pet_form_skills 关联性精确回填。
TABLE_WHERE_FILTERS = {
    'skills': 'is_real_skill = 1',
}


def get_table_columns(cur: sqlite3.Cursor, table: str) -> list:
    """获取表的列名列表（按定义顺序）。

    用 PRAGMA table_info 而非 SELECT *，避免空表导致 cursor.description 为 None。
    """
    cur.execute(f'PRAGMA table_info("{table}")')
    # 每行: (cid, name, type, notnull, dflt_value, pk)
    return [row[1] for row in cur.fetchall()]


def export_table(
    conn: sqlite3.Connection,
    table: str,
    out_path: str,
    schema_version: int,
    logger: logging.Logger,
    dry_run: bool = False,
    where_clause: str = '',
) -> int:
    """导出单张表到 CSV。

    Args:
        conn: SQLite 连接
        table: 表名
        out_path: 输出 CSV 文件路径
        schema_version: 当前 schema 版本（写入首行注释）
        logger: 日志记录器
        dry_run: True 时仅打印不写文件
        where_clause: 可选 WHERE 子句（不含 WHERE 关键字），用于过滤导出行。
            空字符串表示导出全表。过滤条件会写入 CSV 首行注释便于审计。

    Returns:
        导出的行数
    """
    cur = conn.cursor()
    columns = get_table_columns(cur, table)
    if not columns:
        logger.warning(f'表 {table} 不存在或无列，跳过')
        return 0

    # 读取数据（按 where_clause 过滤；空字符串则导出全表）
    if where_clause:
        sql = f'SELECT * FROM "{table}" WHERE {where_clause}'
    else:
        sql = f'SELECT * FROM "{table}"'
    cur.execute(sql)
    rows = cur.fetchall()
    row_count = len(rows)

    if dry_run:
        filter_note = f' WHERE {where_clause}' if where_clause else ''
        logger.info(f'[DRY-RUN] {table}: {row_count} 行, {len(columns)} 列{filter_note} → {out_path}')
        return row_count

    # 写 CSV
    # 用 utf-8-sig 编码（带 BOM），Excel 打开中文不乱码
    with open(out_path, 'w', newline='', encoding='utf-8-sig') as f:
        # 首行注释：直接用 f.write 写入，不经过 csv.writer
        # 原因：csv.writer 会把含特殊字符（如双引号、逗号）的字符串用双引号包裹，
        # 导致下游脚本用 readline() 读取时 first_line 不以 '#' 开头（被引号包裹），
        # 误判为数据行。直接 f.write 保证首行以 '#' 裸字符开头，便于下游识别。
        export_time = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        filter_part = f' filter={where_clause}' if where_clause else ''
        f.write(
            f'# schema_version={schema_version} exported_at={export_time}'
            f' table={table}{filter_part}\n'
        )
        writer = csv.writer(f)
        # 第二行：列名
        writer.writerow(columns)
        # 数据行：NULL 转为空字符串
        for row in rows:
            writer.writerow([
                '' if v is None else v
                for v in row
            ])

    size_kb = os.path.getsize(out_path) / 1024
    filter_note = f' (WHERE {where_clause})' if where_clause else ''
    logger.info(f'  ✓ {table}: {row_count} 行, {len(columns)} 列{filter_note} → {os.path.basename(out_path)} ({size_kb:.1f} KB)')
    return row_count


def main():
    parser = argparse.ArgumentParser(
        description='导出图鉴/技能类表为 CSV（手动备份/修改通道）'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--out-dir', default=DEFAULT_OUT_DIR,
                        help=f'CSV 输出目录（默认 {DEFAULT_OUT_DIR}）')
    parser.add_argument('--dry-run', action='store_true',
                        help='仅打印不写文件')
    parser.add_argument('--include-system-skills', action='store_true',
                        help='导出 skills 表时包含 is_real_skill=0 的系统/测试技能'
                             '（默认过滤，仅导出真实技能）')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    logger = logging.getLogger('export_db_to_csv')

    logger.info('=' * 60)
    logger.info(f'CSV 导出任务启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'输出目录: {args.out_dir}')
    logger.info(f'dry-run: {args.dry_run}')
    logger.info(f'include_system_skills: {args.include_system_skills}')
    logger.info('=' * 60)

    # 校验数据库
    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    # 创建输出目录
    if not args.dry_run:
        try:
            os.makedirs(args.out_dir, exist_ok=True)
        except OSError as e:
            logger.error(f'创建输出目录失败 {args.out_dir}: {e}')
            sys.exit(1)

    # 连接数据库（只读模式）
    conn = sqlite3.connect(args.db)
    conn.row_factory = None  # 用 tuple 而非 Row，便于 csv.writer 直接写入

    try:
        logger.info('-' * 40)
        logger.info(f'导出 {len(EXPORT_TABLES)} 张表：')
        total_rows = 0
        for table in EXPORT_TABLES:
            out_path = os.path.join(args.out_dir, f'{table}.csv')
            # 解析表级 WHERE 过滤：默认应用 TABLE_WHERE_FILTERS 中的规则，
            # --include-system-skills 选项清空 skills 表的过滤（仅限调试/审计）
            where_clause = TABLE_WHERE_FILTERS.get(table, '')
            if where_clause and args.include_system_skills and table == 'skills':
                logger.info(f'  [{table}] --include-system-skills 已启用，跳过默认过滤')
                where_clause = ''
            try:
                count = export_table(
                    conn, table, out_path,
                    CURRENT_SCHEMA_VERSION, logger, args.dry_run,
                    where_clause=where_clause,
                )
                total_rows += count
            except sqlite3.Error as e:
                logger.error(f'  ✗ {table}: 导出失败 - {e}')
                # 单表失败不中断，继续导出其他表

        logger.info('-' * 40)
        logger.info(f'导出完成: 共 {total_rows} 行数据')
        if not args.dry_run:
            logger.info(f'CSV 文件位于: {args.out_dir}')
            logger.info('可用 tools/import_csv_to_db.py 导入回数据库')
    finally:
        conn.close()

    logger.info('=' * 60)


if __name__ == '__main__':
    main()
