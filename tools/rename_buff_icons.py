"""根据用户确认的清单，批量重命名图标并移动到 assets/icons/buffs/。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

analyze_buff_icons.py 生成 suggested_matches.csv 后，用户在对话中告诉 AI
每个标准名对应的 grid 位置。AI 把确认结果写入 confirmed_matches.json，
然后运行本脚本批量重命名 + 移动到 assets/icons/buffs/。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
输入：confirmed_matches.json
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

格式：
{
  "buff_attack": "r0_c17",
  "buff_defense": "r0_c8",
  "debuff_poison": "r10_c2",
  "_skipped": ["electric_induction", "dark_surge"],  // 走兜底的术语
  "_new_terms": {                                      // 用户发现的新术语
    "r5_c3": {"term": "新印记名", "group": "mark"}
  }
}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
输出
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

- assets/icons/buffs/{standard_name}.png  — 重命名后的图标
- temp_references/icon_identification/rename_report.md  — 重命名报告
- temp_references/icon_identification/extras/  — 新术语图标暂存

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    py tools/rename_buff_icons.py                          # 默认读 confirmed_matches.json
    py tools/rename_buff_icons.py --input my_matches.json  # 指定其他输入
    py tools/rename_buff_icons.py --dry-run                # 只预览不执行
"""
import argparse
import json
import logging
import shutil
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'raw'
EXTRAS_DIR = PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'extras'
ASSETS_DIR = PROJECT_ROOT / 'assets' / 'icons' / 'buffs'
CONFIRMED_JSON = PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'confirmed_matches.json'
REPORT_MD = PROJECT_ROOT / 'temp_references' / 'icon_identification' / 'rename_report.md'


def find_grid_png(position: str) -> Path | None:
    """根据位置 r{row}_c{col} 找到对应的 _grid_r{row}_c{col}.png 文件。"""
    # position 格式 r0_c5
    parts = position.split('_')
    if len(parts) != 2:
        return None
    r_str, c_str = parts
    filename = f'_grid_{r_str}_{c_str}.png'
    path = RAW_DIR / filename
    return path if path.exists() else None


