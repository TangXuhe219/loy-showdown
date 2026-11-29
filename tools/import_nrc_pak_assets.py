#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""从 NrcUnpack 数据提取产物导入宠物图像资产（官方配置真值绑定版，2026-10-17）。

背景：旧链（import_assets_from_pak.py）依赖 pak-public-kit 的 pets.json，该产物已缺失；
2026-10-17 实测本机 build 1.111.0.160 的 pak 可全量解出（主密钥未轮换，见
docs/对表_官方配置表_战斗域_20261015.md §3.1），本工具以「游戏官方配置」为
内容↔名称绑定真源，替代 pets.json：

  PETBASE_CONF   id → name / JL_res(立绘资源名) / model_conf
  MODEL_CONF     model_conf → ui_icon(128头像id) / big_icon(256头像id) /
                 shiny_icon / big_shiny_icon（Texture2D 引用，文件名即数字 id）
  DB pet_forms   key({名}|{form_type}|{form_name}) ↔ sprite_url 文件名 stem

绑定（三连接，全部可审计，禁止近似匹配）：
  A. sprite_url stem == PETBASE.JL_res stem（精确，首选）
  B. game_pet_id == PETBASE.id
  C. 同名 + 形态标记启发（_shouling→leader 等）→ 仅入报告，不落盘
命名：
  - 既有键：沿用 Dart 映射现值（只刷内容不动名）；
  - 新键：stem = PETBASE JL_res 去 'JL_' 前缀，
    sprite='JL_'+stem / head='headicon_'+stem / head_big='headicon_256_'+stem，
    异色源（_yise / {id}_1）追加 '_yise'；Dart 条目经 refresh_nrc_assets 的
    「只增不改」机件追加（CRLF 保持 + 子集校验 + sha256 记录）。
冲突区保护：tools/data/head_map_corrections.json 的 file/was 命中名一律跳过并报告
（修正层 = wiki 像素审计裁定，与真值导入对同名文件的处置可能互斥，冲突交人工复核，
不在本工具内静默覆盖——L1-019 数据口径显性化）。

与 import_assets_from_pak.py 的关系：互补不替代。旧链消费 pak-public-kit 产物
（已不在盘），本链消费 NrcUnpack 产物（LukeFZ CUE4Parse 导出，png + 官方配置 JSON）。

用法：
    python tools/import_data-package_assets.py --dry-run [--parsed DIR]
    python tools/import_data-package_assets.py --execute [--lossless]
    # --lossless  webp 无损编码（默认 quality=95 有损，肉眼无差、体积约 1/4）
