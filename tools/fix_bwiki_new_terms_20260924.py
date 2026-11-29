"""定点修复②：Bwiki 现行词条全量 diff 后的 10 处收敛（CORR-BATTLE-012 续）。

背景（2026-09-24）：经 MediaWiki API 取 Bwiki「Module:Pets/data/Terms」权威
数据（54 条）与词库全量机械 diff，发现：
- desc_1013 减益：本地 DESC_NOTE_CONF 滞后（缺「引电」列举），按 Bwiki 覆写；
- 4 条 custom 当年因官方无词条而手写，现官方已补正式词条，升级为 official
  （描述以官方原文为主，用户拍板的细化口径以「注意：」尾注保留）：
  choice→3019 选择 / dark_surge→3020 暗涌印记 / electric_induction→3022 引电
  / thunder_weather→3021 雷鸣；
- 5 条官方新词条词库缺失，新增：desc_3018 属性减益 / desc_3023 禁足 /
  desc_3024 木桶状态 / desc_3025 月陨星状态 / desc_3026 透射。

注意（不属本脚本范围）：雷鸣官方现行语义「每回合结束双方获得1层引电」与
引擎现状「电系技能威力+50%（Dart 旧口径）」不一致，已登记 DBT-ENGINE-010，
待引擎批收敛；词条描述按官方现行文本先行。

与 tools/fix_official_desc_reimport_20260924.py 同模式：只动目标条目，
保留 alias / icon_path / display_group / created_at 等人工维护字段；
related_uids 由新文本标记经 extract_related_uids 重算并按
official_desc_id→uid 映射还原为真实 uid。幂等：一致即跳过。

写入目标：开发库 .dev_data/loy_showdown.sqlite、种子 assets/seed_data/seed.db、
assets/seed_data/term_glossaries.json + manifest 校验和。

用法：python tools/fix_bwiki_new_terms_20260924.py [--dry-run]
"""
import argparse
import hashlib
import json
import logging
import sqlite3
import sys
from datetime import date, datetime, timezone
from pathlib import Path

logging.basicConfig(level=logging.INFO, format='%(message)s')
log = logging.getLogger(__name__)

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT / 'tools'))
from import_term_glossary import DEFAULT_SOURCE, extract_related_uids  # noqa: E402

# Bwiki 现行文本（2026-09-24 经 Module:Pets/data/Terms 逐字核对）。
# custom 升级条目 = 官方原文 + 「注意：」尾注（保留用户拍板/施加源细化，
# 语义与官方一致，非臆造）；跨词条引用按词库既有惯例嵌 <desc_id=N> 标记。
UPGRADES = {
    'choice': {
        'official_desc_id': 3019,
        'description': '可以从2个效果中选择1个使用。'
                       '（2个效果视为相同技能，分别记为「<desc_id=9026>明</>」和「<desc_id=9014>暗</>」）',
    },
    'dark_surge': {
        'official_desc_id': 3020,
        'description': '<desc_id=3010>印记</>效果，场上的精灵离场后，更换入场的精灵获得随机5层属性减益。'
                       '注意：可通过"纺纱"施加，或被"诅咒"特性在受击时施加给攻击方；'
                       '印记常驻不消耗，每次离场都按当前层数触发'
                       '（不同于会爆发消耗的<desc_id=3022>引电</>）。',
    },
    'electric_induction': {
        'official_desc_id': 3022,
        'description': '获得2层引电时，立即受到25%生命的电系伤害，并失去2层引电。（电系精灵免疫此效果）'
                       '注意：电系精灵免疫的是爆发伤害，但仍会累积并消耗引电层数。'
                       '与常驻不消耗的<desc_id=3020>暗涌印记</>不同。',
    },
    'thunder_weather': {
        'official_desc_id': 3021,
        'description': '天气为雷鸣时，双方每回合结束获得1层<desc_id=3022>引电</>。（电系精灵免疫此效果）',
    },
}

# desc_1013 减益：本地 config 滞后，按 Bwiki 现行覆写（补「引电」列举）。
OVERRIDES = {
    'desc_1013': '降低属性、技能威力、连击数，以及增加能耗、中毒、灼烧、寄生、冻结、萌化、引电等效果。'
                 '（不包括类型为“印记”、“特性”、“其他”的效果）',
}

