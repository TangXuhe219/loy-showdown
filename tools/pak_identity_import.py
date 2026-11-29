# -*- coding: utf-8 -*-
"""从 PETBASE_CONF 构建 pak 侧形态身份表与本地 form 映射审计表。

只新增两张表，不改现有 pet_forms：
  pak_petbase        PETBASE_CONF 全量镜像（1147 行，含 S5 预埋 book=None 行）
  pet_form_identity  本地 form_uid -> pak_id，带匹配依据/状态/来源

用法：
    python tools/pak_identity_import.py --dry-run
    python tools/pak_identity_import.py --execute
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
from collections import defaultdict

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_PETBASE = r'D:\pak_unpack_test\parsed_1112\NRC\Content\ScriptC\Data\Bin\BinDataCompressed\PETBASE_CONF.json'
DEFAULT_SKILL = r'D:\pak_unpack_test\parsed_1112\NRC\Content\ScriptC\Data\Bin\BinDataCompressed\SKILL_CONF.json'
DB = os.path.join(PROJ, '.dev_data', 'loy_showdown.sqlite')
SEED = os.path.join(PROJ, 'assets', 'seed_data', 'seed_rust.db')
REPORT = os.path.join(PROJ, 'tools', '_audit_out', 'pak_identity_report.md')
BS = chr(92)


def pak_stem(s: str) -> str:
    s = (s or '').replace(BS, '/')
    q = s.find("'")
    if q >= 0:
        s = s[q + 1:]
    s = s.rstrip("'")
    base = s.split('/')[-1]
    return base.split('.')[-1] if '.' in base else base


def local_stem(s: str) -> str:
    s = (s or '').replace(BS, '/')
    return os.path.splitext(s.split('/')[-1])[0]


def norm(s: str) -> str:
    return re.sub(r'[\s\u200b-\u200f\ufeff]', '', (s or '')).strip()


def load_petbase(path: str):
    rows = json.load(open(path, encoding='utf-8'))['RocoDataRows']
    out = {}
    for k, v in rows.items():
        i = int(k)
        out[i] = {
            'id': i,
            'name': v.get('name') or '',
            'book': v.get('pictorial_book_id'),
            'legal': v.get('legal_petbase'),
            'stage': v.get('stage'),
            'evo': ','.join(str(x) for x in (v.get('pet_evolution_id') or [])),
            'feature': v.get('pet_feature'),
            'skill_conf': v.get('level_skill_conf_id'),
            'model_conf': v.get('model_conf'),
            'jl': pak_stem(v.get('JL_res')),
            'jl_small': pak_stem(v.get('JL_small_res')),
            'hp': v.get('hp_max_race'),
            'atk': v.get('phy_attack_race'),
            'matk': v.get('spe_attack_race'),
            'df': v.get('phy_defence_race'),
            'mdf': v.get('spe_defence_race'),
            'spd': v.get('speed_race'),
        }
    return out


def stats_of(p):
    return (p['hp'], p['atk'], p['matk'], p['df'], p['mdf'], p['spd'])


def build_index(pb):
    by_stats = defaultdict(list)
    by_jl = defaultdict(set)
    by_name = defaultdict(list)
    for i, p in pb.items():
        by_stats[stats_of(p)].append(i)
        if p['jl']:
            by_jl[p['jl']].add(i)
        if p['jl_small']:
            by_jl[p['jl_small']].add(i)
        by_name[norm(p['name'])].append(i)
    return by_stats, by_jl, by_name


def tie_break(cand, pn, fn, pb):
    """歧义收敛：白/黑形态 -> 占位排除 -> evo_group 优先 -> 主 id 段优先。"""
    fn = fn or ''
    # 1) 棋类白/黑：基础 JL 为白、_yidi 为黑（立绘亮度实证：基础 149~158 / _yidi 101~126）；
    #    棋契陛下的 JL 相同，用 evolution_group 对应：226/227/228=白，230/231/232=黑。
    if '白' in fn or '黑' in fn:
        want_white = '白' in fn
        white_evo = {'226', '227', '228'}
        black_evo = {'230', '231', '232'}
        picked = []
        for i in cand:
            jl = pb[i]['jl'] or ''
            evo = (pb[i]['evo'] or '').split(',')[0]
            is_white = ('_yidi' not in jl) or (evo in white_evo)
            is_black = ('_yidi' in jl) or (evo in black_evo)
            if want_white and is_white and not (evo in black_evo):
                picked.append(i)
            elif not want_white and is_black and not (evo in white_evo):
                picked.append(i)
        if len(picked) == 1:
            return picked, 'chess_color'
        if picked:
            cand = picked
    # 2) 排除六维全 5 的占位形态（阿瓦鲨等未实装行）
    real = [i for i in cand if not all(x == 5 for x in stats_of(pb[i]))]
    if real:
        cand = real
    if len(cand) > 1:
        # 3) 有 evolution_group 的优先（正规形态 vs 活动/展示副本）
        with_evo = [i for i in cand if pb[i]['evo']]
        if len(with_evo) == 1:
            return with_evo, 'evo_group'
        if with_evo:
            cand = with_evo
    if len(cand) > 1:
        # 4) 主 id 段优先（3xxx~6xxx 为常规形态；8xxx/9xxx/13xxxxxx/14xxxxxx 为活动或展示副本）
        main = [i for i in cand if 3000 <= i < 7000]
        if len(main) == 1:
            return main, 'main_id_segment'
    return cand, ''


def match_form(f, pb, by_stats, by_jl, by_name):
    """返回 (pak_id, status, basis)。status: OK/MISSING_RESOLVED/CONFLICT/
    AMBIGUOUS/STATS_DIFF/NO_PETBASE_BOOK/NAME_ONLY"""
    uid, pn, fn, book, gid, hp, atk, matk, df, mdf, spd, sprite = f
    ls = (hp, atk, matk, df, mdf, spd)
    cand = list(by_stats.get(ls, []))
    basis = 'six_stat' if len(cand) == 1 else ''
    if len(cand) > 1:
        c1 = [i for i in cand if pb[i]['book'] == book]
        if len(c1) == 1:
            cand, basis = c1, 'six_stat+book'
        elif len(c1) > 1:
            cand = c1
        if len(cand) > 1:
            # pak.name 与本地 pet_name 精确同名时优先（进化前后形态六维常相同，
            # 但名字不同：音速犬 3071 / 风暴战犬 5018 是同一 book 的两行）
            c4 = [i for i in cand if norm(pb[i]['name']) == norm(pn)]
            if len(c4) == 1:
                cand, basis = c4, 'six_stat+book+name'
            elif len(c4) > 1:
                cand = c4
        if len(cand) > 1:
            # JL_res 是形态专属资源名（本地命名体系可能不同，仅作补充键）
            s = local_stem(sprite)
            c3 = [i for i in cand if i in by_jl.get(s, set())]
            if len(c3) == 1:
                cand, basis = c3, 'six_stat+book+jl'
            elif len(c3) > 1:
                cand = c3
        if len(cand) > 1:
            c2 = [i for i in cand if pb[i]['legal'] == 1]
            if len(c2) == 1:
                cand, basis = c2, 'six_stat+book+legal'
            elif len(c2) > 1:
                cand = c2

    if len(cand) == 1:
        pid = cand[0]
        if gid is None:
            return pid, 'MISSING_RESOLVED', basis
        if gid == pid:
            return pid, 'OK', basis
        return pid, 'CONFLICT', basis

    if len(cand) > 1:
        picked, why = tie_break(cand, pn, fn, pb)
        if len(picked) == 1 and why:
            pid = picked[0]
            b = (basis + '+' if basis else '') + why
            if gid is None:
                return pid, 'MISSING_RESOLVED', b
            if gid == pid:
                return pid, 'OK', b
            return pid, 'CONFLICT', b
        return None, 'AMBIGUOUS', '|'.join(map(str, sorted(cand)[:8]))

    # 六维不匹配：先看名字（含 book=None 的预埋形态）
    nm = [i for i in by_name.get(norm(pn), []) if pb[i]['book'] == book] if book else []
    if not nm:
        nm = by_name.get(norm(pn), [])
    if len(nm) == 1:
        return nm[0], 'NAME_ONLY', 'name'
    if len(nm) > 1:
        picked, why = tie_break(nm, pn, fn, pb)
        if len(picked) == 1 and why:
            pid = picked[0]
            if gid is None:
                return pid, 'MISSING_RESOLVED', 'name+' + why
            if gid == pid:
                return pid, 'OK', 'name+' + why
            return pid, 'CONFLICT', 'name+' + why
        return None, 'AMBIGUOUS', 'name|' + '|'.join(map(str, sorted(nm)[:8]))

    same = [i for i, p in pb.items() if book and p['book'] == book]
    return None, ('STATS_DIFF' if same else 'NO_PETBASE_BOOK'), '|'.join(map(str, sorted(same)[:6]))


DDL_PETBASE = """
CREATE TABLE IF NOT EXISTS pak_petbase (
  pak_id INTEGER PRIMARY KEY,
  name TEXT, book INTEGER, legal INTEGER, stage INTEGER,
  evo_group TEXT, feature_id INTEGER, skill_conf_id INTEGER, model_conf INTEGER,
  jl_res TEXT, jl_small_res TEXT,
  hp INTEGER, atk INTEGER, matk INTEGER, df INTEGER, mdf INTEGER, spd INTEGER,
  in_season TEXT, source_build TEXT
)
"""

DDL_IDENTITY = """
CREATE TABLE IF NOT EXISTS pet_form_identity (
  form_uid TEXT PRIMARY KEY,
  pet_name TEXT, form_name TEXT, pokedex_no INTEGER,
  old_game_pet_id INTEGER, pak_id INTEGER,
  status TEXT, basis TEXT, source TEXT,
  pak_name TEXT, pak_book INTEGER, pak_stage INTEGER, pak_legal INTEGER, pak_jl TEXT
)
"""


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--execute', action='store_true')
    ap.add_argument('--petbase', default=DEFAULT_PETBASE)
    ap.add_argument('--db', default=DB)
    args = ap.parse_args()
    if not args.dry_run and not args.execute:
        args.dry_run = True

    pb = load_petbase(args.petbase)
    by_stats, by_jl, by_name = build_index(pb)
    print(f'PETBASE {len(pb)} rows (book=None {(sum(1 for p in pb.values() if not p["book"]))})')

    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    forms = conn.execute(
        'select form_uid,pet_name,form_name,pokedex_no,game_pet_id,hp,attack,magic_attack,'
        'defense,magic_defense,speed,sprite_url from pet_forms'
    ).fetchall()
    print('local forms', len(forms))

    out = []
    stat = defaultdict(int)
    for r in forms:
        f = tuple(r)
        pid, status, basis = match_form(f, pb, by_stats, by_jl, by_name)
        stat[status] += 1
        p = pb.get(pid) if pid else None
        out.append((f, pid, status, basis, p))

    print('--- status ---')
    for k, v in sorted(stat.items(), key=lambda x: -x[1]):
        print(f'  {k}: {v}')

    # 全局去重：同一 pak_id 只能分给一个本地形态。
    # 优先保留 form_name 为空的主形态；其余（外观变体）在 pak 里无独立 id
    # （1.112 删除了 3870~3878 / 5075 这 10 个变体行，与本地 10 条 form_name 行一一对应）。
    by_pak = defaultdict(list)
    for idx, (f, pid, status, basis, p) in enumerate(out):
        if pid:
            by_pak[pid].append(idx)
    dedup = 0
    for pid, idxs in by_pak.items():
        if len(idxs) <= 1:
            continue
        keep = min(idxs, key=lambda i: (len(out[i][0][2] or '') > 0, out[i][0][2] or ''))
        for i in idxs:
            if i == keep:
                continue
            f, _, status, basis, p = out[i]
            stat[status] -= 1
            stat['FORM_NOT_IN_PAK'] += 1
            out[i] = (f, None, 'FORM_NOT_IN_PAK', 'dedup:' + (basis or ''), None)
            dedup += 1
    if dedup:
        print(f'--- dedup: {dedup} form rows share a pak id (kept main form) ---')

    if args.execute:
        conn.executescript(DDL_PETBASE)
        conn.executescript(DDL_IDENTITY)
        with conn:
            conn.execute('DELETE FROM pak_petbase')
            conn.execute('DELETE FROM pet_form_identity')
            conn.executemany(
                'INSERT INTO pak_petbase (pak_id,name,book,legal,stage,evo_group,feature_id,'
                'skill_conf_id,model_conf,jl_res,jl_small_res,hp,atk,matk,df,mdf,spd,in_season,source_build) '
                'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                [(p['id'], p['name'], p['book'], p['legal'], p['stage'], p['evo'], p['feature'],
                  p['skill_conf'], p['model_conf'], p['jl'], p['jl_small'],
                  p['hp'], p['atk'], p['matk'], p['df'], p['mdf'], p['spd'], '', '1.112.0.136')
                 for p in pb.values()]
            )
            conn.executemany(
                'INSERT INTO pet_form_identity (form_uid,pet_name,form_name,pokedex_no,'
                'old_game_pet_id,pak_id,status,basis,source,pak_name,pak_book,pak_stage,pak_legal,pak_jl) '
                'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                [(f[0], f[1], f[2], f[3], f[4], pid, status, basis,
                  'pak' if pid else 'bwiki', p['name'] if p else None,
                  p['book'] if p else None, p['stage'] if p else None,
                  p['legal'] if p else None, p['jl'] if p else None)
                 for (f, pid, status, basis, p) in out]
            )
        print('written: pak_petbase', len(pb), 'pet_form_identity', len(out))

    # 报告
    os.makedirs(os.path.dirname(REPORT), exist_ok=True)
    lines = ['# pak 形态身份映射审计（build 1.112.0.136）', '',
             f'- PETBASE 行数：{len(pb)}（其中 book=None {sum(1 for p in pb.values() if not p["book"])}）',
             f'- 本地形态：{len(forms)}', '']
    lines.append('| 状态 | 数量 |')
    lines.append('|---|---|')
    for k, v in sorted(stat.items(), key=lambda x: -x[1]):
        lines.append(f'| {k} | {v} |')
    for title, codes in [('冲突（现有 ID 与 pak 不符）', ('CONFLICT',)),
                         ('歧义（需一次性裁定）', ('AMBIGUOUS',)),
                         ('pak 数值与本地不同', ('STATS_DIFF',)),
                         ('pak 无图鉴号（Bwiki 前瞻/未实装）', ('NO_PETBASE_BOOK',)),
                         ('仅名字命中（pre-book 预埋形态）', ('NAME_ONLY',))]:
        sel = [x for x in out if x[2] in codes]
        if not sel:
            continue
        lines += ['', f'## {title}（{len(sel)}）', '', '| 本地名 | 形态 | 图鉴 | 现 ID | pak ID | pak 名 | 依据 |', '|---|---|---|---|---|---|---|']
        for f, pid, status, basis, p in sel[:80]:
            lines.append(f'| {f[1]} | {f[2]} | {f[3]} | {f[4]} | {pid or ""} | {p["name"] if p else ""} | {basis} |')
    open(REPORT, 'w', encoding='utf-8', newline='\n').write('\n'.join(lines) + '\n')
    print('report ->', REPORT)
    conn.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
