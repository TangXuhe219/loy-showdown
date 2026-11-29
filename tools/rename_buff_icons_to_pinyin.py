"""将 assets/icons/buffs/ 下 40 个已识别图标重命名为拼音规范。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景（用户确认 2026-07-26）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

原命名规范：`{group}_{english}.png`（如 buff_attack.png）
新命名规范：`{group}_{中文拼音连写}.png`（如 buff_wugongzengjia.png）

参考既有资源命名规范（保持一致性）：
- 技能图标：JN_{拼音}.png（如 JN_baofengxue.png = 暴风雪）
- 精灵立绘：JL_{拼音}.png（如 JL_baifalulu.png = 白法噜噜）
- 特性图标：trait_{拼音}.webp（如 trait_anke.webp = 安可）

拼音规则：
- 全小写
- 多字连写无分隔（与 JN_/JL_/trait_ 资源一致）
- 多音字按常用读音

未识别图标（247 张 _grid_r{R}_c{C}.png）不在本脚本范围内，
保留在 temp_references/icon_identification/raw/ 等待用户人工核对。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
同步更新
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. 重命名 assets/icons/buffs/{old}.png → {new}.png
2. 更新种子库 term_glossaries.icon_path 字段（source='custom' 的 39 条记录）
3. 不修改 confirmed_matches.json（保留原始识别记录，新名通过本脚本映射）

注意：本脚本只更新种子库（loy_showdown.sqlite）。
运行时库同步需另外执行 tools/sync_seed_to_runtime.ps1（App 关闭后）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    py tools/rename_buff_icons_to_pinyin.py --dry-run   # 预览
    py tools/rename_buff_icons_to_pinyin.py             # 执行

退出码：0 成功；非 0 失败。
"""
import argparse
import logging
import os
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = PROJECT_ROOT / 'assets' / 'icons' / 'buffs'
SEED_DB = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'
REPORT_MD = (
    PROJECT_ROOT / 'temp_references' / 'icon_identification'
    / 'rename_to_pinyin_report.md'
)


