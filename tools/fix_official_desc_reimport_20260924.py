"""定点修复：19 条伪官方术语描述按官方原文重导（Bwiki 最新值优先）。

背景（CORR-BATTLE-012，2026-09-24）：
2026-07-26 v1.3 术语表批次手写了状态族/印记族/过载共 19 条描述（custom
导入后被迁移合并进 official 记录，source 仍标 official），覆盖了官方原文。
审计比对 term_glossaries vs DESC_NOTE_CONF 确认 19 条文本与官方逐字不一致，
其余 175 条 official 一致、27 条 custom 合法。

数值来源口径（用户 2026-09-24 拍板）：数值差异优先以 Bwiki nrc 最新为准，
不照搬 Dart 旧数值，本地 DESC_NOTE_CONF 提取也须核对。经 Bwiki
「游戏描述图鉴」逐字核对（2026-09-24），本地配置有 2 条滞后，按 Bwiki 覆写：
- desc_1008 寄生：配置「吸收6%生命」→ Bwiki 现行「吸收2%生命」（8%→6%→2% 削弱链）
- desc_1031 龙噬印记：配置「双攻+30%」→ Bwiki 现行「双攻+40%」（2026-09-02 官方调整）
其余 17 条配置与 Bwiki 逐字一致，直接取配置原文。

与 tools/import_term_glossary.py 的区别：
- 本脚本只修 description + related_uids，保留 alias / icon_path /
  display_group / is_real_term / created_at（全量导入器会用 None 覆盖
  这些人工维护字段，故不可用）。
- related_uids 按新官方文本经 import_term_glossary.extract_related_uids
  重新计算（旧值是从伪造文本提取的，已失真）。
- 幂等：重复执行时文本一致即跳过。

写入目标：
- 开发库 .dev_data/loy_showdown.sqlite（权威开发库）
- APK 内置种子 assets/seed_data/seed.db
- assets/seed_data/term_glossaries.json（Web/Windows 消费）+ manifest 校验和

用法：python tools/fix_official_desc_reimport_20260924.py [--dry-run]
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

TARGET_UIDS = [
    'desc_1001', 'desc_1002', 'desc_1004', 'desc_1006', 'desc_1008',
    'desc_1014', 'desc_1018', 'desc_1019', 'desc_1021', 'desc_1022',
    'desc_1023', 'desc_1027', 'desc_1028', 'desc_1030', 'desc_1031',
    'desc_1032', 'desc_1034', 'desc_1035', 'desc_3012',
]

# Bwiki 现行文本覆写（2026-09-24 逐字核对）：本地 DESC_NOTE_CONF 提取滞后条目。
# 其余 17 条配置 = Bwiki，无覆写。
BWIKI_LATEST_OVERRIDES = {
    'desc_1008': '回合结束时，从寄生来源吸收2%生命。（草系精灵免疫此效果）',
    'desc_1031': '<desc_id=3010>印记</>效果，释放3能耗技能后，获得双攻+40%。',
}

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


def load_official() -> dict:
    """uid → 官方行（description 原文 + 重算 related_uids）。"""
    conf = check_path(Path(str(DEFAULT_SOURCE)))
    raw = conf.read_text(encoding='utf-8')
    rows = json.loads(raw)['RocoDataRows']
    out = {}
    for v in rows.values():
        uid = f"desc_{v['id']}"
        if uid in TARGET_UIDS:
            desc = BWIKI_LATEST_OVERRIDES.get(uid, v['desc'])
            related = extract_related_uids(desc)
            out[uid] = {
                'description': desc,
                'related_uids': json.dumps(related, ensure_ascii=False) if related else None,
            }
    missing = set(TARGET_UIDS) - set(out)
    if missing:
        raise SystemExit(f'官方库缺少目标条目: {sorted(missing)}')
    return out


def fix_db(path: Path, official: dict, now_ts: int, dry_run: bool) -> tuple:
    con = sqlite3.connect(check_path(path))
    fixed = skipped = 0
    try:
        rows = con.execute(
            f"SELECT uid, description FROM term_glossaries WHERE uid IN "
            f"({','.join('?' * len(TARGET_UIDS))}) AND source='official'",
            TARGET_UIDS,
        ).fetchall()
        found = {r[0] for r in rows}
        missing = set(TARGET_UIDS) - found
        if missing:
            log.warning('  [%s] 缺失条目(跳过): %s', path.name, sorted(missing))
        with con:
            for uid, old in rows:
                new = official[uid]['description']
                if old == new:
                    skipped += 1
                    continue
                log.info('  [%s] %s\n    旧: %s\n    新: %s',
                         path.name, uid, old[:50], new[:50])
                if not dry_run:
                    con.execute(
                        'UPDATE term_glossaries SET description=?, related_uids=?, updated_at=? '
                        "WHERE uid=? AND source='official'",
                        (new, official[uid]['related_uids'], now_ts, uid),
                    )
                fixed += 1
    finally:
        con.close()
    return fixed, skipped


def sha256_of(path: Path) -> str:
    return hashlib.sha256(check_path(path).read_bytes()).hexdigest()


def fix_json(official: dict, dry_run: bool) -> int:
    data = json.loads(check_path(JSON_PATH).read_text(encoding='utf-8'))
    fixed = 0
    for t in data.get('terms', []):
        uid = t.get('uid')
        if uid in official and t.get('description') != official[uid]['description']:
            log.info('  [json] %s [%s]\n    旧: %s\n    新: %s',
                     uid, t.get('term'), t['description'][:50], official[uid]['description'][:50])
            t['description'] = official[uid]['description']
            if 'related_uids' in t:
                t['related_uids'] = official[uid]['related_uids']
            fixed += 1
    if fixed and not dry_run:
        data['generated_at'] = date.today().isoformat()
        check_path(JSON_PATH).write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        # manifest 校验和同步
        manifest = json.loads(check_path(MANIFEST_PATH).read_text(encoding='utf-8'))
        for entry in manifest.get('files', []):
            if entry.get('path') == 'term_glossaries.json':
                entry['sha256'] = sha256_of(JSON_PATH)
                entry['size'] = JSON_PATH.stat().st_size
        check_path(MANIFEST_PATH).write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        log.info('  [manifest] term_glossaries.json 校验和已更新')
    return fixed


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dry-run', action='store_true', help='只打印不写入')
    args = parser.parse_args()

    official = load_official()
    now_ts = int(datetime.now(timezone.utc).timestamp())
    log.info('官方文本加载: %d/%d 条（含 Bwiki 覆写 %d 条）',
             len(official), len(TARGET_UIDS), len(BWIKI_LATEST_OVERRIDES))

    total_fixed = 0
    for path in DB_PATHS:
        if not path.exists():
            log.warning('跳过不存在的库: %s', path)
            continue
        fixed, skipped = fix_db(path, official, now_ts, args.dry_run)
        log.info('  [%s] 修复=%d 一致跳过=%d', path.name, fixed, skipped)
        total_fixed += fixed
    total_fixed += fix_json(official, args.dry_run)

    log.info('完成: 共修复 %d 处%s', total_fixed, '（dry-run 未写入）' if args.dry_run else '')


if __name__ == '__main__':
    sys.exit(main())