# 官方新增词条（Bwiki 有、本地 config 无）：字段对齐同类既有条目
# （desc_3014 属性增益 / desc_1003 脱离 / desc_3013 附加中毒 的取值惯例）。
NEW_ENTRIES = [
    {'uid': 'desc_3018', 'term': '属性减益', 'category': 'mechanic', 'display_group': 'debuff',
     'is_real_term': 0,
     'description': '减益的其中一种类型，指降低物攻、魔攻、物防、魔防、速度的减益。'},
    {'uid': 'desc_3023', 'term': '禁足', 'category': 'status', 'display_group': 'other',
     'is_real_term': 1,
     'description': '处于禁足状态时，精灵无法离场，且无法获得新的禁足状态。'},
    {'uid': 'desc_3024', 'term': '木桶状态', 'category': 'status', 'display_group': 'other',
     'is_real_term': 1,
     'description': '该状态下会隐藏精灵的信息，自己行动或被敌方攻击时解除。'},
    {'uid': 'desc_3025', 'term': '月陨星状态', 'category': 'status', 'display_group': 'other',
     'is_real_term': 1,
     'description': '该状态下会隐藏精灵的信息，自己行动或被敌方攻击时解除。'},
    {'uid': 'desc_3026', 'term': '透射', 'category': 'mechanic', 'display_group': 'other',
     'is_real_term': 1,
     'description': '光系技能，1能耗，对敌方造成60威力物伤。'},
]

DB_PATHS = [
    PROJECT_ROOT / '.dev_data' / 'loy_showdown.sqlite',
    PROJECT_ROOT / 'assets' / 'seed_data' / 'seed.db',
]
JSON_PATH = PROJECT_ROOT / 'assets' / 'seed_data' / 'term_glossaries.json'
MANIFEST_PATH = PROJECT_ROOT / 'assets' / 'seed_data' / 'manifest.json'


def check_path(p: Path) -> Path:
    """安全护栏：每个 I/O 调用点的路径必须解析后仍位于仓库根内。"""
    resolved = Path(p).resolve()
    if not resolved.is_relative_to(PROJECT_ROOT):
        raise SystemExit(f'路径越界，拒绝访问: {p}')
    return resolved


def build_oid_uid_map(terms: list) -> dict:
    """official_desc_id → uid 全量映射（含 90xx 内部 id 与本次新升级条目）。"""
    out = {}
    for t in terms:
        oid = t.get('official_desc_id')
        if oid is not None:
            out[int(oid)] = t['uid']
    for uid, spec in UPGRADES.items():
        out[int(spec['official_desc_id'])] = uid
    for entry in NEW_ENTRIES:
        out[int(entry['uid'][5:])] = entry['uid']
    return out


def resolve_related(desc: str, oid_uid: dict) -> str | None:
    """提取 <desc_id=N> 标记 → 还原为真实 uid 列表（未知 id 丢弃并告警）。"""
    related = []
    for token in extract_related_uids(desc):
        oid = int(token[len('desc_'):])
        uid = oid_uid.get(oid)
        if uid is None:
            log.warning('  related 标记 desc_id=%s 无对应词条，丢弃', oid)
            continue
        if uid not in related:
            related.append(uid)
    return json.dumps(related, ensure_ascii=False) if related else None


def fix_db(path: Path, now_ts: int, dry_run: bool) -> tuple:
    con = sqlite3.connect(check_path(path))
    changed = skipped = 0
    try:
        with con:
            # ① desc_1013 覆写 + ② 4 条 custom 升 official
            for uid, spec in [('desc_1013', {'description': OVERRIDES['desc_1013'],
                                             'official_desc_id': 1013, 'source': 'official'})] + [
                (uid, {'description': spec['description'],
                       'official_desc_id': spec['official_desc_id'], 'source': 'official',
                       'related_uids': spec.get('related_uids')})
                for uid, spec in UPGRADES.items()
            ]:
                row = con.execute(
                    'SELECT description, source FROM term_glossaries WHERE uid=?', (uid,)
                ).fetchone()
                if row is None:
                    log.warning('  [%s] 缺失条目(跳过): %s', path.name, uid)
                    continue
                if row[0] == spec['description'] and row[1] == spec['source']:
                    skipped += 1
                    continue
                log.info('  [%s] %s\n    旧: %s\n    新: %s',
                         path.name, uid, row[0][:50], spec['description'][:50])
                if not dry_run:
                    con.execute(
                        'UPDATE term_glossaries SET description=?, source=?, official_desc_id=?, '
                        'related_uids=?, updated_at=? WHERE uid=?',
                        (spec['description'], spec['source'], spec['official_desc_id'],
                         spec.get('related_uids'), now_ts, uid),
                    )
                changed += 1
            # ③ 5 条新增（存在则跳过，幂等）
            for entry in NEW_ENTRIES:
                exists = con.execute(
                    'SELECT 1 FROM term_glossaries WHERE uid=?', (entry['uid'],)
                ).fetchone()
                if exists:
                    skipped += 1
                    continue
                log.info('  [%s] 新增 %s [%s]', path.name, entry['uid'], entry['term'])
                if not dry_run:
                    con.execute(
                        'INSERT INTO term_glossaries '
                        '(uid, term, description, category, source, official_desc_id, alias, '
                        ' icon_path, related_uids, created_at, updated_at, display_group, '
                        ' is_real_term) '
                        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                        (entry['uid'], entry['term'], entry['description'], entry['category'],
                         'official', int(entry['uid'][5:]), None, None,
                         entry.get('related_uids'), now_ts, now_ts,
                         entry['display_group'], entry['is_real_term']),
                    )
                changed += 1
    finally:
        con.close()
    return changed, skipped


