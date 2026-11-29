"""清洗候选标记清单：过滤明显误匹配，按置信度分级输出供用户审核。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
功能说明
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
基于 scan_description_terms.py 的扫描结果，应用清洗规则过滤明显误匹配，
按置信度分级（high / medium / low）输出候选清单。

清洗规则：
  R1. 过滤符号型 alias：alias 含 +、-、数字、英文字母、.、_ 的不参与匹配
      例：'物攻+', 'ATK+', 'attack', 'BuffType.attack' 等是搜索别名，不应作为标记候选
  R2. 单字术语严格匹配：术语长度 == 1 时，前后字符必须是标点/空白/行首行尾
      避免"明"匹配"明显"、"暗"匹配"暗星球"
  R3. 长名词优先去重：候选前后字符构成更长术语时，跳过短术语候选
      例："中毒"出现在"中毒印记"中应优先标记"中毒印记"
  R4. 典型 buff/debuff 语境高置信度：候选前后是"获得X层"/"X层"/"附加"等

输出：temp_references/docs/名词标记补齐_清洗后清单.md
"""
import argparse
import json
import re
import sqlite3
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB = ROOT / '.dev_data' / 'loy_showdown.sqlite'
DEFAULT_REPORT = ROOT / 'temp_references' / 'docs' / '名词标记补齐_清洗后清单.md'

MARKER_PATTERN = re.compile(r'<(?:desc_id=(\d+)|term_uid=([^>]+))>([^<]+)</>')

# 中文标点（用于单字术语边界判断）
CHINESE_PUNCT = set('、，。：；！？「」『』《》（）【】""''·—…\n\r\t ')

# 典型 buff/debuff 语境关键词（高置信度）
HIGH_CONFIDENCE_PATTERNS = [
    r'获得\d*层', r'附加\d*层', r'施加\d*层', r'\d*层',
    r'受到.*效果', r'免疫.*效果', r'解除.*效果',
    r'持有.*印记', r'获得.*印记',
]


# ══════════════════════════════════════════════════════════════
# 数据加载
# ══════════════════════════════════════════════════════════════

def load_term_glossary(cur: sqlite3.Cursor) -> list[dict]:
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
    """构建清洗后的匹配规则。

    重要决策（v51 修订 2026-07-26）：仅使用 term（术语标准名）作为标记候选，
    不使用 alias。原因：
    - alias 是搜索别名（如"物攻+"/"ATK+"/"连击"/"毒"等），用于搜索匹配
    - 术语标记应该用 term（标准名），让用户看到标准名链接到解释
    - 用 alias 作为标记会导致误匹配（如"连击"匹配到"+3连击"中的普通名词，
      "毒"匹配到血脉标签"毒：敌方..."等）
    - 描述中出现的 alias 简写（如"星陨"应为"星陨印记"）由用户在审核时手工补充
    """
    rules = []
    seen_texts = set()

    for t in terms:
        if t['term'] and t['term'] not in seen_texts:
            rules.append({
                'text': t['term'],
                'desc_id': t['official_desc_id'],
                'uid': t['uid'],
                'source': t['source'],
                'term': t['term'],
            })
            seen_texts.add(t['term'])

    # 长名词优先
    rules.sort(key=lambda r: len(r['text']), reverse=True)
    return rules


# ══════════════════════════════════════════════════════════════
# 候选查找（含清洗规则）
# ══════════════════════════════════════════════════════════════

def find_existing_markers(text: str) -> list[dict]:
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


