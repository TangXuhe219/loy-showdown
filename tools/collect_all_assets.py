"""批量资源收集脚本：从 pak-public-kit 提取所有图片资源并按数据包规范整理。

资源类型与输出目录映射：
  sprites/pets/        ← Pet1024/    (1024×1024 高清精灵立绘)
  sprites/pets_256/    ← Pet256/     (256×256 标清精灵立绘)
  icons/skills/        ← SkillIcon/  (技能图标，按技能名重命名)
  icons/traits/        ← FeatureIcon/(特性图标，按 icon_id 命名)
  icons/pets/head/     ← HeadIcon/   (标准精灵头像，按图鉴编号命名)
  icons/pets/head_big/ ← BigHeadIcon256/ (高清精灵头像，按图鉴编号命名)
  icons/buff/          ← BuffIcon/Textures/ (buff/debuff 图集)
  icons/stats/         ← PetSystem/Textures/ (精灵六维图标图集)
  icons/resonance/     ← Item190/    (共鸣魔法进化之力图标)

数据来源：
  - Pets.json：提取精灵编号、名称、形态、立绘路径、特性图标ID、头像路径
  - moves.json：提取技能名称与图标路径
  - 整目录复制：FeatureIcon、HeadIcon、BigHeadIcon256、BuffIcon、PetSystem

用法：
  python tools/collect_all_assets.py [--pak-kit DIR] [--output DIR] [--dry-run]

  --pak-kit DIR   pak-public-kit output 目录路径（默认使用内置路径）
  --output DIR    输出目录路径（默认输出到 ../loy_pack_workspace/collected_tmp/）
  --dry-run       预览模式：只统计不复制
"""

import argparse
import json
import logging
import os
import shutil
import sys
import time
from pathlib import Path

# ─── 路径常量 ──────────────────────────────────────────────

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PAK_KIT = PROJECT_ROOT / 'temp_references' / 'github_references' / 'pak-public-kit' / 'output'
# 输出到统一数据包工作空间的临时目录（loy_pack_workspace/collected_tmp/）
DEFAULT_OUTPUT = PROJECT_ROOT.parent / 'loy_pack_workspace' / 'collected_tmp'

# pak-public-kit 内部资源目录前缀（相对路径）
ASSETS_PREFIX = 'assets/webp/Game/NewRoco/Modules/System'

# 各资源类型的子目录名
DIR_PET1024 = f'{ASSETS_PREFIX}/Common/Icon/Pet1024'
DIR_PET256 = f'{ASSETS_PREFIX}/Common/Icon/Pet256'
DIR_HEADICON = f'{ASSETS_PREFIX}/Common/Icon/HeadIcon'
DIR_BIGHEAD = f'{ASSETS_PREFIX}/Common/Icon/BigHeadIcon256'
DIR_BUFFICON = f'{ASSETS_PREFIX}/Common/Icon/BuffIcon/Textures'
DIR_FEATURE = f'{ASSETS_PREFIX}/BattleUI/Raw/Atlas/FeatureIcon'
DIR_SKILLICON = f'{ASSETS_PREFIX}/BattleUI/Raw/Atlas/SkillIcon'
DIR_PETSYSTEM = f'{ASSETS_PREFIX}/BattleUI/Raw/Atlas/PetSystem/Textures'
DIR_ITEM190 = f'{ASSETS_PREFIX}/Common/Icon/Item190'

# 输出子目录名
OUT_SPRITES = 'sprites/pets'
OUT_SPRITES_256 = 'sprites/pets_256'
OUT_SKILLS = 'icons/skills'
OUT_TRAITS = 'icons/traits'
OUT_HEAD = 'icons/pets/head'
OUT_HEAD_BIG = 'icons/pets/head_big'
OUT_BUFF = 'icons/buff'
OUT_STATS = 'icons/stats'
OUT_RESONANCE = 'icons/resonance'

# ─── 日志配置 ──────────────────────────────────────────────

LOG_FILE = PROJECT_ROOT / 'tools' / 'collect_all_assets.log'
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    handlers=[
        logging.FileHandler(str(LOG_FILE), encoding='utf-8'),
        logging.StreamHandler(sys.stdout),
    ],
)
logger = logging.getLogger('collect_assets')


# ─── 工具函数 ──────────────────────────────────────────────