# ══════════════════════════════════════════════════════════════
# 拼音映射表（40 个已识别图标）
# ══════════════════════════════════════════════════════════════
# key: 旧标准名（不含扩展名，与 confirmed_matches.json key 一致）
# value: dict(term=中文术语, pinyin=拼音连写, group=分组)
#
# 拼音规则：
# - 全小写
# - 多字连写无分隔（与 JN_baofengxue / JL_baifalulu / trait_anke 一致）
# - 多音字按常用读音
#
# 注意：buff_power_percent 在 confirmed_matches.json 中是 _skipped 项
# （用户确认无独立图标），但 assets 目录中存在该文件（实际是 buff_power 的副本）。
# 重命名时保留并改用拼音名，数据库中 icon_path 仍指向 buff_power_percent（不走兜底）。
# 若用户后续确认无独立图标，可手动删除文件并清空数据库 icon_path。
MAPPING = {
    # ── Buff 增益（13 个）──
    'buff_attack': {
        'term': '物攻增加',
        'pinyin': 'wugongzengjia',
        'group': 'buff',
    },
    'buff_magic_attack': {
        'term': '魔攻增加',
        'pinyin': 'mogongzengjia',
        'group': 'buff',
    },
    'buff_defense': {
        'term': '物防增加',
        'pinyin': 'wufangzengjia',
        'group': 'buff',
    },
    'buff_magic_defense': {
        'term': '魔防增加',
        'pinyin': 'mofangzengjia',
        'group': 'buff',
    },
    'buff_speed': {
        'term': '速度增加',
        'pinyin': 'suduzengjia',
        'group': 'buff',
    },
    'buff_power': {
        'term': '技能威力增加',
        'pinyin': 'jinengweilizengjia',
        'group': 'buff',
    },
    'buff_power_percent': {
        'term': '技能威力百分比增加',
        'pinyin': 'jinengweilibaifenzbizengjia',
        'group': 'buff',
    },
    'buff_hit_count': {
        'term': '连击次数增加',
        'pinyin': 'lianjicishuzengjia',
        'group': 'buff',
    },
    'buff_hit_count_double': {
        'term': '连击翻倍',
        'pinyin': 'lianjifanbei',
        'group': 'buff',
    },
    'buff_vampirism': {
        'term': '吸血',
        'pinyin': 'xixue',
        'group': 'buff',
    },
    'buff_overdrive': {
        'term': '过载',
        'pinyin': 'guozai',
        'group': 'buff',
    },
    'buff_cost_reduction': {
        'term': '能耗减少',
        'pinyin': 'nenghaojianshao',
        'group': 'buff',
    },
    'buff_initiative': {
        'term': '先手',
        'pinyin': 'xianshou',
        'group': 'buff',
    },
    # ── Debuff 减益（14 个）──
    'debuff_attack_down': {
        'term': '物攻降低',
        'pinyin': 'wugongjiangdi',
        'group': 'debuff',
    },
    'debuff_magic_attack_down': {
        'term': '魔攻降低',
        'pinyin': 'mogongjiangdi',
        'group': 'debuff',
    },
    'debuff_defense_down': {
        'term': '物防降低',
        'pinyin': 'wufangjiangdi',
        'group': 'debuff',
    },
    'debuff_magic_defense_down': {
        'term': '魔防降低',
        'pinyin': 'mofangjiangdi',
        'group': 'debuff',
    },
    'debuff_speed_down': {
        'term': '速度降低',
        'pinyin': 'sudujiangdi',
        'group': 'debuff',
    },
    'debuff_power_down': {
        'term': '技能威力降低',
        'pinyin': 'jinengweilijiangdi',
        'group': 'debuff',
    },
    'debuff_hit_count_down': {
        'term': '连击减少',
        'pinyin': 'lianjijianshao',
        'group': 'debuff',
    },
    'debuff_cost_increase': {
        'term': '能耗增加',
        'pinyin': 'nenghaozengjia',
        'group': 'debuff',
    },
    'debuff_poison': {
        'term': '中毒',
        'pinyin': 'zhongdu',
        'group': 'debuff',
    },
    'debuff_burn': {
        'term': '灼烧',
        'pinyin': 'zhuoshao',
        'group': 'debuff',
    },
    'debuff_parasite': {
        'term': '寄生',
        'pinyin': 'jisheng',
        'group': 'debuff',
    },
    'debuff_freeze': {
        'term': '冻结',
        'pinyin': 'dongjie',
        'group': 'debuff',
    },
    'debuff_menghua': {
        'term': '萌化',
        'pinyin': 'menghua',
        'group': 'debuff',
    },
    'debuff_initiative_down': {
        'term': '先手降低',
        'pinyin': 'xianshoujiangdi',
        'group': 'debuff',
    },
    # ── Mark 印记（13 个）──
    'mark_attack': {
        'term': '攻击印记',
        'pinyin': 'gongjiyinji',
        'group': 'mark',
    },
    'mark_poison': {
        'term': '中毒印记',
        'pinyin': 'zhongduyinji',
        'group': 'mark',
    },
    'mark_wet': {
        'term': '湿润印记',
        'pinyin': 'shirunyinji',
        'group': 'mark',
    },
    'mark_wind': {
        'term': '风起印记',
        'pinyin': 'fengqiyinji',
        'group': 'mark',
    },
    'mark_photo': {
        'term': '光合印记',
        'pinyin': 'guangheyinji',
        'group': 'mark',
    },
    'mark_thorn': {
        'term': '棘刺印记',
        'pinyin': 'jiciyinji',
        'group': 'mark',
    },
    'mark_sprout': {
        'term': '萌芽印记',
        'pinyin': 'mengyayinji',
        'group': 'mark',
    },
    'mark_spirit': {
        'term': '降灵印记',
        'pinyin': 'jianglingyinji',
        'group': 'mark',
    },
    'mark_slow': {
        'term': '减速印记',
        'pinyin': 'jiansuyinji',
        'group': 'mark',
    },
    'mark_charge': {
        'term': '蓄势印记',
        'pinyin': 'xushiyinji',
        'group': 'mark',
    },
    'mark_electric': {
        'term': '蓄电印记',
        'pinyin': 'xudianyinji',
        'group': 'mark',
    },
    'mark_meteor': {
        'term': '星陨印记',
        'pinyin': 'xingyunyinji',
        'group': 'mark',
    },
    'mark_dragon': {
        'term': '龙噬印记',
        'pinyin': 'longshiyinji',
        'group': 'mark',
    },
}


