"""nrc 元数据同步：游戏描述图鉴 / 特性图鉴 → 项目 DB（term_glossaries 三列 / traits / trait_pets）。

对应 2026-09-11 用户拍板的 6 项决策：
  1. 术语三列：复用 term_glossaries（不新建 mechanics 表），追加 nrc_category /
     nrc_icon_url / nrc_description；原有 description / display_group 保持不动
  2. 特性 ↔ 精灵：新建关联表 trait_pets（以「特性名」为连接键；owner 头像 hash
     反查精灵图鉴小头像，因 Feature_*.png 文件名不唯一、特征 id 与 DB 有 offset）
  3. 新特性：新建 traits 行（trait_id 从 max+1 且 ≥300000 起顺序分配）
  4. 机制图标：仅补空缺（不覆盖已有 icon_path；nrc 无图标者仅记报告）
  5. 特性图标：nrc Feature_*.png → assets/images/icons/traits/trait_{拼音}.webp
  6. 旧站（rocom）解析保留为回退路径；本脚本只走 nrc

数据流（4 段，同一事务）：
  [0] migrate_schema —— 追加 term_glossaries 三列 + 建 trait_pets
  [1] 游戏描述图鉴（54 卡）→ term_glossaries 三列回填 + 机制图标补空缺
  [2] 特性图鉴（242 卡）→ traits icon_id 回填 / 新建 traits 行（+ 图标转 webp）
  [3] 特性所属精灵 → trait_pets 关联（按 (trait_uid, pet_name) 去重）

实际实现效果（重要，避免误解）：
  - 事务用 isolation_level=None + 显式 BEGIN/COMMIT/ROLLBACK 包裹：DDL（ALTER/CREATE）
    也是事务的一部分，故 --dry-run 的 ROLLBACK 会连建表/加列一起回滚（不留痕）。
  - --dry-run 仍会执行全部 SQL（以取得真实 rowcount），但不 下载/写盘 任何图标，
    最后 ROLLBACK；因此预览里的 icon 路径是「计划值」，磁盘上尚无对应文件。
  - nrc 只补空缺：某名词若多行且其中已有 icon_path，已有行不改，只填空行。

用法：
    python tools/sync_nrc_meta.py --dry-run      # 预览（不写库、不落盘）
    python tools/sync_nrc_meta.py --execute      # 执行
    python tools/sync_nrc_meta.py --dry-run --offline-dir <目录>
        # 目录内放 descriptions.html / features.html / pets.html，跳过网络抓取
    python tools/sync_nrc_meta.py --dry-run --no-cache --db <path>

依赖：requests / beautifulsoup4 / lxml / pypinyin / Pillow（图标转 webp）
"""
import argparse
import hashlib
import os
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8')

TOOLS_DIR = Path(__file__).resolve().parent
PROJ = TOOLS_DIR.parent
sys.path.insert(0, str(TOOLS_DIR))

from bwiki_cache import BwikiCache                                    # noqa: E402
from bwiki_common import (                                            # noqa: E402
    NRC_URL_DESCRIPTIONS, NRC_URL_FEATURES, NRC_URL_PETS,
    convert_image_to_webp, create_session, download_file, fetch_page,
    migrate_schema, normalize_pinyin, nrc_image_key,
    parse_nrc_descriptions, parse_nrc_features, parse_nrc_pet_catalog,
    setup_logging,
)

# 真实库：项目根的 loy_showdown.sqlite 已不存在，实际数据在 .dev_data/
DEFAULT_DB = PROJ / '.dev_data' / 'loy_showdown.sqlite'
TRAITS_DIR = PROJ / 'assets' / 'images' / 'icons' / 'traits'
BUFFS_DIR = PROJ / 'assets' / 'icons' / 'buffs'

# 顺序 id 起点（与 merge_bwiki_v37.py / cleanup_orphan_traits.py 口径一致：
# 200000-300000 段被判为 pak_unused，300000+ 为正式顺序段）
TRAIT_ID_SEQUENTIAL_START = 300_000