def normalize_filename(name: str) -> str:
    """文件名归一化（与 Dart 端 _normalizeFilename 一致 + Windows 安全字符清理）。

    1. Unicode 罗马数字 Ⅰ-Ⅻ → ASCII I-XII
    2. 中文全角括号 （）→ 英文半角括号 ()
    3. Windows 非法文件名字符（\\ / : * ? " < > |）替换为下划线 _
    """
    roman_map = {
        'Ⅰ': 'I', 'Ⅱ': 'II', 'Ⅲ': 'III', 'Ⅳ': 'IV', 'Ⅴ': 'V',
        'Ⅵ': 'VI', 'Ⅶ': 'VII', 'Ⅷ': 'VIII', 'Ⅸ': 'IX', 'Ⅹ': 'X',
        'Ⅺ': 'XI', 'Ⅻ': 'XII',
        'ⅰ': 'i', 'ⅱ': 'ii', 'ⅲ': 'iii', 'ⅳ': 'iv', 'ⅴ': 'v',
        'ⅵ': 'vi', 'ⅶ': 'vii', 'ⅷ': 'viii', 'ⅸ': 'ix', 'ⅹ': 'x',
        'ⅺ': 'xi', 'ⅻ': 'xii',
    }
    result = name
    for roman, ascii_val in roman_map.items():
        result = result.replace(roman, ascii_val)
    result = result.replace('（', '(').replace('）', ')')
    # Windows 非法文件名字符替换为下划线
    for bad_char in '\\/:*?"<>|':
        result = result.replace(bad_char, '_')
    # 去除首尾空格和点（Windows 不允许文件名以 . 或空格结尾）
    result = result.strip().rstrip('.')
    return result


def normalize_pinyin(text: str) -> str:
    """将中文文本转换为拼音（不带声调），用于技能图标命名。

    命名规则：JN_{技能拼音}.webp（如「放电」→ JN_fangdian.webp），
    与精灵立绘（JL_）、头像（headicon_）、特性图标（trait_）的命名格式一致，
    避免中文适配问题。

    若 pypinyin 未安装则返回原始文本（仅用于 dry-run 诊断）。
    """
    if not text:
        return ''
    try:
        from pypinyin import lazy_pinyin, Style
        # lazy_pinyin 返回不带声调的拼音列表，如 ['fang', 'dian']
        parts = lazy_pinyin(text, style=Style.NORMAL)
        return ''.join(parts).lower()
    except ImportError:
        # 无 pypinyin 时跳过转换，返回原始文本（仅用于 dry-run 诊断）
        return text


def safe_copy(src: Path, dst: Path, dry_run: bool) -> bool:
    """安全复制文件，返回是否成功复制。

    捕获 OS 错误（如文件名非法、权限不足）并记录警告，不中断脚本。
    """
    if not src.exists():
        logger.warning(f'源文件不存在，跳过: {src}')
        return False
    if dst.exists() and dst.stat().st_size == src.stat().st_size:
        logger.debug(f'目标已存在且大小一致，跳过: {dst.name}')
        return False
    if not dry_run:
        try:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(str(src), str(dst))
        except OSError as e:
            logger.warning(f'复制失败（跳过）: {src.name} -> {dst.name}, 错误: {e}')
            return False
    return True


def copy_dir_contents(src_dir: Path, dst_dir: Path, dry_run: bool) -> int:
    """整目录复制所有文件，返回复制文件数。"""
    if not src_dir.exists() or not src_dir.is_dir():
        logger.warning(f'源目录不存在: {src_dir}')
        return 0
    count = 0
    for src_file in sorted(src_dir.iterdir()):
        if src_file.is_file() and src_file.suffix == '.webp':
            dst_file = dst_dir / src_file.name
            if safe_copy(src_file, dst_file, dry_run):
                count += 1
    return count


# ─── 核心收集逻辑 ──────────────────────────────────────────

def load_json(path: Path):
    """加载 JSON 文件（返回 list 或 dict，由文件内容决定）。"""
    logger.info(f'加载 JSON: {path.name}')
    with open(str(path), 'r', encoding='utf-8') as f:
        return json.load(f)


def normalize_pets_to_flat_list(pets_data) -> list:
    """将 Pets.json 数据归一化为扁平形态列表。

    支持两种结构：
    - pak-public-kit 扁平结构：[{id, name, form, assets, ...}, ...]
    - schema v3.0 嵌套结构：{pets: [{id, forms: [...]}]}
    """
    if isinstance(pets_data, list):
        return pets_data
    if isinstance(pets_data, dict):
        # schema v3.0 嵌套结构：展平 forms
        flat = []
        for pet in pets_data.get('pets', []):
            for form in pet.get('forms', []):
                # 补齐字段以兼容下游逻辑
                form.setdefault('id', pet.get('id'))
                form.setdefault('name', pet.get('name'))
                flat.append(form)
        return flat
    return []


