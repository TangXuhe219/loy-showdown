"""修复种子数据库中 pet_form_skills 的悬空引用（form_uid 漂移导致）。

问题描述：
  地鼠形态"储水期的样子"在数据源中改名为"储水时的样子"，
  form_uid（内容哈希）从 a7c2dcdc0efbb11a 变为 04bd8687baa80d90。
  pet_form_skills 表中 48 条引用旧 form_uid 的记录未被清理，导致悬空引用。

修复策略：
  1. 查找所有悬空引用（pet_form_uid 不在 pet_forms.form_uid 中）
  2. 对每个悬空 form_uid，通过 manual_overrides.pet_name + form_name 查找
     pet_forms 中同精灵同形态（名字可能微调）的新 form_uid
  3. 如果找到新 form_uid：
     - 迁移 pet_form_skills：旧 form_uid → 新 form_uid（避免重复）
     - 迁移 manual_overrides：旧 form_uid → 新 form_uid（保留 is_used 等设置）
  4. 如果找不到新 form_uid：删除悬空的 pet_form_skills 记录 + manual_overrides 记录

安全措施：
  - 单事务执行（异常自动 ROLLBACK）
  - 迁移前检查目标 form_uid 是否已有相同 skill_uid（避免唯一约束冲突）
  - 详细日志记录每一步操作

使用方式：
  python tools/fix_dangling_pet_form_skills.py --dry-run   # 预览（不写入）
  python tools/fix_dangling_pet_form_skills.py --confirm    # 实际执行
"""
import argparse
import sqlite3
import sys
from pathlib import Path

# 种子数据库路径（与所有 Python 脚本对齐）
DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'


def find_dangling_references(c: sqlite3.Cursor) -> list[dict]:
    """查找所有悬空的 pet_form_skills 记录。

    Returns:
        悬空引用列表，每项包含:
        - pet_form_uid: 悬空的 form_uid
        - ref_count: 引用数（pet_form_skills 中有多少条）
        - mo_pet_name: manual_overrides 中的 pet_name（可能为 None）
        - mo_form_name: manual_overrides 中的 form_name（可能为 None）
    """
    c.execute('''
        SELECT pfs.pet_form_uid,
               COUNT(*) as ref_count,
               mo.pet_name as mo_pet_name,
               mo.form_name as mo_form_name
        FROM pet_form_skills pfs
        LEFT JOIN pet_form_manual_overrides mo ON mo.form_uid = pfs.pet_form_uid
        WHERE pfs.pet_form_uid NOT IN (SELECT form_uid FROM pet_forms)
        GROUP BY pfs.pet_form_uid
    ''')
    return [
        {
            'pet_form_uid': r[0],
            'ref_count': r[1],
            'mo_pet_name': r[2],
            'mo_form_name': r[3],
        }
        for r in c.fetchall()
    ]


