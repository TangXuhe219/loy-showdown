"""导入 pet_forms.csv 到 loy_showdown SQLite 数据库。

重构后 schema（v5）：
- 删除 pets 表
- pet_forms 表扁平化，包含图鉴标识字段（pokedex_no/family_id/...，按形态存储）
- skills / pet_form_skills 表保留结构但清空数据
- bwiki_link 本阶段留空，由 fetch_bwiki_links.py 单独填充

用法：
    python tools/import_pet_forms.py [--db DB_PATH] [--csv CSV_PATH]

默认：
    DB  = 权威开发库 .dev_data/loy_showdown.sqlite
    CSV = tools/../temp_references/pet_forms.csv
"""
import argparse
import csv
import os
import sqlite3
import sys

# 文本规范化共享模块（2026-07-27 新增）：
# CSV 数据源可能存在零宽字符污染和拉丁罗马数字（与数据提取数据同源问题），
# 导入时统一规范化避免形成重复记录。详见 tools/text_normalizer.py 文档。
from text_normalizer import normalize_pet_name, normalize_text

DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)
DEFAULT_CSV = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    'temp_references', 'pet_forms.csv',
)

# ── Drift v5 schema DDL ──────────────────────────────────────
# 严格按 lib/data/database.dart 的表定义生成，标识符用双引号包裹（与 Drift 风格一致）。

DROP_SQL = [
    'DROP TABLE IF EXISTS "pet_form_skills"',
    'DROP TABLE IF EXISTS "pet_forms"',
    'DROP TABLE IF EXISTS "skills"',
    'DROP TABLE IF EXISTS "pets"',
    'DROP TABLE IF EXISTS "evolution_stages"',
]

CREATE_PET_FORMS = """
CREATE TABLE "pet_forms" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "obtainable" INTEGER NOT NULL DEFAULT 1,
  "is_used" INTEGER NOT NULL DEFAULT 1,
  "pokedex_no" INTEGER NOT NULL,
  "form_type" TEXT NOT NULL DEFAULT 'default',
  "pet_name" TEXT NOT NULL,
  "form_name" TEXT NULL,
  "primary_type" TEXT NOT NULL,
  "secondary_type" TEXT NULL,
  "family_id" TEXT NULL,
  "pet_type" TEXT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "evolution_stage" INTEGER NULL,
  "evolves_from_id" INTEGER NULL,
  "evolve_level" TEXT NULL,
  "evolve_condition" TEXT NULL,
  "hp" INTEGER NOT NULL,
  "attack" INTEGER NOT NULL,
  "magic_attack" INTEGER NOT NULL,
  "defense" INTEGER NOT NULL,
  "magic_defense" INTEGER NOT NULL,
  "speed" INTEGER NOT NULL,
  "trait_name" TEXT NULL,
  "trait_description" TEXT NULL,
  "has_shiny" INTEGER NOT NULL DEFAULT 0,
  "sprite_url" TEXT NULL,
  "shiny_sprite_url" TEXT NULL,
  "icon_url" TEXT NULL,
  "bwiki_link" TEXT NULL,
  "height_min" REAL NULL,
  "height_max" REAL NULL,
  "weight_min" REAL NULL,
  "weight_max" REAL NULL
)
"""

CREATE_SKILLS = """
CREATE TABLE "skills" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "name" TEXT NOT NULL UNIQUE,
  "type" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "usage" TEXT NOT NULL DEFAULT 'active',
  "cost_base" INTEGER NOT NULL,
  "cost_turn_reduction" INTEGER NOT NULL DEFAULT 0,
  "power_type" TEXT NULL,
  "power_value" INTEGER NULL,
  "power_description" TEXT NULL,
  "defense_damage_reduction" REAL NOT NULL DEFAULT 0.0,
  "counter_type" TEXT NOT NULL DEFAULT 'none',
  "counter_damage_multiplier" REAL NOT NULL DEFAULT 1.0,
  "counter_power_bonus" INTEGER NOT NULL DEFAULT 0,
  "counter_hit_multiplier" REAL NOT NULL DEFAULT 1.0,
  "counter_hit_override" INTEGER NULL,
  "max_hits" INTEGER NULL,
  "priority" INTEGER NOT NULL DEFAULT 0,
  "description" TEXT NOT NULL DEFAULT '',
  "has_effects" INTEGER NOT NULL DEFAULT 0,
  "transmission" INTEGER NOT NULL DEFAULT 0,
  "has_burst" INTEGER NOT NULL DEFAULT 0,
  "is_combo" INTEGER NOT NULL DEFAULT 0,
  "is_interrupt" INTEGER NOT NULL DEFAULT 0,
  "is_charge_skill" INTEGER NOT NULL DEFAULT 0
)
"""

