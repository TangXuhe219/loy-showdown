#!/usr/bin/env python3
"""修复 flutter_bootstrap.js：移除 dart2wasm 失败留下的空 build entry。"""
import re
import sys

BOOTSTRAP = r'd:\VScodeWorkspace\loy_showdown\build\web\flutter_bootstrap.js'

with open(BOOTSTRAP, 'r', encoding='utf-8') as f:
    content = f.read()

# 移除空的 build entry: ,{} 或 {}
content = re.sub(r',\s*\{\s*\}', '', content)
# 如果 {} 在开头
content = re.sub(r'\{\s*\},\s*', '', content, count=1)

# 验证修复结果
match = re.search(r'"builds":\[(.*?)\]', content)
if match:
    builds = match.group(1)
    print(f'Build entries after fix: [{builds}]')
    if builds.strip() == '':
        print('ERROR: no build entries left!')
        sys.exit(1)
else:
    print('ERROR: could not find builds config')
    sys.exit(1)

with open(BOOTSTRAP, 'w', encoding='utf-8') as f:
    f.write(content)

print('OK: bootstrap fixed')