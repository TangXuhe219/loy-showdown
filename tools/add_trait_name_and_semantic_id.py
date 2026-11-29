#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
add_trait_name_and_semantic_id.py

为 pet_forms 表完成两项变更（单事务保护，异常自动回滚）：

1. 在 trait_uid 列右侧新增 trait_name 物理列（重建表以控制列顺序）
   - SQLite 不支持 ALTER TABLE ... ADD COLUMN ... AFTER ...，
     故采用官方推荐的"新建-复制-删除-改名-重建索引"流程。
   - trait_name 作为冗余快照列：便于在 GUI 直接查看特性名（无需 JOIN），
     并供 data_validator.py 交叉校验快照是否与 traits 表一致。
     这是对 v37 范式化的"受控冗余"——单一真实来源仍是 traits.trait_name，
     本列仅为人工核查与脚本比对的快照，不应被业务逻辑直接依赖。

2. 生成 semantic_form_id
   - 格式：{pokedex_no}_{拼音(pet_name)}_{form_name拼音 或 "null"}
   - pet_name / form_name 均通过 pypinyin 转为不带声调的小写拼音，
     规则与 bwiki_common.normalize_pinyin 完全一致（保证与资源文件命名统一，
     如 JL_yajiji_pengsongdeyangzi.png）。
   - form_name 为空时写文字 "null"，非空时写拼音。

用法：
    python tools/add_trait_name_and_semantic_id.py [--db PATH]

日志规范（遵循项目「日志即事实」规则）：
    DEBUG  入参/出参/示例
    INFO   主流程节点（#MAIN_SUCCESS）
    WARN   业务容错（#BIZ_EXCEPTION，如孤儿 trait_uid）
    ERROR  系统异常（#SYS_ERROR）/ 回滚（#ROLLBACK）
