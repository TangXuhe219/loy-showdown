"""从 CSV 导入图鉴/技能类数据（手动修改/恢复通道）。

设计原则：
- **只导入图鉴/技能类表**（5 张）：pet_forms / skills / pet_form_skills /
  game_skill_id_maps / game_pet_id_maps
- **不导入用户数据表**：teams / team_members / pet_builds / battles / battle_turns
- **三字段红线**：pet_forms 的 pokedex_no / pet_name / form_name 在任何情况下
  都不会被 UPDATE 覆盖（这三字段是定位行的业务键，不应被 CSV 修改）
- **UPSERT 模式**：禁止 DROP TABLE + 重建（会丢用户关联），按业务键 UPSERT
- **外键顺序**：导入顺序为 skills → pet_forms → pet_form_skills → game_*_id_map
- **事务保护**：所有写入在单一事务中，异常自动回滚
- **schema 校验**：读取 CSV 首行注释的 schema_version，与当前版本比较，不一致警告

⚠️ 警告：本脚本会修改数据库内容。建议先运行 backup_db.py 备份。

导入策略（按表）：
- pet_forms：用 (pokedex_no, pet_name, form_name) 三元组定位行，
  UPDATE 其他字段；找不到匹配行则跳过（默认）或 INSERT（--insert-new）
- skills：用 name (UNIQUE) 定位，INSERT ON CONFLICT(name) DO UPDATE
- pet_form_skills：全量替换（DELETE + INSERT），因为无自然业务键
- game_skill_id_maps / game_pet_id_maps：用主键 UPSERT

CSV 空值处理（两种模式）：
- **默认模式**（不加 --full-overwrite）：CSV 空值视为"不修改"，保留数据库已有值。
  适用于"CSV 只更新部分字段，其他字段保留数据库原值"的场景。
- **--full-overwrite 模式**：CSV 空值覆盖为 NULL（NOT NULL 字段用默认值兜底）。
  适用于"CSV 作为权威数据源，完全同步数据库"的场景。
  注意：--full-overwrite 会清空 CSV 中为空的字段（如 description、evolve_level），
  除非该字段有 NOT NULL 约束（此时用默认值兜底，如 description='' ）。

用法：
    python tools/import_csv_to_db.py [--db DB_PATH] [--csv-dir DIR]
                                     [--dry-run] [--insert-new] [--full-overwrite] [-v]

对应导出脚本：tools/export_db_to_csv.py
"""
import argparse
import csv
import logging
import os
import sqlite3
import sys
from datetime import datetime
from typing import Optional


# ── 常量配置 ──────────────────────────────────────────────────

DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

# 默认 CSV 输入目录（与 export_db_to_csv.py 的输出目录一致）
DEFAULT_CSV_DIR = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), 'csv_export'
)

# 当前数据库 schema 版本（与 lib/data/database.dart 的 schemaVersion 保持同步）
# 注意：每次 lib/data/database.dart 中 schemaVersion 升级后，必须同步更新此常量
CURRENT_SCHEMA_VERSION = 45

# 导入顺序（按外键依赖：先主表后从表）
IMPORT_ORDER = [
    'skills',            # 无外键依赖
    'pet_forms',         # 无外键依赖
    'pet_form_skills',   # 依赖 pet_forms + skills
    'game_skill_id_maps', # 依赖 skills
    'game_pet_id_maps',   # 依赖 pet_forms
    'term_glossaries',     # 无外键依赖（术语解释表）
]

# pet_forms 表的三字段红线：UPDATE 语句绝不包含这三列
PET_FORMS_PROTECTED_COLUMNS = {'pokedex_no', 'pet_name', 'form_name'}


# ── 工具函数 ──────────────────────────────────────────────────

