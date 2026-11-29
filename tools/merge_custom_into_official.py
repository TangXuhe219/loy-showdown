"""将 custom 术语合并到对应的 official 术语（用户确认 2026-07-26）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

用户确认："custom 并入 official，目前所有的名词都是官方的，没有我定义的"。
此前为避免 custom/official 同名术语在 Tab 中重复展示，
refresh_official_term_display_groups.py 将 19 条 official 术语改到 'other'，
导致"其他"Tab 拥挤且同一概念出现两次（buff/debuff/mark Tab 显示 custom 版本，
other Tab 显示 official 版本）。

合并后：
- 19 条 custom 术语的字段（description/alias/icon_path/related_uids/display_group）
  迁移到对应 official 记录，custom 记录删除
- official 记录恢复正确的 display_group（buff/debuff/mark）
- "其他"Tab 不再出现这 19 条术语
- desc_3014（属性增益）保持 'other'（用户确认，因数据提取数据过于笼统）
- 13 条 official_desc_id=3014 的 custom 细分术语保留为 custom
- 14 条无 official_desc_id 的 custom 术语保留为 custom

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
合并映射（19 条）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

【6 条 buff/debuff 类】
- debuff_poison    (中毒)   → desc_1001
- debuff_burn      (灼烧)   → desc_1002
- debuff_freeze    (冻结)   → desc_1004
- debuff_menghua   (萌化)   → desc_1006
- debuff_parasite  (寄生)   → desc_1008
- buff_overdrive   (过载)   → desc_1034

【13 条 mark 印记类】
- mark_poison      (中毒印记) → desc_1014
- mark_attack      (攻击印记) → desc_1018
- mark_thorn       (棘刺印记) → desc_1019
- mark_photo       (光合印记) → desc_1021
- mark_wet         (湿润印记) → desc_1022
- mark_electric    (蓄电印记) → desc_1023
- mark_wind        (风起印记) → desc_1027
- mark_spirit      (降灵印记) → desc_1028
- mark_charge      (蓄势印记) → desc_1030
- mark_dragon      (龙噬印记) → desc_1031
- mark_slow        (减速印记) → desc_1032
- mark_meteor      (星陨印记) → desc_1035
- mark_sprout      (萌芽印记) → desc_3012

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
字段合并规则
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

official 记录保留以下字段不变：
- uid（如 'desc_1001'）
- source（'official'）
- official_desc_id（如 1001）
- created_at

从 custom 记录迁移以下字段：
- description（custom 版本更详细，含标记）
- category（custom 版本更准确，如 'mechanic'）
- alias（official 原为 NULL）
- icon_path（official 原为 NULL）
- related_uids（official 原为 NULL，需更新引用）
- display_group（恢复 buff/debuff/mark）
- is_real_term（保持 true）
- updated_at（now）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
标记引用更新
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

合并后所有描述文本中的 `<term_uid=custom_uid>` 标记需更新为
`<desc_id=official_desc_id>`，确保点击链接仍能跳转到合并后的 official 记录。

例如：
- `<term_uid=debuff_poison>中毒</>` → `<desc_id=1001>中毒</>`
- `<term_uid=mark_poison>中毒印记</>` → `<desc_id=1014>中毒印记</>`

related_uids 中的 custom uid 也需更新为 official uid，并移除自引用。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全保证
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT），异常自动 ROLLBACK
- 合并前验证 official 记录存在且 source='official'
- 合并前验证 custom 记录存在且 source='custom'
- 幂等：重复执行不会出错（已合并的 custom 不存在时跳过）
- dry-run 模式支持

用法：
    py tools/merge_custom_into_official.py [--db DB_PATH] [--dry-run] [-v]
"""
import argparse
import json
import logging
import os
import sqlite3
import sys
from datetime import datetime, timezone

# ══════════════════════════════════════════════════════════════
# 常量配置
# ══════════════════════════════════════════════════════════════

DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