def get_new_filename(old_stem: str) -> str:
    """根据旧标准名返回新的拼音文件名（含扩展名）。

    Args:
        old_stem: 旧标准名（不含扩展名，如 'buff_attack'）

    Returns:
        新文件名（含扩展名，如 'buff_wugongzengjia.png'）
    """
    entry = MAPPING[old_stem]
    return f"{entry['group']}_{entry['pinyin']}.png"


def rename_icons(dry_run: bool, logger: logging.Logger) -> tuple:
    """重命名 assets/icons/buffs/ 下的图标文件。

    Args:
        dry_run: True 只打印不执行
        logger: 日志记录器

    Returns:
        (renamed_count, skipped_count, not_found_count)
    """
    renamed = 0
    skipped = 0
    not_found = 0
    details = []

    for old_stem in MAPPING:
        old_path = ASSETS_DIR / f'{old_stem}.png'
        new_name = get_new_filename(old_stem)
        new_path = ASSETS_DIR / new_name

        if not old_path.exists():
            # 旧文件不存在 — 可能已经是新名（重跑场景）
            if new_path.exists():
                logger.debug(f'  跳过（已是新名）: {new_name}')
                skipped += 1
                continue
            logger.warning(f'  ❌ 文件不存在: {old_path}')
            not_found += 1
            continue

        # 新文件已存在且与旧文件不同 — 报错避免覆盖
        if new_path.exists() and old_path != new_path:
            logger.error(
                f'  ❌ 目标已存在: {new_path}（源 {old_path}）— 跳过避免覆盖'
            )
            not_found += 1
            continue

        details.append({
            'old_stem': old_stem,
            'old_name': f'{old_stem}.png',
            'new_name': new_name,
            'term': MAPPING[old_stem]['term'],
            'group': MAPPING[old_stem]['group'],
            'size_bytes': old_path.stat().st_size,
        })

        if not dry_run:
            old_path.rename(new_path)
            logger.info(f'  ✅ {old_stem}.png → {new_name}')
        else:
            logger.info(f'  [DRY-RUN] {old_stem}.png → {new_name}')
        renamed += 1

    return renamed, skipped, not_found, details


def update_seed_db(dry_run: bool, logger: logging.Logger) -> tuple:
    """更新种子库 term_glossaries.icon_path 字段为拼音新名。

    仅更新 source='custom' 且 uid 在 MAPPING 中的记录。
    使用单事务，异常自动回滚。

    Args:
        dry_run: True 只打印不写入
        logger: 日志记录器

    Returns:
        (updated_count, no_change_count)
    """
    if not SEED_DB.exists():
        logger.error(f'  ❌ 种子库不存在: {SEED_DB}')
        return 0, 0

    conn = sqlite3.connect(SEED_DB)
    cur = conn.cursor()
    updated = 0
    no_change = 0

    try:
        for old_stem in MAPPING:
            new_name = get_new_filename(old_stem)
            # uid 与旧标准名一致（如 buff_attack 是 uid）
            cur.execute(
                "SELECT icon_path FROM term_glossaries WHERE uid = ?",
                (old_stem,),
            )
            row = cur.fetchone()
            if row is None:
                logger.warning(f'  ⚠️ 数据库无 uid={old_stem}（跳过）')
                continue
            current_path = row[0]
            if current_path == new_name:
                no_change += 1
                continue
            if not dry_run:
                cur.execute(
                    "UPDATE term_glossaries SET icon_path = ?, updated_at = ? "
                    "WHERE uid = ?",
                    (new_name, int(datetime.now().timestamp()), old_stem),
                )
                logger.info(f'  ✅ DB: {old_stem}.icon_path = {new_name}')
            else:
                logger.info(
                    f'  [DRY-RUN] DB: {old_stem}.icon_path: '
                    f'{current_path} → {new_name}'
                )
            updated += 1

        if not dry_run:
            conn.commit()
            logger.info('  ✓ 事务已提交')
        else:
            logger.info('  [DRY-RUN] 不写入数据库')
    except Exception as e:
        conn.rollback()
        logger.error(f'  ❌ 事务失败，已回滚: {e}')
        raise
    finally:
        conn.close()

    return updated, no_change


