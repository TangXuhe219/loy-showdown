# -*- coding: utf-8 -*-
"""查看 teams.db schema 与内容。"""
import sqlite3

conn = sqlite3.connect(r"d:\VScodeWorkspace\loy_showdown\reports\teams.db")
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
