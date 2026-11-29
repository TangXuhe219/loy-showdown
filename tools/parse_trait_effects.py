#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""parse_trait_effects.py
解析多效果容器特性描述，拆分为 trait_effects 表条目。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
适用场景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

v50 schema 迁移已新建 trait_effects 表（存储拆分后的独立效果条目）。
本脚本读取所有 is_effect_container=1 的特性描述，按行/分号拆分为独立效果，
自动分类 effect_types，写入 trait_effects 表。

配套脚本：backfill_effect_container_traits.py（标记 is_effect_container=1）
执行顺序：先标记 → 再解析。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
描述结构示例（2026-09-15 起为 nrc 重建后的结构）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

"契约的形状"描述：
    以捕捉这只精灵时使用的咕噜球为准。               ← 引导句（无「：」，跳过）
    普通咕噜球：自身双攻、双防、速度+5%；             ← effect 0
    高级咕噜球：自身双攻、双防、速度+10%；            ← effect 1
    ...
    柔软咕噜球：随机获得1 种效果（可能效果：…）；      ← effect 12
    捕光球/织梦棱镜球：无效果；                      ← effect 13
    棱镜球：其他球种随机一种并且阉割一半效果。         ← effect 14（末行「。」）

"稀兽花宝"描述：
    按自身血脉查看入场效果。                         ← 引导句（无「：」，跳过）
    普通血脉：自身技能威力+40；                      ← effect 0
    草血脉：自身回复生命20%；                        ← effect 1
    ...
    幻血脉：对手星陨印记2层。                        ← effect 17（末行「。」）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
解析算法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. 按换行符分割为多行
2. 对每行：
   - 跳过空行
   - 跳过引导句（两种形态，均不入库）：
     a) 行末以"："或":"结尾（旧文案形态，如"根据捕捉所用的咕噜球，入场时获得不同效果："）
     b) 行内不含"："或":"（nrc 重建后的引导句形态，如"以捕捉这只精灵时使用的咕噜球为准。"）
   - 去掉行末"；"/";"/"。"/"." 等分隔符
   - 按"："或":"第一次出现分割为 (label, text)
     - 无"："时 label 为空字符串，text 为整行
     - label 剔除术语标记（`<desc_id=…>…</>`）后存纯文本，text 保留标记原文
3. 自动分类 effect_types（buff/debuff/mark/other，可多选）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
effect_types 分类规则
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 'buff'：自身正面增益
  关键词："自身+"/"自身+"/"增加自身"/"提升自身"/"恢复"/"吸血"/
          "无效果"（无效果归 buff，便于反向查找命中"无效果"的术语）
- 'debuff'：敌方负面效果
  关键词："对手-"/"敌方-"/"降低对手"/"降低敌方"/"扣除对手"/"扣除敌方"/
          "对手获得"（带负面状态时）/ "敌方获得"（带负面状态时）
- 'mark'：印记效果
  关键词："星陨"/"引电"/"中毒"/"灼烧"/"冻结"/"冰冻"/"麻痹"/"睡眠"/
          "寄生"/"蓄力"/"萌化"/"暗涌"等印记术语
- 同时命中多个分类时全部记录（如"变幻球：增加自身30%双防，对手获得1层星陨"
  → ['buff', 'mark']）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 仅操作 trait_effects 表，红线字段（traits 表的 trait_name/description 等）不修改
- 幂等：每次执行先 DELETE 旧条目再 INSERT，可重复执行

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印解析结果，不写入 DB，不备份
    python tools/parse_trait_effects.py --dry-run

    # 正式执行：先备份再单事务写入
    python tools/parse_trait_effects.py