def derive_trait_uid(trait_name: str, description: str) -> str:
    """nrc 特性 → trait_uid（口径与既有 232 行一致：sha256('名|描述')[:16]）。"""
    return hashlib.sha256(
        f'{trait_name}|{description}'.encode('utf-8')).hexdigest()[:16]


def _read_local(offline_dir, name, logger):
    """从 --offline-dir 读取 {name}.html 快照；缺失返回 None（调用方回退网络）。"""
    if not offline_dir:
        return None
    p = Path(offline_dir) / f'{name}.html'
    if p.exists():
        logger.info(f'  离线快照命中: {p}')
        return p.read_text(encoding='utf-8')
    logger.warning(f'  离线快照缺失（回退网络）: {p}')
    return None


def load_html(session, url, name, logger, cache, offline_dir=None):
    """按「离线快照 → 网络（带缓存）」优先级取页面 HTML。"""
    html = _read_local(offline_dir, name, logger)
    if html is not None:
        return html
    return fetch_page(session, url, logger, cache=cache)


def _save_webp(url, dst: Path, logger, cache, dry_run) -> bool:
    """下载 nrc 图标 → 转 webp（dst 已存在且非空则跳过，不重复下载）。"""
    if dst.exists() and dst.stat().st_size > 0:
        return True
    if dry_run:
        return True
    fd, tmp = tempfile.mkstemp(suffix='.src')
    os.close(fd)
    try:
        if not download_file(url, tmp, True, logger, cache=cache):
            return False
        return convert_image_to_webp(tmp, str(dst))
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def _save_png(url, dst: Path, logger, cache, dry_run) -> bool:
    """下载 nrc 机制图标（png，不转码：Web/Android 均按 .png 拼路径）。"""
    if dst.exists() and dst.stat().st_size > 0:
        return True
    if dry_run:
        return True
    return download_file(url, str(dst), True, logger, cache=cache)


# ══════════════════════════════════════════════════════════════
# [1] 游戏描述图鉴 → term_glossaries 三列 + 机制图标补空缺
# ══════════════════════════════════════════════════════════════

def sync_terms(cur, descs, session, cache, logger, dry_run) -> dict:
    """回填 nrc 三列；机制图标「仅补空缺」（已有 icon_path 的行不动）。

    Returns: 统计 dict（matched / unmatched / no_icon / icon_filled / icon_keep）
    """
    by_term = {}
    for uid, term, grp, ic in cur.execute(
            'SELECT uid, term, display_group, icon_path FROM term_glossaries'):
        by_term.setdefault(term, []).append((uid, grp, ic))

    stat = {'matched': 0, 'unmatched': [], 'no_icon': [],
            'icon_filled': [], 'icon_keep': []}

    for d in descs:
        name = d['name']
        term_rows = by_term.get(name)
        if not term_rows:
            # 库内无此名词（无行可写），仅记报告
            stat['unmatched'].append((name, d['category']))
            continue
        stat['matched'] += 1
        # nrc 官方三列：整名词（含多行）统一回填；不触碰原 description/display_group
        cur.execute(
            'UPDATE term_glossaries SET nrc_category=?, nrc_icon_url=?, '
            'nrc_description=? WHERE term=?',
            (d['category'], d['icon_url'], d['description'], name))

        if not d['icon_url']:
            stat['no_icon'].append(name)
            continue

        # 仅补空缺：逐行检查，icon_path 非空的行保持原值
        filled_any = False
        for uid, grp, ic in term_rows:
            if ic:
                continue
            fname = f'{grp}_{normalize_pinyin(name)}.png'
            if _save_png(d['icon_url'], BUFFS_DIR / fname, logger, cache, dry_run):
                cur.execute('UPDATE term_glossaries SET icon_path=? WHERE uid=?',
                            (fname, uid))
                stat['icon_filled'].append((name, uid, fname))
                filled_any = True
        if not filled_any:
            stat['icon_keep'].append(name)

    return stat


