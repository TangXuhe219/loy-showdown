"""按 Bwiki nrc 为最新标准更新 traits.description（容器类特性走详情页重建）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景与口径（2026-09-15 用户裁定）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
权威源：Bwiki nrc（wiki.biligame.com/nrc）「特性图鉴」242 卡 +
        容器类特性的「特性详情页」结构化效果表。
  1. 普通特性：`traits.description` ← nrc 卡片 `.nrc-feature-card-description` 原文。
  2. 容器特性（is_effect_container=1，实测 2 条）：
     卡片只有一句引导语，必须抓详情页 → parse_nrc_feature_detail →
     render_nrc_feature_description 重建多行效果表；
     并按「nrc 重建 + 保留引擎已有条目」追加 nrc 未收录、引擎已实现的条目。
  3. 标签命名沿用 nrc 原文（普通咕噜球/高级咕噜球、草血脉/火血脉…）。
  4. 仅改数据层：只写 `traits.description`，不改 Rust 引擎。

硬约束
  - **`trait_uid` 绝不重算、绝不改动**（被 trait_effects / trait_pets / pet_forms 外键引用）。
  - nrc 原文为纯文本（无 `<desc_id=...>` 标记）→ 写入后复用 apply_term_markers
    的候选判定函数**仅对本轮改动的行**重新注入标记，保留原有标记能力。
  - 同名冲突（DB 存在多行同名 traits）不做猜测：跳过 + 报告（见 report.ambiguous）。
  - 写前备份；单事务；任一行当前值与预读值不符即整体中止。

用法：
    py tools/update_traits_from_nrc.py                      # 抓取 + 比对报告（不写库）
    py tools/update_traits_from_nrc.py --apply               # 实际写入权威库
    py tools/update_traits_from_nrc.py --apply --db <path>   # 指定库
    py tools/update_traits_from_nrc.py --snapshot <json>     # 指定 nrc 抓取快照
"""
import argparse
import json
import re
import sqlite3
import sys
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

import bwiki_common as bc
from apply_term_markers import (
    MARKER_PATTERN, load_term_glossary, build_match_index,
    find_high_confidence_candidates, apply_markers_to_description,
)
from backup_db import backup_db

DEFAULT_DB = ROOT / '.dev_data' / 'loy_showdown.sqlite'

# 零宽字符（DB 旧文本中残留 7 行）：nrc 原文不含，比较时归一化
ZERO_WIDTH = '\u200b\u200c\u200d\ufeff'

# 容器特性：trait_id → (nrc 详情页 page_name, 保留行)
# 保留行 = nrc 详情页未收录、但引擎/DB 已实现的条目（用户裁定「保留引擎已有条目」）
CONTAINERS = {
    '200137': {
        'page_name': '契约的形状',
        'retained': [
            '捕光球/织梦棱镜球：无效果',
            '棱镜球：其他球种随机一种并且阉割一半效果',
        ],
    },
    '200220': {
        'page_name': '稀兽花宝',
        'retained': [],
    },
}


def log(msg):
    print(msg, flush=True)


def norm_semantic(text):
    """语义归一化：去标记外壳 + 去零宽 + 去全部空白，用于「是否真存在差异」判定。"""
    t = MARKER_PATTERN.sub(lambda m: m.group(3), text or '')
    t = t.translate({ord(c): None for c in ZERO_WIDTH})
    return re.sub(r'\s+', '', t)


# ══════════════════════════════════════════════════════════════
# nrc 抓取
# ══════════════════════════════════════════════════════════════

def fetch_nrc_snapshot(snapshot_path: Path):
    """抓取 nrc 特性图鉴 + 容器特性详情页，落盘为快照 JSON（可复用、可追溯）。"""
    import logging
    logger = logging.getLogger('nrc_fetch')
    logger.setLevel(logging.INFO)
    if not logger.handlers:
        h = logging.StreamHandler(sys.stdout)
        h.setFormatter(logging.Formatter('%(message)s'))
        logger.addHandler(h)

    session = bc.create_session()

    log(f'[1/2] 抓取特性图鉴：{bc.NRC_URL_FEATURES}')
    html = bc.fetch_page(session, bc.NRC_URL_FEATURES, logger)
    if not html:
        raise SystemExit('❌ 特性图鉴抓取失败')
    cards = bc.parse_nrc_features(html)
    log(f'      解析到 {len(cards)} 张特性卡')

    details = {}
    for i, (tid, cfg) in enumerate(CONTAINERS.items(), 1):
        page = cfg['page_name']
        url = f"{bc.NRC_BASE}/{bc.quote(page)}"
        log(f'[2/2-{i}] 抓取容器特性详情页：{page} → {url}')
        d_html = bc.fetch_page(session, url, logger)
        if not d_html:
            raise SystemExit(f'❌ 详情页抓取失败：{page}')
        details[tid] = bc.parse_nrc_feature_detail(d_html)
        time.sleep(2.0)

    snapshot = {
        'fetched_at': datetime.now().isoformat(timespec='seconds'),
        'features_url': bc.NRC_URL_FEATURES,
        'feature_count': len(cards),
        'cards': [{'trait_name': c['trait_name'], 'description': c['description'],
                   'page_name': c['page_name'], 'bwiki_link': c['bwiki_link']}
                  for c in cards],
        'container_details': details,
    }
    snapshot_path.parent.mkdir(parents=True, exist_ok=True)
    snapshot_path.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2),
                             encoding='utf-8')
    log(f'快照已写入：{snapshot_path}')
    return snapshot


