"""分析精灵头像重复组，对照 pak 源确认每个精灵的 pak_id 和源 MD5。

只读分析任务，不修改任何文件。

工作流：
1. 读取 Pets.json，构建 中文精灵名 → (pak_id, pak_pinyin, pak_assets_paths) 映射
2. 读取 scan_duplicate_head_icons.py 输出的 JSON 报告
3. 对每个重复组中的每个文件，通过 pet_asset_map.dart 反查精灵中文名
4. 用中文精灵名查 pak_id，进而检查 pak 源文件是否存在并计算 MD5
5. 分类重复组：A（可修复）/ B（合理重复如蜕皮）/ C（pak 源缺失）/ D（未映射）
"""

import hashlib
import json
import re
from pathlib import Path

# 项目根目录
PROJ_ROOT = Path(__file__).resolve().parent.parent

# pak 源路径
PAK_DATA_FILE = (
    PROJ_ROOT
    / 'temp_references'
    / 'github_references'
    / 'pak-public-kit'
    / 'output'
    / 'data'
    / 'Pets.json'
)
PAK_HEAD_ICON_DIR = (
    PROJ_ROOT
    / 'temp_references'
    / 'github_references'
    / 'pak-public-kit'
    / 'output'
    / 'assets'
    / 'webp'
    / 'Game'
    / 'NewRoco'
    / 'Modules'
    / 'System'
    / 'Common'
    / 'Icon'
    / 'HeadIcon'
)
PAK_BIG_HEAD_ICON_DIR = (
    PROJ_ROOT
    / 'temp_references'
    / 'github_references'
    / 'pak-public-kit'
    / 'output'
    / 'assets'
    / 'webp'
    / 'Game'
    / 'NewRoco'
    / 'Modules'
    / 'System'
    / 'Common'
    / 'Icon'
    / 'BigHeadIcon256'
)

# 重复扫描报告
DUP_REPORT_FILE = (
    PROJ_ROOT / 'tools' / 'reports' / 'duplicate_head_icons_report.json'
)

# 资源映射文件
ASSET_MAP_FILE = PROJ_ROOT / 'lib' / 'data' / 'pet_asset_map.dart'


def compute_md5(file_path: Path) -> str | None:
    """计算文件 MD5，文件不存在返回 None。"""
    if not file_path.exists():
        return None
    with open(file_path, 'rb') as f:
        return hashlib.md5(f.read()).hexdigest()


def load_pets_json() -> dict:
    """加载 Pets.json，返回 {zh_name: [pet_info, ...]} 映射。

    一个中文名可能对应多条记录（不同形态）。
    """
    with open(PAK_DATA_FILE, 'r', encoding='utf-8') as f:
        pets = json.load(f)

    name_to_pets: dict[str, list[dict]] = {}
    for p in pets:
        zh_name = p.get('localized', {}).get('zh', {}).get('name', '')
        if not zh_name:
            continue
        name_to_pets.setdefault(zh_name, []).append({
            'pak_id': p['id'],
            'pak_pinyin': p['name'],
            'form': p.get('form', ''),
            'is_leader_form': p.get('is_leader_form', False),
            'head_normal': (p.get('assets', {}).get('head', {}) or {}).get('normal'),
            'head_big': (p.get('assets', {}).get('head', {}) or {}).get('big'),
        })
    return name_to_pets


def build_filename_to_petkeys_map() -> dict[str, list[str]]:
    """从 pet_asset_map.dart 构建 文件名 → [pet_name|form_type|form_name] 反向映射。"""
    content = ASSET_MAP_FILE.read_text(encoding='utf-8')
    pattern = r"'([^']+)'\s*:\s*'([^']+)'"
    matches = re.findall(pattern, content)
    reverse_map: dict[str, list[str]] = {}
    for key, value in matches:
        reverse_map.setdefault(value, []).append(key)
    return reverse_map


