#!/usr/bin/env python3
"""refresh_nrc_assets.py — 依据 nrc 图鉴补齐缺失资产，并向 Dart 真源映射表「只增不改」追加键。

职责边界（2026-09-11 / 09-12 用户拍板，不变）：
  - 本脚本只做三件事：下载缺失资产 → 落盘 → 回写 Dart 真源 map（sprite / head / skills）。
  - ★ DB 只读（仅 SELECT，不写库）。元数据同步归 tools/sync_nrc_meta.py（已完工）。
  - ★ 不改 tools/generate_asset_map_dart.py（它是 Dart 映射表的常规生成器）。

补什么 / 不补什么（用户定案）：
  - sprite 立绘 → assets/images/sprites/pets/*.webp   → petSpriteAssetMap
  - head   头像 → assets/images/icons/pets/head/*.webp → petHeadAssetMap
  - skills 技能图标 → assets/icons/skills/JN_{拼音}.png → skillPinyinMap
  - ★ 不补 head_big（256 高清头像）：nrc 侧无 256 源。缺失项作为数据债在报告单列，
    petHeadBigAssetMap 完全不改；消费端 PetHeadImage 有 head_big→head→sprite 三级
    回退，缺 head_big 不构成功能缺口。

目标文件名规则（与 generate_asset_map_dart.py 的候选链同源）：
  - 基础名 = 候选链首项（家族拼音根 / 家族拼音根_形态拼音）。
  - 去碰撞：若同一基础名被 ≥2 条待下载记录共享，或该名已被既有文件占用，则该组
    每条记录追加 `_f{id}`（既有先例：'黑猫密探|leader|': 'JL_heimaomitan_f5007'）。
  - ★ `_f{id}` 取值优先级：pets.json form.id → DB pet_forms.packet_form_id →
    nrc 卡片 data-id 纯数字（pet_000626 → 626）。前两者皆缺时用 nrc data-id。
  - 技能图标另有既定口径：JN_{normalize_pinyin(技能名)}.png（与现有 553 个 .png 一致）。

回写规则（关键，避免误解）：
  - ★ 只增不改：仅在对应 map 尾部 `};` 之前插入新条目，绝不修改 / 删除 / 重排既有行。
  - ★ 保持 CRLF：目标文件纯 CRLF、无 BOM（134446 字节）。以 newline='' 读写，
    插入块自带 `\r\n`，避免被 Python 通用换行转换破坏。
  - ★ 幂等：目标 key 已存在则跳过（skillPinyinMap 混有长文本键 / S3 首领名，必须跳过）。
  - ★ 目标 Dart 文件【未被 git 跟踪】（已实测 `git ls-files --error-unmatch` 退出码 1）
    ⇒ 追加写无法用 git 回滚。故：先 --dry-run 预览；execute 时记录写入前后 sha256，
    并校验「旧 map 是新 map 的子集」「全文无裸 LF」。

实际实现效果（重要）：
  - --dry-run：不下载、不落盘、不写 Dart，只打印完整计划（每条含目标名 / 来源 URL /
    来源 nrc 卡 / `_f` 取值来源），以及技能新增清单与 Dart 回写行数。
  - --execute：真正下载 + 写 Dart。下载失败项不写入 Dart（避免产生指向不存在文件的映射键），
    并在报告末尾列出。
  - 带缓存的默认运行可离线：BwikiCache 会把图鉴页快照读自
    tools/cache/bwiki/pages/pets/{精灵图鉴,技能图鉴}.html。

用法：
    python tools/refresh_nrc_assets.py --dry-run
    python tools/refresh_nrc_assets.py --execute
    python tools/refresh_nrc_assets.py --dry-run --offline-dir tools/cache/bwiki/pages/pets
    python tools/refresh_nrc_assets.py --execute --no-cache --verbose

依赖：requests / beautifulsoup4 / lxml / pypinyin / Pillow
"""
import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import tempfile
from collections import defaultdict
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8')

TOOLS_DIR = Path(__file__).resolve().parent
PROJ = TOOLS_DIR.parent
sys.path.insert(0, str(TOOLS_DIR))