def normalize_moves_to_flat_list(moves_data) -> list:
    """将 moves.json 数据归一化为扁平技能列表。"""
    if isinstance(moves_data, list):
        return moves_data
    if isinstance(moves_data, dict):
        return moves_data.get('moves', [])
    return []


def _get_pet_display_name(form: dict) -> str:
    """从形态数据中提取中文显示名（作为精灵名用于文件命名）。

    pak-public-kit 结构：localized.zh.name
    schema v3.0 结构：pet_name
    """
    # 优先用 pak-public-kit 的中文名
    zh_name = form.get('localized', {}).get('zh', {}).get('name')
    if zh_name:
        return zh_name
    # 回退到 schema v3.0 的 pet_name
    return form.get('pet_name', '') or form.get('name', '')


def _get_form_name(form: dict) -> str:
    """提取形态名（用于 variant 形态的文件后缀）。

    pak-public-kit 结构：form 字段（值为 "default" 或中文形态名）
    schema v3.0 结构：form_name 字段（null 或中文形态名）
    """
    # pak-public-kit：form 字段
    form_name = form.get('form')
    if form_name and form_name != 'default':
        return form_name
    # schema v3.0：form_name 字段
    form_name = form.get('form_name')
    if form_name:
        return form_name
    return ''


def _is_leader_form(form: dict) -> bool:
    """判断是否为首领形态。"""
    return bool(form.get('is_leader_form') or
                form.get('form_type') == 'leader')


def _build_sprite_filename(form: dict) -> str:
    """构造精灵立绘文件名（与 Dart 端 _normalizeFilename 规则一致）。

    命名规则：
    - 默认形态：{精灵名}.webp
    - 变体形态：{精灵名}({形态名}).webp
    - 首领形态：{首领名}.webp（localized.zh.name 已是首领名）
    - 异色形态：{精灵名}(异色).webp（由调用方追加）
    """
    display_name = _get_pet_display_name(form)
    form_name = _get_form_name(form)
    is_leader = _is_leader_form(form)

    # 首领形态：zh_name 已是首领名，直接使用
    if is_leader:
        base = display_name
    # 变体形态：物种名 + (形态名)
    elif form_name:
        base = f'{display_name}({form_name})'
    # 默认形态：物种名
    else:
        base = display_name

    return normalize_filename(f'{base}.webp')


def collect_pet_sprites(pak_kit: Path, output: Path, pets_data, dry_run: bool) -> dict:
    """收集精灵立绘（1024×1024 和 256×256）、头像、特性图标。

    支持两种数据结构（见 normalize_pets_to_flat_list）。
    返回各类型计数字典。
    """
    counts = {'pet1024': 0, 'pet256': 0, 'head_icon': 0, 'head_big': 0, 'traits': 0}
    forms = normalize_pets_to_flat_list(pets_data)
    logger.info(f'  形态总数: {len(forms)}')

    for form in forms:
        pet_id = form.get('id')
        assets = form.get('assets', {})

        # ── 1024×1024 立绘 ──
        portrait = assets.get('portrait')
        if portrait:
            src = pak_kit / portrait
            dest_name = _build_sprite_filename(form)
            dst = output / OUT_SPRITES / dest_name
            if safe_copy(src, dst, dry_run):
                counts['pet1024'] += 1

        # ── 256×256 标清立绘 ──
        portrait_small = assets.get('portrait_small')
        if portrait_small:
            src = pak_kit / portrait_small
            dest_name = _build_sprite_filename(form)
            dst = output / OUT_SPRITES_256 / dest_name
            if safe_copy(src, dst, dry_run):
                counts['pet256'] += 1

        # ── 标准头像（按图鉴编号命名） ──
        head = assets.get('head', {})
        head_normal = head.get('normal')
        if head_normal and pet_id is not None:
            src = pak_kit / head_normal
            dst = output / OUT_HEAD / f'{pet_id}.webp'
            if safe_copy(src, dst, dry_run):
                counts['head_icon'] += 1

        # ── 高清头像（按图鉴编号命名） ──
        head_big = head.get('big')
        if head_big and pet_id is not None:
            src = pak_kit / head_big
            dst = output / OUT_HEAD_BIG / f'{pet_id}.webp'
            if safe_copy(src, dst, dry_run):
                counts['head_big'] += 1

        # ── 异色头像 ──
        head_shiny = head.get('shiny')
        if head_shiny and pet_id is not None:
            src = pak_kit / head_shiny
            dst = output / OUT_HEAD / f'{pet_id}_shiny.webp'
            if safe_copy(src, dst, dry_run):
                counts['head_icon'] += 1

        head_big_shiny = head.get('big_shiny')
        if head_big_shiny and pet_id is not None:
            src = pak_kit / head_big_shiny
            dst = output / OUT_HEAD_BIG / f'{pet_id}_shiny.webp'
            if safe_copy(src, dst, dry_run):
                counts['head_big'] += 1

        # ── 特性图标（按 icon_id 命名） ──
        trait = form.get('trait')
        if trait:
            trait_icon_id = trait.get('icon_id')
            if trait_icon_id:
                src = pak_kit / DIR_FEATURE / f'{trait_icon_id}.webp'
                dst = output / OUT_TRAITS / f'{trait_icon_id}.webp'
                if safe_copy(src, dst, dry_run):
                    counts['traits'] += 1

    return counts


