"""同步 active_pack/pets.json → assets/seed_data/pets.json 并更新 manifest。

职责：
1. 复制 active_pack/pets.json → assets/seed_data/pets.json（同步 icon_id 补全）
2. 重新计算 seed_data/pets.json 的 sha256 + size
3. 更新 seed_data/manifest.json 中 pets.json 的 sha256 和 size 字段
4. 保持 pack_version 不变（用户要求"版本号不变"）
5. 更新 build_id 为当前时间戳（便于版本追踪）

不复制其他文件原因：
- active_pack 缺少 resonance_magics.json / types.json / term_glossaries.json
  （export_db_to_packet_v37.py 未支持独立图鉴表的导出）
- skills.json / type_chart.json 内容相同，无需覆盖
- manifest.json 的 pack_version 已是 2.0.19，保持不变
"""
import hashlib
import json
import os
import shutil
import sys
from datetime import datetime, timezone

PROJECT_ROOT = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), '..'
))
ACTIVE_PACK_DIR = os.path.join(
    PROJECT_ROOT, 'loy_pack_workspace', 'active_pack'
)
SEED_DATA_DIR = os.path.join(PROJECT_ROOT, 'assets', 'seed_data')

SRC_PETS = os.path.join(ACTIVE_PACK_DIR, 'pets.json')
DST_PETS = os.path.join(SEED_DATA_DIR, 'pets.json')
DST_MANIFEST = os.path.join(SEED_DATA_DIR, 'manifest.json')


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    if not os.path.exists(SRC_PETS):
        print(f'ERROR: 源文件不存在: {SRC_PETS}', file=sys.stderr)
        return 1
    if not os.path.exists(DST_MANIFEST):
        print(f'ERROR: manifest 不存在: {DST_MANIFEST}', file=sys.stderr)
        return 1

    # 1. 备份原 pets.json（仅当存在时）
    backup_path = DST_PETS + '.bak'
    if os.path.exists(DST_PETS):
        shutil.copy2(DST_PETS, backup_path)
        print(f'已备份: {os.path.basename(DST_PETS)} -> {os.path.basename(backup_path)}')

    # 2. 复制 active_pack/pets.json → seed_data/pets.json
    shutil.copy2(SRC_PETS, DST_PETS)
    src_size = os.path.getsize(DST_PETS)
    src_sha = sha256_file(DST_PETS)
    print(f'已同步 pets.json: {src_size:,} 字节, sha256={src_sha[:16]}...')

    # 3. 加载并更新 manifest.json
    with open(DST_MANIFEST, 'r', encoding='utf-8') as f:
        manifest = json.load(f)

    # 4. 更新 pets.json 的 sha256 + size（保持 pack_version 不变）
    pets_entry_found = False
    for entry in manifest.get('files', []):
        if entry.get('path') == 'pets.json':
            old_sha = entry.get('sha256', '')
            old_size = entry.get('size', 0)
            entry['sha256'] = src_sha
            entry['size'] = src_size
            pets_entry_found = True
            print(f'manifest 中 pets.json 已更新:')
            print(f'  旧 sha256: {old_sha[:16]}... (size={old_size:,})')
            print(f'  新 sha256: {src_sha[:16]}... (size={src_size:,})')
            break
    if not pets_entry_found:
        print('ERROR: manifest 中未找到 pets.json 条目', file=sys.stderr)
        return 1

    # 5. 更新 build_id 为当前时间戳（便于版本追踪）
    # pack_version 保持不变（用户要求"版本号不变"）
    now = datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')
    old_build_id = manifest.get('build_id', '')
    manifest['build_id'] = now
    manifest['created_at'] = datetime.now(timezone.utc).isoformat()
    print(f'build_id 已更新: {old_build_id} -> {now}')
    print(f'pack_version 保持不变: {manifest.get("pack_version")}')

    # 6. 写回 manifest.json（保持 2 空格缩进 + UTF-8 无 BOM）
    with open(DST_MANIFEST, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print(f'manifest.json 已更新')

    return 0


if __name__ == '__main__':
    sys.exit(main())
