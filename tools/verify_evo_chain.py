"""进化链验证脚本：验证数据库中进化链数据的完整性和一致性。

支持两种模式：
  1. 在线模式（默认）：对比 Bwiki 解析值和数据库已有值，标注差异
  2. 离线模式（--offline）：仅验证数据库内部一致性，无需网络访问

离线模式适用于 CI 集成，检查项：
  - evolution_stage 是否连续（1,2,3,... 无跳跃）
  - evolves_from_id 是否指向前一阶的形态
  - 第一阶的 evolves_from_id 是否为 NULL
  - evolves_from_id 指向的形态是否存在于同一 family

在线模式额外检查：
  - 数据库 evolution_stage 与 Bwiki 解析值是否一致
  - 数据库 evolve_level 与 Bwiki 解析值是否一致

退出码：
  0 = 全部通过
  1 = 发现错误/差异
  2 = 脚本执行异常

输出格式：
  --format text  人类可读的文本输出（默认）
  --format json  机器可读的 JSON 输出（适用于 CI 解析）

用法：
  python tools/verify_evo_chain.py                     # 在线验证全部精灵
  python tools/verify_evo_chain.py --offline            # 离线验证（CI 友好）
  python tools/verify_evo_chain.py --offline --format json  # CI 集成
  python tools/verify_evo_chain.py --pokedex-no 107     # 只验证指定编号
  python tools/verify_evo_chain.py --dry-run            # 只解析不写库，仅对比
"""
import argparse
import json
import sqlite3
import sys
import os
import logging
import requests
from pathlib import Path
from datetime import datetime

# 添加 tools 目录到 path（在线模式复用 bwiki_common.py 的函数）
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# 在线模式依赖（延迟导入，离线模式不需要网络请求相关函数）
try:
    from bwiki_common import (
        create_session, fetch_page, parse_basic_info_from_html, PET_FILTER_URL
    )
    _HAS_ONLINE_DEPS = True
except ImportError:
    _HAS_ONLINE_DEPS = False

DB_PATH = Path(r'D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite')


def setup_logging(verbose=False):
    level = logging.DEBUG if verbose else logging.INFO
    fmt = '%(asctime)s [%(levelname)s] %(message)s'
    logging.basicConfig(level=level, format=fmt, datefmt='%H:%M:%S')
    return logging.getLogger()


