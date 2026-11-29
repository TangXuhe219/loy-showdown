# -*- coding: utf-8 -*-
"""全局重算 family_id（按图鉴顺序排列）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
种子库 pet_forms.family_id 字段被多个不同版本脚本写入过：
- update_bwiki_data.py 并查集生成纯数字（如 "3", "176"）
- fix_evo_chain_348.py 生成 "family_N"（仅 348-440 范围）
- fix_evo_chain_comprehensive.py 用旧字段 evolves_from_id（v37 之后失效）

导致：
1. 格式混乱（"family_N" 与纯数字并存）
2. 同 pokedex_no 归入多个家族（pno=11 鸭吉吉有 7 个 family_id）
3. 编号不按图鉴顺序
4. pets.json 与种子库不一致（App 重导时覆盖修复值）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
修复算法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1. 读取所有 pet_forms 行（form_uid, pokedex_no, evolves_from_uid）
2. 并查集分组：
   a. 按 evolves_from_uid 合并（父→子，构建进化链）
   b. 按 pokedex_no 兜底合并（确保同 pno 的所有形态归入同一家族）
3. 按 min(pokedex_no) 升序排列所有分组
4. 分配 family_id：family_1, family_2, ..., family_N
   - family_1 = min_pno 最小的家族（迪莫家族，pno=1）
   - family_2 = min_pno 第二小的家族（喵喵家族，pno=2）
   - ...
5. 同组所有形态（含 default/variant/leader）共享同一个 family_id
6. 单事务写入数据库

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
安全要求
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- 红线字段（pokedex_no / pet_name / form_name）绝对不可修改
- 单事务执行（BEGIN/COMMIT/ROLLBACK），异常整体回滚
- 导入前调用 backup_db 备份（dry-run 跳过）
- 支持 --dry-run（仅预览不写入）

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    # 预览（不写入）
    python tools/rebuild_family_id_global.py --dry-run

    # 正式执行（自动备份 + 单事务）
    python tools/rebuild_family_id_global.py

    # 指定数据库
    python tools/rebuild_family_id_global.py --db path/to/db.sqlite
"""
import argparse
import logging
import sqlite3
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

# 复用同目录的备份模块
sys.path.insert(0, str(Path(__file__).resolve().parent))
from backup_db import backup_db  # noqa: E402

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'

LOG_FILE = PROJECT_ROOT / 'tools' / 'rebuild_family_id_global.log'


def setup_logging(verbose: bool = False) -> logging.Logger:
    level = logging.DEBUG if verbose else logging.INFO
    fmt = '%(asctime)s [%(levelname)s] %(message)s'
    datefmt = '%H:%M:%S'
    logging.basicConfig(level=level, format=fmt, datefmt=datefmt)
    logger = logging.getLogger('rebuild_family_id')
    try:
        fh = logging.FileHandler(str(LOG_FILE), encoding='utf-8')
        fh.setLevel(level)
        fh.setFormatter(logging.Formatter(fmt, datefmt=datefmt))
        logging.getLogger().addHandler(fh)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {LOG_FILE}: {e}，仅输出到控制台')
    return logger


# ══════════════════════════════════════════════════════════════
# 并查集
# ══════════════════════════════════════════════════════════════

class UnionFind:
    """并查集，支持路径压缩。"""

    def __init__(self):
        self.parent: dict[str, str] = {}

    def find(self, x: str) -> str:
        if x not in self.parent:
            self.parent[x] = x
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, x: str, y: str) -> None:
        rx, ry = self.find(x), self.find(y)
        if rx != ry:
            self.parent[rx] = ry


# ══════════════════════════════════════════════════════════════
# 阶段 A：数据加载
# ══════════════════════════════════════════════════════════════

def load_forms(conn: sqlite3.Connection, logger: logging.Logger):
    """读取所有 pet_forms 行。

    返回 list of dict，每个 dict 含：
      form_uid, pokedex_no, pet_name, form_name, form_type, evolves_from_uid,
      family_id_old
    """
    cur = conn.cursor()
    # 检查 family_id 列是否存在
    cur.execute('PRAGMA table_info(pet_forms)')
    cols = [r[1] for r in cur.fetchall()]
    if 'family_id' not in cols:
        logger.error('#SYS_ERROR pet_forms 表无 family_id 列')
        sys.exit(2)
    if 'evolves_from_uid' not in cols:
        logger.error('#SYS_ERROR pet_forms 表无 evolves_from_uid 列（v37+ 字段）')
        sys.exit(2)

    cur.execute(
        'SELECT form_uid, pokedex_no, pet_name, form_name, form_type, '
        'evolves_from_uid, family_id FROM pet_forms '
        'ORDER BY pokedex_no, form_name'
    )
    forms = []
    for row in cur.fetchall():
        forms.append({
            'form_uid': row[0],
            'pokedex_no': row[1],
            'pet_name': row[2],
            'form_name': row[3] or '',
            'form_type': row[4] or 'default',
            'evolves_from_uid': row[5],
            'family_id_old': row[6],
            'family_id_new': None,  # 待分配
        })
    logger.info(f'阶段A: 加载 {len(forms)} 个形态')
    return forms