def collect_skill_icons(pak_kit: Path, output: Path, moves_data, dry_run: bool) -> int:
    """收集技能图标（按技能拼音重命名）。

    支持两种数据结构（见 normalize_moves_to_flat_list）。
    命名规则：JN_{技能拼音}.webp（如「放电」→ JN_fangdian.webp），
    与精灵立绘（JL_）、头像（headicon_）、特性图标（trait_）的命名格式一致，
    避免中文适配问题。
    """
    count = 0
    moves = normalize_moves_to_flat_list(moves_data)
    seen_names = set()

    for move in moves:
        # 优先用中文名，回退到 name 字段
        name = (move.get('localized', {}).get('zh', {}).get('name') or
                move.get('name', ''))
        if not name or name in seen_names:
            continue
        seen_names.add(name)

        assets = move.get('assets', {})
        icon_path = assets.get('skill_icon') or assets.get('preferred')
        if not icon_path:
            continue

        src = pak_kit / icon_path
        dest_name = f'JN_{normalize_pinyin(name)}.webp'
        dst = output / OUT_SKILLS / dest_name
        if safe_copy(src, dst, dry_run):
            count += 1

    return count


def collect_skill_stone_icons(pak_kit: Path, output: Path, moves_data, dry_run: bool) -> int:
    """收集技能石图标（补充 moves.json 中未被引用的技能图标）。

    命名规则与 collect_skill_icons 一致：JN_{技能拼音}.webp
    """
    count = 0
    seen_names = set()
    moves = normalize_moves_to_flat_list(moves_data)

    for move in moves:
        name = (move.get('localized', {}).get('zh', {}).get('name') or
                move.get('name', ''))
        if not name or name in seen_names:
            continue
        seen_names.add(name)

        assets = move.get('assets', {})
        icon_path = assets.get('skill_icon') or assets.get('preferred')
        if not icon_path:
            continue

        src = pak_kit / icon_path
        dest_name = f'JN_{normalize_pinyin(name)}.webp'
        dst = output / OUT_SKILLS / dest_name
        # 仅补充缺失的，不重复计数
        if not dst.exists():
            if safe_copy(src, dst, dry_run):
                count += 1

    return count


def collect_all_feature_icons(pak_kit: Path, output: Path, dry_run: bool) -> int:
    """整目录复制所有特性图标（包括未在 Pets.json 中引用的）。"""
    src_dir = pak_kit / DIR_FEATURE
    dst_dir = output / OUT_TRAITS
    count = copy_dir_contents(src_dir, dst_dir, dry_run)
    return count


def collect_all_head_icons(pak_kit: Path, output: Path, dry_run: bool) -> int:
    """整目录复制所有标准头像。"""
    src_dir = pak_kit / DIR_HEADICON
    dst_dir = output / OUT_HEAD
    return copy_dir_contents(src_dir, dst_dir, dry_run)


def collect_all_big_head_icons(pak_kit: Path, output: Path, dry_run: bool) -> int:
    """整目录复制所有高清头像。"""
    src_dir = pak_kit / DIR_BIGHEAD
    dst_dir = output / OUT_HEAD_BIG
    return copy_dir_contents(src_dir, dst_dir, dry_run)