"""

import argparse
import logging
import os
import shutil
import sqlite3
import sys
import time
from datetime import datetime


# ══════════════════════════════════════════════════════════════
# 拼音转换（复用自 bwiki_common.normalize_pinyin，内联以避免
# 传递依赖 requests/beautifulsoup4 等 HTTP 抓取库，保持 DB 迁移脚本低耦合）
# ══════════════════════════════════════════════════════════════
def normalize_pinyin(text: str) -> str:
    """将中文文本转换为不带声调的小写拼音（无分隔符）。

    复用来源：tools/bwiki_common.py:normalize_pinyin
    规则与资源文件命名（JL_xxx.png）完全一致。
    依赖：pip install pypinyin
    """
    try:
        from pypinyin import lazy_pinyin, Style
        parts = lazy_pinyin(text, style=Style.NORMAL)
        return ''.join(parts).lower()
    except ImportError:
        # pypinyin 未安装时回退：移除非法字符并转小写（无法正确处理中文）
        import re
        cleaned = re.sub(r'[<>:"/\\|?*\s]', '', text)
        return cleaned.lower()


# ══════════════════════════════════════════════════════════════
# 表定义
# ══════════════════════════════════════════════════════════════

# 重建后的 pet_forms 完整 DDL：
# 与原表一致，仅在 trait_uid 右侧插入 trait_name TEXT NULL。
# 注意：未加 FOREIGN KEY(trait_uid) REFERENCES traits(trait_uid)——
# 当前存在 4 行孤儿数据（trait_uid 不在 traits 表），加 FK 会失败。
# 待孤儿数据修复后，可另行迁移加 FK。
PET_FORMS_NEW_DDL = """
CREATE TABLE "pet_forms_new" (
    "packet_form_id" INTEGER NULL,
    "form_uid" TEXT NOT NULL UNIQUE,
    "semantic_form_id" TEXT NULL,
    "obtainable" INTEGER NOT NULL DEFAULT 1,
    "pokedex_no" INTEGER NOT NULL,
    "form_type" TEXT NOT NULL DEFAULT 'default',
    "pet_name" TEXT NOT NULL,
    "form_name" TEXT NOT NULL DEFAULT '',
    "primary_type" TEXT NOT NULL,
    "secondary_type" TEXT NULL,
    "family_id" TEXT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "evolution_stage" INTEGER NULL,
    "evolves_from_uid" TEXT NULL,
    "hp" INTEGER NOT NULL,
    "attack" INTEGER NOT NULL,
    "magic_attack" INTEGER NOT NULL,
    "defense" INTEGER NOT NULL,
    "magic_defense" INTEGER NOT NULL,
    "speed" INTEGER NOT NULL,
    "trait_uid" TEXT NULL,
    "trait_name" TEXT NULL,
    "has_shiny" INTEGER NOT NULL DEFAULT 0,
    "sprite_url" TEXT NULL,
    "shiny_sprite_url" TEXT NULL,
    "icon_url" TEXT NULL,
    "height_min" REAL NULL,
    "height_max" REAL NULL,
    "weight_min" REAL NULL,
    "weight_max" REAL NULL,
    "star_value" INTEGER NULL,
    "review_price" INTEGER NULL,
    "stat_total" INTEGER NULL,
    "gender_ratio" TEXT NULL,
    "egg_group" TEXT NULL,
    "talent_list" TEXT NULL,
    "topic_list" TEXT NULL,
    "game_pet_id" INTEGER NULL,
    "game_form_id" INTEGER NULL,
    sprite_local_path TEXT,
    sprite_local_path_s TEXT,
    shiny_sprite_local_path TEXT,
    evolves_from_id INTEGER,
    distribution TEXT,
    PRIMARY KEY ("pokedex_no", "pet_name", "form_name")
)
"""

# 原 pet_forms 的列顺序（不含 trait_name），用于 INSERT...SELECT 复制。
# 共 43 列，与 PRAGMA table_info 一致。
OLD_COLUMNS = [
    'packet_form_id', 'form_uid', 'semantic_form_id', 'obtainable',
    'pokedex_no', 'form_type', 'pet_name', 'form_name',
    'primary_type', 'secondary_type', 'family_id', 'description',
    'evolution_stage', 'evolves_from_uid', 'hp', 'attack',
    'magic_attack', 'defense', 'magic_defense', 'speed',
    'trait_uid', 'has_shiny', 'sprite_url', 'shiny_sprite_url',
    'icon_url', 'height_min', 'height_max', 'weight_min', 'weight_max',
    'star_value', 'review_price', 'stat_total', 'gender_ratio',
    'egg_group', 'talent_list', 'topic_list', 'game_pet_id',
    'game_form_id', 'sprite_local_path', 'sprite_local_path_s',
    'shiny_sprite_local_path', 'evolves_from_id', 'distribution',
]

# 需在重建后恢复的索引（原 pet_forms 上的非自动索引）。
INDEXES = [
    'CREATE INDEX idx_pet_forms_form_uid ON pet_forms(form_uid)',
    'CREATE UNIQUE INDEX idx_pet_forms_packet_form_id ON pet_forms'
    '(packet_form_id) WHERE packet_form_id IS NOT NULL',
    'CREATE INDEX idx_pet_forms_pokedex_no ON pet_forms(pokedex_no)',
]


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════
def setup_logger() -> logging.Logger:
    logger = logging.getLogger('add_trait_name_and_semantic_id')
    logger.setLevel(logging.DEBUG)
    if not logger.handlers:
        ch = logging.StreamHandler(sys.stdout)
        ch.setLevel(logging.DEBUG)
        fmt = logging.Formatter(
            '%(asctime)s [%(levelname)s] %(message)s',
            datefmt='%Y-%m-%d %H:%M:%S',
        )
        ch.setFormatter(fmt)
        logger.addHandler(ch)
    return logger


# ══════════════════════════════════════════════════════════════
# 步骤 1：重建 pet_forms 表，在 trait_uid 右侧插入 trait_name 列
# ══════════════════════════════════════════════════════════════
def rebuild_pet_forms_with_trait_name(cur, logger):
    """重建 pet_forms 表，在 trait_uid 右侧插入 trait_name 列。

    流程：新建临时表 → 复制数据 → 删除旧表 → 改名 → 重建索引。
    返回复制的行数。
    """
    logger.info('步骤1：表重建开始（在 trait_uid 右侧插入 trait_name 列）')

    cur.execute(PET_FORMS_NEW_DDL)
    logger.debug('已创建 pet_forms_new 临时表（含 trait_name 列）')

    cols = ', '.join(OLD_COLUMNS)
    cur.execute(
        f'INSERT INTO pet_forms_new ({cols}) SELECT {cols} FROM pet_forms'
    )
    copied = cur.rowcount
    logger.info('复制 %d 行到新表（trait_name 暂为 NULL）', copied)

    cur.execute('DROP TABLE pet_forms')
    logger.debug('已删除旧 pet_forms 表')

    cur.execute('ALTER TABLE pet_forms_new RENAME TO pet_forms')
    logger.debug('已将 pet_forms_new 改名为 pet_forms')

    for idx_sql in INDEXES:
        cur.execute(idx_sql)
    logger.info('已重建 %d 个索引', len(INDEXES))

    logger.info('#MAIN_SUCCESS 步骤1完成：表重建 %d 行', copied)
    return copied


# ══════════════════════════════════════════════════════════════
# 步骤 2：从 traits 表 JOIN 填充 trait_name
# ══════════════════════════════════════════════════════════════
def fill_trait_name(cur, logger):
    """从 traits 表 JOIN 填充 pet_forms.trait_name（冗余快照）。

    返回 (已填充行数, 孤儿行数)。
    孤儿 = trait_uid 非空但不在 traits 表中（trait_name 为 NULL）。
    """
    logger.info('步骤2：从 traits 表 JOIN 填充 trait_name')
    cur.execute(
        'UPDATE pet_forms SET trait_name = ('
        '  SELECT t.trait_name FROM traits t '
        '  WHERE t.trait_uid = pet_forms.trait_uid)'
    )
    filled = cur.fetchone() if False else cur.rowcount

    # 统计孤儿（trait_uid 非空但 trait_name 为 NULL）
    cur.execute(
        'SELECT COUNT(*) FROM pet_forms '
        'WHERE trait_uid IS NOT NULL AND trait_uid <> "" '
        'AND (trait_name IS NULL OR trait_name = "")'
    )
    orphans = cur.fetchone()[0]

    if orphans > 0:
        logger.warning(
            '#BIZ_EXCEPTION 发现 %d 行孤儿数据：trait_uid 不在 traits 表中'
            '（trait_name 为 NULL），需后续修复', orphans,
        )
        cur.execute(
            'SELECT pokedex_no, pet_name, form_name, trait_uid FROM pet_forms '
            'WHERE trait_uid IS NOT NULL AND trait_uid <> "" '
            'AND (trait_name IS NULL OR trait_name = "")'
        )
        for row in cur.fetchall():
            logger.warning('  孤儿行: pokedex=%s name=%s form=%s uid=%s', *row)
    else:
        logger.info('#MAIN_SUCCESS trait_name 全部填充成功，无孤儿数据')

    logger.info('步骤2完成：trait_name 填充 %d 行，孤儿 %d 行', filled, orphans)
    return filled, orphans


# ══════════════════════════════════════════════════════════════
# 步骤 3：生成 semantic_form_id
# ══════════════════════════════════════════════════════════════
def generate_semantic_form_id(cur, logger):
    """生成 semantic_form_id。

    格式：{pokedex_no}_{拼音(pet_name)}_{form_name拼音 或 "null"}
    - pet_name 转拼音（normalize_pinyin，与资源命名一致）
    - form_name 非空则转拼音，为空则写字符串 "null"

    返回 (已更新行数, 重复组数)。
    """
    logger.info('步骤3：生成 semantic_form_id')
    cur.execute('SELECT pokedex_no, pet_name, form_name FROM pet_forms')
    rows = cur.fetchall()
    logger.debug('读取 %d 行待生成', len(rows))

    updated = 0
    samples = []
    seen = {}  # semantic_id -> 出现次数，用于唯一性检查
    for pokedex_no, pet_name, form_name in rows:
        pet_py = normalize_pinyin(pet_name)
        if form_name and form_name.strip():
            form_part = normalize_pinyin(form_name)
        else:
            form_part = 'null'
        sid = f'{pokedex_no}_{pet_py}_{form_part}'
        seen[sid] = seen.get(sid, 0) + 1
        cur.execute(
            'UPDATE pet_forms SET semantic_form_id = ? '
            'WHERE pokedex_no = ? AND pet_name = ? AND form_name = ?',
            (sid, pokedex_no, pet_name, form_name),
        )
        updated += 1
        if len(samples) < 12:
            samples.append((pokedex_no, pet_name, form_name, sid))

    # 唯一性检查
    duplicates = {k: v for k, v in seen.items() if v > 1}
    if duplicates:
        logger.warning(
            '#BIZ_EXCEPTION 发现 %d 个重复的 semantic_form_id', len(duplicates),
        )
        for sid, cnt in duplicates.items():
            logger.warning('  重复: %s (出现 %d 次)', sid, cnt)
    else:
        logger.info('#MAIN_SUCCESS semantic_form_id 全部唯一')

    logger.info('步骤3完成：semantic_form_id 生成 %d 行，重复 %d 组',
                updated, len(duplicates))
    for pno, pn, fn, sid in samples:
        logger.debug('  示例: pokedex=%s | pet=%s | form=%s -> %s',
                     pno, pn, fn, sid)
    return updated, len(duplicates)


# ══════════════════════════════════════════════════════════════
# 步骤 4：数据完整性校验
# ══════════════════════════════════════════════════════════════
def verify(cur, logger, expected_rows):
    """校验数据完整性，返回是否全部通过。"""
    logger.info('步骤4：数据完整性校验')
    ok = True

    # 行数
    cur.execute('SELECT COUNT(*) FROM pet_forms')
    actual = cur.fetchone()[0]
    if actual != expected_rows:
        logger.error('#SYS_ERROR 行数不符：期望 %d 实际 %d',
                     expected_rows, actual)
        ok = False
    else:
        logger.info('行数校验通过：%d 行', actual)

    # trait_name 填充率
    cur.execute(
        'SELECT COUNT(*) FROM pet_forms '
        'WHERE trait_name IS NOT NULL AND trait_name <> ""'
    )
    filled = cur.fetchone()[0]
    logger.info('trait_name 填充：%d/%d (%.1f%%)',
                filled, actual, 100.0 * filled / actual if actual else 0)

    # semantic_form_id 填充率 + 唯一性
    cur.execute(
        'SELECT COUNT(*) FROM pet_forms '
        'WHERE semantic_form_id IS NOT NULL AND semantic_form_id <> ""'
    )
    sid_filled = cur.fetchone()[0]
    cur.execute(
        'SELECT COUNT(*) FROM (SELECT semantic_form_id FROM pet_forms '
        'GROUP BY semantic_form_id HAVING COUNT(*) > 1)'
    )
    dup_groups = cur.fetchone()[0]
    logger.info('semantic_form_id 填充：%d/%d，重复组：%d',
                sid_filled, actual, dup_groups)
    if dup_groups > 0:
        ok = False

    # form_uid 非空（关键稳定标识）
    cur.execute(
        'SELECT COUNT(*) FROM pet_forms '
        'WHERE form_uid IS NULL OR form_uid = ""'
    )
    bad_uid = cur.fetchone()[0]
    if bad_uid > 0:
        logger.error('#SYS_ERROR %d 行 form_uid 为空', bad_uid)
        ok = False

    # 确认 trait_name 列已存在且位于 trait_uid 右侧
    cur.execute('PRAGMA table_info(pet_forms)')
    cols = [r[1] for r in cur.fetchall()]
    if 'trait_name' not in cols:
        logger.error('#SYS_ERROR trait_name 列不存在')
        ok = False
    elif cols.index('trait_name') != cols.index('trait_uid') + 1:
        logger.error(
            '#SYS_ERROR trait_name 未紧邻 trait_uid 右侧'
            '（trait_uid 位置=%d, trait_name 位置=%d）',
            cols.index('trait_uid'), cols.index('trait_name'),
        )
        ok = False
    else:
        logger.info('列位置校验通过：trait_name 紧邻 trait_uid 右侧')

    return ok


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════
def main():
    parser = argparse.ArgumentParser(
        description='为 pet_forms 表添加 trait_name 列并生成 semantic_form_id',
    )
    default_db = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        '.dev_data',
        'loy_showdown.sqlite',
    )
    parser.add_argument('--db', default=default_db, help='数据库路径')
    args = parser.parse_args()

    logger = setup_logger()
    t0 = time.time()
    logger.info('=' * 64)
    logger.info('任务开始：%s', datetime.now().isoformat())
    logger.info('数据库：%s', args.db)

    if not os.path.exists(args.db):
        logger.error('#SYS_ERROR 数据库不存在：%s', args.db)
        sys.exit(1)

    # 备份
    backup_path = args.db + '.bak_trait_semantic_20260722'
    logger.info('备份数据库 -> %s', backup_path)
    shutil.copy2(args.db, backup_path)
    logger.info('#MAIN_SUCCESS 备份完成')

    # isolation_level=None → 手动事务控制，DDL 与 DML 同处一个事务
    conn = sqlite3.connect(args.db)
    conn.isolation_level = None
    conn.execute('PRAGMA foreign_keys = OFF')  # 重建期间关闭 FK 检查
    cur = conn.cursor()

    try:
        # 预检：原始行数 + 确认 trait_name 列不存在
        cur.execute('SELECT COUNT(*) FROM pet_forms')
        original_count = cur.fetchone()[0]
        logger.info('原始 pet_forms 行数：%d', original_count)

        cur.execute('PRAGMA table_info(pet_forms)')
        cols = [r[1] for r in cur.fetchall()]
        if 'trait_name' in cols:
            logger.error('#SYS_ERROR pet_forms 已存在 trait_name 列，中止')
            sys.exit(1)
        logger.debug('预检通过：trait_name 列不存在，可安全添加')

        # 开启事务（DDL + DML 同事务，异常整体回滚）
        cur.execute('BEGIN')

        copied = rebuild_pet_forms_with_trait_name(cur, logger)
        filled, orphans = fill_trait_name(cur, logger)
        sid_updated, sid_dups = generate_semantic_form_id(cur, logger)
        ok = verify(cur, logger, original_count)

        if not ok:
            raise RuntimeError('数据完整性校验失败，回滚')

        cur.execute('COMMIT')
        logger.info('#MAIN_SUCCESS 事务提交成功')
    except Exception as e:
        cur.execute('ROLLBACK')
        logger.error('#ROLLBACK 事务回滚：%s', e)
        logger.error('数据库已恢复到操作前状态（备份：%s）', backup_path)
        raise
    finally:
        conn.close()

    elapsed = time.time() - t0
    logger.info('=' * 64)
    logger.info(
        '#MAIN_SUCCESS 全部完成：表重建 %d 行，trait_name 填充 %d 行'
        '（孤儿 %d），semantic_form_id 生成 %d 行（重复 %d 组），耗时 %.1fs',
        copied, filled, orphans, sid_updated, sid_dups, elapsed,
    )
    logger.info('备份文件：%s（确认无误后可删除）', backup_path)
    logger.info('提示：如需客户端识别，请运行 tools/sync_seed_to_runtime.ps1 同步主库到运行时库')


if __name__ == '__main__':
    main()