from bwiki_cache import BwikiCache                                       # noqa: E402
from bwiki_common import (                                               # noqa: E402
    NRC_URL_PETS, NRC_URL_SKILLS,
    convert_image_to_webp, create_session, download_file, fetch_page,
    normalize_pinyin, parse_nrc_pet_catalog, parse_nrc_skill_catalog,
    setup_logging,
)

# ── 路径常量 ──
DEFAULT_DB = PROJ / '.dev_data' / 'loy_showdown.sqlite'   # 真实库（项目根 loy_showdown.sqlite 已不存在）
PETS_JSON = PROJ / 'assets' / 'seed_data' / 'pets.json'   # form.id 来源（全局唯一）
DART_FILE = Path(r'd:\VSCodeWorkspace\loy_showdown_reference\lib\data\pet_asset_map.dart')
DEFAULT_OFFLINE = PROJ / 'tools' / 'cache' / 'bwiki' / 'pages' / 'pets'
SKILLS_DIR = PROJ / 'assets' / 'icons' / 'skills'

# 类别 → (资源目录, 文件名前缀)
CATS = {
    'sprite': (PROJ / 'assets' / 'images' / 'sprites' / 'pets', 'JL_'),
    'head': (PROJ / 'assets' / 'images' / 'icons' / 'pets' / 'head', 'headicon_'),
    'head_big': (PROJ / 'assets' / 'images' / 'icons' / 'pets' / 'head_big',
                 'headicon_256_'),
}
CAT_MAPS = {'sprite': 'petSpriteAssetMap', 'head': 'petHeadAssetMap',
            'head_big': 'petHeadBigAssetMap'}
DART_MAP_ORDER = ['petSpriteAssetMap', 'petHeadAssetMap', 'petHeadBigAssetMap',
                  'traitPinyinMap', 'skillPinyinMap']
ACTIVE_CATS = ('sprite', 'head')   # 实际补齐的类别（head_big 只统计不补）
SKILL_MAP_NAME = 'skillPinyinMap'
EDIT_MAPS = ['petSpriteAssetMap', 'petHeadAssetMap', 'skillPinyinMap']

# ══════════════════════════════════════════════════════════════
# 候选链（逐字复刻 generate_asset_map_dart.py 的权威算法）
# ══════════════════════════════════════════════════════════════

# 历史拼写遗留：这些精灵的真源资产并非标准拼音，需按既有文件硬对齐
PINYIN_OVERRIDES = {
    '魔力猫': 'molimiao', '海豹船长': 'haibaochuangzhang', '爆焰喷喷': 'baoyanpengpeng',
    '学院呱呱': 'xueyuanguagua', '帕尔萨斯': 'paersasi2', '小鼠獭': 'xiaoshulan',
    '幽冥眼': 'youmingzhiyan', '秩序鱿墨': 'zhixumoyu', '蓝珠天鹅': 'lanzhutianer',
    '春兔': 'chuntuxiaozi', '治愈兔': 'zhiyuhuowa', '奇丽果': 'qilihua_boss',
    '圣剑骑士': 'shengjianX_shouling', '伊兰龙': 'yilanyalong_shouling',
    '千棘海针': 'qianjikui_shouling', '恶魔狼王': 'emolang_shouling',
    '鸭吉吉国王': 'yajiji_shouling',
}


# 零宽字符清理（对齐 generate_asset_map_dart.ZERO_WIDTH_RE）
ZERO_WIDTH_RE = re.compile(r'[\u200b-\u200d\ufeff]')


def normalize_pet_name(name: str) -> str:
    """名称归一化：去零宽字符 + 罗马数字转拉丁字母。

    与 generate_asset_map_dart.normalize_name 对齐——必须在转拼音**之前**执行，
    否则 '圣剑-Ⅹ' 会得到 'shengjian-ⅹ'（Unicode 小写罗马数字），
    而真源约定是 'shengjian-x'（见 petSpriteAssetMap 既有键 'JL_shengjian-x'）。
    """
    return n(ZERO_WIDTH_RE.sub('', name or ''))


def py(name: str) -> str:
    """精灵名 → 拼音（先查历史覆盖表，再走标准归一化）。"""
    if name in PINYIN_OVERRIDES:
        return PINYIN_OVERRIDES[name]
    return normalize_pinyin(normalize_pet_name(name))


