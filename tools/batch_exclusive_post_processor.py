#!/usr/bin/env python3
"""后处理器：将共享的 pet 映射条目唯一化（利用 pets.json 形态 id）。

命名规范（与 loy_asset_manager「设专属」闭环完全一致）：
    {前缀}{家族拼音根}_f{formId}
    前缀：JL_ / headicon_ / headicon_256_；formId 取 assets/seed_data/pets.json
    中 form.id（全局唯一，不依赖 DB 的 game_pet_id —— 该字段大量为 NULL）。
    异色文件 = 普通色基础名 + _yise，映射 value 只写普通色基础名。

行为：
  1. 检测 petSpriteAssetMap / petHeadAssetMap / petHeadBigAssetMap 中
     被多个 key 引用同一 value 的共享条目；
  2. 对每个共享 key：复制当前共享文件（含异色）到唯一命名目标；
  3. 改写映射 value 为唯一命名（闭环：客户端按新映射加载，互不影响）。

警告：已有手动编辑时（loy_asset_manager 设专属后），
      永远不要运行 generate_asset_map_dart.py —— 会丢失编辑。
      本脚本可安全运行：已唯一的条目（value 仅被一个 key 引用）不触碰。

用法：
  python tools/batch_exclusive_post_processor.py            # 干跑，仅打印计划
  python tools/batch_exclusive_post_processor.py --execute  # 实际执行
"""

import json
import os
import re
import shutil
import subprocess
import sys

EXECUTE = '--execute' in sys.argv
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAP_FILE = os.path.join(ROOT, 'lib', 'data', 'pet_asset_map.dart')
PETS_JSON = os.path.join(ROOT, 'assets', 'seed_data', 'pets.json')

RESOURCE_DIRS = {
    'petSpriteAssetMap': 'assets/images/sprites/pets',
    'petHeadAssetMap': 'assets/images/icons/pets/head',
    'petHeadBigAssetMap': 'assets/images/icons/pets/head_big',
}
PREFIXES = {
    'petSpriteAssetMap': 'JL_',
    'petHeadAssetMap': 'headicon_',
    'petHeadBigAssetMap': 'headicon_256_',
}
# 与 loy_asset_manager 扫描器的家族拼音根推导规则一致：
# 去前缀后按序命中一个后缀即剥离（_yise 最后兜底）。
STRIP_SUFFIXES = {
    'petSpriteAssetMap': ['_leader', '_shouling', '_yise'],
    'petHeadAssetMap': ['_shouling', '_yise'],
    'petHeadBigAssetMap': ['_shouling', '_leader', '_yise'],
}
PNG_FALLBACK_DIRS = {
    'petSpriteAssetMap': None,
    'petHeadAssetMap': 'assets/icons/pets/head',
    'petHeadBigAssetMap': None,
}
SHINY = '_yise'
MAP_ORDER = ['petSpriteAssetMap', 'petHeadAssetMap', 'petHeadBigAssetMap']


def extract_map(text: str, name: str) -> tuple[dict[str, str], int, int]:
    """从 Dart 源码中提取一个 const Map 的内容及 body 区间。"""
    start = text.find(f'const Map<String, String> {name} = {{')
    if start < 0:
        return {}, -1, -1
    body_start = text.index('{', start) + 1
    end = text.index('\n};', body_start)
    body = text[body_start:end]
    pairs = {}
    for line in body.split('\n'):
        m = re.match(
            r"""\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'\s*,?\s*$""",
            line,
        )
        if m:
            pairs[m.group(1)] = m.group(2)
    return pairs, body_start, end


def unescape(s: str) -> str:
    return s.replace("\\'", "'").replace('\\$', '$').replace('\\\\', '\\')


def find_shared(data: dict[str, str]) -> dict[str, list[str]]:
    """返回值被多个 key 共用的共享集合。"""
    v2k: dict[str, list[str]] = {}
    for k, v in data.items():
        v2k.setdefault(v, []).append(k)
    return {v: ks for v, ks in v2k.items() if len(ks) > 1}