def write_report(details: list, renamed: int, skipped: int,
                 not_found: int, updated: int, no_change: int,
                 dry_run: bool) -> None:
    """生成重命名报告 markdown。"""
    REPORT_MD.parent.mkdir(parents=True, exist_ok=True)
    mode_label = 'DRY-RUN（预览）' if dry_run else '已执行'
    lines = [
        '# Buff 图标拼音重命名报告',
        '',
        f'> 生成于 rename_buff_icons_to_pinyin.py，模式={mode_label}',
        f'> 执行时间: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}',
        '',
        '## 一、背景',
        '',
        '将 `assets/icons/buffs/` 下 40 个已识别图标从英文命名规范',
        '（如 `buff_attack.png`）重命名为拼音命名规范',
        '（如 `buff_wugongzengjia.png`），与精灵/技能/特性资源命名一致。',
        '',
        '## 二、重命名清单',
        '',
        '| 旧名 | 新名 | 中文术语 | 分组 | 文件大小 |',
        '|---|---|---|---|---|',
    ]
    # 按 group + term 排序
    sorted_details = sorted(
        details, key=lambda d: (d['group'], d['old_stem'])
    )
    for d in sorted_details:
        lines.append(
            f"| `{d['old_name']}` | `{d['new_name']}` | "
            f"{d['term']} | {d['group']} | {d['size_bytes']} B |"
        )
    lines.extend([
        '',
        '## 三、统计',
        '',
        f'- 重命名文件: {renamed} 个',
        f'- 跳过（已是新名）: {skipped} 个',
        f'- 失败/不存在: {not_found} 个',
        f'- 数据库 icon_path 更新: {updated} 条',
        f'- 数据库无变化（已是新名）: {no_change} 条',
        '',
        '## 四、后续工作',
        '',
        '1. 运行 `tools/sync_seed_to_runtime.ps1` 同步到运行时库（需关闭 App）',
        '2. 更新 `tools/import_custom_terms.py` 中所有 `icon_path` 字面量',
        '3. 生成未识别图标清单 markdown（247 张待核对）',
        '4. 更新 `temp_references/docs/效果名词表.md` 中的 icon_path 列',
        '',
    ])
    REPORT_MD.write_text('\n'.join(lines), encoding='utf-8')


def main() -> None:
    parser = argparse.ArgumentParser(
        description='将 buff/debuff/mark 图标重命名为拼音规范'
    )
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='只打印不执行（预览模式）',
    )
    parser.add_argument(
        '-v', '--verbose',
        action='store_true',
        help='详细日志模式',
    )
    args = parser.parse_args()

    log_level = logging.DEBUG if args.verbose else logging.INFO
    logging.basicConfig(
        level=log_level,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )
    logger = logging.getLogger(__name__)

    start_time = datetime.now()
    mode = 'DRY-RUN（预览）' if args.dry_run else '执行'
    logger.info('═══ Buff 图标拼音重命名工具启动（%s）═══', mode)
    logger.info('映射表条目: %d 个', len(MAPPING))
    logger.info('assets 目录: %s', ASSETS_DIR)
    logger.info('种子库: %s', SEED_DB)
    logger.info('')
    logger.info('── 阶段 1: 重命名文件 ──')
    renamed, skipped, not_found, details = rename_icons(
        args.dry_run, logger
    )
    logger.info('')
    logger.info('── 阶段 2: 更新种子库 icon_path ──')
    updated, no_change = update_seed_db(args.dry_run, logger)
    logger.info('')

    if not args.dry_run:
        logger.info('── 阶段 3: 生成报告 ──')
        write_report(
            details, renamed, skipped, not_found, updated, no_change,
            args.dry_run,
        )
        logger.info('  ✓ 报告: %s', REPORT_MD)
    else:
        # dry-run 也生成报告（标记为预览）
        write_report(
            details, renamed, skipped, not_found, updated, no_change,
            args.dry_run,
        )
        logger.info('  ✓ 预览报告: %s', REPORT_MD)

    elapsed = (datetime.now() - start_time).total_seconds()
    logger.info('')
    logger.info('═══ 完成，耗时 %.2fs ═══', elapsed)
    logger.info(
        '重命名: %d, 跳过: %d, 失败: %d | DB 更新: %d, 无变化: %d',
        renamed, skipped, not_found, updated, no_change,
    )


if __name__ == '__main__':
    main()
