"""重算 pet_forms.form_uid 与 semantic_form_id（手动 CSV 修改后的修复通道）。

设计原则：
- **对称实现**：哈希/语义 ID 的计算公式严格对齐
  lib/services/packet_importer.dart 中的 computeFormUid / computeSemanticFormId，
  任何字段拼接顺序、默认值、空值处理必须与 Dart 端一字不差，
  否则跨版本在线匹配会失败。
- **单事务保护**：所有重算写入在单一事务中，异常整体回滚
- **可选自动备份**：默认 --no-skip-backup，复用 backup_db.backup_db() 模块
- **dry-run 模式**：仅打印将要变化的行，不写入数据库
- **--only-changed 优化**：仅 UPDATE 实际有变化的行，避免无谓写入与 WAL 膨胀

使用场景：
  当用户通过 tools/export_db_to_csv.py → 手工编辑 CSV →
  tools/import_csv_to_db.py 流程修改了 pet_forms 中的以下字段时，
  form_uid / semantic_form_id 已与实际内容不一致，必须运行本脚本重算：

  会导致 form_uid 失效的字段：
    - form_type / form_name / pet_name / primary_type / secondary_type
    - hp / attack / magic_attack / defense / magic_defense / speed
  会导致 semantic_form_id 失效的字段：
    - family_id / pokedex_no / form_type

注意：
  - 三字段红线（pokedex_no / pet_name / form_name）由 import_csv_to_db.py
    保证不被修改，所以本脚本不需要再校验红线。
  - 但如果用户绕过 import_csv_to_db.py 直接改 DB（不推荐），
    form_uid 重算后将与原 form_uid 不同，可能破坏跨版本匹配历史。

⚠️ 警告：运行前请关闭 App（避免 SQLite 锁定），建议先运行 backup_db.py 备份。

用法：
    python tools/recompute_form_uid.py                       # 重算全部行
    python tools/recompute_form_uid.py --dry-run              # 仅预览不写入
    python tools/recompute_form_uid.py --only-changed         # 仅更新有变化的行
    python tools/recompute_form_uid.py --db path/to/db.sqlite # 指定数据库
    python tools/recompute_form_uid.py --skip-backup          # 跳过自动备份（危险）
"""
import argparse
import hashlib
import logging
import os
import sqlite3
import sys
from datetime import datetime
from typing import Optional

# 复用 backup_db 模块（与 update_db.py 等脚本风格一致）
from backup_db import backup_db, DEFAULT_DB


# ── 常量配置 ──────────────────────────────────────────────────

# form_uid 哈希输入字段顺序（必须与 packet_importer.dart 完全一致）
# 顺序：pokedex_no | form_type | form_name | pet_name |
#       primary_type | secondary_type |
#       hp | attack | magic_attack | defense | magic_defense | speed
FORM_UID_FIELDS = [
    'pokedex_no', 'form_type', 'form_name', 'pet_name',
    'primary_type', 'secondary_type',
    'hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed',
]

# semantic_form_id 字段：family_id_pokedex_no_form_type
SEMANTIC_FIELDS = ['family_id', 'pokedex_no', 'form_type']


# ── 哈希计算（与 packet_importer.dart 严格对齐） ───────────────

def _str_or_empty(v) -> str:
    """统一处理 None / 空值为空字符串（对齐 Dart 的 `?? ''`）。

    Dart 端 form_name 为 null 时 ?? '' 得到 ''，
    pet_name 为 null 时 ?? '' 得到 ''（虽然 Dart 端 pet_name 不可空，
    但 CSV 导入可能存在异常数据，这里同样兜底）。
    """
    if v is None:
        return ''
    return str(v)


def _str_or_default(v, default: str) -> str:
    """对齐 Dart 的 `?? 'default'` / `?? 0`。

    - form_type 为 null 时默认 'default'
    - 数值字段为 null 时默认 0
    """
    if v is None:
        return default
    if isinstance(v, str) and v == '':
        return default
    return str(v)


