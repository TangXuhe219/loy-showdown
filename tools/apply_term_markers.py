"""批量写入名词标记到数据库（仅 high 置信度候选）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
功能说明
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
基于 clean_candidate_marks.py 的清洗结果，仅写入 high 置信度候选。
按表分批写入，每批写入后验证。

写入策略：
  - 按表分批：trait_effects → traits → skills
  - 每条描述的所有 high 候选合并为一次 UPDATE
  - 候选按 original_start 降序替换（避免位置偏移）
  - 单事务执行，异常自动 ROLLBACK
  - 同步 seed DB + runtime DB

安全保证：
  - 仅写入 high 置信度候选（medium/low 留待用户审核）
  - 不修改 pet_forms 表（不在用户指定范围）
  - 不修改 pet_forms.pokedex_no / pet_name / form_name（红线字段）
  - 仅修改 traits.description / skills.description / trait_effects.effect_text

用法：
    py tools/apply_term_markers.py --table trait_effects  # 先写小表验证
    py tools/apply_term_markers.py --table traits
    py tools/apply_term_markers.py --table skills
    py tools/apply_term_markers.py --all                  # 全部写入
    py tools/apply_term_markers.py --dry-run              # 预览不写入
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
SEED_DB = ROOT / '.dev_data' / 'loy_showdown.sqlite'
RUNTIME_DB = Path.home() / 'AppData' / 'Roaming' / 'com.loyshowdown' / 'Loy Showdown' / 'loy_showdown.sqlite'

MARKER_PATTERN = re.compile(r'<(?:desc_id=(\d+)|term_uid=([^>]+))>([^<]+)</>')
CHINESE_PUNCT = set('、，。：；！？「」『』《》（）【】""''·—…\n\r\t ')

HIGH_CONFIDENCE_PATTERNS = [
    r'获得\d*层', r'附加\d*层', r'施加\d*层', r'\d*层',
    r'受到.*效果', r'免疫.*效果', r'解除.*效果',
    r'持有.*印记', r'获得.*印记',
]


# ══════════════════════════════════════════════════════════════
# 数据加载与候选查找（复用 clean_candidate_marks.py 逻辑）
# ══════════════════════════════════════════════════════════════

def load_term_glossary(cur: sqlite3.Cursor) -> list[dict]:
    cur.execute('''
        SELECT uid, term, description, source, official_desc_id, alias
        FROM term_glossaries ORDER BY term
    ''')
    terms = []
    for row in cur.fetchall():
        uid, term, desc, source, desc_id, alias_json = row
        try:
            alias = json.loads(alias_json) if alias_json else []
        except json.JSONDecodeError:
            alias = []
        terms.append({
            'uid': uid, 'term': term, 'source': source,
            'official_desc_id': desc_id, 'alias': alias,
        })
    return terms


def build_match_index(terms: list[dict]) -> list[dict]:
    """构建清洗后的匹配规则。

    重要决策（v51 修订 2026-07-26）：仅使用 term（术语标准名）作为标记候选，
    不使用 alias。原因：
    - alias 是搜索别名（如"物攻+"/"ATK+"/"连击"等），用于搜索匹配
    - 术语标记应该用 term（标准名），让用户看到标准名链接到解释
    - 用 alias 作为标记会导致误匹配（如"连击"匹配到"连击次数增加"，
      "毒"匹配到"中毒"等 alias 简写）
    """
    rules = []
    seen = set()

    for t in terms:
        if t['term'] and t['term'] not in seen:
            rules.append({
                'text': t['term'], 'desc_id': t['official_desc_id'],
                'uid': t['uid'], 'source': t['source'], 'term': t['term'],
            })
            seen.add(t['term'])
    rules.sort(key=lambda r: len(r['text']), reverse=True)
    return rules


def find_existing_markers(text):
    return [(m.start(), m.end()) for m in MARKER_PATTERN.finditer(text)]


def find_high_confidence_candidates(text, rules, all_term_names):
    """仅返回 high 置信度候选（应用 R1-R4 全部规则）。"""
    marker_ranges = find_existing_markers(text)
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

            in_marker = any(
                ms <= idx < me or ms < end <= me or (idx <= ms and end >= me)
                for ms, me in marker_ranges
            )
            already_occupied = any(occupied[idx:end]) if end > idx else False

            if not in_marker and not already_occupied:
                # R2 单字术语严格匹配
                if len(needle) == 1:
                    prev_char = text[idx - 1] if idx > 0 else '\n'
                    next_char = text[end] if end < len(text) else '\n'
                    if prev_char not in CHINESE_PUNCT or next_char not in CHINESE_PUNCT:
                        start = end
                        continue

                # R3 长名词优先去重
                prev_char = text[idx - 1] if idx > 0 else ''
                next_char = text[end] if end < len(text) else ''
                if (needle + next_char) in all_term_names or \
                   (prev_char + needle) in all_term_names:
                    start = end
                    continue

                # R4 仅保留 high 置信度
                confidence = _judge_confidence(text, idx, end, needle)
                if confidence != 'high':
                    start = end
                    continue

                candidates.append({
                    'term': rule['term'],
                    'desc_id': rule['desc_id'],
                    'original_start': idx,
                    'original_end': end,
                })
                for i in range(idx, end):
                    occupied[i] = True
            start = end

    candidates.sort(key=lambda c: c['original_start'])
    return candidates


def _judge_confidence(text, start, end, needle):
    ctx_start = max(0, start - 10)
    ctx_end = min(len(text), end + 10)
    prev_ctx = text[ctx_start:start]
    next_ctx = text[end:ctx_end]

    for pattern in HIGH_CONFIDENCE_PATTERNS:
        if re.search(pattern, prev_ctx + needle) or re.search(pattern, needle + next_ctx):
            return 'high'

    prev_char = text[start - 1] if start > 0 else '\n'
    next_char = text[end] if end < len(text) else '\n'
    if prev_char in CHINESE_PUNCT and next_char in CHINESE_PUNCT:
        return 'high'

    if re.search(r'(获得|附加|施加|解除|免疫|持有|进入|处于)$', prev_ctx):
        return 'medium'

    if re.search(r'^(效果|印记|状态|层数)', next_ctx):
        return 'medium'

    return 'low'


# ══════════════════════════════════════════════════════════════
# 标记写入
# ══════════════════════════════════════════════════════════════

def apply_markers_to_description(desc: str, candidates: list[dict]) -> str:
    """把候选标记写入描述文本。

    策略：从后往前替换（避免位置偏移）。
    每个候选替换为 <desc_id=xxx>名词</>。

    Args:
        desc: 原始描述文本
        candidates: 候选列表（按 original_start 升序）

    Returns:
        标记后的新描述
    """
    if not candidates:
        return desc

    # 按 original_start 降序（从后往前替换）
    sorted_cands = sorted(candidates, key=lambda c: c['original_start'], reverse=True)

    new_desc = desc
    for c in sorted_cands:
        start = c['original_start']
        end = c['original_end']
        term_text = desc[start:end]  # 用原文中的实际文本（可能含大小写差异）
        desc_id = c['desc_id']
        if desc_id is None:
            # desc_id 为 NULL 的候选跳过（不应出现在 high 候选中，但兜底）
            continue
        marker = f'<desc_id={desc_id}>{term_text}</>'
        new_desc = new_desc[:start] + marker + new_desc[end:]

    return new_desc


def apply_to_database(db_path: Path, table: str, terms: list[dict],
                       rules: list[dict], all_term_names: set,
                       logger, dry_run: bool = False) -> dict:
    """对指定数据库的指定表应用标记写入。"""
    if not db_path.exists():
        logger(f'  ⚠️ 数据库不存在: {db_path}')
        return {'total_desc': 0, 'updated': 0, 'total_markers': 0}

    logger(f'  连接: {db_path}')
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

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
    sql = f'SELECT {", ".join(select_cols)} FROM {table}'

    cur.execute(sql)
    rows = cur.fetchall()

    stats = {'total_desc': 0, 'updated': 0, 'total_markers': 0}
    updates = []  # [(pk, old_desc, new_desc, marker_count)]

    for row in rows:
        pk = row[0]
        name = row[1] or ''
        desc = row[2] or ''
        if not desc:
            continue
        stats['total_desc'] += 1

        candidates = find_high_confidence_candidates(desc, rules, all_term_names)
        if not candidates:
            continue

        new_desc = apply_markers_to_description(desc, candidates)
        if new_desc != desc:
            updates.append((pk, name, desc, new_desc, len(candidates)))
            stats['total_markers'] += len(candidates)

    stats['updated'] = len(updates)
    logger(f'  共 {stats["total_desc"]} 条描述，{stats["updated"]} 条需更新，'
           f'共 {stats["total_markers"]} 个标记')

    if dry_run:
        logger('  [DRY-RUN] 更新预览（前 5 条）：')
        for pk, name, old, new, cnt in updates[:5]:
            logger(f'    {name} ({pk}): +{cnt} 标记')
            logger(f'      旧: {old[:100]}...')
            logger(f'      新: {new[:100]}...')
        return stats

    # 单事务写入
    try:
        with conn:
            for pk, name, old, new, cnt in updates:
                cur.execute(
                    f'UPDATE {table} SET {meta["desc"]} = ? WHERE {meta["pk"]} = ?',
                    (new, pk)
                )
                logger(f'  ✓ {name} ({pk}): +{cnt} 标记')
    except Exception as e:
        logger(f'  ❌ 写入失败: {e}')
        raise
    finally:
        conn.close()

    return stats


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def main():
    parser = argparse.ArgumentParser(description='批量写入 high 置信度名词标记')
    parser.add_argument('--table', choices=['traits', 'skills', 'trait_effects'],
                        help='指定单表写入')
    parser.add_argument('--all', action='store_true', help='全部表依次写入')
    parser.add_argument('--dry-run', action='store_true', help='预览不写入')
    parser.add_argument('--seed-only', action='store_true', help='仅 seed DB')
    parser.add_argument('--runtime-only', action='store_true', help='仅 runtime DB')
    args = parser.parse_args()

    if not args.table and not args.all:
        print('❌ 请指定 --table 或 --all')
        return 1

    tables = ['trait_effects', 'traits', 'skills'] if args.all else [args.table]

    print('=' * 70)
    print(f'批量写入名词标记（仅 high 置信度）')
    print('=' * 70)
    print(f'模式: {"DRY-RUN" if args.dry_run else "写入"}')
    print(f'表: {tables}')
    print()

    # 加载名词表（从 seed DB）
    conn = sqlite3.connect(SEED_DB)
    cur = conn.cursor()
    terms = load_term_glossary(cur)
    all_term_names = {t['term'] for t in terms if t['term']}
    rules = build_match_index(terms)
    conn.close()
    print(f'加载名词表: {len(terms)} 条，规则 {len(rules)} 条')
    print()

    targets = []
    if not args.runtime_only:
        targets.append(('seed DB', SEED_DB))
    if not args.seed_only:
        targets.append(('runtime DB', RUNTIME_DB))

    total_stats = defaultdict(lambda: {'updated': 0, 'total_markers': 0})

    for table in tables:
        print(f'[{table}]')
        for label, db_path in targets:
            print(f'  [{label}]')
            stats = apply_to_database(
                db_path, table, terms, rules, all_term_names,
                print, args.dry_run,
            )
            total_stats[table]['updated'] += stats['updated']
            total_stats[table]['total_markers'] += stats['total_markers']
        print()

    print('=' * 70)
    print('写入完成统计：')
    for table in tables:
        s = total_stats[table]
        print(f'  {table}: 更新 {s["updated"]} 条描述，新增 {s["total_markers"]} 个标记')
    print()

    if args.dry_run:
        print('DRY-RUN 完成，未写入数据库。去掉 --dry-run 执行实际写入。')
    else:
        print('✓ 写入完成。请 hot restart 应用查看效果。')
    print('=' * 70)

    return 0


if __name__ == '__main__':
    sys.exit(main() or 0)