def verify_family_chain(cur, pno_list, logger):
    """验证同一 family 的进化链是否连续、evolves_from_id 是否正确。

    检查项：
    1. evolution_stage 是否连续（1,2,3,... 无跳跃）
    2. evolves_from_id 是否指向同一 family 内的形态
    3. 第一阶的 evolves_from_id 是否为 NULL
    4. evolves_from_id 指向的形态的 evolution_stage 是否为当前形态的前一阶

    注意：同一 family 内的精灵可以有不同的 pokedex_no（如 3→4→5 是同一家族），
    因此 evolves_from_id 可以跨 pokedex_no，只要在同一 family 内即可。
    """
    errors = []

    # 收集该 family 所有 pokedex_no 的形态
    # v37 ID 策略重构：pet_forms 表已移除 id 列，主键改为 form_uid（TEXT）；
    # evolves_from_id 已重命名为 evolves_from_uid（引用 form_uid）
    all_forms = []
    for pno in pno_list:
        cur.execute(
            'SELECT form_uid, pet_name, form_type, form_name, evolution_stage, '
            'evolves_from_uid FROM pet_forms WHERE pokedex_no=? '
            'ORDER BY evolution_stage, form_type',
            (pno,)
        )
        rows = cur.fetchall()
        all_forms.extend(rows)

    if not all_forms:
        return errors

    # family 内所有形态 ID 集合
    family_form_ids = {r[0] for r in all_forms}

    # 按 pokedex_no 分组检查 evolution_stage 连续性
    for pno in pno_list:
        pno_forms = [r for r in all_forms if r[0] in family_form_ids]
        # 取该 pokedex_no 下的形态
        cur.execute(
            'SELECT form_uid, evolution_stage FROM pet_forms WHERE pokedex_no=? '
            'ORDER BY evolution_stage',
            (pno,)
        )
        pno_rows = cur.fetchall()
        stages = sorted(set(r[1] for r in pno_rows if r[1] is not None))
        if stages:
            expected = list(range(1, max(stages) + 1))
            if stages != expected:
                errors.append({
                    'level': 'warning',
                    'pokedex_no': pno,
                    'field': 'evolution_stage',
                    'message': f'evolution_stage 不连续 (实际={stages}, 期望={expected})',
                })

    # 检查第一阶 evolves_from_uid
    first_stage_forms = [r for r in all_forms if r[4] == 1]
    for r in first_stage_forms:
        if r[5] is not None:
            errors.append({
                'level': 'warning',
                'pokedex_no': None,
                'form_id': r[0],
                'form_name': r[1],
                'field': 'evolves_from_uid',
                'message': f'第一阶形态 {r[1]}(form_uid={r[0]}) 的 evolves_from_uid={r[5]} (应为 NULL)',
            })

    # 检查 evolves_from_uid 是否指向同一 family 内的形态
    for r in all_forms:
        if r[5] is not None and r[5] not in family_form_ids:
            errors.append({
                'level': 'error',
                'pokedex_no': None,
                'form_id': r[0],
                'form_name': r[1],
                'field': 'evolves_from_uid',
                'message': f'{r[1]}(form_uid={r[0]}) 的 evolves_from_uid={r[5]} 不在同一 family 内',
            })

    # 检查 evolves_from_uid 指向的形态的 stage 是否为当前形态的前一阶
    form_id_to_stage = {r[0]: r[4] for r in all_forms}
    for r in all_forms:
        if r[5] is not None and r[4] is not None and r[5] in form_id_to_stage:
            target_stage = form_id_to_stage[r[5]]
            if target_stage is not None and target_stage != r[4] - 1:
                errors.append({
                    'level': 'warning',
                    'pokedex_no': None,
                    'form_id': r[0],
                    'form_name': r[1],
                    'field': 'evolves_from_uid',
                    'message': (
                        f'{r[1]}(form_uid={r[0]}, stage={r[4]}) 的 evolves_from_uid={r[5]} '
                        f'指向 stage={target_stage} (期望 stage={r[4]-1})'
                    ),
                })

    return errors


def verify_offline(db_path, pokedex_filter, logger):
    """离线模式：仅验证数据库内部一致性，无需网络。

    检查所有 family 的进化链连续性、evolves_from_id 引用完整性。

    Returns:
        dict: 验证结果，含 stats 和 errors 列表
    """
    conn = sqlite3.connect(db_path, timeout=30)
    cur = conn.cursor()

    # 获取所有 family_id
    cur.execute('SELECT DISTINCT family_id FROM pet_forms WHERE family_id IS NOT NULL')
    family_ids = [r[0] for r in cur.fetchall()]

    all_errors = []
    families_checked = 0

    for fid in family_ids:
        cur.execute(
            'SELECT DISTINCT pokedex_no FROM pet_forms WHERE family_id=? '
            'ORDER BY pokedex_no',
            (fid,)
        )
        pno_list = [r[0] for r in cur.fetchall()]
        if pokedex_filter:
            pno_list = [p for p in pno_list if p in pokedex_filter]
        if not pno_list:
            continue

        errors = verify_family_chain(cur, pno_list, logger)
        all_errors.extend(errors)
        families_checked += 1

    # 额外检查：evolves_from_uid 跨 family 引用
    # v37 ID 策略重构：evolves_from_id → evolves_from_uid（TEXT），JOIN 条件改为 pf2.form_uid
    cur.execute(
        'SELECT pf1.form_uid, pf1.pokedex_no, pf1.pet_name, pf1.evolves_from_uid, '
        'pf2.pokedex_no AS target_pno, pf1.family_id, pf2.family_id AS target_family '
        'FROM pet_forms pf1 '
        'LEFT JOIN pet_forms pf2 ON pf1.evolves_from_uid = pf2.form_uid '
        'WHERE pf1.evolves_from_uid IS NOT NULL '
        'AND pf2.family_id IS NOT NULL '
        'AND pf1.family_id != pf2.family_id'
    )
    cross_family = cur.fetchall()
    for row in cross_family:
        all_errors.append({
            'level': 'error',
            'pokedex_no': row[1],
            'form_id': row[0],
            'form_name': row[2],
            'field': 'evolves_from_uid',
            'message': (
                f'跨 family 引用: evolves_from_uid={row[3]} 指向 '
                f'family_id={row[6]} (当前 family_id={row[5]})'
            ),
        })

    conn.close()

    error_count = sum(1 for e in all_errors if e['level'] == 'error')
    warning_count = sum(1 for e in all_errors if e['level'] == 'warning')

    result = {
        'mode': 'offline',
        'timestamp': datetime.now().isoformat(timespec='seconds'),
        'families_checked': families_checked,
        'stats': {
            'errors': error_count,
            'warnings': warning_count,
            'total_issues': len(all_errors),
        },
        'issues': all_errors,
        'passed': error_count == 0,
    }

    return result


