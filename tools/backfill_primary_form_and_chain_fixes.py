#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""backfill_primary_form_and_chain_fixes.py
三项数据修复（进化链 / 主形态标记 / 悬空链接）一次性落库。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景（用户裁定，2026-09-13）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. is_primary_form 全表为 0（621 行），导致：
   - generate_asset_map_dart.py 的 `WHERE is_primary_form = 1` 取主形态立绘/小头像时
     命中空集 → 各端主形态立绘/头像缺失或错取；
   - Android / Web 端按 is_primary_form 过滤形态时全部被排除。
   用户裁定：「按首形态置 1 落库」。
   权威排序键 = `rowid`（DB 插入序 = 数据包原始形态序），经 bwiki
   `roco-form-menu` 的 `roco-form-group-title` 展示序验证 7/7 命中；
   而 `form_name` 字典序 / `packet_form_id` 各 5/7 判错。
   本脚本复用 backfill_v39_form_uid_and_form_type.fix_form_type_and_is_primary_form
   （其规则 4 兜底排序已由 form_name 字典序改为 rowid）。

2. pet_evolution_chain.node_name 存在半角罗马数字写法（与 pet_forms.pet_name
   的全角写法不一致）：`圣剑-X`×3 行、`权杖-V`×2 行。
   用户裁定：「统一为全角（与 form_name 一致）」。
   归一复用 tools/text_normalizer.normalize_pet_name()。

3. pet_form_manual_overrides.bwiki_link 有 4 行为空，用户已给出 4 条 nrc 链接：
   280 墨鱿士 / 286 圣剑-Ⅹ / 441 宝藏小狐 / 442 宝藏沙狐。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 正式执行前调用 backup_db 备份（dry-run 跳过备份）
- --dry-run：在事务内执行后回读预览，再 ROLLBACK（保证预览与真实执行同路径）
- 幂等：可重复执行
- 不触碰红线字段（pet_forms.pokedex_no / pet_name / form_name /
  primary_type / secondary_type 一律不改）
- 不覆盖已有的非空 bwiki_link（只补空值）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    # 预览（不写入、不备份）
    python tools/backfill_primary_form_and_chain_fixes.py --db .dev_data/loy_showdown.sqlite --dry-run

    # 正式执行（先备份再单事务写入）
    python tools/backfill_primary_form_and_chain_fixes.py --db .dev_data/loy_showdown.sqlite

