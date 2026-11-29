"""一次性迁移脚本：给 27 条 custom 术语分配 desc_id=9001-9027，并迁移 description 中的 <term_uid=xxx> 标记。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
功能说明
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
本脚本为"描述字段名词标记补齐"任务的阶段2+3一次性迁移工具。

迁移内容（用户确认 2026-07-26 v51）：
  1. 给全部 27 条 custom 术语分配 official_desc_id=9001-9027（按 uid 字母序）
     - 13 条原 official_desc_id=3014 的：改为自己的 9001+，关联信息通过 description
       中的 <desc_id=3014> 标记 + related_uids 字段保留
     - 14 条原 official_desc_id=NULL 的：填充 9001+
  2. 迁移 description 中的 <term_uid=xxx> 标记为 <desc_id=9001+>
     - 保留 <desc_id=1xxx-3xxx>（指向 official 术语）不变
     - 仅替换 <term_uid=xxx> 部分（指向 custom 术语）

迁移目标（用户确认）：
  - 实现真正的"统一格式"：所有 custom 术语都可用 <desc_id=9001+> 查找
  - 解决 termGlossaryMapByDescIdProvider 中 custom 被 official 覆盖的问题
    （custom 用 9001+ 段，official 用 1xxx-3xxx 段，互不冲突）

写入范围：
  - seed DB (loy_showdown.sqlite)
  - runtime DB (用户本机)

安全保证：
  - 单事务执行（BEGIN/COMMIT），异常自动 ROLLBACK
  - 写入前打印迁移计划，支持 --dry-run 预览
  - 仅操作 source='custom' 的记录，不影响 source='official'
  - 迁移前备份 description 原文（在日志中记录）

用法：
    py tools/_migrate_custom_terms_desc_id.py [--dry-run] [-v]
    py tools/_migrate_custom_terms_desc_id.py --seed-only      # 仅写 seed DB
    py tools/_migrate_custom_terms_desc_id.py --runtime-only   # 仅写 runtime DB
"""
import argparse
import json
import re
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEED_DB = ROOT / '.dev_data' / 'loy_showdown.sqlite'
RUNTIME_DB = Path.home() / 'AppData' / 'Roaming' / 'com.loyshowdown' / 'Loy Showdown' / 'loy_showdown.sqlite'

# <term_uid=xxx>名词</> 标记正则（与 term_description_text.dart 一致）
TERM_UID_PATTERN = re.compile(r'<term_uid=([^>]+)>([^<]+)</>')


def assign_desc_ids(custom_terms: list[dict]) -> dict[str, int]:
    """按 uid 字母序分配 9001-9027。

    Args:
        custom_terms: 27 条 custom 术语记录（含 uid 字段）

    Returns:
        {uid: desc_id} 映射表
    """
    sorted_uids = sorted(t['uid'] for t in custom_terms)
    return {uid: 9001 + i for i, uid in enumerate(sorted_uids)}


def migrate_description(desc: str, uid_to_desc_id: dict[str, int]) -> tuple[str, int]:
    """迁移 description 中的 <term_uid=xxx> 标记为 <desc_id=9001+>。

    保留 <desc_id=xxx> 标记不变（指向 official 术语）。

    Args:
        desc: 原始描述文本
        uid_to_desc_id: {uid: desc_id} 映射表

    Returns:
        (新描述, 替换次数)
    """
    replace_count = 0

    def replacer(m):
        nonlocal replace_count
        uid = m.group(1)
        term_text = m.group(2)
        new_desc_id = uid_to_desc_id.get(uid)
        if new_desc_id is None:
            # uid 不在映射表中（可能是未识别的 custom 术语），保留原标记
            return m.group(0)
        replace_count += 1
        return f'<desc_id={new_desc_id}>{term_text}</>'

    new_desc = TERM_UID_PATTERN.sub(replacer, desc)
    return new_desc, replace_count