def parse_pet_key(pet_key: str) -> tuple[str, str, str]:
    """解析 pet_name|form_type|form_name 字符串。"""
    parts = pet_key.split('|')
    return (
        parts[0] if len(parts) > 0 else '',
        parts[1] if len(parts) > 1 else '',
        parts[2] if len(parts) > 2 else '',
    )


def find_pak_pinyin_by_filename(filename_stem: str, reverse_map: dict) -> str | None:
    """通过文件名反查精灵中文名，再查 pak 源的拼音。

    主要用于"未映射"文件，从文件名推测精灵的 pak 拼音。
    规则：
      headicon_{py}           → {py}
      headicon_{py}_tuipi     → {py}（蜕皮形态，去掉 _tuipi）
      headicon_{py}_yise      → {py}（异色形态，去掉 _yise）
      headicon_{py}_shouling  → {py}（首领形态，去掉 _shouling）
      headicon_256_{py}       → {py}（同上去掉 256_ 前缀）
      headicon_{py}_yidi      → {py}（异体形态，去掉 _yidi）
      headicon_{py}_xushui    → {py}（蓄水形态，去掉 _xushui）
      headicon_{py}_1         → {py}（带数字后缀）
    """
    stem = filename_stem
    if stem.startswith('headicon_256_'):
        stem = stem[len('headicon_256_'):]
    elif stem.startswith('headicon_'):
        stem = stem[len('headicon_'):]

    # 尝试去掉已知后缀
    suffixes_to_strip = [
        '_tuipi', '_yise', '_shouling', '_yidi', '_xushui',
        '_1', '_2', '_3',
    ]
    for suf in suffixes_to_strip:
        if stem.endswith(suf):
            return stem[:-len(suf)]
    return stem


def lookup_pak_id_for_pet(
    pet_name: str,
    form_type: str,
    form_name: str,
    name_to_pets: dict,
) -> list[dict]:
    """通过中文精灵名查找 pak 信息。

    返回所有匹配的 pak 记录列表。
    """
    if not pet_name:
        return []
    return name_to_pets.get(pet_name, [])


def analyze_one_file(
    file_info: dict,
    directory: str,
    reverse_map: dict,
    name_to_pets: dict,
) -> dict:
    """分析一个文件：反查精灵名 → 查 pak_id → 检查 pak 源 MD5。"""
    filename = file_info['filename']  # 如 headicon_xxx.webp
    basename = file_info['basename']  # 如 headicon_xxx（不含扩展名）
    size = file_info['size']
    local_md5 = file_info['md5']

    # 1. 反查精灵名
    pet_keys = reverse_map.get(basename, [])
    is_mapped = len(pet_keys) > 0

    # 2. 推测 pak 拼音（用于"未映射"文件的诊断）
    guessed_pinyin = find_pak_pinyin_by_filename(basename, reverse_map)

    # 3. 对每个映射的精灵，查 pak_id
    pet_pak_infos = []
    for pk in pet_keys:
        pet_name, form_type, form_name = parse_pet_key(pk)
        pak_matches = lookup_pak_id_for_pet(
            pet_name, form_type, form_name, name_to_pets
        )
        for pm in pak_matches:
            # 计算 pak 源 MD5
            if directory == 'head':
                pak_path_rel = pm['head_normal']
            else:  # head_big
                pak_path_rel = pm['head_big']

            pak_path = None
            pak_md5 = None
            pak_exists = False
            if pak_path_rel:
                # pak_path_rel 形如 assets/webp/.../HeadIcon/3001.webp
                pak_path = (
                    PROJ_ROOT
                    / 'temp_references'
                    / 'github_references'
                    / 'pak-public-kit'
                    / 'output'
                    / pak_path_rel
                )
                pak_exists = pak_path.exists()
                if pak_exists:
                    pak_md5 = compute_md5(pak_path)

            pet_pak_infos.append({
                'pet_name': pet_name,
                'form_type': form_type,
                'form_name': form_name,
                'pak_id': pm['pak_id'],
                'pak_pinyin': pm['pak_pinyin'],
                'pak_form': pm['form'],
                'pak_is_leader_form': pm['is_leader_form'],
                'pak_path_rel': pak_path_rel,
                'pak_exists': pak_exists,
                'pak_md5': pak_md5,
            })

    # 4. 如果未映射，也尝试用推测的拼音在 Pets.json 中反查
    guessed_pak_match = None
    if not is_mapped and guessed_pinyin:
        # 在所有 pet 中查找 pak_pinyin == guessed_pinyin
        for zh_name, pets in name_to_pets.items():
            for pm in pets:
                if pm['pak_pinyin'] == guessed_pinyin:
                    if guessed_pak_match is None:
                        guessed_pak_match = {
                            'guessed_pinyin': guessed_pinyin,
                            'matched_zh_name': zh_name,
                            'matched_pak_id': pm['pak_id'],
                            'matched_pak_form': pm['form'],
                        }
                    break
            if guessed_pak_match:
                break

    return {
        'filename': filename,
        'basename': basename,
        'size': size,
        'local_md5': local_md5,
        'is_mapped': is_mapped,
        'mapped_pet_keys': pet_keys,
        'guessed_pinyin': guessed_pinyin,
        'guessed_pak_match': guessed_pak_match,
        'pet_pak_infos': pet_pak_infos,
    }


