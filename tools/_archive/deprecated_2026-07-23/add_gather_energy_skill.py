"""数据库迁移：为 skills 表增加 is_common 字段，并插入聚能通用技能记录。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
聚能是所有精灵通用的状态技能（0能耗，回复5能量）。
原先由 battle_session.dart 的 _kGatherEnergySkill 常量硬编码注入。
为统一管理图标和数据包导出，改为入库处理。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
迁移内容
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1. ALTER TABLE skills ADD COLUMN is_common INTEGER DEFAULT 0
   - 标记"通用技能"（所有精灵共享，非某个精灵学习）
   - 0 = 普通技能（默认），1 = 通用技能
   - 便于后续扩展其他通用技能
2. INSERT 聚能记录（is_common=1）
   - 若已存在同名记录则跳过

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全规范
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- 单事务执行（BEGIN/COMMIT），异常 ROLLBACK
- 不修改 pet_forms 表的 pokedex_no/pet_name/form_name
- 日志记录关键节点

用法：
    python tools/add_gather_energy_skill.py [--db DB_PATH]
"""
import argparse
import logging
import os
import sqlite3
import sys
from datetime import datetime

# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    'loy_showdown.sqlite',
)

LOG_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), 'add_gather_energy_skill.log'
)


def setup_logger() -> logging.Logger:
    """配置日志：同时输出到文件和控制台。"""
    logger = logging.getLogger('add_gather_energy')
    logger.setLevel(logging.DEBUG)
    logger.handlers.clear()

    fmt = logging.Formatter(
        '%(asctime)s [%(levelname)s] %(message)s', '%H:%M:%S'
    )

    fh = logging.FileHandler(LOG_PATH, encoding='utf-8')
    fh.setFormatter(fmt)
    logger.addHandler(fh)

    sh = logging.StreamHandler(sys.stdout)
    sh.setFormatter(fmt)
    logger.addHandler(sh)

    return logger


def check_column_exists(cur: sqlite3.Cursor, column: str) -> bool:
    """检查 skills 表是否已有指定列。"""
    cur.execute('PRAGMA table_info(skills)')
    columns = [row[1] for row in cur.fetchall()]
    return column in columns


def check_skill_exists(cur: sqlite3.Cursor, name: str) -> bool:
    """检查指定名称的技能是否已存在。"""
    cur.execute('SELECT id FROM skills WHERE name = ?', (name,))
    return cur.fetchone() is not None


def migrate(db_path: str, logger: logging.Logger) -> None:
    """执行迁移：增加 is_common 字段 + 插入聚能记录。"""
    start_time = datetime.now()
    logger.info('=' * 60)
    logger.info('开始迁移：添加 is_common 字段 + 聚能技能入库')
    logger.info(f'数据库: {db_path}')
    logger.info(f'开始时间: {start_time.strftime("%Y-%m-%d %H:%M:%S")}')
    logger.info('=' * 60)

    if not os.path.exists(db_path):
        logger.error(f'数据库文件不存在: {db_path}')
        sys.exit(1)

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    try:
        cur.execute('BEGIN')

        # ── 1. 增加 is_common 字段（若不存在）──
        if check_column_exists(cur, 'is_common'):
            logger.info('字段 is_common 已存在，跳过 ALTER TABLE')
        else:
            logger.info('添加字段 is_common INTEGER DEFAULT 0 ...')
            cur.execute(
                'ALTER TABLE skills ADD COLUMN is_common INTEGER DEFAULT 0'
            )
            logger.info('字段 is_common 添加成功')

        # ── 2. 插入聚能记录（若不存在）──
        if check_skill_exists(cur, '聚能'):
            logger.info('技能"聚能"已存在，跳过 INSERT')
        else:
            logger.info('插入聚能技能记录 ...')
            # 聚能属性数据与引擎 _applyNonAttackSkillEffects 中聚能分支一致：
            # - 0 能耗（cost_base: 0）
            # - 状态技能（category: 'status'）
            # - 普通属性（type: 'normal'）
            # - 0 威力（power_type: null，状态技能不造伤害）
            # - 效果：回复 5 点能量（引擎执行 attacker.gainEnergy(5)）
            # - is_common=1 标记为通用技能
            cur.execute('''
                INSERT INTO skills (
                    name, type, category, usage,
                    cost_base, cost_turn_reduction,
                    power_type, power_value, power_description,
                    defense_damage_reduction,
                    counter_type, counter_damage_multiplier,
                    counter_power_bonus, counter_hit_multiplier, counter_hit_override,
                    max_hits, priority, description,
                    icon_url, icon_local_path, game_skill_id,
                    transmission, is_combo, is_interrupt, is_charge_skill,
                    has_effects, has_burst, is_common
                ) VALUES (
                    '聚能', 'normal', 'status', 'active',
                    0, 0,
                    NULL, NULL, NULL,
                    0.0,
                    'none', 1.0,
                    0, 1.0, NULL,
                    NULL, 0, '回复5点能量',
                    NULL, NULL, NULL,
                    0, 0, 0, 0,
                    1, 0, 1
                )
            ''')
            logger.info(f'聚能技能插入成功，id={cur.lastrowid}')

        conn.commit()
        logger.info('事务提交成功')

        # ── 3. 验证结果 ──
        cur.execute(
            'SELECT id, name, type, category, cost_base, is_common '
            'FROM skills WHERE name = "聚能"'
        )
        row = cur.fetchone()
        if row:
            logger.info(
                f'验证: id={row["id"]}, name={row["name"]}, '
                f'type={row["type"]}, category={row["category"]}, '
                f'cost_base={row["cost_base"]}, is_common={row["is_common"]}'
            )
        else:
            logger.error('验证失败：聚能记录未找到')

        cur.execute('SELECT COUNT(*) as cnt FROM skills WHERE is_common = 1')
        cnt = cur.fetchone()['cnt']
        logger.info(f'通用技能(is_common=1)总数: {cnt}')

    except Exception as e:
        conn.rollback()
        logger.error(f'迁移失败，已回滚: {e}')
        raise
    finally:
        conn.close()

    end_time = datetime.now()
    elapsed = (end_time - start_time).total_seconds()
    logger.info('=' * 60)
    logger.info(f'迁移完成，总耗时: {elapsed:.2f}s')
    logger.info('=' * 60)


def main() -> None:
    parser = argparse.ArgumentParser(
        description='添加 is_common 字段 + 聚能技能入库'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='数据库路径')
    args = parser.parse_args()

    logger = setup_logger()
    migrate(args.db, logger)


if __name__ == '__main__':
    main()