# ══════════════════════════════════════════════════════════════
# [2] 特性图鉴 → traits 图标回填 / 新建行
# ══════════════════════════════════════════════════════════════

def sync_features(cur, features, session, cache, logger, dry_run):
    """按特性名匹配 traits：已有行只补 icon_id（空缺）；未收录者新建 traits 行。

    不覆盖 traits.description（保留项目改写版，nrc 原文仅用于新行/新 uid 派生）。

    Returns: (统计 dict, {特性名: trait_uid})
    """
    by_name = {}
    for tid, tuid, tname, icon in cur.execute(
            'SELECT trait_id, trait_uid, trait_name, icon_id FROM traits'):
        by_name.setdefault(tname, []).append((tid, tuid, icon))

    max_id = cur.execute('SELECT MAX(trait_id) FROM traits').fetchone()[0] or 0
    next_id = max(max_id + 1, TRAIT_ID_SEQUENTIAL_START)

    stat = {'icon_filled': [], 'icon_keep': [], 'no_icon': [],
            'new_traits': [], 'start_id': next_id}
    uid_by_name = {}

    for f in features:
        name = f['trait_name']
        rel = None
        if f['feature_icon_url']:
            pinyin = normalize_pinyin(name)
            rel = f'assets/images/icons/traits/trait_{pinyin}.webp'
            if not _save_webp(f['feature_icon_url'], TRAITS_DIR / f'trait_{pinyin}.webp',
                              logger, cache, dry_run):
                rel = None

        rows = by_name.get(name)
        if rows:
            uid_by_name[name] = rows[0][1]
            if not rel:
                stat['no_icon'].append(name)
                continue
            filled = False
            for tid, _tuid, icon in rows:
                if icon:
                    continue
                cur.execute('UPDATE traits SET icon_id=? WHERE trait_id=?', (rel, tid))
                filled = True
            (stat['icon_filled'] if filled else stat['icon_keep']).append(name)
        else:
            uid = derive_trait_uid(name, f['description'])
            uid_by_name[name] = uid
            cur.execute(
                'INSERT INTO traits (trait_id, trait_uid, trait_name, description, '
                'icon_id, is_effect_container) VALUES (?,?,?,?,?,0)',
                (next_id, uid, name, f['description'], rel))
            stat['new_traits'].append((next_id, uid, name))
            next_id += 1

    return stat, uid_by_name


# ══════════════════════════════════════════════════════════════
# [3] 特性所属精灵 → trait_pets
# ══════════════════════════════════════════════════════════════

