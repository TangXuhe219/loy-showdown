"""从 skills.csv 的 description 解析"N连击"并填充 max_hits 字段。

背景：
- skills 表的 max_hits 字段记录技能的基础连击数
- 引擎基础 getHitCount 返回 skill.maxHits ?? 1
- 已注册 SkillEffect 的连击技能（如埋伏+3、撕咬+2）也依赖 max_hits 作为基础值
- 当前 CSV 中所有连击技能的 max_hits 字段都是空的，需填充

解析规则：
- 正则 `(\\d+)连击(?!数)` 提取"N连击"中的数字
- 排除"连击数+N/-N/翻倍/+100%"等修饰语（"连击"后跟"数"的不匹配）
- 只提取第一个匹配（基础连击数），条件连击（如"改为3连击"）由 SkillEffect 处理

填充范围：
- 所有 max_hits 为空且 description 含基础"N连击"的技能
- 包括纯连击技能（仅需 max_hits）和已注册 SkillEffect 的连击技能（max_hits 作为基础值）

安全性：
- 默认 --dry-run 仅预览，不修改 CSV
- 需 --apply 才实际写回 skills.csv
- 保留 CSV 格式（utf-8-sig 编码，首行 schema 注释，第二行表头）

用法：
    python tools/fill_max_hits.py              # 预览
    python tools/fill_max_hits.py --apply      # 实际写回
"""
import argparse
import csv
import re
import shutil
from pathlib import Path

# ── 路径 ──
PROJECT_ROOT = Path(__file__).resolve().parent.parent
SKILLS_CSV = PROJECT_ROOT / 'tools' / 'csv_export' / 'skills.csv'

# 正则：匹配"N连击"但排除"连击数"
# - (\d+)连击 前面有数字
# - (?!数) 连击后面不是"数"（排除"连击数+N/-N/翻倍/+100%"）
# - 只取第一个匹配（基础连击数）
HIT_PATTERN = re.compile(r'(\d+)连击(?!数)')


def parse_base_hit_count(description: str) -> int | None:
    """从 description 提取基础连击数。

    Returns:
        连击数（int）；无匹配返回 None。
    """
    if not description:
        return None
    match = HIT_PATTERN.search(description)
    return int(match.group(1)) if match else None


def main():
    parser = argparse.ArgumentParser(description='填充 skills.csv 的 max_hits 字段')
    parser.add_argument('--apply', action='store_true',
                        help='实际写回 CSV（默认仅预览）')
    parser.add_argument('--csv', type=str, default=str(SKILLS_CSV),
                        help=f'skills.csv 路径（默认：{SKILLS_CSV}）')
    args = parser.parse_args()

    csv_path = Path(args.csv)
    if not csv_path.exists():
        raise SystemExit(f'找不到 CSV：{csv_path}')

    # 读取 CSV（保留首行 schema 注释）
    with csv_path.open('r', encoding='utf-8-sig', newline='') as f:
        first_line = f.readline()
        if not first_line.startswith('#'):
            # 不是注释，回到文件开头
            f.seek(0)
            first_line = None
        reader = csv.DictReader(f)
        fieldnames = reader.fieldnames
        rows = list(reader)

    if 'max_hits' not in fieldnames or 'description' not in fieldnames:
        raise SystemExit('CSV 缺少 max_hits 或 description 列')

    # 解析并收集需填充的行
    fill_list = []  # [(name, old_max_hits, new_max_hits, description)]
    for row in rows:
        name = row.get('name', '').strip()
        desc = (row.get('description') or '').strip()
        old_max_hits = (row.get('max_hits') or '').strip()

        # 已有 max_hits 值的跳过
        if old_max_hits:
            continue

        hit_count = parse_base_hit_count(desc)
        if hit_count is None:
            continue

        fill_list.append((name, old_max_hits, hit_count, desc))
        row['max_hits'] = str(hit_count)

    # 输出预览
    print(f'共解析出 {len(fill_list)} 个技能需填充 max_hits：\n')
    print(f'{"#":>3}  {"技能名":<10}  {"max_hits":>8}  {"description"}')
    print('-' * 80)
    for idx, (name, old, new, desc) in enumerate(fill_list, 1):
        desc_short = desc[:50] + ('...' if len(desc) > 50 else '')
        print(f'{idx:>3}  {name:<10}  {new:>8}  {desc_short}')

    print(f'\n共 {len(fill_list)} 个技能将被填充 max_hits 字段。')

    if not args.apply:
        print('\n[预览模式] 未实际修改 CSV。使用 --apply 写回。')
        return

    # 备份原 CSV
    backup_path = csv_path.with_suffix(f'.csv.bak')
    shutil.copy2(csv_path, backup_path)
    print(f'\n已备份原 CSV 到：{backup_path}')

    # 写回 CSV（utf-8-sig 编码，首行 schema 注释，第二行表头）
    with csv_path.open('w', encoding='utf-8-sig', newline='') as f:
        if first_line:
            f.write(first_line if first_line.endswith('\n') else first_line + '\n')
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    print(f'已写回 {len(rows)} 行到：{csv_path}')


if __name__ == '__main__':
    main()