# ── 1. 解析映射 ──
with open(MAP_FILE, encoding='utf-8') as f:
    raw = f.read()
normalized = raw.replace('\r\n', '\n')

maps: dict[str, dict[str, str]] = {}
ranges: dict[str, tuple[int, int]] = {}
for name in MAP_ORDER:
    pairs, start, end = extract_map(normalized, name)
    maps[name] = {unescape(k): unescape(v) for k, v in pairs.items()}
    ranges[name] = (start, end)

# ── 2. pets.json：形态 id 索引 ──
form_id_by_key: dict[str, int] = {}
with open(PETS_JSON, encoding='utf-8') as f:
    pets_data = json.load(f)
for pet in pets_data.get('pets', []):
    for fm in pet.get('forms') or []:
        key = f"{fm.get('pet_name')}|{fm.get('form_type')}|{fm.get('form_name') or ''}"
        fid = fm.get('id')
        if isinstance(fid, int) and fid > 0:
            form_id_by_key[key] = fid

# ── 3. 家族拼音根（与扫描器 considerRoot 同规则，取最短基础名）──
root_py_by_pet: dict[str, str] = {}


def consider_root(pet_name: str, value: str, map_name: str) -> None:
    prefix = PREFIXES[map_name]
    base = value[len(prefix):] if value.startswith(prefix) else value
    for s in STRIP_SUFFIXES[map_name]:
        if base.endswith(s):
            base = base[: -len(s)]
            break
    # 关键：剥离历史「设专属」产生的 _f{N} 尾缀（可能多层，如 _f213_f214），
    # 否则已有专属值（比族名更短）会污染家族拼音根，生成双后缀垃圾名。
    base = re.sub(r'(_f\d+)+$', '', base)
    if not base:
        return
    cur = root_py_by_pet.get(pet_name)
    if cur is None or len(base) < len(cur):
        root_py_by_pet[pet_name] = base


for name in MAP_ORDER:
    for key, v in maps[name].items():
        parts = key.split('|')
        if len(parts) >= 3:
            consider_root(parts[0], v, name)

# ── 4. 构建修复列表 ──
# (map_name, key, old_val, target, src_normal, src_shiny)
needs_fix: list[tuple[str, str, str, str, str, str]] = []
skipped_no_fid: list[tuple[str, str]] = []
skipped_no_root: list[tuple[str, str]] = []

for map_name in MAP_ORDER:
    shared = find_shared(maps[map_name])
    dir_abs = os.path.join(ROOT, RESOURCE_DIRS[map_name])
    png_fallback = PNG_FALLBACK_DIRS[map_name]

    for shared_val, keys in shared.items():
        for key in keys:
            parts = key.split('|')
            pet_name = parts[0] if parts else ''
            fid = form_id_by_key.get(key)
            root = root_py_by_pet.get(pet_name)
            if not fid:
                skipped_no_fid.append((map_name, key))
                continue
            if not root:
                skipped_no_root.append((map_name, key))
                continue

            target = f'{PREFIXES[map_name]}{root}_f{fid}'
            if target == shared_val:
                continue  # 已唯一，无需处理

            # 普通色源文件（webp 优先，head 目录回退 png）。
            src_normal = ''
            webp = os.path.join(dir_abs, f'{shared_val}.webp')
            if os.path.exists(webp):
                src_normal = webp
            elif png_fallback:
                png = os.path.join(ROOT, png_fallback, f'{shared_val}.png')
                if os.path.exists(png):
                    src_normal = png

            # 异色源文件（存在才复制；不存在则目标异色保持缺失现状）。
            src_shiny = ''
            shiny_webp = os.path.join(dir_abs, f'{shared_val}{SHINY}.webp')
            if os.path.exists(shiny_webp):
                src_shiny = shiny_webp

            needs_fix.append((map_name, key, shared_val, target,
                              src_normal, src_shiny))

