"""[已弃用] 客户端 SQLite 数据库诊断脚本。

⚠️ DEPRECATED (2026-07-21): 本脚本的功能已由 data_validator.py 完全替代。
   新脚本提供更完整的数据源交叉验证 + HTML 可视化仪表盘。
   请使用: python tools/data_validator.py

原始用途：定位"技能池不显示"、"速度线加载失败"等运行时异常的根因。
检查 pet_forms / skills / pet_form_skills / traits / app_meta 表数据完整性。

执行：python tools/diag_client_db.py
"""
import sqlite3
import sys
from pathlib import Path


def main():
    db_path = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'
    if not db_path.exists():
        print(f'[ERROR] 数据库文件不存在: {db_path}')
        sys.exit(1)

    print(f'=== 客户端 SQLite 诊断: {db_path} ===')
    print(f'文件大小: {db_path.stat().st_size / 1024 / 1024:.2f} MB')
    print()

    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    c = conn.cursor()

    # 1. 表清单
    print('=== 1. 表清单 ===')
    tables = [r[0] for r in c.execute(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
    for t in tables:
        print(f'  - {t}')
    print()

    # 2. 各关键表行数
    print('=== 2. 关键表行数 ===')
    for t in ['pet_forms', 'pet_form_manual_overrides', 'skills', 'pet_form_skills',
              'traits', 'app_meta', 'game_pet_id_maps', 'game_skill_id_maps']:
        try:
            n = c.execute(f'SELECT COUNT(*) FROM {t}').fetchone()[0]
            print(f'  {t}: {n} rows')
        except Exception as e:
            print(f'  {t}: ERROR - {e}')
    print()

    # 3. app_meta 关键键值
    print('=== 3. app_meta 关键键值 ===')
    for k in ['active_pack_id', 'active_pack_family_id', 'active_pack_version',
              'active_pack_build_id', 'seed_initialized', 'data_version',
              'data_build_id', 'active_pack_assets_hash', 'active_pack_asset_base_url']:
        row = c.execute(
            'SELECT value FROM app_meta WHERE key = ?', (k,)).fetchone()
        v = row[0] if row else '<NULL/MISSING>'
        if v and len(str(v)) > 200:
            v = str(v)[:200] + '...(truncated)'
        print(f'  {k} = {v}')
    print()

    # 4. pet_forms 样本数据
    print('=== 4. pet_forms 前 3 行样本 ===')
    try:
        rows = c.execute(
            "SELECT pokedex_no, pet_name, form_name, form_type, primary_type, "
            "secondary_type, trait_uid, sprite_url, icon_url, has_shiny "
            "FROM pet_forms LIMIT 3").fetchall()
        for r in rows:
            print(f'  {dict(r)}')
    except Exception as e:
        print(f'  ERROR: {e}')
    print()

    # 5. 检查 primary_type 为空/NULL 的形态
    print('=== 5. primary_type 为空/NULL 的形态数 ===')
    try:
        n = c.execute(
            "SELECT COUNT(*) FROM pet_forms "
            "WHERE primary_type IS NULL OR primary_type = '' OR primary_type = 'unknown'"
        ).fetchone()[0]
        print(f'  共 {n} 个形态 primary_type 异常')
        if n > 0:
            print('  样本:')
            rows = c.execute(
                "SELECT pokedex_no, pet_name, form_name, primary_type "
                "FROM pet_forms "
                "WHERE primary_type IS NULL OR primary_type = '' OR primary_type = 'unknown' "
                "LIMIT 5"
            ).fetchall()
            for r in rows:
                print(f'    {dict(r)}')
    except Exception as e:
        print(f'  ERROR: {e}')
    print()

    # 6. pet_forms 缺失 manual_overrides 关联
    print('=== 6. pet_forms 缺失 manual_overrides 关联（INNER JOIN 不返回） ===')
    try:
        n = c.execute(
            "SELECT COUNT(*) FROM pet_forms pf "
            "LEFT JOIN pet_form_manual_overrides m ON pf.form_uid = m.form_uid "
            "WHERE m.form_uid IS NULL"
        ).fetchone()[0]
        print(f'  共 {n} 个形态缺失 manual_overrides（allPetForms 不返回）')
    except Exception as e:
        print(f'  ERROR: {e}')
    print()

    # 7. pet_form_skills 关联完整性
    print('=== 7. pet_form_skills 关联完整性 ===')
    try:
        n_total = c.execute('SELECT COUNT(*) FROM pet_form_skills').fetchone()[0]
        n_forms_with_skills = c.execute(
            'SELECT COUNT(DISTINCT pet_form_uid) FROM pet_form_skills').fetchone()[0]
        n_total_forms = c.execute('SELECT COUNT(*) FROM pet_forms').fetchone()[0]
        print(f'  关联总数: {n_total}')
        print(f'  有技能的形态数: {n_forms_with_skills}')
        print(f'  总形态数: {n_total_forms}')
        if n_total_forms > 0:
            pct = n_forms_with_skills / n_total_forms * 100
            print(f'  覆盖率: {pct:.1f}%')

        # 孤儿关联（pet_form_uid 在 pet_forms 中不存在）
        n_orphan = c.execute(
            'SELECT COUNT(*) FROM pet_form_skills pfs '
            'LEFT JOIN pet_forms pf ON pfs.pet_form_uid = pf.form_uid '
            'WHERE pf.form_uid IS NULL'
        ).fetchone()[0]
        print(f'  孤儿关联（pet_form_uid 不存在）: {n_orphan}')

        # 孤儿关联（skill_uid 在 skills 中不存在）
        n_orphan_skill = c.execute(
            'SELECT COUNT(*) FROM pet_form_skills pfs '
            'LEFT JOIN skills s ON pfs.skill_uid = s.skill_uid '
            'WHERE s.skill_uid IS NULL'
        ).fetchone()[0]
        print(f'  孤儿关联（skill_uid 不存在）: {n_orphan_skill}')
    except Exception as e:
        print(f'  ERROR: {e}')
    print()

    # 8. skills 表 usage=passive 的数据
    print('=== 8. skills 表中 usage=passive 数据 ===')
    try:
        n = c.execute("SELECT COUNT(*) FROM skills WHERE usage = 'passive'").fetchone()[0]
        print(f'  usage=passive 的技能数: {n}')
        if n > 0:
            print('  样本:')
            rows = c.execute(
                "SELECT name, type, category, usage FROM skills "
                "WHERE usage = 'passive' LIMIT 10"
            ).fetchall()
            for r in rows:
                print(f'    {dict(r)}')
    except Exception as e:
        print(f'  ERROR: {e}')
    print()

    # 9. skills 表中名字含"被动"的
    print('=== 9. skills 表中名字含"被动" ===')
    try:
        rows = c.execute(
            "SELECT name, type, category, usage FROM skills WHERE name LIKE '%被动%'"
        ).fetchall()
        print(f'  数量: {len(rows)}')
        for r in rows:
            print(f'    {dict(r)}')
    except Exception as e:
        print(f'  ERROR: {e}')
    print()

    # 10. 测试 _formRowToModel 等价 SQL（allPetForms）
    print('=== 10. allPetForms 等价 JOIN 查询（前 5 行） ===')
    try:
        rows = c.execute(
            "SELECT pf.pokedex_no, pf.pet_name, pf.form_name, pf.form_type, "
            "pf.primary_type, pf.secondary_type, pf.trait_uid, "
            "pf.hp, pf.attack, pf.magic_attack, pf.defense, pf.magic_defense, pf.speed, "
            "m.is_used "
            "FROM pet_forms pf "
            "INNER JOIN pet_form_manual_overrides m ON pf.form_uid = m.form_uid "
            "WHERE m.is_used = 1 "
            "ORDER BY pf.pokedex_no LIMIT 5"
        ).fetchall()
        for r in rows:
            print(f'  {dict(r)}')
    except Exception as e:
        print(f'  ERROR: {e}')
    print()

    # 11. 检查所有精灵的 primary_type 是否在 RocoType 枚举中
    print('=== 11. primary_type 不在 RocoType 枚举中的形态 ===')
    valid_types = {'normal', 'grass', 'fire', 'water', 'light', 'dark', 'dragon',
                   'ice', 'ghost', 'ground', 'machine', 'insect', 'poison', 'flying',
                   'fighting', 'psychic', 'rock', 'steel', 'fairy', 'electric'}
    try:
        rows = c.execute(
            "SELECT DISTINCT primary_type FROM pet_forms "
            "WHERE primary_type IS NOT NULL"
        ).fetchall()
        all_types = {r[0] for r in rows}
        invalid = all_types - valid_types
        print(f'  数据库中出现的 primary_type: {sorted(all_types)}')
        print(f'  不在 RocoType 枚举中的: {sorted(invalid)}')
        if invalid:
            for t in invalid:
                n = c.execute(
                    'SELECT COUNT(*) FROM pet_forms WHERE primary_type = ?',
                    (t,)).fetchone()[0]
                print(f'    {t}: {n} 个形态')
    except Exception as e:
        print(f'  ERROR: {e}')
    print()

    # 12. 检查是否有 form_uid 为 NULL/空/重复的
    print('=== 12. form_uid 异常检查 ===')
    try:
        n_null = c.execute(
            "SELECT COUNT(*) FROM pet_forms WHERE form_uid IS NULL OR form_uid = ''"
        ).fetchone()[0]
        print(f'  form_uid 为 NULL/空的形态数: {n_null}')
        n_dup = c.execute(
            "SELECT COUNT(*) FROM (SELECT form_uid FROM pet_forms GROUP BY form_uid HAVING COUNT(*) > 1)"
        ).fetchone()[0]
        print(f'  form_uid 重复的: {n_dup}')
    except Exception as e:
        print(f'  ERROR: {e}')
    print()

    conn.close()
    print('=== 诊断完成 ===')


if __name__ == '__main__':
    main()
