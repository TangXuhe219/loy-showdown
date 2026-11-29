"""临时诊断脚本：检查 pet_forms 和 pet_form_manual_overrides 表一致性。

重点检查：
1. pet_forms 中有但 pet_form_manual_overrides 中没有对应行的形态（INNER JOIN 会丢失）
2. evolves_from_id 指向 is_used=0 形态的形态（进化链断裂）
3. evolution_stage 为 0 或异常的形态
4. 家族内进化链完整性
"""
import sqlite3
import sys


def main(db_path: str) -> None:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    print(f"数据库: {db_path}")
    print(f"schema_version: {cur.execute('PRAGMA user_version').fetchone()[0]}")
    print()

    # 检查 1：pet_forms 中有但 pet_form_manual_overrides 中没有对应行的形态
    print("=" * 70)
    print("检查 1：pet_forms 中有但 pet_form_manual_overrides 中没有对应行的形态")
    print("  （allPetForms 使用 INNER JOIN，这些形态会被丢弃）")
    print("=" * 70)
    cur.execute("""
        SELECT pf.pokedex_no, pf.pet_name, pf.form_type, pf.form_name, pf.id
        FROM pet_forms pf
        LEFT JOIN pet_form_manual_overrides pfm ON pfm.id = pf.id
        WHERE pfm.id IS NULL
        ORDER BY pf.pokedex_no
    """)
    rows = cur.fetchall()
    print(f"数量: {len(rows)}")
    for r in rows[:30]:
        print(f"  pokedex_no={r['pokedex_no']}, pet_name={r['pet_name']}, "
              f"form_type={r['form_type']}, form_name={r['form_name']}, id={r['id']}")
    print()

    # 检查 2：allPetForms() 视图（is_used=1 + INNER JOIN）后，normalForms 为空的精灵
    print("=" * 70)
    print("检查 2：allPetForms() 视图后，normalForms 为空的精灵")
    print("  （form_type 全部以 'leader' 结尾，导致 Pet.forms 为空）")
    print("=" * 70)
    cur.execute("""
        SELECT pf.pokedex_no,
               MIN(pf.pet_name) AS pet_name,
               GROUP_CONCAT(pf.form_type || ':' || COALESCE(pf.form_name, 'NULL'), ' | ') AS forms_summary,
               COUNT(*) AS visible_count
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides pfm ON pfm.id = pf.id
        WHERE pfm.is_used = 1
        GROUP BY pf.pokedex_no
        HAVING SUM(CASE WHEN pf.form_type NOT LIKE '%leader' THEN 1 ELSE 0 END) = 0
        ORDER BY pf.pokedex_no
    """)
    rows = cur.fetchall()
    print(f"数量: {len(rows)}")
    for r in rows[:30]:
        print(f"  pokedex_no={r['pokedex_no']}, pet_name={r['pet_name']}, "
              f"visible_count={r['visible_count']}")
        print(f"    forms: {r['forms_summary']}")
    print()

    # 检查 3：evolves_from_id 指向 is_used=0 或不存在 manual_overrides 行的形态
    print("=" * 70)
    print("检查 3：evolves_from_id 指向 is_used=0 或无 manual_overrides 行的形态")
    print("  （进化链断裂：父形态被过滤，子形态成为孤儿）")
    print("=" * 70)
    cur.execute("""
        SELECT pf.pokedex_no, pf.pet_name, pf.form_type, pf.form_name,
               pf.evolves_from_id,
               parent.form_type AS parent_form_type,
               parent.pet_name AS parent_pet_name,
               pfm.is_used AS parent_is_used
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides pfm ON pfm.id = pf.id
        WHERE pfm.is_used = 1
          AND pf.evolves_from_id IS NOT NULL
          AND (
            pf.evolves_from_id NOT IN (
              SELECT pf2.id FROM pet_forms pf2
              INNER JOIN pet_form_manual_overrides pfm2 ON pfm2.id = pf2.id
              WHERE pfm2.is_used = 1
            )
          )
        ORDER BY pf.pokedex_no
    """)
    rows = cur.fetchall()
    print(f"数量: {len(rows)}（父形态被 is_used=0 过滤或不存在）")
    for r in rows[:30]:
        print(f"  pokedex_no={r['pokedex_no']}, pet_name={r['pet_name']}, "
              f"form_type={r['form_type']}, evolves_from_id={r['evolves_from_id']}")
        if r['parent_form_type']:
            print(f"    父形态: pet_name={r['parent_pet_name']}, "
                  f"form_type={r['parent_form_type']}, is_used={r['parent_is_used']}")
        else:
            print(f"    父形态: 不存在（id={r['evolves_from_id']}）")
    print()

    # 检查 4：evolution_stage 异常的形态
    print("=" * 70)
    print("检查 4：evolution_stage <= 0 的形态")
    print("=" * 70)
    cur.execute("""
        SELECT pf.pokedex_no, pf.pet_name, pf.form_type, pf.form_name, pf.evolution_stage
        FROM pet_forms pf
        WHERE pf.evolution_stage <= 0
        ORDER BY pf.pokedex_no
    """)
    rows = cur.fetchall()
    print(f"数量: {len(rows)}")
    for r in rows[:30]:
        print(f"  pokedex_no={r['pokedex_no']}, pet_name={r['pet_name']}, "
              f"form_type={r['form_type']}, evolution_stage={r['evolution_stage']}")
    print()

    # 检查 5：统计 visible 形态数量
    print("=" * 70)
    print("检查 5：allPetForms() 可见形态统计")
    print("=" * 70)
    cur.execute("""
        SELECT COUNT(*) AS total_visible,
               COUNT(DISTINCT pf.pokedex_no) AS distinct_pokedex_no,
               SUM(CASE WHEN pf.form_type = 'default' THEN 1 ELSE 0 END) AS default_count,
               SUM(CASE WHEN pf.form_type = 'variant' THEN 1 ELSE 0 END) AS variant_count,
               SUM(CASE WHEN pf.form_type = 'leader' THEN 1 ELSE 0 END) AS leader_count,
               SUM(CASE WHEN pf.form_type = 'variant_leader' THEN 1 ELSE 0 END) AS variant_leader_count
        FROM pet_forms pf
        INNER JOIN pet_form_manual_overrides pfm ON pfm.id = pf.id
        WHERE pfm.is_used = 1
    """)
    r = cur.fetchone()
    print(f"  total_visible: {r['total_visible']}")
    print(f"  distinct_pokedex_no: {r['distinct_pokedex_no']}")
    print(f"  default: {r['default_count']}")
    print(f"  variant: {r['variant_count']}")
    print(f"  leader: {r['leader_count']}")
    print(f"  variant_leader: {r['variant_leader_count']}")
    print()

    # 检查 6：family_id 为空的精灵
    print("=" * 70)
    print("检查 6：family_id 为空或 NULL 的形态")
    print("=" * 70)
    cur.execute("""
        SELECT pf.pokedex_no, pf.pet_name, pf.form_type, pf.family_id
        FROM pet_forms pf
        WHERE pf.family_id IS NULL OR pf.family_id = ''
        ORDER BY pf.pokedex_no
    """)
    rows = cur.fetchall()
    print(f"数量: {len(rows)}")
    for r in rows[:30]:
        print(f"  pokedex_no={r['pokedex_no']}, pet_name={r['pet_name']}, "
              f"form_type={r['form_type']}, family_id={r['family_id']}")
    print()

    conn.close()


if __name__ == "__main__":
    db_path = sys.argv[1] if len(sys.argv) > 1 else r"D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite"
    main(db_path)