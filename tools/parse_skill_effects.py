#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""parse_skill_effects.py
解析多效果容器技能描述，拆分为 skill_effects 表条目。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
适用场景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

v51 schema 迁移已新建 skill_effects 表（存储拆分后的独立效果条目）。
本脚本读取所有 is_effect_container=1 的技能描述，按行/分号拆分为独立效果，
自动分类 effect_types，写入 skill_effects 表。

与 parse_trait_effects.py 机制对称（v50→v51 横向扩展到技能）。
配套脚本：backfill_effect_container_skills.py（标记 is_effect_container=1）
执行顺序：先标记 → 再解析。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
描述结构示例
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

"折射"描述（283 字符）：
    造成魔伤，携带其他系别技能会给本技能带来不同效果。  ← 引导句 1（跳过，无冒号）
    本技能光属性不附加效果，据其他系别技能追加效果：    ← 引导句 2（跳过，以"："结尾）
    光系：30%魔攻；                                     ← effect 0
    水系：全技能减少1点能耗；                            ← effect 1
    电系：+20速度；                                      ← effect 2
    ...
    地系：速度-40，连击-2（对手）。                       ← effect 17

共 18 条系别追加效果（光/水/电/草/火/普通/幻/恶/冰/翼/武/虫/龙/幽/机械/萌/毒/地）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
与 parse_trait_effects.py 的差异
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. 引导句识别：
   - trait 描述引导句以"："结尾（如"根据自己的血脉，入场时获得不同效果："）
   - skill 描述可能有两种引导句：
     a) 以"。"结尾且不含"："（如"造成魔伤...不同效果。"）
     b) 以"："结尾（如"本技能光属性...追加效果："）
   - 本脚本同时跳过这两种引导句

2. effect_types 分类：
   - trait 用"自身+"/"对手-"等前缀关键词
   - skill 用"（对手）"作为敌方效果标识（如"4层灼烧（对手）"）
   - 本脚本使用 skill 专用的关键词列表 + 正则模式

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
effect_types 分类规则
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 'buff'：自身正面增益
  关键词："恢复"/"吸血"/"能耗"/"连击+"/"技能威力"
  正则："+N" 模式（如"+20速度"）/ "N%属性" 模式（如"30%魔攻"，无"-"前缀）
- 'debuff'：敌方负面效果
  关键词："（对手）"/"（敌方）"/"对手-"/"敌方-"
- 'mark'：印记效果
  关键词：与 parse_trait_effects.py 的 MARK_KEYWORDS 一致
  （星陨/引电/中毒/灼烧/冻结/冰冻/麻痹/睡眠/寄生/蓄力/萌化/暗涌等）
- 同时命中多个分类时全部记录（如"4层灼烧（对手）"
  → ['debuff', 'mark']）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 仅操作 skill_effects 表，红线字段（skills 表的 name/description 等）不修改
- 幂等：每次执行先 DELETE 旧条目再 INSERT，可重复执行

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印解析结果，不写入 DB，不备份
    python tools/parse_skill_effects.py --dry-run

    # 正式执行：先备份再单事务写入
    python tools/parse_skill_effects.py