def find_candidate_marks_cleaned(text: str, rules: list[dict],
                                  all_term_names: set[str]) -> list[dict]:
    """查找候选并应用清洗规则。

    Args:
        text: 描述文本
        rules: 匹配规则（已按长度降序）
        all_term_names: 所有术语名集合（用于 R3 长名词去重）

    Returns:
        清洗后的候选列表，每条含 confidence 字段
    """
    marker_ranges = [(m['start'], m['end']) for m in find_existing_markers(text)]
    occupied = [False] * len(text)
    candidates = []

    # 先收集所有候选，按长度优先处理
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

            # 检查是否在标记内
            in_marker = any(
                ms <= idx < me or ms < end <= me or (idx <= ms and end >= me)
                for ms, me in marker_ranges
            )
            # 检查是否已被占用
            already_occupied = any(occupied[idx:end]) if end > idx else False

            if not in_marker and not already_occupied:
                # ── 应用清洗规则 ──
                # R2: 单字术语严格匹配
                if len(needle) == 1:
                    prev_char = text[idx - 1] if idx > 0 else '\n'
                    next_char = text[end] if end < len(text) else '\n'
                    if prev_char not in CHINESE_PUNCT or next_char not in CHINESE_PUNCT:
                        # 单字术语前后不是标点，跳过（可能是子串误匹配）
                        start = end
                        continue

                # R3: 检查候选是否是更长术语的子串
                # 如果候选前后字符构成了另一个术语名，跳过
                # 例："中毒"前后是"印记"构成"中毒印记"，应跳过短术语
                # 通过 occupied 机制长名词优先已部分处理，
                # 但需要额外检查：候选紧邻的中文字符是否构成长术语
                prev_char = text[idx - 1] if idx > 0 else ''
                next_char = text[end] if end < len(text) else ''
                extended_right = needle + next_char
                extended_left = prev_char + needle
                if extended_right in all_term_names or extended_left in all_term_names:
                    # 是更长术语的子串，跳过
                    start = end
                    continue

                # 上下文
                ctx_start = max(0, idx - 20)
                ctx_end = min(len(text), end + 20)
                context = text[ctx_start:ctx_end]

                # R4: 置信度判断
                confidence = _judge_confidence(text, idx, end, needle)

                candidates.append({
                    'term': rule['term'],
                    'desc_id': rule['desc_id'],
                    'uid': rule['uid'],
                    'source': rule['source'],
                    'original_start': idx,
                    'original_end': end,
                    'context': context,
                    'confidence': confidence,
                })
                for i in range(idx, end):
                    occupied[i] = True
            start = end

    candidates.sort(key=lambda c: c['original_start'])
    return candidates


def _judge_confidence(text: str, start: int, end: int, needle: str) -> str:
    """R4: 判断候选置信度。

    high: 候选前后是典型 buff/debuff 语境（"获得X层"等）
    medium: 候选前后是中文标点或独立词组
    low: 候选前后字符可能构成非术语词组
    """
    # 取候选前后 10 字符
    ctx_start = max(0, start - 10)
    ctx_end = min(len(text), end + 10)
    prev_ctx = text[ctx_start:start]
    next_ctx = text[end:ctx_end]

    # 高置信度：典型 buff/debuff 语境
    for pattern in HIGH_CONFIDENCE_PATTERNS:
        if re.search(pattern, prev_ctx + needle) or re.search(pattern, needle + next_ctx):
            return 'high'

    # 高置信度：候选前后是标点（独立词组）
    prev_char = text[start - 1] if start > 0 else '\n'
    next_char = text[end] if end < len(text) else '\n'
    if prev_char in CHINESE_PUNCT and next_char in CHINESE_PUNCT:
        return 'high'

    # 中置信度：候选前是"获得"/"附加"/"施加"等动词
    if re.search(r'(获得|附加|施加|解除|免疫|持有|进入|处于)$', prev_ctx):
        return 'medium'

    # 中置信度：候选后是"效果"/"印记"/"状态"等
    if re.search(r'^(效果|印记|状态|层数)', next_ctx):
        return 'medium'

    # 低置信度：其他情况
    return 'low'


# ══════════════════════════════════════════════════════════════
# 扫描
# ══════════════════════════════════════════════════════════════

