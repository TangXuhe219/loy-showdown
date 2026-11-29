"""从 BuffIcon1.png 切割结果（raw/）直接应用拼音命名到 assets/icons/buffs/。

背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
上一个会话把 BuffIcon.webp 切割、识别、重命名为拼音名后，用户发现技能/特性
图标被旧去背景脚本误处理。本次需要：
1. 用更高质量的 BuffIcon1.png 重新切割 raw/
2. 根据 confirmed_matches.json + 拼音映射表，直接把新图标覆盖到
   assets/icons/buffs/ 的拼音名文件上
3. 清理残留的标准名文件（如 buff_attack.png）

用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    py tools/apply_buff_icons_from_png.py              # 默认执行
    py tools/apply_buff_icons_from_png.py --dry-run    # 预览
"""
import argparse
import json
import logging
import shutil
import sys
from pathlib import Path

# 从拼音重命名脚本导入映射表
from rename_buff_icons_to_pinyin import MAPPING

PROJECT_ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'raw'
ASSETS_DIR = PROJECT_ROOT / 'assets' / 'icons' / 'buffs'
CONFIRMED_JSON = PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'confirmed_matches.json'

# 部分标准名在 confirmed_matches.json 中放在 _new_terms 里，且 term 不完全一致。
# 这里建立标准名 → _new_terms 位置的显式映射。
STANDARD_TO_NEW_TERM_POS = {
    'buff_initiative': 'r7_c14',       # 新术语 term=先手+
    'debuff_initiative_down': 'r7_c3', # 新术语 term=先手-
}


def find_position_for_standard(std_name: str, data: dict) -> str | None:
    """根据标准名在 confirmed_matches.json 中查找 grid 位置。"""
    # 1. 直接匹配标准名映射
    if std_name in data and not std_name.startswith('_'):
        return data[std_name]

    # 2. 显式映射到 _new_terms 中的位置
    if std_name in STANDARD_TO_NEW_TERM_POS:
        return STANDARD_TO_NEW_TERM_POS[std_name]

    # 3. 在 _new_terms 中按 term 匹配（如 "先手" → buff_initiative）
    term = MAPPING.get(std_name, {}).get('term')
    if term is None:
        return None

    new_terms: dict[str, dict] = data.get('_new_terms', {})
    for pos, info in new_terms.items():
        if info.get('term') == term:
            return pos

    return None


def get_pinyin_filename(std_name: str) -> str:
    """返回标准名对应的拼音文件名。"""
    entry = MAPPING[std_name]
    return f"{entry['group']}_{entry['pinyin']}.png"


def main() -> None:
    parser = argparse.ArgumentParser(
        description='从 BuffIcon1.png 切割结果应用拼音命名图标到 assets'
    )
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='只预览不实际复制/删除',
    )
    parser.add_argument(
        '-v', '--verbose',
        action='store_true',
        help='详细日志',
    )
    args = parser.parse_args()

    log_level = logging.DEBUG if args.verbose else logging.INFO
    logging.basicConfig(
        level=log_level,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    logger = logging.getLogger(__name__)

    mode = 'DRY-RUN（预览）' if args.dry_run else '执行'
    logger.info('═══ 应用 BuffIcon1.png 切割图标到 assets（%s）═══', mode)

    if not CONFIRMED_JSON.exists():
        logger.error('确认清单不存在: %s', CONFIRMED_JSON)
        sys.exit(1)

    data = json.loads(CONFIRMED_JSON.read_text(encoding='utf-8'))

    if not args.dry_run:
        ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    copied = 0
    skipped = 0
    cleaned = 0
    failed = 0

    # ── 阶段 1: 清理残留标准名文件 ──
    logger.info('── 阶段 1: 清理残留标准名文件 ──')
    for std_name in MAPPING:
        old_path = ASSETS_DIR / f'{std_name}.png'
        if old_path.exists():
            if not args.dry_run:
                old_path.unlink()
            logger.info('  删除残留标准名: %s', old_path.name)
            cleaned += 1

    # ── 阶段 2: 从 raw/ 复制新图标为拼音名 ──
    logger.info('── 阶段 2: 从 raw/ 复制新图标 ──')
    for std_name in MAPPING:
        position = find_position_for_standard(std_name, data)
        if position is None:
            logger.warning('  [%s] 找不到 grid 位置，跳过', std_name)
            skipped += 1
            continue

        src_path = RAW_DIR / f'_grid_{position}.png'
        if not src_path.exists():
            logger.warning('  [%s] 找不到源文件: %s', std_name, src_path.name)
            failed += 1
            continue

        new_name = get_pinyin_filename(std_name)
        dst_path = ASSETS_DIR / new_name

        if not args.dry_run:
            shutil.copy2(src_path, dst_path)
        logger.info('  %s %s → %s', '[DRY-RUN]' if args.dry_run else '✅',
                    src_path.name, new_name)
        copied += 1

    # ── 阶段 3: 处理 _new_terms 中的新术语（如果不在 MAPPING 中）──
    logger.info('── 阶段 3: 处理新术语 ──')
    new_terms: dict[str, dict] = data.get('_new_terms', {})
    # 已经被 MAPPING 显式映射的位置，不要再作为新术语处理
    mapped_positions = set(STANDARD_TO_NEW_TERM_POS.values())

    for pos, info in new_terms.items():
        # 已在 MAPPING 中显式映射的位置，跳过避免重复
        if pos in mapped_positions:
            logger.debug('  新术语位置 %s 已由 MAPPING 处理，跳过', pos)
            continue

        term = info.get('term', '')
        group = info.get('group', 'unknown')
        src_path = RAW_DIR / f'_grid_{pos}.png'
        if not src_path.exists():
            logger.warning('  新术语 %s 源文件不存在: %s', term, src_path.name)
            continue

        safe_term = term.replace('/', '_').replace(' ', '_')
        new_name = f'{group}_{safe_term}.png'
        dst_path = ASSETS_DIR / new_name

        # 如果该新术语已经在 MAPPING 中处理过，则跳过避免重复
        already_mapped = any(
            MAPPING[k].get('term') == term for k in MAPPING
        )
        if already_mapped:
            logger.debug('  新术语 %s 已由 MAPPING 处理，跳过', term)
            continue

        if not args.dry_run:
            shutil.copy2(src_path, dst_path)
        logger.info('  %s 新术语 %s → %s', '[DRY-RUN]' if args.dry_run else '✅',
                    term, new_name)
        copied += 1

    logger.info('═' * 60)
    logger.info(
        '完成: 复制 %d 个, 跳过 %d 个, 失败 %d 个, 清理 %d 个残留标准名',
        copied, skipped, failed, cleaned,
    )

    if args.dry_run:
        logger.info('（以上为预览，未实际修改文件）')


if __name__ == '__main__':
    main()