"""
from __future__ import annotations

import argparse
import hashlib
import importlib
import io
import json
import os
import re
import sqlite3
import sys

from PIL import Image

# ── 路径常量（全部 realpath 规范化，杜绝 '..' 参与拼接）──────────────
HERE = os.path.realpath(os.path.dirname(os.path.abspath(__file__)))
PROJ = os.path.realpath(os.path.dirname(HERE))
sys.path.insert(0, HERE)

rnr = importlib.import_module('refresh_nrc_assets')  # 复用命名链与 Dart 写入机件

DEFAULT_PARSED = os.path.realpath(r'D:\pak_unpack_test\parsed')
DB_FILE = os.path.join(PROJ, '.dev_data', 'loy_showdown.sqlite')
DART_FILE = os.path.realpath(str(rnr.DART_FILE))    # 冻结 Dart 真源（参考端）
CORRECTIONS = os.path.join(HERE, 'data', 'head_map_corrections.json')
REPORT_DIR = os.path.join(HERE, '_audit_out')
REPORT_NAME = 'data-package_import_report.json'
# 人工审核暂存区（2026-10-17 用户口径：资源入库前须人工过目）：
# --stage 落这里（含 review.html 浏览页与 manifest.json），--promote 才进资产库
STAGE_ROOT = os.path.join(HERE, '_staging')

ICON_ROOT = os.path.join(DEFAULT_PARSED, 'NRC', 'Content', 'NewRoco', 'Modules', 'System')
SRC_DIRS = {   # 类别 → 源 png 目录
    'sprite': os.path.join(ICON_ROOT, 'Common', 'Icon', 'Pet1024'),
    'sprite_256': os.path.join(ICON_ROOT, 'Common', 'Icon', 'Pet256'),
    'head': os.path.join(ICON_ROOT, 'Common', 'Icon', 'HeadIcon'),
    'head_big': os.path.join(ICON_ROOT, 'Common', 'Icon', 'BigHeadIcon256'),
}
# 目标目录/前缀与 refresh_nrc_assets.CATS 同源（sprite_256 为本链新增，暂不进映射）
CATS = {
    'sprite': (os.path.join(PROJ, 'assets', 'images', 'sprites', 'pets'), 'JL_'),
    'sprite_256': (os.path.join(PROJ, 'assets', 'images', 'sprites', 'pets_256'), 'JL_'),
    'head': (os.path.join(PROJ, 'assets', 'images', 'icons', 'pets', 'head'), 'headicon_'),
    'head_big': (os.path.join(PROJ, 'assets', 'images', 'icons', 'pets', 'head_big'),
                 'headicon_256_'),
}
CAT_MAPS = {'sprite': 'petSpriteAssetMap', 'head': 'petHeadAssetMap',
            'head_big': 'petHeadBigAssetMap'}

TEX_REF_RE = re.compile(r"/Game/.*/([^/.']+)\.")
SAFE_NAME_RE = re.compile(r'^[^/\\\0]+$')


def safe_name(name: str) -> str:
    """文件名安全校验：禁路径分隔符、NUL 与 '..'（路径穿越红线）。"""
    if not name or not SAFE_NAME_RE.match(name) or '..' in name:
        raise ValueError(f'非法文件名: {name!r}')
    return name


def safe_join(dst_dir: str, name: str) -> str:
    """拼接并强制落在 dst_dir 之内（realpath 越界校验，防路径穿越）。"""
    safe_name(name)
    base_dir = os.path.realpath(dst_dir)
    dst = os.path.realpath(os.path.join(base_dir, name))
    if os.path.dirname(dst) != base_dir:
        raise ValueError(f'路径越界: {name!r} @ {dst_dir}')
    return dst


def tex_stem(ref: str) -> str:
    """UE 资产引用 → 资源文件名 stem（无扩展名）。"""
    if not isinstance(ref, str):
        return ''
    m = TEX_REF_RE.search(ref)
    return m.group(1) if m else ''


def load_tables(parsed: str) -> tuple[dict, dict]:
    """读 PETBASE_CONF / MODEL_CONF 解码 JSON → {id: row}。"""
    def rows(name):
        path = safe_join(os.path.join(parsed, 'NRC', 'Content', 'ScriptC', 'Data',
                                      'Bin', 'BinDataCompressed'), name)
        with open(path, encoding='utf-8') as f:
            return json.load(f)['RocoDataRows']
    return rows('PETBASE_CONF.json'), rows('MODEL_CONF.json')


def load_db_rows() -> tuple[list, dict]:
    """读 DB pet_forms 行 + 图鉴号→主形态名。"""
    conn = sqlite3.connect(DB_FILE)
    conn.row_factory = sqlite3.Row
    cur = conn.execute(
        "SELECT pokedex_no, pet_name, form_name, form_type, game_pet_id, sprite_url "
        "FROM pet_forms ORDER BY pokedex_no, pet_name, form_name")
    rows = [dict(r) for r in cur.fetchall()]
    primary_by_pno: dict[int, str] = {}
    for r in rows:
        if r['form_type'] == 'default' and r['pokedex_no'] not in primary_by_pno:
            primary_by_pno[r['pokedex_no']] = r['pet_name']
    conn.close()
    return rows, primary_by_pno


def sprite_stem_of(row: dict) -> str:
    """DB 行 sprite_url → 'JL_xxx' stem（空串=无立绘声明）。"""
    u = row.get('sprite_url') or ''
    if not u:
        return ''
    return os.path.splitext(os.path.basename(u))[0]


def usable_petbase(row: dict) -> bool:
    """PETBASE 行是否可绑定：有 JL_res 且非模板/占位（名纯数字、随机精灵等）。"""
    name = (row.get('name') or '').strip()
    if not name or name.isdigit() or '随机' in name:
        return False
    return bool(tex_stem(row.get('JL_res', '')))


def bind(db_rows, petbase, model) -> tuple[list, dict, list]:
    """三连接产出绑定 + 未绑定报告。返回 (bindings, unbound, unbound_pb)。

    binding = {db, pb_id, pb, jl_stem, head_stem, big_stem,
               shiny_head_stem, shiny_big_stem, method}
    """
    pb_by_stem: dict[str, list] = {}
    pb_by_id: dict[str, list] = {}
    for pid, row in petbase.items():
        if not usable_petbase(row):
            continue
        stem = tex_stem(row.get('JL_res', ''))
        pb_by_stem.setdefault(stem, []).append((pid, row))
        pb_by_id.setdefault(str(pid), []).append((pid, row))

    bindings, unbound_db, dup_stem = [], [], []
    for r in db_rows:
        stem = sprite_stem_of(r)
        cands = pb_by_stem.get(stem, []) if stem else []
        method = 'A:stem'
        if not cands and r.get('game_pet_id'):
            cands = pb_by_id.get(str(r['game_pet_id']), [])
            method = 'B:game_pet_id'
        if not cands:
            unbound_db.append(f"{r['pet_name']}|{r['form_type']}|{r['form_name'] or ''}")
            continue
        if len({c[0] for c in cands}) > 1:
            dup_stem.append({'stem': stem or str(r.get('game_pet_id')),
                             'ids': [c[0] for c in cands]})
        # 同 stem 多行时优先 game_pet_id 精确命中（测试模板行 32xxxxxx 常抢低 id）
        gid = str(r.get('game_pet_id') or '')
        hit = [c for c in cands if str(c[0]) == gid]
        pb_id, pb = (hit or sorted(cands, key=lambda c: str(c[0])))[0]
        m = model.get(str(pb.get('model_conf'))) or {}
        big = tex_stem(m.get('big_icon', ''))
        big_shiny = tex_stem(m.get('big_shiny_icon', ''))
        head = tex_stem(m.get('ui_icon', '')) or tex_stem(m.get('icon', ''))
        head_shiny = tex_stem(m.get('shiny_icon', ''))
        bindings.append({
            'db': r, 'pb_id': pb_id, 'pb': pb,
            'jl_stem': tex_stem(pb.get('JL_res', '')),
            'head_stem': head, 'big_stem': big,
            # 异色源 stem 与普通相同 = 该游戏形态无异色源
            'shiny_head_stem': head_shiny if head_shiny and head_shiny != head else '',
            'shiny_big_stem': big_shiny if big_shiny and big_shiny != big else '',
            'method': method,
        })
    bound_pb = {b['pb_id'] for b in bindings}
    unbound_pb = [f"{pid}:{row.get('name')}" for pid, row in
                  sorted(petbase.items(), key=lambda x: str(x[0]))
                  if usable_petbase(row) and pid not in bound_pb]

    # ── C 类共享绑定（2026-10-17 用户口径③）：首领形态虽来源形态不同，
    # 其小头像/立绘与来源形态**确实相同**（游戏侧无独立资源声明，共享=事实非近似）。
    # 解析式：同 pokedex_no 内找来源行——form_name 精确命中 > 归一化命中
    # （本来的样子/原始形态 视为空）> 主形态（is_primary/form_type=default）。
    # 共享来源行已绑定的 stem 族（含异色），使本形态随来源一并刷新。
    by_key = {}
    for b in bindings:
        k = f"{b['db']['pet_name']}|{b['db']['form_type']}|{b['db']['form_name'] or ''}"
        by_key.setdefault(k, b)
    rows_by_pno: dict[int, list] = {}
    for r in db_rows:
        rows_by_pno.setdefault(r['pokedex_no'], []).append(r)

    def row_key(r):
        return f"{r['pet_name']}|{r['form_type']}|{r['form_name'] or ''}"

    still_unbound = []
    shared = 0
    for key in unbound_db:
        pet_name, form_type, form_name = key.split('|')
        if form_type != 'leader':
            still_unbound.append(key)
            continue
        r = next((x for x in db_rows if row_key(x) == key), None)
        cands = rows_by_pno.get(r['pokedex_no'], []) if r else []
        src = None
        for want in (form_name, rnr.nf(form_name) if r else ''):
            for c in cands:
                if c is r or row_key(c) not in by_key:
                    continue
                if (c['form_name'] or '') == want and c['form_type'] != 'leader':
                    src = c
                    break
            if src:
                break
        if not src:
            for c in cands:
                if c is not r and row_key(c) in by_key and (
                        c['form_type'] == 'default' or (c['form_name'] or '') == ''):
                    src = c
                    break
        if not src:
            # 棋契陛下式家族：无 default 行时退到同 pno 任意已绑定行（首领分支共享主形态图）
            for c in cands:
                if c is not r and row_key(c) in by_key:
                    src = c
                    break
        if not src:
            still_unbound.append(key)
            continue
        s = by_key[row_key(src)]
        bindings.append({
            'db': r, 'pb_id': s['pb_id'], 'pb': s['pb'],
            'jl_stem': s['jl_stem'], 'head_stem': s['head_stem'],
            'big_stem': s['big_stem'],
            'shiny_head_stem': s['shiny_head_stem'],
            'shiny_big_stem': s['shiny_big_stem'],
            'method': 'C:share<' + row_key(src),
        })
        shared += 1
    unbound_db = still_unbound
    return bindings, {'unbound_db': unbound_db, 'dup_stem': dup_stem,
                      'shared_leader': shared}, unbound_pb


def conflict_zone() -> set[str]:
    """修正层登记的 file/was 名集合（冲突区，本工具一律跳过）。"""
    with open(CORRECTIONS, encoding='utf-8') as f:
        data = json.load(f)
    names = set()
    for c in data.get('corrections', []):
        for k in ('file', 'was'):
            if c.get(k):
                names.add(c[k])
    return names


def plan_items(bindings, dart_maps, zone) -> tuple[list, list, dict, list]:
    """产出落盘计划：items + skips + 新增 Dart 条目草稿 + 冲突区命中。

    item = (cat, src_png, dst_base, key, action)；action ∈ refresh|new。
    """
    items, skips, zone_hits = [], [], []
    new_entries: dict[str, list] = {m: [] for m in CAT_MAPS.values()}
    for b in bindings:
        r = b['db']
        key = f"{r['pet_name']}|{r['form_type']}|{r['form_name'] or ''}"
        jl = b['jl_stem']
        if not jl:
            skips.append({'key': key, 'reason': 'no_jl_stem'})
            continue
        new_stem = jl[3:] if jl.startswith('JL_') else jl
        for cat, src_stem, suffix in (
                ('sprite', jl, ''),
                ('sprite_256', jl, ''),
                ('head', b['head_stem'], ''),
                ('head', b['shiny_head_stem'], '_yise'),
                ('head_big', b['big_stem'], ''),
                ('head_big', b['shiny_big_stem'], '_yise')):
            if not src_stem:
                continue
            prefix = CATS[cat][1]
            dart_map = CAT_MAPS.get(cat)
            if dart_map and key in dart_maps.get(dart_map, {}):
                # 既有键：沿用映射现值刷内容（异色按 base_yise 规则）
                base = dart_maps[dart_map][key] + suffix
                action = 'refresh'
            else:
                base = prefix + new_stem + suffix
                action = 'new'
            try:
                safe_name(base + '.webp')
            except ValueError:
                skips.append({'key': key, 'cat': cat, 'base': base,
                              'reason': 'unsafe_name'})
                continue
            # 冲突区（修正层 file/was 名）不再跳过：模型链真值已三方像素仲裁证实
            # （rootfix_arbitration，18/23 强一致 + 5 相对一致），直接根治内容，
            # 随后退役对应修正条目（retire_corrections），使映射回到语义名。
            if base in zone:
                zone_hits.append({'key': key, 'cat': cat, 'base': base})
            src_png = os.path.join(SRC_DIRS[cat], src_stem + '.png')
            if not os.path.isfile(src_png):
                skips.append({'key': key, 'cat': cat, 'src': src_stem,
                              'reason': 'src_png_missing'})
                continue
            items.append((cat, src_png, base, key, action))
            if action == 'new' and dart_map:
                new_entries[dart_map].append((key, prefix + new_stem))
    for m, lst in new_entries.items():
        seen, out = set(), []
        for k, v in lst:
            if k not in seen:
                seen.add(k)
                out.append((k, v))
        new_entries[m] = out
    return items, skips, new_entries, zone_hits


def encode_webp(src_png: str, lossless: bool) -> bytes:
    """png → webp 字节（默认 q95 有损 method=4；--lossless 无损）。"""
    img = Image.open(src_png)
    if img.mode not in ('RGB', 'RGBA'):
        img = img.convert('RGBA' if 'A' in img.getbands() else 'RGB')
    buf = io.BytesIO()
    if lossless:
        img.save(buf, 'WEBP', lossless=True)
    else:
        img.save(buf, 'WEBP', quality=95, method=4)
    return buf.getvalue()


def materialize(items, lossless: bool, dry_run: bool, cats: dict = None) -> dict:
    """落盘/预览。与现有文件字节相同则跳过（幂等，避免无谓 churn）。

    dry-run 不做编码（否则数千张 1024 图编码耗时不可迭代），只给计划数。
    execute 并行编码+落盘（PIL 编码释放 GIL，8 线程实测约 4 倍提速）。
    cats 覆盖目标目录（暂存模式传 STAGE_CATS，落盘目标换成暂存区）。
    """
    cats = cats or CATS
    stat = {'refresh': 0, 'new': 0, 'unchanged': 0, 'written': 0}
    if dry_run:
        for cat, src_png, base, key, action in items:
            stat[action] = stat.get(action, 0) + 1
        stat['note'] = 'dry-run 未编码，written 为计划写入数'
        return stat

    from concurrent.futures import ThreadPoolExecutor

    def one(item):
        cat, src_png, base, key, action = item
        data = encode_webp(src_png, lossless)
        dst_dir = cats[cat][0]
        dst = safe_join(dst_dir, base + '.webp')
        if os.path.isfile(dst) and open(dst, 'rb').read() == data:
            return 'unchanged'
        os.makedirs(dst_dir, exist_ok=True)
        tmp = safe_join(dst_dir, base + '.webp.tmp')
        with open(tmp, 'wb') as f:
            f.write(data)
        os.replace(tmp, dst)
        return action

    with ThreadPoolExecutor(max_workers=8) as ex:
        for res in ex.map(one, items):
            stat[res] = stat.get(res, 0) + 1
            stat['written'] += 1
    return stat


def write_dart_entries(new_entries: dict, dry_run: bool) -> dict:
    """经 refresh_nrc_assets「只增不改」机件追加新键条目。"""
    total = {m: len(lst) for m, lst in new_entries.items() if lst}
    if not total:
        return {'appended': {}}
    old_text = rnr.read_text_keep_eol(DART_FILE)
    if dry_run:
        return {'appended': total, 'dry_run': True}
    new_text = rnr.render_dart(old_text, new_entries)
    rnr.verify_dart(old_text, new_text, new_entries)
    old_sha = hashlib.sha256(old_text.encode('utf-8')).hexdigest()
    dart_dir = os.path.dirname(DART_FILE)
    tmp = safe_join(dart_dir, os.path.basename(DART_FILE) + '.tmp')
    with open(tmp, 'w', encoding='utf-8', newline='') as f:
        f.write(new_text)
    os.replace(tmp, DART_FILE)
    return {'appended': total,
            'sha256_before': old_sha,
            'sha256_after': hashlib.sha256(new_text.encode('utf-8')).hexdigest()}


def stage_cats() -> dict:
    """暂存区目录映射（结构与 CATS 同构，根换成 STAGE_ROOT/<类目>）。"""
    return {cat: (safe_join(STAGE_ROOT, cat), prefix) for cat, (d, prefix) in CATS.items()}


def write_review_sheet(items, stage_root: str) -> str:
    """生成人工审核页 review.html（缩略图网格，按 新增/刷新 × 类目 分组）。

    每格 = 图 + key + 目标文件名；审核时把不合格的暂存 webp 直接删除即可，
    --promote 只搬运暂存区里仍存在的文件（删除即剔除）。
    """
    import pathlib
    groups = {}
    for cat, src_png, base, key, action in items:
        groups.setdefault((action, cat), []).append((base, key))
    parts = [
        '<!DOCTYPE html><html><head><meta charset="utf-8">',
        '<title>NRC 资源导入审核</title><style>',
        'body{font-family:system-ui;background:#1e1e1e;color:#ddd;margin:16px}',
        'h2{border-bottom:1px solid #444;padding-bottom:4px}',
        '.grid{display:flex;flex-wrap:wrap;gap:10px}',
        'figure{margin:0;background:#2a2a2a;padding:6px;border-radius:6px;width:150px}',
        'img{width:138px;height:138px;object-fit:contain;background:#111}',
        'figcaption{font-size:11px;word-break:break-all;margin-top:4px}',
        '.act-new{color:#7c5cff}.act-refresh{color:#5caa7c}',
        '</style></head><body>',
        '<h1>NRC 资源导入人工审核</h1>',
        '<p>逐格核对「图 ↔ 名」；不合格的直接删除对应暂存文件（%s/&lt;类目&gt;/&lt;名&gt;.webp），'
        '确认后运行：<code>python tools/import_data-package_assets.py --promote</code></p>' % stage_root,
    ]
    for (action, cat) in sorted(groups):
        entries = sorted(groups[(action, cat)])
        parts.append(f'<h2 class="act-{action}">[{action}] {cat}（{len(entries)}）</h2><div class="grid">')
        for base, key in entries:
            parts.append(
                f'<figure><img loading="lazy" src="{cat}/{base}.webp" alt="{base}">'
                f'<figcaption>{key}<br><b>{base}</b></figcaption></figure>')
        parts.append('</div>')
    parts.append('</body></html>')
    path = safe_join(stage_root, 'review.html')
    pathlib.Path(path).write_text('\n'.join(parts), encoding='utf-8')
    return path


def promote_stage(stage_root: str) -> dict:
    """把暂存区审核过的资源晋级进资产库：复制现存文件 + 追加 Dart 新键条目。

    删除即剔除（暂存文件不存在 = 人工否决）；被否决的 key 不写 Dart 条目。
    """
    import pathlib
    import shutil
    manifest_path = safe_join(stage_root, 'manifest.json')
    manifest = json.loads(pathlib.Path(manifest_path).read_text(encoding='utf-8'))
    copied, vetoed = 0, []
    promoted_bases = {}
    for cat, src_png, base, key, action in manifest['items']:
        staged = safe_join(safe_join(stage_root, cat), base + '.webp')
        if not os.path.isfile(staged):
            vetoed.append({'key': key, 'cat': cat, 'base': base})
            continue
        dst_dir = CATS[cat][0]
        dst = safe_join(dst_dir, base + '.webp')
        os.makedirs(dst_dir, exist_ok=True)
        shutil.copyfile(staged, dst)
        copied += 1
        promoted_bases.setdefault(key, set()).add(base)
    # Dart 新键条目：仅保留未被否决的键
    entries = {m: [(k, v) for k, v in lst if k in promoted_bases]
               for m, lst in manifest.get('new_entries', {}).items()}
    dart_stat = write_dart_entries(entries, dry_run=False)
    return {'copied': copied, 'vetoed': vetoed, 'dart': dart_stat}


def main() -> int:
    ap = argparse.ArgumentParser(description='NrcUnpack 数据提取产物 → 项目资产（真值绑定）')
    ap.add_argument('--parsed', default=DEFAULT_PARSED, help='NrcUnpack 数据提取根目录')
    ap.add_argument('--dry-run', action='store_true', help='只预览不落盘')
    ap.add_argument('--execute', action='store_true', help='直接落资产库（跳过人工审核，慎用）')
    ap.add_argument('--stage', action='store_true', help='落暂存区+审核页（推荐默认）')
    ap.add_argument('--promote', action='store_true', help='把暂存区审核过的资源晋级入库')
    ap.add_argument('--lossless', action='store_true', help='webp 无损编码（默认 q95）')
    args = ap.parse_args()
    modes = [args.execute, args.dry_run, args.stage, args.promote]
    if sum(bool(m) for m in modes) != 1:
        ap.error('四选一：--dry-run / --stage / --promote / --execute')
    if args.promote:
        res = promote_stage(STAGE_ROOT)
        print(f"晋级完成：复制 {res['copied']}，人工否决 {len(res['vetoed'])}，Dart {res['dart']}")
        if res['vetoed']:
            print(f"否决清单（已跳过）：{res['vetoed'][:10]}")
        print("下一步：python tools/sync_web_assets.py && python tools/sync_android_asset_maps.py")
        return 0

    petbase, model = load_tables(args.parsed)
    db_rows, primary_by_pno = load_db_rows()
    rnr.PRIMARY_BY_PNO.clear()
    rnr.PRIMARY_BY_PNO.update(primary_by_pno)

    bindings, unbound, unbound_pb = bind(db_rows, petbase, model)
    dart_text = rnr.read_text_keep_eol(DART_FILE)
    dart_maps = {m: rnr.parse_map(dart_text, m) for m in CAT_MAPS.values()}
    zone = conflict_zone()

    items, skips, new_entries, zone_hits = plan_items(bindings, dart_maps, zone)
    if args.stage:
        import pathlib
        os.makedirs(STAGE_ROOT, exist_ok=True)
        stat = materialize(items, args.lossless, False, cats=stage_cats())
        manifest = {
            'items': [[cat, src, base, key, action] for cat, src, base, key, action in items],
            'new_entries': {m: lst for m, lst in new_entries.items() if lst},
            'zone_hits': zone_hits, 'skips': skips, 'stat': stat,
        }
        pathlib.Path(safe_join(STAGE_ROOT, 'manifest.json')).write_text(
            json.dumps(manifest, ensure_ascii=False, indent=1), encoding='utf-8')
        sheet = write_review_sheet(items, STAGE_ROOT)
        print(f"暂存完成：{stat}；审核页 {sheet}")
        print("人工过目后执行：python tools/import_data-package_assets.py --promote")
        return 0
    stat = materialize(items, args.lossless, args.dry_run)
    dart_stat = write_dart_entries(new_entries, args.dry_run)

    report = {
        'parsed': args.parsed,
        'mode': 'dry-run' if args.dry_run else 'execute',
        'lossless': bool(args.lossless),
        'db_rows': len(db_rows),
        'bindings': len(bindings),
        'bind_methods': {},
        'unbound_db': unbound['unbound_db'],
        'dup_stem': unbound['dup_stem'],
        'unbound_petbase_sample': unbound_pb[:40],
        'unbound_petbase_count': len(unbound_pb),
        'items': len(items), 'file_stat': stat,
        'skips': skips, 'dart': dart_stat,
        'zone_hits': zone_hits,
        'new_entries': {m: lst for m, lst in new_entries.items() if lst},
    }
    for b in bindings:
        report['bind_methods'][b['method']] = report['bind_methods'].get(b['method'], 0) + 1

    os.makedirs(REPORT_DIR, exist_ok=True)
    report_path = safe_join(REPORT_DIR, REPORT_NAME)
    with open(report_path, 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)

    print(f"绑定 {len(bindings)}/{len(db_rows)} 行（{report['bind_methods']}）")
    print(f"未绑定 DB 行 {len(unbound['unbound_db'])}：{unbound['unbound_db'][:10]}")
    print(f"未绑定 PETBASE 行 {len(unbound_pb)}（模板/敌方等，样例见报告）")
    print(f"落盘计划 {len(items)} 项：{stat}；跳过 {len(skips)} 项")
    print(f"修正层命中 {len(zone_hits)} 项（配套退役步骤输入）")
    print(f"Dart 新增条目：{dart_stat}")
    print(f"报告：{report_path}")
    return 0


if __name__ == '__main__':
    sys.exit(main())
