import sqlite3
from pathlib import Path

conn = sqlite3.connect(Path(__file__).resolve().parent.parent / '.dev_data' / 'loy_showdown.sqlite')
cursor = conn.cursor()

print('Tables in database:')
cursor.execute("SELECT name FROM sqlite_master WHERE type='table'")
for row in cursor.fetchall():
    print(f'  {row[0]}')

# 检查是否有 app_meta 表
cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='app_meta'")
if cursor.fetchone():
    print('\napp_meta table exists.')
    cursor.execute("SELECT * FROM app_meta")
    for row in cursor.fetchall():
        print(f'  {row}')
else:
    print('\nNo app_meta table found!')

conn.close()