def sync_trait_pets(cur, features, pets, uid_by_name, logger, dry_run) -> dict:
    """owner 头像 hash → 精灵图鉴小头像 hash 反查，写 (trait_uid, pet_name) 去重关联。

    注意 14 组 hash 碰撞均为「同 pet_name 多形态」，按 (trait_uid, pet_name)
    去重后形态合并为一行（pet_uid 取主形态，允许为空由后续回填）。
    """
    hash_to_pets = {}
    for p in pets:
        key = nrc_image_key(p.get('head_icon_url') or '')
        if not key:
            continue
        pair = (p.get('pokedex_no'), p.get('pet_name'))
        if pair[1] and pair not in hash_to_pets.setdefault(key, []):
            hash_to_pets[key].append(pair)

    # (pokedex_no, pet_name) → form_uid；ORDER BY 保证取到主形态
    pet_uid_map = {}
    for pokedex_no, pet_name, form_uid in cur.execute(
            'SELECT pokedex_no, pet_name, form_uid FROM pet_forms '
            'ORDER BY is_primary_form DESC'):
        pet_uid_map.setdefault((pokedex_no, pet_name), form_uid)

    now = int(time.time())
    dedup = {}
    unmatched = 0
    for f in features:
        tuid = uid_by_name.get(f['trait_name'])
        if not tuid:
            continue
        for o in f['owners']:
            pairs = hash_to_pets.get(o['key'])
            if not pairs:
                unmatched += 1  # 头像 hash 未反查到精灵（异常，记报告）
                continue
            for pokedex_no, pet_name in pairs:
                dedup[(tuid, pet_name)] = (
                    pet_uid_map.get((pokedex_no, pet_name)), pokedex_no, o['url'])

    for (tuid, pet_name), (pet_uid, pokedex_no, avatar_url) in dedup.items():
        cur.execute(
            'INSERT INTO trait_pets (trait_uid, pet_name, pet_uid, pokedex_no, '
            'avatar_url, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?) '
            'ON CONFLICT(trait_uid, pet_name) DO UPDATE SET '
            'pet_uid=excluded.pet_uid, pokedex_no=excluded.pokedex_no, '
            'avatar_url=excluded.avatar_url, source=excluded.source, '
            'updated_at=excluded.updated_at',
            (tuid, pet_name, pet_uid, pokedex_no, avatar_url, 'nrc', now, now))

    return {'rows': len(dedup), 'unmatched_owner': unmatched}


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def run(args) -> int:
    logger = setup_logging(args.verbose, 'sync_nrc_meta')
    mode = 'DRY-RUN（不写库/不落盘）' if args.dry_run else 'EXECUTE'
    logger.info('=' * 70)
    logger.info(f'nrc 元数据同步 — {mode}')
    logger.info(f'DB: {args.db}')
    logger.info('=' * 70)

    db = Path(args.db)
    if not db.exists():
        logger.error(f'数据库不存在: {db}')
        return 1

    session = create_session()
    cache = None if args.no_cache else BwikiCache(logger=logger)
    if cache is not None:
        logger.info(f'缓存目录: {cache.cache_dir}')

    # isolation_level=None：关闭 sqlite3 的隐式事务管理，改由本脚本显式 BEGIN，
    # 这样 ALTER/CREATE 等 DDL 也纳入事务，--dry-run 的 ROLLBACK 才能完整回滚。
    conn = sqlite3.connect(str(db), timeout=30, isolation_level=None)
    cur = conn.cursor()
    try:
        cur.execute('BEGIN')

        # ── [0] schema 迁移 ──
        logger.info('\n[0] schema 迁移（term_glossaries 三列 + trait_pets）')
        migrate_schema(cur, logger)

        # ── 页面获取 ──
        logger.info('\n[·] 获取 nrc 页面')
        desc_html = load_html(session, NRC_URL_DESCRIPTIONS, 'descriptions',
                              logger, cache, args.offline_dir)
        feat_html = load_html(session, NRC_URL_FEATURES, 'features',
                              logger, cache, args.offline_dir)
        pets_html = load_html(session, NRC_URL_PETS, 'pets',
                              logger, cache, args.offline_dir)
        if not (desc_html and feat_html and pets_html):
            logger.error('页面获取不完整，终止')
            conn.rollback()
            return 1
        descs = parse_nrc_descriptions(desc_html)
        features = parse_nrc_features(feat_html)
        pets = parse_nrc_pet_catalog(pets_html)
        logger.info(f'  解析：游戏描述 {len(descs)} 卡 / 特性 {len(features)} 卡 / '
                    f'精灵 {len(pets)} 卡')

        # ── [1] 术语三列 + 机制图标 ──
        logger.info('\n[1] term_glossaries：nrc 三列回填 + 机制图标补空缺')
        t = sync_terms(cur, descs, session, cache, logger, args.dry_run)
        logger.info(f'  命中名词: {t["matched"]}/{len(descs)}')
        if t['unmatched']:
            logger.warning(f'  库内未收录（无行可写）{len(t["unmatched"])}: '
                           f'{t["unmatched"]}')
        logger.info(f'  机制图标补空缺: {len(t["icon_filled"])} 行 '
                    f'{t["icon_filled"]}')
        logger.info(f'  已有 icon_path（保持不动，仅写 nrc_icon_url）: '
                    f'{len(t["icon_keep"])}')
        if t['no_icon']:
            logger.info(f'  nrc 无图标（无法补）{len(t["no_icon"])}: {t["no_icon"]}')

        # ── [2] 特性图标 / 新建 traits 行 ──
        logger.info('\n[2] traits：特性图标回填 + 未收录特性新建行')
        fstat, uid_by_name = sync_features(cur, features, session, cache,
                                           logger, args.dry_run)
        logger.info(f'  新特性起始 trait_id: {fstat["start_id"]}')
        logger.info(f'  图标回填（原 icon_id 为空）: {len(fstat["icon_filled"])}')
        logger.info(f'  已有 icon_id（保持）: {len(fstat["icon_keep"])}')
        if fstat['no_icon']:
            logger.info(f'  nrc 无图标 {len(fstat["no_icon"])}: {fstat["no_icon"]}')
        logger.info(f'  新建 traits 行 {len(fstat["new_traits"])}:')
        for tid, uid, name in fstat['new_traits']:
            logger.info(f'    + {tid}  {uid}  {name}')

        # ── [3] trait_pets 关联 ──
        logger.info('\n[3] trait_pets：特性 ↔ 精灵 关联（按 (trait_uid, pet_name) 去重）')
        pstat = sync_trait_pets(cur, features, pets, uid_by_name, logger, args.dry_run)
        logger.info(f'  写入关联行: {pstat["rows"]}')
        if pstat['unmatched_owner']:
            logger.warning(f'  头像 hash 未反查到精灵的 owner 数: '
                           f'{pstat["unmatched_owner"]}')

        # ── 提交 / 回滚 ──
        if args.dry_run:
            conn.rollback()
            logger.info('\n[预览] 事务已 ROLLBACK（含建表/加列，不留痕）')
        else:
            conn.commit()
            logger.info('\n事务已 COMMIT')

        # ── 验证（仅 execute 模式查库；预览模式库内无本次数据）──
        if not args.dry_run:
            logger.info('\n[验证]')
            n_term = cur.execute(
                'SELECT COUNT(*) FROM term_glossaries '
                'WHERE nrc_category IS NOT NULL').fetchone()[0]
            n_null_icon = cur.execute(
                'SELECT COUNT(*) FROM traits WHERE icon_id IS NULL OR icon_id=""'
            ).fetchone()[0]
            n_trait = cur.execute('SELECT COUNT(*) FROM traits').fetchone()[0]
            n_tp = cur.execute('SELECT COUNT(*) FROM trait_pets').fetchone()[0]
            logger.info(f'  term_glossaries 已回填 nrc_category: {n_term}')
            logger.info(f'  traits 总行数: {n_trait}（原 232），'
                        f'icon_id 仍为空: {n_null_icon}（原 61）')
            logger.info(f'  trait_pets 总行数: {n_tp}')
    except Exception as e:  # noqa: BLE001 - 单事务保护，异常整体回滚
        conn.rollback()
        logger.error(f'异常，事务已回滚: {e}')
        return 1
    finally:
        conn.close()

    logger.info('\n' + '=' * 70)
    if args.dry_run:
        logger.info('预览完成。确认后执行: python tools/sync_nrc_meta.py --execute')
    else:
        logger.info('nrc 元数据同步完成。')
    logger.info('=' * 70)
    return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='nrc 元数据同步（术语三列/特性/trait_pets）')
    parser.add_argument('--dry-run', action='store_true', help='预览模式（不写库、不落盘）')
    parser.add_argument('--execute', action='store_true', help='执行模式')
    parser.add_argument('--db', default=str(DEFAULT_DB), help=f'数据库路径（默认 {DEFAULT_DB}）')
    parser.add_argument('--offline-dir', default=None,
                        help='本地 HTML 快照目录（含 descriptions/features/pets.html），优先于网络')
    parser.add_argument('--no-cache', action='store_true', help='禁用 Bwiki 页面/资源缓存')
    parser.add_argument('--verbose', action='store_true', help='DEBUG 级日志')
    args = parser.parse_args()
    if not args.dry_run and not args.execute:
        parser.print_help()
        sys.exit(1)
    sys.exit(run(args))
