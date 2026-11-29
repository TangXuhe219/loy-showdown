"""深度清空数据库（阶段一a）。

实际实现效果：
- 备份当前数据库到 backup 目录
- 深度清空 pet_forms：保留 pokedex_no/pet_name/form_name/form_type/form_uid，
  清空其他所有字段（种族值/属性/描述/立绘/特性/进化链/身高体重等）
- 深度清空 skills：保留 name/game_skill_id/skill_uid，清空其他所有字段
- 完全清空关联表：pet_form_skills/traits/game_pet_id_maps/game_skill_id_maps/pet_form_manual_overrides

设计决策：
- 保留 form_uid：merge_bwiki_v37.py 通过 form_uid 匹配已有形态
- 保留 form_type：merge_bwiki_v37.py 步骤 1 需要修正 form_type
- 保留 pokedex_no/pet_name/form_name：红线字段，不可修改
- 保留 game_skill_id/skill_uid：merge_bwiki_v37.py 通过 skill_uid 匹配已有技能
- 单事务执行，异常自动回滚
- 清空后日志记录各表行数

安全要求：
- 备份在前，清空在后
- 备份文件命名：loy_showdown_backup_{timestamp}.sqlite
"""
import shutil
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

DB_PATH = Path(r"D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite")
BACKUP_DIR = DB_PATH.parent / "backup"

# pet_forms 保留字段（不可清空）
PET_FORMS_KEEP_FIELDS = {
    "form_uid", "pokedex_no", "pet_name", "form_name", "form_type",
}

# skills 保留字段（不可清空）
SKILLS_KEEP_FIELDS = {
    "skill_uid", "game_skill_id", "name",
}

# 完全清空的关联表
CLEAR_TABLES = [
    "pet_form_skills",
    "traits",
    "game_pet_id_maps",
    "game_skill_id_maps",
    "pet_form_manual_overrides",
]