def main() -> None:
    parser = argparse.ArgumentParser(
        description='根据 confirmed_matches.json 批量重命名图标'
    )
    parser.add_argument(
        '--input',
        type=Path,
        default=CONFIRMED_JSON,
        help=f'确认清单 JSON 文件路径（默认 {CONFIRMED_JSON}）',
    )
    parser.add_argument(
        '--dry-run',
        action='store_true',
        help='只预览不实际复制',
    )
    parser.add_argument(
        '-v', '--verbose',
        action='store_true',
        help='详细日志',
    )
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format='%(asctime)s [%(levelname)s] %(message)s',
        datefmt='%Y-%m-%d %H:%M:%S',
    )

    if not args.input.exists():
        logging.error(f'确认清单不存在: {args.input}')
        logging.error('请先在对话中告诉 AI 核对结果，AI 会生成 confirmed_matches.json')
        return

    data = json.loads(args.input.read_text(encoding='utf-8'))
    logging.info(f'加载确认清单: {args.input}')

    # 分离标准映射、跳过项、新术语
    skipped: list[str] = data.pop('_skipped', [])
    new_terms: dict[str, dict] = data.pop('_new_terms', {})
    standard_mapping: dict[str, str] = data  # 剩余的都是 standard_name → position

    logging.info(
        f'清单内容: {len(standard_mapping)} 个标准名, '
        f'{len(skipped)} 个跳过, {len(new_terms)} 个新术语'
    )

    if not args.dry_run:
        ASSETS_DIR.mkdir(parents=True, exist_ok=True)
        EXTRAS_DIR.mkdir(parents=True, exist_ok=True)

    report_lines = [
        '# 图标重命名报告',
        '',
        f'> 生成于 rename_buff_icons.py，dry-run={args.dry_run}',
        f'> 确认清单: {args.input}',
        '',
        '## 一、已重命名的标准图标',
        '',
        '| 标准名 | 源位置 | 源文件 | 目标文件 | 状态 |',
        '|---|---|---|---|---|',
    ]

    success_count = 0
    fail_count = 0

    # ── 处理标准名映射 ──
    for std_name, position in standard_mapping.items():
        src_path = find_grid_png(position)
        if src_path is None:
            logging.warning(f'[{std_name}] 找不到源文件: {position}')
            report_lines.append(f'| `{std_name}` | `{position}` | — | — | ❌ 源文件不存在 |')
            fail_count += 1
            continue

        dst_path = ASSETS_DIR / f'{std_name}.png'
        if not args.dry_run:
            shutil.copy2(src_path, dst_path)

        logging.info(f'[{std_name}] {src_path.name} → {dst_path.name}')
        report_lines.append(
            f'| `{std_name}` | `{position}` | {src_path.name} | {dst_path.name} | ✅ |'
        )
        success_count += 1

    # ── 处理跳过项（走兜底）──
    report_lines.append('')
    report_lines.append('## 二、跳过项（走 BuffIcon 兜底逻辑）')
    report_lines.append('')
    if skipped:
        report_lines.append('| 标准名 | 原因 |')
        report_lines.append('|---|---|')
        for s in skipped:
            report_lines.append(f'| `{s}` | 用户确认无对应图标 |')
    else:
        report_lines.append('（无）')
    report_lines.append('')

    # ── 处理新术语 ──
    report_lines.append('## 三、发现的新术语（不在 38 标准名内）')
    report_lines.append('')
    if new_terms:
        report_lines.append('| 源位置 | 术语名 | 分组 | 目标文件 | 状态 |')
        report_lines.append('|---|---|---|---|---|')
        for pos, info in new_terms.items():
            src_path = find_grid_png(pos)
            if src_path is None:
                report_lines.append(f'| `{pos}` | {info.get("term", "?")} | {info.get("group", "?")} | — | ❌ 源文件不存在 |')
                continue
            # 新术语暂存到 extras/，命名格式 new_{group}_{term}.png
            safe_term = info.get('term', 'unknown').replace('/', '_').replace(' ', '_')
            dst_path = EXTRAS_DIR / f'new_{info.get("group", "unknown")}_{safe_term}.png'
            if not args.dry_run:
                shutil.copy2(src_path, dst_path)
            report_lines.append(
                f'| `{pos}` | {info.get("term", "?")} | {info.get("group", "?")} | {dst_path.name} | ✅ 暂存到 extras/ |'
            )
    else:
        report_lines.append('（无）')
    report_lines.append('')

    # ── 摘要 ──
    report_lines.append('## 四、摘要')
    report_lines.append('')
    report_lines.append(f'- 成功重命名: {success_count} 个')
    report_lines.append(f'- 失败: {fail_count} 个')
    report_lines.append(f'- 跳过（走兜底）: {len(skipped)} 个')
    report_lines.append(f'- 新术语: {len(new_terms)} 个（暂存到 extras/）')
    report_lines.append(f'- 剩余未识别: {247 - success_count - len(new_terms)} 个（保留在 raw/）')
    report_lines.append('')

    REPORT_MD.write_text('\n'.join(report_lines), encoding='utf-8')

    logging.info('═' * 60)
    logging.info(f'重命名完成: 成功 {success_count}, 失败 {fail_count}, 跳过 {len(skipped)}, 新术语 {len(new_terms)}')
    if not args.dry_run:
        logging.info(f'图标已复制到: {ASSETS_DIR}')
    logging.info(f'报告已写入: {REPORT_MD}')

    # 提示后续步骤
    if success_count > 0 and not args.dry_run:
        logging.info('═' * 60)
        logging.info('后续步骤：')
        logging.info('1. 检查 assets/icons/buffs/ 下的图标是否正确')
        logging.info('2. 运行 flutter run 打开"查询 → 效果名词"页面验证 UI')
        logging.info('3. 在 pubspec.yaml 中确认 assets/icons/buffs/ 已注册')
        logging.info('4. 更新 效果名词表.md §6.3 标注"图标已识别并接入 UI"')


if __name__ == '__main__':
    main()
