"""扫描 traits/skills/trait_effects 三张表的描述字段，统计标记现状并生成候选补齐清单。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
功能说明
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
本脚本为"描述字段名词标记补齐"任务的阶段1现状扫描工具。

扫描目标（用户确认 2026-07-26）：
  1. traits.description        — 特性描述
  2. skills.description        — 技能描述
  3. trait_effects.effect_text — 容器特性单条效果文本

输出内容：
  1. 现状统计（已标记 / 未标记 / 候选名词数量）
  2. 14 条 official_desc_id=NULL 的 custom 术语清单
  3. 现有 <term_uid=xxx> 标记清单（需迁移到 <desc_id=9001+>）
  4. 候选标记清单（描述中出现但未标记的名词，按表分组）

候选匹配规则：
  - 优先按 term_glossaries.term 精确匹配
  - 长名词优先（避免"中毒"覆盖"中毒印记"）
  - 已被标记包裹的名词不再匹配（避免重复包裹）
  - alias 也参与匹配（如"物攻+"匹配"物攻增加"）

用法：
    py tools/scan_description_terms.py [--db DB_PATH] [--output REPORT_PATH]

输出默认路径：temp_references/docs/名词标记补齐_扫描报告.md
"""
import argparse
import json
import os
import re
import sqlite3
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

# ══════════════════════════════════════════════════════════════
# 路径配置
# ══════════════════════════════════════════════════════════════
ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB = ROOT / '.dev_data' / 'loy_showdown.sqlite'
DEFAULT_REPORT = ROOT / 'temp_references' / 'docs' / '名词标记补齐_扫描报告.md'

# 标记正则（与 term_description_text.dart 的 _termPattern 一致）
# 匹配 <desc_id=xxx>名词</> 或 <term_uid=xxx>名词</>
MARKER_PATTERN = re.compile(r'<(?:desc_id=(\d+)|term_uid=([^>]+))>([^<]+)</>')


# ══════════════════════════════════════════════════════════════
# 数据加载
# ══════════════════════════════════════════════════════════════

def load_term_glossary(cur: sqlite3.Cursor) -> list[dict]:
    """加载全部名词表数据。

    返回字段：uid, term, description, source, official_desc_id, alias, display_group
    alias 字段在数据库中是 JSON 字符串或 NULL，反序列化为 list。
    """
    cur.execute('''
        SELECT uid, term, description, source, official_desc_id, alias,
               display_group
        FROM term_glossaries
        ORDER BY term
    ''')
    rows = cur.fetchall()
    terms = []
    for row in rows:
        uid, term, desc, source, desc_id, alias_json, dg = row
        try:
            alias = json.loads(alias_json) if alias_json else []
        except json.JSONDecodeError:
            alias = []
        terms.append({
            'uid': uid,
            'term': term,
            'description': desc,
            'source': source,
            'official_desc_id': desc_id,
            'alias': alias,
            'display_group': dg,
        })
    return terms


def build_match_index(terms: list[dict]) -> list[dict]:
    """构建候选名词匹配索引。

    返回按"长度降序"排序的匹配规则列表，长名词优先匹配。
    每条规则包含：
      - text: 待匹配文本（term 或 alias）
      - desc_id: 对应的 desc_id（official 或 NULL）
      - uid: 对应的 uid
      - source: 'official' / 'custom'
      - term: 对应的术语名
    """
    rules = []
    seen_texts = set()  # 去重（同一文本可能出现在多个 alias 中）

    for t in terms:
        # term 本身作为匹配文本
        if t['term'] and t['term'] not in seen_texts:
            rules.append({
                'text': t['term'],
                'desc_id': t['official_desc_id'],
                'uid': t['uid'],
                'source': t['source'],
                'term': t['term'],
            })
            seen_texts.add(t['term'])
        # alias 也作为匹配文本
        for al in t['alias']:
            if al and al not in seen_texts:
                rules.append({
                    'text': al,
                    'desc_id': t['official_desc_id'],
                    'uid': t['uid'],
                    'source': t['source'],
                    'term': t['term'],
                })
                seen_texts.add(al)

    # 长度降序：长名词优先（避免"中毒"先于"中毒印记"匹配）
    rules.sort(key=lambda r: len(r['text']), reverse=True)
    return rules