def main():
    if not DB_PATH.exists():
        print(f"错误：数据库不存在 {DB_PATH}", file=sys.stderr)
        sys.exit(1)

    # 1. 备份数据库
    BACKUP_DIR.mkdir(exist_ok=True)
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    backup_path = BACKUP_DIR / f"loy_showdown_backup_{timestamp}.sqlite"
    print(f"1. 备份数据库到 {backup_path}")
    shutil.copy2(str(DB_PATH), str(backup_path))
    print(f"   备份完成（{backup_path.stat().st_size / 1024:.1f} KB）")

    # 2. 连接数据库
    conn = sqlite3.connect(str(DB_PATH))
    conn.execute("PRAGMA foreign_keys = OFF")  # 清空关联表时临时关闭外键检查
    cur = conn.cursor()

    # 3. 获取 pet_forms 和 skills 的所有字段名
    cur.execute("PRAGMA table_info(pet_forms)")
    pet_forms_fields = [r[1] for r in cur.fetchall()]
    cur.execute("PRAGMA table_info(skills)")
    skills_fields = [r[1] for r in cur.fetchall()]

    # 计算需要清空的字段
    pet_forms_clear_fields = [f for f in pet_forms_fields if f not in PET_FORMS_KEEP_FIELDS]
    skills_clear_fields = [f for f in skills_fields if f not in SKILLS_KEEP_FIELDS]

    print(f"\n2. pet_forms 保留字段: {sorted(PET_FORMS_KEEP_FIELDS)}")
    print(f"   pet_forms 清空字段: {pet_forms_clear_fields}")
    print(f"\n3. skills 保留字段: {sorted(SKILLS_KEEP_FIELDS)}")
    print(f"   skills 清空字段: {skills_clear_fields}")

    # 4. 执行深度清空（单事务）
    print(f"\n4. 开始深度清空...")
    conn.execute("BEGIN")

    try:
        # 4.1 清空 pet_forms 非保留字段
        # NOT NULL 字段使用默认值，允许 NULL 的字段设为 NULL
        # 有默认值的 NOT NULL 字段：obtainable=1, form_type='default', description='',
        #   has_shiny=0, primary_type 需要特殊处理（无默认值但 NOT NULL）
        # primary_type/secondary_type: NOT NULL 但无默认值，设为 'normal' 兜底
        # hp/attack/defense 等: NOT NULL 但无默认值，设为 0 兜底
        set_clauses = []
        for f in pet_forms_clear_fields:
            if f == "obtainable":
                set_clauses.append(f"{f} = 1")  # 默认值 1
            elif f == "description":
                set_clauses.append(f"{f} = ''")  # 默认值空串
            elif f == "has_shiny":
                set_clauses.append(f"{f} = 0")  # 默认值 0
            elif f in ("primary_type", "secondary_type"):
                set_clauses.append(f"{f} = 'normal'")  # NOT NULL 无默认值，兜底
            elif f in ("hp", "attack", "magic_attack", "defense", "magic_defense", "speed"):
                set_clauses.append(f"{f} = 0")  # NOT NULL 无默认值，兜底
            else:
                set_clauses.append(f"{f} = NULL")  # 允许 NULL 的字段
        set_sql = ", ".join(set_clauses)
        cur.execute(f"UPDATE pet_forms SET {set_sql}")
        pet_forms_affected = cur.rowcount
        print(f"   pet_forms: 清空 {len(pet_forms_clear_fields)} 个字段，影响 {pet_forms_affected} 行")

        # 4.2 清空 skills 非保留字段
        # NOT NULL 字段使用默认值
        set_clauses = []
        for f in skills_clear_fields:
            if f == "description":
                set_clauses.append(f"{f} = ''")  # 默认值空串
            elif f == "usage":
                set_clauses.append(f"{f} = 'active'")  # 默认值 active
            elif f == "cost_turn_reduction":
                set_clauses.append(f"{f} = 0")  # 默认值 0
            elif f == "defense_damage_reduction":
                set_clauses.append(f"{f} = 0.0")  # 默认值 0.0
            elif f == "counter_type":
                set_clauses.append(f"{f} = 'none'")  # 默认值 none
            elif f == "counter_damage_multiplier":
                set_clauses.append(f"{f} = 1.0")  # 默认值 1.0
            elif f == "counter_power_bonus":
                set_clauses.append(f"{f} = 0")  # 默认值 0
            elif f == "counter_hit_multiplier":
                set_clauses.append(f"{f} = 1.0")  # 默认值 1.0
            elif f == "priority":
                set_clauses.append(f"{f} = 0")  # 默认值 0
            elif f in ("has_effects", "transmission", "has_burst",
                       "is_combo", "is_interrupt", "is_charge_skill", "is_common"):
                set_clauses.append(f"{f} = 0")  # 默认值 0
            elif f == "notes":
                set_clauses.append(f"{f} = ''")  # 默认值空串
            elif f in ("type", "category", "cost_base"):
                # NOT NULL 无默认值，兜底
                if f == "type":
                    set_clauses.append(f"{f} = 'normal'")  # 属性兜底
                elif f == "category":
                    set_clauses.append(f"{f} = 'physical'")  # 分类兜底
                elif f == "cost_base":
                    set_clauses.append(f"{f} = 0")  # 能耗兜底
            else:
                set_clauses.append(f"{f} = NULL")  # 允许 NULL 的字段
        set_sql = ", ".join(set_clauses)
        cur.execute(f"UPDATE skills SET {set_sql}")
        skills_affected = cur.rowcount
        print(f"   skills: 清空 {len(skills_clear_fields)} 个字段，影响 {skills_affected} 行")

        # 4.3 完全清空关联表
        for table in CLEAR_TABLES:
            cur.execute(f"DELETE FROM {table}")
            affected = cur.rowcount
            print(f"   {table}: 删除 {affected} 行")

        conn.execute("COMMIT")
        print(f"\n5. 深度清空完成（事务已提交）")

    except Exception as e:
        conn.execute("ROLLBACK")
        print(f"\n错误：深度清空失败 - {e}（已回滚）", file=sys.stderr)
        conn.close()
        sys.exit(1)

    # 5. 验证清空结果
    print(f"\n6. 验证清空结果:")
    for table in ["pet_forms", "skills"] + CLEAR_TABLES:
        count = cur.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        print(f"   {table}: {count} 行")

    # 检查 pet_forms 关键字段是否保留
    print(f"\n7. 验证 pet_forms 保留字段:")
    for field in sorted(PET_FORMS_KEEP_FIELDS):
        nonnull = cur.execute(
            f"SELECT COUNT(*) FROM pet_forms WHERE {field} IS NOT NULL"
        ).fetchone()[0]
        total = cur.execute("SELECT COUNT(*) FROM pet_forms").fetchone()[0]
        print(f"   {field}: {nonnull}/{total} 非空")

    # 检查 skills 保留字段是否保留
    print(f"\n8. 验证 skills 保留字段:")
    for field in sorted(SKILLS_KEEP_FIELDS):
        nonnull = cur.execute(
            f"SELECT COUNT(*) FROM skills WHERE {field} IS NOT NULL"
        ).fetchone()[0]
        total = cur.execute("SELECT COUNT(*) FROM skills").fetchone()[0]
        print(f"   {field}: {nonnull}/{total} 非空")

    conn.execute("PRAGMA foreign_keys = ON")
    conn.close()
    print(f"\n备份文件: {backup_path}")
    print(f"如需回滚，请将备份文件复制回 {DB_PATH}")


if __name__ == "__main__":
    main()
