# -*- coding: utf-8 -*-
"""验证真机 teams.db 是否含迁移后的 2 支队伍。"""
import sqlite3
import subprocess

proc = subprocess.run(
    ["adb", "exec-out", "run-as", "com.loyshowdown.app", "cat", "files/teams.db"],
    capture_output=True,
)
path = r"d:\VScodeWorkspace\loy_showdown\reports\teams_verify.db"
with open(path, "wb") as f:
    f.write(proc.stdout)
print("bytes:", len(proc.stdout))

conn = sqlite3.connect(path)
cur = conn.cursor()
cur.execute("SELECT id, name, is_dirty FROM teams")
for row in cur.fetchall():
    print("TEAM:", row)
cur.execute("SELECT team_id, slot_index, pet_form_uid, skills_json FROM team_slots ORDER BY team_id, slot_index")
for row in cur.fetchall():
    print("SLOT:", row)
conn.close()
