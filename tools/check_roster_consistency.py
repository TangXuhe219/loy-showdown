# -*- coding: utf-8 -*-
"""花名册一致性闸：客户端 pets.json ↔ 服务端数据面（seed_rust / pack seed.db / 线上评级目录）。

背景（2026-12-12 用户报障）：1.112.0.174 批次「seed 无生成器只追加」——新精灵
（涟漪白发路路）与其特性（救生员）只进了 pets.json / seed_rust.db，未进 pack
`seed.db` 与生产权威库 ⇒ 服务端特性评级目录（traits + pet_forms 联合构建）缺行，
图鉴特性行评级入口整块不渲染、每日题库轮不到它。本工具把「三份数据面必须一致」
变成发布前机械闸，防同类缺口再次静默上线。

检查项（对 pets.json 每个 form）：
  1. form_uid ∈ seed_rust.form_uid   ——缺 = 服务端权威库同步漏（FAIL）
  2. 特性名 ∈ seed_rust.traits       ——缺 = 同上（FAIL；占位特性 ？？？ 豁免）
  3. 特性名 ∈ pack seed.db traits    ——缺 = pack 未重生成（WARN，已知结构性债，
                                        seed 无生成器只追加，修复前不阻断）
  4. --live：特性名 ∈ 线上 /trait-ratings 目录 ——缺 = 权威库未同步/未部署（FAIL）

用法：
  python tools/check_roster_consistency.py                 # 本地三份数据面
  python tools/check_roster_consistency.py --live loyshowdown.com
  （--live 只接受白名单域 https，解析 IP 落私网/环回即拒绝；SSRF 防护对齐
   tools/fetch_missing_leader_heads.py 先例。--json 走 stdout，不落盘。）
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import socket
import sqlite3
import sys
import urllib.request

PETS_JSON = 'assets/seed_data/pets.json'
SEED_RUST = 'assets/seed_data/seed_rust.db'
PACK_SEED = 'assets/seed_data/seed.db'
# 占位特性（游戏未揭示）：不入 traits 表、不进评级目录，一致性检查豁免。
PLACEHOLDER_TRAIT_NAMES = {'？？？'}
# --live 域名白名单（SSRF 防护：只允许生产站；要加环境先改这里，不做任意 URL）。
LIVE_HOSTS = {'loyshowdown.com', 'www.loyshowdown.com'}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None


def load_pets_forms(path: str) -> list[dict]:
    data = json.load(open(path, encoding='utf-8'))
    out = []
    for pet in data.get('pets', []):
        for form in pet.get('forms', []):
            trait = form.get('trait') or {}
            out.append({
                'pet_name': form.get('pet_name') or pet.get('name', ''),
                'form_name': form.get('form_name', ''),
                'form_uid': form.get('form_uid', ''),
                'trait_name': trait.get('name'),
            })
    return out


def fetch_live_names(host: str) -> set[str]:
    """只允许 https + 白名单域 + 解析 IP 非私网；禁重定向。"""
    host = host.strip().lower()
    if host not in LIVE_HOSTS:
        raise SystemExit(f'[FAIL] --live 只允许白名单域 {sorted(LIVE_HOSTS)}，得 {host!r}')
    for info in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM):
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
            raise SystemExit(f'[FAIL] {host} 解析到受限地址 {ip}（SSRF 防护）')
    url = f'https://{host}/api/social/trait-ratings'
    opener = urllib.request.build_opener(_NoRedirect())
    with opener.open(url, timeout=30) as resp:
        if resp.status != 200:
            raise SystemExit(f'[FAIL] 线上目录 {resp.status}')
        payload = json.load(resp)
    rows = payload.get('ratings') or []
    return {r.get('trait_name') for r in rows if r.get('trait_name')}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--pets', default=PETS_JSON)
    ap.add_argument('--seed-rust', default=SEED_RUST)
    ap.add_argument('--pack-seed', default=PACK_SEED)
    ap.add_argument('--live', default=None, help='生产域名（白名单），加查线上评级目录')
    ap.add_argument('--json', action='store_true', help='结果走 stdout（机器可读），不落盘')
    args = ap.parse_args()

    forms = load_pets_forms(args.pets)
    seed = sqlite3.connect(args.seed_rust)
    seed_uids = {r[0] for r in seed.execute('SELECT form_uid FROM pet_forms')}
    seed_traits = {r[0] for r in seed.execute('SELECT name FROM traits')}
    pack = sqlite3.connect(args.pack_seed)
    pack_traits = {r[0] for r in pack.execute('SELECT trait_name FROM traits')}

    live_names: set[str] | None = None
    if args.live:
        live_names = fetch_live_names(args.live)

    miss_uid: list[dict] = []
    miss_trait_rust: list[str] = []
    miss_trait_pack: list[str] = []
    miss_live: list[str] = []
    seen_traits: set[str] = set()
    for f in forms:
        if f['form_uid'] and f['form_uid'] not in seed_uids:
            miss_uid.append(f)
        t = f['trait_name']
        if not t or t in PLACEHOLDER_TRAIT_NAMES:
            continue
        if t in seen_traits:
            continue
        seen_traits.add(t)
        if t not in seed_traits:
            miss_trait_rust.append(t)
        if t not in pack_traits:
            miss_trait_pack.append(t)
        if live_names is not None and t not in live_names:
            miss_live.append(t)

    ok = not (miss_uid or miss_trait_rust or miss_live)
    if args.json:
        print(json.dumps({
            'forms': len(forms), 'traits': len(seen_traits),
            'missing_form_uid_in_seed_rust': [f['form_uid'] for f in miss_uid],
            'missing_traits_seed_rust': miss_trait_rust,
            'missing_traits_pack': miss_trait_pack,
            'missing_traits_live': miss_live,
            'ok': ok,
        }, ensure_ascii=False, indent=1))
        return 0 if ok else 1

    print(f'pets.json forms={len(forms)}  traits(去重占位后)={len(seen_traits)}')
    if miss_uid:
        print(f'[FAIL] form_uid 不在 seed_rust.pet_forms（{len(miss_uid)}）：')
        for f in miss_uid[:20]:
            print(f'   + {f["pet_name"]} · {f["form_name"]} uid={f["form_uid"]}')
        if len(miss_uid) > 20:
            print(f'   … 共 {len(miss_uid)} 条')
    else:
        print('[ok] form_uid 全部在 seed_rust.pet_forms')
    if miss_trait_rust:
        print(f'[FAIL] 特性不在 seed_rust.traits（{len(miss_trait_rust)}）：{miss_trait_rust[:20]}')
    else:
        print('[ok] 特性名全部在 seed_rust.traits')
    if miss_trait_pack:
        print(f'[WARN] 特性不在 pack seed.db traits（{len(miss_trait_pack)}）——pack 未重生成，'
              f'已知结构性债（seed 无生成器只追加），修复前不阻断：{miss_trait_pack[:20]}')
    else:
        print('[ok] 特性名全部在 pack seed.db.traits')
    if live_names is not None:
        if miss_live:
            print(f'[FAIL] 特性不在线上评级目录（{len(miss_live)}）：{miss_live[:20]}')
        else:
            print(f'[ok] 特性名全部在线上评级目录（{len(live_names)} 条）')
    print('[result]', 'PASS' if ok else 'FAIL')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