def collect_all_pet1024(pak_kit: Path, output: Path, dry_run: bool) -> int:
    """整目录复制所有 1024×1024 精灵立绘（原始拼音命名，作为参考资源）。

    注意：这些文件以拼音命名（如 JL_miaomiao.webp），不匹配 Dart 端加载逻辑，
    仅作为参考资源保存到 sprites/pets_pinyin/ 目录。
    Dart 端实际使用的是 Phase 1 按中文名命名的 sprites/pets/ 目录。
    """
    src_dir = pak_kit / DIR_PET1024
    dst_dir = output / 'sprites/pets_pinyin_1024'
    return copy_dir_contents(src_dir, dst_dir, dry_run)


def collect_all_pet256(pak_kit: Path, output: Path, dry_run: bool) -> int:
    """整目录复制所有 256×256 标清立绘（原始拼音命名，作为参考资源）。"""
    src_dir = pak_kit / DIR_PET256
    dst_dir = output / 'sprites/pets_pinyin_256'
    return copy_dir_contents(src_dir, dst_dir, dry_run)


def collect_buff_atlas(pak_kit: Path, output: Path, dry_run: bool) -> int:
    """复制 buff/debuff 图集。"""
    src_dir = pak_kit / DIR_BUFFICON
    dst_dir = output / OUT_BUFF
    return copy_dir_contents(src_dir, dst_dir, dry_run)


def collect_stats_atlas(pak_kit: Path, output: Path, dry_run: bool) -> int:
    """复制精灵六维图标图集。"""
    src_dir = pak_kit / DIR_PETSYSTEM
    dst_dir = output / OUT_STATS
    return copy_dir_contents(src_dir, dst_dir, dry_run)


def collect_resonance_icon(pak_kit: Path, output: Path, dry_run: bool) -> int:
    """复制共鸣魔法进化之力图标。"""
    src = pak_kit / DIR_ITEM190 / '7010070.webp'
    dst = output / OUT_RESONANCE / '7010070.webp'
    return 1 if safe_copy(src, dst, dry_run) else 0


def collect_skill_icons_from_dir(pak_kit: Path, output: Path, dry_run: bool) -> int:
    """整目录复制所有技能图标（按编号命名，作为备用资源）。

    这些图标以 {icon_id}.webp 命名，存放到 icons/skills_by_id/ 目录。
    应用端可通过 icon_id 查找，作为按技能名查找的补充。
    """
    src_dir = pak_kit / DIR_SKILLICON
    dst_dir = output / 'icons/skills_by_id'
    return copy_dir_contents(src_dir, dst_dir, dry_run)


