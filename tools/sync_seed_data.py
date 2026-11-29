"""构建期数据包同步脚本：active_pack → assets/seed_data。

职责（2026-08-07 实现，替代原占位 sync_seed_data.ps1）：
1. 复制 active_pack 的主数据文件（pets.json / skills.json / skill_effects.json /
   trait_effects.json / type_chart.json，见 MAIN_DATA_FILES）→ assets/seed_data/。
   这些文件由 export_db_to_packet_v37.py 从 DB 导出，
   是数据包的核心数据（精灵、技能、属性克制、结构化效果条目），也是服务端热更分发的文件。
2. 更新 assets/seed_data/manifest.json：
   - pack_version / build_id / created_at / description 等基础字段跟随 active_pack，
     确保 APK 内置数据包与服务端最新版本一致（新用户首次安装即最新数据，
     无需热更；老用户升级 APK 后经 SeedDataInitializer.performUpgrade 全量升级）
   - files 数组合并：3 个主文件条目按复制后的真实 sha256/size 更新；
     resonance_magics.json / types.json / term_glossaries.json 条目保留原值
     （active_pack 不含这 3 个独立图鉴表文件，由专门脚本生成，不被覆盖）
   - assets / asset_base_url 保持 seed 原样（资源文件不内置 APK，
     由 schema 6.0 增量更新从 COS 按需下载）
3. 校验：active_pack manifest 必须存在且 schema_version 为 6.0。

设计决策：
- 不复制 active_pack 的 assets 数组到 seed manifest（seed 不含资源文件，
  资源由热更新从 COS 下载，见 hot_update_service.dart）
- 不覆盖 seed 中独立图鉴表文件（resonance_magics/types/term_glossaries），
  这 3 个文件由 export_types_to_seed.py / import_resonance_magics.py 等维护
- 幂等：可重复执行；--check 模式仅报告差异不写入

用法：
    python tools/sync_seed_data.py            # 执行同步
    python tools/sync_seed_data.py --check    # 仅校验差异（退出码 0=已同步, 1=需同步）
"""
import argparse
import hashlib
import json
import os
import shutil
import sys
import tempfile

PROJECT_ROOT = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), '..'
))
ACTIVE_PACK_DIR = os.path.join(
    PROJECT_ROOT, 'loy_pack_workspace', 'active_pack'
)
SEED_DATA_DIR = os.path.join(PROJECT_ROOT, 'assets', 'seed_data')

# 从 active_pack 同步到 seed_data 的主数据文件（与服务端热更 files 一致）。
# 独立图鉴表文件（resonance_magics/types/term_glossaries）不在 active_pack，
# 保留 seed 原文件不覆盖。
# 2026-08-25：新增 skill_effects.json / trait_effects.json（结构化效果条目，
# 由 export_db_to_packet_v37.py 输出到 active_pack 根目录，随主数据同步）。
MAIN_DATA_FILES = (
    'pets.json',
    'skills.json',
    'skill_effects.json',
    'trait_effects.json',
    'type_chart.json',
)


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()


def load_json(path: str) -> dict:
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def save_json(path: str, data: dict) -> None:
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')


def compute_file_entries(dir_path: str, names) -> dict:
    """计算 dir_path 下指定文件的 sha256/size，返回 {path: FileEntry}。"""
    entries = {}
    for name in names:
        path = os.path.join(dir_path, name)
        if os.path.exists(path):
            entries[name] = {
                'path': name,
                'sha256': sha256_file(path),
                'size': os.path.getsize(path),
                'category': 'data',
            }
    return entries


def merge_files(seed_files: list, active_entries: dict) -> list:
    """合并 files 数组。

    规则：
    - 主数据文件（pets/skills/type_chart）条目以 active_pack 实际文件为准
      （sha256/size 重新计算，category 保持 data）
    - 独立图鉴表条目（resonance_magics/types/term_glossaries）保留 seed 原值
    - active_pack 有但 seed 没有的条目追加（理论上不出现，防御性）
    """
    merged = []
    seed_paths = set()
    for entry in seed_files:
        path = entry.get('path')
        seed_paths.add(path)
        if path in active_entries:
            merged.append(active_entries[path])
        else:
            merged.append(entry)
    for path, entry in active_entries.items():
        if path not in seed_paths:
            merged.append(entry)
    return merged


