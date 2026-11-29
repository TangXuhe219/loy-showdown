"""从 pak-public-kit 数据提取数据复制资源到项目 assets/images/ 目录，统一拼音重命名。

资源类型与命名规则（覆盖所有形态×异色组合，预留未来扩展）：

  立绘（prefix=JL_，源目录 Pet1024/）：
  | 形态       | 普通                              | 异色                                    |
  |-----------|----------------------------------|-----------------------------------------|
  | 默认       | JL_{petname}.webp                | JL_{petname}_yise.webp                  |
  | 首领       | JL_{petname}_leader.webp         | JL_{petname}_leader_yise.webp           |
  | 变体       | JL_{petname}_{form拼音}.webp     | JL_{petname}_{form拼音}_yise.webp       |
  | 变体首领   | JL_{petname}_{form拼音}_leader.webp | JL_{petname}_{form拼音}_leader_yise.webp |

  标准头像（prefix=headicon_，源目录 HeadIcon/）：
  | 形态       | 普通                                   | 异色                                         |
  |-----------|----------------------------------------|----------------------------------------------|
  | 默认       | headicon_{petname}.webp                | headicon_{petname}_yise.webp                 |
  | 首领       | headicon_{petname}_leader.webp         | headicon_{petname}_leader_yise.webp          |
  | 变体       | headicon_{petname}_{form拼音}.webp     | headicon_{petname}_{form拼音}_yise.webp      |
  | 变体首领   | headicon_{petname}_{form拼音}_leader.webp | headicon_{petname}_{form拼音}_leader_yise.webp |

  高清头像（prefix=headicon_256_，源目录 BigHeadIcon256/）：
  | 形态       | 普通                                        | 异色                                              |
  |-----------|---------------------------------------------|---------------------------------------------------|
  | 默认       | headicon_256_{petname}.webp                 | headicon_256_{petname}_yise.webp                  |
  | 首领       | headicon_256_{petname}_leader.webp          | headicon_256_{petname}_leader_yise.webp           |
  | 变体       | headicon_256_{petname}_{form拼音}.webp      | headicon_256_{petname}_{form拼音}_yise.webp       |
  | 变体首领   | headicon_256_{petname}_{form拼音}_leader.webp | headicon_256_{petname}_{form拼音}_leader_yise.webp |

  特性图标（trait_）：trait_{特性中文名的拼音}.webp
  共鸣魔法（magic_）：magic_yuanliqianghua.webp

说明：
- petname 来自 JSON 的 name 字段（已是拼音）。
- form 后缀来自立绘文件名本身（已是拼音），或通过 JSON 的 form 字段。
- 异色头像源文件格式为 {ID}_1.webp，复制时重命名为 {基础名}_yise.webp。
- 首领形态源文件后缀为 _shouling，复制时重命名为 _leader。
- 变体首领（variant_leader）目前游戏数据中暂未出现，命名规则已预留。

用法：
    python tools/import_assets_from_pak.py [--dry-run] [--skip-sprites] [--skip-head] [--skip-traits] [--skip-resonance]
"""
import argparse
import json
import os
import re
import shutil
import sys

# 尝试导入 pypinyin（用于特性名转拼音）
try:
    from pypinyin import lazy_pinyin, Style
    HAS_PYPINYIN = True
except ImportError:
    HAS_PYPINYIN = False

# ── 路径常量 ──
PROJ_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAK_ROOT = os.path.join(
    PROJ_ROOT, 'temp_references', 'github_references', 'pak-public-kit', 'output',
)
PAK_PETS_DIR = os.path.join(PAK_ROOT, 'data', 'pets')
PAK_ASSETS_WEBP = os.path.join(PAK_ROOT, 'assets', 'webp')

# 高清头像（BigHeadIcon256）无声明的源文件所需的人工兜底映射与候选名来源，
# 由 tools/reconcile_head_big.py 读取/维护（契约：本模块提供这两个常量）。
MANUAL_HEAD_BIG_MAP = os.path.join(PROJ_ROOT, 'tools', 'head_big_manual_map.json')
SRC_MODEL_CONF = os.path.join(PAK_ROOT, 'data', 'BinData', 'MODEL_CONF.json')