def main():
    parser = argparse.ArgumentParser(
        description='验证进化链数据：支持离线内部一致性验证和在线 Bwiki 对比'
    )
    parser.add_argument('--db', default=str(DB_PATH), help='数据库路径')
    parser.add_argument('--pokedex-no', default=None,
                        help='只验证指定图鉴编号（逗号分隔多个）')
    parser.add_argument('--dry-run', action='store_true',
                        help='只解析不写库，仅对比输出')
    parser.add_argument('--offline', action='store_true',
                        help='离线模式：仅验证数据库内部一致性（CI 友好，无需网络）')
    parser.add_argument('--format', choices=['text', 'json'], default='text',
                        dest='output_format',
                        help='输出格式: text=人类可读（默认）, json=机器可读（CI）')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)

    # 解析 pokedex_no 过滤
    pokedex_filter = None
    if args.pokedex_no:
        pokedex_filter = set(int(x.strip()) for x in args.pokedex_no.split(',') if x.strip())

    # ── 离线模式 ──
    if args.offline:
        logger.info('=' * 60)
        logger.info(f'进化链验证（离线模式）启动 {datetime.now().isoformat(timespec="seconds")}')

        result = verify_offline(args.db, pokedex_filter, logger)

        # 文本输出
        if args.output_format == 'text':
            logger.info('-' * 40)
            logger.info(f'已验证 {result["families_checked"]} 个家族')
            if result['issues']:
                for issue in result['issues'][:50]:
                    icon = '❌' if issue['level'] == 'error' else '⚠️'
                    pno = issue.get('pokedex_no', '?')
                    msg = issue['message']
                    logger.info(f'  {icon} pokedex_no={pno}: {msg}')
                if len(result['issues']) > 50:
                    logger.info(f'  ... 共 {len(result["issues"])} 个问题，仅显示前 50 个')
            else:
                logger.info('✅ 所有家族进化链连续性正常')

            logger.info('=' * 60)
            logger.info(f'验证完成: errors={result["stats"]["errors"]}, '
                        f'warnings={result["stats"]["warnings"]}')

        # JSON 输出
        elif args.output_format == 'json':
            print(json.dumps(result, ensure_ascii=False, indent=2))

        sys.exit(0 if result['passed'] else 1)

    # ── 在线模式（原有逻辑，保留 Bwiki 对比）──
    if not _HAS_ONLINE_DEPS:
        print('错误：在线模式需要 bwiki_common.py 中的函数，但导入失败。'
              '请使用 --offline 模式或检查依赖。', file=sys.stderr)
        sys.exit(2)

    logger.info('=' * 60)
    logger.info(f'进化链验证启动 {datetime.now().isoformat(timespec="seconds")}')

    conn = sqlite3.connect(args.db, timeout=30)
    cur = conn.cursor()

    # 查询所有精灵
    cur.execute(
        'SELECT DISTINCT pokedex_no, pet_name, bwiki_link FROM pet_forms '
        'ORDER BY pokedex_no'
    )
    all_pets = cur.fetchall()

    if pokedex_filter:
        all_pets = [p for p in all_pets if p[0] in pokedex_filter]

    logger.info(f'待验证精灵: {len(all_pets)} 个')

    # 创建 session
    session = create_session()

    stats = {'match': 0, 'diff': 0, 'error': 0, 'skip': 0}
    all_diffs = []

    for i, (pno, pet_name, bwiki_link) in enumerate(all_pets, 1):
        if not bwiki_link:
            logger.debug(f'[{i}/{len(all_pets)}] pokedex_no={pno} {pet_name}: 无 bwiki_link，跳过')
            stats['skip'] += 1
            continue

        logger.debug(f'[{i}/{len(all_pets)}] 验证 pokedex_no={pno} {pet_name}')

        # 抓取 Bwiki 页面
        html = fetch_page(session, bwiki_link, logger, retry=1)
        if not html:
            logger.warning(f'  无法抓取页面: {bwiki_link}')
            stats['skip'] += 1
            continue

        # 解析
        parsed = parse_basic_info_from_html(html, pet_name)

        # 查询数据库当前值
        # v37 ID 策略重构：id 列已移除，改用 form_uid（TEXT）
        cur.execute(
            'SELECT form_uid, evolution_stage, evolve_level, evolve_condition '
            'FROM pet_forms WHERE pokedex_no=? AND pet_name=?',
            (pno, pet_name)
        )
        db_row = cur.fetchone()
        if not db_row:
            stats['skip'] += 1
            continue

        db_uid, db_stage, db_level, db_cond = db_row
        bwiki_stage = None
        bwiki_level = parsed.get('evolve_level', '') or None

        # 从 pet_stage 推导 Bwiki 的 evolution_stage
        pet_stage = parsed.get('pet_stage', '')
        STAGE_MAP = {'Ⅰ阶': 1, 'Ⅱ阶': 2, 'Ⅲ阶': 3, 'Ⅳ阶': 4, 'Ⅴ阶': 5, 'Ⅵ阶': 6}
        bwiki_stage = STAGE_MAP.get(pet_stage)

        # 对比
        diffs = []
        if bwiki_stage is not None and db_stage != bwiki_stage:
            diffs.append(f'evolution_stage: DB={db_stage} vs Bwiki={bwiki_stage}')
        if bwiki_level and db_level != bwiki_level:
            diffs.append(f'evolve_level: DB={db_level!r} vs Bwiki={bwiki_level!r}')

        if diffs:
            stats['diff'] += 1
            diff_msg = f'  ⚠️  pokedex_no={pno} {pet_name} (form_uid={db_uid}): ' + '; '.join(diffs)
            all_diffs.append(diff_msg)
            logger.info(diff_msg)
        else:
            stats['match'] += 1

    # 家族连续性验证（在线模式也运行内部一致性检查）
    logger.info('-' * 40)
    logger.info('家族进化链连续性验证')

    offline_result = verify_offline(args.db, pokedex_filter, logger)

    if offline_result['issues']:
        logger.info(f'发现 {len(offline_result["issues"])} 个家族连续性问题:')
        for issue in offline_result['issues'][:50]:
            icon = '❌' if issue['level'] == 'error' else '⚠️'
            pno = issue.get('pokedex_no', '?')
            msg = issue['message']
            logger.info(f'  {icon} pokedex_no={pno}: {msg}')
    else:
        logger.info('✅ 所有家族进化链连续性正常')

    conn.close()

    # 汇总
    has_errors = stats['diff'] > 0 or offline_result['stats']['errors'] > 0

    if args.output_format == 'json':
        online_result = {
            'mode': 'online',
            'timestamp': datetime.now().isoformat(timespec='seconds'),
            'stats': stats,
            'diffs': all_diffs,
            'offline_checks': offline_result,
            'passed': not has_errors,
        }
        print(json.dumps(online_result, ensure_ascii=False, indent=2))
    else:
        logger.info('=' * 60)
        logger.info(f'验证完成:')
        logger.info(f'  ✅ 一致: {stats["match"]}')
        logger.info(f'  ⚠️  差异: {stats["diff"]}')
        logger.info(f'  ❌ 链错误: {offline_result["stats"]["errors"]}')
        logger.info(f'  ⏭️  跳过: {stats["skip"]}')

        if all_diffs:
            logger.info('\n=== 所有差异明细 ===')
            for d in all_diffs:
                logger.info(d)

    sys.exit(1 if has_errors else 0)


if __name__ == '__main__':
    main()
