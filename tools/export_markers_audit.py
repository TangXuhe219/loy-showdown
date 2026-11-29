"""导出所有含术语标记的描述与标注核对清单（Markdown 格式）。

输出文件：temp_references/docs/名词标记核对清单.md

格式说明：
- 按表分组（traits / skills / trait_effects）
- 每个实体一节，展示：实体名、uid、描述全文（代码块）、标记详情表
- 标记详情表列：序号 / desc_id / 名词文本 / 术语 uid / 术语 term / 展示分组 / 是否匹配
- 末尾输出统计汇总

用法：
    py tools/export_markers_audit.py
"""
import re
import sqlite3
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB = PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite'
OUTPUT = PROJECT_ROOT / 'temp_references' / 'docs' / '名词标记核对清单.md'

# 匹配 <desc_id=xxx>名词</> 或 <term_uid=xxx>名词</> 标记
MARKER_PATTERN = re.compile(
    r'<(?:desc_id=(\d+)|term_uid=([^>]+))>([^<]+)</>'
)


def extract_markers(text: str) -> list[dict]:
    """提取文本中所有术语标记，返回标记详情列表。"""
    if not text:
        return []
    markers = []
    for m in MARKER_PATTERN.finditer(text):
        markers.append({
            'desc_id': int(m.group(1)) if m.group(1) else None,
            'uid': m.group(2),
            'term_text': m.group(3),
            'start': m.start(),
            'end': m.end(),
        })
    return markers


def load_term_maps(cur: sqlite3.Cursor) -> tuple[dict, dict]:
    """加载术语索引：desc_id → term, uid → term。"""
    cur.execute(
        "SELECT uid, term, official_desc_id, display_group, source "
        "FROM term_glossaries"
    )
    desc_id_map = {}
    uid_map = {}
    for row in cur.fetchall():
        uid, term, desc_id, group, source = row
        if desc_id is not None:
            desc_id_map[desc_id] = {
                'uid': uid, 'term': term, 'group': group, 'source': source,
            }
        uid_map[uid] = {
            'term': term, 'desc_id': desc_id, 'group': group, 'source': source,
        }
    return desc_id_map, uid_map


def render_marker_table(markers: list[dict], desc_id_map: dict, uid_map: dict) -> str:
    """渲染标记详情表。"""
    if not markers:
        return '  _（无标记）_\n'

    lines = [
        '| # | 标记类型 | ID | 名词文本 | 术语 uid | 术语 term | 分组 | 来源 | 匹配 |',
        '|---|---|---|---|---|---|---|---|---|',
    ]
    for i, m in enumerate(markers, 1):
        if m['desc_id'] is not None:
            marker_type = 'desc_id'
            marker_id = str(m['desc_id'])
            term_data = desc_id_map.get(m['desc_id'])
        else:
            marker_type = 'term_uid'
            marker_id = m['uid']
            term_data = uid_map.get(m['uid'])

        if term_data:
            term_uid = term_data['uid'] if marker_type == 'desc_id' else m['uid']
            term_name = term_data['term']
            group = term_data['group'] or '-'
            source = term_data['source']
            match = '✅'
        else:
            term_uid = '-'
            term_name = '-'
            group = '-'
            source = '-'
            match = '❌ 未匹配'

        lines.append(
            f'| {i} | `{marker_type}` | `{marker_id}` | {m["term_text"]} | '
            f'`{term_uid}` | {term_name} | {group} | {source} | {match} |'
        )
    return '\n'.join(lines) + '\n'


def export_section(
    cur: sqlite3.Cursor,
    table_name: str,
    id_col: str,
    name_cols: list[str],
    desc_col: str,
    desc_id_map: dict,
    uid_map: dict,
) -> tuple[str, int, int, int]:
    """导出一个表的标记核对清单。返回 (markdown, 实体数, 标记总数, 未匹配数)。"""
    name_expr = " || ' / ' || ".join(
        f"COALESCE(NULLIF({c}, ''), '-')" for c in name_cols
    )

    # 查询所有含标记的实体
    cur.execute(
        f"SELECT {id_col}, {name_expr} AS name, {desc_col} AS desc "
        f"FROM {table_name} "
        f"WHERE {desc_col} LIKE '%<desc_id=_%>%' "
        f"   OR {desc_col} LIKE '%<term_uid=%>%' "
        f"ORDER BY name"
    )
    rows = cur.fetchall()

    lines = [f'\n## {table_name} 表（{len(rows)} 条含标记）\n']
    total_markers = 0
    unmatched = 0

    for idx, row in enumerate(rows, 1):
        entity_id = row[0]
        name = row[1] or '(无名)'
        desc = row[2] or ''

        markers = extract_markers(desc)
        total_markers += len(markers)
        unmatched_count = sum(
            1 for m in markers
            if (m['desc_id'] is not None and m['desc_id'] not in desc_id_map)
            or (m['uid'] is not None and m['uid'] not in uid_map)
        )
        unmatched += unmatched_count

        # 标记摘要
        v51_count = sum(
            1 for m in markers
            if m['desc_id'] is not None and 9001 <= m['desc_id'] <= 9027
        )
        summary = f'共 {len(markers)} 个标记'
        if v51_count:
            summary += f'（其中 v51 custom: {v51_count}）'
        if unmatched_count:
            summary += f' ⚠️ {unmatched_count} 个未匹配'

        lines.append(f'### {idx}. {name}')
        lines.append(f'- **{id_col}**: `{entity_id}`')
        lines.append(f'- **标记摘要**: {summary}')
        lines.append(f'- **描述全文**:')
        lines.append(f'  ```text')
        lines.append(f'  {desc}')
        lines.append(f'  ```')
        lines.append(f'- **标记详情**:')
        lines.append('')
        lines.append(render_marker_table(markers, desc_id_map, uid_map))
        lines.append('---')

    return '\n'.join(lines), len(rows), total_markers, unmatched