# ══════════════════════════════════════════════════════════════
# 容器特性描述渲染
# ══════════════════════════════════════════════════════════════

def render_container_desc(detail, retained):
    """容器描述 = nrc 详情页重建 + 追加保留行（保留行置于末尾并收尾「。」）。"""
    text = bc.render_nrc_feature_description(detail)
    if not retained:
        return text
    lines = text.split('\n')
    if lines and lines[-1].endswith('。'):
        lines[-1] = lines[-1][:-1] + '；'
    for i, r in enumerate(retained):
        lines.append(r + ('。' if i == len(retained) - 1 else '；'))
    return '\n'.join(lines)


# ══════════════════════════════════════════════════════════════
# 比对
# ══════════════════════════════════════════════════════════════

def build_plan(conn, snapshot):
    """生成更新计划：updates / same / ambiguous / db_only / nrc_only。"""
    cur = conn.cursor()
    rows = cur.execute(
        'SELECT trait_id, trait_uid, trait_name, description, is_effect_container '
        'FROM traits ORDER BY trait_id').fetchall()

    by_name = {}
    for r in rows:
        by_name.setdefault(r[2], []).append(r)

    nrc_by_name = {}
    for c in snapshot['cards']:
        nrc_by_name.setdefault(c['trait_name'], []).append(c)

    updates, same, ambiguous, db_only, nrc_only = [], [], [], [], []

    for name, drows in by_name.items():
        ncards = nrc_by_name.get(name) or []
        if not ncards:
            db_only.append({'name': name,
                            'ids': [r[0] for r in drows]})
            continue
        if len(drows) > 1 or len(ncards) > 1:
            ambiguous.append({
                'name': name,
                'db_rows': [{'trait_id': r[0], 'trait_uid': r[1], 'desc': r[3]} for r in drows],
                'nrc_descs': [c['description'] for c in ncards],
            })
            continue

        row = drows[0]
        tid, uid, old, is_cont = row[0], row[1], row[3], row[4]
        cfg = CONTAINERS.get(str(tid))
        if cfg:
            detail = snapshot['container_details'].get(str(tid))
            if not detail:
                raise SystemExit(f'❌ 快照缺少容器详情：{tid} {name}')
            new = render_container_desc(detail, cfg['retained'])
        else:
            new = ncards[0]['description']

        if not new:
            raise SystemExit(f'❌ nrc 文本为空：{tid} {name}')
        if norm_semantic(new) == norm_semantic(old):
            same.append({'trait_id': tid, 'name': name,
                         'note': '语义一致（差异仅为标记/零宽字符）'})
            continue
        updates.append({
            'trait_id': tid, 'trait_uid': uid, 'name': name,
            'is_container': bool(is_cont), 'old': old, 'new': new,
        })

    for name, cards in nrc_by_name.items():
        if name not in by_name:
            nrc_only.append({'name': name,
                             'descs': [c['description'] for c in cards]})

    return updates, same, ambiguous, db_only, nrc_only


# ══════════════════════════════════════════════════════════════
# 标记注入（仅本轮改动行）
# ══════════════════════════════════════════════════════════════