def candidate_chain(row, primary_by_pno):
    """DB 行 → (候选基础名列表, specific_count)。

    specific_count 表示列表前 N 项属于「专属候选」（命中即视为该形态已有专属文件）；
    其余为通用回退候选（命中只能算复用，不能算专属）。
    """
    pet_py = py(row['pet_name'])
    pno = row['pokedex_no']
    ft = row['form_type']
    form_name = row['form_name']
    base_py = py(primary_by_pno.get(pno, row['pet_name']))
    if ft == 'default':
        fp = py(form_name) if form_name else ''
        if fp:
            return [f'{pet_py}_{fp}', pet_py], 1
        return [pet_py], 1
    if ft == 'leader':
        return [pet_py, f'{base_py}_shouling', f'{pet_py}_shouling', base_py], 3
    if ft == 'variant':
        fp = py(form_name) if form_name else ''
        if fp:
            variants = [fp]
            if fp.endswith('xingtai'):
                variants.append(fp[:-len('xingtai')])   # 去「形态」后缀的旧命名
            return [f'{pet_py}_{v}' for v in variants] + [pet_py, f'{pet_py}_yidi'], len(variants)
        return [pet_py], 1
    return [], 0


def first_existing(stems, cands):
    for c in cands:
        if c in stems:
            return c
    return None


def is_specific_hit(stems, cands, n_specific):
    return first_existing(stems, cands[:n_specific]) is not None


# ══════════════════════════════════════════════════════════════
# DB 行 ↔ nrc 卡片 匹配（定稿算法，实测 617/620）
# ══════════════════════════════════════════════════════════════

ROMAN = {'ⅰ': 'i', 'ⅱ': 'ii', 'ⅲ': 'iii', 'ⅳ': 'iv', 'ⅴ': 'v', 'ⅵ': 'vi',
         'ⅶ': 'vii', 'ⅷ': 'viii', 'ⅸ': 'ix', 'ⅹ': 'x', 'ⅺ': 'xi', 'ⅻ': 'xii',
         'Ⅰ': 'I', 'Ⅱ': 'II', 'Ⅲ': 'III', 'Ⅳ': 'IV', 'Ⅴ': 'V', 'Ⅵ': 'VI',
         'Ⅶ': 'VII', 'Ⅷ': 'VIII', 'Ⅸ': 'IX', 'Ⅹ': 'X', 'Ⅺ': 'XI', 'Ⅻ': 'XII'}
FORM_MARK_TO_TYPE = {'原始形态': 'default', '地区形态': 'variant', '首领形态': 'leader'}
GENERIC_FORM_MARKS = ('本来的样子', '原始形态')


def n(s: str) -> str:
    """罗马数字归一化（Ⅰ-Ⅻ → I-XII）。"""
    s = (s or '').strip()
    for u, a in ROMAN.items():
        s = s.replace(u, a)
    return s


def nf(s: str) -> str:
    """形态名归一化：通用形态标记（本来的样子 / 原始形态）视为「无形态名」。"""
    s = n(s)
    return '' if s in GENERIC_FORM_MARKS else s


def match_rows_to_cards(rows, cards):
    """DB 行 → nrc 卡 1:1 绑定。返回 {form_uid: card}。

    两级：① 按（图鉴号/名称/形态）多级索引严格命中；② 残差按图鉴号 1:1 配对。
    """
    idx = defaultdict(list)
    for r in rows:
        pno, nm = r['pokedex_no'], n(r['pet_name'])
        ft, fn = r['form_type'], nf(r['form_name'])
        keys = [(pno, nm, ft, fn)]
        keys += ([(pno, nm, fn), (nm, fn)] if fn
                 else [(pno, nm, ''), (nm, ''), (nm, ft, '')])
        for k in keys:
            idx[k].append(r['form_uid'])

    used, hits = set(), {}
    for cd in cards:
        pno, nm = cd['pokedex_no'], n(cd['pet_name'])
        ft = FORM_MARK_TO_TYPE.get(cd['form_mark'], 'default')
        fn = nf(cd['form_name_raw'])
        keys = ([(pno, nm, ft, fn), (pno, nm, fn), (nm, fn)] if fn
                else [(pno, nm, ft, ''), (pno, nm, ''), (nm, ''), (nm, ft, '')])
        for k in keys:
            hit = next((u for u in idx.get(k, []) if u not in used), None)
            if hit:
                used.add(hit)
                hits[hit] = cd
                break

    # 残差：同一图鉴号下卡与行各只剩 1 条时兜底配对
    matched = {id(c) for c in hits.values()}
    cards_by_pno, rows_by_pno = defaultdict(list), defaultdict(list)
    for cd in cards:
        if id(cd) not in matched:
            cards_by_pno[cd['pokedex_no']].append(cd)
    for r in rows:
        if r['form_uid'] not in used:
            rows_by_pno[r['pokedex_no']].append(r)
    for pno, lc in cards_by_pno.items():
        lr = rows_by_pno.get(pno, [])
        if len(lc) == 1 and len(lr) == 1:
            hits[lr[0]['form_uid']] = lc[0]
    return hits