def classify_group(group_analysis: dict) -> tuple[str, str]:
    """分类重复组。

    返回 (类别, 判断依据)。
    - A 类：可修复。多个不同精灵使用了相同头像，且 pak 源 MD5 与本地不同（且 pak 源互不相同）
    - B 类：合理重复。蜕皮/异色形态使用相同头像
    - C 类：pak 源缺失或 pak 源也相同
    - D 类：文件未在 pet_asset_map.dart 中映射
    """
    files = group_analysis['files']
    directory = group_analysis['directory']

    # 检查是否所有文件都是蜕皮形态（_tuipi 后缀）
    all_tuipi = all(
        '_tuipi' in f['basename'] or f['basename'].endswith('_tuipi')
        for f in files
    ) and any('_tuipi' in f['basename'] for f in files)

    # 检查是否所有文件都是异色形态（_yise 后缀）
    all_yise = all(
        '_yise' in f['basename'] for f in files
    ) and any('_yise' in f['basename'] for f in files)

    # 检查是否有"蜕皮 + 基础"组合（B 类合理重复）
    has_tuipi_pair = (
        any('_tuipi' in f['basename'] for f in files)
        and any('_tuipi' not in f['basename'] for f in files)
    )
    # 检查是否有"异色 + 基础"组合（B 类）
    has_yise_pair = (
        any('_yise' in f['basename'] for f in files)
        and any('_yise' not in f['basename'] for f in files)
    )

    # 收集所有映射的精灵名
    mapped_pet_names = set()
    unmapped_count = 0
    for f in files:
        if not f['is_mapped']:
            unmapped_count += 1
            continue
        for pk in f['mapped_pet_keys']:
            pet_name, _, _ = parse_pet_key(pk)
            mapped_pet_names.add(pet_name)

    # 如果组内所有文件都未映射，归为 D 类
    if unmapped_count == len(files):
        return 'D', '组内所有文件均未在 pet_asset_map.dart 中映射'

    # 如果是蜕皮/异色的合理重复
    # 注意：蜕皮通常是同一精灵的不同形态 → 同名
    if has_tuipi_pair and len(mapped_pet_names) <= 1:
        return 'B', '蜕皮形态（_tuipi）与基础形态使用相同头像，属于合理重复'

    # 异色（_yise）通常对应同一精灵的多个形态，但有时跨精灵（如盛开迷龙_yise vs 鸭吉吉）
    if has_yise_pair and len(mapped_pet_names) <= 1:
        return 'B', '异色形态（_yise）与基础形态使用相同头像，属于合理重复'

    # 检查 pak 源是否可用
    pak_md5s = set()
    pak_missing_count = 0
    pak_present_count = 0
    different_pak_md5_count = 0
    for f in files:
        for pi in f['pet_pak_infos']:
            if pi['pak_exists'] and pi['pak_md5']:
                pak_md5s.add(pi['pak_md5'])
                pak_present_count += 1
                if pi['pak_md5'] != f['local_md5']:
                    different_pak_md5_count += 1
            else:
                pak_missing_count += 1

    # 检查所有未映射文件是否能在 pak 中通过拼音找到
    guessed_match_count = sum(
        1 for f in files if f.get('guessed_pak_match')
    )

    # 如果 pak 源全部存在且互不相同 → A 类可修复
    if pak_present_count > 0 and len(pak_md5s) >= 2:
        return 'A', f'pak 源存在且 MD5 互不相同（{len(pak_md5s)} 个不同 MD5），可从 pak 源修复'

    # 如果有部分 pak 源缺失
    if pak_missing_count > 0 and pak_present_count > 0:
        if len(pak_md5s) >= 2:
            return 'A', f'部分 pak 源缺失但其他源 MD5 不同，可部分修复'
        return 'C', f'pak 源部分缺失，且可用源 MD5 相同，无法从 pak 源完全修复'

    # 如果 pak 源全部存在但 MD5 相同
    if pak_present_count > 0 and len(pak_md5s) == 1:
        return 'C', 'pak 源全部存在但 MD5 相同，pak 源本身也使用同一图片，无法通过 pak 源区分'

    # 如果 pak 源全部缺失
    if pak_present_count == 0:
        return 'C', 'pak 源全部缺失，无法从 pak 源修复'

    return '?', '需人工判断'