def inject_markers(conn, updates):
    """对 updates 的新描述（纯 nrc 文本）注入 desc_id 标记。

    复用 apply_term_markers 的候选判定，保证口径与全库标记一致；
    仅处理本轮改动的行，不影响其他行。
    """
    cur = conn.cursor()
    terms = load_term_glossary(cur)
    all_term_names = {t['term'] for t in terms if t['term']}
    rules = build_match_index(terms)

    stats = []
    for u in updates:
        cands = find_high_confidence_candidates(u['new'], rules, all_term_names)
        u['new_marked'] = apply_markers_to_description(u['new'], cands)
        stats.append({'trait_id': u['trait_id'], 'name': u['name'],
                      'markers': len(cands),
                      'terms': sorted({c['term'] for c in cands})})
    return terms, stats


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def main():
    ap = argparse.ArgumentParser(description='按 nrc 更新 traits.description')
    ap.add_argument('--db', default=str(DEFAULT_DB), help='目标数据库')
    ap.add_argument('--snapshot', default=str(Path.home() / 'AppData' / 'Local' / 'Temp' / 'nrc_features_snapshot.json'),
                    help='nrc 抓取快照 JSON（存在即复用，不存在则抓取）')
    ap.add_argument('--apply', action='store_true', help='实际写入（默认仅报告）')
    ap.add_argument('--report', default=str(Path.home() / 'AppData' / 'Local' / 'Temp' / 'update_traits_from_nrc_report.json'))
    ap.add_argument('--no-fetch', action='store_true', help='强制使用已有快照，不抓取')
    args = ap.parse_args()

    db_path = Path(args.db)
    snap_path = Path(args.snapshot)
    if not db_path.exists():
        raise SystemExit(f'❌ 数据库不存在：{db_path}')

    log('=' * 70)
    log('按 Bwiki nrc 更新 traits.description')
    log('=' * 70)
    log(f'目标库：{db_path}')
    log(f'模式  ：{"APPLY（写入）" if args.apply else "DRY-RUN（仅报告）"}')

    if snap_path.exists():
        snapshot = json.loads(snap_path.read_text(encoding='utf-8'))
        log(f'复用快照：{snap_path}（fetched_at={snapshot["fetched_at"]}, '
            f'cards={snapshot["feature_count"]}）')
        if args.no_fetch is False and snapshot['feature_count'] == 0:
            raise SystemExit('❌ 快照无效')
    else:
        snapshot = fetch_nrc_snapshot(snap_path)

    conn = sqlite3.connect(db_path)
    try:
        updates, same, ambiguous, db_only, nrc_only = build_plan(conn, snapshot)
        log('')
        log('─' * 70)
        log(f'比对结果：待更新 {len(updates)} / 语义一致 {len(same)} / '
            f'同名冲突 {len(ambiguous)} / 仅DB {len(db_only)} / 仅nrc {len(nrc_only)}')
        log('─' * 70)

        terms, marker_stats = inject_markers(conn, updates)
        ms_by_id = {m['trait_id']: m for m in marker_stats}

        for u in updates:
            m = ms_by_id[u['trait_id']]
            tag = '[容器]' if u['is_container'] else '      '
            log(f'{tag} {u["trait_id"]} {u["name"]}  标记+{m["markers"]}'
                + (f' {m["terms"]}' if m['terms'] else ''))
            if args.apply is False:
                log(f'        旧: {u["old"][:120]}')
                log(f'        新: {u["new_marked"][:200]}')

        if ambiguous:
            log('')
            log('⚠️ 同名冲突（跳过，需人工裁定）：')
            for a in ambiguous:
                log(f'  {a["name"]}：')
                for r in a['db_rows']:
                    log(f'    DB {r["trait_id"]} uid={r["trait_uid"]}: {r["desc"][:80]}')
                for d in a['nrc_descs']:
                    log(f'    nrc: {d[:80]}')
        if db_only:
            log('')
            log('ℹ️ 仅 DB 有（nrc 无此特性）：')
            for d in db_only:
                log(f'  {d["name"]} {d["ids"]}')
        if nrc_only:
            log('')
            log(f'ℹ️ 仅 nrc 有（DB 缺失）：{[d["name"] for d in nrc_only]}')

        report = {
            'time': datetime.now().isoformat(timespec='seconds'),
            'db': str(db_path),
            'apply': bool(args.apply),
            'snapshot_fetched_at': snapshot['fetched_at'],
            'counts': {
                'updates': len(updates), 'same': len(same),
                'ambiguous': len(ambiguous), 'db_only': len(db_only),
                'nrc_only': len(nrc_only),
            },
            'updates': [{k: u[k] for k in ('trait_id', 'trait_uid', 'name',
                                           'is_container', 'old', 'new_marked')} for u in updates],
            'same': same, 'ambiguous': ambiguous,
            'db_only': db_only, 'nrc_only': nrc_only,
            'markers': marker_stats,
            'term_glossaries': len(terms),
        }
        Path(args.report).write_text(json.dumps(report, ensure_ascii=False, indent=2),
                                     encoding='utf-8')
        log('')
        log(f'报告已写入：{args.report}')

        if not args.apply:
            log('')
            log('DRY-RUN 结束，未写入数据库。加 --apply 执行实际写入。')
            return 0

        # ── 写入：备份 → 单事务 → 值校验 ──
        log('')
        log('备份数据库…')
        # 注意：backup_db 的 logger 形参要求 logging.Logger（内部调 logger.log）；
        # 此处不传，走其内部的 print 分支。
        if backup_db(db_path) is None:
            log('❌ 备份失败，中止写入（避免无回滚点）')
            return 2

        try:
            with conn:
                cur = conn.cursor()
                for u in updates:
                    cur_now = cur.execute(
                        'SELECT description, trait_uid FROM traits WHERE trait_id = ?',
                        (u['trait_id'],)).fetchone()
                    if cur_now is None:
                        raise RuntimeError(f'行消失：{u["trait_id"]}')
                    if cur_now[1] != u['trait_uid']:
                        raise RuntimeError(f'trait_uid 变动：{u["trait_id"]}')
                    if cur_now[0] != u['old']:
                        raise RuntimeError(f'描述已被他处改动，中止：{u["trait_id"]}')
                    cur.execute(
                        'UPDATE traits SET description = ? WHERE trait_id = ?',
                        (u['new_marked'], u['trait_id']))
        except Exception as e:
            log(f'❌ 写入失败，已回滚：{e}')
            return 2

        log(f'✓ 写入完成：{len(updates)} 条（trait_uid 未变）')
        return 0
    finally:
        conn.close()


if __name__ == '__main__':
    sys.exit(main() or 0)