# ─── 主流程 ────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(
        description='从 pak-public-kit 批量收集所有图片资源'
    )
    parser.add_argument(
        '--pak-kit',
        default=str(DEFAULT_PAK_KIT),
        help=f'pak-public-kit output 目录（默认: {DEFAULT_PAK_KIT}）',
    )
    parser.add_argument(
        '--output',
        default=str(DEFAULT_OUTPUT),
        help=f'输出目录（默认: {DEFAULT_OUTPUT}）',
    )
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='预览模式：只统计不复制',
    )
    args = parser.parse_args()

    pak_kit = Path(args.pak_kit)
    output = Path(args.output)

    logger.info('=' * 60)
    logger.info('批量资源收集脚本启动')
    logger.info(f'  pak-public-kit 目录: {pak_kit}')
    logger.info(f'  输出目录: {output}')
    logger.info(f'  预览模式: {"是" if args.dry_run else "否"}')
    logger.info('=' * 60)

    if not pak_kit.exists():
        logger.error(f'pak-public-kit 目录不存在: {pak_kit}')
        sys.exit(1)

    start_time = time.time()

    # ── 加载 JSON 数据 ──
    pets_json_path = pak_kit / 'data' / 'Pets.json'
    moves_json_path = pak_kit / 'data' / 'moves.json'

    pets_data = {}
    moves_data = {}

    if pets_json_path.exists():
        pets_data = load_json(pets_json_path)
    else:
        logger.error(f'Pets.json 不存在: {pets_json_path}')
        # 尝试从单独的 pets/ 目录加载（pak-public-kit 每个文件是单个形态）
        pets_dir = pak_kit / 'data' / 'pets'
        if pets_dir.exists():
            logger.info(f'从单独文件加载宠物数据: {pets_dir}')
            all_forms = []
            for pet_file in sorted(pets_dir.glob('*.json')):
                with open(str(pet_file), 'r', encoding='utf-8') as f:
                    form_data = json.load(f)
                    all_forms.append(form_data)
            # 直接作为扁平 list 传给 collect_pet_sprites
            pets_data = all_forms
            logger.info(f'从 {len(all_forms)} 个单独文件加载了形态数据')

    if moves_json_path.exists():
        moves_data = load_json(moves_json_path)
    else:
        logger.warning(f'moves.json 不存在: {moves_json_path}')

    # ── 收集资源 ──
    total_counts = {}

    # 1. 按 JSON 映射收集（精确命名）
    logger.info('')
    logger.info('── 阶段 1：按 JSON 映射精确收集 ──')

    if pets_data:
        logger.info('收集精灵立绘、头像、特性图标（按 Pets.json 映射）...')
        pet_counts = collect_pet_sprites(pak_kit, output, pets_data, args.dry_run)
        total_counts.update(pet_counts)
        logger.info(f'  1024立绘: {pet_counts["pet1024"]}, 256立绘: {pet_counts["pet256"]}')
        logger.info(f'  标准头像: {pet_counts["head_icon"]}, 高清头像: {pet_counts["head_big"]}')
        logger.info(f'  特性图标: {pet_counts["traits"]}')

    if moves_data:
        logger.info('收集技能图标（按 moves.json 映射）...')
        skill_count = collect_skill_icons(pak_kit, output, moves_data, args.dry_run)
        total_counts['skills'] = skill_count
        logger.info(f'  技能图标: {skill_count}')

    # 2. 整目录复制（补充未在 JSON 中引用的资源）
    logger.info('')
    logger.info('── 阶段 2：整目录补充收集 ──')

    logger.info('补充复制所有特性图标...')
    trait_total = collect_all_feature_icons(pak_kit, output, args.dry_run)
    total_counts['traits_total'] = trait_total
    logger.info(f'  特性图标（含补充）: {trait_total}')

    logger.info('补充复制所有标准头像...')
    head_total = collect_all_head_icons(pak_kit, output, args.dry_run)
    total_counts['head_total'] = head_total
    logger.info(f'  标准头像（含补充）: {head_total}')

    logger.info('补充复制所有高清头像...')
    head_big_total = collect_all_big_head_icons(pak_kit, output, args.dry_run)
    total_counts['head_big_total'] = head_big_total
    logger.info(f'  高清头像（含补充）: {head_big_total}')

    logger.info('补充复制所有 1024 立绘...')
    pet1024_total = collect_all_pet1024(pak_kit, output, args.dry_run)
    total_counts['pet1024_total'] = pet1024_total
    logger.info(f'  1024立绘（含补充）: {pet1024_total}')

    logger.info('补充复制所有 256 立绘...')
    pet256_total = collect_all_pet256(pak_kit, output, args.dry_run)
    total_counts['pet256_total'] = pet256_total
    logger.info(f'  256立绘（含补充）: {pet256_total}')

    logger.info('复制 buff/debuff 图集...')
    buff_count = collect_buff_atlas(pak_kit, output, args.dry_run)
    total_counts['buff'] = buff_count
    logger.info(f'  buff图集: {buff_count}')

    logger.info('复制精灵六维图标图集...')
    stats_count = collect_stats_atlas(pak_kit, output, args.dry_run)
    total_counts['stats'] = stats_count
    logger.info(f'  六维图集: {stats_count}')

    logger.info('复制共鸣魔法图标...')
    resonance_count = collect_resonance_icon(pak_kit, output, args.dry_run)
    total_counts['resonance'] = resonance_count
    logger.info(f'  共鸣图标: {resonance_count}')

    logger.info('复制技能图标（按ID，备用）...')
    skill_id_count = collect_skill_icons_from_dir(pak_kit, output, args.dry_run)
    total_counts['skills_by_id'] = skill_id_count
    logger.info(f'  技能图标(按ID): {skill_id_count}')

    # ── 汇总 ──
    elapsed = time.time() - start_time
    logger.info('')
    logger.info('=' * 60)
    logger.info('资源收集完成！')
    logger.info(f'  总耗时: {elapsed:.1f}s')
    logger.info(f'  输出目录: {output}')
    logger.info('')
    logger.info('资源统计：')
    for key, val in sorted(total_counts.items()):
        logger.info(f'  {key:25s}: {val:>6d}')
    logger.info('=' * 60)

    # ── 输出目录结构 ──
    if not args.dry_run and output.exists():
        logger.info('')
        logger.info('输出目录结构：')
        for item in sorted(output.iterdir()):
            if item.is_dir():
                sub_count = sum(1 for _ in item.rglob('*') if _.is_file())
                logger.info(f'  {item.name}/  ({sub_count} 个文件)')


if __name__ == '__main__':
    main()