# ══════════════════════════════════════════════════════════════
# Dart map 解析 / 写入（保持 CRLF、只增不改）
# ══════════════════════════════════════════════════════════════

_MAP_LINE_RE = re.compile(
    r"^\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'\s*,?\s*$", re.M)


def read_text_keep_eol(path: Path) -> str:
    """读取文本但保留原始换行（newline='' 阻止通用换行转换，CRLF 不被改写为 LF）。"""
    with open(path, 'r', encoding='utf-8', newline='') as f:
        return f.read()


def parse_map(text: str, map_name: str) -> dict:
    """从 Dart 源码解析指定 const Map 的 key→value（不做反转义，比对用原文）。"""
    m = re.search(r'const Map<String, String> %s = \{' % re.escape(map_name), text)
    if not m:
        return {}
    end = text.find('\n};', m.end())
    body = text[m.end():end] if end >= 0 else ''
    return dict(_MAP_LINE_RE.findall(body))


def map_insert_pos(text: str, map_name: str):
    """返回该 map 尾行 `};` 的起始下标（即插入点）；找不到返回 None。"""
    m = re.search(r'const Map<String, String> %s = \{' % re.escape(map_name), text)
    if not m:
        return None
    idx = text.find('\n};', m.end())
    return None if idx < 0 else idx + 1


def esc(s: str) -> str:
    """Dart 单引号字符串转义（与 generate_asset_map_dart.py 同口径）。"""
    return s.replace('\\', '\\\\').replace("'", "\\'")


def render_dart(old_text: str, edits: dict) -> str:
    """按 {map_name: [(key, value), ...]} 生成新文本（仅在尾部 `};` 前插入）。"""
    new = old_text
    for map_name in DART_MAP_ORDER:
        entries = edits.get(map_name) or []
        if not entries:
            continue
        pos = map_insert_pos(new, map_name)
        if pos is None:
            raise RuntimeError('未找到 %s 的尾部锚点（\\n};），中止写入' % map_name)
        block = ''.join("  '%s': '%s',\r\n" % (esc(k), esc(v)) for k, v in entries)
        new = new[:pos] + block + new[pos:]
    return new


def verify_dart(old_text: str, new_text: str, edits: dict) -> None:
    """写入前自检：无裸 LF、旧 map 均为新 map 子集（只增不改）。"""
    n_lf, n_crlf = new_text.count('\n'), new_text.count('\r\n')
    if n_lf != n_crlf:
        raise RuntimeError(f'换行校验失败：LF={n_lf} 与 CRLF={n_crlf} 不相等（出现裸 LF）')
    for map_name in DART_MAP_ORDER:
        old_map = parse_map(old_text, map_name)
        new_map = parse_map(new_text, map_name)
        missing = [k for k, v in old_map.items() if new_map.get(k) != v]
        if missing:
            raise RuntimeError(f'{map_name} 原有条目被改动（只增不改被破坏）: {missing[:5]}')
    added = sum(len(v) for v in edits.values())
    print(f'  [自检] 换行纯 CRLF；旧 map 全部保留；本次新增 {added} 行')


# ══════════════════════════════════════════════════════════════
# 资产落盘
# ══════════════════════════════════════════════════════════════

