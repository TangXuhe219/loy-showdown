#!/usr/bin/env python3
"""Apply v62 migration: bump schemaVersion + add UPDATE backfill."""
import re

path = r'D:\VScodeWorkspace\loy_showdown\lib\data\database.dart'

with open(path, 'r', encoding='utf-8') as f:
    content = f.read()

# 1. Bump schemaVersion
content = content.replace('int get schemaVersion => 61;', 'int get schemaVersion => 62;', 1)

# 2. Insert v62 block
old_insertion = '          }\n        },\n        beforeOpen: (details) async {\n          // 启用 SQLite 外键约束（默认关闭）。'

new_insertion = '''          }
          // v62 非破坏性：回补 skills.transmission 值（旧数据库 ADD COLUMN 仅设 DEFAULT 0）。
          //
          // 背景：v15 迁移新增 transmission 列时用 DEFAULT 0，种子库中 5 个技能的
          // 传动值（减压阀/轮班/相位移动/六自由度 = 1）需要显式更新。旧数据库的
          // skills.transmission 一直为 0，导致传动模拟页面显示\"当前技能均无传动值\"。
          //
          // 非破坏性：仅 UPDATE，不修改表结构，不影响现有数据。
          if (from < 62) {
            await customStatement(
              \"UPDATE skills SET transmission = 1 WHERE name IN ('减压阀', '轮班', '相位移动', '六自由度')\",
            );
          }
        },
        beforeOpen: (details) async {
          // 启用 SQLite 外键约束（默认关闭）。'''

count = content.count(old_insertion)
print(f'Found {count} insertion point(s)')

if count >= 1:
    content = content.replace(old_insertion, new_insertion, 1)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(content)
    print('SUCCESS: v62 migration applied')
else:
    print('ERROR: insertion point not found')
    # Debug
    idx = content.find('beforeOpen: (details) async {')
    if idx > 0:
        print(f'Found beforeOpen at index {idx}')
        before = content[max(0,idx-70):idx+70]
        for i, line in enumerate(before.split('\n')):
            print(f'{i}: {repr(line)}')