依赖：标准库 + backup_db / text_normalizer / backfill_v39_form_uid_and_form_type（同目录）
"""

import argparse
import logging
import os
import sqlite3
import sys

from backup_db import backup_db, DEFAULT_DB
from text_normalizer import normalize_pet_name
from backfill_v39_form_uid_and_form_type import fix_form_type_and_is_primary_form


# ══════════════════════════════════════════════════════════════
# 常量
# ══════════════════════════════════════════════════════════════

# 用户提供的 4 条 nrc 链接（按 form_uid 定位；overrides 表无 pokedex_no 列）
TARGET_LINKS = {
    # 280 墨鱿士
    'daf26ead2f535069': 'https://wiki.biligame.com/nrc/%E5%A2%A8%E9%B1%BF%E5%A3%AB',
    # 286 圣剑-Ⅹ（bwiki 页面 slug 为半角 X，URL 保持原样）
    'd190a957f54e794f': 'https://wiki.biligame.com/nrc/%E5%9C%A3%E5%89%91-X',
    # 441 宝藏小狐
    'fea823c1ed1fe2ba': 'https://wiki.biligame.com/nrc/%E5%AE%9D%E8%97%8F%E5%B0%8F%E7%8B%90',
    # 442 宝藏沙狐
    '50290578e38320e6': 'https://wiki.biligame.com/nrc/%E5%AE%9D%E8%97%8F%E6%B2%99%E7%8B%90',
}


def setup_logging(verbose: bool = False) -> logging.Logger:
    """配置日志：控制台 + 文件（文件创建失败仅告警，不中断）。"""
    log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format=log_fmt,
        datefmt=log_datefmt,
    )
    logger = logging.getLogger('backfill_primary_form_and_chain_fixes')
    log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)),
        'backfill_primary_form_and_chain_fixes.log',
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
# 任务 1：is_primary_form / form_type（复用 v39 迁移逻辑）
# ══════════════════════════════════════════════════════════════

def preview_primary_form(conn: sqlite3.Connection, logger: logging.Logger) -> None:
    """事务内回读：统计主形态选择结果，并标出「与 rowid 首个非 leader 偏离」的图鉴号。

    偏离 = 规则 1/2/3（form_name 空 / 匹配 pet_name / 含「本来」）先于规则 4 命中。
    仅作人工复核参考，不影响落库。
    """
    rows = conn.execute(
        'SELECT pokedex_no, form_uid, pet_name, form_name, form_type, is_primary_form '
        'FROM pet_forms ORDER BY pokedex_no, rowid'
    ).fetchall()

    by_no = {}
    for r in rows:
        by_no.setdefault(r['pokedex_no'], []).append(r)

    single = multi = 0
    no_primary = []
    divergence = []
    for no, forms in by_no.items():
        non_leader = [f for f in forms if f['form_type'] != 'leader']
        chosen = [f for f in non_leader if f['is_primary_form'] == 1]
        if len(non_leader) == 0:
            no_primary.append(no)
            continue
        if len(non_leader) == 1:
            single += 1
        else:
            multi += 1
        if len(chosen) != 1:
            no_primary.append(no)
            continue
        if len(non_leader) > 1 and chosen[0]['form_uid'] != non_leader[0]['form_uid']:
            divergence.append((no, chosen[0]['form_name'], non_leader[0]['form_name']))

    logger.info(f'  单形态图鉴号={single}  多形态图鉴号={multi}')
    logger.info(f'  主形态「非 rowid 首个」的图鉴号={len(divergence)}（规则 1-3 命中，需人工确认）')
    for no, c, r0 in divergence:
        logger.info(f'    no={no} 选中={c!r}  rowid首个={r0!r}')
    if no_primary:
        logger.warning(
            f'  ⚠️ 未得到唯一主形态的图鉴号 {len(no_primary)} 个（全 leader 或无形态）: {no_primary}'
        )


# ══════════════════════════════════════════════════════════════
# 任务 2：链节点名归一为全角
# ══════════════════════════════════════════════════════════════

def normalize_chain_node_names(conn: sqlite3.Connection, logger: logging.Logger) -> int:
    """将 pet_evolution_chain.node_name 归一为全角（拉丁罗马数字→Unicode）。

    主键 = (form_uid, branch, sort_order)，按主键定位更新。
    仅改 node_name，不动 bwiki_link（URL 的 slug 与实际页面一致，不随字形归一）。
    返回更新行数。
    """
    rows = conn.execute(
        'SELECT form_uid, branch, sort_order, node_name FROM pet_evolution_chain'
    ).fetchall()

    changed = 0
    for r in rows:
        old = r['node_name']
        new = normalize_pet_name(old)
        if new == old:
            continue
        conn.execute(
            'UPDATE pet_evolution_chain SET node_name = ? '
            'WHERE form_uid = ? AND branch = ? AND sort_order = ?',
            (new, r['form_uid'], r['branch'], r['sort_order']),
        )
        logger.info(
            f"  节点名归一: {old!r} → {new!r} "
            f"(form_uid={r['form_uid']} branch={r['branch']} sort_order={r['sort_order']})"
        )
        changed += 1

    if changed == 0:
        logger.info('  无需归一（全表 node_name 已为全角写法）')
    return changed


# ══════════════════════════════════════════════════════════════
# 任务 3：补齐悬空 bwiki_link
# ══════════════════════════════════════════════════════════════

def fill_missing_bwiki_links(conn: sqlite3.Connection, logger: logging.Logger) -> int:
    """补齐 pet_form_manual_overrides.bwiki_link 的空值（仅 4 条，按 form_uid）。

    - 目标行 link 为空 → 写入
    - 目标行 link 已有值 → 不覆盖，告警
    - 目标 form_uid 不存在 → 告警
    返回写入行数。
    """
    filled = 0
    for form_uid, link in TARGET_LINKS.items():
        row = conn.execute(
            'SELECT bwiki_link, pet_name, form_name '
            'FROM pet_form_manual_overrides WHERE form_uid = ?',
            (form_uid,),
        ).fetchone()
        if row is None:
            logger.warning(f'  ⚠️ form_uid={form_uid} 在 overrides 表不存在，跳过')
            continue
        cur_link = row['bwiki_link']
        if cur_link not in (None, ''):
            if cur_link != link:
                logger.warning(
                    f"  ⚠️ form_uid={form_uid} ({row['pet_name']}/{row['form_name']}) "
                    f'已有 link，不覆盖: {cur_link!r}'
                )
            continue
        conn.execute(
            'UPDATE pet_form_manual_overrides SET bwiki_link = ? WHERE form_uid = ?',
            (link, form_uid),
        )
        logger.info(
            f"  补 link: form_uid={form_uid} ({row['pet_name']}/{row['form_name'] or '(空)'}) → {link}"
        )
        filled += 1

    if filled == 0:
        logger.info('  无需补 link（4 条目标链接均已存在）')
    return filled


def report_rocom_domain(conn: sqlite3.Connection, logger: logging.Logger) -> None:
    """只读统计：overrides 表中 `rocom` 域链接条数（旧域名，待后续定界修复）。"""
    rows = conn.execute(
        "SELECT COUNT(*) c FROM pet_form_manual_overrides WHERE bwiki_link LIKE '%rocom%'"
    ).fetchone()
    empty = conn.execute(
        "SELECT COUNT(*) c FROM pet_form_manual_overrides "
        "WHERE bwiki_link IS NULL OR bwiki_link = ''"
    ).fetchone()
    logger.info(f'  [只读统计] rocom 域链接 = {rows["c"]} 条（本轮不修，待定界）')
    logger.info(f'  [只读统计] link 为空 = {empty["c"]} 条')


# ══════════════════════════════════════════════════════════════
# 校验
# ══════════════════════════════════════════════════════════════

def verify(conn: sqlite3.Connection, logger: logging.Logger) -> bool:
    """落库后校验三项修复是否达标。"""
    ok = True

    # 1. 每个图鉴号最多 1 条 is_primary_form=1
    # 注意：别名禁止用 `hp`（pet_forms 存在真实 `hp` 列，HAVING 会解析到该列而失效）。
    bad = conn.execute(
        """SELECT pokedex_no, SUM(CASE WHEN is_primary_form=1 THEN 1 ELSE 0 END) AS pri_cnt
           FROM pet_forms GROUP BY pokedex_no HAVING pri_cnt > 1"""
    ).fetchall()
    if bad:
        ok = False
        logger.error(f'❌ 有 {len(bad)} 个图鉴号存在多条 is_primary_form=1')
    total_primary = conn.execute(
        'SELECT COUNT(*) c FROM pet_forms WHERE is_primary_form = 1'
    ).fetchone()['c']
    logger.info(f'  is_primary_form=1 行数 = {total_primary}')

    # 2. node_name 无半角罗马数字
    leftovers = conn.execute(
        """SELECT DISTINCT node_name FROM pet_evolution_chain
           WHERE node_name LIKE '%-%' AND node_name NOT LIKE '%－%'"""
    ).fetchall()
    half = [r['node_name'] for r in leftovers if '-X' in r['node_name'] or '-V' in r['node_name']]
    if half:
        ok = False
        logger.error(f'❌ 仍存在半角罗马数字节点名: {half}')
    else:
        logger.info('  ✅ 链节点名无半角罗马数字残留')

    # 3. 4 条目标 link 均已存在
    unfilled = []
    for form_uid, link in TARGET_LINKS.items():
        row = conn.execute(
            'SELECT bwiki_link FROM pet_form_manual_overrides WHERE form_uid = ?',
            (form_uid,),
        ).fetchone()
        if row is None or row['bwiki_link'] != link:
            unfilled.append(form_uid)
    if unfilled:
        ok = False
        logger.error(f'❌ 以下 form_uid 的 link 未就位: {unfilled}')
    else:
        logger.info('  ✅ 4 条目标 bwiki_link 均已就位')

    return ok


# ══════════════════════════════════════════════════════════════
# 入口
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='三项数据修复：is_primary_form 落库 + 链节点名全角归一 + 补 bwiki_link'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--dry-run', action='store_true',
                        help='预览模式：事务内执行后回读预览再回滚，不写入、不备份')
    parser.add_argument('--verbose', action='store_true', help='输出 DEBUG 日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    logger.info('=' * 66)
    logger.info('backfill_primary_form_and_chain_fixes.py 启动')
    logger.info('=' * 66)
    logger.info(f'数据库: {args.db}')
    logger.info(f'模式: {"dry-run（预览，回滚）" if args.dry_run else "正式执行"}')

    if not os.path.exists(args.db):
        logger.error(f'数据库文件不存在: {args.db}')
        sys.exit(1)

    if not args.dry_run:
        backup_path = backup_db(args.db, logger)
        if backup_path:
            logger.info(f'已备份数据库到: {backup_path}')
        else:
            logger.warning('备份失败，但继续执行（可用 --dry-run 先行预览）')

    conn = sqlite3.connect(args.db, isolation_level=None)
    conn.row_factory = sqlite3.Row

    try:
        conn.execute('BEGIN')

        logger.info('── 任务 1：is_primary_form / form_type（rowid 排序键）──')
        ft_changes, set_1, set_0 = fix_form_type_and_is_primary_form(conn, logger)
        logger.info(f'  form_type 修正={ft_changes}  设为1={set_1}  设为0={set_0}')
        preview_primary_form(conn, logger)

        logger.info('── 任务 2：链节点名全角归一 ──')
        n_norm = normalize_chain_node_names(conn, logger)
        logger.info(f'  归一 {n_norm} 行')

        logger.info('── 任务 3：补齐 4 条 bwiki_link ──')
        n_link = fill_missing_bwiki_links(conn, logger)
        logger.info(f'  补入 {n_link} 行')
        report_rocom_domain(conn, logger)

        # 事务内校验（校验读的是未提交数据）
        logger.info('── 校验 ──')
        valid = verify(conn, logger)

        if args.dry_run:
            conn.execute('ROLLBACK')
            logger.info('【DryRun】已回滚，数据库未改动')
        else:
            if not valid:
                conn.execute('ROLLBACK')
                logger.error('校验未通过，已回滚')
                sys.exit(1)
            conn.execute('COMMIT')
            logger.info('✅ 事务已提交（COMMIT）')

        logger.info('=' * 66)
        logger.info('完成')
        logger.info('=' * 66)

    except Exception as e:
        try:
            conn.execute('ROLLBACK')
        except Exception:
            pass
        logger.error(f'执行失败，事务已回滚: {e}', exc_info=True)
        sys.exit(1)
    finally:
        conn.close()


if __name__ == '__main__':
    main()