def _save_webp(url, dst: Path, logger, cache, dry_run) -> bool:
    """下载 → 转 webp（dst 已存在且非空则跳过；dry_run 不落盘直接返回 True）。"""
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
    """下载 png（不转码：Web/Android 均按 .png 拼路径）。"""
    if dst.exists() and dst.stat().st_size > 0:
        return True
    if dry_run:
        return True
    return download_file(url, str(dst), True, logger, cache=cache)


# ══════════════════════════════════════════════════════════════
# 规划：缺失键分类 + 去碰撞命名
# ══════════════════════════════════════════════════════════════

def resolve_fid(dart_key, packet_form_id, data_id, form_id_by_key):
    """解析 `_f{id}` 的 id：pets.json form.id → DB packet_form_id → nrc data-id 数字。"""
    fid = form_id_by_key.get(dart_key)
    if isinstance(fid, int) and fid > 0:
        return fid, 'pets.json'
    if packet_form_id not in (None, ''):
        try:
            v = int(packet_form_id)
            if v > 0:
                return v, 'db.packet_form_id'
        except (TypeError, ValueError):
            pass
    digits = re.sub(r'\D', '', data_id or '')
    if digits:
        return int(digits), 'nrc.data-id'
    return None, None


def plan_category(cat, rows, dart_map, hits, form_id_by_key):
    """规划单个类别：缺失键 → 复用存量 / 需下载 / 各类异常。"""
    prefix = CATS[cat][1]
    stems = {f.stem for f in CATS[cat][0].glob('*.webp')}
    reuse, download, nocd, nourl, noline = [], [], [], [], []
    for r in rows:
        key = f"{r['pet_name']}|{r['form_type']}|{r['form_name'] or ''}"
        if key in dart_map:
            continue
        chain, n_specific = candidate_chain(r, PRIMARY_BY_PNO)
        if not chain:
            noline.append(key)
            continue
        cands_full = [prefix + c for c in chain]
        if is_specific_hit(stems, cands_full, n_specific):
            reuse.append({'key': key, 'value': first_existing(stems, cands_full)})
            continue
        cd = hits.get(r['form_uid'])
        if cd is None:
            nocd.append(key)
            continue
        url = cd['sprite_url'] if cat == 'sprite' else cd['head_icon_url']
        if not url:
            nourl.append(key)
            continue
        fid, fid_src = resolve_fid(key, r['packet_form_id'], cd['data_id'],
                                   form_id_by_key)
        download.append({'key': key, 'target': chain[0], 'url': url,
                         'nrc_pet': cd['pet_name'], 'nrc_form': cd['form_name_raw'],
                         'fid': fid, 'fid_src': fid_src})
    return {'stems': stems, 'reuse': reuse, 'download': download,
            'nocd': nocd, 'nourl': nourl, 'noline': noline}


def decollide(items, cat):
    """对同名目标去碰撞：组内 ≥2 条 或 名字已被既有文件占用 → 全组追加 `_f{id}`。"""
    prefix = CATS[cat][1]
    stems = {f.stem for f in CATS[cat][0].glob('*.webp')}
    groups = defaultdict(list)
    for it in items:
        groups[it['target']].append(it)
    renamed, dropped, seen = [], [], {}
    for target, group in groups.items():
        occupied = f'{prefix}{target}' in stems
        if len(group) < 2 and not occupied:
            chosen = group
        else:
            chosen = []
            for it in group:
                if it['fid'] is None:
                    dropped.append(it)   # 无 id 可用 → 无法唯一命名，跳过
                    continue
                it['target'] = f"{target}_f{it['fid']}"
                chosen.append(it)
            renamed.extend(chosen)
        for it in chosen:
            value = f"{prefix}{it['target']}"
            if value in seen:
                dropped.append(it)      # 同值重复（异常）→ 跳过
                continue
            seen[value] = it
    return renamed, dropped


# ══════════════════════════════════════════════════════════════
# 技能图标
# ══════════════════════════════════════════════════════════════