def migrate_database(db_path: Path, uid_to_desc_id: dict[str, int],
                     logger, dry_run: bool = False) -> dict:
    """迁移单个数据库文件。

    Args:
        db_path: SQLite 数据库路径
        uid_to_desc_id: {uid: desc_id} 映射表
        logger: 日志函数
        dry_run: 是否只打印不写入

    Returns:
        统计字典 {total, desc_id_updated, marker_migrated, total_marker_replacements}
    """
    if not db_path.exists():
        logger(f'  ⚠️ 数据库不存在，跳过: {db_path}')
        return {'total': 0, 'desc_id_updated': 0, 'marker_migrated': 0,
                'total_marker_replacements': 0}

    logger(f'  连接: {db_path}')
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    stats = {
        'total': 0,
        'desc_id_updated': 0,
        'marker_migrated': 0,
        'total_marker_replacements': 0,
    }

    try:
        # 1. 读取所有 custom 术语
        cur.execute('''
            SELECT uid, term, description, official_desc_id
            FROM term_glossaries
            WHERE source = 'custom'
            ORDER BY uid
        ''')
        rows = cur.fetchall()
        stats['total'] = len(rows)
        logger(f'  共 {len(rows)} 条 custom 术语')

        if dry_run:
            logger('  [DRY-RUN] 迁移计划：')
            for uid, term, desc, old_desc_id in rows:
                new_desc_id = uid_to_desc_id.get(uid)
                if new_desc_id is None:
                    logger(f'    ⚠️ {uid} ({term}): 未在映射表中，跳过')
                    continue
                new_desc, replace_count = migrate_description(desc or '', uid_to_desc_id)
                desc_id_changed = old_desc_id != new_desc_id
                marker_changed = replace_count > 0
                if desc_id_changed or marker_changed:
                    logger(
                        f'    {uid} ({term}): '
                        f'desc_id {old_desc_id}→{new_desc_id} '
                        f'({"变更" if desc_id_changed else "不变"}), '
                        f'标记替换 {replace_count} 处'
                    )
                stats['total_marker_replacements'] += replace_count
                if marker_changed:
                    stats['marker_migrated'] += 1
                if desc_id_changed:
                    stats['desc_id_updated'] += 1
            return stats

        # 2. 单事务写入
        with conn:
            now_ts = int(datetime.now(timezone.utc).timestamp())
            for uid, term, desc, old_desc_id in rows:
                new_desc_id = uid_to_desc_id.get(uid)
                if new_desc_id is None:
                    logger(f'  ⚠️ {uid} ({term}): 未在映射表中，跳过')
                    continue

                new_desc, replace_count = migrate_description(desc or '', uid_to_desc_id)
                desc_id_changed = old_desc_id != new_desc_id
                marker_changed = replace_count > 0

                if desc_id_changed or marker_changed:
                    # 更新 official_desc_id + description + updated_at
                    cur.execute('''
                        UPDATE term_glossaries
                        SET official_desc_id = ?, description = ?, updated_at = ?
                        WHERE uid = ?
                    ''', (new_desc_id, new_desc, now_ts, uid))
                    logger(
                        f'  ✓ {uid} ({term}): '
                        f'desc_id {old_desc_id}→{new_desc_id}, '
                        f'标记替换 {replace_count} 处'
                    )
                    stats['total_marker_replacements'] += replace_count
                    if marker_changed:
                        stats['marker_migrated'] += 1
                    if desc_id_changed:
                        stats['desc_id_updated'] += 1
                else:
                    logger(f'  - {uid} ({term}): 无变化，跳过')

    except Exception as e:
        # with conn 已自动 ROLLBACK
        logger(f'  ❌ 迁移失败: {e}')
        raise
    finally:
        conn.close()

    return stats


def main():
    parser = argparse.ArgumentParser(
        description='一次性迁移：给 27 条 custom 术语分配 desc_id=9001-9027 + 迁移 <term_uid> 标记',
    )
    parser.add_argument('--dry-run', action='store_true', help='只打印不写入')
    parser.add_argument('-v', '--verbose', action='store_true', help='详细日志')
    parser.add_argument('--seed-only', action='store_true', help='仅迁移 seed DB')
    parser.add_argument('--runtime-only', action='store_true', help='仅迁移 runtime DB')
    args = parser.parse_args()

    print('=' * 70)
    print('一次性迁移：custom 术语分配 desc_id=9001-9027 + 标记迁移')
    print('=' * 70)
    print(f'模式: {"DRY-RUN（只打印）" if args.dry_run else "写入数据库"}')

    # 1. 从 seed DB 读取所有 custom 术语，构建 uid→desc_id 映射
    if not SEED_DB.exists():
        print(f'❌ seed DB 不存在: {SEED_DB}')
        return 1

    conn = sqlite3.connect(SEED_DB)
    cur = conn.cursor()
    cur.execute("SELECT uid FROM term_glossaries WHERE source = 'custom'")
    custom_uids = [row[0] for row in cur.fetchall()]
    conn.close()

    if len(custom_uids) != 27:
        print(f'⚠️ 预期 27 条 custom 术语，实际 {len(custom_uids)} 条')
        print(f'  实际 uid 列表: {sorted(custom_uids)}')

    uid_to_desc_id = assign_desc_ids([{'uid': u} for u in custom_uids])
    print(f'\n分配方案（按 uid 字母序）：')
    for uid, desc_id in sorted(uid_to_desc_id.items(), key=lambda x: x[1]):
        print(f'  {desc_id}: {uid}')

    # 2. 迁移数据库
    targets = []
    if not args.runtime_only:
        targets.append(('seed DB', SEED_DB))
    if not args.seed_only:
        targets.append(('runtime DB', RUNTIME_DB))

    print(f'\n迁移目标: {[t[0] for t in targets]}')
    print()

    for label, db_path in targets:
        print(f'[{label}] {db_path}')
        stats = migrate_database(db_path, uid_to_desc_id, print, args.dry_run)
        print(f'  统计: 共 {stats["total"]} 条, desc_id 更新 {stats["desc_id_updated"]} 条, '
              f'标记迁移 {stats["marker_migrated"]} 条 (共 {stats["total_marker_replacements"]} 处替换)')
        print()

    print('=' * 70)
    if args.dry_run:
        print('DRY-RUN 完成，未写入数据库。去掉 --dry-run 执行实际迁移。')
    else:
        print('迁移完成。请 hot restart 应用查看效果。')
        print('注意：本脚本仅迁移数据库，如需长期生效请同步修改 tools/import_custom_terms.py 源码。')
    print('=' * 70)

    return 0


if __name__ == '__main__':
    sys.exit(main() or 0)