def read_csv_header(csv_path: str) -> tuple:
    """读取 CSV 文件，返回 (schema_version, columns, rows)。

    CSV 格式：
        第 1 行: # schema_version=N exported_at=... table=...
        第 2 行: 列名
        第 3+ 行: 数据

    Returns:
        (schema_version: int|None, columns: list, rows: list[list])
    """
    with open(csv_path, 'r', encoding='utf-8-sig', newline='') as f:
        reader = csv.reader(f)
        all_rows = list(reader)

    if not all_rows:
        return None, [], []

    # 解析首行注释
    schema_version = None
    first_row = all_rows[0]
    if first_row and first_row[0].startswith('#'):
        comment = first_row[0]
        # 提取 schema_version=N
        for part in comment.split():
            if part.startswith('schema_version='):
                try:
                    schema_version = int(part.split('=')[1])
                except (ValueError, IndexError):
                    pass
        columns = all_rows[1] if len(all_rows) > 1 else []
        data_rows = all_rows[2:]
    else:
        # 无注释行，首行即列名
        columns = first_row
        data_rows = all_rows[1:]

    return schema_version, columns, data_rows


def get_table_columns(cur: sqlite3.Cursor, table: str) -> list:
    """获取表的列名列表（按定义顺序）。"""
    cur.execute(f'PRAGMA table_info("{table}")')
    return [row[1] for row in cur.fetchall()]


def csv_value_to_sql(value: str, col_type: str = 'TEXT') -> Optional[object]:
    """CSV 字符串转 SQL 值。

    空字符串 → None（NULL）
    其他 → 原样字符串（sqlite3 会自动处理类型亲和）
    """
    if value == '':
        return None
    return value


# ── 各表导入逻辑 ──────────────────────────────────────────────

