"""扫描精灵头像目录中的重复文件（同图异名）。

用途：
    扫描 assets/images/icons/pets/head/ 和 head_big/ 目录，
    按 MD5 分组找出同图异名的文件组（≥2 个文件）。
    对每组，通过 pet_asset_map.dart 反查精灵名，
    帮助识别哪些精灵的头像被错误地设为相同图片。

使用方式：
    python tools/scan_duplicate_head_icons.py

输出：
    控制台报告 + 可选的 JSON 报告文件（--json 参数）

注意：
    本脚本只读扫描，不修改任何文件。修复需要人工确认后执行。
"""

import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path

# 项目根目录
PROJ_ROOT = Path(__file__).resolve().parent.parent

# 资源目录
HEAD_DIR = PROJ_ROOT / 'assets' / 'images' / 'icons' / 'pets' / 'head'
HEAD_BIG_DIR = PROJ_ROOT / 'assets' / 'images' / 'icons' / 'pets' / 'head_big'

# 资源映射文件
ASSET_MAP_FILE = PROJ_ROOT / 'lib' / 'data' / 'pet_asset_map.dart'

# 数据库
DB_FILE = PROJ_ROOT / '.dev_data' / 'loy_showdown.sqlite'


def compute_md5(file_path: Path) -> str:
    """计算文件的 MD5 哈希值。"""
    with open(file_path, 'rb') as f:
        return hashlib.md5(f.read()).hexdigest()


def scan_directory(dir_path: Path) -> dict[str, list[Path]]:
    """扫描目录中的所有 .webp 文件，按 MD5 分组。

    返回：{md5: [file_path, ...]}，仅包含 ≥2 个文件的组。
    """
    if not dir_path.exists():
        print(f'[WARN] 目录不存在: {dir_path}')
        return {}

    groups: dict[str, list[Path]] = defaultdict(list)
    webp_files = list(dir_path.glob('*.webp'))
    print(f'[SCAN] {dir_path.name}/: {len(webp_files)} 个 webp 文件')

    for f in webp_files:
        md5 = compute_md5(f)
        groups[md5].append(f)

    # 仅返回 ≥2 个文件的组
    return {md5: paths for md5, paths in groups.items() if len(paths) >= 2}


def build_filename_to_petname_map() -> dict[str, list[str]]:
    """从 pet_asset_map.dart 构建 "文件名 → 精灵名列表" 的反向映射。

    pet_asset_map.dart 中的格式：
      'pet_name|form_type|form_name': 'filename',

    返回：{filename: [pet_name|form_type|form_name, ...]}
    """
    if not ASSET_MAP_FILE.exists():
        print(f'[WARN] 资源映射文件不存在: {ASSET_MAP_FILE}')
        return {}

    content = ASSET_MAP_FILE.read_text(encoding='utf-8')
    # 匹配 'key': 'value', 格式
    pattern = r"'([^']+)'\s*:\s*'([^']+)'"
    matches = re.findall(pattern, content)

    reverse_map: dict[str, list[str]] = defaultdict(list)
    for key, value in matches:
        # value 是文件名（不含扩展名），如 headicon_molimiao
        reverse_map[value].append(key)

    return dict(reverse_map)


def query_pet_form_info(pet_name: str) -> list[dict]:
    """查询数据库获取精灵形态信息。"""
    if not DB_FILE.exists():
        return []

    conn = sqlite3.connect(str(DB_FILE))
    try:
        cur = conn.execute(
            'SELECT pokedex_no, pet_name, form_name, form_type '
            'FROM pet_forms WHERE pet_name = ? '
            'ORDER BY pokedex_no, form_name',
            (pet_name,),
        )
        columns = [d[0] for d in cur.description]
        return [dict(zip(columns, row)) for row in cur.fetchall()]
    finally:
        conn.close()


def extract_pet_name_from_filename(filename: str) -> str | None:
    """从文件名推测精灵拼音名。

    文件名格式：
    - headicon_{pet_py}.webp → pet_py
    - headicon_{pet_py}_{form_py}.webp → pet_py（去掉 form 后缀）
    - headicon_256_{pet_py}.webp → pet_py（去掉 256_ 前缀）
    - headicon_{pet_py}_shouling.webp → pet_py + _shouling
    - headicon_{pet_py}_tuipi.webp → pet_py（蜕皮形态）
    - headicon_{pet_py}_yidi.webp → pet_py（异体形态）
    - headicon_{pet_py}_yise.webp → pet_py（异色形态）
    - headicon_{pet_py}_boss.webp → pet_py（boss 形态）

    返回原始文件名（不含 headicon_ 前缀和 .webp 扩展名），
    供 build_filename_to_petname_map 查找。
    """
    # 直接返回完整的文件名（不含扩展名），用于反查
    return filename