CREATE_PET_FORM_SKILLS = """
CREATE TABLE "pet_form_skills" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "pet_form_id" INTEGER NOT NULL REFERENCES "pet_forms" ("id"),
  "skill_id" INTEGER NOT NULL REFERENCES "skills" ("id"),
  "learn_method" TEXT NOT NULL,
  "learn_level" INTEGER NULL
)
"""

# CSV 列 → 数据库列映射（顺序与 INSERT 占位符一致）。
# 排除 id（自增）和 bwiki_link（本阶段留空）。
INSERT_COLUMNS = [
    'obtainable', 'is_used', 'pokedex_no', 'form_type',
    'pet_name', 'form_name', 'primary_type', 'secondary_type',
    'family_id', 'pet_type', 'description', 'evolution_stage',
    'evolves_from_id', 'evolve_level', 'evolve_condition',
    'hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed',
    'trait_name', 'trait_description', 'has_shiny',
    'sprite_url', 'shiny_sprite_url', 'icon_url',
]

# NOT NULL 整数列的默认值（CSV 为空时使用）。
INT_DEFAULTS = {
    'obtainable': 1,
    'is_used': 1,
    'has_shiny': 0,
    'hp': 0, 'attack': 0, 'magic_attack': 0,
    'defense': 0, 'magic_defense': 0, 'speed': 0,
}

# NOT NULL 文本列的默认值。
TEXT_DEFAULTS = {
    'form_type': 'default',
    'pet_name': '',
    'primary_type': '',
    'description': '',
}

# nullable 列（空值 → NULL）。
NULLABLE = {
    'form_name', 'secondary_type', 'family_id',
    'pet_type', 'evolution_stage', 'evolves_from_id', 'evolve_level',
    'evolve_condition', 'trait_name', 'trait_description',
    'sprite_url', 'shiny_sprite_url', 'icon_url',
}

# 整数列集合。
INT_COLUMNS = {
    'obtainable', 'is_used', 'pokedex_no',
    'evolution_stage', 'evolves_from_id',
    'hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed',
    'has_shiny',
}


def parse_value(col: str, raw: str):
    """CSV 原始字符串 → 数据库值。"""
    raw = (raw or '').strip()
    if col in NULLABLE and raw == '':
        return None
    if col in INT_COLUMNS:
        if raw == '':
            return INT_DEFAULTS.get(col, 0)
        try:
            return int(raw)
        except ValueError:
            return INT_DEFAULTS.get(col, 0)
    # 文本列
    if raw == '':
        return TEXT_DEFAULTS.get(col, '')
    # 文本规范化（2026-07-27 新增）：
    # CSV 数据源与数据提取数据同源，存在相同的字符污染问题：
    # - pet_name（身份标识字段）：去零宽字符 + 拉丁罗马数字转 Unicode
    #   避免如 '权杖-V' 与 '权杖-Ⅴ' 形成重复记录
    # - 其他文本列（form_name/description/trait_name 等）：仅去零宽字符
    #   描述性文本中的 V/X 可能是正常英文，不强制转罗马数字
    if col == 'pet_name':
        return normalize_pet_name(raw)
    return normalize_text(raw)


def detect_encoding(path: str) -> str:
    for enc in ('utf-8-sig', 'utf-8', 'gbk', 'gb18030'):
        try:
            with open(path, 'r', encoding=enc) as f:
                f.read()
            return enc
        except UnicodeDecodeError:
            continue
    raise RuntimeError(f'无法识别 CSV 编码: {path}')


