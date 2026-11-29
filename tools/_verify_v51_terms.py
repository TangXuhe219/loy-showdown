"""验证 v51 名词标记统一修订后的数据状态（用户确认 2026-07-26）。

验证项：
1. 27 条 custom 术语的 official_desc_id 是否为 9001-9027（按 uid 字母序）
2. custom 术语 description 中是否还存在 `<term_uid=xxx>` 残留标记
3. traits/skills/trait_effects 描述中 `<desc_id=9001+>` 标记数量统计
4. seed DB 与 runtime DB 数据一致性对比
5. custom 术语 official_desc_id 是否还存在与 official 重复（3014 冲突）

用法：
    py tools/_verify_v51_terms.py
"""
import sqlite3
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
SEED_DB = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'
RUNTIME_DB = Path.home() / 'AppData' / 'Roaming' / 'com.loyshowdown' / 'Loy Showdown' / 'loy_showdown.sqlite'


def check_db(db_path: Path, label: str) -> dict:
    """对单个 DB 执行 v51 验证，返回统计结果。"""
    print(f'\n{"=" * 70}')
    print(f'验证 {label}: {db_path}')
    print(f'{"=" * 70}')

    if not db_path.exists():
        print(f'  ❌ DB 不存在')
        return {}

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    # ── 1. custom 术语 official_desc_id 验证 ──
    print('\n── 1. custom 术语 official_desc_id 验证（应为 9001-9027）──')
    cur.execute(
        "SELECT uid, term, official_desc_id, display_group "
        "FROM term_glossaries WHERE source='custom' "
        "ORDER BY official_desc_id"
    )
    custom_rows = cur.fetchall()
    print(f'  custom 术语总数: {len(custom_rows)}')

    issues = []
    desc_ids = []
    for row in custom_rows:
        desc_id = row['official_desc_id']
        desc_ids.append(desc_id)
        if desc_id is None or desc_id < 9001 or desc_id > 9027:
            issues.append(f'  ❌ {row["uid"]} ({row["term"]}): desc_id={desc_id} 不在 9001-9027 范围')
    if issues:
        for issue in issues:
            print(issue)
    else:
        print(f'  ✅ 全部 {len(custom_rows)} 条 custom 术语的 official_desc_id 均在 9001-9027 范围')
        print(f'  desc_id 范围: {min(desc_ids)}-{max(desc_ids)}')

    # ── 2. custom 术语 description 中残留的 `<term_uid=xxx>` 标记 ──
    print('\n── 2. custom 术语 description 中残留的 `<term_uid=xxx>` 标记 ──')
    cur.execute(
        "SELECT uid, term, description FROM term_glossaries "
        "WHERE source='custom' AND description LIKE '%<term_uid=%'"
    )
    residual_custom = cur.fetchall()
    if residual_custom:
        print(f'  ⚠️  {len(residual_custom)} 条 custom 术语仍有 <term_uid=xxx> 标记（应迁移为 <desc_id=9001+>）:')
        for row in residual_custom:
            print(f'    - {row["uid"]} ({row["term"]}): {row["description"][:120]}...')
    else:
        print(f'  ✅ 全部 custom 术语 description 已无 <term_uid=xxx> 残留标记')

    # ── 3. 描述字段中 `<desc_id=9001+>` 标记统计 ──
    print('\n── 3. 描述字段中 `<desc_id=9001+>` 标记统计 ──')
    for table_name, desc_col, id_col in [
        ('traits', 'description', 'trait_uid'),
        ('skills', 'description', 'skill_uid'),
        ('trait_effects', 'effect_text', 'effect_uid'),
    ]:
        # 检查表是否存在
        cur.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
            (table_name,)
        )
        if not cur.fetchone():
            print(f'  [{table_name}] 表不存在，跳过')
            continue

        # 统计含 <desc_id=9001+> 标记的行数
        cur.execute(
            f"SELECT COUNT(*) AS cnt FROM {table_name} "
            f"WHERE {desc_col} LIKE '%<desc_id=9___>%'"
        )
        cnt_v51 = cur.fetchone()['cnt']

        # 统计含 <desc_id=xxx> 总标记的行数（任意 desc_id）
        cur.execute(
            f"SELECT COUNT(*) AS cnt FROM {table_name} "
            f"WHERE {desc_col} LIKE '%<desc_id=_%>%'"
        )
        cnt_total = cur.fetchone()['cnt']

        # 统计含 <term_uid=xxx> 标记的行数（向后兼容）
        cur.execute(
            f"SELECT COUNT(*) AS cnt FROM {table_name} "
            f"WHERE {desc_col} LIKE '%<term_uid=%>%'"
        )
        cnt_term_uid = cur.fetchone()['cnt']

        print(f'  [{table_name}] 含 <desc_id=9001+>: {cnt_v51} 行 / '
              f'含 <desc_id=xxx>: {cnt_total} 行 / '
              f'含 <term_uid=xxx>: {cnt_term_uid} 行')

    # ── 4. custom 与 official 的 official_desc_id 冲突检查 ──
    print('\n── 4. custom 与 official 的 official_desc_id 冲突检查 ──')
    cur.execute(
        "SELECT official_desc_id, COUNT(*) AS cnt, "
        "GROUP_CONCAT(source || ':' || uid) AS uids "
        "FROM term_glossaries "
        "WHERE official_desc_id IS NOT NULL "
        "GROUP BY official_desc_id HAVING COUNT(DISTINCT source) > 1"
    )
    conflicts = cur.fetchall()
    if conflicts:
        print(f'  ❌ 发现 {len(conflicts)} 个 official_desc_id 在 official/custom 间冲突:')
        for row in conflicts:
            print(f'    desc_id={row["official_desc_id"]}: {row["uids"]}')
    else:
        print(f'  ✅ custom 与 official 的 official_desc_id 无冲突')

    # ── 5. 检查 official 术语是否有 desc_id 9001+ 误占 ──
    print('\n── 5. official 术语是否有 desc_id 9001+ 误占 ──')
    cur.execute(
        "SELECT uid, term, official_desc_id FROM term_glossaries "
        "WHERE source='official' AND official_desc_id >= 9001"
    )
    official_overflow = cur.fetchall()
    if official_overflow:
        print(f'  ❌ 发现 {len(official_overflow)} 条 official 术语误占 9001+ 段位:')
        for row in official_overflow:
            print(f'    {row["uid"]} ({row["term"]}): desc_id={row["official_desc_id"]}')
    else:
        print(f'  ✅ official 术语未占用 9001+ 段位')

    conn.close()
    return {
        'custom_count': len(custom_rows),
        'residual_term_uid': len(residual_custom),
        'desc_id_range': (min(desc_ids), max(desc_ids)) if desc_ids else None,
        'conflicts': len(conflicts),
        'official_overflow': len(official_overflow),
    }