依赖：仅 Python 标准库 + backup_db 模块（同目录）
"""

import argparse
import json
import logging
import os
import re
import sqlite3
import sys
from typing import List, Tuple

from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 印记关键词（与 parse_trait_effects.py 保持一致）
# ══════════════════════════════════════════════════════════════

# 来自 term_glossaries 表中 display_group='mark' 的术语名词集合（手动维护）。
# 当效果文本包含这些关键词时，标记 effect_types 含 'mark'。
# 与 parse_trait_effects.py 的 MARK_KEYWORDS 完全一致（跨表共享印记术语集）。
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

# 自身正面增益关键词（skill 专用，与 parse_trait_effects.py 的 BUFF_KEYWORDS 不同）
# trait 用"自身+"/"攻防速+"等前缀，skill 用更简洁的表达：
# - "恢复"/"吸血" 直接关键词
# - "能耗" 出现在"减少能耗"语境
# - "连击+" 出现在"连击+1"语境
# - "技能威力" 出现在"+10技能威力"语境
SKILL_BUFF_KEYWORDS = [
    '恢复',           # "恢复15%生命值"
    '吸血',           # "+30%吸血"
    '能耗',           # "全技能减少1点能耗"
    '连击+',          # "连击+1"（注意：不含'+'的"连击"不匹配，避免误判"连击-2"）
    '技能威力',       # "+10技能威力"
]

# 敌方负面效果关键词（skill 专用）
# skill 描述用"（对手）"标识敌方效果（与 trait 的"对手-"/"对手获得"前缀不同）
SKILL_DEBUFF_KEYWORDS = [
    '（对手）',       # "4层灼烧（对手）" / "-40%物防（对手）"（全角括号）
    '（敌方）',       # 同义（全角括号）
    '(对手)',         # 半角括号兼容
    '(敌方)',         # 半角括号兼容
    '对手-',          # trait 风格兼容
    '敌方-',          # trait 风格兼容
    '降低对手',       # trait 风格兼容
    '降低敌方',       # trait 风格兼容
]


# ══════════════════════════════════════════════════════════════
# 日志配置
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（parse_skill_effects.log）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('parse_skill_effects')

    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        'parse_skill_effects.log',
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
    """解析容器技能描述为独立效果条目列表。

    返回: [(effect_label, effect_text, effect_types), ...]
        - effect_label: 条目标签（如"光系"/"水系"/"电系"）
        - effect_text: 完整条目文本（含标签前缀，去末尾分号/句号）
        - effect_types: 效果类型列表（buff/debuff/mark/other 的子集）

    解析规则（与 parse_trait_effects.py 的差异）：
    1. 按换行符分割为多行
    2. 跳过空行
    3. 跳过引导句：
       a) 行末以"："或":"结尾（如"本技能光属性...追加效果："）
       b) 行内不含"："或":"（如"造成魔伤...不同效果。"——无标签结构）
       这两条规则联合覆盖折射描述中的两种引导句格式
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

        # 跳过引导句 a：行末以"："或":"结尾
        if line.endswith('：') or line.endswith(':'):
            continue

        # 跳过引导句 b：行内不含"："或":"（无标签:内容结构）
        # 折射的第一行"造成魔伤...不同效果。"不含冒号，是引导句
        if '：' not in line and ':' not in line:
            continue

        # 去掉行末分隔符（；; 。.）
        line = line.rstrip('；;。.')
        if not line:
            continue

        # 按第一个"："或":"分割为 (label, text)
        label = ''
        text = line
        for sep in ['：', ':']:
            if sep in line:
                label, text = line.split(sep, 1)
                label = label.strip()
                text = text.strip()
                break

        # 自动分类 effect_types
        types = classify_effect(text)

        entries.append((label, line, types))

    return entries


def classify_effect(text: str) -> List[str]:
    """根据效果文本内容分类为 effect_types 列表（skill 版本）。

    与 parse_trait_effects.py 的 classify_effect 不同之处：
    - skill 用 '（对手）' 标识敌方效果（如"4层灼烧（对手）"）
    - trait 用 '对手-'/'对手获得' 前缀标识敌方效果
    - skill 的 buff 模式更简洁："+N属性" / "N%属性" / "恢复" / "吸血" 等

    分类规则（多选）：
    - 'buff': 自身正面增益
      匹配：SKILL_BUFF_KEYWORDS 任一命中 / "+N" 正则 / "N%属性" 正则（无"-"前缀）
    - 'debuff': 敌方负面效果（SKILL_DEBUFF_KEYWORDS 任一命中）
    - 'mark': 印记效果（MARK_KEYWORDS 任一命中）
    - 'other': 兜底分类（若上述三类都未命中）

    返回: effect_types 列表（不含 'other' 时返回非空列表）
    """
    types: List[str] = []

    # 1. 检查 buff（自身正面增益）
    if _has_buff_pattern(text):
        types.append('buff')

    # 2. 检查 debuff（敌方负面效果）
    for kw in SKILL_DEBUFF_KEYWORDS:
        if kw in text:
            types.append('debuff')
            break

    # 3. 检查 mark（印记效果，可与 buff/debuff 共存）
    for kw in MARK_KEYWORDS:
        if kw in text:
            types.append('mark')
            break

    # 4. 兜底：若三类都未命中，标记为 'other'
    if not types:
        types.append('other')

    return types