def plan_skills(cur, skill_cards, dart_skill_map):
    """DB 技能名 → 缺图标清单（消费端回退链：skillPinyinMap 拼音 → normalize_pinyin）。"""
    names = [r[0] for r in cur.execute(
        'SELECT DISTINCT name FROM skills ORDER BY name')]
    by_name = {}
    for c in skill_cards:
        by_name.setdefault(c['name'], c)
    stems = {f.stem for f in SKILLS_DIR.glob('JN_*.png')}
    have, missing = 0, []
    for nm in names:
        mapped = dart_skill_map.get(nm)
        std = normalize_pinyin(nm)
        cands = [c for c in (mapped, std) if c]
        if any(f'JN_{c}' in stems for c in cands):
            have += 1
            continue
        missing.append({
            'name': nm,
            'std_pinyin': std,
            # 已在 skillPinyinMap 的：按映射拼音补文件（不新增键）；否则新增键 + 文件
            'file_pinyin': mapped or std,
            'add_key': not mapped,
            'card': by_name.get(nm),
        })
    return names, stems, have, missing


# ══════════════════════════════════════════════════════════════
# 主流程
# ══════════════════════════════════════════════════════════════

def load_html(session, url, names, logger, cache, offline_dir):
    """按「--offline-dir 快照 → 网络（自动命中 BwikiCache 本地快照）」取页面。"""
    if offline_dir:
        for nm in names:
            p = Path(offline_dir) / nm
            if p.exists():
                logger.info(f'  离线快照命中: {p}')
                return p.read_text(encoding='utf-8')
        logger.warning(f'  离线快照缺失（回退网络）: {offline_dir}')
    return fetch_page(session, url, logger, cache=cache)


PRIMARY_BY_PNO = {}   # 图鉴号 → 主形态精灵名（模块级，供 candidate_chain 复用）