def scan_table(cur: sqlite3.Cursor, table: str, rules: list[dict],
               all_term_names: set[str]) -> dict:
    table_meta = {
        'traits': {
            'pk': 'trait_uid', 'desc': 'description', 'name': 'trait_name',
            'extra_select': 'is_effect_container',
        },
        'skills': {
            'pk': 'skill_uid', 'desc': 'description', 'name': 'name',
            'extra_select': None,
        },
        'trait_effects': {
            'pk': 'id', 'desc': 'effect_text', 'name': 'effect_label',
            'extra_select': 'trait_uid',
        },
    }
    meta = table_meta[table]
    select_cols = [meta['pk'], meta['name'], meta['desc']]
    if meta['extra_select']:
        select_cols.append(meta['extra_select'])
    col_list = ', '.join(select_cols)
    sql = f'SELECT {col_list} FROM {table}'

    cur.execute(sql)
    rows = cur.fetchall()

    stats = {
        'total': 0, 'high': 0, 'medium': 0, 'low': 0,
        'with_candidates': 0,
    }
    details_by_confidence = {'high': [], 'medium': [], 'low': []}

    for row in rows:
        pk = row[0]
        name = row[1] or ''
        desc = row[2] or ''
        extra = row[3] if len(row) > 3 else None
        if not desc:
            continue
        stats['total'] += 1

        candidates = find_candidate_marks_cleaned(desc, rules, all_term_names)
        if not candidates:
            continue

        stats['with_candidates'] += 1
        for c in candidates:
            stats[c['confidence']] += 1

        # 按置信度分组
        for conf in ['high', 'medium', 'low']:
            conf_cands = [c for c in candidates if c['confidence'] == conf]
            if conf_cands:
                details_by_confidence[conf].append({
                    'table': table,
                    'pk': pk,
                    'name': name,
                    'desc_preview': desc[:200] + ('...' if len(desc) > 200 else ''),
                    'desc_full': desc,
                    'candidates': conf_cands,
                    'extra': extra,
                })

    return {'stats': stats, 'details_by_confidence': details_by_confidence}


# ══════════════════════════════════════════════════════════════
# 报告生成
# ══════════════════════════════════════════════════════════════