def _has_buff_pattern(text: str) -> bool:
    """检查文本是否含自身正面增益模式。

    匹配以下模式：
    - 关键词：恢复/吸血/能耗/连击+/技能威力
    - "+N" 模式：'+20速度', '+30%物攻', '+10技能威力'（"+"后跟数字）
    - "N%属性" 模式：'30%魔攻'（数字% 后跟属性名，无"-"前缀）

    不匹配：
    - 负数模式：'-40%物防', '-2点能量'（由 debuff 检查处理）
    - "（对手）" 内的内容（由 debuff 检查处理）

    设计要点：
    - 使用 lookbehind `(?<![-\\d])` 排除"-"前缀的数字百分比
      同时排除数字前缀（避免匹配"-40%"中的"0%"）
    - 避免将"-40%物防（对手）"误判为 buff
    """
    # 关键词匹配
    for kw in SKILL_BUFF_KEYWORDS:
        if kw in text:
            return True
    # "+N" 模式：'+' 后跟数字
    if re.search(r'\+\d', text):
        return True
    # "N%属性" 模式：数字% 后跟属性名（无"-"前缀，且不是更大数字的中段）
    # lookbehind `(?<![-\d])` 同时排除"-"和数字前缀：
    # - "-40%物防" → '4'前是'-'失败，'0'前是'4'(数字)失败 → 不匹配 ✓
    # - "30%魔攻"  → '3'前是开头/非数字 → 匹配 ✓
    # - "+30%物攻" → '3'前是'+'(非数字非-) → 匹配（但已被 \+\d 命中） ✓
    if re.search(r'(?<![-\d])\d+%', text):
        return True
    return False


# ══════════════════════════════════════════════════════════════
# 数据库操作
# ══════════════════════════════════════════════════════════════

# SQL: 删除指定技能的所有效果条目（保证幂等）
DELETE_SKILL_EFFECTS_SQL = '''
DELETE FROM skill_effects WHERE skill_uid = ?
'''

# SQL: 插入单条效果条目
INSERT_SKILL_EFFECT_SQL = '''
INSERT INTO skill_effects
    (skill_uid, effect_index, effect_label, effect_text, effect_types)
VALUES (?, ?, ?, ?, ?)
'''


def parse_and_write_skill_effects(
    conn: sqlite3.Connection,
    logger: logging.Logger,
    dry_run: bool = False,
) -> dict:
    """解析所有容器技能并写入 skill_effects 表。

    返回: 统计字典 {container_skills, total_effects, deleted, inserted,
                   by_skill: {skill_name: effect_count}}
    """
    stats = {
        'container_skills': 0,
        'total_effects': 0,
        'deleted': 0,
        'inserted': 0,
        'by_skill': {},
    }

    # 查询所有 is_effect_container=1 的技能
    cur = conn.execute(
        'SELECT skill_uid, name, description '
        'FROM skills WHERE is_effect_container = 1 '
        'ORDER BY name'
    )
    container_skills = cur.fetchall()
    stats['container_skills'] = len(container_skills)

    if not container_skills:
        logger.warning(
            '⚠️ 没有找到 is_effect_container=1 的技能，'
            '请先运行 backfill_effect_container_skills.py'
        )
        return stats

    logger.info(f'找到 {len(container_skills)} 个容器技能，开始解析...')

    for suid, sname, desc in container_skills:
        # 解析描述为效果条目列表
        entries = parse_description(desc)
        stats['by_skill'][sname] = len(entries)
        stats['total_effects'] += len(entries)

        logger.info(
            f'  {sname} (skill_uid={suid}): {len(entries)} 条效果'
        )
        if logger.isEnabledFor(logging.DEBUG):
            for i, (label, text, types) in enumerate(entries):
                logger.debug(
                    f'    [{i}] label="{label}" types={types} text="{text}"'
                )

        if dry_run:
            continue

        # 删除旧条目（保证幂等）
        cur = conn.execute(DELETE_SKILL_EFFECTS_SQL, (suid,))
        stats['deleted'] += cur.rowcount

        # 插入新条目
        for idx, (label, text, types) in enumerate(entries):
            types_json = json.dumps(types, ensure_ascii=False)
            conn.execute(
                INSERT_SKILL_EFFECT_SQL,
                (suid, idx, label, text, types_json),
            )
            stats['inserted'] += 1

    return stats