def main():
    parser = argparse.ArgumentParser(description='导入 pet_forms.csv')
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 文件路径')
    parser.add_argument('--csv', default=DEFAULT_CSV, help='CSV 文件路径')
    args = parser.parse_args()

    if not os.path.exists(args.csv):
        print(f'错误：CSV 文件不存在: {args.csv}', file=sys.stderr)
        sys.exit(1)
    if not os.path.exists(args.db):
        # 数据库文件不存在，直接创建（目录可能需要先存在）
        os.makedirs(os.path.dirname(args.db), exist_ok=True)

    enc = detect_encoding(args.csv)
    print(f'CSV 编码: {enc}')
    print(f'数据库: {args.db}')

    # 读取 CSV
    with open(args.csv, 'r', encoding=enc, newline='') as f:
        reader = csv.DictReader(f)
        rows = list(reader)
        csv_cols = reader.fieldnames or []
    print(f'CSV 列: {csv_cols}')
    print(f'CSV 行数: {len(rows)}')

    # 校验必需列
    missing = [c for c in INSERT_COLUMNS if c not in csv_cols]
    if missing:
        print(f'错误：CSV 缺少列: {missing}', file=sys.stderr)
        sys.exit(1)

    # DDL 前文件级备份（DROP TABLE 是破坏性操作，失败时可用 restore_db.py 回滚）
    try:
        from backup_db import backup_db
        backup_db(args.db)
    except Exception as e:
        print(f'警告：数据库备份失败（不阻断导入）: {e}', file=sys.stderr)

    conn = sqlite3.connect(args.db)
    conn.isolation_level = None  # 手动事务模式：DDL+DML 在同一事务中原子执行
    cur = conn.cursor()
    try:
        # 开启显式事务，确保 DROP+CREATE+DELETE+INSERT 原子性：
        # 若 INSERT 阶段异常，ROLLBACK 可回滚 DDL，避免残留空表
        cur.execute('BEGIN')

        # 1. 重建 schema（DROP + CREATE），确保与 Drift v5 一致
        print('\n--- 重建 schema (v5) ---')
        for sql in DROP_SQL:
            cur.execute(sql)
        cur.execute(CREATE_PET_FORMS)
        cur.execute(CREATE_SKILLS)
        cur.execute(CREATE_PET_FORM_SKILLS)
        cur.execute('PRAGMA user_version = 19')
        print('已重建 pet_forms / skills / pet_form_skills 表，user_version=19')

        # 2. 清空数据（DELETE 确保干净起点）
        cur.execute('DELETE FROM pet_form_skills')
        cur.execute('DELETE FROM pet_forms')
        cur.execute('DELETE FROM skills')

        # 3. 插入 pet_forms（bwiki_link 留空）
        placeholders = ', '.join(['?'] * len(INSERT_COLUMNS))
        col_list = ', '.join(f'"{c}"' for c in INSERT_COLUMNS)
        insert_sql = f'INSERT INTO pet_forms ({col_list}) VALUES ({placeholders})'

        inserted = 0
        for row in rows:
            values = [parse_value(c, row.get(c, '')) for c in INSERT_COLUMNS]
            cur.execute(insert_sql, values)
            inserted += 1
        cur.execute('COMMIT')
        print(f'\n已插入 {inserted} 条 pet_forms 记录（bwiki_link 全部留空）')

        # 4. 统计（只读查询，事务已提交）
        print('\n--- 统计 ---')
        total = cur.execute('SELECT COUNT(*) FROM pet_forms').fetchone()[0]
        print(f'pet_forms 总行数: {total}')
        pokedex_count = cur.execute(
            'SELECT COUNT(DISTINCT pokedex_no) FROM pet_forms'
        ).fetchone()[0]
        print(f'不同图鉴编号数: {pokedex_count}')
        print('按 form_type 分类:')
        for ft, cnt in cur.execute(
            'SELECT form_type, COUNT(*) FROM pet_forms GROUP BY form_type ORDER BY form_type'
        ).fetchall():
            print(f'  {ft}: {cnt}')
        print('按 obtainable 分类:')
        for ob, cnt in cur.execute(
            'SELECT obtainable, COUNT(*) FROM pet_forms GROUP BY obtainable'
        ).fetchall():
            print(f'  obtainable={ob}: {cnt}')

        # 5. 待补 bwiki_link 列表
        pending = cur.execute(
            'SELECT pokedex_no, form_type, pet_name, form_name '
            'FROM pet_forms ORDER BY pokedex_no, form_type, pet_name'
        ).fetchall()
        print(f'\n待补 bwiki_link 的形态共 {len(pending)} 条（全部留空，待 fetch_bwiki_links.py 填充）')

        print('\n导入完成。')
    except Exception as e:
        # 异常时回滚整个事务（DDL+DML 一起回滚，避免残留空表）
        try:
            cur.execute('ROLLBACK')
        except sqlite3.Error:
            pass  # 事务可能已自动结束
        print(f'导入失败，已回滚事务: {e}', file=sys.stderr)
        raise
    finally:
        conn.close()


if __name__ == '__main__':
    main()