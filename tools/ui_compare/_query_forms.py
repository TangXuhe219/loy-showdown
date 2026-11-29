# -*- coding: utf-8 -*-
"""查询 pet_forms 的真实 form_uid 与技能 id（构造队伍用）。"""
import sqlite3

conn = sqlite3.connect(r"d:\VScodeWorkspace\loy_showdown\reports\seed_rust_pull.db")
cur = conn.cursor()
cur.execute("SELECT form_uid, pokedex_no, pet_name, form_name, primary_type FROM pet_forms ORDER BY pokedex_no LIMIT 12")
for row in cur.fetchall():
    print(row)
print("---skills---")
cur.execute("SELECT id, name FROM skills ORDER BY id LIMIT 8")
for row in cur.fetchall():
    print(row)
conn.close()