def analyze_duplicate_group(
    md5: str,
    file_paths: list[Path],
    reverse_map: dict[str, list[str]],
) -> dict:
    """分析一个重复组，返回详细信息。"""
    files_info = []
    for fp in file_paths:
        # 文件名（不含扩展名）
        basename = fp.stem  # 如 headicon_molimiao
        # 反查精灵名
        pet_keys = reverse_map.get(basename, [])
        # 查询数据库
        db_info = []
        for key in pet_keys:
            # key 格式：pet_name|form_type|form_name
            parts = key.split('|')
            pet_name = parts[0] if parts else ''
            form_type = parts[1] if len(parts) > 1 else ''
            form_name = parts[2] if len(parts) > 2 else ''
            rows = query_pet_form_info(pet_name)
            db_info.append({
                'map_key': key,
                'pet_name': pet_name,
                'form_type': form_type,
                'form_name': form_name,
                'db_rows': rows,
            })

        files_info.append({
            'filename': fp.name,
            'basename': basename,
            'size': fp.stat().st_size,
            'mapped_to': pet_keys if pet_keys else ['(未映射)'],
            'db_info': db_info,
        })

    return {
        'md5': md5,
        'file_count': len(file_paths),
        'files': files_info,
    }


def main():
    parser = argparse.ArgumentParser(
        description='扫描精灵头像目录中的重复文件（同图异名）',
    )
    parser.add_argument(
        '--json',
        type=str,
        default='',
        help='输出 JSON 报告到指定文件',
    )
    args = parser.parse_args()

    print('=' * 70)
    print('精灵头像重复文件扫描报告')
    print('=' * 70)

    # 构建反向映射
    print('\n[1] 构建文件名 → 精灵名反向映射...')
    reverse_map = build_filename_to_petname_map()
    print(f'    已加载 {len(reverse_map)} 个文件名映射')

    # 扫描 head/ 目录
    print('\n[2] 扫描 head/ 目录...')
    head_groups = scan_directory(HEAD_DIR)

    # 扫描 head_big/ 目录
    print('\n[3] 扫描 head_big/ 目录...')
    head_big_groups = scan_directory(HEAD_BIG_DIR)

    # 分析重复组
    all_reports = []

    print('\n[4] 分析重复组...')
    print('\n' + '=' * 70)
    print('head/ 目录重复组')
    print('=' * 70)
    for md5, paths in sorted(head_groups.items()):
        report = analyze_duplicate_group(md5, paths, reverse_map)
        all_reports.append({'directory': 'head', **report})
        print(f'\n  MD5: {md5} ({report["file_count"]} 个文件)')
        for fi in report['files']:
            mapped = ', '.join(fi['mapped_to'][:3])
            if len(fi['mapped_to']) > 3:
                mapped += f' (+{len(fi["mapped_to"]) - 3} 更多)'
            print(f'    {fi["filename"]:45s} {fi["size"]:>8d} bytes  → {mapped}')

    print('\n' + '=' * 70)
    print('head_big/ 目录重复组')
    print('=' * 70)
    for md5, paths in sorted(head_big_groups.items()):
        report = analyze_duplicate_group(md5, paths, reverse_map)
        all_reports.append({'directory': 'head_big', **report})
        print(f'\n  MD5: {md5} ({report["file_count"]} 个文件)')
        for fi in report['files']:
            mapped = ', '.join(fi['mapped_to'][:3])
            if len(fi['mapped_to']) > 3:
                mapped += f' (+{len(fi["mapped_to"]) - 3} 更多)'
            print(f'    {fi["filename"]:45s} {fi["size"]:>8d} bytes  → {mapped}')

    # 汇总
    print('\n' + '=' * 70)
    print('汇总')
    print('=' * 70)
    print(f'  head/ 重复组数: {len(head_groups)}')
    print(f'  head_big/ 重复组数: {len(head_big_groups)}')
    print(f'  总计: {len(all_reports)} 组')

    # 输出 JSON 报告
    if args.json:
        output_path = Path(args.json)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        with open(output_path, 'w', encoding='utf-8') as f:
            json.dump(all_reports, f, ensure_ascii=False, indent=2)
        print(f'\n[JSON] 报告已输出到: {output_path}')

    print('\n注意：重复组不一定是错误的。以下情况重复是合理的：')
    print('  - 蜕皮形态（_tuipi 后缀）使用与基础形态相同的头像')
    print('  - 异色形态（_yise 后缀）使用与基础形态相同的头像（只是颜色不同）')
    print('  - 同一精灵的不同形态使用相同头像')
    print('需要人工确认哪些是错误的，然后从 pak 源修复。')


if __name__ == '__main__':
    main()