def sha256_of(path: Path) -> str:
    return hashlib.sha256(check_path(path).read_bytes()).hexdigest()


def fix_json(now_ts: int, dry_run: bool) -> int:
    data = json.loads(check_path(JSON_PATH).read_text(encoding='utf-8'))
    terms = data.get('terms', [])
    oid_uid = build_oid_uid_map(terms)
    for spec in UPGRADES.values():
        spec['related_uids'] = resolve_related(spec['description'], oid_uid)
    for entry in NEW_ENTRIES:
        entry['related_uids'] = resolve_related(entry['description'], oid_uid)

    changed = 0
    by_uid = {t['uid']: t for t in terms}
    for uid, spec in [('desc_1013', {'description': OVERRIDES['desc_1013'],
                                     'official_desc_id': 1013})] + [
        (uid, dict(spec)) for uid, spec in UPGRADES.items()
    ]:
        t = by_uid.get(uid)
        if t is None:
            log.warning('  [json] 缺失条目(跳过): %s', uid)
            continue
        if t.get('description') == spec['description'] and t.get('source') == 'official':
            continue
        log.info('  [json] %s [%s]\n    旧: %s\n    新: %s',
                 uid, t.get('term'), t['description'][:50], spec['description'][:50])
        t['description'] = spec['description']
        t['source'] = 'official'
        t['official_desc_id'] = spec['official_desc_id']
        if 'related_uids' in t or spec.get('related_uids'):
            t['related_uids'] = spec.get('related_uids')
        t['updated_at'] = now_ts
        changed += 1
    for entry in NEW_ENTRIES:
        if entry['uid'] in by_uid:
            continue
        log.info('  [json] 新增 %s [%s]', entry['uid'], entry['term'])
        terms.append({
            'uid': entry['uid'], 'term': entry['term'],
            'description': entry['description'], 'category': entry['category'],
            'source': 'official', 'official_desc_id': int(entry['uid'][5:]),
            'alias': None, 'icon_path': None,
            'related_uids': entry.get('related_uids'),
            'created_at': now_ts, 'updated_at': now_ts,
            'display_group': entry['display_group'],
            'is_real_term': entry['is_real_term'],
        })
        changed += 1

    if changed and not dry_run:
        data['total_terms'] = len(terms)
        data['generated_at'] = date.today().isoformat()
        check_path(JSON_PATH).write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        manifest = json.loads(check_path(MANIFEST_PATH).read_text(encoding='utf-8'))
        for item in manifest.get('files', []):
            if item.get('path') == 'term_glossaries.json':
                item['sha256'] = sha256_of(JSON_PATH)
                item['size'] = JSON_PATH.stat().st_size
        check_path(MANIFEST_PATH).write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        log.info('  [manifest] term_glossaries.json 校验和已更新')
    return changed


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dry-run', action='store_true', help='只打印不写入')
    args = parser.parse_args()

    now_ts = int(datetime.now(timezone.utc).timestamp())
    total = fix_json(now_ts, args.dry_run)
    for path in DB_PATHS:
        if not path.exists():
            log.warning('跳过不存在的库: %s', path)
            continue
        changed, skipped = fix_db(path, now_ts, args.dry_run)
        log.info('  [%s] 变更=%d 幂等跳过=%d', path.name, changed, skipped)
        total += changed
    log.info('完成: 共变更 %d 处%s', total, '（dry-run 未写入）' if args.dry_run else '')


if __name__ == '__main__':
    sys.exit(main())