def compute_form_uid(row: dict) -> str:
    """计算 form_uid（SHA-256 取前 16 位十六进制）。

    严格对齐 packet_importer.dart 的 computeFormUid：
        hashInput = pokedexNo|form_type|form_name|pet_name|
                    primary_type|secondary_type|
                    hp|attack|magic_attack|defense|magic_defense|speed
        form_uid  = sha256(hashInput).hexdigest()[:16]

    注意：Dart 端 `stats['hp'] ?? 0` 中如果 stats 整体为 null，
    则 hp=0；Python 端 row['hp'] 如果为 None 也取 0，逻辑等价。
    """
    # 数值字段：null/空 → 0
    def _num(v):
        if v is None or v == '':
            return '0'
        return str(v)

    hash_input = '|'.join([
        _str_or_empty(row.get('pokedex_no')),
        _str_or_default(row.get('form_type'), 'default'),
        _str_or_empty(row.get('form_name')),
        _str_or_empty(row.get('pet_name')),
        _str_or_empty(row.get('primary_type')),
        _str_or_empty(row.get('secondary_type')),
        _num(row.get('hp')),
        _num(row.get('attack')),
        _num(row.get('magic_attack')),
        _num(row.get('defense')),
        _num(row.get('magic_defense')),
        _num(row.get('speed')),
    ])

    digest = hashlib.sha256(hash_input.encode('utf-8')).hexdigest()
    return digest[:16]


def compute_semantic_form_id(row: dict) -> str:
    """计算 semantic_form_id。

    严格对齐 packet_importer.dart 的 computeSemanticFormId：
        semantic_form_id = f"{family_id or 'unknown'}_{pokedex_no}_{form_type or 'default'}"

    family_id 为 null/空 时取 'unknown'，form_type 同理取 'default'。
    """
    family_id = _str_or_default(row.get('family_id'), 'unknown')
    pokedex_no = _str_or_empty(row.get('pokedex_no'))
    form_type = _str_or_default(row.get('form_type'), 'default')
    return f'{family_id}_{pokedex_no}_{form_type}'


# ── 主流程 ────────────────────────────────────────────────────

def recompute(
    db_path: str,
    logger: logging.Logger,
    dry_run: bool = False,
    only_changed: bool = False,
    skip_backup: bool = False,
) -> dict:
    """执行重算。

    Args:
        db_path: SQLite 数据库路径
        logger: 日志记录器
        dry_run: True 时仅打印不写入
        only_changed: True 时仅 UPDATE 实际有变化的行
        skip_backup: True 时跳过自动备份（不建议）

    Returns:
        统计字典 {scanned, will_update, uid_changed, semantic_changed,
                 unchanged, skipped, written}
    """
    stats = {
        'scanned': 0,
        'will_update': 0,        # 即将更新的行数（dry-run 用）
        'uid_changed': 0,        # form_uid 有变化的行数
        'semantic_changed': 0,   # semantic_form_id 有变化的行数
        'unchanged': 0,
        'skipped': 0,
        'written': 0,             # 实际写入的行数（非 dry-run）
    }

    # 1. 自动备份（与 import_csv_to_db.py 风格一致）
    if not dry_run and not skip_backup:
        backup_path = backup_db(db_path, logger, max_keep=5, dry_run=False)
        if backup_path is None:
            logger.warning('自动备份失败，继续执行（建议手动备份后再运行）')
        else:
            logger.info(f'恢复方法：python tools/restore_db.py --backup {os.path.basename(backup_path)}')
    elif skip_backup and not dry_run:
        logger.warning('⚠️ 已启用 --skip-backup，不会自动备份数据库')

    # 2. 连接数据库
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row  # 用 Row 便于按列名访问

    try:
        cur = conn.cursor()

        # 3. 读取全表数据（仅 SELECT 必需列，减少内存占用）
        needed_cols = ['id'] + FORM_UID_FIELDS + SEMANTIC_FIELDS + ['form_uid', 'semantic_form_id']
        col_list = ', '.join(f'"{c}"' for c in needed_cols)
        cur.execute(f'SELECT {col_list} FROM pet_forms')
        rows = cur.fetchall()

        logger.info(f'扫描到 {len(rows)} 行 pet_forms')

        # 4. 单事务：所有 UPDATE 在同一事务中，异常整体回滚
        conn.execute('BEGIN')
        try:
            for row in rows:
                stats['scanned'] += 1
                row_dict = {k: row[k] for k in needed_cols}
                id_ = row_dict['id']

                new_uid = compute_form_uid(row_dict)
                new_semantic = compute_semantic_form_id(row_dict)
                old_uid = row_dict.get('form_uid')
                old_semantic = row_dict.get('semantic_form_id')

                uid_changed = (new_uid != old_uid)
                semantic_changed = (new_semantic != old_semantic)

                if uid_changed:
                    stats['uid_changed'] += 1
                if semantic_changed:
                    stats['semantic_changed'] += 1

                if not uid_changed and not semantic_changed:
                    stats['unchanged'] += 1
                    continue

                if only_changed and not (uid_changed or semantic_changed):
                    # --only-changed 模式：无变化则跳过
                    # （此处其实不会进入，因为上面已经 continue 了，留作显式语义）
                    continue

                stats['will_update'] += 1

                if dry_run:
                    # dry-run：打印将要变化的行
                    changes = []
                    if uid_changed:
                        changes.append(f'form_uid: {old_uid} → {new_uid}')
                    if semantic_changed:
                        changes.append(f'semantic_form_id: {old_semantic} → {new_semantic}')
                    logger.debug(
                        f'  [DRY-RUN] id={id_} pokedex_no={row_dict["pokedex_no"]} '
                        f'pet_name={row_dict["pet_name"]} → {", ".join(changes)}'
                    )
                    continue

                # 实际写入
                cur.execute(
                    'UPDATE pet_forms SET form_uid = ?, semantic_form_id = ? WHERE id = ?',
                    (new_uid, new_semantic, id_),
                )
                stats['written'] += 1

            if dry_run:
                conn.execute('ROLLBACK')
                logger.info('-' * 40)
                logger.info(f'[DRY-RUN] 已回滚，数据库未实际修改')
                logger.info(f'  扫描: {stats["scanned"]} 行')
                logger.info(f'  将更新: {stats["will_update"]} 行 '
                            f'(form_uid 变化: {stats["uid_changed"]}, '
                            f'semantic_form_id 变化: {stats["semantic_changed"]})')
                logger.info(f'  无变化: {stats["unchanged"]} 行')
            else:
                conn.execute('COMMIT')
                logger.info('-' * 40)
                logger.info(f'✓ 重算完成，已提交事务')
                logger.info(f'  扫描: {stats["scanned"]} 行')
                logger.info(f'  实际写入: {stats["written"]} 行 '
                            f'(form_uid 变化: {stats["uid_changed"]}, '
                            f'semantic_form_id 变化: {stats["semantic_changed"]})')
                logger.info(f'  无变化跳过: {stats["unchanged"]} 行')
        except Exception as e:
            conn.execute('ROLLBACK')
            logger.error('-' * 40)
            logger.error(f'✗ 重算失败，已回滚: {e}')
            raise
    finally:
        conn.close()

    return stats


