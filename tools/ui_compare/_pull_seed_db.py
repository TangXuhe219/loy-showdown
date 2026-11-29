# -*- coding: utf-8 -*-
"""二进制安全拉取 seed_rust.db 并查询精灵 formUid。"""
import sqlite3
import subprocess

proc = subprocess.run(
    ["adb", "exec-out", "run-as", "com.loyshowdown.app", "cat", "files/seed_data/seed_rust.db"],
    capture_output=True,
)
path = r"d:\VScodeWorkspace\loy_showdown\reports\seed_rust_pull.db"
with open(path, "wb") as f:
    f.write(proc.stdout)
print("bytes:", len(proc.stdout))

conn = sqlite3.connect(path)
cur = conn.cursor()
cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
tables = [r[0] for r in cur.fetchall()]
print("tables:", tables)
for t in tables[:6]:
    try:
        cur.execute("SELECT COUNT(*) FROM %s" % t)
        print("count(%s) = %d" % (t, cur.fetchone()[0]))
    except Exception as e:
        print("count(%s) error: %s" % (t, e))
# 找精灵表：含 form_uid 或 pokedex 的表
for t in tables:
    cur.execute("PRAGMA table_info(%s)" % t)
    cols = [r[1] for r in cur.fetchall()]
    if any("form" in c or "pokedex" in c or "pet" in c for c in cols):
        print("CANDIDATE:", t, cols[:8])
conn.close()
