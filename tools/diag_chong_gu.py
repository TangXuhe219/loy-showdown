"""诊断虫蛊/相位移动/腐化技能的完整信息。"""
import sqlite3
import json
import sys
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite'

conn = sqlite3.connect(DB_PATH)
conn.row_factory = sqlite3.Row
cur = conn.cursor()

# 查询三个技能的完整信息
cur.execute("""
    SELECT game_skill_id, skill_uid, name, type, category, usage,
           cost_base, power_type, power_value, power_description,
           description, is_real_skill, is_effect_container,
           max_hits, counter_type, has_effects, transmission,
           has_burst, is_combo, is_interrupt, is_charge_skill,
           is_common, qiao_bian_scope, priority
    FROM skills
    WHERE name IN ('虫蛊', '相位移动', '腐化')
""")

rows = cur.fetchall()
print(f"找到 {len(rows)} 条记录\n")
for r in rows:
    d = dict(r)
    print(f"── {d['name']}（gameSkillId={d['game_skill_id']}）──")
    for k, v in d.items():
        if k == 'name':
            continue
        print(f"  {k}: {v!r}")
    print()

# 查询虫蛊被哪些形态学习
print("── 学习虫蛊的形态 ──")
cur.execute("""
    SELECT pf.pokedex_no, pf.pet_name, pf.form_name, pf.form_type,
           pfs.learn_method, pfs.learn_level
    FROM pet_form_skills pfs
    JOIN pet_forms pf ON pf.form_uid = pfs.pet_form_uid
    JOIN skills s ON s.skill_uid = pfs.skill_uid
    WHERE s.name = '虫蛊'
    ORDER BY pf.pokedex_no
""")
forms = cur.fetchall()
print(f"共 {len(forms)} 个形态学习虫蛊：")
for f in forms:
    print(f"  {f['pokedex_no']} {f['pet_name']}"
          f"{'(' + f['form_name'] + ')' if f['form_name'] else ''}"
          f" [form_type={f['form_type']}, learn_method={f['learn_method']}, learn_level={f['learn_level']}]")

conn.close()
