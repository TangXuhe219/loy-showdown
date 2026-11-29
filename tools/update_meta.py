import os
import sqlite3

# 动态计算数据库路径（脚本位于 tools/，权威开发库位于上级 .dev_data/ 目录）
DEFAULT_DB = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    '.dev_data',
    'loy_showdown.sqlite',
)

conn = sqlite3.connect(DEFAULT_DB)
cursor = conn.cursor()

print('Before:')
cursor.execute("SELECT key, value FROM app_meta WHERE key LIKE 'active_pack%' OR key LIKE 'pack_%version'")
for k, v in cursor.fetchall():
    print(f'  {k}: {v}')

try:
    cursor.execute("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('active_pack_family_id', 'com.loyshowdown.roco11')")
    cursor.execute("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('active_pack_version', '1.0.0')")
    conn.commit()
    print('已提交事务')
except Exception as e:
    conn.rollback()
    print(f'发生异常，已回滚事务: {e}')
    conn.close()
    raise

print('\nAfter:')
cursor.execute("SELECT key, value FROM app_meta WHERE key LIKE 'active_pack%' OR key LIKE 'pack_%version'")
for k, v in cursor.fetchall():
    print(f'  {k}: {v}')

conn.close()
print('\nDone!')
