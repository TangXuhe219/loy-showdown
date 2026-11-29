#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_v39_form_uid_and_form_type.py

v39 数据迁移脚本：form_uid 算法变更 + form_type 语义重构 + is_primary_form 回填
+ manual_overrides.pet_name/form_name 双向校验快照。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

v39 schema 变更（2026-07-24）：
1. computeFormUid 算法变更：哈希输入移除 form_type 字段
   - 原因：form_type 语义从"形态分类"重构为"是否多形态"，同形态的 form_type
     分类可能变化但形态实体未变（种族值/属性/名称均不变），form_uid 应保持稳定
   - 影响：所有 form_uid 需重算，并级联更新所有外键引用

2. form_type 语义重构：
   - 旧语义：default=默认形态 / variant=变体形态 / leader=首领形态
   - 新语义：default=单形态精灵的唯一形态 / variant=多形态精灵的变体（含主默认）
              / leader=首领化形态
   - 修正规则：同 pokedex_no 下非 leader 形态数 > 1 时，全部修正为 'variant'
   - 单形态精灵（仅 1 个非 leader 形态）：form_type='default'

3. is_primary_form 回填：
   - 单形态精灵：is_primary_form = 1
   - 多形态精灵：优先取 form_name 为空或匹配 pet_name 的形态为主默认，
     兜底取首个非 leader 形态（「首个」按 rowid 升序 = bwiki 展示序，见步骤 4 注释）
   - 不覆盖 manual_overrides.is_primary_form_override（手工值优先）

4. manual_overrides.pet_name/form_name 回填：
   - 从 pet_forms JOIN 同步填充（建立双向校验快照）
   - 旧数据迁移后此两列为空串，本脚本从 pet_forms JOIN 填充真实值

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
外键引用范围（级联更新清单）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

pet_forms.form_uid 被以下表/列引用：
1. pet_forms.evolves_from_uid          （自引用）
2. pet_form_manual_overrides.form_uid  （PK + FK，ON DELETE CASCADE）
3. pet_form_skills.pet_form_uid        （FK，ON DELETE CASCADE）
4. pet_builds.pet_form_uid             （用户数据，FK）
5. team_members.pet_form_uid          （用户数据，FK）
6. game_pet_id_maps.local_pet_form_uid （辅助映射，FK）

迁移脚本需级联更新所有 6 处引用，避免外键悬空。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前调用 backup_db 备份（dry-run 模式跳过）
- 支持 --dry-run 参数（仅预览不写入）
- 红线字段（pokedex_no / pet_name / form_name）绝对不可修改
- form_uid 不可变红线豁免：本次是算法变更导致的整体重算，需级联更新，
  但仅此一次，后续 form_uid 应保持稳定

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览模式：仅打印统计，不写入 DB，不备份
    python tools/backfill_v39_form_uid_and_form_type.py --dry-run

    # 正式执行：先备份再单事务写入
    python tools/backfill_v39_form_uid_and_form_type.py

    # 指定数据库路径
    python tools/backfill_v39_form_uid_and_form_type.py --db path/to/db.sqlite