依赖：仅 Python 标准库 + backup_db 模块（同目录）
"""

import argparse
import json
import logging
import os
import sqlite3
import sys
from typing import List, Tuple

from apply_term_markers import MARKER_PATTERN
from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 印记关键词（用于 effect_types 分类）
# ══════════════════════════════════════════════════════════════

# 来自 term_glossaries 表中 display_group='mark' 的术语名词集合（手动维护）。
# 当效果文本包含这些关键词时，标记 effect_types 含 'mark'。
# 这些是游戏中常见的印记类术语，与 TermDisplayGroup.mark 对应。
MARK_KEYWORDS = [
    '星陨',
    '引电',
    '中毒',
    '灼烧',
    '冻结',
    '冰冻',
    '麻痹',
    '睡眠',
    '寄生',
    '蓄力',
    '萌化',
    '暗涌',
    '印记',
    '积蓄',
    '感电',
    '圣光',
    '腐化',
    '激流',
]

# 自身正面增益关键词
BUFF_KEYWORDS = [
    '自身+',
    '增加自身',
    '提升自身',
    '自身技能威力+',
    '自身技能威力提升',
    '恢复',
    '回复自身',
    '吸血',
    '攻防速+',
    '双防+',
    '双攻+',
    '速度+',
    '物攻+',
    '魔攻+',
    '物防+',
    '魔防+',
    '生命+',
    '能耗-',
    '连击数+',
    # 2026-09-15 nrc 重建后的新措辞：
    #   "草血脉：自身回复生命20%"（旧措辞为"草：回复自身20%生命"）
    '回复生命',
    #   "翼血脉：自身连击次数+3"（旧措辞为"翼：自身+3连击"）
    '连击次数+',
    '自动+',          # "机：自动+60%双防"（自身被动增益）
    '无效果',  # 无效果归 buff，便于反向查找命中"无效果"的术语
]

# 敌方负面效果关键词
DEBUFF_KEYWORDS = [
    # 2026-09-15 nrc 重建后新增通用词：nrc 新措辞把术语直接接在主语后
    # （如"对手<desc_id=1004>冻结</>1层"、"对手<desc_id=1001>中毒</>1层"），
    # 不再出现"对手-"/"对手获得"等旧连接词；凡出现"对手/敌方"即作用于对方，属减益。
    '对手',
    '敌方',
    '对手-',
    '敌方-',
    '降低对手',
    '降低敌方',
    '扣除对手',
    '扣除敌方',
    '扣除对面',       # "暗星球：扣除对面1点能量"（"对面"与"对手"同义）
    '对手获得',
    '敌方获得',
    '对手速度-',
    '对手物防',
    '对手魔防',
    '对手双攻',
    '对手双防',
    '对手连击',
    # 2026-09-15 nrc 重建后的新措辞：
    #   "幽血脉：对手能量-2" / "暗星球：对手能量-1，自身吸血30%"
    #   （旧措辞为"幽：扣除敌方2能量"/"暗星球：扣除对面1点能量"）
    '对手能量-',
    '物防降低',       # "淘沙球：物防降低40%"（隐含对对手的减益）
]


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（parse_trait_effects.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('parse_trait_effects')

    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        'parse_trait_effects.log',
    )
    try:
        fh = logging.FileHandler(log_file, encoding='utf-8')
        fh.setLevel(logging.DEBUG if verbose else logging.INFO)
        fh.setFormatter(logging.Formatter(log_fmt, datefmt=log_datefmt))
        logging.getLogger().addHandler(fh)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {log_file}: {e}，仅输出到控制台')

    return logger


# ══════════════════════════════════════════════════════════════
# 解析逻辑
# ══════════════════════════════════════════════════════════════

def parse_description(desc: str) -> List[Tuple[str, str, List[str]]]:
    """解析容器特性描述为独立效果条目列表。

    返回: [(effect_label, effect_text, effect_types), ...]
        - effect_label: 条目标签（如"普通球"/"电"/"变幻球"）
        - effect_text: 完整条目文本（含标签前缀，去末尾分号/句号）
        - effect_types: 效果类型列表（buff/debuff/mark/other 的子集）

    解析规则：
    1. 按换行符分割为多行
    2. 跳过空行
    3. 跳过引导句（行末以"："或":"结尾且无后续内容的行，作为引导句不入库）
    4. 去掉行末"；"/";"/"。"/"." 分隔符
    5. 按"："或":"第一次出现分割为 (label, text)
    6. 自动分类 effect_types
    """
    lines = desc.split('\n')
    entries: List[Tuple[str, str, List[str]]] = []

    for line in lines:
        line = line.strip()
        if not line:
            continue

        # 跳过引导句：行末以"："或":"结尾（如"根据捕捉所用的咕噜球，入场时获得不同效果："）
        # 引导句的特点：以"："结尾且没有标签:内容结构
        if line.endswith('：') or line.endswith(':'):
            continue

        # 跳过引导句（nrc 重建后的形态）：行内不含"："或":"，
        # 如"以捕捉这只精灵时使用的咕噜球为准。"/"按自身血脉查看入场效果。"
        # 这类行没有「标签：内容」结构，不是独立效果条目，不入库。
        if '：' not in line and ':' not in line:
            continue

        # 去掉行末分隔符（；; 。.）
        # 多次去除以应对"；。"等组合（理论上少见，防御性处理）
        line = line.rstrip('；;。.')

        if not line:
            continue

        # 按第一个"："或":"分割为 (label, text)
        label = ''
        text = line
        for sep in ['：', ':']:
            if sep in line:
                label, text = line.split(sep, 1)
                # effect_label 保持纯文本：剔除术语标记（<desc_id=…>…</>），
                # 标记仍完整保留在 effect_text 中。
                # 背景：label 被下游当作匹配键（Android findEffectForBall /
                # 稀兽花宝血脉匹配、Web petPosition），带标记会导致匹配失配；
                # 历史数据（术语标记注入前解析）的 label 亦为纯文本。
                label = MARKER_PATTERN.sub(r'\3', label).strip()
                text = text.strip()
                break

        # 自动分类 effect_types
        types = classify_effect(text)

        entries.append((label, line, types))

    return entries


def classify_effect(text: str) -> List[str]:
    """根据效果文本内容分类为 effect_types 列表。

    分类规则（多选）：
    - 'buff': 自身正面增益（BUFF_KEYWORDS 任一命中）
    - 'debuff': 敌方负面效果（DEBUFF_KEYWORDS 任一命中）
    - 'mark': 印记效果（MARK_KEYWORDS 任一命中）
    - 'other': 兜底分类（若上述三类都未命中）

    返回: effect_types 列表（不含 'other' 时返回非空列表）
    """
    types: List[str] = []

    # 检查 buff 关键词
    for kw in BUFF_KEYWORDS:
        if kw in text:
            types.append('buff')
            break

    # 检查 debuff 关键词
    for kw in DEBUFF_KEYWORDS:
        if kw in text:
            types.append('debuff')
            break

    # 检查 mark 关键词
    for kw in MARK_KEYWORDS:
        if kw in text:
            types.append('mark')
            break

    # 兜底：若三类都未命中，标记为 'other'
    if not types:
        types.append('other')

    return types


# ══════════════════════════════════════════════════════════════
# 数据库操作
# ══════════════════════════════════════════════════════════════

# SQL: 删除指定特性的所有效果条目（保证幂等）
DELETE_TRAIT_EFFECTS_SQL = '''
DELETE FROM trait_effects WHERE trait_uid = ?
'''

# SQL: 插入单条效果条目
INSERT_TRAIT_EFFECT_SQL = '''
INSERT INTO trait_effects
    (trait_uid, effect_index, effect_label, effect_text, effect_types)
VALUES (?, ?, ?, ?, ?)
'''


def parse_and_write_trait_effects(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """解析所有容器特性并写入 trait_effects 表。

    返回: 统计字典 {container_traits, total_effects, deleted, inserted,
                   by_trait: {trait_name: effect_count}}
    """
    stats = {
        'container_traits': 0,
        'total_effects': 0,
        'deleted': 0,
        'inserted': 0,
        'by_trait': {},
    }

    # 查询所有 is_effect_container=1 的特性
    cur = conn.execute(
        'SELECT trait_id, trait_uid, trait_name, description '
        'FROM traits WHERE is_effect_container = 1 '
        'ORDER BY trait_name'
    )
    container_traits = cur.fetchall()
    stats['container_traits'] = len(container_traits)

    if not container_traits:
        logger.warning(
            '⚠️ 没有找到 is_effect_container=1 的特性，'
            '请先运行 backfill_effect_container_traits.py'
        )
        return stats

    logger.info(f'找到 {len(container_traits)} 个容器特性，开始解析...')

    for tid, tuid, tname, desc in container_traits:
        # 解析描述为效果条目列表
        entries = parse_description(desc)
        stats['by_trait'][tname] = len(entries)
        stats['total_effects'] += len(entries)

        logger.info(
            f'  {tname} (trait_uid={tuid}): {len(entries)} 条效果'
        )
        if logger.isEnabledFor(logging.DEBUG):
            for i, (label, text, types) in enumerate(entries):
                logger.debug(
                    f'    [{i}] label="{label}" types={types} text="{text}"'
                )

        if dry_run:
            continue

        # 删除旧条目（保证幂等）
        cur = conn.execute(DELETE_TRAIT_EFFECTS_SQL, (tuid,))
        stats['deleted'] += cur.rowcount

        # 插入新条目
        for idx, (label, text, types) in enumerate(entries):
            types_json = json.dumps(types, ensure_ascii=False)
            conn.execute(
                INSERT_TRAIT_EFFECT_SQL,
                (tuid, idx, label, text, types_json),
            )
            stats['inserted'] += 1

    return stats


# ══════════════════════════════════════════════════════════════
# 验证统计
# ══════════════════════════════════════════════════════════════

def print_verification_stats(conn: sqlite3.Connection, logger: logging.Logger):
    """输出 trait_effects 表回填后的验证信息。"""
    logger.info('━' * 50)
    logger.info('trait_effects 表回填后验证统计')
    logger.info('━' * 50)

    # 总条目数
    cur = conn.execute('SELECT COUNT(*) FROM trait_effects')
    total = cur.fetchone()[0]
    logger.info(f'trait_effects 总条目数: {total}')

    if total == 0:
        return

    # 按特性分组统计
    cur = conn.execute(
        'SELECT t.trait_name, COUNT(te.id) as effect_count '
        'FROM traits t LEFT JOIN trait_effects te ON t.trait_uid = te.trait_uid '
        'WHERE t.is_effect_container = 1 '
        'GROUP BY t.trait_uid ORDER BY t.trait_name'
    )
    for tname, cnt in cur.fetchall():
        logger.info(f'  {tname}: {cnt} 条效果')

    # 按效果类型分布统计（一条效果可能多 type）
    cur = conn.execute('SELECT effect_types FROM trait_effects')
    type_counter: dict = {}
    for (types_json,) in cur.fetchall():
        try:
            types = json.loads(types_json) if types_json else []
        except json.JSONDecodeError:
            types = []
        for t in types:
            type_counter[t] = type_counter.get(t, 0) + 1
    logger.info(f'  效果类型分布:')
    for t in sorted(type_counter.keys()):
        logger.info(f'    {t}: {type_counter[t]} 条')


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='解析多效果容器特性描述，拆分为 trait_effects 表条目'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info('parse_trait_effects.py 启动')
    logger.info('=' * 60)
    logger.info(f'数据库: {args.db}')
    logger.info(f'DryRun 模式: {args.dry_run}')

    # 校验路径
    if not os.path.exists(args.db):
        logger.error(f'数据库文件不存在: {args.db}')
        sys.exit(1)

    # 备份（dry-run 跳过）
    if not args.dry_run:
        backup_path = backup_db(args.db, logger)
        if backup_path:
            logger.info(f'已备份数据库到: {backup_path}')
        else:
            logger.warning('备份失败，但继续执行')

    # 单事务执行
    conn = sqlite3.connect(args.db, isolation_level=None)
    try:
        # 检查 trait_effects 表是否存在（v50 迁移后应有）
        cur = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='trait_effects'"
        )
        if not cur.fetchone():
            logger.error(
                'trait_effects 表不存在，请先运行 v50 schema 迁移'
            )
            sys.exit(1)

        # 检查 traits 表的 is_effect_container 列是否存在
        cur = conn.execute('PRAGMA table_info(traits)')
        cols = [r[1] for r in cur.fetchall()]
        if 'is_effect_container' not in cols:
            logger.error(
                'traits 表缺少 is_effect_container 列，请先运行 v50 schema 迁移'
            )
            sys.exit(1)

        conn.execute('BEGIN')
        logger.info('── 开始解析容器特性并写入 trait_effects ──')
        stats = parse_and_write_trait_effects(conn, logger, args.dry_run)
        conn.execute('COMMIT')
        logger.info('✅ 解析事务已提交')

        # 验证统计（只读，事务已提交）
        if not args.dry_run:
            print_verification_stats(conn, logger)

        logger.info('')
        logger.info('解析完成。')
        logger.info(
            f'统计: 容器特性 {stats["container_traits"]} 个, '
            f'总效果条目 {stats["total_effects"]} 条, '
            f'删除旧条目 {stats["deleted"]} 行, '
            f'插入新条目 {stats["inserted"]} 行'
        )
        if stats['by_trait']:
            logger.info('各特性效果数:')
            for tname, cnt in stats['by_trait'].items():
                logger.info(f'  - {tname}: {cnt} 条')

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'解析失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