# ══════════════════════════════════════════════════════════════
# 阶段 B：并查集分组
# ══════════════════════════════════════════════════════════════

def build_groups(forms, logger):
    """并查集分组：evolves_from_uid 链 + 同 pokedex_no 兜底。

    返回 groups: list of list of form dict，按 min(pokedex_no) 升序排列。
    """
    uf = UnionFind()
    uid_set = {f['form_uid'] for f in forms}

    # 1. 按 evolves_from_uid 合并（父→子）
    evo_merge_count = 0
    for f in forms:
        uid = f['form_uid']
        evo_from = f['evolves_from_uid']
        if evo_from and evo_from in uid_set:
            uf.union(uid, evo_from)
            evo_merge_count += 1
    logger.info(f'阶段B: evolves_from_uid 合并 {evo_merge_count} 条边')

    # 2. 按 pokedex_no 兜底合并（确保同 pno 的所有形态归入同一家族）
    pno_to_uids = defaultdict(list)
    for f in forms:
        pno_to_uids[f['pokedex_no']].append(f['form_uid'])
    pno_merge_count = 0
    for pno, uids in pno_to_uids.items():
        if len(uids) > 1:
            base = uids[0]
            for u in uids[1:]:
                if uf.find(base) != uf.find(u):
                    uf.union(base, u)
                    pno_merge_count += 1
    logger.info(f'阶段B: 同 pokedex_no 兜底合并 {pno_merge_count} 条边')

    # 3. 收集分组
    root_to_members = defaultdict(list)
    for f in forms:
        root = uf.find(f['form_uid'])
        root_to_members[root].append(f)

    groups = list(root_to_members.values())
    # 4. 按 min(pokedex_no) 升序排列（图鉴顺序）
    groups.sort(key=lambda members: min(m['pokedex_no'] for m in members))

    logger.info(f'阶段B: 分组完成，共 {len(groups)} 个家族')
    return groups


# ══════════════════════════════════════════════════════════════
# 阶段 C：分配 family_id
# ══════════════════════════════════════════════════════════════

def assign_family_ids(groups, logger):
    """按 min(pokedex_no) 升序分配 family_1, family_2, ..., family_N。

    返回变更统计 dict。
    """
    changes = 0
    for idx, members in enumerate(groups, start=1):
        family_id = f'family_{idx}'
        for m in members:
            m['family_id_new'] = family_id
            if m['family_id_new'] != m['family_id_old']:
                changes += 1

    logger.info(f'阶段C: 分配 family_1..family_{len(groups)}，'
                f'变更 {changes} 行（共 {sum(len(m) for m in groups)} 行）')
    return {
        'total_groups': len(groups),
        'total_forms': sum(len(m) for m in groups),
        'changes': changes,
    }


# ══════════════════════════════════════════════════════════════
# 阶段 D：报告输出
# ══════════════════════════════════════════════════════════════

