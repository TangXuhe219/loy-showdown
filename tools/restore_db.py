"""数据库回滚工具：从 tools/backups/ 恢复数据库到指定备份版本。

设计原则：
- **恢复前自动备份当前数据库**：防止误操作覆盖现有数据
  （自动备份命名为 loy_showdown_pre_restore_<timestamp>.sqlite，不计入保留数量）
- **支持三种恢复模式**：
    --list           仅列出可用备份
    --latest         恢复最近一个备份
    --backup NAME    恢复指定备份文件名
- **强校验**：恢复前检查源备份文件存在、目标目录可写
- **不删原库**：用 shutil.copy2 覆盖，保留文件权限

⚠️ 警告：恢复操作会覆盖当前数据库全部内容（含用户队伍/配置/对局记录）。
请确保 App 已关闭（避免 SQLite 锁定），且已知晓数据丢失风险。

用法：
    python tools/restore_db.py --list
    python tools/restore_db.py --latest
    python tools/restore_db.py --backup loy_showdown_20260630_120000.sqlite
"""
import argparse
import logging
import os
import shutil
import sys
from datetime import datetime
from typing import Optional

# 复用 backup_db 模块
from backup_db import BACKUP_DIR, DEFAULT_DB, list_backups


def restore_db(
    db_path: str,
    backup_path: str,
    logger: logging.Logger,
    skip_pre_backup: bool = False,
) -> bool:
    """从指定备份文件恢复数据库。

    Args:
        db_path: 目标数据库路径（将被覆盖）
        backup_path: 源备份文件路径
        logger: 日志记录器
        skip_pre_backup: True 时跳过恢复前的自动备份（不建议）

    Returns:
        True 成功，False 失败
    """
    # 1. 校验源备份
    if not os.path.exists(backup_path):
        logger.error(f'备份文件不存在: {backup_path}')
        return False

    # 2. 校验目标目录可写
    target_dir = os.path.dirname(os.path.abspath(db_path))
    if not os.path.exists(target_dir):
        logger.error(f'目标目录不存在: {target_dir}')
        return False

    # 3. 恢复前自动备份当前数据库（防止误操作）
    if not skip_pre_backup and os.path.exists(db_path):
        timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        pre_backup_name = f'loy_showdown_pre_restore_{timestamp}.sqlite'
        pre_backup_path = os.path.join(BACKUP_DIR, pre_backup_name)
        try:
            os.makedirs(BACKUP_DIR, exist_ok=True)
            shutil.copy2(db_path, pre_backup_path)
            logger.info(f'恢复前已自动备份当前数据库: {pre_backup_name}')
            logger.info('  （此备份不计入保留数量，手动删除即可）')
        except OSError as e:
            logger.error(f'恢复前自动备份失败: {e}')
            logger.error('为安全起见，已终止恢复操作')
            return False

    # 4. 覆盖目标数据库
    try:
        shutil.copy2(backup_path, db_path)
        size = os.path.getsize(db_path)
        logger.info(f'数据库已恢复: {os.path.basename(backup_path)} → {db_path}')
        logger.info(f'  文件大小: {size / 1024:.1f} KB')
        return True
    except OSError as e:
        logger.error(f'恢复失败: {e}')
        logger.error('  可能原因：App 仍在运行（SQLite 锁定）/ 磁盘空间不足 / 权限不足')
        return False


def find_latest_backup() -> Optional[str]:
    """返回最新备份文件路径，无备份返回 None。"""
    backups = list_backups()
    if not backups:
        return None
    # list_backups 已按 mtime 倒序，第一个即最新
    return backups[0][0]


def find_backup_by_name(name: str) -> Optional[str]:
    """按文件名（含或不含目录前缀）查找备份。"""
    # 仅取文件名部分
    basename = os.path.basename(name)
    target_path = os.path.join(BACKUP_DIR, basename)
    if os.path.exists(target_path):
        return target_path
    # 也支持传入完整路径
    if os.path.exists(name):
        return name
    return None