# ══════════════════════════════════════════════════════════════
# 描述扫描
# ══════════════════════════════════════════════════════════════

def find_existing_markers(text: str) -> list[dict]:
    """找出描述中已存在的 <desc_id=xxx>/<term_uid=xxx> 标记。

    返回每条标记的 {type, key, term_text, start, end} 信息。
    start/end 为标记在整个描述文本中的字符偏移区间（半开区间 [start, end)）。
    """
    markers = []
    for m in MARKER_PATTERN.finditer(text):
        desc_id = m.group(1)
        uid = m.group(2)
        term_text = m.group(3)
        markers.append({
            'type': 'desc_id' if desc_id else 'term_uid',
            'key': desc_id or uid,
            'term_text': term_text,
            'start': m.start(),
            'end': m.end(),
        })
    return markers


def find_candidate_marks(text: str, rules: list[dict]) -> list[dict]:
    """在描述原文本中找出未标记的候选名词。

    匹配策略（避免子串误匹配与重复包裹）：
      1. 先记录所有现有标记的覆盖区间 [marker_start, marker_end)
      2. 在原文本上按规则顺序（长名词优先）查找候选
      3. 候选区间若与任何标记区间重叠，跳过（避免在已标记的名词文本上重复包裹）
      4. 候选区间若与已确认的候选重叠，跳过（避免长短名词互相覆盖）
      5. 候选位置基于原文本偏移，便于后续写入脚本定位

    返回每条候选的 {term, desc_id, uid, source, original_start, original_end, context} 信息。
    """
    # 1. 记录现有标记的覆盖区间
    marker_ranges = [(m['start'], m['end']) for m in find_existing_markers(text)]

    # 2. 已匹配的字符区间（避免候选间重叠）
    occupied = [False] * len(text)
    candidates = []

    for rule in rules:
        needle = rule['text']
        if not needle:
            continue
        start = 0
        while True:
            idx = text.find(needle, start)
            if idx == -1:
                break
            end = idx + len(needle)

            # 检查候选区间是否位于某个标记内（标记内的名词文本不再作为候选）
            in_marker = any(
                ms <= idx < me or ms < end <= me or (idx <= ms and end >= me)
                for ms, me in marker_ranges
            )
            # 检查候选区间是否已被其他候选占用
            already_occupied = any(occupied[idx:end]) if end > idx else False

            if not in_marker and not already_occupied:
                # 上下文：原文本中候选前后 20 字符
                ctx_start = max(0, idx - 20)
                ctx_end = min(len(text), end + 20)
                context = text[ctx_start:ctx_end]
                candidates.append({
                    'term': rule['term'],
                    'desc_id': rule['desc_id'],
                    'uid': rule['uid'],
                    'source': rule['source'],
                    'original_start': idx,
                    'original_end': end,
                    'context': context,
                })
                # 标记区间已占用
                for i in range(idx, end):
                    occupied[i] = True
            start = end  # 移动到当前匹配末尾继续查找

    # 按位置排序
    candidates.sort(key=lambda c: c['original_start'])
    return candidates