def print_summary(groups, stats, logger):
    """输出修复摘要 + 前 20 个家族明细。"""
    logger.info('=' * 70)
    logger.info('修复摘要：')
    logger.info(f'  总家族数: {stats["total_groups"]}')
    logger.info(f'  总形态数: {stats["total_forms"]}')
    logger.info(f'  变更行数: {stats["changes"]}')
    logger.info('=' * 70)
    logger.info('\n按 min(pokedex_no) 排序的前 20 个家族：')
    logger.info(f'  {"family_id":<12} | {"min_pno":>6} | {"max_pno":>6} | '
                f'{"count":>5} | pokedex_nos | sample_names')
    logger.info('  ' + '-' * 80)
    for idx, members in enumerate(groups[:20], start=1):
        pnos = sorted(set(m['pokedex_no'] for m in members))
        names = sorted(set(m['pet_name'] for m in members))[:3]
        logger.info(f'  family_{idx:<5} | {pnos[0]:>6} | {pnos[-1]:>6} | '
                    f'{len(members):>5} | {pnos} | {names}')

    # 格式统一性检查
    logger.info('\n格式统一性检查：')
    all_new_ids = [m['family_id_new'] for g in groups for m in g]
    non_standard = [fid for fid in set(all_new_ids)
                    if not (fid.startswith('family_') and
                            fid[7:].isdigit())]
    if non_standard:
        logger.error(f'  ❌ 存在非标准格式 family_id: {non_standard[:10]}')
    else:
        logger.info(f'  ✅ 所有 family_id 均为 family_N 标准格式')

    # 同 pokedex_no 一致性检查
    pno_to_families = defaultdict(set)
    for g in groups:
        for m in g:
            pno_to_families[m['pokedex_no']].add(m['family_id_new'])
    multi = {pno: fams for pno, fams in pno_to_families.items() if len(fams) > 1}
    if multi:
        logger.error(f'  ❌ 同 pokedex_no 归入多个家族: {len(multi)} 个')
        for pno, fams in sorted(multi.items())[:10]:
            logger.error(f'    pokedex_no={pno}: {fams}')
    else:
        logger.info(f'  ✅ 同 pokedex_no 的所有形态归入同一家族')

    # 编号连续性检查
    nums = sorted(int(fid[7:]) for fid in set(all_new_ids))
    expected = list(range(1, len(nums) + 1))
    if nums == expected:
        logger.info(f'  ✅ family_id 编号连续（family_1..family_{len(nums)}）且按图鉴顺序排列')
    else:
        logger.error(f'  ❌ family_id 编号不连续')


# ══════════════════════════════════════════════════════════════
# 阶段 E：变更应用（单事务）
# ══════════════════════════════════════════════════════════════

UPDATE_SQL = 'UPDATE pet_forms SET family_id = ? WHERE form_uid = ?'


def apply_changes(conn, forms, logger):
    """单事务应用全部变更。返回实际 UPDATE 行数。

    日志（A/B/C/D 四场景）：
      A类 #MAIN_SUCCESS：事务提交成功
      C类 #ROLLBACK：事务失败回滚
      D类 #SYS_ERROR：数据库异常
    """
    cur = conn.cursor()
    updated = 0
    try:
        cur.execute('BEGIN')
        for f in forms:
            if f['family_id_new'] == f['family_id_old']:
                continue
            cur.execute(UPDATE_SQL, (f['family_id_new'], f['form_uid']))
            if cur.rowcount > 0:
                updated += 1
        conn.commit()
        logger.info(f'#MAIN_SUCCESS 事务已提交（COMMIT），更新 {updated} 行')
    except sqlite3.Error as e:
        conn.rollback()
        logger.error(f'#ROLLBACK 事务失败，已回滚: {e}')
        sys.exit(1)
    except Exception as e:
        conn.rollback()
        logger.error(f'#SYS_ERROR 数据库执行异常: {e}')
        sys.exit(1)
    return updated


# ══════════════════════════════════════════════════════════════
# 阶段 F：验证
# ══════════════════════════════════════════════════════════════