copy_normal = sum(1 for n in needs_fix if n[4])
copy_shiny = sum(1 for n in needs_fix if n[5])
print(f'共享条目待唯一化: {len(needs_fix)}')
print(f'  其中需复制普通色文件: {copy_normal}（其余目标文件已存在）')
print(f'  其中需复制异色文件: {copy_shiny}')
if skipped_no_fid:
    print(f'跳过（pets.json 无形态 id）: {len(skipped_no_fid)}')
    for mn, k in skipped_no_fid[:10]:
        print(f'    {mn}: {k}')
if skipped_no_root:
    print(f'跳过（无法推导家族拼音根）: {len(skipped_no_root)}')
    for mn, k in skipped_no_root[:10]:
        print(f'    {mn}: {k}')
print('\n计划示例（前 15 条）:')
for mn, key, old, target, sn, ss in needs_fix[:15]:
    print(f'    [{mn}] {key}: {old} -> {target}'
          f'{"  (复制普通)" if sn else ""}{"  (复制异色)" if ss else ""}')

if not EXECUTE:
    print('\n干跑完成。加 --execute 执行。')
    sys.exit(0)

if not needs_fix:
    print('无可执行项，退出。')
    sys.exit(0)

# ── 5. 执行 ──

# 5a. 备份
backup = MAP_FILE + '.bak_exclusive_post'
shutil.copy2(MAP_FILE, backup)
print(f'备份: {backup}')

# 5b. 复制文件（目标已存在则跳过，保留可能的人工编辑版本）。
copied_n = copied_s = 0
for mn, key, old, target, src_normal, src_shiny in needs_fix:
    dir_abs = os.path.join(ROOT, RESOURCE_DIRS[mn])
    if src_normal:
        dst = os.path.join(dir_abs, f'{target}.webp')
        if not os.path.exists(dst):
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src_normal, dst)
            copied_n += 1
    if src_shiny:
        dst = os.path.join(dir_abs, f'{target}{SHINY}.webp')
        if not os.path.exists(dst):
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src_shiny, dst)
            copied_s += 1
print(f'文件复制: 普通色 {copied_n} / 异色 {copied_s}')

# 5c. 改写映射（倒序处理避免位置偏移）。
for map_name in reversed(MAP_ORDER):
    changed = {k: t for mn, k, ov, t, sn, ss in needs_fix if mn == map_name}
    if not changed:
        continue
    start, end = ranges[map_name]
    new_data = dict(maps[map_name])
    new_data.update(changed)

    def _escape(s: str) -> str:
        return s.replace('\\', '\\\\').replace("'", "\\'").replace('$', '\\$')

    body_lines = [
        f"  '{_escape(k)}': '{_escape(v)}'," for k, v in sorted(new_data.items())
    ]
    new_body = '\n' + '\n'.join(body_lines) + '\n'
    normalized = normalized[:start] + new_body + normalized[end:]

with open(MAP_FILE, 'w', encoding='utf-8', newline='') as f:
    f.write(normalized)
print(f'映射已写入: {len(needs_fix)} 条目更新')

# 5d. 验证（Windows 无 bash，直接 shell 调 dart）。
try:
    r = subprocess.run(
        'dart analyze lib/data/pet_asset_map.dart',
        capture_output=True, text=True, timeout=120,
        cwd=ROOT, shell=True,
    )
    if r.returncode == 0 and 'No issues found' in r.stdout:
        print('dart analyze: PASS')
    else:
        print(f'dart analyze: 失败 — {r.stdout[:200]} {r.stderr[:200]}')
except Exception as e:  # dart 不在 PATH 等环境问题时不阻断主流程
    print(f'dart analyze: 跳过（{e}）')

print('\n完成。重启 loy_asset_manager → 重新扫描。')