def main():
    parser = argparse.ArgumentParser(
        description='重算 pet_forms.form_uid 与 semantic_form_id（CSV 修改后修复通道）'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='SQLite 数据库路径')
    parser.add_argument('--dry-run', action='store_true',
                        help='预览模式：不实际写入数据库')
    parser.add_argument('--only-changed', action='store_true',
                        help='仅 UPDATE 实际有变化的行（默认即此行为，保留参数以兼容未来扩展）')
    parser.add_argument('--skip-backup', action='store_true',
                        help='跳过自动备份（⚠️ 危险，不建议使用）')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志（dry-run 时打印每行变化）')
    args = parser.parse_args()

    # 配置日志（与 backup_db.py 风格一致：控制台 + 文件）
    _log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    _log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format=_log_fmt,
        datefmt=_log_datefmt,
    )
    logger = logging.getLogger('recompute_form_uid')

    # 追加文件日志
    _log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'recompute_form_uid.log'
    )
    try:
        _fh = logging.FileHandler(_log_file, encoding='utf-8')
        _fh.setLevel(logging.DEBUG if args.verbose else logging.INFO)
        _fh.setFormatter(logging.Formatter(_log_fmt, datefmt=_log_datefmt))
        logging.getLogger().addHandler(_fh)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {_log_file}: {e}，仅输出到控制台')

    logger.info('=' * 60)
    logger.info(f'form_uid 重算任务启动 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'数据库: {args.db}')
    logger.info(f'dry-run: {args.dry_run}, only-changed: {args.only_changed}, '
                f'skip-backup: {args.skip_backup}')
    logger.info('=' * 60)

    if not args.dry_run:
        logger.warning('-' * 60)
        logger.warning('⚠️  本脚本会修改数据库内容')
        logger.warning('   请确保 App 已关闭（避免 SQLite 锁定）')
        if not args.skip_backup:
            logger.warning('   运行前会自动备份到 tools/backups/')
        logger.warning('-' * 60)

    # 校验数据库
    if not os.path.exists(args.db):
        logger.error(f'数据库不存在: {args.db}')
        sys.exit(1)

    recompute(
        args.db, logger,
        dry_run=args.dry_run,
        only_changed=args.only_changed,
        skip_backup=args.skip_backup,
    )

    logger.info('=' * 60)


if __name__ == '__main__':
    main()