def compare_dbs(seed_stats: dict, runtime_stats: dict) -> None:
    """对比 seed DB 与 runtime DB 的统计结果。"""
    print(f'\n{"=" * 70}')
    print('seed DB 与 runtime DB 一致性对比')
    print(f'{"=" * 70}')
    if not seed_stats or not runtime_stats:
        print('  ⚠️  一方或双方 DB 数据缺失，无法对比')
        return

    same = True
    for key in ['custom_count', 'residual_term_uid', 'conflicts', 'official_overflow']:
        s = seed_stats.get(key)
        r = runtime_stats.get(key)
        if s != r:
            print(f'  ❌ {key}: seed={s} vs runtime={r}')
            same = False
        else:
            print(f'  ✅ {key}: {s}')

    if seed_stats.get('desc_id_range') != runtime_stats.get('desc_id_range'):
        print(f'  ❌ desc_id_range: seed={seed_stats.get("desc_id_range")} '
              f'vs runtime={runtime_stats.get("desc_id_range")}')
        same = False
    else:
        print(f'  ✅ desc_id_range: {seed_stats.get("desc_id_range")}')

    if same:
        print('\n  🎉 seed DB 与 runtime DB 数据完全一致')
    else:
        print('\n  ⚠️  seed DB 与 runtime DB 数据存在差异，请检查')


def main():
    seed_stats = check_db(SEED_DB, 'seed DB')
    runtime_stats = check_db(RUNTIME_DB, 'runtime DB')
    compare_dbs(seed_stats, runtime_stats)

    print(f'\n{"=" * 70}')
    print('验证总结')
    print(f'{"=" * 70}')
    if seed_stats and runtime_stats:
        all_good = (
            seed_stats['custom_count'] == 27 and
            runtime_stats['custom_count'] == 27 and
            seed_stats['residual_term_uid'] == 0 and
            runtime_stats['residual_term_uid'] == 0 and
            seed_stats['conflicts'] == 0 and
            runtime_stats['conflicts'] == 0 and
            seed_stats['official_overflow'] == 0 and
            runtime_stats['official_overflow'] == 0
        )
        if all_good:
            print('  ✅ v51 修订验证全部通过：')
            print(f'     - 27 条 custom 术语 desc_id=9001-9027')
            print(f'     - 无 <term_uid=xxx> 残留标记')
            print(f'     - 无 official/custom desc_id 冲突')
            print(f'     - seed DB 与 runtime DB 一致')
        else:
            print('  ❌ v51 修订验证未通过，请检查上述明细')


if __name__ == '__main__':
    main()