def shard_sort_key(shard_path: str) -> tuple:
    """分片排序键：图鉴编号数值升序（非数字文件名排到末尾，按文件名兜底保证确定性）。

    文件名为 `{pokedex_no}.json`（见 export_db_to_packet_v37.py 分片命名）。
    """
    stem = os.path.splitext(os.path.basename(shard_path))[0]
    return (0, int(stem), '') if stem.isdigit() else (1, 0, stem)


def merge_shards_to_aggregate(active_pack_dir: str) -> list:
    """schema 7.0：合并 pets/*.json 分片为聚合 pets 列表（ADR-003 决策 4，seed 保持单文件）。

    每个分片结构为 {"pets": [单只精灵]}，按分片路径排序合并保证顺序确定性
    （packet_form_id 已全局分配，顺序与导出一致）。

    排序口径（2026-09-19 修复）：按分片文件名的**图鉴编号数值**升序，而非默认的
    文件名字符串序。原实现用 sorted(文件名) 得到 "1.json" < "10.json" < "100.json" ...
    → 聚合 pets.json 的数组顺序为字符串序（实测 str-sorted=True / num-sorted=False），
    任何「按数组下标取前后项」的消费端（如 Web 图鉴详情页上一只/下一只）都会跳错
    （小浣蛋 459 的下一项变成卡瓦重 46）。数值升序与图鉴展示口径（No.001→No.4xx）
    及各端 pokedex_no±1 导航口径一致（L1-016 单一真相源）。
    """
    shard_dir = os.path.join(active_pack_dir, 'pets')
    if not os.path.isdir(shard_dir):
        return []
    shard_paths = sorted(
        (os.path.join(shard_dir, name) for name in os.listdir(shard_dir)
         if name.endswith('.json')),
        key=shard_sort_key,
    )
    pets = []
    for sp in shard_paths:
        data = load_json(sp)
        pets.extend(data.get('pets', []) or [])
    return pets


