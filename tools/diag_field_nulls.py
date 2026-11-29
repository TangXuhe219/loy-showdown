"""[已弃用] 深度字段诊断：检查 skills 和 pet_forms 表中所有字段的 null/异常情况。

⚠️ DEPRECATED (2026-07-21): 本脚本的功能已由 data_validator.py 完全替代。
   新脚本提供更完整的交叉验证（pak vs bwiki vs DB）+ HTML 可视化仪表盘。
   请使用: python tools/data_validator.py

原始功能：模拟 _formRowToModel 和 skillRowToModel 的字段访问路径，
找出可能导致 Provider 抛异常的字段。

运行：python tools/diag_field_nulls.py
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

DB_PATH = Path(r"D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite")


def main() -> None:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    print("=== skills 表字段 null 统计 ===")
    cur.execute("PRAGMA table_info(skills)")
    skill_cols = [r["name"] for r in cur.fetchall()]
    print(f"skills 表字段: {skill_cols}")
    print()

    for col in skill_cols:
        cur.execute(f"SELECT COUNT(*) AS n FROM skills WHERE {col} IS NULL")
        n = cur.fetchone()["n"]
        total = cur.execute("SELECT COUNT(*) FROM skills").fetchone()[0]
        marker = "  ← NULL EXISTS!" if n > 0 else ""
        print(f"  {col}: {n}/{total} NULL{marker}")

    print()
    print("=== skills 表 type 字段值分布 ===")
    cur.execute("SELECT type, COUNT(*) AS n FROM skills GROUP BY type ORDER BY n DESC")
    for r in cur.fetchall():
        print(f"  {r['type']!r}: {r['n']}")

    print()
    print("=== skills 表 category 字段值分布 ===")
    cur.execute(
        "SELECT category, COUNT(*) AS n FROM skills GROUP BY category ORDER BY n DESC"
    )
    for r in cur.fetchall():
        print(f"  {r['category']!r}: {r['n']}")

    print()
    print("=== skills 表 usage 字段值分布 ===")
    cur.execute(
        "SELECT usage, COUNT(*) AS n FROM skills GROUP BY usage ORDER BY n DESC"
    )
    for r in cur.fetchall():
        print(f"  {r['usage']!r}: {r['n']}")

    print()
    print("=== skills 表 power_type 字段值分布 ===")
    cur.execute(
        "SELECT power_type, COUNT(*) AS n FROM skills GROUP BY power_type ORDER BY n DESC"
    )
    for r in cur.fetchall():
        print(f"  {r['power_type']!r}: {r['n']}")

    print()
    print("=== skills 表 cost_base 为 NULL 但 power_type=fixed 的行 ===")
    cur.execute(
        "SELECT skill_uid, name, power_type, power_value, cost_base FROM skills "
        "WHERE cost_base IS NULL"
    )
    rows = cur.fetchall()
    print(f"  共 {len(rows)} 行 cost_base=NULL")
    for r in rows[:10]:
        print(f"    {dict(r)}")

    print()
    print("=== pet_forms 表字段 null 统计 ===")
    cur.execute("PRAGMA table_info(pet_forms)")
    pet_cols = [r["name"] for r in cur.fetchall()]
    print(f"pet_forms 表字段: {pet_cols}")

    print()
    for col in pet_cols:
        cur.execute(f"SELECT COUNT(*) AS n FROM pet_forms WHERE {col} IS NULL")
        n = cur.fetchone()["n"]
        total = cur.execute("SELECT COUNT(*) FROM pet_forms").fetchone()[0]
        marker = "  ← NULL EXISTS!" if n > 0 else ""
        print(f"  {col}: {n}/{total} NULL{marker}")

    print()
    print("=== pet_forms 表 evolution_stage 为 NULL 的行 ===")
    cur.execute(
        "SELECT pokedex_no, pet_name, form_name, form_type, evolution_stage "
        "FROM pet_forms WHERE evolution_stage IS NULL"
    )
    rows = cur.fetchall()
    print(f"  共 {len(rows)} 行 evolution_stage=NULL")
    for r in rows[:10]:
        print(f"    {dict(r)}")

    print()
    print("=== pet_forms 表 family_id 为 NULL/空 的行 ===")
    cur.execute(
        "SELECT pokedex_no, pet_name, form_name, form_type, family_id "
        "FROM pet_forms WHERE family_id IS NULL OR family_id = ''"
    )
    rows = cur.fetchall()
    print(f"  共 {len(rows)} 行 family_id=NULL/空")
    for r in rows[:10]:
        print(f"    {dict(r)}")

    print()
    print("=== pet_forms 表 hp/attack/speed 等数值字段 NULL 检查 ===")
    for col in ["hp", "attack", "magic_attack", "defense", "magic_defense", "speed"]:
        cur.execute(
            f"SELECT COUNT(*) AS n FROM pet_forms WHERE {col} IS NULL"
        )
        n = cur.fetchone()["n"]
        marker = "  ← NULL EXISTS!" if n > 0 else ""
        print(f"  {col}: {n} NULL{marker}")

    print()
    print("=== pet_form_skills 表 learn_method 值分布 ===")
    cur.execute(
        "SELECT learn_method, COUNT(*) AS n FROM pet_form_skills "
        "GROUP BY learn_method ORDER BY n DESC"
    )
    for r in cur.fetchall():
        print(f"  {r['learn_method']!r}: {r['n']}")

    print()
    print("=== pet_form_skills 表 learn_level NULL 检查 ===")
    cur.execute(
        "SELECT COUNT(*) AS n FROM pet_form_skills WHERE learn_level IS NULL"
    )
    n = cur.fetchone()["n"]
    print(f"  learn_level NULL: {n}")

    print()
    print("=== 模拟 _formRowToModel：检查每个形态的转换路径 ===")
    # 模拟 _formRowToModel 的字段访问
    # 关键：row.formUid, row.packetFormId, row.formName, row.pokedexNo, row.petName,
    #       row.formType, row.evolutionStage, row.primaryType, row.secondaryType,
    #       row.hp, row.attack, row.magicAttack, row.defense, row.magicDefense, row.speed
    # 这些字段在 Drift 中如果是非 null 字段，数据库为 NULL 时读取会抛异常！
    cur.execute(
        """
        SELECT pf.pokedex_no, pf.pet_name, pf.form_name, pf.form_type, pf.form_uid,
               pf.evolution_stage, pf.primary_type, pf.secondary_type,
               pf.hp, pf.attack, pf.magic_attack, pf.defense, pf.magic_defense, pf.speed,
               pf.trait_uid, mo.is_used
        FROM pet_forms pf
        LEFT JOIN pet_form_manual_overrides mo ON pf.form_uid = mo.form_uid
        """
    )
    all_forms = cur.fetchall()
    print(f"  总形态数: {len(all_forms)}")

    critical_fields = [
        "form_uid", "evolution_stage", "primary_type",
        "hp", "attack", "magic_attack", "defense", "magic_defense", "speed",
    ]
    problem_forms = []
    for form in all_forms:
        for field in critical_fields:
            if form[field] is None:
                problem_forms.append((dict(form), field))
                break

    print(f"  关键字段为 NULL 的形态数: {len(problem_forms)}")
    for form, field in problem_forms[:20]:
        print(f"    {form['pokedex_no']} {form['pet_name']} {form['form_type']}: {field}=NULL")

    print()
    print("=== 模拟 _buildPet：检查每个 pokedex_no 分组的 default 形态 ===")
    # _buildPet 中：normalForms.firstWhere(formType == 'default', orElse: ...)
    # 如果 normalForms 为空，orElse 会取 forms.first，但 forms 不会为空（byPokedexNo 分组保证）
    cur.execute(
        """
        SELECT pokedex_no, COUNT(*) AS n,
               SUM(CASE WHEN form_type = 'default' THEN 1 ELSE 0 END) AS default_count,
               SUM(CASE WHEN form_type LIKE '%leader' THEN 1 ELSE 0 END) AS leader_count
        FROM pet_forms
        GROUP BY pokedex_no
        """
    )
    groups = cur.fetchall()
    no_default = [g for g in groups if g["default_count"] == 0]
    only_leader = [g for g in groups if g["n"] == g["leader_count"]]
    print(f"  总分组数: {len(groups)}")
    print(f"  无 default 形态的分组数: {len(no_default)}")
    for g in no_default[:10]:
        print(f"    pokedex_no={g['pokedex_no']}: n={g['n']}, default={g['default_count']}, leader={g['leader_count']}")
    print(f"  全部是 leader 形态的分组数: {len(only_leader)}")
    for g in only_leader[:10]:
        print(f"    pokedex_no={g['pokedex_no']}: n={g['n']}")

    print()
    print("=== 检查 traits 表完整性 ===")
    cur.execute("PRAGMA table_info(traits)")
    trait_cols = [r["name"] for r in cur.fetchall()]
    print(f"  traits 表字段: {trait_cols}")

    cur.execute(
        "SELECT trait_uid, COUNT(*) AS n FROM traits GROUP BY trait_uid HAVING COUNT(*) > 1"
    )
    dup = cur.fetchall()
    print(f"  trait_uid 重复数: {len(dup)}")

    cur.execute(
        "SELECT COUNT(*) AS n FROM traits WHERE trait_name IS NULL OR trait_name = ''"
    )
    n = cur.fetchone()["n"]
    print(f"  trait_name 为 NULL/空的行数: {n}")

    print()
    print("=== 检查 pet_forms.trait_uid 引用的 traits 是否存在 ===")
    cur.execute(
        """
        SELECT COUNT(*) AS n
        FROM pet_forms pf
        LEFT JOIN traits t ON pf.trait_uid = t.trait_uid
        WHERE pf.trait_uid IS NOT NULL AND t.trait_uid IS NULL
        """
    )
    n = cur.fetchone()["n"]
    print(f"  pet_forms.trait_uid 引用但 traits 表不存在的行数: {n}")
    if n > 0:
        cur.execute(
            """
            SELECT pf.pokedex_no, pf.pet_name, pf.form_type, pf.trait_uid
            FROM pet_forms pf
            LEFT JOIN traits t ON pf.trait_uid = t.trait_uid
            WHERE pf.trait_uid IS NOT NULL AND t.trait_uid IS NULL
            LIMIT 10
            """
        )
        for r in cur.fetchall():
            print(f"    {dict(r)}")

    print()
    print("=== 诊断完成 ===")
    conn.close()


if __name__ == "__main__":
    main()
