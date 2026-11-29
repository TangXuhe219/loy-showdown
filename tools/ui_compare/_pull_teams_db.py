# -*- coding: utf-8 -*-
"""二进制安全拉取真机 teams.db 并检查 schema/内容。"""
import sqlite3
import subprocess

proc = subprocess.run(
    ["adb", "exec-out", "run-as", "com.loyshowdown.app", "cat", "files/teams.db"],
    capture_output=True,
)
path = r"d:\VScodeWorkspace\loy_showdown\reports\teams_pull.db"
with open(path, "wb") as f:
    f.write(proc.stdout)
print("bytes:", len(proc.stdout))

conn = sqlite3.connect(path)
cur = conn.cursor()
cur.execute("SELECT name, sql FROM sqlite_master WHERE type='table'")
for name, sql in cur.fetchall():
    print("TABLE:", name)
    print(sql)
    print("---")
cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
tables = [r[0] for r in cur.fetchall()]
for t in tables:
    try:
        cur.execute("SELECT COUNT(*) FROM %s" % t)
        print("count(%s) = %d" % (t, cur.fetchone()[0]))
    except Exception as e:
        print("count(%s) error: %s" % (t, e))
conn.close()