def main() -> int:
    parser = argparse.ArgumentParser(
        description='同步 active_pack → assets/seed_data（构建期数据包同步）'
    )
    parser.add_argument('--check', action='store_true',
                        help='仅校验差异（退出码 0=已同步, 1=需同步），不写入')
    args = parser.parse_args()

    active_manifest_path = os.path.join(ACTIVE_PACK_DIR, 'manifest.json')
    seed_manifest_path = os.path.join(SEED_DATA_DIR, 'manifest.json')

    if not os.path.exists(active_manifest_path):
        print(f'ERROR: active_pack manifest 不存在: {active_manifest_path}',
              file=sys.stderr)
        print('      请先运行 export_db_to_packet_v37.py 导出最新数据包',
              file=sys.stderr)
        return 2
    if not os.path.exists(seed_manifest_path):
        print(f'ERROR: seed_data manifest 不存在: {seed_manifest_path}',
              file=sys.stderr)
        return 2

    active_manifest = load_json(active_manifest_path)
    seed_manifest = load_json(seed_manifest_path)

    # 校验 schema 版本（客户端 _importFromFiles 支持 2.0~7.0）
    schema = active_manifest.get('schema_version', '')
    if schema not in ('4.0', '5.0', '6.0', '7.0'):
        print(f'ERROR: active_pack manifest schema_version 不支持: {schema}'
              '（要求 4.0/5.0/6.0/7.0）', file=sys.stderr)
        return 2

    # 计算 active_pack 主数据文件的真实 sha256/size
    active_entries = compute_file_entries(ACTIVE_PACK_DIR, MAIN_DATA_FILES)
    # schema 7.0：active_pack 无聚合 pets.json（分片 pets/*.json，ADR-003）。
    # 按 ADR-003 决策 4（seed 保持单文件聚合），合并分片生成聚合 pets.json，
    # 写入临时文件计算 sha256/size，复制阶段再写入 seed（幂等可重复执行）。
    tmp_aggregate = None
    if schema == '7.0' and 'pets.json' not in active_entries:
        tmp_aggregate = os.path.join(
            tempfile.gettempdir(), 'seed_aggregate_pets.json')
        pets = merge_shards_to_aggregate(ACTIVE_PACK_DIR)
        with open(tmp_aggregate, 'w', encoding='utf-8') as f:
            json.dump({'pets': pets}, f, ensure_ascii=False,
                      separators=(',', ':'))
        active_entries['pets.json'] = {
            'path': 'pets.json',
            'sha256': sha256_file(tmp_aggregate),
            'size': os.path.getsize(tmp_aggregate),
            'category': 'data',
        }
    if len(active_entries) != len(MAIN_DATA_FILES):
        missing = [n for n in MAIN_DATA_FILES if n not in active_entries]
        print(f'ERROR: active_pack 缺少主数据文件: {missing}', file=sys.stderr)
        return 2

    # 差异检测：任一主文件内容变化，或 build_id 变化，即视为需要同步
    needs_sync = False
    for name in MAIN_DATA_FILES:
        seed_path = os.path.join(SEED_DATA_DIR, name)
        if not os.path.exists(seed_path):
            needs_sync = True
            print(f'  差异: seed 缺少 {name}')
            continue
        if sha256_file(seed_path) != active_entries[name]['sha256']:
            needs_sync = True
            print(f'  差异: {name} 内容不一致')
    if seed_manifest.get('build_id') != active_manifest.get('build_id'):
        needs_sync = True
        print(f'  差异: build_id '
              f'{seed_manifest.get("build_id")} -> {active_manifest.get("build_id")}')
    if seed_manifest.get('pack_version') != active_manifest.get('pack_version'):
        needs_sync = True
        print(f'  差异: pack_version '
              f'{seed_manifest.get("pack_version")} -> {active_manifest.get("pack_version")}')

    if args.check:
        if needs_sync:
            print('CHECK: 需要同步（有差异）')
            return 1
        print('CHECK: 已同步（无差异）')
        return 0

    if not needs_sync:
        print('已同步：主数据文件与 build_id 均一致，无操作')
        return 0

    # ── 1. 复制主数据文件（幂等，覆盖写） ──
    try:
        for name in MAIN_DATA_FILES:
            if name == 'pets.json' and tmp_aggregate is not None:
                # schema 7.0：复制合并后的聚合 pets.json（分片已在临时文件合并）
                shutil.copy2(tmp_aggregate, os.path.join(SEED_DATA_DIR, name))
            else:
                src = os.path.join(ACTIVE_PACK_DIR, name)
                dst = os.path.join(SEED_DATA_DIR, name)
                shutil.copy2(src, dst)
            print(f'已同步 {name}: {os.path.getsize(os.path.join(SEED_DATA_DIR, name)):,} 字节')
    finally:
        if tmp_aggregate is not None and os.path.exists(tmp_aggregate):
            os.remove(tmp_aggregate)

    # ── 2. 更新 manifest.json ──
    old_version = seed_manifest.get('pack_version')
    old_build_id = seed_manifest.get('build_id')

    # 基础字段跟随 active_pack（描述保持 seed 原样，避免覆盖更完整的文案）
    seed_manifest['pack_version'] = active_manifest.get('pack_version')
    seed_manifest['build_id'] = active_manifest.get('build_id')
    seed_manifest['created_at'] = active_manifest.get('created_at')
    seed_manifest['pack_id'] = active_manifest.get('pack_id')
    seed_manifest['pack_family_id'] = active_manifest.get('pack_family_id')
    seed_manifest['min_app_version'] = active_manifest.get('min_app_version')
    seed_manifest['type_chart'] = active_manifest.get('type_chart')
    # files 数组合并（主文件条目用新 sha256/size，独立表条目保留）
    seed_manifest['files'] = merge_files(
        seed_manifest.get('files', []), active_entries
    )
    # assets / asset_base_url 保持 seed 原样（资源走 COS，不内置 APK）

    save_json(seed_manifest_path, seed_manifest)

    print(f'manifest.json 已更新:')
    print(f'  pack_version: {old_version} -> {seed_manifest["pack_version"]}')
    print(f'  build_id:     {old_build_id} -> {seed_manifest["build_id"]}')
    print(f'  files 条目:   {len(seed_manifest["files"])} 个'
          f'（主数据 {len(MAIN_DATA_FILES)} + 独立图鉴表 {len(seed_manifest["files"]) - len(MAIN_DATA_FILES)}）')
    print('同步完成。提示：请将 assets/seed_data 变更提交 git，再执行发布。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
