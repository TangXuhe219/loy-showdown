"""生成未识别图标清单 markdown，供用户人工核对。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
功能
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

读取 confirmed_matches.json（已识别位置集合），扫描
temp_references/icon_identification/raw/ 下所有 _grid_r{R}_c{C}.png，
过滤出未识别的图标，按行号分组生成 markdown 清单。

输出布局：每行一个 section，使用 HTML <table> 紧凑布局，
每行 8 个图标，每个 TD 包含：
- 图标缩略图（48×48）
- 网格位置标签（r{R}_c{C}）
- 可填写的 term / group / icon_id 字段

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
填写说明（输出文档头部）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

用户在 term 字段填写中文术语名后，将对应条目按以下格式加入
confirmed_matches.json：

  "新标准名": "r{R}_c{C}",            // 已有标准名的情况
  "_new_terms": {
    "r{R}_c{C": {                       // 新术语情况
      "term": "中文术语",
      "group": "buff|debuff|mark|weather|other",
      "icon_id": "BUFF_CONF icon_id（可选）",
      "note": "备注（可选）"
    }
  }

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
用法
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

    py tools/generate_unrecognized_icons_md.py
"""
import json
import re
from collections import defaultdict
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ICON_DIR = PROJECT_ROOT / 'temp_references' / 'icon_identification'
RAW_DIR = ICON_DIR / 'raw'
CONFIRMED_JSON = ICON_DIR / 'confirmed_matches.json'
OUTPUT_MD = ICON_DIR / 'unrecognized_icons.md'

# 每行显示多少个图标（HTML table 列数）
COLS_PER_ROW = 8

# 已识别位置集合的构建
def load_identified_positions() -> set[str]:
    """从 confirmed_matches.json 加载已识别的位置集合。

    Returns:
        已识别位置字符串集合（如 {'r0_c17', 'r1_c3', ...}）
    """
    if not CONFIRMED_JSON.exists():
        return set()

    data = json.loads(CONFIRMED_JSON.read_text(encoding='utf-8'))
    positions = set()

    # 1. 标准 mapping：{标准名: "r{R}_c{C}"}
    for key, value in data.items():
        if key.startswith('_'):
            continue
        if isinstance(value, str):
            positions.add(value)

    # 2. _skipped 项：用户已确认无对应图标的标准名（不在 raw 中）
    # 这些不影响未识别清单（只是标记某些标准名无图标）

    # 3. _new_terms：用户已识别的新术语位置
    new_terms = data.get('_new_terms', {})
    for pos in new_terms.keys():
        positions.add(pos)

    return positions


def scan_raw_icons() -> dict[int, list[int]]:
    """扫描 raw 目录，按行号分组返回列号列表。

    Returns:
        dict: {行号: [列号1, 列号2, ...]}
    """
    pattern = re.compile(r'_grid_r(\d+)_c(\d+)\.png')
    rows: dict[int, list[int]] = defaultdict(list)

    for f in RAW_DIR.iterdir():
        m = pattern.match(f.name)
        if not m:
            continue
        r = int(m.group(1))
        c = int(m.group(2))
        rows[r].append(c)

    # 排序每行的列号
    for r in rows:
        rows[r].sort()

    return rows


def build_html_table(row: int, cols: list[int], identified: set[str]) -> str:
    """为单行构建 HTML table 字符串。

    Args:
        row: 行号
        cols: 该行的列号列表
        identified: 已识别位置集合

    Returns:
        HTML table 字符串
    """
    # 过滤出未识别的列
    unidentified_cols = [
        c for c in cols if f'r{row}_c{c}' not in identified
    ]
    if not unidentified_cols:
        return ''

    lines = ['<table>']
    # 每 COLS_PER_ROW 个图标一行
    for i in range(0, len(unidentified_cols), COLS_PER_ROW):
        chunk = unidentified_cols[i:i + COLS_PER_ROW]
        lines.append('  <tr>')
        for c in chunk:
            pos = f'r{row}_c{c}'
            img_path = f'raw/_grid_r{row}_c{c}.png'
            lines.append('    <td align="center" valign="top">')
            lines.append(
                f'      <img src="{img_path}" width="48" height="48">'
            )
            lines.append(f'      <br><code>{pos}</code>')
            lines.append('      <br><sub>term:</sub>')
            lines.append('      <br><sub>group:</sub>')
            lines.append('      <br><sub>icon_id:</sub>')
            lines.append('    </td>')
        lines.append('  </tr>')
    lines.append('</table>')
    return '\n'.join(lines)