# 19 条 custom → official 合并映射
# (custom_uid, official_uid, official_desc_id, expected_term, expected_display_group)
MERGE_MAP = [
    # ── 6 条 buff/debuff 类 ──
    ('debuff_poison',    'desc_1001', 1001, '中毒',     'debuff'),
    ('debuff_burn',      'desc_1002', 1002, '灼烧',     'debuff'),
    ('debuff_freeze',    'desc_1004', 1004, '冻结',     'debuff'),
    ('debuff_menghua',   'desc_1006', 1006, '萌化',     'debuff'),
    ('debuff_parasite',  'desc_1008', 1008, '寄生',     'debuff'),
    ('buff_overdrive',   'desc_1034', 1034, '过载',     'buff'),
    # ── 13 条 mark 印记类 ──
    ('mark_poison',      'desc_1014', 1014, '中毒印记', 'mark'),
    ('mark_attack',      'desc_1018', 1018, '攻击印记', 'mark'),
    ('mark_thorn',       'desc_1019', 1019, '棘刺印记', 'mark'),
    ('mark_photo',       'desc_1021', 1021, '光合印记', 'mark'),
    ('mark_wet',         'desc_1022', 1022, '湿润印记', 'mark'),
    ('mark_electric',    'desc_1023', 1023, '蓄电印记', 'mark'),
    ('mark_wind',        'desc_1027', 1027, '风起印记', 'mark'),
    ('mark_spirit',      'desc_1028', 1028, '降灵印记', 'mark'),
    ('mark_charge',      'desc_1030', 1030, '蓄势印记', 'mark'),
    ('mark_dragon',      'desc_1031', 1031, '龙噬印记', 'mark'),
    ('mark_slow',        'desc_1032', 1032, '减速印记', 'mark'),
    ('mark_meteor',      'desc_1035', 1035, '星陨印记', 'mark'),
    ('mark_sprout',      'desc_3012', 3012, '萌芽印记', 'mark'),
]


# ══════════════════════════════════════════════════════════════
# 标记引用更新工具
# ══════════════════════════════════════════════════════════════

def build_marker_replacements() -> dict:
    """构建 <term_uid=custom_uid> → <desc_id=official_desc_id> 的替换映射。

    Returns:
        {custom_uid: official_desc_id} 字典
    """
    return {custom_uid: desc_id for custom_uid, _, desc_id, _, _ in MERGE_MAP}


def build_related_uid_replacements() -> dict:
    """构建 related_uids 中 custom_uid → official_uid 的替换映射。

    Returns:
        {custom_uid: official_uid} 字典
    """
    return {custom_uid: official_uid for custom_uid, official_uid, _, _, _ in MERGE_MAP}


def update_description_markers(text: str, replacements: dict) -> str:
    """更新描述文本中的 <term_uid=custom_uid> 标记为 <desc_id=official_desc_id>。

    Args:
        text: 原始描述文本
        replacements: {custom_uid: official_desc_id} 映射

    Returns:
        更新后的描述文本
    """
    if not text:
        return text
    updated = text
    for custom_uid, desc_id in replacements.items():
        old_marker = f'<term_uid={custom_uid}>'
        new_marker = f'<desc_id={desc_id}>'
        updated = updated.replace(old_marker, new_marker)
    return updated