def verify_post_fix(conn, forms, logger):
    """修复后验证。

    检查项：
      1. family_id 全部为 family_N 标准格式
      2. 同 pokedex_no 归入同一家族
      3. family_id 编号连续且按图鉴顺序
      4. 红线字段未变（pokedex_no/pet_name/form_name）
    """
    errors = []
    cur = conn.cursor()
    cur.execute(
        'SELECT form_uid, pokedex_no, pet_name, form_name, family_id '
        'FROM pet_forms'
    )
    after = {row[0]: row for row in cur.fetchall()}

    # 检查1: family_id 标准格式
    for uid, row in after.items():
        fid = row[4]
        if fid is None:
            errors.append(f'form_uid={uid} family_id 为 NULL')
            continue
        if not (isinstance(fid, str) and fid.startswith('family_') and
                fid[7:].isdigit()):
            errors.append(f'form_uid={uid} family_id={fid!r} 非标准格式')

    # 检查2: 同 pokedex_no 归入同一家族
    pno_to_fams = defaultdict(set)
    for uid, row in after.items():
        pno_to_fams[row[1]].add(row[4])
    for pno, fams in pno_to_fams.items():
        if len(fams) > 1:
            errors.append(f'pokedex_no={pno} 归入 {len(fams)} 个家族: {fams}')

    # 检查3: 编号连续
    all_fids = sorted({row[4] for row in after.values() if row[4]})
    nums = []
    for fid in all_fids:
        try:
            nums.append(int(fid[7:]))
        except (ValueError, IndexError):
            pass
    nums.sort()
    expected = list(range(1, len(nums) + 1))
    if nums != expected:
        errors.append(f'family_id 编号不连续: 期望 1..{len(nums)}，实际 {nums[:10]}...')

    # 检查4: 红线字段未变
    for f in forms:
        uid = f['form_uid']
        if uid not in after:
            errors.append(f'form_uid={uid} 修复后不存在')
            continue
        row = after[uid]
        if row[1] != f['pokedex_no']:
            errors.append(f'红线违规: form_uid={uid} pokedex_no '
                          f'{f["pokedex_no"]}→{row[1]}')
        if row[2] != f['pet_name']:
            errors.append(f'红线违规: form_uid={uid} pet_name '
                          f'{f["pet_name"]}→{row[2]}')
        if (row[3] or '') != f['form_name']:
            errors.append(f'红线违规: form_uid={uid} form_name '
                          f'{f["form_name"]}→{row[3]}')

    if errors:
        logger.error(f'  ❌ 验证失败: {len(errors)} 个错误')
        for e in errors[:30]:
            logger.error(f'    {e}')
        return {'passed': False, 'errors': errors}
    else:
        logger.info(f'  ✅ 验证通过: 0 错误')
        return {'passed': True, 'errors': []}


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def run(db_path, dry_run, skip_backup, logger):
    start_time = datetime.now()
    logger.info('=' * 70)
    logger.info(f'family_id 全局重算任务启动 {start_time.isoformat(timespec="seconds")}')
    logger.info(f'  数据库: {db_path}')
    logger.info(f'  dry_run={dry_run}, skip_backup={skip_backup}')
    logger.info('=' * 70)

    conn = sqlite3.connect(str(db_path), timeout=30)

    # 阶段 A：加载
    forms = load_forms(conn, logger)
    if not forms:
        logger.warning('#BIZ_EXCEPTION pet_forms 表为空，终止')
        conn.close()
        return {'passed': False, 'reason': 'no_data'}

    # 阶段 B：分组
    groups = build_groups(forms, logger)

    # 阶段 C：分配
    stats = assign_family_ids(groups, logger)

    # 阶段 D：报告
    print_summary(groups, stats, logger)

    if dry_run:
        logger.info('\n[dry-run] 预览完成，不写入 DB，不备份')
        conn.close()
        elapsed = (datetime.now() - start_time).total_seconds()
        logger.info(f'总耗时: {elapsed:.1f}s')
        return {'passed': True, 'stats': stats, 'dry_run': True}

    # 阶段 E：备份
    if not skip_backup:
        logger.info('-' * 70)
        logger.info('备份数据库...')
        backup_path = backup_db(str(db_path), logger, max_keep=5)
        if backup_path is None:
            logger.error('#SYS_ERROR 备份失败，为安全起见终止执行。'
                         '可使用 --skip-backup 跳过（不建议）')
            conn.close()
            sys.exit(1)
    else:
        logger.warning('已跳过备份（--skip-backup）')

    # 阶段 E：写入
    logger.info('-' * 70)
    logger.info('应用变更（单事务）...')
    updated = apply_changes(conn, forms, logger)

    # 阶段 F：验证
    logger.info('-' * 70)
    logger.info('修复后验证：')
    verify_result = verify_post_fix(conn, forms, logger)

    conn.close()
    elapsed = (datetime.now() - start_time).total_seconds()
    logger.info('=' * 70)
    logger.info(f'任务完成: 更新 {updated} 行，耗时 {elapsed:.1f}s')
    logger.info('=' * 70)
    return {
        'passed': verify_result['passed'],
        'stats': stats,
        'updated': updated,
        'elapsed': elapsed,
    }


def main():
    parser = argparse.ArgumentParser(
        description='全局重算 family_id（按图鉴顺序排列）',
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument('--dry-run', action='store_true',
                        help='预览模式：仅输出变更摘要，不写入 DB，不备份')
    parser.add_argument('--db', default=str(DEFAULT_DB),
                        help=f'SQLite 数据库路径（默认: {DEFAULT_DB}）')
    parser.add_argument('--skip-backup', action='store_true',
                        help='跳过自动备份（危险，不建议）')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    args = parser.parse_args()

    logger = setup_logging(args.verbose)
    try:
        result = run(
            db_path=Path(args.db),
            dry_run=args.dry_run,
            skip_backup=args.skip_backup,
            logger=logger,
        )
    except KeyboardInterrupt:
        logger.warning('用户中断')
        sys.exit(130)
    except SystemExit:
        raise
    except Exception as e:
        logger.error(f'#SYS_ERROR 未预期异常: {e}', exc_info=True)
        sys.exit(1)

    sys.exit(0 if result.get('passed') else 1)


if __name__ == '__main__':
    main()