def scan_table(cur: sqlite3.Cursor, table: str, fields: list[tuple[str, str]],
               rules: list[dict]) -> dict:
    """扫描指定表的描述字段。

    Args:
        cur: SQLite 游标
        table: 表名（traits / skills / trait_effects）
        fields: [(字段名, 主键字段名), ...] 例如 [('description', 'trait_uid')]
        rules: 候选匹配规则列表

    Returns:
        扫描结果字典，含统计与详细清单
    """
    # 字段映射：表名 → (主键字段, 描述字段, 名称字段)
    table_meta = {
        'traits': {
            'pk': 'trait_uid',
            'desc': 'description',
            'name': 'trait_name',
            'extra_select': 'is_effect_container',
        },
        'skills': {
            'pk': 'skill_uid',
            'desc': 'description',
            'name': 'name',
            'extra_select': None,
        },
        'trait_effects': {
            'pk': 'id',
            'desc': 'effect_text',
            'name': 'effect_label',
            'extra_select': 'trait_uid',
        },
    }
    meta = table_meta[table]

    # 构造查询
    select_cols = [meta['pk'], meta['name'], meta['desc']]
    if meta['extra_select']:
        select_cols.append(meta['extra_select'])
    col_list = ', '.join(select_cols)
    sql = f'SELECT {col_list} FROM {table}'

    cur.execute(sql)
    rows = cur.fetchall()

    stats = {
        'total': 0,
        'has_desc_id_marker': 0,
        'has_term_uid_marker': 0,
        'has_any_marker': 0,
        'no_marker': 0,
        'with_candidates': 0,
        'total_candidates': 0,
    }
    details = []  # 含候选的描述清单
    existing_markers_summary = defaultdict(int)  # 现有标记统计
    custom_terms_without_desc_id = set()  # 记录 term_uid 标记引用的 custom 术语

    for row in rows:
        pk = row[0]
        name = row[1] or ''
        desc = row[2] or ''
        extra = row[3] if len(row) > 3 else None

        if not desc:
            continue

        stats['total'] += 1

        # 现有标记
        markers = find_existing_markers(desc)
        has_desc_id = any(m['type'] == 'desc_id' for m in markers)
        has_term_uid = any(m['type'] == 'term_uid' for m in markers)
        if has_desc_id:
            stats['has_desc_id_marker'] += 1
        if has_term_uid:
            stats['has_term_uid_marker'] += 1
        if markers:
            stats['has_any_marker'] += 1
        else:
            stats['no_marker'] += 1

        # 统计现有标记
        for m in markers:
            key = f"{m['type']}={m['key']}"
            existing_markers_summary[key] += 1
            if m['type'] == 'term_uid':
                custom_terms_without_desc_id.add(m['key'])

        # 候选名词（find_candidate_marks 内部已跳过标记区间与已占用区间）
        candidates = find_candidate_marks(desc, rules)

        if candidates:
            stats['with_candidates'] += 1
            stats['total_candidates'] += len(candidates)
            details.append({
                'table': table,
                'pk': pk,
                'name': name,
                'desc_preview': desc[:200] + ('...' if len(desc) > 200 else ''),
                'desc_full': desc,
                'existing_markers': markers,
                'candidates': candidates,
                'extra': extra,  # is_effect_container / trait_uid
            })

    return {
        'stats': stats,
        'details': details,
        'existing_markers_summary': dict(existing_markers_summary),
        'custom_terms_without_desc_id': sorted(custom_terms_without_desc_id),
    }


def _is_different_occurrence(desc: str, candidate: dict,
                             markers: list[dict]) -> bool:
    """[已废弃] 判断候选是否是描述中不同于现有标记的位置。

    保留函数定义仅为向后兼容，新逻辑中 find_candidate_marks 已通过 marker_ranges
    直接跳过标记区间内的位置，无需调用本函数。
    """
    return True


# ══════════════════════════════════════════════════════════════
# 报告生成
# ══════════════════════════════════════════════════════════════