依赖：仅 Python 标准库 + backup_db 模块（同目录）
"""

import argparse
import hashlib
import logging
import os
import sqlite3
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

# 复用 backup_db 模块（与 backfill_fk_v37.py 风格一致）
from backup_db import backup_db, DEFAULT_DB


# ══════════════════════════════════════════════════════════════
# 日志配置（复用 backfill_fk_v37.py 风格）
# ══════════════════════════════════════════════════════════════

def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('backfill_v39')

    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        'backfill_v39_form_uid_and_form_type.log',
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
# v39 form_uid 算法（与 lib/utils/packet_uid.dart computeFormUid 保持一致）
# ══════════════════════════════════════════════════════════════

def compute_form_uid_v39(
    pokedex_no: int,
    form_name: str,
    pet_name: str,
    primary_type: str,
    secondary_type: Optional[str],
    hp: int,
    attack: int,
    magic_attack: int,
    defense: int,
    magic_defense: int,
    speed: int,
) -> str:
    """计算 v39 form_uid（与 Dart 端 computeFormUid 算法一致）。

    哈希输入（按顺序，以 | 分隔）：
    pokedex_no | form_name | pet_name | primary_type | secondary_type |
    hp | attack | magic_attack | defense | magic_defense | speed

    返回 SHA-256 前 16 位十六进制字符串。
    """
    # 注意：secondary_type 可能为 None，与 Dart 端 '?? ""' 一致
    sec = secondary_type if secondary_type is not None else ''
    hash_input = '|'.join([
        str(pokedex_no),
        form_name or '',
        pet_name or '',
        primary_type or '',
        sec,
        str(hp),
        str(attack),
        str(magic_attack),
        str(defense),
        str(magic_defense),
        str(speed),
    ])
    digest = hashlib.sha256(hash_input.encode('utf-8')).hexdigest()
    return digest[:16]


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def load_pet_forms(conn: sqlite3.Connection) -> List[dict]:
    """加载所有 pet_forms 行（用于 form_uid 重算与 form_type/is_primary_form 修正）。"""
    cursor = conn.execute(
        """
        SELECT pokedex_no, pet_name, form_name, form_type, form_uid,
               primary_type, secondary_type,
               hp, attack, magic_attack, defense, magic_defense, speed
        FROM pet_forms
        ORDER BY pokedex_no, pet_name, form_name
        """
    )
    columns = [desc[0] for desc in cursor.description]
    return [dict(zip(columns, row)) for row in cursor.fetchall()]


def compute_new_form_uids(rows: List[dict]) -> Dict[str, str]:
    """对每行计算新 form_uid，返回 {old_form_uid: new_form_uid} 映射。

    仅记录发生变化的行（old != new），减少级联更新范围。
    """
    uid_map: Dict[str, str] = {}
    for row in rows:
        new_uid = compute_form_uid_v39(
            pokedex_no=row['pokedex_no'],
            form_name=row['form_name'] or '',
            pet_name=row['pet_name'] or '',
            primary_type=row['primary_type'] or '',
            secondary_type=row['secondary_type'],
            hp=row['hp'],
            attack=row['attack'],
            magic_attack=row['magic_attack'],
            defense=row['defense'],
            magic_defense=row['magic_defense'],
            speed=row['speed'],
        )
        old_uid = row['form_uid']
        if old_uid != new_uid:
            uid_map[old_uid] = new_uid
    return uid_map


def cascade_update_form_uid_references(
    conn: sqlite3.Connection,
    uid_map: Dict[str, str],
    logger: logging.Logger,
) -> Dict[str, int]:
    """级联更新所有引用 pet_forms.form_uid 的表/列。

    更新顺序（避免外键冲突）：
    1. pet_form_skills.pet_form_uid        （子表先更新，引用父表）
    2. pet_form_manual_overrides.form_uid  （PK + FK，需先删后插或临时表策略）
    3. pet_builds.pet_form_uid
    4. team_members.pet_form_uid
    5. game_pet_id_maps.local_pet_form_uid
    6. pet_forms.evolves_from_uid          （自引用）
    7. pet_forms.form_uid                  （主表最后更新）

    返回各表更新行数统计。
    """
    stats: Dict[str, int] = {}

    if not uid_map:
        logger.info('无 form_uid 变化，跳过级联更新')
        return stats

    # 临时关闭外键约束，避免更新顺序导致约束冲突
    conn.execute('PRAGMA foreign_keys = OFF')

    # 1. pet_form_skills.pet_form_uid
    count = 0
    for old_uid, new_uid in uid_map.items():
        cur = conn.execute(
            'UPDATE pet_form_skills SET pet_form_uid = ? WHERE pet_form_uid = ?',
            (new_uid, old_uid),
        )
        count += cur.rowcount
    stats['pet_form_skills.pet_form_uid'] = count
    logger.info(f'  pet_form_skills.pet_form_uid 更新 {count} 行')

    # 2. pet_form_manual_overrides.form_uid（PK + FK）
    # 因 form_uid 是 PK，UPDATE 时需保持唯一性，逐条更新避免冲突
    count = 0
    for old_uid, new_uid in uid_map.items():
        # 检查 new_uid 是否已存在（理论上不会，但防御性检查）
        existing = conn.execute(
            'SELECT COUNT(*) FROM pet_form_manual_overrides WHERE form_uid = ?',
            (new_uid,),
        ).fetchone()[0]
        if existing > 0:
            logger.warning(
                f'  pet_form_manual_overrides 中 form_uid={new_uid} 已存在，'
                f'跳过旧 uid={old_uid} 的更新（数据可能已部分迁移）'
            )
            continue
        cur = conn.execute(
            'UPDATE pet_form_manual_overrides SET form_uid = ? WHERE form_uid = ?',
            (new_uid, old_uid),
        )
        count += cur.rowcount
    stats['pet_form_manual_overrides.form_uid'] = count
    logger.info(f'  pet_form_manual_overrides.form_uid 更新 {count} 行')

    # 3. pet_builds.pet_form_uid
    count = 0
    for old_uid, new_uid in uid_map.items():
        cur = conn.execute(
            'UPDATE pet_builds SET pet_form_uid = ? WHERE pet_form_uid = ?',
            (new_uid, old_uid),
        )
        count += cur.rowcount
    stats['pet_builds.pet_form_uid'] = count
    logger.info(f'  pet_builds.pet_form_uid 更新 {count} 行')

    # 4. team_members.pet_form_uid
    count = 0
    for old_uid, new_uid in uid_map.items():
        cur = conn.execute(
            'UPDATE team_members SET pet_form_uid = ? WHERE pet_form_uid = ?',
            (new_uid, old_uid),
        )
        count += cur.rowcount
    stats['team_members.pet_form_uid'] = count
    logger.info(f'  team_members.pet_form_uid 更新 {count} 行')

    # 5. game_pet_id_maps.local_pet_form_uid
    count = 0
    for old_uid, new_uid in uid_map.items():
        # 检查表是否存在（防御性，旧库可能无此表）
        try:
            cur = conn.execute(
                'UPDATE game_pet_id_maps SET local_pet_form_uid = ? '
                'WHERE local_pet_form_uid = ?',
                (new_uid, old_uid),
            )
            count += cur.rowcount
        except sqlite3.OperationalError as e:
            if 'no such column' in str(e) or 'no such table' in str(e):
                logger.debug(f'  game_pet_id_maps 表/列不存在，跳过: {e}')
            else:
                raise
    stats['game_pet_id_maps.local_pet_form_uid'] = count
    logger.info(f'  game_pet_id_maps.local_pet_form_uid 更新 {count} 行')

    # 6. pet_forms.evolves_from_uid（自引用，需先于 form_uid 主键更新）
    count = 0
    for old_uid, new_uid in uid_map.items():
        cur = conn.execute(
            'UPDATE pet_forms SET evolves_from_uid = ? WHERE evolves_from_uid = ?',
            (new_uid, old_uid),
        )
        count += cur.rowcount
    stats['pet_forms.evolves_from_uid'] = count
    logger.info(f'  pet_forms.evolves_from_uid 更新 {count} 行')

    # 7. pet_forms.form_uid（主键最后更新）
    # 注意：form_uid 有 UNIQUE 约束，逐条更新避免冲突
    count = 0
    for old_uid, new_uid in uid_map.items():
        cur = conn.execute(
            'UPDATE pet_forms SET form_uid = ? WHERE form_uid = ?',
            (new_uid, old_uid),
        )
        count += cur.rowcount
    stats['pet_forms.form_uid'] = count
    logger.info(f'  pet_forms.form_uid 更新 {count} 行')

    # 重新启用外键约束
    conn.execute('PRAGMA foreign_keys = ON')

    return stats


def fix_form_type_and_is_primary_form(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> Tuple[int, int, int]:
    """修正 form_type 语义 + 回填 is_primary_form。

    返回 (form_type 修正行数, is_primary_form 设置为 1 的行数,
           is_primary_form 设置为 0 的行数)。

    修正规则：
    - 按 pokedex_no 分组非 leader 形态
    - 单形态（非 leader 形态数 = 1）：form_type='default'，is_primary_form=1
    - 多形态（非 leader 形态数 > 1）：所有非 leader 形态 form_type='variant'，
      is_primary_form 推断（form_name 空 / 匹配 pet_name 优先，兜底首个）
    - leader 形态：form_type 保持 'leader'，is_primary_form=0
    """
    # 加载所有行（重新加载，因 form_uid 可能已变）
    # 排序键说明（2026-09-13 修正）：同 pokedex_no 内的形态顺序 = rowid（DB 插入序
    # = 数据包原始形态序），与 bwiki `roco-form-menu` 的 `roco-form-group-title`
    # 展示序一致（7 个有缓存的图鉴号 7/7 命中；改用 form_name 字典序则 5/7 判错）。
    cursor = conn.execute(
        """
        SELECT pokedex_no, pet_name, form_name, form_type, form_uid
        FROM pet_forms
        ORDER BY pokedex_no, rowid
        """
    )
    rows = [dict(zip([desc[0] for desc in cursor.description], r))
            for r in cursor.fetchall()]

    # 按 pokedex_no 分组
    by_pokedex: Dict[int, List[dict]] = {}
    for row in rows:
        by_pokedex.setdefault(row['pokedex_no'], []).append(row)

    form_type_changes = 0
    is_primary_set_1 = 0
    is_primary_set_0 = 0

    for pokedex_no, forms in by_pokedex.items():
        non_leader = [f for f in forms if f['form_type'] != 'leader']
        leaders = [f for f in forms if f['form_type'] == 'leader']

        is_multi = len(non_leader) > 1

        # 确定主默认形态 form_uid
        # 推断规则（按优先级，与 pak_kit_converter.dart 保持一致）：
        # 1. form_name 空 / 'default' → 主默认形态
        # 2. form_name 匹配 pet_name → 主默认形态
        # 3. form_name 含「本来」→ 主默认形态（游戏惯例：「本来的样子」= 原始形态）
        # 4. 终极兜底：首个非 leader 形态
        primary_uid = None
        if non_leader:
            # 规则 1：form_name 空 / 'default'
            for f in non_leader:
                fn = f['form_name'] or ''
                if fn == '' or fn == 'default':
                    primary_uid = f['form_uid']
                    break
            if primary_uid is None:
                # 规则 2：form_name 匹配 pet_name
                for f in non_leader:
                    if (f['form_name'] or '') == (f['pet_name'] or ''):
                        primary_uid = f['form_uid']
                        break
            if primary_uid is None:
                # 规则 3：form_name 含「本来」（游戏特定命名约定）
                for f in non_leader:
                    if '本来' in (f['form_name'] or ''):
                        primary_uid = f['form_uid']
                        break
            if primary_uid is None:
                # 规则 4：终极兜底 — 首个非 leader 形态
                # 「首个」= rowid 升序（见上方排序键说明），即数据包原始形态序，
                # 与 bwiki 形态菜单展示序一致；禁止改用 form_name 字典序。
                primary_uid = non_leader[0]['form_uid']

        # 更新非 leader 形态
        for f in non_leader:
            new_form_type = 'variant' if is_multi else 'default'
            new_is_primary = 1 if f['form_uid'] == primary_uid else 0

            if f['form_type'] != new_form_type:
                conn.execute(
                    'UPDATE pet_forms SET form_type = ? WHERE form_uid = ?',
                    (new_form_type, f['form_uid']),
                )
                form_type_changes += 1

            # 仅当 is_primary_form_override 为 NULL 时回填 is_primary_form
            # （手工覆盖值优先，不被数据包派生值覆盖）
            override_check = conn.execute(
                'SELECT is_primary_form_override FROM pet_form_manual_overrides '
                'WHERE form_uid = ?',
                (f['form_uid'],),
            ).fetchone()
            override_value = override_check[0] if override_check else None

            if override_value is None:
                # 无手工覆盖，回填 is_primary_form
                conn.execute(
                    'UPDATE pet_forms SET is_primary_form = ? WHERE form_uid = ?',
                    (new_is_primary, f['form_uid']),
                )
                if new_is_primary == 1:
                    is_primary_set_1 += 1
                else:
                    is_primary_set_0 += 1

        # 更新 leader 形态：is_primary_form 恒为 0
        for f in leaders:
            override_check = conn.execute(
                'SELECT is_primary_form_override FROM pet_form_manual_overrides '
                'WHERE form_uid = ?',
                (f['form_uid'],),
            ).fetchone()
            override_value = override_check[0] if override_check else None

            if override_value is None:
                conn.execute(
                    'UPDATE pet_forms SET is_primary_form = 0 WHERE form_uid = ?',
                    (f['form_uid'],),
                )
                is_primary_set_0 += 1

    logger.info(
        f'  form_type 修正 {form_type_changes} 行；'
        f'is_primary_form 设为 1 共 {is_primary_set_1} 行，设为 0 共 {is_primary_set_0} 行'
    )
    return form_type_changes, is_primary_set_1, is_primary_set_0


def backfill_manual_overrides_pinyin_fields(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> int:
    """回填 pet_form_manual_overrides.pet_name / form_name（双向校验快照）。

    从 pet_forms JOIN 同步填充，确保两表 pet_name/form_name 一致。
    旧数据迁移后此两列为空串，本函数填充真实值。

    返回更新行数。
    """
    # 检查列是否存在（防御性，迁移未执行的场景）
    cursor = conn.execute('PRAGMA table_info(pet_form_manual_overrides)')
    columns = [row[1] for row in cursor.fetchall()]
    if 'pet_name' not in columns or 'form_name' not in columns:
        logger.warning(
            '  pet_form_manual_overrides 表缺少 pet_name/form_name 列，'
            '请先执行 v39 schema 迁移（启动应用即可自动迁移）'
        )
        return 0

    # 注意：仅更新 JOIN 匹配的行（form_uid 在 pet_forms 中存在）。
    # 旧版本未加 EXISTS 条件，导致孤儿行（form_uid 漂移）的子查询返回 NULL，
    # 触发 `NOT NULL constraint failed: pet_form_manual_overrides.pet_name`。
    # 通过 AND EXISTS(...) 确保只有能 JOIN 到 pet_forms 的行才会被 UPDATE，
    # 孤儿行保留原值（空串），由后续一致性校验告警，不强制覆盖为 NULL。
    cur = conn.execute(
        """
        UPDATE pet_form_manual_overrides
        SET pet_name = (
                SELECT pf.pet_name FROM pet_forms pf
                WHERE pf.form_uid = pet_form_manual_overrides.form_uid
            ),
            form_name = (
                SELECT pf.form_name FROM pet_forms pf
                WHERE pf.form_uid = pet_form_manual_overrides.form_uid
            )
        WHERE (pet_name = '' OR form_name = ''
               OR pet_name IS NULL OR form_name IS NULL)
          AND EXISTS (
              SELECT 1 FROM pet_forms pf
              WHERE pf.form_uid = pet_form_manual_overrides.form_uid
          )
        """
    )
    count = cur.rowcount
    logger.info(f'  pet_form_manual_overrides.pet_name/form_name 回填 {count} 行')

    # 一致性校验：检查 manual_overrides.pet_name 与 pet_forms.pet_name 是否一致
    mismatches = conn.execute(
        """
        SELECT m.form_uid, m.pet_name AS manual_pet, pf.pet_name AS form_pet,
               m.form_name AS manual_form, pf.form_name AS form_form
        FROM pet_form_manual_overrides m
        JOIN pet_forms pf ON pf.form_uid = m.form_uid
        WHERE m.pet_name != pf.pet_name OR m.form_name != pf.form_name
        """
    ).fetchall()
    if mismatches:
        logger.warning(
            f'  发现 {len(mismatches)} 行 manual_overrides.pet_name/form_name '
            f'与 pet_forms 不一致（form_uid 漂移或数据异常）：'
        )
        for row in mismatches[:10]:  # 仅打印前 10 行
            logger.warning(
                f'    form_uid={row[0]} manual={row[1]}/{row[3]} '
                f'form={row[2]}/{row[4]}'
            )
        if len(mismatches) > 10:
            logger.warning(f'    ... 共 {len(mismatches)} 行')

    return count


def verify_form_uid_unique(conn: sqlite3.Connection, logger: logging.Logger) -> bool:
    """验证 form_uid 唯一性（迁移后必须无重复）。"""
    duplicates = conn.execute(
        """
        SELECT form_uid, COUNT(*) AS c
        FROM pet_forms
        GROUP BY form_uid
        HAVING c > 1
        """
    ).fetchall()
    if duplicates:
        logger.error(f'  发现 {len(duplicates)} 个重复 form_uid（迁移失败）：')
        for row in duplicates[:5]:
            logger.error(f'    form_uid={row[0]} 重复 {row[1]} 次')
        return False
    logger.info('  form_uid 唯一性校验通过')
    return True


def verify_no_dangling_fk(conn: sqlite3.Connection, logger: logging.Logger) -> bool:
    """验证无悬空外键引用（pet_form_skills / evolves_from_uid 等）。"""
    # pet_form_skills.pet_form_uid → pet_forms.form_uid
    dangling_pfs = conn.execute(
        """
        SELECT COUNT(*) FROM pet_form_skills pfs
        WHERE NOT EXISTS (
            SELECT 1 FROM pet_forms pf WHERE pf.form_uid = pfs.pet_form_uid
        )
        """
    ).fetchone()[0]
    if dangling_pfs > 0:
        logger.error(f'  发现 {dangling_pfs} 行 pet_form_skills 悬空引用 pet_forms.form_uid')
        return False

    # pet_forms.evolves_from_uid → pet_forms.form_uid
    dangling_efu = conn.execute(
        """
        SELECT COUNT(*) FROM pet_forms pf
        WHERE pf.evolves_from_uid IS NOT NULL
          AND NOT EXISTS (
              SELECT 1 FROM pet_forms pf2 WHERE pf2.form_uid = pf.evolves_from_uid
          )
        """
    ).fetchone()[0]
    if dangling_efu > 0:
        logger.error(f'  发现 {dangling_efu} 行 pet_forms.evolves_from_uid 悬空引用')
        return False

    logger.info('  外键完整性校验通过（无悬空引用）')
    return True


# ══════════════════════════════════════════════════════════════
# CLI
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='v39 数据迁移：form_uid 重算 + form_type 修正 + is_primary_form 回填'
    )
    parser.add_argument(
        '--db', default=DEFAULT_DB,
        help=f'SQLite 数据库路径（默认: {DEFAULT_DB}）',
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='预览模式：仅打印统计，不写入 DB，不备份',
    )
    parser.add_argument(
        '--verbose', action='store_true',
        help='详细日志（DEBUG 级别）',
    )
    args = parser.parse_args()

    logger = setup_logging(args.verbose)
    start_time = time.time()

    logger.info('=' * 70)
    logger.info('v39 数据迁移脚本启动')
    logger.info('=' * 70)
    logger.info(f'数据库: {args.db}')
    logger.info(f'模式: {"dry-run（预览）" if args.dry_run else "正式执行"}')

    if not os.path.exists(args.db):
        logger.error(f'数据库文件不存在: {args.db}')
        sys.exit(1)

    # 备份
    if not args.dry_run:
        backup_path = backup_db(args.db, logger)
        if backup_path:
            logger.info(f'已备份数据库到: {backup_path}')
        else:
            logger.warning('备份失败，但继续执行（dry-run 模式可用 --dry-run 预览）')

    # 连接数据库
    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row

    try:
        # 开启事务
        conn.execute('BEGIN')

        # ── 步骤 1：加载所有 pet_forms 行 ──
        logger.info('── 步骤 1：加载 pet_forms 数据 ──')
        rows = load_pet_forms(conn)
        logger.info(f'  共加载 {len(rows)} 行 pet_forms')

        # ── 步骤 2：计算新 form_uid ──
        logger.info('── 步骤 2：计算新 form_uid（v39 算法，去除 form_type） ──')
        uid_map = compute_new_form_uids(rows)
        logger.info(
            f'  form_uid 变化: {len(uid_map)} 行 / {len(rows)} 行 '
            f'({100.0 * len(uid_map) / max(1, len(rows)):.1f}%)'
        )
        if args.verbose and uid_map:
            sample_count = min(5, len(uid_map))
            logger.debug(f'  样例（前 {sample_count} 个）：')
            for old, new in list(uid_map.items())[:sample_count]:
                logger.debug(f'    {old} → {new}')

        if not args.dry_run:
            # ── 步骤 3：级联更新 form_uid 引用 ──
            logger.info('── 步骤 3：级联更新 form_uid 引用 ──')
            cascade_stats = cascade_update_form_uid_references(conn, uid_map, logger)
            logger.info(f'  级联更新统计: {cascade_stats}')

            # ── 步骤 4：修正 form_type + 回填 is_primary_form ──
            logger.info('── 步骤 4：修正 form_type 语义 + 回填 is_primary_form ──')
            ft_changes, ip_set_1, ip_set_0 = fix_form_type_and_is_primary_form(conn, logger)

            # ── 步骤 5：回填 manual_overrides.pet_name/form_name ──
            logger.info('── 步骤 5：回填 manual_overrides.pet_name/form_name ──')
            mo_count = backfill_manual_overrides_pinyin_fields(conn, logger)

            # ── 步骤 6：验证 ──
            logger.info('── 步骤 6：完整性验证 ──')
            unique_ok = verify_form_uid_unique(conn, logger)
            fk_ok = verify_no_dangling_fk(conn, logger)

            if not (unique_ok and fk_ok):
                logger.error('验证失败，回滚事务')
                conn.execute('ROLLBACK')
                sys.exit(1)

            # 提交事务
            conn.execute('COMMIT')
            logger.info('事务已提交（COMMIT）')

            logger.info('=' * 70)
            logger.info('v39 数据迁移完成')
            logger.info('=' * 70)
            logger.info(f'  form_uid 重算: {len(uid_map)} 行')
            logger.info(f'  级联更新统计: {cascade_stats}')
            logger.info(f'  form_type 修正: {ft_changes} 行')
            logger.info(f'  is_primary_form 设为 1: {ip_set_1} 行')
            logger.info(f'  is_primary_form 设为 0: {ip_set_0} 行')
            logger.info(f'  manual_overrides.pet_name/form_name 回填: {mo_count} 行')
            logger.info(f'  总耗时: {time.time() - start_time:.2f}s')
        else:
            logger.info('dry-run 模式：不写入 DB，跳过级联更新与回填')
            logger.info('=' * 70)
            logger.info('v39 数据迁移 dry-run 完成')
            logger.info('=' * 70)
            logger.info(f'  form_uid 变化预测: {len(uid_map)} 行')
            logger.info(f'  总耗时: {time.time() - start_time:.2f}s')
            logger.info('正式执行请去掉 --dry-run 参数')

    except Exception as e:
        conn.execute('ROLLBACK')
        logger.error(f'迁移失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