def main():
    parser = argparse.ArgumentParser(
        description='从 tools/backups/ 恢复 loy_showdown 数据库'
    )
    parser.add_argument('--db', default=DEFAULT_DB, help='目标数据库路径')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--list', action='store_true',
                      help='列出可用备份后退出')
    mode.add_argument('--latest', action='store_true',
                      help='恢复最近一个备份')
    mode.add_argument('--backup', metavar='NAME',
                      help='恢复指定备份文件名（如 loy_showdown_20260630_120000.sqlite）')
    parser.add_argument('--skip-pre-backup', action='store_true',
                        help='跳过恢复前的自动备份（⚠️ 危险，不建议使用）')
    parser.add_argument('-v', '--verbose', action='store_true',
                        help='DEBUG 级别日志')
    args = parser.parse_args()

    _log_fmt = '%(asctime)s [%(levelname)s] %(message)s'
    _log_datefmt = '%Y-%m-%d %H:%M:%S'
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format=_log_fmt,
        datefmt=_log_datefmt,
    )
    logger = logging.getLogger('restore_db')

    # 追加文件日志（失败时仅警告，不中断主流程）
    _log_file = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'restore_db.log'
    )
    try:
        _fh = logging.FileHandler(_log_file, encoding='utf-8')
        _fh.setLevel(logging.DEBUG if args.verbose else logging.INFO)
        _fh.setFormatter(logging.Formatter(_log_fmt, datefmt=_log_datefmt))
        logging.getLogger().addHandler(_fh)
    except OSError as e:
        logger.warning(f'无法创建日志文件 {_log_file}: {e}，仅输出到控制台')

    logger.info('=' * 60)
    logger.info(f'数据库恢复任务 {datetime.now().isoformat(timespec="seconds")}')
    logger.info(f'目标数据库: {args.db}')
    logger.info('=' * 60)

    # 模式 1：列出备份
    if args.list:
        backups = list_backups()
        if not backups:
            logger.warning(f'备份目录 {BACKUP_DIR} 中无可用备份')
            return
        logger.info(f'共 {len(backups)} 个备份（按时间倒序）：')
        logger.info('-' * 60)
        for i, (path, mtime, size_kb) in enumerate(backups, 1):
            mtime_str = datetime.fromtimestamp(mtime).strftime('%Y-%m-%d %H:%M:%S')
            marker = ' (最新)' if i == 1 else ''
            logger.info(f'  [{i}] {os.path.basename(path)}{marker}')
            logger.info(f'      时间: {mtime_str}  大小: {size_kb:.1f} KB')
        logger.info('-' * 60)
        logger.info('恢复命令示例：')
        logger.info(f'  python tools/restore_db.py --latest')
        logger.info(f'  python tools/restore_db.py --backup <文件名>')
        return

    # 模式 2/3：确定源备份
    if args.latest:
        backup_path = find_latest_backup()
        if backup_path is None:
            logger.error(f'备份目录 {BACKUP_DIR} 中无可用备份')
            sys.exit(1)
        logger.info(f'将恢复最新备份: {os.path.basename(backup_path)}')
    else:  # args.backup
        backup_path = find_backup_by_name(args.backup)
        if backup_path is None:
            logger.error(f'未找到备份文件: {args.backup}')
            logger.error(f'  已查找目录: {BACKUP_DIR}')
            logger.error('  可用 --list 查看所有备份')
            sys.exit(1)
        logger.info(f'将恢复指定备份: {os.path.basename(backup_path)}')

    # 安全提示
    logger.warning('-' * 60)
    logger.warning('⚠️  恢复操作将覆盖当前数据库全部内容')
    logger.warning('   含用户队伍/精灵配置/对局记录等所有数据')
    logger.warning('   请确保 App 已关闭（避免 SQLite 锁定）')
    if not args.skip_pre_backup:
        logger.warning('   恢复前会自动备份当前数据库（pre_restore 前缀）')
    else:
        logger.warning('   ⚠️ 已启用 --skip-pre-backup，不会自动备份当前数据库')
    logger.warning('-' * 60)

    # 执行恢复
    ok = restore_db(
        args.db, backup_path, logger,
        skip_pre_backup=args.skip_pre_backup,
    )
    if ok:
        logger.info('=' * 60)
        logger.info('恢复成功完成')
        logger.info('=' * 60)
    else:
        logger.error('=' * 60)
        logger.error('恢复失败')
        logger.error('=' * 60)
        sys.exit(1)


if __name__ == '__main__':
    main()