def import_skills(
    conn: sqlite3.Connection,
    csv_path: str,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """导入 skills 表。

    用 name (UNIQUE) 作为业务键，INSERT ON CONFLICT DO UPDATE。
    不修改 id（保留数据库原 id，避免破坏 pet_form_skills.skill_id 外键）。
    """
    stats = {'inserted': 0, 'updated': 0, 'skipped': 0, 'unchanged': 0}
    if not os.path.exists(csv_path):
        logger.warning(f'skills.csv 不存在，跳过')
        return stats

    schema_ver, columns, rows = read_csv_header(csv_path)
    if not columns:
        logger.warning(f'skills.csv 为空，跳过')
        return stats

    # 定位列索引
    try:
        idx_name = columns.index('name')
    except ValueError:
        logger.error('skills.csv 缺少 name 列，无法导入')
        return stats

    # 排除 id 列（不让 CSV 覆盖 id），其他列都可 UPDATE
    update_cols = [c for c in columns if c != 'id' and c != 'name']
    if not update_cols:
        logger.warning('skills.csv 无可更新列，跳过')
        return stats

    # 构建 UPSERT SQL
    # INSERT ON CONFLICT(name) DO UPDATE SET col1=excluded.col1, ...
    all_cols = ['name'] + update_cols
    placeholders = ', '.join(['?'] * len(all_cols))
    update_clause = ', '.join([f'{c}=excluded.{c}' for c in update_cols])
    sql = (
        f'INSERT INTO skills ({", ".join(all_cols)}) VALUES ({placeholders}) '
        f'ON CONFLICT(name) DO UPDATE SET {update_clause}'
    )

    # 预查询 SQL：用于区分新增/更新统计
    # 说明：SQLite 的 INSERT ON CONFLICT DO UPDATE 的 rowcount 在不同驱动版本下
    # 不可靠（有的版本 INSERT=1/UPDATE=1，有的 INSERT=1/UPDATE=0），无法准确区分。
    # 这里通过预查询 SELECT 1 FROM skills WHERE name=? 在 UPSERT 前判断存在性，
    # 准确区分 inserted / updated 统计。
    exists_check_sql = 'SELECT 1 FROM skills WHERE name=?'

    cur = conn.cursor()
    for row in rows:
        try:
            name_val = row[idx_name]
            if not name_val:
                stats['skipped'] += 1
                continue
            # 构建参数：name + 其他列值
            params = [csv_value_to_sql(row[columns.index(c)]) for c in all_cols]

            # UPSERT 前预查询存在性，用于准确统计新增/更新
            cur.execute(exists_check_sql, (name_val,))
            existed = cur.fetchone() is not None

            if dry_run:
                if existed:
                    stats['updated'] += 1
                else:
                    stats['inserted'] += 1
                continue

            cur.execute(sql, params)
            if existed:
                stats['updated'] += 1
            else:
                stats['inserted'] += 1
        except sqlite3.Error as e:
            logger.error(f'skills 行导入失败 (name={row[idx_name] if idx_name < len(row) else "?"}): {e}')
            stats['skipped'] += 1

    logger.info(
        f'  skills: 新增 {stats["inserted"]}, 更新 {stats["updated"]}, '
        f'跳过 {stats["skipped"]}'
    )
    return stats


def import_pet_forms(
    conn: sqlite3.Connection,
    csv_path: str,
    logger: logging.Logger,
    dry_run: bool = False,
    insert_new: bool = False,
    full_overwrite: bool = False,
) -> dict:
    """导入 pet_forms 表。

    用 (pokedex_no, pet_name, form_name) 三元组定位行，
    UPDATE 其他字段（三字段红线：绝不修改这三列）。
    找不到匹配行：默认跳过+警告；--insert-new 时 INSERT。
    """
    stats = {'updated': 0, 'inserted': 0, 'skipped': 0, 'not_found': 0, 'unchanged': 0}
    if not os.path.exists(csv_path):
        logger.warning(f'pet_forms.csv 不存在，跳过')
        return stats

    schema_ver, columns, rows = read_csv_header(csv_path)
    if not columns:
        logger.warning(f'pet_forms.csv 为空，跳过')
        return stats

    # 定位列索引
    try:
        idx_pokedex = columns.index('pokedex_no')
        idx_pet_name = columns.index('pet_name')
        idx_form_name = columns.index('form_name')
    except ValueError as e:
        logger.error(f'pet_forms.csv 缺少业务键列: {e}')
        return stats

    # 查询 pet_forms 表的 NOT NULL 字段及默认值
    # 用途：CSV 空值 → None → 对 NOT NULL 字段用默认值兜底，避免约束报错
    # 场景：CSV 导出时已有数据的字段可能被误清空，导入时不应把已有值覆盖为 NULL
    cur_schema = conn.cursor()
    cur_schema.execute("SELECT name, [notnull], dflt_value FROM pragma_table_info('pet_forms')")
    not_null_defaults = {}  # {col_name: default_value_str}
    for col_name, notnull, dflt in cur_schema.fetchall():
        if notnull == 1:
            # 默认值可能是 None（无默认值）或字符串（如 '' 或 '1'）
            # 对于 TEXT 字段，无默认值时用空字符串 ''
            not_null_defaults[col_name] = dflt if dflt is not None else ''
    cur_schema.close()
    logger.debug(f'pet_forms NOT NULL 字段: {list(not_null_defaults.keys())}')

    def _apply_not_null_default(col_name: str, sql_val):
        """对 NOT NULL 字段的 None 值用默认值兜底，避免约束报错。"""
        if sql_val is None and col_name in not_null_defaults:
            return not_null_defaults[col_name]
        return sql_val

    # 可更新列 = CSV 列 - 三字段红线 - id 主键
    update_cols = [
        c for c in columns
        if c not in PET_FORMS_PROTECTED_COLUMNS and c != 'id'
    ]
    if not update_cols:
        logger.warning('pet_forms.csv 无可更新列（仅含三字段红线 + id），跳过')
        return stats

    # 构建 UPDATE SQL（动态生成，确保红线字段不出现在 SET 中）
    set_clause = ', '.join([f'{c}=?' for c in update_cols])
    # form_name 是 nullable，匹配时需特殊处理 NULL
    # 在 CSV 中空字符串表示 NULL
    update_sql_with_form = (
        f'UPDATE pet_forms SET {set_clause} '
        f'WHERE pokedex_no=? AND pet_name=? AND form_name=?'
    )
    update_sql_null_form = (
        f'UPDATE pet_forms SET {set_clause} '
        f'WHERE pokedex_no=? AND pet_name=? AND form_name IS NULL'
    )

    # 预查询 SQL：用于查询当前行 update_cols 的现有值，跳过一致 UPDATE
    # 设计意图：避免对 CSV 值与数据库现有值完全一致的行执行无谓 UPDATE，
    # 既减少写入又减少 WAL 日志膨胀。
    select_cols_sql = ', '.join([f'"{c}"' for c in update_cols])
    select_sql_with_form = (
        f'SELECT {select_cols_sql} FROM pet_forms '
        f'WHERE pokedex_no=? AND pet_name=? AND form_name=?'
    )
    select_sql_null_form = (
        f'SELECT {select_cols_sql} FROM pet_forms '
        f'WHERE pokedex_no=? AND pet_name=? AND form_name IS NULL'
    )

    # 构建 INSERT SQL（--insert-new 模式）
    # 排除 id（让数据库自增分配）
    insert_cols = [c for c in columns if c != 'id']
    insert_placeholders = ', '.join(['?'] * len(insert_cols))
    insert_sql = (
        f'INSERT INTO pet_forms ({", ".join(insert_cols)}) '
        f'VALUES ({insert_placeholders})'
    )

    cur = conn.cursor()
    for row in rows:
        try:
            pokedex_no = row[idx_pokedex]
            pet_name = row[idx_pet_name]
            form_name_raw = row[idx_form_name] if idx_form_name < len(row) else ''

            if not pokedex_no or not pet_name:
                logger.warning(f'  跳过：业务键不完整 (pokedex_no={pokedex_no}, pet_name={pet_name})')
                stats['skipped'] += 1
                continue

            # 构建更新参数（原始值，None 表示 CSV 空值）
            # 边界保护：CSV 行列数可能少于表头列数（短行），缺失列视为空字符串
            update_params = [
                csv_value_to_sql(row[columns.index(c)] if columns.index(c) < len(row) else '')
                for c in update_cols
            ]

            # 选择 SQL（form_name NULL 处理）
            if form_name_raw == '':
                select_sql = select_sql_null_form
                update_sql = update_sql_null_form
                where_params = [pokedex_no, pet_name]
            else:
                select_sql = select_sql_with_form
                update_sql = update_sql_with_form
                where_params = [pokedex_no, pet_name, form_name_raw]

            # 查询当前行 update_cols 的现有值，用于跳过一致 UPDATE
            cur.execute(select_sql, where_params)
            existing_row = cur.fetchone()

            if existing_row is not None:
                # 逐列比较，全一致则跳过 UPDATE（避免无谓写入）
                # 比较策略：数据库值与 CSV 值统一转字符串比较
                # 数据库 None ↔ CSV 空字符串（csv_value_to_sql 将 "" 转为 None）
                #
                # CSV 空值处理（两种模式）：
                # - 默认模式：CSV 空值视为一致，不覆盖已有值（用数据库现有值替代 update_params）
                # - --full-overwrite 模式：CSV 空值也覆盖（设为 NULL），CSV 作为权威数据源
                all_match = True
                for i, _c in enumerate(update_cols):
                    db_val = existing_row[i]
                    csv_val = update_params[i]
                    if csv_val is None and not full_overwrite:
                        # 默认模式：CSV 空值不覆盖，用数据库现有值替代
                        update_params[i] = db_val
                        continue
                    # --full-overwrite 模式：CSV 空值也参与比较和覆盖
                    db_str = '' if db_val is None else str(db_val)
                    csv_str = '' if csv_val is None else str(csv_val)
                    if db_str != csv_str:
                        all_match = False
                        break
                if all_match:
                    stats['unchanged'] += 1
                    continue

            if dry_run:
                # dry-run：行存在且有差异 → updated；不存在 → not_found
                if existing_row is not None:
                    stats['updated'] += 1
                else:
                    stats['not_found'] += 1
                    if insert_new:
                        stats['inserted'] += 1
                        stats['not_found'] -= 1
                continue

            if existing_row is not None:
                # 行存在且有差异，执行 UPDATE
                # --full-overwrite 模式下，NOT NULL 字段的空值用默认值兜底
                # 避免违反 NOT NULL 约束（如 description 字段）
                if full_overwrite:
                    for i, c in enumerate(update_cols):
                        if update_params[i] is None:
                            update_params[i] = _apply_not_null_default(c, None)
                cur.execute(update_sql, update_params + where_params)
                stats['updated'] += 1
            else:
                # 未匹配到行
                stats['not_found'] += 1
                if insert_new:
                    # 插入新行（排除 id，让数据库分配）
                    # 边界保护：CSV 行列数可能少于表头列数（短行），缺失列视为空字符串
                    # NOT NULL 兜底：空值 → None → 对 NOT NULL 字段用默认值替代，避免约束报错
                    insert_params = [
                        _apply_not_null_default(
                            c,
                            csv_value_to_sql(row[columns.index(c)] if columns.index(c) < len(row) else '')
                        )
                        for c in insert_cols
                    ]
                    cur.execute(insert_sql, insert_params)
                    stats['inserted'] += 1
                    stats['not_found'] -= 1
                    logger.info(f'  新增精灵: pokedex_no={pokedex_no}, pet_name={pet_name}, form_name={form_name_raw or "NULL"}')
                else:
                    logger.warning(f'  未匹配到行（默认跳过，--insert-new 可新增）: '
                                   f'pokedex_no={pokedex_no}, pet_name={pet_name}, form_name={form_name_raw or "NULL"}')
        except sqlite3.Error as e:
            logger.error(f'pet_forms 行导入失败 (pokedex_no={row[idx_pokedex] if idx_pokedex < len(row) else "?"}): {e}')
            stats['skipped'] += 1

    logger.info(
        f'  pet_forms: 更新 {stats["updated"]}, 新增 {stats["inserted"]}, '
        f'一致跳过 {stats["unchanged"]}, 未匹配 {stats["not_found"]}, 跳过 {stats["skipped"]}'
    )
    return stats


def import_pet_form_skills(
    conn: sqlite3.Connection,
    csv_path: str,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """导入 pet_form_skills 表（全量替换模式）。

    无自然业务键，采用"DELETE + INSERT"全量替换：
    1. 删除表中所有现有行
    2. 从 CSV INSERT 所有行（排除 id，让数据库重新分配）

    这是最安全的方式：避免 id 冲突，且 pet_form_skills.id 没有被其他表引用。
    """
    stats = {'deleted': 0, 'inserted': 0, 'skipped': 0}
    if not os.path.exists(csv_path):
        logger.warning(f'pet_form_skills.csv 不存在，跳过')
        return stats

    schema_ver, columns, rows = read_csv_header(csv_path)
    if not columns:
        logger.warning(f'pet_form_skills.csv 为空，跳过')
        return stats

    # 排除 id（让数据库重新分配，避免 id 冲突）
    insert_cols = [c for c in columns if c != 'id']
    insert_placeholders = ', '.join(['?'] * len(insert_cols))
    insert_sql = (
        f'INSERT INTO pet_form_skills ({", ".join(insert_cols)}) '
        f'VALUES ({insert_placeholders})'
    )

    cur = conn.cursor()
    if dry_run:
        # dry-run 时统计但不执行
        cur.execute('SELECT COUNT(*) FROM pet_form_skills')
        stats['deleted'] = cur.fetchone()[0]
        stats['inserted'] = len(rows)
        logger.info(f'  pet_form_skills: 将删除 {stats["deleted"]} 行, 插入 {stats["inserted"]} 行')
        return stats

    # 1. 删除所有现有行
    cur.execute('DELETE FROM pet_form_skills')
    stats['deleted'] = cur.rowcount

    # 2. 从 CSV INSERT
    for row in rows:
        try:
            params = [csv_value_to_sql(row[columns.index(c)]) for c in insert_cols]
            cur.execute(insert_sql, params)
            stats['inserted'] += 1
        except sqlite3.Error as e:
            logger.error(f'pet_form_skills 行插入失败: {e}')
            stats['skipped'] += 1

    logger.info(f'  pet_form_skills: 删除 {stats["deleted"]}, 插入 {stats["inserted"]}, 跳过 {stats["skipped"]}')
    return stats


def import_id_map(
    conn: sqlite3.Connection,
    csv_path: str,
    table: str,
    pk_col: str,
    value_col: str,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """导入 ID 映射表（game_skill_id_maps / game_pet_id_maps）。

    用主键 UPSERT：INSERT ON CONFLICT(pk) DO UPDATE SET value_col=excluded.value_col
    """
    stats = {'inserted': 0, 'updated': 0, 'skipped': 0}
    table_display = table  # 用于日志
    if not os.path.exists(csv_path):
        logger.warning(f'{table_display}.csv 不存在，跳过')
        return stats

    schema_ver, columns, rows = read_csv_header(csv_path)
    if not columns:
        logger.warning(f'{table_display}.csv 为空，跳过')
        return stats

    try:
        idx_pk = columns.index(pk_col)
        idx_value = columns.index(value_col)
    except ValueError as e:
        logger.error(f'{table_display}.csv 缺少列: {e}')
        return stats

    sql = (
        f'INSERT INTO {table} ({pk_col}, {value_col}) VALUES (?, ?) '
        f'ON CONFLICT({pk_col}) DO UPDATE SET {value_col}=excluded.{value_col}'
    )

    cur = conn.cursor()
    for row in rows:
        try:
            pk_val = row[idx_pk]
            value_val = row[idx_value]
            if not pk_val:
                stats['skipped'] += 1
                continue
            pk_sql = int(pk_val) if pk_val else None
            value_sql = int(value_val) if value_val else None
            if dry_run:
                stats['updated'] += 1
                continue
            cur.execute(sql, [pk_sql, value_sql])
            stats['updated'] += 1
        except (sqlite3.Error, ValueError) as e:
            logger.error(f'{table_display} 行导入失败 (pk={row[idx_pk] if idx_pk < len(row) else "?"}): {e}')
            stats['skipped'] += 1

    logger.info(f'  {table_display}: 更新 {stats["updated"]}, 跳过 {stats["skipped"]}')
    return stats


def import_term_glossaries(
    conn: sqlite3.Connection,
    csv_path: str,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """导入 term_glossaries 表（v45 统一术语解释表）。

    用 uid (PRIMARY KEY) 作为业务键，INSERT ON CONFLICT DO UPDATE。
    uid 是主键，不更新；其他列都可 UPDATE。

    v45 变更（用户确认 2026-07-25）：
    - 原 desc_id 业务键改为 uid（TEXT 主键）
    - 新增 source 字段区分来源（official/custom）
    - related_desc_ids 改为 related_uids（String 列表）
    - 官方术语 uid 规则：'desc_'+desc_id（如 'desc_1001'）

    列：uid, term, description, category, source, official_desc_id,
        alias, icon_path, related_uids, created_at, updated_at
    - uid：业务键（PRIMARY KEY）
    - 其他列：可更新
    """
    stats = {'inserted': 0, 'updated': 0, 'skipped': 0, 'unchanged': 0}
    if not os.path.exists(csv_path):
        logger.warning('term_glossary.csv 不存在，跳过')
        return stats

    schema_ver, columns, rows = read_csv_header(csv_path)
    if not columns:
        logger.warning('term_glossary.csv 为空，跳过')
        return stats

    # 定位列索引
    try:
        idx_uid = columns.index('uid')
    except ValueError:
        logger.error('term_glossary.csv 缺少 uid 列，无法导入')
        return stats

    # uid 是业务键（主键）不更新，其他列都可 UPDATE
    update_cols = [c for c in columns if c != 'uid']
    if not update_cols:
        logger.warning('term_glossary.csv 无可更新列，跳过')
        return stats

    # 构建 UPSERT SQL
    all_cols = ['uid'] + update_cols
    placeholders = ', '.join(['?'] * len(all_cols))
    update_clause = ', '.join([f'{c}=excluded.{c}' for c in update_cols])
    sql = (
        f'INSERT INTO term_glossaries ({", ".join(all_cols)}) VALUES ({placeholders}) '
        f'ON CONFLICT(uid) DO UPDATE SET {update_clause}'
    )

    # 预查询 SQL：用于区分新增/更新统计
    exists_check_sql = 'SELECT 1 FROM term_glossaries WHERE uid=?'

    cur = conn.cursor()
    for row in rows:
        try:
            uid_val = row[idx_uid]
            if not uid_val:
                stats['skipped'] += 1
                continue
            # 构建参数：uid + 其他列值
            params = [csv_value_to_sql(row[columns.index(c)]) for c in all_cols]
            # uid 保持字符串
            params[0] = uid_val

            # UPSERT 前预查询存在性，用于准确统计新增/更新
            cur.execute(exists_check_sql, (uid_val,))
            existed = cur.fetchone() is not None

            if dry_run:
                if existed:
                    stats['updated'] += 1
                else:
                    stats['inserted'] += 1
                continue

            cur.execute(sql, params)
            if existed:
                stats['updated'] += 1
            else:
                stats['inserted'] += 1
        except (sqlite3.Error, ValueError) as e:
            logger.error(
                f'term_glossaries 行导入失败 '
                f'(uid={row[idx_uid] if idx_uid < len(row) else "?"}): {e}'
            )
            stats['skipped'] += 1

    logger.info(
        f'  term_glossaries: 新增 {stats["inserted"]}, 更新 {stats["updated"]}, '
        f'跳过 {stats["skipped"]}'
    )
    return stats


# ── 主流程 ────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(
        description='从 CSV 导入图鉴/技能类数据（手动修改/恢复通道）'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--csv-dir', default=DEFAULT_CSV_DIR,
                        help=f'CSV 输入目录（默认 {DEFAULT_CSV_DIR}）')
    parser.add_argument('--dry-run', action='store_true',
                        help='预览模式：不实际写入数据库')
    parser.add_argument('--insert-new', action='store_true',
                        help='允许 pet_forms 新增未匹配的精灵行（默认跳过）')
    parser.add_argument('--full-overwrite', action='store_true',
                        help='CSV 完全覆盖数据库（空值也会覆盖为 NULL）。'
                             '适用于 CSV 作为权威数据源完全同步数据库的场景。'
                             '默认（不加此参数）：CSV 空值不覆盖已有值。')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    logger = logging.getLogger('import_csv_to_db')

    logger.info('=' * 60)
    logger.info(f'CSV 导入任务启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'CSV 目录: {args.csv_dir}')
    logger.info(f'dry-run: {args.dry_run}, insert-new: {args.insert_new}, full-overwrite: {args.full_overwrite}')
    logger.info('=' * 60)

    # 校验数据库
    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    # 校验 CSV 目录
    if not os.path.exists(args.csv_dir):
        logger.error(f'CSV 目录不存在: {args.csv_dir}')
        logger.error('请先运行 tools/export_db_to_csv.py 导出数据')
        sys.exit(1)

    # 校验 CSV schema 版本（与当前数据库 schemaVersion 比较）
    # CSV 首行注释含 schema_version=N，与 CURRENT_SCHEMA_VERSION 不一致时警告
    schema_mismatches = []
    for table in IMPORT_ORDER:
        csv_file = os.path.join(args.csv_dir, f'{table}.csv')
        if not os.path.exists(csv_file):
            continue
        try:
            sv, _, _ = read_csv_header(csv_file)
            if sv is not None and sv != CURRENT_SCHEMA_VERSION:
                schema_mismatches.append((table, sv))
                logger.warning(
                    f'⚠️ {table}.csv schema_version={sv}，'
                    f'当前数据库版本={CURRENT_SCHEMA_VERSION}，可能存在结构不兼容'
                )
        except Exception as e:
            logger.warning(f'读取 {table}.csv schema 版本失败: {e}')
    if schema_mismatches:
        logger.warning(
            f'共 {len(schema_mismatches)} 张表 schema 版本不匹配，'
            f'继续导入但可能出错。建议重新导出 CSV。'
        )

    # 强烈建议先备份（除非 dry-run）
    if not args.dry_run:
        logger.warning('-' * 60)
        logger.warning('⚠️  本脚本会修改数据库内容，建议先运行 backup_db.py 备份')
        logger.warning('   恢复方法：python tools/restore_db.py --latest')
        logger.warning('-' * 60)

    # 连接数据库
    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row

    try:
        # 单事务：所有表导入在同一个事务中，异常整体回滚
        conn.execute('BEGIN')
        try:
            logger.info('-' * 40)
            logger.info(f'按顺序导入 {len(IMPORT_ORDER)} 张表：')

            # 1. skills（用 name 作为业务键）
            logger.info('  [1/6] skills')
            import_skills(conn, os.path.join(args.csv_dir, 'skills.csv'),
                          logger, args.dry_run)

            # 2. pet_forms（用三元组定位，三字段红线）
            logger.info('  [2/6] pet_forms')
            import_pet_forms(conn, os.path.join(args.csv_dir, 'pet_forms.csv'),
                             logger, args.dry_run, args.insert_new, args.full_overwrite)

            # 3. pet_form_skills（全量替换）
            logger.info('  [3/6] pet_form_skills')
            import_pet_form_skills(conn, os.path.join(args.csv_dir, 'pet_form_skills.csv'),
                                   logger, args.dry_run)

            # 4. game_skill_id_maps
            logger.info('  [4/6] game_skill_id_maps')
            import_id_map(conn, os.path.join(args.csv_dir, 'game_skill_id_map.csv'),
                          'game_skill_id_maps', 'game_skill_id', 'local_skill_id',
                          logger, args.dry_run)

            # 5. game_pet_id_maps
            logger.info('  [5/6] game_pet_id_maps')
            import_id_map(conn, os.path.join(args.csv_dir, 'game_pet_id_map.csv'),
                          'game_pet_id_maps', 'game_base_conf_id', 'local_pet_form_id',
                          logger, args.dry_run)

            # 6. term_glossaries（用 desc_id 作为业务键）
            logger.info('  [6/6] term_glossaries')
            import_term_glossaries(conn, os.path.join(args.csv_dir, 'term_glossary.csv'),
                                 logger, args.dry_run)

            if args.dry_run:
                conn.execute('ROLLBACK')
                logger.info('-' * 40)
                logger.info('[DRY-RUN] 已回滚，数据库未实际修改')
            else:
                conn.execute('COMMIT')
                logger.info('-' * 40)
                logger.info('✓ 全部导入完成，已提交事务')
        except Exception as e:
            conn.execute('ROLLBACK')
            logger.error('-' * 40)
            logger.error(f'✗ 导入失败，已回滚: {e}')
            raise
    finally:
        conn.close()

    logger.info('=' * 60)


if __name__ == '__main__':
    main()
