#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
广场阵容 → 压力测试对手池构建器（ADR-060 v1.9 遗留处理 · M5 池使用率加权）。

流程：
  1. GET  {base}/analytics/pets?limit=0        → 精灵使用率（usage_count）
  2. GET  {base}/social/lineups?page=N         → 广场阵容分页（team_snapshot_json）
  3. 快照成员经种子库反查补全（pet_forms 六维/属性/特性 + skills 技能详情）——
     快照只有 pet_name/nature/血脉/技能名，无六维（对齐 Web lineupSnapshot.ts 契约）
  4. 队伍使用分 = Σ成员 usage（无数据回退 like_count×10 口径），降序取 Top-N
  5. 产出 self-play `--teams-file` 直接可吃的 TeamsFileEntry[] JSON + manifest 口径戳

运行前提（须在仓库根目录执行；本地开发工具——base 仅接受 http/https 且
显式拒绝云元数据地址）：
  python tools/build_stress_pool.py --base http://127.0.0.1:8114
"""

import argparse
import ipaddress
import json
import sqlite3
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def safe(rel: str) -> Path:
    """规范化并校验路径,限制在仓库根目录内(禁越界)。"""
    q = (ROOT / rel).resolve()
    if not q.is_relative_to(ROOT):
        raise SystemExit('路径越界被拒: ' + str(q))
    return q


ALLOWED_HOST_PATTERN = __import__('re').compile(r'^[A-Za-z0-9.\-]+(\:[0-9]{1,5})?$')
BLOCKED_HOSTS = {'169.254.169.254', 'metadata.google.internal', 'metadata.azure.com'}


def validate_base(base: str) -> str:
    """HTTP(S) origin 校验：协议白名单 + 主机形态 + 云元数据地址阻断（SSRF 防护）。"""
    parsed = urllib.parse.urlparse(base)
    if parsed.scheme not in ('http', 'https'):
        raise SystemExit('协议仅允许 http/https: ' + base)
    if not parsed.hostname or not ALLOWED_HOST_PATTERN.match(parsed.netloc):
        raise SystemExit('主机形态非法: ' + base)
    if parsed.username or parsed.password or parsed.path not in ('', '/'):
        raise SystemExit('base 仅允许 origin（不含路径/凭据）: ' + base)
    if parsed.hostname.lower() in BLOCKED_HOSTS:
        raise SystemExit('云元数据地址已阻断: ' + base)
    try:
        infos = ipaddress.ip_address(parsed.hostname)
        if infos.is_link_local or infos.is_reserved:
            raise SystemExit('链路本地/保留地址已阻断: ' + base)
    except ValueError:
        pass  # 域名形式：交由 ALLOWED_HOST_PATTERN + DNS 正常解析
    return base.rstrip('/')


def http_get_json(base: str, path_with_query: str):
    url = base + path_with_query
    req = urllib.request.Request(url, headers={'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode('utf-8'))


def load_forms(db):
    forms = {}
    for row in db.execute(
        'SELECT form_uid, pet_name, primary_type, secondary_type, trait_name, '
        'hp, attack, magic_attack, defense, magic_defense, speed FROM pet_forms'
    ):
        keys = ('form_uid', 'pet_name', 't1', 't2', 'trait',
                'hp', 'attack', 'magic_attack', 'defense', 'magic_defense', 'speed')
        f = dict(zip(keys, row))
        forms[f['form_uid']] = f
    return forms


def load_skills(db):
    """技能名 → SnapSkill（同名保 game_skill_id 大者，对齐 self-play db.rs 裁决）。"""
    dedup = {}
    for r in db.execute(
        'SELECT name, type, category, cost_base, power_value, priority, max_hits, '
        'has_effects, transmission, has_burst, counter_type, is_combo, '
        'is_interrupt, is_charge_skill, is_swift, is_common, qiao_bian_scope, '
        'game_skill_id FROM skills ORDER BY name ASC, game_skill_id ASC'
    ):
        dedup[r[0]] = r
    out = {}
    for name, r in dedup.items():
        (n, type_, category, cost, power, priority, max_hits, has_fx, trans,
         burst, counter, combo, interrupt, charge, swift, common, qbs) = r[:17]
        out[name] = {
            'name': n, 'power': power or 0, 'type': type_ or 'normal',
            'category': category or 'status', 'priority': priority or 0,
            'energy_cost': cost or 0, 'max_hits': max_hits,
            'has_additional_effects': (has_fx or 0) == 1, 'transmission': trans or 0,
            'has_burst': (burst or 0) == 1, 'counter_type': counter or 'none',
            'is_combo': (combo or 0) == 1, 'is_interrupt': (interrupt or 0) == 1,
            'is_charge_skill': (charge or 0) == 1, 'is_swift': (swift or 0) == 1,
            'is_common': (common or 0) == 1,
            'qiao_bian_scope': json.loads(qbs) if qbs else None,
        }
    return out


def build_pet(member, forms, skills):
    """快照成员 → SnapPet（缺 form_uid / 图鉴查不到 → None，调用方跳过该阵容）。"""
    form = forms.get(member.get('pet_form_uid') or '')
    if form is None:
        return None
    t = [form['t1']] + ([form['t2']] if form['t2'] else [])
    carried = [skills[n] for n in (member.get('skill_names') or []) if n in skills]
    if not carried:
        return None
    st = (form['hp'], form['attack'], form['magic_attack'],
          form['defense'], form['magic_defense'], form['speed'])
    blood = member.get('bloodline_element')
    return {
        'name': form['pet_name'], 'form_uid': form['form_uid'], 'types': t,
        'trait_name': form['trait'], 'level': 100, 'hp': st[0],
        'skills': carried,
        'attack': st[1], 'magic_attack': st[2], 'defense': st[3],
        'magic_defense': st[4], 'speed': st[5],
        'nature_name': member.get('nature_name'),
        'bloodline_element': blood,
        'bloodline_type': member.get('bloodline_type') if blood else None,
        'has_branch_evolution': False, 'leader_forms': None, 'leader_form_infos': [],
        'ball_type': member.get('ball_type'), 'devolution_chain': [],
        'initial_evolution_index': None, 'is_placeholder': False,
        'base_stats': {'hp': st[0], 'attack': st[1], 'magic_attack': st[2],
                       'defense': st[3], 'magic_defense': st[4], 'speed': st[5]},
    }


def main():
    parser = argparse.ArgumentParser(description='广场阵容 → 压力测试对手池')
    parser.add_argument('--base', default='http://127.0.0.1:8114', help='服务端基地址')
    parser.add_argument('--limit', type=int, default=60, help='池容量（Top-N 队伍）')
    parser.add_argument('--max-pages', type=int, default=20, help='广场分页上限（每页 100）')
    args = parser.parse_args()

    base = validate_base(args.base)
    db = sqlite3.connect(str(safe('.dev_data/loy_showdown.sqlite')))
    forms = load_forms(db)
    skills = load_skills(db)

    # ① 使用率（口径：pet_usage_stats.pet_form_uid 实存精灵名，D-7）
    usage = {}
    try:
        data = http_get_json(base, '/analytics/pets?limit=0')
        for e in data.get('entries') or []:
            usage[e['pet_name']] = int(e.get('usage_count') or 0)
        print('[pool] 使用率条目:', len(usage), '总场次:', sum(usage.values()))
    except (urllib.error.URLError, KeyError, ValueError) as e:
        print('[pool] 使用率拉取失败（回退点赞口径）:', e)

    # ② 广场阵容分页（page/page_size 均为受控整数，无注入面）
    lineups = []
    page_size = 100
    for page in range(1, args.max_pages + 1):
        batch = http_get_json(
            base,
            '/social/lineups?page=%d&page_size=%d&sort_by=latest' % (page, page_size),
        )
        if not batch:
            break
        lineups.extend(batch)
        if len(batch) < page_size:
            break
    print('[pool] 广场阵容扫描:', len(lineups))

    # ③④ 快照 → SnapPet → 使用分排序
    scored = []
    skipped = 0
    for lu in lineups:
        try:
            snapshot = json.loads(lu.get('team_snapshot_json') or '{}')
        except json.JSONDecodeError:
            skipped += 1
            continue
        pets = [p for p in (build_pet(m, forms, skills) for m in snapshot.get('members') or []) if p]
        if len(pets) != 6:
            skipped += 1
            continue
        score = sum(usage.get(p['name'], 0) for p in pets)
        if not usage:
            score = 10 * int(lu.get('like_count') or 0)  # 回退口径：点赞×10
        scored.append((score, int(lu.get('like_count') or 0), lu.get('title') or '', pets))
    scored.sort(key=lambda s: (s[0], s[1]), reverse=True)
    pool = scored[:args.limit]

    entries = [{'source': 'plaza',
                'pets': pets,
                'resonance_magic': None,
                'label': (title or '广场阵容')[:40],
                'targets': None}
               for (_, _, title, pets) in pool]

    out_path = safe('tools/lineup_stress/plaza_pool.json')
    out_path.write_text(json.dumps(entries, ensure_ascii=False), encoding='utf-8')
    manifest_path = safe('tools/lineup_stress/plaza_pool_manifest.json')
    manifest_path.write_text(json.dumps({
        'pool_size': len(entries), 'lineups_scanned': len(lineups),
        'skipped_unresolvable': skipped, 'usage_entries': len(usage),
        'usage_total': sum(usage.values()),
        'sort_basis': 'usage' if usage else 'like_count',
    }, ensure_ascii=False, indent=2), encoding='utf-8')
    print('[pool] 产出', len(entries), '队 →', str(out_path), '（跳过无法解析', skipped, '队）')
    print('[pool] Top-5:', [(s[2][:16], s[0]) for s in pool[:5]])


if __name__ == '__main__':
    main()