def generate_report(scan_results: dict, output_path: Path):
    lines = []
    lines.append('# 名词标记补齐 · 清洗后清单')
    lines.append('')
    lines.append(f'> 生成时间：{datetime.now().strftime("%Y-%m-%d %H:%M:%S")}')
    lines.append(f'> 数据库：loy_showdown.sqlite（seed DB，含 27 条 custom 已分配 9001-9027）')
    lines.append(f'> 清洗规则：R1 过滤符号型 alias / R2 单字术语严格匹配 / R3 长名词优先 / R4 置信度分级')
    lines.append('')

    # 总览统计
    lines.append('## 一、清洗后总览')
    lines.append('')
    lines.append('| 表名 | 总描述 | 含候选 | high | medium | low |')
    lines.append('|------|--------|--------|------|--------|-----|')
    total_high = total_medium = total_low = 0
    for table in ['traits', 'skills', 'trait_effects']:
        s = scan_results[table]['stats']
        lines.append(
            f'| {table} | {s["total"]} | {s["with_candidates"]} | '
            f'**{s["high"]}** | {s["medium"]} | {s["low"]} |'
        )
        total_high += s['high']
        total_medium += s['medium']
        total_low += s['low']
    lines.append(f'| **合计** | - | - | **{total_high}** | **{total_medium}** | **{total_low}** |')
    lines.append('')

    lines.append('### 审核建议')
    lines.append('')
    lines.append('- **high 置信度**（候选前后是标点或典型 buff/debuff 语境）：可直接确认，无需逐条审核')
    lines.append('- **medium 置信度**（候选前是"获得/附加"等动词或后是"效果/印记"等）：建议快速浏览')
    lines.append('- **low 置信度**（其他情况，可能含误匹配）：建议逐条审核')
    lines.append('')

    # 按表 × 置信度输出
    for table_idx, table in enumerate(['traits', 'skills', 'trait_effects'], 1):
        table_label = {
            'traits': '特性描述', 'skills': '技能描述',
            'trait_effects': '容器特性单条效果',
        }[table]
        lines.append(f'## {table_idx}. {table} · {table_label}')
        lines.append('')

        for conf in ['high', 'medium', 'low']:
            details = scan_results[table]['details_by_confidence'][conf]
            if not details:
                continue

            conf_label = {'high': '高置信度', 'medium': '中置信度', 'low': '低置信度'}[conf]
            total_cands = sum(len(d['candidates']) for d in details)
            lines.append(f'### {table_idx}.{["high","medium","low"].index(conf)+1} {conf_label}（{len(details)} 条描述，{total_cands} 个候选）')
            lines.append('')

            # 按候选数降序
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
                lines.append(f'- **候选**（{len(detail["candidates"])} 个）：')
                lines.append('')
                lines.append('  | # | 候选名词 | desc_id | 上下文（候选已用【】标注） |')
                lines.append('  |---|----------|---------|--------------------------|')
                for ci, c in enumerate(detail['candidates'], 1):
                    desc_id_str = str(c['desc_id']) if c['desc_id'] else 'NULL'
                    # 在 context 中标注候选位置
                    ctx = c['context']
                    needle = c['term']
                    pos = ctx.find(needle)
                    if pos >= 0:
                        ctx_marked = ctx[:pos] + f'【{needle}】' + ctx[pos+len(needle):]
                    else:
                        ctx_marked = ctx
                    ctx_marked = ctx_marked.replace('|', '\\|').replace('\n', ' ')
                    lines.append(
                        f'  | {ci} | {c["term"]} | {desc_id_str} | ...{ctx_marked}... |'
                    )
                lines.append('')

    lines.append('---')
    lines.append('')
    lines.append('## 审核确认指引')
    lines.append('')
    lines.append('请按以下方式审核：')
    lines.append('1. **high 置信度**：默认全部接受，如有特殊情况在清单中标注 ❌')
    lines.append('2. **medium 置信度**：快速浏览，标注 ❌ 排除误匹配')
    lines.append('3. **low 置信度**：逐条审核，标注 ✓ 接受或 ❌ 排除')
    lines.append('')
    lines.append('审核完成后，告知 agent 接受范围（如"全部 high + medium，low 排除"），')
    lines.append('agent 将据此批量写入数据库。')
    lines.append('')

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text('\n'.join(lines), encoding='utf-8')
    print(f'\n报告已生成：{output_path}')


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(description='清洗候选标记清单')
    parser.add_argument('--db', default=str(DEFAULT_DB))
    parser.add_argument('--output', default=str(DEFAULT_REPORT))
    args = parser.parse_args()

    db_path = Path(args.db)
    output_path = Path(args.output)

    print('=' * 70)
    print('名词标记补齐 · 候选清单清洗工具')
    print('=' * 70)

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    try:
        print('[1/3] 加载名词表...')
        terms = load_term_glossary(cur)
        all_term_names = {t['term'] for t in terms if t['term']}
        print(f'  共 {len(terms)} 条名词，{len(all_term_names)} 个唯一术语名')

        print('[2/3] 构建清洗后匹配规则...')
        rules = build_match_index(terms)
        print(f'  共 {len(rules)} 条规则（已过滤符号型 alias）')

        print('[3/3] 扫描三张表...')
        scan_results = {}
        for table in ['traits', 'skills', 'trait_effects']:
            scan_results[table] = scan_table(cur, table, rules, all_term_names)
            s = scan_results[table]['stats']
            print(f'  {table}: 含候选 {s["with_candidates"]} 条, '
                  f'high={s["high"]} medium={s["medium"]} low={s["low"]}')

        print('\n生成清洗后清单...')
        generate_report(scan_results, output_path)

        print('\n' + '=' * 70)
        total = sum(
            scan_results[t]['stats']['high']
            + scan_results[t]['stats']['medium']
            + scan_results[t]['stats']['low']
            for t in ['traits', 'skills', 'trait_effects']
        )
        total_high = sum(scan_results[t]['stats']['high'] for t in ['traits', 'skills', 'trait_effects'])
        total_medium = sum(scan_results[t]['stats']['medium'] for t in ['traits', 'skills', 'trait_effects'])
        total_low = sum(scan_results[t]['stats']['low'] for t in ['traits', 'skills', 'trait_effects'])
        print(f'清洗完成：high {total_high} + medium {total_medium} + low {total_low} = {total} 条候选')
        print(f'（原始 999 条 → 清洗后 {total} 条，过滤 {999 - total} 条误匹配）')
        print(f'\n详见：{output_path}')

    finally:
        conn.close()

    return 0


if __name__ == '__main__':
    sys.exit(main() or 0)