def update_related_uids(related_json: str | None,
                         replacements: dict,
                         self_official_uid: str) -> str | None:
    """更新 related_uids JSON 数组中的 custom uid 为 official uid，并移除自引用。

    Args:
        related_json: 原始 related_uids JSON 字符串（如 '["desc_1001", "mark_poison"]'）
        replacements: {custom_uid: official_uid} 映射
        self_official_uid: 当前 official 记录的 uid（用于移除自引用）

    Returns:
        更新后的 related_uids JSON 字符串
    """
    if not related_json:
        return related_json
    try:
        related_list = json.loads(related_json)
    except json.JSONDecodeError:
        return related_json

    updated = []
    seen = set()
    for uid in related_list:
        # 替换 custom uid 为 official uid
        actual_uid = replacements.get(uid, uid)
        # 移除自引用（official 记录不应引用自己）
        if actual_uid == self_official_uid:
            continue
        # 去重
        if actual_uid in seen:
            continue
        seen.add(actual_uid)
        updated.append(actual_uid)

    return json.dumps(updated, ensure_ascii=False)


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def merge_custom_into_official(
    conn: sqlite3.Connection,
    logger: logging.Logger,
) -> tuple:
    """执行 19 条 custom → official 合并。

    策略：
    1. 预构建标记替换映射（custom_uid → official_desc_id）
    2. 对每对 (custom_uid, official_uid)：
       a. 查询 custom 记录（验证 source='custom'，不存在则跳过）
       b. 查询 official 记录（验证 source='official'，不存在则报错）
       c. 更新 official 记录的字段（description/alias/icon_path 等）
       d. 删除 custom 记录
    3. 更新其他记录中引用了已合并 custom uid 的标记

    Returns:
        (merged, skipped, failed) 三元组
    """
    cur = conn.cursor()
    now_ts = int(datetime.now(timezone.utc).timestamp())

    marker_replacements = build_marker_replacements()
    related_replacements = build_related_uid_replacements()

    merged = 0
    skipped = 0
    failed = 0

    try:
        with conn:  # 单事务，异常自动 ROLLBACK
            for custom_uid, official_uid, desc_id, expected_term, expected_dg in MERGE_MAP:
                # ── 1. 查询 custom 记录 ──
                cur.execute(
                    'SELECT term, description, category, alias, icon_path, '
                    'related_uids, display_group, is_real_term, source '
                    'FROM term_glossaries WHERE uid = ?',
                    (custom_uid,),
                )
                custom_row = cur.fetchone()

                if custom_row is None:
                    logger.warning(
                        f'  [SKIP] custom uid={custom_uid} 不存在'
                        f'（可能已合并），跳过'
                    )
                    skipped += 1
                    continue

                (c_term, c_desc, c_cat, c_alias, c_icon, c_related,
                 c_dg, c_is_real, c_source) = custom_row

                if c_source != 'custom':
                    logger.error(
                        f'  [FAIL] custom uid={custom_uid} source={c_source}'
                        f'（非 custom），跳过避免误伤'
                    )
                    failed += 1
                    continue

                # ── 2. 查询 official 记录 ──
                cur.execute(
                    'SELECT term, source FROM term_glossaries WHERE uid = ?',
                    (official_uid,),
                )
                official_row = cur.fetchone()

                if official_row is None:
                    logger.error(
                        f'  [FAIL] official uid={official_uid} 不存在，'
                        f'无法合并 custom {custom_uid} ({c_term})'
                    )
                    failed += 1
                    continue

                o_term, o_source = official_row

                if o_source != 'official':
                    logger.error(
                        f'  [FAIL] official uid={official_uid} source={o_source}'
                        f'（非 official），跳过避免误伤'
                    )
                    failed += 1
                    continue

                # ── 3. 更新 official 记录（迁移 custom 字段）──
                # 描述文本中的标记引用更新
                updated_desc = update_description_markers(c_desc, marker_replacements)
                # related_uids 中的 custom uid 替换为 official uid，移除自引用
                updated_related = update_related_uids(
                    c_related, related_replacements, official_uid,
                )

                cur.execute(
                    'UPDATE term_glossaries SET '
                    'description = ?, category = ?, alias = ?, '
                    'icon_path = ?, related_uids = ?, display_group = ?, '
                    'is_real_term = ?, updated_at = ? '
                    'WHERE uid = ?',
                    (updated_desc, c_cat, c_alias, c_icon, updated_related,
                     c_dg, c_is_real if c_is_real is not None else 1,
                     now_ts, official_uid),
                )
                logger.info(
                    f'  [MERGE] custom {custom_uid} ({c_term}) → '
                    f'official {official_uid} ({o_term}) '
                    f'display_group: other → {c_dg} '
                    f'icon={c_icon or "NULL"}'
                )

                # ── 4. 删除 custom 记录 ──
                cur.execute(
                    'DELETE FROM term_glossaries WHERE uid = ?',
                    (custom_uid,),
                )
                logger.debug(
                    f'  [DELETE] custom uid={custom_uid} 已删除'
                )

                merged += 1

            # ── 5. 更新其他记录中引用了已合并 custom uid 的标记 ──
            # 包括：保留的 custom 术语（如 buff_attack 引用了 debuff_poison）
            # 和 official 术语（如 desc_1029 吸血 可能引用了 debuff_poison）
            logger.info('  ── 更新其他记录中的标记引用 ──')
            cur.execute(
                'SELECT uid, term, description, related_uids, source '
                'FROM term_glossaries'
            )
            all_rows = cur.fetchall()
            for row in all_rows:
                r_uid, r_term, r_desc, r_related, r_source = row
                if r_desc is None and r_related is None:
                    continue

                updated_desc = update_description_markers(
                    r_desc, marker_replacements,
                ) if r_desc else r_desc
                updated_related = update_related_uids(
                    r_related, related_replacements, r_uid,
                ) if r_related else r_related

                if updated_desc != r_desc or updated_related != r_related:
                    cur.execute(
                        'UPDATE term_glossaries SET '
                        'description = ?, related_uids = ?, updated_at = ? '
                        'WHERE uid = ?',
                        (updated_desc, updated_related, now_ts, r_uid),
                    )
                    logger.debug(
                        f'  [UPDATE-MARKER] uid={r_uid} ({r_term}) '
                        f'标记引用已更新'
                    )

    except Exception:
        # with conn 上下文管理器已自动 ROLLBACK
        raise

    return merged, skipped, failed