def main():
    print('=' * 80)
    print('精灵头像重复组 pak 源分析报告')
    print('=' * 80)

    # 加载数据
    print('\n[1] 加载 Pets.json...')
    name_to_pets = load_pets_json()
    print(f'    已加载 {sum(len(v) for v in name_to_pets.values())} 条 pak 记录，'
          f'覆盖 {len(name_to_pets)} 个中文名')

    print('\n[2] 构建 pet_asset_map.dart 反向映射...')
    reverse_map = build_filename_to_petkeys_map()
    print(f'    已加载 {len(reverse_map)} 个文件名映射')

    print('\n[3] 加载重复组报告...')
    with open(DUP_REPORT_FILE, 'r', encoding='utf-8') as f:
        dup_report = json.load(f)
    print(f'    已加载 {len(dup_report)} 个重复组')

    # 分析每个重复组
    print('\n[4] 分析每个重复组...')
    all_results = []
    for grp in dup_report:
        directory = grp['directory']
        md5 = grp['md5']
        file_count = grp['file_count']

        # 给每个 file 补充 md5（原报告没有 md5 字段，但 group 的 md5 就是文件 md5）
        for f in grp['files']:
            f['md5'] = md5

        # 分析每个文件
        analyzed_files = [
            analyze_one_file(f, directory, reverse_map, name_to_pets)
            for f in grp['files']
        ]

        group_analysis = {
            'directory': directory,
            'group_md5': md5,
            'file_count': file_count,
            'files': analyzed_files,
        }

        category, reason = classify_group(group_analysis)
        group_analysis['category'] = category
        group_analysis['reason'] = reason

        all_results.append(group_analysis)

    # 输出详细报告
    print('\n' + '=' * 80)
    print('详细分析报告')
    print('=' * 80)

    for idx, ga in enumerate(all_results, 1):
        print(f'\n--- 重复组 #{idx} [{ga["category"]}] ---')
        print(f'目录: {ga["directory"]}/')
        print(f'组 MD5: {ga["group_md5"]}')
        print(f'文件数: {ga["file_count"]}')
        print(f'分类依据: {ga["reason"]}')
        print('文件明细:')

        for f in ga['files']:
            mapped_str = (
                ', '.join(f['mapped_pet_keys']) if f['is_mapped']
                else '(未映射)'
            )
            print(f'\n  文件: {f["filename"]}')
            print(f'    本地大小: {f["size"]} bytes, 本地 MD5: {f["local_md5"]}')
            print(f'    映射: {mapped_str}')
            if not f['is_mapped']:
                print(f'    推测拼音: {f["guessed_pinyin"]}')
                if f.get('guessed_pak_match'):
                    gm = f['guessed_pak_match']
                    print(f'    拼音匹配 pak: zh={gm["matched_zh_name"]}, '
                          f'pak_id={gm["matched_pak_id"]}, form={gm["matched_pak_form"]}')
            for pi in f['pet_pak_infos']:
                pak_status = (
                    f'存在, MD5={pi["pak_md5"]}' if pi['pak_exists']
                    else '不存在'
                )
                same = (
                    '相同' if pi['pak_md5'] == f['local_md5']
                    else '不同'
                ) if pi['pak_exists'] else 'N/A'
                print(f'    → 精灵: {pi["pet_name"]} ({pi["form_type"]}/{pi["form_name"]})')
                print(f'      pak_id: {pi["pak_id"]}, pak_pinyin: {pi["pak_pinyin"]}, '
                      f'pak_form: {pi["pak_form"]}, is_leader: {pi["pak_is_leader_form"]}')
                print(f'      pak 源: {pi["pak_path_rel"]}')
                print(f'      pak 源状态: {pak_status} (与本地对比: {same})')

    # 汇总
    print('\n' + '=' * 80)
    print('分类汇总')
    print('=' * 80)
    from collections import Counter
    cat_counter = Counter(ga['category'] for ga in all_results)
    for cat in sorted(cat_counter.keys()):
        print(f'  {cat} 类: {cat_counter[cat]} 组')

    # 输出关键摘要表
    print('\n' + '=' * 80)
    print('关键摘要表（每个重复组一行）')
    print('=' * 80)
    print(f'{"#":>3} | {"类":^3} | {"目录":<8} | {"文件":<35} | {"精灵":<25} | {"pak_id":<8} | {"pak源MD5":<12}')
    print('-' * 110)
    for idx, ga in enumerate(all_results, 1):
        for f in ga['files']:
            short_name = f['filename'][:33]
            if f['is_mapped']:
                pet_names = ','.join(
                    parse_pet_key(pk)[0] for pk in f['mapped_pet_keys']
                )
                pak_ids = ','.join(
                    str(pi['pak_id']) for pi in f['pet_pak_infos']
                ) or '-'
                pak_md5s = ','.join(
                    (pi['pak_md5'][:8] if pi['pak_md5'] else 'MISSING')
                    for pi in f['pet_pak_infos']
                ) or '-'
            else:
                pet_names = '(未映射)'
                if f.get('guessed_pak_match'):
                    gm = f['guessed_pak_match']
                    pak_ids = f'{gm["matched_pak_id"]}(猜)'
                    pak_md5s = '-'
                else:
                    pak_ids = '-'
                    pak_md5s = '-'
            print(f'{idx:>3} | {ga["category"]:<3} | {ga["directory"]:<8} | {short_name:<35} | {pet_names:<25} | {pak_ids:<8} | {pak_md5s:<12}')

    # 输出 JSON 详细报告
    output_json = PROJ_ROOT / 'tools' / 'reports' / 'dup_pak_source_analysis.json'
    output_json.parent.mkdir(parents=True, exist_ok=True)
    with open(output_json, 'w', encoding='utf-8') as f:
        json.dump(all_results, f, ensure_ascii=False, indent=2)
    print(f'\n[JSON] 详细报告已输出到: {output_json}')


if __name__ == '__main__':
    main()