def main():
    if not RAW_DIR.exists():
        print(f'[ERROR] raw 目录不存在: {RAW_DIR}')
        return

    identified = load_identified_positions()
    print(f'已识别位置: {len(identified)} 个')

    rows = scan_raw_icons()
    total = sum(len(cols) for cols in rows.values())
    print(f'raw 目录总图标: {total} 个')

    unidentified_count = 0
    sections = []

    # 文档头部
    sections.extend([
        '# 未识别图标核对清单',
        '',
        f'> 生成于 generate_unrecognized_icons_md.py',
        f'> 生成时间: {datetime.now().strftime("%Y-%m-%d %H:%M:%S")}',
        f'> 已识别: {len(identified)} 个 | 未识别: {total - len(identified)} 个 | 总计: {total} 个',
        '',
        '## 一、填写说明',
        '',
        '在每个图标的 `term` 下方填写中文术语名后，按以下方式更新',
        f'[confirmed_matches.json](./confirmed_matches.json)：',
        '',
        '```json',
        '{',
        '  // 情况 A：图标对应已有标准名（如 buff_attack）',
        '  "buff_attack": "r0_c17",',
        '',
        '  // 情况 B：图标是新术语（不在 38 标准名内）',
        '  "_new_terms": {',
        '    "r5_c3": {',
        '      "term": "新术语名",',
        '      "group": "buff|debuff|mark|weather|other",',
        '      "icon_id": "BUFF_CONF icon_id（可选）",',
        '      "note": "备注（可选）"',
        '    }',
        '  }',
        '}',
        '```',
        '',
        '**分组规则**：',
        '',
        '| 分组 | 含义 | 示例 |',
        '|---|---|---|',
        '| `buff` | 增益（绿色边框/向上箭头等） | 物攻增加、速度增加 |',
        '| `debuff` | 减益（红色边框/向下箭头等） | 中毒、灼烧、物攻降低 |',
        '| `mark` | 印记（方形带"印"字样或常驻图标） | 攻击印记、湿润印记 |',
        '| `weather` | 天气（场景类图标） | 雷鸣、雨天 |',
        '| `other` | 其他机制（不属于上述分类） | 选择、连击数 |',
        '',
        '**填写后操作**：',
        '',
        '1. 把新条目追加到 `confirmed_matches.json`',
        '2. 运行 `py tools/rename_buff_icons.py` 重命名新识别的图标',
        '3. 运行 `py tools/import_custom_terms.py` 更新数据库',
        '4. 运行 `py tools/sync_seed_to_runtime.ps1` 同步到运行时库',
        '',
        '## 二、未识别图标清单',
        '',
        '> 按行号分组，每行最多 8 个图标。已识别的位置已自动过滤。',
        '',
    ])

    # 按行号顺序生成 section
    for r in sorted(rows.keys()):
        cols = rows[r]
        unidentified_cols = [
            c for c in cols if f'r{r}_c{c}' not in identified
        ]
        if not unidentified_cols:
            continue

        unidentified_count += len(unidentified_cols)
        sections.append(f'### r{r} 行（{len(unidentified_cols)} 个未识别）')
        sections.append('')
        sections.append(build_html_table(r, cols, identified))
        sections.append('')
        sections.append('---')
        sections.append('')

    # 文档尾部
    sections.extend([
        '## 三、统计',
        '',
        f'- 已识别位置: {len(identified)} 个',
        f'- 未识别位置: {unidentified_count} 个',
        f'- 总图标数: {total} 个',
        f'- 已识别率: {len(identified) / total * 100:.1f}%',
        '',
        '## 四、参考资源',
        '',
        '- 大图概览：[_contact_sheet.png](./_contact_sheet.png)',
        '- 已识别清单：[confirmed_matches.json](./confirmed_matches.json)',
        '- 重命名报告：[rename_report.md](./rename_report.md)',
        '- 拼音重命名报告：[rename_to_pinyin_report.md](./rename_to_pinyin_report.md)',
        '',
    ])

    OUTPUT_MD.write_text('\n'.join(sections), encoding='utf-8')
    print(f'\n✓ 生成清单: {OUTPUT_MD}')
    print(f'  未识别图标: {unidentified_count} 个')


if __name__ == '__main__':
    main()