def verify_merge_result(conn: sqlite3.Connection, logger: logging.Logger) -> None:
    """验证合并结果：打印 5 个 Tab 的术语分布。"""
    cur = conn.cursor()
    logger.info('  ── 合并后 display_group 分布 ──')
    cur.execute(
        'SELECT display_group, source, COUNT(*) FROM term_glossaries '
        'WHERE is_real_term = 1 '
        'GROUP BY display_group, source ORDER BY display_group, source'
    )
    for row in cur.fetchall():
        logger.info(f'    [{row[0]:<8}] source={row[1]:<10} {row[2]} 条')

    logger.info('  ── 验证：19 条 official 是否恢复正确 display_group ──')
    for custom_uid, official_uid, desc_id, expected_term, expected_dg in MERGE_MAP:
        cur.execute(
            'SELECT term, display_group, icon_path FROM term_glossaries '
            'WHERE uid = ?',
            (official_uid,),
        )
        row = cur.fetchone()
        if row is None:
            logger.error(f'    [FAIL] {official_uid} 不存在')
            continue
        actual_term, actual_dg, actual_icon = row
        status = '✓' if actual_dg == expected_dg else '✗'
        logger.info(
            f'    {status} {official_uid} ({actual_term}) '
            f'dg={actual_dg} (期望 {expected_dg}) icon={actual_icon or "NULL"}'
        )

    logger.info('  ── 验证：19 条 custom 是否已删除 ──')
    for custom_uid, _, _, _, _ in MERGE_MAP:
        cur.execute(
            'SELECT 1 FROM term_glossaries WHERE uid = ?',
            (custom_uid,),
        )
        row = cur.fetchone()
        status = '✓' if row is None else '✗（仍存在）'
        logger.info(f'    {status} {custom_uid}')


def main():
    parser = argparse.ArgumentParser(
        description='将 19 条 custom 术语合并到对应 official 术语',
    )
    parser.add_argument(
        '--db', default=DEFAULT_DB,
        help=f'SQLite 数据库路径（默认：{DEFAULT_DB}）',
    )
    parser.add_argument(
        '--dry-run', action='store_true',
        help='只打印不写入数据库',
    )
    parser.add_argument(
        '-v', '--verbose', action='store_true',
        help='详细日志模式',
    )
    args = parser.parse_args()

    # 日志配置
    log_level = logging.DEBUG if args.verbose else logging.INFO
    logging.basicConfig(
        level=log_level,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    logger = logging.getLogger(__name__)

    start_time = datetime.now()
    logger.info('═══ custom → official 合并工具启动 ═══')
    logger.info(f'数据库: {args.db}')
    logger.info(f'模式: {"DRY-RUN（只打印）" if args.dry_run else "写入数据库"}')
    logger.info(f'待合并术语: {len(MERGE_MAP)} 条')

    if args.dry_run:
        logger.info(
            f'[DRY-RUN] 将合并 {len(MERGE_MAP)} 条 custom → official，'
            f'未写入数据库'
        )
        elapsed = (datetime.now() - start_time).total_seconds()
        logger.info(f'═══ 完成（dry-run），耗时 {elapsed:.2f}s ═══')
        return

    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    logger.info('开始合并...')
    conn = sqlite3.connect(args.db)
    try:
        merged, skipped, failed = merge_custom_into_official(conn, logger)
        logger.info('═══ 合并后验证 ═══')
        verify_merge_result(conn, logger)
    finally:
        conn.close()

    logger.info(
        f'合并完成: 成功 {merged} 条, 跳过 {skipped} 条, '
        f'失败 {failed} 条'
    )

    elapsed = (datetime.now() - start_time).total_seconds()
    logger.info(f'═══ 完成，总耗时 {elapsed:.2f}s ═══')


if __name__ == '__main__':
    main()