def main():
    if not DB.exists():
        print(f'❌ DB 不存在: {DB}')
        return

    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    desc_id_map, uid_map = load_term_maps(cur)
    print(f'预加载 {len(desc_id_map)} 条 desc_id 索引, {len(uid_map)} 条 uid 索引')

    # 表头
    md = [
        '# 名词标记核对清单',
        '',
        '> 本文档由 `tools/export_markers_audit.py` 自动生成，列出所有含术语标记的描述文本，便于人工核对。',
        f'> 数据源: `{DB.name}`',
        f'> 生成时间: {Path(DB).stat().st_mtime}',
        '',
        '## 索引说明',
        '',
        '- **标记类型**: `desc_id`（按 officialDescId 查找） / `term_uid`（按 uid 查找，向后兼容）',
        '- **ID**: 标记中的 ID 值',
        '- **名词文本**: 标记包裹的文本',
        '- **术语 uid / term**: 数据库 `term_glossaries` 表中对应记录',
        '- **分组**: `display_group` 字段（mark/buff/debuff/weather/other）',
        '- **来源**: `source` 字段（official/custom）',
        '- **匹配**: ✅ 找到对应记录 / ❌ 未匹配（数据未导入或标记错误）',
        '',
        '---',
    ]

    sections = [
        ('traits', 'trait_uid', ['trait_name'], 'description'),
        ('skills', 'skill_uid', ['name'], 'description'),
        ('trait_effects', 'id', ['effect_label', 'trait_uid'], 'effect_text'),
    ]

    summary_stats = []
    for table_name, id_col, name_cols, desc_col in sections:
        section_md, entity_count, marker_count, unmatched = export_section(
            cur, table_name, id_col, name_cols, desc_col,
            desc_id_map, uid_map,
        )
        md.append(section_md)
        summary_stats.append({
            'table': table_name,
            'entity_count': entity_count,
            'marker_count': marker_count,
            'unmatched': unmatched,
        })
        print(f'  {table_name}: {entity_count} 实体, {marker_count} 标记, {unmatched} 未匹配')

    # 汇总
    md.append('\n## 汇总统计\n')
    md.append('| 表名 | 含标记实体数 | 标记总数 | 未匹配数 |')
    md.append('|---|---|---|---|')
    total_entities = 0
    total_markers = 0
    total_unmatched = 0
    for s in summary_stats:
        md.append(
            f'| {s["table"]} | {s["entity_count"]} | {s["marker_count"]} | {s["unmatched"]} |'
        )
        total_entities += s['entity_count']
        total_markers += s['marker_count']
        total_unmatched += s['unmatched']
    md.append(f'| **合计** | **{total_entities}** | **{total_markers}** | **{total_unmatched}** |')

    # 按术语统计引用次数
    md.append('\n## 术语引用次数统计\n')
    md.append('| 术语 uid | 术语 term | 来源 | 引用次数 | 引用实体 |')
    md.append('|---|---|---|---|---|')

    # 重新扫描统计每个术语被引用的次数
    term_refs = {}  # uid → {'count': N, 'entities': set()}
    for table_name, id_col, name_cols, desc_col in sections:
        name_expr = " || ' / ' || ".join(
            f"COALESCE(NULLIF({c}, ''), '-')" for c in name_cols
        )
        cur.execute(
            f"SELECT {name_expr} AS name, {desc_col} AS desc "
            f"FROM {table_name} "
            f"WHERE {desc_col} LIKE '%<desc_id=_%>%' "
            f"   OR {desc_col} LIKE '%<term_uid=%>%'"
        )
        for row in cur.fetchall():
            name = row[0] or '(无名)'
            desc = row[1] or ''
            for m in MARKER_PATTERN.finditer(desc):
                if m.group(1):
                    desc_id = int(m.group(1))
                    term_data = desc_id_map.get(desc_id)
                    if term_data:
                        uid = term_data['uid']
                    else:
                        continue
                else:
                    uid = m.group(2)
                    if uid not in uid_map:
                        continue
                if uid not in term_refs:
                    term_refs[uid] = {'count': 0, 'entities': set()}
                term_refs[uid]['count'] += 1
                term_refs[uid]['entities'].add(f'{table_name}:{name}')

    # 按引用次数降序
    sorted_refs = sorted(
        term_refs.items(),
        key=lambda x: (-x[1]['count'], x[0])
    )
    for uid, info in sorted_refs:
        term_data = uid_map.get(uid, {})
        term_name = term_data.get('term', '-')
        source = term_data.get('source', '-')
        entities_str = '<br>'.join(sorted(list(info['entities'])[:5]))
        if len(info['entities']) > 5:
            entities_str += f'<br>... 等共 {len(info["entities"])} 个实体'
        md.append(f'| `{uid}` | {term_name} | {source} | {info["count"]} | {entities_str} |')

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text('\n'.join(md), encoding='utf-8')
    print(f'\n✅ 已生成核对清单: {OUTPUT}')
    print(f'   总计 {total_entities} 实体, {total_markers} 标记, {total_unmatched} 未匹配')

    conn.close()


if __name__ == '__main__':
    main()