def generate_report(terms: list[dict], scan_results: dict, output_path: Path):
    """生成 markdown 扫描报告。"""
    lines = []
    lines.append('# 名词标记补齐 · 扫描报告')
    lines.append('')
    lines.append(f'> 生成时间：{datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    lines.append(f'> 数据库：loy_showdown.sqlite（seed DB）')
    lines.append(f'> 扫描范围：traits.description + skills.description + trait_effects.effect_text')
    lines.append('')

    # ── 第1部分：名词表现状 ──
    lines.append('## 一、名词表现状')
    lines.append('')

    official_count = sum(1 for t in terms if t['source'] == 'official')
    custom_count = sum(1 for t in terms if t['source'] == 'custom')
    custom_no_desc_id = [t for t in terms
                         if t['source'] == 'custom' and t['official_desc_id'] is None]
    custom_with_desc_id = [t for t in terms
                           if t['source'] == 'custom' and t['official_desc_id'] is not None]

    lines.append(f'- 总名词数：**{len(terms)}** 条')
    lines.append(f'  - official（来自 DESC_NOTE_CONF.json）：{official_count} 条')
    lines.append(f'  - custom（项目自定义）：{custom_count} 条')
    lines.append(f'    - 其中有 official_desc_id（指向官方术语）：{len(custom_with_desc_id)} 条')
    lines.append(f'    - 其中 official_desc_id=NULL：**{len(custom_no_desc_id)} 条**（待分配 9001+）')
    lines.append('')

    # official desc_id 范围
    official_desc_ids = [t['official_desc_id'] for t in terms
                         if t['official_desc_id'] is not None]
    if official_desc_ids:
        lines.append(f'- official desc_id 范围：{min(official_desc_ids)} ~ {max(official_desc_ids)}')
        lines.append(f'  - 1001-1999：status（异常状态/战斗术语）')
        lines.append(f'  - 2001-2999：world（世界名词）')
        lines.append(f'  - 3001+：mechanic（高级战斗机制）')
        lines.append(f'  - **9001+ 段位空闲**，可安全分配给 custom 术语')
        lines.append('')

    # ── 第2部分：14 条待分配 desc_id 的 custom 术语 ──
    lines.append('## 二、待分配 desc_id 的 custom 术语（14 条）')
    lines.append('')
    lines.append('按 uid 字母序排列。建议从 9001 开始顺序分配：')
    lines.append('')
    lines.append('| 序号 | 建议desc_id | uid | term | display_group | 当前描述摘要 |')
    lines.append('|------|-------------|-----|------|---------------|--------------|')
    for i, t in enumerate(sorted(custom_no_desc_id, key=lambda x: x['uid']), 1):
        desc_preview = t['description'][:40].replace('\n', ' ').replace('|', '\\|')
        if len(t['description']) > 40:
            desc_preview += '...'
        lines.append(
            f'| {i} | 9{i:03d} | `{t["uid"]}` | {t["term"]} | '
            f'{t["display_group"]} | {desc_preview} |'
        )
    lines.append('')

    # ── 第3部分：三张表扫描统计 ──
    lines.append('## 三、三张表描述字段扫描统计')
    lines.append('')
    lines.append('| 表名 | 总描述数 | 含 `<desc_id>` 标记 | 含 `<term_uid>` 标记 | 含任意标记 | 无标记 | 含候选名词 | 候选总数 |')
    lines.append('|------|----------|---------------------|----------------------|------------|--------|-------------|----------|')
    for table in ['traits', 'skills', 'trait_effects']:
        s = scan_results[table]['stats']
        lines.append(
            f'| {table} | {s["total"]} | {s["has_desc_id_marker"]} | '
            f'{s["has_term_uid_marker"]} | {s["has_any_marker"]} | {s["no_marker"]} | '
            f'{s["with_candidates"]} | {s["total_candidates"]} |'
        )
    lines.append('')

    # ── 第4部分：现有 <term_uid=xxx> 标记清单（需迁移） ──
    lines.append('## 四、现有 `<term_uid=xxx>` 标记清单（需迁移到 `<desc_id=9001+>`）')
    lines.append('')
    all_term_uid_refs = set()
    for table in ['traits', 'skills', 'trait_effects']:
        refs = scan_results[table]['custom_terms_without_desc_id']
        all_term_uid_refs.update(refs)

    if all_term_uid_refs:
        lines.append(f'共发现 **{len(all_term_uid_refs)}** 种不同的 `<term_uid=xxx>` 标记引用：')
        lines.append('')
        lines.append('| 引用次数合计 | term_uid | 对应 term | 是否在 14 条待分配清单中 |')
        lines.append('|--------------|----------|-----------|---------------------------|')

        # 汇总各表的引用次数
        ref_total_count = defaultdict(int)
        for table in ['traits', 'skills', 'trait_effects']:
            for ref, cnt in scan_results[table]['existing_markers_summary'].items():
                if ref.startswith('term_uid='):
                    ref_total_count[ref[len('term_uid='):]] += cnt

        # uid → term 映射
        uid_to_term = {t['uid']: t['term'] for t in terms}
        custom_no_desc_uids = {t['uid'] for t in custom_no_desc_id}

        for uid in sorted(all_term_uid_refs):
            term_name = uid_to_term.get(uid, '（未知）')
            in_list = '✅ 是' if uid in custom_no_desc_uids else '❌ 否（已有 desc_id 或非 custom）'
            lines.append(
                f'| {ref_total_count[uid]} | `{uid}` | {term_name} | {in_list} |'
            )
        lines.append('')
        lines.append('> 迁移策略：分配 desc_id 后，批量替换描述中的 `<term_uid=xxx>名词</>` → `<desc_id=9001+>名词</>`')
        lines.append('')
    else:
        lines.append('（无 `<term_uid=xxx>` 标记，无需迁移）')
        lines.append('')

    # ── 第5部分：候选标记清单 ──
    lines.append('## 五、候选标记清单（描述中出现但未标记的名词）')
    lines.append('')
    lines.append('> ⚠️ 候选清单可能含子串误匹配（如"明"匹配"明显"），需人工审核。')
    lines.append('> 每条候选已标注上下文（前后 20 字符），便于判断是否应标记。')
    lines.append('')

    for table in ['traits', 'skills', 'trait_effects']:
        details = scan_results[table]['details']
        if not details:
            lines.append(f'### 5.{["traits","skills","trait_effects"].index(table)+1} {table}（无候选）')
            lines.append('')
            continue

        table_label = {
            'traits': '特性描述',
            'skills': '技能描述',
            'trait_effects': '容器特性单条效果',
        }[table]
        section_num = ['traits', 'skills', 'trait_effects'].index(table) + 1
        lines.append(f'### 5.{section_num} {table} · {table_label}（{len(details)} 条含候选）')
        lines.append('')

        # 按候选数量降序
        details_sorted = sorted(details, key=lambda d: len(d['candidates']), reverse=True)
        for idx, detail in enumerate(details_sorted, 1):
            extra_info = ''
            if detail['extra'] is not None:
                if table == 'traits':
                    extra_info = ' [容器特性]' if detail['extra'] == 1 else ''
                elif table == 'trait_effects':
                    extra_info = f' [trait_uid={detail["extra"]}]'

            lines.append(f'#### {idx}. {detail["name"]} (`{detail["pk"]}`){extra_info}')
            lines.append('')
            lines.append(f'- **描述预览**：{detail["desc_preview"]}')
            lines.append('')

            # 现有标记
            if detail['existing_markers']:
                lines.append(f'- **现有标记**（{len(detail["existing_markers"])} 条）：')
                for m in detail['existing_markers']:
                    lines.append(f'  - `<{m["type"]}={m["key"]}>{m["term_text"]}</>`')
                lines.append('')

            # 候选清单
            if detail['candidates']:
                lines.append(f'- **候选名词**（{len(detail["candidates"])} 条，需人工审核）：')
                lines.append('')
                lines.append('  | # | 候选名词 | 对应术语 | desc_id | 来源 | 上下文 |')
                lines.append('  |---|----------|----------|---------|------|--------|')
                for ci, c in enumerate(detail['candidates'], 1):
                    desc_id_str = str(c['desc_id']) if c['desc_id'] else 'NULL(待分配9001+)'
                    # 上下文标注候选位置（用【】包裹）
                    ctx = c['context']
                    # 在 context 中找到候选并标注
                    needle = c['term']
                    pos = ctx.find(needle)
                    if pos >= 0:
                        ctx_marked = ctx[:pos] + f'【{needle}】' + ctx[pos+len(needle):]
                    else:
                        ctx_marked = ctx
                    ctx_marked = ctx_marked.replace('|', '\\|').replace('\n', ' ')
                    lines.append(
                        f'  | {ci} | {c["term"]} | {c["term"]} | {desc_id_str} | '
                        f'{c["source"]} | ...{ctx_marked}... |'
                    )
                lines.append('')

    # ── 第6部分：下一步建议 ──
    lines.append('## 六、下一步执行建议')
    lines.append('')
    lines.append('### 阶段2：custom 术语分配 desc_id=9001+')
    lines.append('修改 `tools/import_custom_terms.py` 的 CUSTOM_TERMS 列表，')
    lines.append('为本报告"二"中列出的 14 条术语填充 `official_desc_id` 字段（9001-9014）。')
    lines.append('')
    lines.append('### 阶段3：迁移现有 <term_uid=xxx> 标记')
    lines.append('写脚本批量替换描述中的 `<term_uid=xxx>名词</>` → `<desc_id=9001+>名词</>`。')
    lines.append('')
    lines.append('### 阶段4：补齐未标记描述')
    lines.append('人工审核本报告"五"中的候选清单，确认需要标记的条目后，')
    lines.append('写脚本批量更新描述字段。')
    lines.append('')

    # 写入文件
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text('\n'.join(lines), encoding='utf-8')
    print(f'\n报告已生成：{output_path}')


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(
        description='扫描描述字段，生成名词标记补齐候选清单',
    )
    parser.add_argument(
        '--db', default=str(DEFAULT_DB),
        help=f'SQLite 数据库路径（默认：{DEFAULT_DB}）',
    )
    parser.add_argument(
        '--output', default=str(DEFAULT_REPORT),
        help=f'报告输出路径（默认：{DEFAULT_REPORT}）',
    )
    args = parser.parse_args()

    db_path = Path(args.db)
    output_path = Path(args.output)

    if not db_path.exists():
        print(f'❌ 数据库不存在：{db_path}')
        return 1

    print('=' * 70)
    print('名词标记补齐 · 现状扫描工具')
    print('=' * 70)
    print(f'数据库: {db_path}')
    print(f'报告输出: {output_path}')
    print('')

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    try:
        # 1. 加载名词表
        print('[1/3] 加载 term_glossaries 名词表...')
        terms = load_term_glossary(cur)
        print(f'  共 {len(terms)} 条名词')

        # 2. 构建匹配规则
        print('[2/3] 构建候选匹配规则...')
        rules = build_match_index(terms)
        print(f'  共 {len(rules)} 条匹配规则（含 term + alias）')

        # 3. 扫描三张表
        print('[3/3] 扫描三张表的描述字段...')
        scan_results = {}
        for table in ['traits', 'skills', 'trait_effects']:
            print(f'  扫描 {table}...')
            scan_results[table] = scan_table(cur, table, [], rules)
            s = scan_results[table]['stats']
            print(f'    总描述: {s["total"]}, 已标记: {s["has_any_marker"]}, '
                  f'含候选: {s["with_candidates"]}, 候选总数: {s["total_candidates"]}')

        # 4. 生成报告
        print('\n生成扫描报告...')
        generate_report(terms, scan_results, output_path)

        # 简要总结
        print('\n' + '=' * 70)
        print('扫描完成')
        print('=' * 70)
        total_candidates = sum(
            scan_results[t]['stats']['total_candidates']
            for t in ['traits', 'skills', 'trait_effects']
        )
        total_term_uid_refs = sum(
            len(scan_results[t]['custom_terms_without_desc_id'])
            for t in ['traits', 'skills', 'trait_effects']
        )
        print(f'  待分配 desc_id 的 custom 术语：{sum(1 for t in terms if t["source"]=="custom" and t["official_desc_id"] is None)} 条')
        print(f'  现有 <term_uid=xxx> 标记种类：{total_term_uid_refs} 种（需迁移）')
        print(f'  候选标记总数：{total_candidates} 条（需人工审核）')
        print(f'\n详见报告：{output_path}')

    finally:
        conn.close()

    return 0


if __name__ == '__main__':
    sys.exit(main() or 0)