def run(args) -> int:
    logger = setup_logging(args.verbose, 'refresh_nrc_assets')
    mode = 'DRY-RUN（不下载/不落盘/不写 Dart）' if args.dry_run else 'EXECUTE'
    logger.info('=' * 70)
    logger.info(f'nrc 资产补齐（sprite / head / skills）— {mode}')
    logger.info('=' * 70)

    db, dart_path = Path(args.db), Path(args.dart)
    for p, label in ((db, '数据库'), (dart_path, 'Dart 映射表')):
        if not p.exists():
            logger.error(f'{label}不存在: {p}')
            return 1

    # ── 输入：Dart 真源 ──
    dart_text = read_text_keep_eol(dart_path)
    dart_maps = {name: parse_map(dart_text, name) for name in DART_MAP_ORDER}
    logger.info(f'\n[1] 输入')
    logger.info(f'  Dart: {dart_path}')
    for name in DART_MAP_ORDER:
        logger.info(f'    {name}: {len(dart_maps[name])} 条')
    logger.info(f'  DB  : {db}')

    # ── 输入：DB（只读）──
    conn = sqlite3.connect(str(db), timeout=30)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    try:
        rows = list(cur.execute(
            'SELECT form_uid, pokedex_no, pet_name, form_type, form_name, '
            'packet_form_id FROM pet_forms ORDER BY pokedex_no, form_name'))
        logger.info(f'  pet_forms: {len(rows)} 行')

        # ── 输入：nrc 图鉴页 ──
        session = create_session()
        cache = None if args.no_cache else BwikiCache(logger=logger)
        if cache is not None:
            logger.info(f'  缓存目录: {cache.cache_dir}')
        pets_html = load_html(session, NRC_URL_PETS, ['精灵图鉴.html', 'pets.html'],
                              logger, cache, args.offline_dir)
        if not pets_html:
            logger.error('精灵图鉴页获取失败，终止')
            return 1
        cards = parse_nrc_pet_catalog(pets_html)
        hits = match_rows_to_cards(rows, cards)
        logger.info(f'  nrc 精灵卡: {len(cards)}；匹配命中 DB 行: {len(hits)}/{len(rows)}')

        PRIMARY_BY_PNO.clear()
        for r in rows:
            if r['form_type'] == 'default' and r['pokedex_no'] not in PRIMARY_BY_PNO:
                PRIMARY_BY_PNO[r['pokedex_no']] = r['pet_name']

        # ── 输入：pets.json form.id ──
        form_id_by_key = {}
        if PETS_JSON.exists():
            with open(PETS_JSON, encoding='utf-8') as f:
                pets_data = json.load(f)
            for p in pets_data.get('pets', []):
                for fm in p.get('forms') or []:
                    key = (f"{fm.get('pet_name')}|{fm.get('form_type')}|"
                           f"{fm.get('form_name') or ''}")
                    fid = fm.get('id')
                    if isinstance(fid, int) and fid > 0:
                        form_id_by_key[key] = fid
        logger.info(f'  pets.json form.id 索引: {len(form_id_by_key)} 条')

        # ── [2] 逐类别规划 ──
        edits = {name: [] for name in EDIT_MAPS}
        plans = {}
        logger.info('\n[2] 缺失键规划')
        for cat in CATS:
            plan = plan_category(cat, rows, dart_maps[CAT_MAPS[cat]], hits,
                                 form_id_by_key)
            plans[cat] = plan
            n_missing = (len(plan['reuse']) + len(plan['download'])
                         + len(plan['nocd']) + len(plan['nourl']) + len(plan['noline']))
            logger.info(f'\n  ── {cat}（{CAT_MAPS[cat]}）──')
            logger.info(f'    缺失键 {n_missing} = 可复用存量 {len(plan["reuse"])}'
                        f' + 需下载 {len(plan["download"])}'
                        f' + 无匹配卡 {len(plan["nocd"])}'
                        f' + 卡无图 {len(plan["nourl"])}'
                        f' + 无候选链 {len(plan["noline"])}')
            if cat == 'head_big':
                logger.info('    ★ 用户定案：不补 head_big（nrc 无 256 源）→ 仅登记数据债，'
                            '不下载、不写 petHeadBigAssetMap')
                if plan['nocd']:
                    logger.info(f'    数据债·无匹配卡 {len(plan["nocd"])}: '
                                f'{plan["nocd"]}')
                continue

            # 去碰撞命名
            renamed, dropped = decollide(plan['download'], cat)
            if renamed:
                logger.info(f'    去碰撞（追加 _f{{id}}）: {len(renamed)} 条')
            for it in dropped:
                logger.warning(f'    去碰撞丢弃（无法唯一命名）: {it["key"]} -> {it["target"]}')
            plan['download'] = plan['download']
            for it in plan['reuse']:
                edits[CAT_MAPS[cat]].append((it['key'], it['value']))

            # ── 下载 + 落盘 ──
            prefix, dest_dir = CATS[cat][1], CATS[cat][0]
            failed = []
            for it in plan['download']:
                value = prefix + it['target']
                dst = dest_dir / f'{value}.webp'
                if _save_webp(it['url'], dst, logger, cache, args.dry_run):
                    edits[CAT_MAPS[cat]].append((it['key'], value))
                else:
                    failed.append(it)
            if args.dry_run:
                for it in plan['reuse']:
                    logger.info(f'    [复用] {it["key"]:38s} -> {it["value"]}')
                for it in plan['download']:
                    logger.info(f'    [下载] {it["key"]:38s} -> {prefix}{it["target"]}'
                                f'  (nrc {it["nrc_pet"]}/{it["nrc_form"] or "-"}'
                                f'  fid={it["fid"]}<{it["fid_src"]}>)')
            else:
                logger.info(f'    已落盘 {len(plan["download"]) - len(failed)}'
                            f' / 失败 {len(failed)}')
            for it in failed:
                logger.warning(f'    下载失败: {it["key"]} <- {it["url"]}')

        # ── [3] 技能图标 ──
        logger.info('\n[3] 技能图标（skills → assets/icons/skills/JN_*.png）')
        skills_html = load_html(session, NRC_URL_SKILLS, ['技能图鉴.html', 'skills.html'],
                                logger, cache, args.offline_dir)
        if not skills_html:
            logger.error('技能图鉴页获取失败；跳过技能段（不影响 sprite/head）')
        else:
            skill_cards = parse_nrc_skill_catalog(skills_html)
            names, stems, have, missing = plan_skills(
                cur, skill_cards, dart_maps[SKILL_MAP_NAME])
            logger.info(f'    DB 技能名 {len(names)}；已有 JN_*.png {len(stems)}'
                        f'（命中 {have}）；缺图标 {len(missing)}')
            sk_failed = []
            for m in missing:
                card = m['card']
                if card is None:
                    sk_failed.append((m, 'nrc 无同名技能卡'))
                    continue
                if not card['icon_url']:
                    sk_failed.append((m, 'nrc 卡无图标 URL'))
                    continue
                dst = SKILLS_DIR / f'JN_{m["file_pinyin"]}.png'
                if _save_png(card['icon_url'], dst, logger, cache, args.dry_run):
                    if m['add_key']:
                        edits[SKILL_MAP_NAME].append((m['name'], m['file_pinyin']))
                else:
                    sk_failed.append((m, '下载失败'))
            if args.dry_run:
                for m in missing:
                    tag = '' if m['add_key'] else '（已在 map，仅补文件）'
                    logger.info(f'    [技能] {m["name"]:10s} -> JN_{m["file_pinyin"]}.png'
                                f'{tag}')
            else:
                logger.info(f'    技能落盘 {len(missing) - len(sk_failed)}'
                            f' / 失败 {len(sk_failed)}')
            for m, why in sk_failed:
                logger.warning(f'    技能异常: {m["name"]} —— {why}')

        # ── [4] Dart 回写 ──
        logger.info('\n[4] Dart 回写（只增不改 · 保持 CRLF · 跳过已存在 key）')
        final_edits = {}
        for map_name in EDIT_MAPS:
            existing = dart_maps[map_name]
            dedup, skipped = {}, 0
            for k, v in edits[map_name]:
                if k in existing or k in dedup:
                    skipped += 1
                    continue
                dedup[k] = v
            final_edits[map_name] = list(dedup.items())
            logger.info(f'    {map_name}: 新增 {len(final_edits[map_name])}'
                        f'（跳过已存在/重复 {skipped}）')
            for k, v in final_edits[map_name]:
                logger.info(f'      + {k!r}: {v!r}')

        if not any(final_edits.values()):
            logger.info('\n无新增键，Dart 未改动。')
        elif args.dry_run:
            logger.info('\n[预览] dry-run：未写入 Dart。')
        else:
            old_sha = hashlib.sha256(dart_text.encode('utf-8')).hexdigest()
            new_text = render_dart(dart_text, final_edits)
            verify_dart(dart_text, new_text, final_edits)
            tmp = dart_path.parent / (dart_path.name + '.tmp')
            with open(tmp, 'w', encoding='utf-8', newline='') as f:
                f.write(new_text)
            os.replace(tmp, dart_path)
            new_sha = hashlib.sha256(new_text.encode('utf-8')).hexdigest()
            logger.info(f'\n  Dart 已写入: {dart_path}')
            logger.info(f'    sha256 {old_sha[:16]} → {new_sha[:16]}'
                        f'（{len(dart_text)} → {len(new_text)} 字符）')
    finally:
        conn.close()

    logger.info('\n' + '=' * 70)
    if args.dry_run:
        logger.info('预览完成。确认后执行: python tools/refresh_nrc_assets.py --execute')
    else:
        logger.info('nrc 资产补齐完成。')
    logger.info('=' * 70)
    return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser(
        description='nrc 资产补齐（下载缺失 sprite/head/skills + 回写 Dart map；DB 只读）')
    parser.add_argument('--dry-run', action='store_true', help='预览模式（不下载、不落盘、不写 Dart）')
    parser.add_argument('--execute', action='store_true', help='执行模式（下载 + 写 Dart）')
    parser.add_argument('--db', default=str(DEFAULT_DB), help=f'数据库路径（默认 {DEFAULT_DB}）')
    parser.add_argument('--dart', default=str(DART_FILE), help=f'Dart 映射表路径（默认 {DART_FILE}）')
    parser.add_argument('--offline-dir', default=None,
                        help='本地 HTML 快照目录（含 精灵图鉴.html / 技能图鉴.html），优先于网络')
    parser.add_argument('--no-cache', action='store_true', help='禁用 Bwiki 页面/资源缓存')
    parser.add_argument('--verbose', action='store_true', help='DEBUG 级日志')
    args = parser.parse_args()
    if not args.dry_run and not args.execute:
        parser.print_help()
        sys.exit(1)
    sys.exit(run(args))