# 源资源目录
SRC_PORTRAIT_DIR = os.path.join(
    PAK_ASSETS_WEBP, 'Game', 'NewRoco', 'Modules', 'System',
    'Common', 'Icon', 'Pet1024',
)
SRC_HEAD_DIR = os.path.join(
    PAK_ASSETS_WEBP, 'Game', 'NewRoco', 'Modules', 'System',
    'Common', 'Icon', 'HeadIcon',
)
SRC_HEAD_BIG_DIR = os.path.join(
    PAK_ASSETS_WEBP, 'Game', 'NewRoco', 'Modules', 'System',
    'Common', 'Icon', 'BigHeadIcon256',
)
SRC_TRAIT_ICON_DIR = os.path.join(
    PAK_ASSETS_WEBP, 'Game', 'NewRoco', 'Modules', 'System',
    'BattleUI', 'Raw', 'Atlas', 'FeatureIcon',
)
SRC_RESONANCE_FILE = os.path.join(
    PAK_ASSETS_WEBP, 'Game', 'NewRoco', 'Modules', 'System',
    'Common', 'Icon', 'Item190', '7010070.webp',
)

# 目标资源目录
DST_ROOT = os.path.join(PROJ_ROOT, 'assets', 'images')
DST_PORTRAIT_DIR = os.path.join(DST_ROOT, 'sprites', 'pets')
DST_HEAD_DIR = os.path.join(DST_ROOT, 'icons', 'pets', 'head')
DST_HEAD_BIG_DIR = os.path.join(DST_ROOT, 'icons', 'pets', 'head_big')
DST_TRAIT_DIR = os.path.join(DST_ROOT, 'icons', 'traits')
DST_RESONANCE_DIR = os.path.join(DST_ROOT, 'icons', 'resonance')


def normalize_pinyin(text: str) -> str:
    """将中文名转为拼音（全小写，无分隔符）。

    用于特性图标命名。若 pypinyin 未安装则用中文字符的 Unicode 编码拼接（不推荐）。
    """
    if not text:
        return ''
    if HAS_PYPINYIN:
        # lazy_pinyin 返回不带声调的拼音列表，如 ['yang', 'xun', 'huan']
        parts = lazy_pinyin(text, style=Style.NORMAL)
        return ''.join(parts).lower()
    # 无 pypinyin 时跳过转换，返回原始文本（仅用于 dry-run 诊断）
    return text


def ensure_dir(path: str) -> None:
    """确保目录存在。"""
    os.makedirs(path, exist_ok=True)


def copy_file(src: str, dst: str, dry_run: bool, overwrite: bool = False) -> bool:
    """复制文件。返回是否实际复制。

    源文件不存在则跳过。
    目标已存在且 overwrite=False 则跳过（避免覆盖）。
    """
    if not os.path.exists(src):
        return False
    if os.path.exists(dst) and not overwrite:
        return False
    if not dry_run:
        ensure_dir(os.path.dirname(dst))
        shutil.copy2(src, dst)
    return True


# ──────────────────────────────────────────
# 1. 精灵立绘
# ──────────────────────────────────────────

def import_portraits(dry_run: bool, overwrite: bool) -> dict:
    """复制精灵立绘，首领形态重命名 _shouling → _leader。

    源文件已是拼音命名，直接复制并重命名首领后缀。
    """
    stats = {'total': 0, 'copied': 0, 'skipped': 0, 'renamed': 0}
    print('\n' + '=' * 70)
    print('1. 精灵立绘 (Pet1024 → assets/images/sprites/pets/)')
    print('=' * 70)

    if not os.path.isdir(SRC_PORTRAIT_DIR):
        print(f'  源目录不存在: {SRC_PORTRAIT_DIR}')
        return stats

    for fname in os.listdir(SRC_PORTRAIT_DIR):
        if not fname.endswith('.webp'):
            continue
        if not fname.startswith('JL_'):
            continue
        stats['total'] += 1

        src = os.path.join(SRC_PORTRAIT_DIR, fname)
        dst_name = fname

        # 首领形态重命名：_shouling → _leader
        # 需要处理多种情况：
        #   JL_xxx_shouling.webp → JL_xxx_leader.webp
        #   JL_xxx_shouling_yise.webp → JL_xxx_leader_yise.webp
        if '_shouling' in fname:
            dst_name = fname.replace('_shouling', '_leader')
            stats['renamed'] += 1

        dst = os.path.join(DST_PORTRAIT_DIR, dst_name)
        if copy_file(src, dst, dry_run, overwrite):
            stats['copied'] += 1
        else:
            stats['skipped'] += 1

    print(f'  源文件总数: {stats["total"]}')
    print(f'  复制: {stats["copied"]}')
    print(f'  跳过(已存在): {stats["skipped"]}')
    print(f'  首领重命名: {stats["renamed"]}')
    return stats