def find_new_form_uid(c: sqlite3.Cursor, pet_name: str | None,
                      form_name: str | None) -> str | None:
    """通过 pet_name + form_name 查找 pet_forms 中的新 form_uid。

    查找策略（按优先级）：
    1. 精确匹配 pet_name + form_name
    2. pet_name 精确 + form_name 归一化匹配（去掉常见互换字"期"/"时"后比较）
       — 处理"储水期的样子"→"储水时的样子"等单字互换
    3. pet_name 精确 + form_name 前缀匹配（去掉最后一个字）
    4. pet_name 精确匹配 + 选 form_name 编辑距离最近的
       — 兜底：同精灵多形态时选最相似的，避免误匹配到其他形态

    Returns:
        新 form_uid，或 None（未找到）
    """
    if pet_name is None:
        return None

    # 1. 精确匹配
    if form_name:
        c.execute(
            'SELECT form_uid FROM pet_forms WHERE pet_name = ? AND form_name = ? LIMIT 1',
            (pet_name, form_name))
        row = c.fetchone()
        if row:
            return row[0]

    # 2. 归一化匹配：去掉常见互换字（"期"/"时"）后比较
    #    "储水期的样子" → "储水的样子"，"储水时的样子" → "储水的样子" → 匹配
    if form_name:
        normalized = form_name.replace('期', '').replace('时', '')
        c.execute(
            'SELECT form_uid, form_name FROM pet_forms WHERE pet_name = ?',
            (pet_name,))
        for pf_uid, pf_form_name in c.fetchall():
            if pf_form_name and pf_form_name.replace('期', '').replace('时', '') == normalized:
                return pf_uid

    # 3. 前缀匹配（去掉最后一个字，应对末尾字变化）
    if form_name and len(form_name) > 1:
        prefix = form_name[:-1]
        c.execute(
            'SELECT form_uid FROM pet_forms WHERE pet_name = ? AND form_name LIKE ? LIMIT 1',
            (pet_name, f'{prefix}%'))
        row = c.fetchone()
        if row:
            return row[0]

    # 4. 兜底：同精灵所有形态中，选 form_name 编辑距离最近的
    #    避免"仅 pet_name 匹配取第一个"导致误匹配到其他形态（如"枯水期"而非"储水期"）
    if form_name:
        c.execute(
            'SELECT form_uid, form_name FROM pet_forms WHERE pet_name = ?',
            (pet_name,))
        candidates = c.fetchall()
        if candidates:
            best_uid = None
            best_distance = float('inf')
            for pf_uid, pf_form_name in candidates:
                if pf_form_name is None:
                    continue
                dist = _levenshtein(form_name, pf_form_name)
                if dist < best_distance:
                    best_distance = dist
                    best_uid = pf_uid
            # 仅当编辑距离 ≤ form_name 长度的一半时才认为是同一形态
            # （避免"储水期"匹配到完全不同的形态名）
            if best_uid and best_distance <= max(1, len(form_name) // 2):
                return best_uid

    return None


def _levenshtein(s1: str, s2: str) -> int:
    """计算两个字符串的编辑距离（Levenshtein distance）。

    用于 form_name 模糊匹配：找到最相似的新形态名。
    """
    if len(s1) < len(s2):
        s1, s2 = s2, s1
    if len(s2) == 0:
        return len(s1)
    prev_row = range(len(s2) + 1)
    for i, c1 in enumerate(s1):
        curr_row = [i + 1]
        for j, c2 in enumerate(s2):
            insertions = prev_row[j + 1] + 1
            deletions = curr_row[j] + 1
            substitutions = prev_row[j] + (c1 != c2)
            curr_row.append(min(insertions, deletions, substitutions))
        prev_row = curr_row
    return prev_row[-1]


def migrate_skills(c: sqlite3.Cursor, old_uid: str, new_uid: str) -> tuple[int, int]:
    """迁移 pet_form_skills：旧 form_uid → 新 form_uid。

    Returns:
        (migrated_count, skipped_count)
        - migrated_count: 成功迁移的记录数
        - skipped_count: 因重复约束跳过的记录数（新 form_uid 已有相同 skill_uid）
    """
    # 查询旧 uid 的所有技能关联
    c.execute(
        'SELECT skill_uid, learn_method, learn_level FROM pet_form_skills WHERE pet_form_uid = ?',
        (old_uid,))
    old_records = c.fetchall()

    migrated = 0
    skipped = 0
    for skill_uid, learn_method, learn_level in old_records:
        # 检查新 uid 是否已有相同 skill_uid（避免唯一约束冲突）
        c.execute(
            'SELECT 1 FROM pet_form_skills WHERE pet_form_uid = ? AND skill_uid = ?',
            (new_uid, skill_uid))
        if c.fetchone():
            skipped += 1
            continue
        # 迁移
        c.execute(
            'UPDATE pet_form_skills SET pet_form_uid = ? WHERE pet_form_uid = ? AND skill_uid = ?',
            (new_uid, old_uid, skill_uid))
        migrated += 1

    return migrated, skipped


def migrate_manual_overrides(c: sqlite3.Cursor, old_uid: str,
                             new_uid: str) -> bool:
    """迁移 pet_form_manual_overrides：旧 form_uid → 新 form_uid。

    迁移策略：
    - 如果新 uid 已有 manual_overrides 记录 → 保留新记录，删除旧记录
      （新记录的数据更新，不应被旧记录覆盖）
    - 如果新 uid 没有 manual_overrides 记录 → UPDATE 旧记录的 form_uid

    Returns:
        True 表示迁移成功（UPDATE 或删除旧记录），False 表示失败
    """
    # 检查新 uid 是否已有 manual_overrides
    c.execute(
        'SELECT 1 FROM pet_form_manual_overrides WHERE form_uid = ?',
        (new_uid,))
    if c.fetchone():
        # 新 uid 已有记录 → 删除旧记录（新记录优先）
        c.execute(
            'DELETE FROM pet_form_manual_overrides WHERE form_uid = ?',
            (old_uid,))
        print(f'    manual_overrides: 新 uid 已有记录，删除旧记录（{old_uid}）')
        return True
    else:
        # 新 uid 无记录 → UPDATE 旧记录的 form_uid
        c.execute(
            'UPDATE pet_form_manual_overrides SET form_uid = ? WHERE form_uid = ?',
            (new_uid, old_uid))
        print(f'    manual_overrides: 迁移 form_uid {old_uid} → {new_uid}')
        return True


def main() -> int:
    parser = argparse.ArgumentParser(
        description='修复 pet_form_skills 悬空引用（form_uid 漂移导致）')
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='预览模式：只显示将要执行的操作，不实际写入',
    )
    parser.add_argument(
        '--confirm',
        action='store_true',
        help='确认模式：实际执行修复（单事务，异常回滚）',
    )
    args = parser.parse_args()

    if not args.dry_run and not args.confirm:
        print('错误：请指定 --dry-run 或 --confirm', file=sys.stderr)
        return 1

    if not DB_PATH.exists():
        print(f'错误：数据库不存在: {DB_PATH}', file=sys.stderr)
        return 1

    print('=' * 60)
    print('fix_dangling_pet_form_skills.py — 悬空引用修复')
    print('=' * 60)
    print(f'数据库: {DB_PATH}')
    print(f'模式:   {"预览（不写入）" if args.dry_run else "确认（实际执行）"}')
    print()

    conn = sqlite3.connect(str(DB_PATH))
    conn.execute('PRAGMA foreign_keys = OFF')  # 修复期间关闭外键检查
    c = conn.cursor()

    # 1. 查找悬空引用
    dangling = find_dangling_references(c)
    if not dangling:
        print('✅ 未发现悬空引用，无需修复')
        conn.close()
        return 0

    print(f'发现 {len(dangling)} 个悬空 form_uid:')
    for d in dangling:
        print(f'  - form_uid={d["pet_form_uid"]}, 引用数={d["ref_count"]}, '
              f'manual_overrides: pet={d["mo_pet_name"]}, form={d["mo_form_name"]}')
    print()

    if args.confirm:
        conn.execute('BEGIN')

    total_migrated_skills = 0
    total_skipped_skills = 0
    total_deleted_skills = 0
    total_migrated_mo = 0
    total_deleted_mo = 0

    try:
        for d in dangling:
            old_uid = d['pet_form_uid']
            print(f'处理 form_uid={old_uid}（引用数={d["ref_count"]}）:')

            # 2. 查找新 form_uid
            new_uid = find_new_form_uid(c, d['mo_pet_name'], d['mo_form_name'])
            if new_uid:
                print(f'  找到新 form_uid: {new_uid}'
                      f'（pet={d["mo_pet_name"]}, form={d["mo_form_name"]}）')

                # 3. 迁移 pet_form_skills
                if args.confirm:
                    migrated, skipped = migrate_skills(c, old_uid, new_uid)
                    total_migrated_skills += migrated
                    total_skipped_skills += skipped
                    print(f'    pet_form_skills: 迁移 {migrated} 条，'
                          f'跳过 {skipped} 条（重复约束）')

                    # 迁移后清理：删除旧 uid 的剩余悬空记录
                    # 场景：新 uid 已有完整技能关联（全部跳过），旧 uid 的记录是冗余悬空引用
                    # 无论迁移成功还是全部跳过，旧 uid 的记录都必须清理（它已不在 pet_forms 中）
                    c.execute(
                        'DELETE FROM pet_form_skills WHERE pet_form_uid = ?',
                        (old_uid,))
                    deleted_remaining = c.rowcount
                    total_deleted_skills += deleted_remaining
                    if deleted_remaining > 0:
                        print(f'    pet_form_skills: 清理剩余悬空记录 {deleted_remaining} 条')

                    # 4. 迁移 manual_overrides
                    migrate_manual_overrides(c, old_uid, new_uid)
                    total_migrated_mo += 1
                else:
                    print(f'    [预览] 将迁移 pet_form_skills {d["ref_count"]} 条'
                          f' → {new_uid}')
                    print(f'    [预览] 将迁移 manual_overrides'
                          f' {old_uid} → {new_uid}')
            else:
                print(f'  ❌ 未找到新 form_uid（pet={d["mo_pet_name"]}, '
                      f'form={d["mo_form_name"]}），将删除悬空记录')
                if args.confirm:
                    c.execute(
                        'DELETE FROM pet_form_skills WHERE pet_form_uid = ?',
                        (old_uid,))
                    total_deleted_skills += d['ref_count']
                    print(f'    pet_form_skills: 删除 {d["ref_count"]} 条')

                    c.execute(
                        'DELETE FROM pet_form_manual_overrides WHERE form_uid = ?',
                        (old_uid,))
                    total_deleted_mo += 1
                    print(f'    manual_overrides: 删除旧记录')
                else:
                    print(f'    [预览] 将删除 pet_form_skills {d["ref_count"]} 条')
                    print(f'    [预览] 将删除 manual_overrides 旧记录')
            print()

        if args.confirm:
            conn.commit()
            print('=' * 60)
            print('✅ 修复完成（已提交事务）')
            print(f'  pet_form_skills: 迁移 {total_migrated_skills} 条，'
                  f'跳过 {total_skipped_skills} 条，删除 {total_deleted_skills} 条')
            print(f'  manual_overrides: 迁移 {total_migrated_mo} 条，'
                  f'删除 {total_deleted_mo} 条')
        else:
            print('=' * 60)
            print('📋 预览完成（未写入数据库）')
            print(f'  如需执行修复，请运行: python tools/fix_dangling_pet_form_skills.py --confirm')

        # 验证修复结果
        if args.confirm:
            dangling_after = find_dangling_references(c)
            print()
            print(f'修复后悬空引用数: {len(dangling_after)}')
            if dangling_after:
                print('⚠️  仍有悬空引用:')
                for d in dangling_after:
                    print(f'  - form_uid={d["pet_form_uid"]}, 引用数={d["ref_count"]}')
            else:
                print('✅ 所有悬空引用已清理')

    except Exception as e:
        if args.confirm:
            conn.rollback()
            print(f'❌ 修复失败，已回滚: {e}', file=sys.stderr)
        else:
            print(f'❌ 预览失败: {e}', file=sys.stderr)
        conn.close()
        return 1

    conn.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