# ══════════════════════════════════════════════════════════════
# 验证统计
# ══════════════════════════════════════════════════════════════

def print_verification_stats(conn: sqlite3.Connection, logger: logging.Logger):
    """输出 skill_effects 表回填后的验证信息。"""
    logger.info('━' * 50)
    logger.info('skill_effects 表回填后验证统计')
    logger.info('━' * 50)

    # 总条目数
    cur = conn.execute('SELECT COUNT(*) FROM skill_effects')
    total = cur.fetchone()[0]
    logger.info(f'skill_effects 总条目数: {total}')

    if total == 0:
        return

    # 按技能分组统计
    cur = conn.execute(
        'SELECT s.name, COUNT(se.id) as effect_count '
        'FROM skills s LEFT JOIN skill_effects se ON s.skill_uid = se.skill_uid '
        'WHERE s.is_effect_container = 1 '
        'GROUP BY s.skill_uid ORDER BY s.name'
    )
    for sname, cnt in cur.fetchall():
        logger.info(f'  {sname}: {cnt} 条效果')

    # 按效果类型分布统计（一条效果可能多 type）
    cur = conn.execute('SELECT effect_types FROM skill_effects')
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
        description='解析多效果容器技能描述，拆分为 skill_effects 表条目'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--dry-run', action='store_true', help='仅预览不写入')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 60)
    logger.info('parse_skill_effects.py 启动')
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
        # 检查 skill_effects 表是否存在（v51 迁移后应有）
        cur = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='skill_effects'"
        )
        if not cur.fetchone():
            logger.error(
                'skill_effects 表不存在，请先运行 v51 schema 迁移'
            )
            sys.exit(1)

        # 检查 skills 表的 is_effect_container 列是否存在
        cur = conn.execute('PRAGMA table_info(skills)')
        cols = [r[1] for r in cur.fetchall()]
        if 'is_effect_container' not in cols:
            logger.error(
                'skills 表缺少 is_effect_container 列，请先运行 v51 schema 迁移'
            )
            sys.exit(1)

        conn.execute('BEGIN')
        logger.info('── 开始解析容器技能并写入 skill_effects ──')
        stats = parse_and_write_skill_effects(conn, logger, args.dry_run)
        conn.execute('COMMIT')
        logger.info('✅ 解析事务已提交')

        # 验证统计（只读，事务已提交）
        if not args.dry_run:
            print_verification_stats(conn, logger)

        logger.info('')
        logger.info('解析完成。')
        logger.info(
            f'统计: 容器技能 {stats["container_skills"]} 个, '
            f'总效果条目 {stats["total_effects"]} 条, '
            f'删除旧条目 {stats["deleted"]} 行, '
            f'插入新条目 {stats["inserted"]} 行'
        )
        if stats['by_skill']:
            logger.info('各技能效果数:')
            for sname, cnt in stats['by_skill'].items():
                logger.info(f'  - {sname}: {cnt} 条')

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'解析失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