# ──────────────────────────────────────────
# 2 & 3. 精灵头像（标准 + 高清）
# ──────────────────────────────────────────

def build_pet_id_to_name_map() -> dict:
    """扫描所有 JSON，构建「(类型, 数字ID) → (petname, form_suffix)」映射。

    支持四种头像类型：
    - normal    → 标准头像
    - shiny     → 标准异色头像（文件名 {ID}_1.webp）
    - big       → 高清头像
    - big_shiny → 高清异色头像

    通过 JSON 的 assets.head.{normal,shiny,big,big_shiny} 字段提取数字ID，
    通过 name 字段获取 petname（拼音），
    通过 assets.portrait 文件名提取 form 后缀（_leader / _{variant拼音}）。

    返回：{ ("head", "3011"): {"petname": "emolang", "form_suffix": ""},
            ("head_shiny", "3011"): {"petname": "emolang", "form_suffix": ""},
            ("big", "3011"): {...}, ("big_shiny", "3011"): {...}, ... }

    过滤规则：跳过 name 字段为纯数字的 JSON（测试模板/Boss战/首领变体等）。
    """
    id_map = {}
    if not os.path.isdir(PAK_PETS_DIR):
        return id_map

    skipped_numeric = 0
    for fname in os.listdir(PAK_PETS_DIR):
        if not fname.endswith('.json'):
            continue
        fpath = os.path.join(PAK_PETS_DIR, fname)
        try:
            with open(fpath, 'r', encoding='utf-8') as f:
                data = json.load(f)
        except (json.JSONDecodeError, OSError):
            continue

        petname = data.get('name', '')
        if not petname:
            continue
        # 跳过 name 为纯数字的 JSON（测试模板/Boss战/首领变体等非正式精灵）
        if petname.isdigit():
            skipped_numeric += 1
            continue

        form = data.get('form', 'default')

        # 从 assets.head 提取四种头像的数字ID
        head = data.get('assets', {}).get('head', {})

        def extract_id(path):
            """从路径提取文件名（不含扩展名），支持 {ID} 和 {ID}_1 格式。"""
            if not path:
                return None
            basename = os.path.basename(path)
            name_no_ext = os.path.splitext(basename)[0]
            # 纯数字（如 "3011"）或 数字_1（如 "3011_1"）
            # 返回完整文件名部分，用于匹配源文件
            return name_no_ext

        head_id = extract_id(head.get('normal', ''))
        head_shiny_id = extract_id(head.get('shiny', ''))
        big_id = extract_id(head.get('big', ''))
        big_shiny_id = extract_id(head.get('big_shiny', ''))

        # 确定 form 后缀
        # default → 留空
        # leader → _leader（此时 petname 是首领化名的拼音）
        # variant → 从立绘文件名获取 form 拼音
        form_suffix = ''
        if form != 'default':
            portrait_path = data.get('assets', {}).get('portrait', '')
            if portrait_path:
                portrait_fname = os.path.basename(portrait_path)
                name_part = portrait_fname[3:-5]  # 去掉 "JL_" 和 ".webp"
                if name_part.startswith(petname):
                    remaining = name_part[len(petname):]
                    # 去掉 _yise 后缀（异色不是 form 后缀）
                    remaining = remaining.replace('_yise', '')
                    # 转换 _shouling → _leader
                    if remaining:
                        remaining = remaining.replace('_shouling', '_leader')
                        form_suffix = remaining

        entry = {'petname': petname, 'form_suffix': form_suffix}

        # 四种类型分别注册，不覆盖已有映射
        for key_type, file_id in [
            ('head', head_id),
            ('head_shiny', head_shiny_id),
            ('big', big_id),
            ('big_shiny', big_shiny_id),
        ]:
            if file_id:
                if (key_type, file_id) not in id_map:
                    id_map[(key_type, file_id)] = entry

    if skipped_numeric:
        print(f'  跳过 name 为数字的非正式精灵 JSON: {skipped_numeric} 个')
    return id_map


