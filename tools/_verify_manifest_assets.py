"""临时验证脚本：检查 manifest.json 的 asset_base_url 和 assets 路径重映射。"""
import json
from collections import Counter

with open('loy_pack_workspace/active_pack/manifest.json', 'r', encoding='utf-8') as f:
    m = json.load(f)

print('asset_base_url:', m.get('asset_base_url'))
print('schema_version:', m.get('schema_version'))
print('pack_version:', m.get('pack_version'))
print('build_id:', m.get('build_id'))

assets = m.get('assets', [])
print('assets total:', len(assets))

# 按目录前缀分组统计
prefixes = Counter()
for a in assets:
    parts = a['path'].split('/')
    prefix = '/'.join(parts[:3]) if len(parts) >= 3 else parts[0]
    prefixes[prefix] += 1

# top-level + 二级目录统计（更清晰）
top = Counter()
second = Counter()
for a in assets:
    parts = a['path'].split('/')
    top[parts[0]] += 1
    if len(parts) >= 2:
        second['/'.join(parts[:2])] += 1
print('top-level 目录统计:')
for k, v in sorted(top.items()):
    print(f'  {k}: {v}')
print()
print('二级目录统计:')
for k, v in sorted(second.items()):
    print(f'  {k}: {v}')
print()
print('（旧的三级前缀统计已省略，避免每个文件单独列出）')

# 抽样检查 head/head_big 路径（确认无 images/ 前缀）
print()
print('head 抽样（应无 images/ 前缀）:')
n = 0
for a in assets:
    if a['path'].startswith('icons/pets/head/'):
        print(f"  {a['path']} (sha={a['sha256'][:12]}..., size={a['size']})")
        n += 1
        if n >= 3:
            break

print('head_big 抽样（应无 images/ 前缀）:')
n = 0
for a in assets:
    if a['path'].startswith('icons/pets/head_big/'):
        print(f"  {a['path']} (sha={a['sha256'][:12]}..., size={a['size']})")
        n += 1
        if n >= 3:
            break

# 确认无 images/ 前缀残留（路径重映射应已全部去掉 images/ 段）
bad = [a['path'] for a in assets if a['path'].startswith('images/')]
print()
print('残留 images/ 前缀的条目数:', len(bad))
if bad:
    print('  示例:', bad[:3])

# sprites 抽样（验证修复后已纳入清单）
print()
print('sprites 抽样（应存在于清单）:')
n = 0
for a in assets:
    if a['path'].startswith('sprites/pets/'):
        print(f"  {a['path']} ({a['size']} bytes)")
        n += 1
        if n >= 3:
            break

# 拼接 URL 验证（asset_base_url + path）
if assets and m.get('asset_base_url'):
    sample = assets[0]
    url = m['asset_base_url'] + sample['path']
    print()
    print('URL 拼接示例:')
    print(f'  {url}')