def load_manual_head_big_map() -> dict:
    """加载高清头像人工兜底映射（源文件 id → 精灵拼音名）。

    文件由 tools/reconcile_head_big.py 维护；不存在或损坏时返回空映射
    （不阻断正常导入）。返回值形如 {"3048": "shengguangdimo"}。
    """
    if not os.path.exists(MANUAL_HEAD_BIG_MAP):
        return {}
    try:
        with open(MANUAL_HEAD_BIG_MAP, 'r', encoding='utf-8') as f:
            data = json.load(f)
    except (json.JSONDecodeError, OSError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {str(k): str(v) for k, v in data.items() if k and v}


def import_head_icons(dry_run: bool, overwrite: bool, src_dir: str,
                      dst_dir: str, prefix: str, label: str,
                      key_type: str, shiny_key_type: str | None = None,
                      src_shiny_dir: str | None = None) -> dict:
    """复制头像文件，按 petname 重命名。

    同时复制普通头像和异色头像（如数据提取数据中存在异色头像）。

    Args:
        prefix: "headicon_" 或 "headicon_256_"
        label: "标准" 或 "高清"
        key_type: id_map 中普通头像的 key 类型（"head" 或 "big"）
        shiny_key_type: id_map 中异色头像的 key 类型（"head_shiny" 或 "big_shiny"），
                        None 表示该类型无异色版本
        src_shiny_dir: 异色头像的源目录（如果与普通头像不同），
                       None 表示与 src_dir 相同

    命名规则（覆盖所有形态组合）：
        - 默认形态：  {prefix}{petname}.webp
        - 默认异色：  {prefix}{petname}_yise.webp
        - 首领形态：  {prefix}{petname}_leader.webp
        - 首领异色：  {prefix}{petname}_leader_yise.webp
        - 变体形态：  {prefix}{petname}_{form拼音}.webp
        - 变体异色：  {prefix}{petname}_{form拼音}_yise.webp
    """
    stats = {'total': 0, 'copied': 0, 'skipped': 0, 'no_mapping': 0,
             'manual_hits': 0,
             'shiny_total': 0, 'shiny_copied': 0, 'shiny_skipped': 0,
             'shiny_no_mapping': 0}
    print(f'\n{"=" * 70}')
    print(f'{label}头像 ({src_dir} → {dst_dir}/)')
    print('=' * 70)

    if not os.path.isdir(src_dir):
        print(f'  源目录不存在: {src_dir}')
        return stats

    id_map = build_pet_id_to_name_map()

    # 高清头像专用：无自动映射的源文件可由人工兜底映射（id → 拼音名）补齐
    manual_map = load_manual_head_big_map() if key_type == 'big' else {}
    if manual_map:
        print(f'  人工兜底映射: {len(manual_map)} 条'
              f'（{os.path.basename(MANUAL_HEAD_BIG_MAP)}）')

    # 1. 复制普通头像
    for fname in os.listdir(src_dir):
        if not fname.endswith('.webp'):
            continue
        stats['total'] += 1

        name_no_ext = os.path.splitext(fname)[0]
        key = (key_type, name_no_ext)

        entry = id_map.get(key)
        if entry is None and manual_map.get(name_no_ext):
            entry = {'petname': manual_map[name_no_ext], 'form_suffix': ''}
            stats['manual_hits'] += 1

        if entry is None:
            stats['no_mapping'] += 1
            continue
        petname = entry['petname']
        form_suffix = entry['form_suffix']

        dst_name = f'{prefix}{petname}{form_suffix}.webp'
        dst = os.path.join(dst_dir, dst_name)
        src = os.path.join(src_dir, fname)

        if copy_file(src, dst, dry_run, overwrite):
            stats['copied'] += 1
        else:
            stats['skipped'] += 1

    print(f'  [普通] 源文件: {stats["total"]}, 复制: {stats["copied"]}, '
          f'跳过: {stats["skipped"]}, 无映射: {stats["no_mapping"]}')

    # 2. 复制异色头像（如果 shiny_key_type 指定）
    if shiny_key_type:
        shiny_src = src_shiny_dir or src_dir
        if not os.path.isdir(shiny_src):
            print(f'  [异色] 源目录不存在: {shiny_src}')
        else:
            for fname in os.listdir(shiny_src):
                if not fname.endswith('.webp'):
                    continue
                # 异色头像文件名格式：{ID}_1.webp
                name_no_ext = os.path.splitext(fname)[0]
                key = (shiny_key_type, name_no_ext)

                entry = id_map.get(key)
                if entry is None and manual_map:
                    # 人工映射以基础 id 登记，异色源文件名为 {ID}_1.webp
                    base_id = (name_no_ext[:-2]
                               if name_no_ext.endswith('_1') else name_no_ext)
                    if manual_map.get(base_id):
                        entry = {'petname': manual_map[base_id],
                                 'form_suffix': ''}
                        stats['manual_hits'] += 1

                if entry is None:
                    stats['shiny_no_mapping'] += 1
                    continue

                stats['shiny_total'] += 1
                petname = entry['petname']
                form_suffix = entry['form_suffix']

                # 异色头像文件名追加 _yise 后缀
                dst_name = f'{prefix}{petname}{form_suffix}_yise.webp'
                dst = os.path.join(dst_dir, dst_name)
                src = os.path.join(shiny_src, fname)

                if copy_file(src, dst, dry_run, overwrite):
                    stats['shiny_copied'] += 1
                else:
                    stats['shiny_skipped'] += 1

            print(f'  [异色] 源文件: {stats["shiny_total"]}, 复制: {stats["shiny_copied"]}, '
                  f'跳过: {stats["shiny_skipped"]}, 无映射: {stats["shiny_no_mapping"]}')

    return stats


# ──────────────────────────────────────────
# 4. 特性图标
# ──────────────────────────────────────────

def build_trait_map() -> dict:
    """扫描所有 JSON，构建「icon_id → 拼音名」映射。

    每个 JSON 的 trait.icon_id 和 trait.localized.zh.name 字段。
    返回：{ "200076": "yangxunhuan", ... }
    """
    trait_map = {}
    if not os.path.isdir(PAK_PETS_DIR):
        return trait_map

    for fname in os.listdir(PAK_PETS_DIR):
        if not fname.endswith('.json'):
            continue
        fpath = os.path.join(PAK_PETS_DIR, fname)
        try:
            with open(fpath, 'r', encoding='utf-8') as f:
                data = json.load(f)
        except (json.JSONDecodeError, OSError):
            continue

        trait = data.get('trait')
        if not trait:
            continue

        icon_id = trait.get('icon_id', '')
        zh_name = trait.get('localized', {}).get('zh', {}).get('name', '')
        if not zh_name:
            zh_name = trait.get('name', '')
        if not icon_id or not zh_name:
            continue

        pinyin = normalize_pinyin(zh_name)
        if not pinyin:
            continue

        # 同一 icon_id 可能对应多个中文名（不同精灵共用特性），保留第一个
        if icon_id not in trait_map:
            trait_map[icon_id] = pinyin

    return trait_map


def import_trait_icons(dry_run: bool, overwrite: bool) -> dict:
    """复制特性图标，按特性中文名拼音重命名。"""
    stats = {'total': 0, 'copied': 0, 'skipped': 0, 'no_mapping': 0}
    print('\n' + '=' * 70)
    print('4. 特性图标 (FeatureIcon → assets/images/icons/traits/)')
    print('=' * 70)

    if not os.path.isdir(SRC_TRAIT_ICON_DIR):
        print(f'  源目录不存在: {SRC_TRAIT_ICON_DIR}')
        return stats

    if not HAS_PYPINYIN:
        print('  警告: pypinyin 未安装，特性名无法转拼音，跳过')
        return stats

    trait_map = build_trait_map()
    print(f'  特性映射表: {len(trait_map)} 条')

    for fname in os.listdir(SRC_TRAIT_ICON_DIR):
        if not fname.endswith('.webp'):
            continue
        stats['total'] += 1

        name_no_ext = os.path.splitext(fname)[0]
        pinyin = trait_map.get(name_no_ext)
        if not pinyin:
            stats['no_mapping'] += 1
            continue

        dst_name = f'trait_{pinyin}.webp'
        dst = os.path.join(DST_TRAIT_DIR, dst_name)
        src = os.path.join(SRC_TRAIT_ICON_DIR, fname)

        if copy_file(src, dst, dry_run, overwrite):
            stats['copied'] += 1
        else:
            stats['skipped'] += 1

    print(f'  源文件总数: {stats["total"]}')
    print(f'  复制: {stats["copied"]}')
    print(f'  跳过(已存在): {stats["skipped"]}')
    print(f'  无映射(跳过): {stats["no_mapping"]}')
    return stats


# ──────────────────────────────────────────
# 5. 共鸣魔法
# ──────────────────────────────────────────

def import_resonance(dry_run: bool, overwrite: bool) -> dict:
    """复制共鸣魔法图标，重命名为 magic_yuanliqianghua.webp。"""
    stats = {'copied': 0, 'skipped': 0}
    print('\n' + '=' * 70)
    print('5. 共鸣魔法 (Item190/7010070.webp → assets/images/icons/resonance/)')
    print('=' * 70)

    dst = os.path.join(DST_RESONANCE_DIR, 'magic_yuanliqianghua.webp')
    if copy_file(SRC_RESONANCE_FILE, dst, dry_run, overwrite):
        stats['copied'] += 1
        print(f'  复制: {SRC_RESONANCE_FILE} → {dst}')
    else:
        stats['skipped'] += 1
        print(f'  跳过(源不存在或目标已存在)')
    return stats


# ──────────────────────────────────────────
# 主流程
# ──────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(
        description='从 pak-public-kit 复制资源到项目 assets/images/，统一拼音重命名'
    )
    parser.add_argument('--dry-run', action='store_true', help='只输出计划，不实际复制')
    parser.add_argument('--overwrite', action='store_true', help='覆盖已存在的目标文件')
    parser.add_argument('--skip-sprites', action='store_true', help='跳过精灵立绘')
    parser.add_argument('--skip-head', action='store_true', help='跳过标准头像')
    parser.add_argument('--skip-head-big', action='store_true', help='跳过高清头像')
    parser.add_argument('--skip-traits', action='store_true', help='跳过特性图标')
    parser.add_argument('--skip-resonance', action='store_true', help='跳过共鸣魔法')
    args = parser.parse_args()

    dry_run = args.dry_run
    overwrite = args.overwrite

    print('=' * 70)
    print('pak-public-kit 资源导入工具')
    print(f'  模式: {"dry-run" if dry_run else "实际执行"}')
    print(f'  覆盖: {overwrite}')
    print(f'  项目根: {PROJ_ROOT}')
    print(f'  数据提取根: {PAK_ROOT}')
    if not HAS_PYPINYIN:
        print('  警告: pypinyin 未安装，特性图标将跳过')
    print('=' * 70)

    all_stats = {}

    if not args.skip_sprites:
        all_stats['portraits'] = import_portraits(dry_run, overwrite)

    if not args.skip_head:
        all_stats['head'] = import_head_icons(
            dry_run, overwrite, SRC_HEAD_DIR, DST_HEAD_DIR,
            'headicon_', '2. 标准头像',
            key_type='head', shiny_key_type='head_shiny',
        )

    if not args.skip_head_big:
        all_stats['head_big'] = import_head_icons(
            dry_run, overwrite, SRC_HEAD_BIG_DIR, DST_HEAD_BIG_DIR,
            'headicon_256_', '3. 高清头像',
            key_type='big', shiny_key_type='big_shiny',
        )

    if not args.skip_traits:
        all_stats['traits'] = import_trait_icons(dry_run, overwrite)

    if not args.skip_resonance:
        all_stats['resonance'] = import_resonance(dry_run, overwrite)

    # 汇总
    print('\n' + '=' * 70)
    print('汇总')
    print('=' * 70)
    for name, stats in all_stats.items():
        print(f'  {name}:')
        for k, v in stats.items():
            print(f'    {k}: {v}')

    print('\n完成。')


if __name__ == '__main__':
    main()
