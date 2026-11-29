"""BWIKI「培养参考」使用率数据采集器（ADR-093，2026-10-10 建立）。

背景：反制推荐的「对方技」假设口径此前只有两档——实战主流 build（本地 pet-builds
携带率闸门通过）→ 图鉴最高威力 top-N（无实战数据时的兜底）。本地自采实战数据
（ADR-091）尚薄，「最高威力兜底」常年生效，与真实配装（含状态技）偏差大。
BWIKI `Module:Pets/data/TrainingReference` 提供同构的第三方聚合使用分布
（每形态 × 场景 10000 样本池：blood/nature 各计 1/样本、skill=携带样本数、
talent≈3/样本 = 天分加点项），作为中间层「参考」口径落地。

本脚本职责（单向：wiki → 本地快照，禁止反向写库）：
1. 抓取 `Module:Pets/data/TrainingReference`（labels + pets[game_id].{pvp,world}）
   与 `Module:Pets/data/Catalog`（game_id → name/title/number）；
2. 形态对齐（我方 pets.json ↔ wiki game_id），**id 优先、名字兜底、禁止静默择一**
   （L1-019）：
   ① game_base_conf_id ↔ game_id 直连（同 gid 的我方多形态一并挂载；
      名字不一致只留痕 gid_join.name_match=false，不改判——id 是游戏自身身份）；
   ② 名字兜底：先用 wiki title 括号形态描述（「钻石蜗（西瓜碧玺的样子）」）
      与我方 form_name 精确消歧，再退名字唯一命中；同名多候选无法消歧 → 报告；
   ③ 我方 gid 与 wiki gid 分歧但名字唯一命中（如 圣光迪莫 3048 vs 5025）→
      仍按名字接入，但强制写入 gid_conflict 留痕；
3. 技能映射 wiki 技能 id → 我方 skills.json id：**id 命中即用**（同 id 异名只记
   name_divergence，如 振翅/虫蛊 7130330 三方命名分歧）；id 缺失时名字唯一反查；
   同名多 id 与无法映射者进报告并从消费面剔除；
4. 产出快照 assets/seed_data/training_reference.json（含 provenance 与近似口径
   登记）+ Web 消费副本由 scripts/sync-seed-data.mjs 从快照同步（public/data/
   为生成产物不入库）；Android 经 sourceSets 直引 assets/ 目录，无需副本。
   映射报告（机器清单）落 docs/data/bwiki_training_reference_mapping.json
   （入库，供数据债台账 DBT-DATA-024 引用；tools/reports/ 为 gitignore 区不放登记物证）。

用法：
  python tools/fetch_bwiki_training_reference.py            # 联网抓取并重写快照
  python tools/fetch_bwiki_training_reference.py --offline  # 用 tools/cache/bwiki/ 缓存
  python tools/fetch_bwiki_training_reference.py --check    # 只校验映射健康度，不写文件
  python tools/fetch_bwiki_training_reference.py --if-changed
        # 定时入口：先查两源页最新修订时间戳，与快照 source.wiki_revisions 一致
        # 则跳过（打印 WIKI_UNCHANGED，退出码 3）；有修订才全量重抓并写入新戳。
        # 退出码契约：0=已更新（或 --check 通过）/ 3=无修订跳过 / 1=出错。
        # 首轮快照无 wiki_revisions 时视作未知 → 执行一次全量抓取补记（bootstrap）。

定时保鲜管道（ADR-093 增补 2026-10-28）：调度器（NAS 定时任务 / 本机任务计划程序）
每周调 --if-changed，退出码 0 时再做 git checkpoint（定向 add 快照+报告两文件）与
Web 静态热替换（deploy/deploy_training_reference.py）；退出码 3 直接结束。
wiki 源页历史修订频率为月级（2026-09-09 为最近一次），高频抓取无意义。

快照内容 = 第三方聚合样本（近似口径，见 source.known_bias / convergence_path，
数据债台账 DBT-DATA-024）：只做对手假设/推荐参考，禁止回填用户槽位养成
（CORR-LINEUP-003 四项不预置红线）。source.wiki_revisions 记录两源页抓取时点的
最新修订时间戳，使「快照滞后 wiki 多少」成为可度量字段（L1-019）。
"""
from __future__ import annotations

import argparse
import datetime
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

PROJECT_ROOT = Path(__file__).resolve().parents[1]
PETS_JSON = PROJECT_ROOT / 'assets' / 'seed_data' / 'pets.json'
SKILLS_JSON = PROJECT_ROOT / 'assets' / 'seed_data' / 'skills.json'
OUT_SNAPSHOT = PROJECT_ROOT / 'assets' / 'seed_data' / 'training_reference.json'
OUT_WEB_COPY = (PROJECT_ROOT / 'desktop' / 'web' / 'packages' / 'web-app'
                / 'public' / 'data' / 'training_reference.json')
OUT_REPORT = (PROJECT_ROOT / 'docs' / 'data'
              / 'bwiki_training_reference_mapping.json')
CACHE_DIR = PROJECT_ROOT / 'tools' / 'cache' / 'bwiki'

API = 'https://wiki.biligame.com/nrc/api.php'
PAGES = {
    'training': 'Module:Pets/data/TrainingReference',
    'catalog': 'Module:Pets/data/Catalog',
}
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) loy_showdown-training-ref/1.0 '
      '(seed-data reference ingestion; contact: repo maintainer)')
# SSRF 护栏：协议与主机白名单（Mimosa 要求；仅允许 Bwiki 官方 API 域）
ALLOWED_SCHEMES = {'https'}
ALLOWED_HOSTS = {'wiki.biligame.com'}

# ── 输出裁剪口径（消费面只需头部；长尾进报告不进快照）──
TOP_SKILLS = 15
TOP_NATURES = 8
TOP_BLOODS = 3
# talent 只有 6 项（六维天分），全量保留（top-3 组合消费需要）


def check_path(p: Path) -> Path:
    resolved = Path(p).resolve()
    if not resolved.is_relative_to(PROJECT_ROOT):
        raise SystemExit(f'路径越界，拒绝访问: {p}')
    return resolved


def validate_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in ALLOWED_SCHEMES or parsed.hostname not in ALLOWED_HOSTS:
        raise SystemExit(f'URL 不在白名单内，拒绝请求: {parsed.scheme}://{parsed.hostname}')
    assert_public_host(parsed.hostname)


def assert_public_host(hostname: str) -> None:
    """DNS 解析级护栏（Mimosa SSRF 要求，防 rebinding/内网穿透）：白名单主机
    解析出的所有 IP 必须为公网，命中私网/环回/链路本地/保留段即拒绝。"""
    import ipaddress
    import socket
    try:
        infos = socket.getaddrinfo(hostname, None)
    except OSError as exc:
        raise SystemExit(f'主机解析失败，拒绝请求: {hostname}（{exc}）')
    if not infos:
        raise SystemExit(f'主机解析为空，拒绝请求: {hostname}')
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if (ip.is_private or ip.is_loopback or ip.is_link_local
                or ip.is_reserved or ip.is_multicast or ip.is_unspecified):
            raise SystemExit(f'主机解析到非公网地址，拒绝请求: {hostname} → {ip}')


def _page_key(title: str) -> str:
    """命名空间无关的页面键：该 wiki 将 Module: 本地化为 模块:（API 返回标题带
    本地化前缀），取首个冒号之后的页面名并折叠大小写/下划线差异。"""
    return title.split(':', 1)[-1].replace('_', ' ').casefold()


def fetch_page_revisions(pages: list[str]) -> dict[str, str]:
    """两源页最新修订时间戳（MediaWiki action=query，一次请求）。"""
    import requests
    titles = '|'.join(p.replace(' ', '_') for p in pages)
    url = (f'{API}?action=query&titles={titles}'
           f'&prop=revisions&rvprop=timestamp&format=json&formatversion=2')
    validate_url(url)
    resp = requests.get(url, headers={'User-Agent': UA}, timeout=60,
                        allow_redirects=False)
    resp.raise_for_status()
    by_key: dict[str, str] = {}
    for page_payload in resp.json().get('query', {}).get('pages', []):
        revs = page_payload.get('revisions') or []
        if revs and revs[0].get('timestamp'):
            by_key[_page_key(page_payload.get('title') or '')] = revs[0]['timestamp']
    out: dict[str, str] = {}
    for page in pages:
        ts = by_key.get(_page_key(page))
        if not ts:
            raise SystemExit(f'修订时间戳查询缺页：{page}')
        out[page] = ts
    return out


def fetch_wikitext(page: str, offline: bool) -> str:
    """单页 wikitext（MediaWiki action=parse）。offline 时读 tools/cache/bwiki/。"""
    import requests
    url = (f'{API}?action=parse&page='
           f'{page.replace(" ", "%20").replace("/", "%2F").replace(":", "%3A")}'
           f'&prop=wikitext&format=json&formatversion=2')
    validate_url(url)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_file = CACHE_DIR / (page.replace('/', '_').replace(':', '_') + '.json')
    if offline:
        if not cache_file.exists():
            raise SystemExit(f'--offline 但无缓存：{cache_file}')
        return json.loads(cache_file.read_text(encoding='utf-8'))['parse']['wikitext']
    resp = requests.get(url, headers={'User-Agent': UA}, timeout=60,
                        allow_redirects=False)
    resp.raise_for_status()
    payload = resp.json()
    wikitext = payload.get('parse', {}).get('wikitext', '')
    if not wikitext:
        raise SystemExit(f'页面无 wikitext：{page}')
    cache_file.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
    return wikitext


# ── Lua 表浅解析（仅限本模块的规整形态：{k=v,...} 无嵌套函数）──

def block_at(s: str, start: int) -> str:
    """从 s[start] == '{' 起返回平衡花括号块。"""
    if start >= len(s) or s[start] != '{':
        raise ValueError(f'非花括号起始: {s[start:start + 20]!r}')
    depth = 0
    for i in range(start, len(s)):
        if s[i] == '{':
            depth += 1
        elif s[i] == '}':
            depth -= 1
            if depth == 0:
                return s[start:i + 1]
    raise ValueError('花括号不平衡')


def unquote(v: str) -> str:
    return v[1:-1].replace('\\"', '"') if len(v) >= 2 and v[0] == '"' else v


def top_level_fields(body: str) -> dict[str, str]:
    """块体 → 顶层字段（跳过嵌套表内的同名 key；值保留原文字）。"""
    out: dict[str, str] = {}
    i = 1
    while i < len(body) - 1:
        m = re.match(r'(\w+)=', body[i:])
        if not m:
            i += 1
            continue
        vs = i + m.end()
        if vs < len(body) and body[vs] == '{':
            val = block_at(body, vs)
            nxt = vs + len(val)
        else:
            m2 = re.match(r'"((?:[^"\\]|\\.)*)"|([^,}]+)', body[vs:])
            val = m2.group(0)
            nxt = vs + m2.end()
        out[m.group(1)] = val
        i = nxt + 1
    return out


def parse_count_pairs(block: str) -> list[tuple[int, int]]:
    """{{id,count},...} → [(id, count)]（保持原顺序 = 降序）。"""
    return [(int(a), int(b)) for a, b in re.findall(r'\{(\d+),(\d+)\}', block)]


def parse_label_map(block: str) -> dict[int, dict[str, str]]:
    """{[id]={...name="x"...},...} → {id: {...}}（标签块字段扁平，无嵌套）。"""
    out: dict[int, dict[str, str]] = {}
    for m in re.finditer(r'\[(\d+)\]=\{', block):
        body = block_at(block, m.end() - 1)
        fields = dict(re.findall(r'(\w+)="((?:[^"\\]|\\.)*)"', body))
        out[int(m.group(1))] = {k: v.replace('\\"', '"') for k, v in fields.items()}
    return out


def parse_training_reference(wikitext: str) -> tuple[dict, dict[int, dict]]:
    """→ (labels{blood,nature,skill,talent}, pets{game_id: {pvp,world}})。"""
    labels_m = re.match(r'return \{labels=\{', wikitext)
    if not labels_m:
        raise SystemExit('TrainingReference 结构变更：缺 labels 头')
    labels_body = block_at(wikitext, labels_m.end() - 1)
    labels = {}
    for dim in ('blood', 'nature', 'skill', 'talent'):
        m = re.search(rf'{dim}=\{{', labels_body)
        labels[dim] = parse_label_map(block_at(labels_body, m.end() - 1)) if m else {}

    pets: dict[int, dict] = {}
    anchor = wikitext.find('},pets={')
    if anchor < 0:
        raise SystemExit('TrainingReference 结构变更：缺 pets 体')
    pets_sec = wikitext[anchor + 2:]
    for m in re.finditer(r'\[(\d+)\]=\{', pets_sec):
        gid = int(m.group(1))
        body = block_at(pets_sec, m.end() - 1)
        scenes: dict[str, dict] = {}
        for scene in ('pvp', 'world'):
            sm = re.search(rf'{scene}=\{{', body)
            if not sm:
                continue
            sbody = block_at(body, sm.end() - 1)
            dims: dict[str, list[tuple[int, int]]] = {}
            for dim in ('blood', 'nature', 'skill', 'talent'):
                dm = re.search(rf'{dim}=\{{', sbody)
                dims[dim] = parse_count_pairs(block_at(sbody, dm.end() - 1)) if dm else []
            scenes[scene] = dims
        pets[gid] = scenes
    return labels, pets


def parse_catalog(wikitext: str) -> dict[int, dict]:
    """→ {game_id: {name, title, number, stage}}（顶层字段；name 取条目本名，
    不取 ecology.fruits 等嵌套同名 key）。"""
    out: dict[int, dict] = {}
    for m in re.finditer(r'pet_\d+=\{', wikitext):
        body = block_at(wikitext, m.end() - 1)
        fields = top_level_fields(body)
        gid = fields.get('game_id')
        name = fields.get('name')
        if not gid or not name:
            continue
        number = fields.get('number', '')
        stage = fields.get('stage', '')
        out[int(gid)] = {
            'name': unquote(name),
            'title': unquote(fields.get('title', '""')),
            'number': unquote(number.strip('"')) if number else None,
            'stage': int(stage) if stage.isdigit() else None,
        }
    return out


def title_desc(title: str) -> str:
    """「钻石蜗（西瓜碧玺的样子）」→「西瓜碧玺的样子」（无括号返回空串）。"""
    m = re.search(r'（([^）]+)）', title or '')
    return m.group(1) if m else ''


# ── 对齐我方种子 ──

def load_ours() -> tuple[dict[int, list[dict]], list[dict], dict[int, str], dict[str, list[int]]]:
    """→ (forms_by_gid: gid→[形态记录], forms_all, skill_id→name, skill_name→[ids])。"""
    pets = json.loads(check_path(PETS_JSON).read_text(encoding='utf-8'))['pets']
    forms_by_gid: dict[int, list[dict]] = {}
    forms_all: list[dict] = []
    for fam in pets:
        for form in fam['forms']:
            rec = {
                'family_id': fam['family_id'],
                'form_uid': form.get('form_uid'),
                'pet_name': form.get('pet_name'),
                'form_name': form.get('form_name') or '',
                'form_type': form.get('form_type'),
                'pokedex_no': form.get('pokedex_no'),
                'game_base_conf_id': form.get('game_base_conf_id'),
            }
            forms_all.append(rec)
            gid = rec['game_base_conf_id']
            if isinstance(gid, int):
                forms_by_gid.setdefault(gid, []).append(rec)
    skills = json.loads(check_path(SKILLS_JSON).read_text(encoding='utf-8'))
    skills = skills.get('skills', skills if isinstance(skills, list) else [])
    skill_names: dict[int, str] = {}
    names_to_ids: dict[str, list[int]] = {}
    for s in skills:
        skill_names[s['id']] = s['name']
        names_to_ids.setdefault(s['name'], []).append(s['id'])
    return forms_by_gid, forms_all, skill_names, names_to_ids


def map_skill_ids(labels_skill: dict, skill_names: dict[int, str],
                  names_to_ids: dict[str, list[int]]
                  ) -> tuple[dict[int, int], dict]:
    """wiki 技能 id → 我方 id。id 命中即用（名字分歧只留痕）；id 缺失走名字唯一
    反查。返回 (映射表, 违规报告)。"""
    mapping: dict[int, int] = {}
    report = {'id_join': 0, 'name_divergence': [], 'name_join': [],
              'name_ambiguous': [], 'unmapped': []}
    for wid, meta in labels_skill.items():
        wname = meta.get('name', '')
        if wid in skill_names:
            mapping[wid] = wid
            report['id_join'] += 1
            if skill_names[wid] != wname:
                # 同 id 异名 = 来源间命名分歧（如 振翅/虫蛊 7130330），id 判定优先
                report['name_divergence'].append(
                    {'skill_id': wid, 'wiki_name': wname, 'our_name': skill_names[wid]})
            continue
        cands = names_to_ids.get(wname, [])
        if len(cands) == 1:
            mapping[wid] = cands[0]
            report['name_join'].append(
                {'wiki_id': wid, 'wiki_name': wname, 'our_id': cands[0]})
        elif len(cands) > 1:
            report['name_ambiguous'].append(
                {'wiki_id': wid, 'wiki_name': wname, 'our_ids': cands})
        else:
            report['unmapped'].append({'wiki_id': wid, 'wiki_name': wname})
    return mapping, report


def map_forms(forms_by_gid: dict[int, list[dict]], forms_all: list[dict],
              catalog: dict[int, dict], wiki_gids: set[int]
              ) -> tuple[dict[int, dict], dict[int, list[str]], dict]:
    """wiki game_id → 我方形态。返回 (映射表[gid→主形态], gid→[form_uid], 报告)。"""
    mapping: dict[int, dict] = {}
    gid_to_uids: dict[int, list[str]] = {}
    report = {'gid_join': [], 'gid_conflict': [], 'name_join': [], 'ambiguous': [],
              'our_duplicate_gid': [], 'our_only': [], 'wiki_only': []}
    used: set[str] = set()

    # ① id 直连（名字不一致只留痕，不改判——id 是游戏自身身份）
    for gid in sorted(wiki_gids & set(forms_by_gid)):
        recs = forms_by_gid[gid]
        mapping[gid] = recs[0]
        gid_to_uids[gid] = [r['form_uid'] for r in recs]
        used.update(r['form_uid'] for r in recs)
        wname = (catalog.get(gid) or {}).get('name')
        report['gid_join'].append({
            'wiki_gid': gid, 'wiki_name': wname,
            'our_pet_name': recs[0]['pet_name'],
            'name_match': wname == recs[0]['pet_name'],
            'our_form_uids': gid_to_uids[gid]})
        if len(recs) > 1:
            report['our_duplicate_gid'].append(
                {'gid': gid, 'our_form_uids': gid_to_uids[gid],
                 'pet_names': [r['pet_name'] for r in recs]})

    # ② 名字兜底：title 括号形态描述消歧 → 名字唯一命中
    def candidates(name: str) -> list[dict]:
        return [f for f in forms_all if f['pet_name'] == name and f['form_uid'] not in used]

    for gid in sorted(wiki_gids - set(mapping)):
        meta = catalog.get(gid) or {}
        wname = meta.get('name')
        if not wname:
            continue
        cands = candidates(wname)
        chosen = None
        how = None
        desc = title_desc(meta.get('title', ''))
        if desc:
            matched = [c for c in cands if c['form_name'] == desc]
            if len(matched) == 1:
                chosen, how = matched[0], 'name+form_desc'
        if chosen is None and len(cands) == 1:
            chosen, how = cands[0], 'name_unique'
        if chosen is not None:
            mapping[gid] = chosen
            gid_to_uids[gid] = [chosen['form_uid']]
            used.add(chosen['form_uid'])
            entry = {'wiki_gid': gid, 'wiki_name': wname, 'join': how,
                     'our_form_uid': chosen['form_uid'],
                     'our_gid': chosen['game_base_conf_id']}
            ogid = chosen['game_base_conf_id']
            if isinstance(ogid, int) and ogid != gid:
                # 我方 gid 与 wiki gid 分歧（如 圣光迪莫 3048 vs 5025）：
                # 仍按名字接入，但强制留痕，禁止静默
                entry['gid_mismatch'] = {'our_gid': ogid, 'wiki_gid': gid}
                report['gid_conflict'].append(dict(entry))
            report['name_join'].append(entry)
        elif len(cands) > 1:
            report['ambiguous'].append(
                {'wiki_gid': gid, 'wiki_name': wname,
                 'wiki_title_desc': desc,
                 'our_form_uids': [c['form_uid'] for c in cands],
                 'our_form_names': [c['form_name'] for c in cands]})

    # ③ 两侧孤儿（供数据债登记）
    for f in forms_all:
        if f['form_uid'] in used:
            continue
        report['our_only'].append(
            {'pet_name': f['pet_name'], 'form_name': f['form_name'],
             'form_type': f['form_type'], 'our_gid': f['game_base_conf_id']})
    joined = set(mapping)
    for gid in sorted(wiki_gids - joined):
        c = catalog.get(gid, {})
        report['wiki_only'].append(
            {'wiki_gid': gid, 'name': c.get('name'), 'title': c.get('title')})
    return mapping, gid_to_uids, report


def trim_scene(dims: dict[str, list[tuple[int, int]]], labels: dict,
               skill_map: dict[int, int], sample: int,
               unmapped_skill_ids: dict[int, str]) -> dict:
    """单场景裁剪 → {sample, skills, natures, talents, bloods}（share=count/样本）。"""

    def items(pairs: list[tuple[int, int]], dim: str, top: int | None) -> list[dict]:
        out = []
        for wid, count in pairs[:top]:
            meta = labels.get(dim, {}).get(wid, {})
            out.append({'id': wid, 'name': meta.get('name', str(wid)),
                        'count': count,
                        'share': round(count / sample, 4) if sample else 0.0})
        return out

    out_skills = []
    n = 0
    for wid, count in dims.get('skill', []):
        if n >= TOP_SKILLS:
            break
        meta = labels.get('skill', {}).get(wid, {})
        if wid not in skill_map:
            unmapped_skill_ids[wid] = meta.get('name', '?')
            continue
        out_skills.append({'id': skill_map[wid], 'name': meta.get('name', str(wid)),
                           'count': count,
                           'share': round(count / sample, 4) if sample else 0.0})
        n += 1
    return {
        'sample': sample,
        'skills': out_skills,
        'natures': items(dims.get('nature', []), 'nature', TOP_NATURES),
        'talents': items(dims.get('talent', []), 'talent', None),
        'bloods': items(dims.get('blood', []), 'blood', TOP_BLOODS),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true',
                        help='用 tools/cache/bwiki/ 缓存而非联网')
    parser.add_argument('--check', action='store_true',
                        help='只打印映射健康度，不写快照')
    parser.add_argument('--if-changed', action='store_true',
                        help='定时入口：wiki 源页无新修订则跳过（退出码 3）')
    args = parser.parse_args()

    wiki_revisions: dict[str, str] | None = None
    if args.offline:
        if args.if_changed:
            print('  --offline 无法查询修订时间戳，跳过变更闸门（走缓存全量）')
    else:
        # 2026-11-13：**修订戳对全量抓取同样必须记录**（原先只随 --if-changed 写）。
        # 否则一次手工全量抓取会把 source.wiki_revisions 抹成空 ⇒ 下次 --if-changed 视作
        # bootstrap 无条件重抓，且「快照滞后 wiki 多久」这个可度量字段丢失（L1-019）。
        current_revs = fetch_page_revisions(list(PAGES.values()))
        if args.if_changed:
            recorded: dict[str, str] = {}
            if OUT_SNAPSHOT.exists():
                try:
                    recorded = (json.loads(OUT_SNAPSHOT.read_text(encoding='utf-8'))
                                .get('source', {}).get('wiki_revisions', {}) or {})
                except (json.JSONDecodeError, OSError):
                    recorded = {}
            if recorded and all(current_revs.get(k) == v for k, v in recorded.items()):
                print(f'WIKI_UNCHANGED {min(current_revs.values())} '
                      f'（两源页修订时间戳与快照一致，跳过重抓）')
                return 3
            if not recorded:
                print('  快照无 wiki_revisions 记录，本轮全量抓取补记（bootstrap）')
        wiki_revisions = current_revs

    print('抓取 TrainingReference / Catalog …')
    tr_text = fetch_wikitext(PAGES['training'], args.offline)
    cat_text = fetch_wikitext(PAGES['catalog'], args.offline)
    labels, pets = parse_training_reference(tr_text)
    catalog = parse_catalog(cat_text)
    forms_by_gid, forms_all, skill_names, names_to_ids = load_ours()
    print(f'  wiki 形态条目 {len(pets)}（labels: skill {len(labels["skill"])} / '
          f'nature {len(labels["nature"])} / talent {len(labels["talent"])}）')

    skill_map, skill_report = map_skill_ids(labels['skill'], skill_names, names_to_ids)
    form_map, gid_to_uids, form_report = map_forms(
        forms_by_gid, forms_all, catalog, set(pets))

    unmapped_skill_ids: dict[int, str] = {}
    forms_out: dict[str, dict] = {}
    by_form_uid: dict[str, str] = {}
    by_pet_name: dict[str, str] = {}
    sample_warnings: list[str] = []
    for gid, ours in sorted(form_map.items()):
        scenes_in = pets.get(gid, {})
        scenes_out = {}
        for scene, dims in scenes_in.items():
            blood_total = sum(c for _, c in dims.get('blood', []))
            if blood_total and blood_total != 10000:
                sample_warnings.append(f'{gid}/{scene} blood 合计 {blood_total} ≠ 10000')
            scenes_out[scene] = trim_scene(dims, labels, skill_map, blood_total or 0,
                                           unmapped_skill_ids)
        forms_out[str(gid)] = {
            'wiki_name': (catalog.get(gid) or {}).get('name'),
            'ours': {'form_uid': ours['form_uid'], 'pet_name': ours['pet_name'],
                     'form_name': ours['form_name'], 'family_id': ours['family_id']},
            'scenes': scenes_out,
        }
        for uid in gid_to_uids.get(gid, [ours['form_uid']]):
            by_form_uid[uid] = str(gid)
        by_pet_name.setdefault(ours['pet_name'], str(gid))

    report = {
        'generated_at': _now(),
        'skill_mapping': skill_report,
        'form_mapping': form_report,
        'unmapped_skill_ids_in_snapshot': unmapped_skill_ids,
        'sample_semantics_warnings': sample_warnings,
    }

    print(f'  形态对齐: id 直连 {len(form_report["gid_join"])}（名字不符 '
          f'{sum(1 for x in form_report["gid_join"] if not x["name_match"])}）/ '
          f'名字兜底 {len(form_report["name_join"])} / gid 分歧留痕 '
          f'{len(form_report["gid_conflict"])} / 歧义未解 {len(form_report["ambiguous"])}')
    print(f'  技能映射: id 直连 {skill_report["id_join"]}（异名留痕 '
          f'{len(skill_report["name_divergence"])}）/ 名字反查 '
          f'{len(skill_report["name_join"])} / 未映射 {len(skill_report["unmapped"])}')
    if sample_warnings:
        print(f'  ⚠ 样本口径警告 {len(sample_warnings)} 条（详见报告）')

    if args.check:
        return 0

    snapshot = {
        'schema_version': 1,
        'generated_at': _now(),
        'source': {
            'name': 'BWIKI 洛克王国世界WIKI · Module:Pets/data/TrainingReference',
            'url': 'https://wiki.biligame.com/nrc/wiki/Module:Pets/data/TrainingReference',
            'scene_total': 10000,
            'sample_semantics': (
                '每形态×场景 10000 样本池：blood/nature 各计 1/样本；'
                'skill 计数 = 携带该技能的样本数（携带率 = count/10000）；'
                'talent 计数 ≈ 3/样本（天分加点项，与我方「3 项天分 60」口径同构）'),
            'known_bias': (
                '第三方聚合样本（官方/社区统计口径未披露）：段位与版本混合、'
                '无局数与时段元数据，仅反映采集时点环境；技能映射缺口见 '
                'docs/data/bwiki_training_reference_mapping.json'),
            'convergence_path': (
                '本地实战 pet-builds（ADR-091 自采）样本充分（usage≥10 且头名 share≥0.3）'
                '后 live 口径优先，本数据降级为参考层；禁止回填用户槽位养成'
                '（CORR-LINEUP-003）'),
            **({'fetched_at': _now(),
                'wiki_revisions': wiki_revisions} if wiki_revisions else {}),
        },
        'labels': {
            'nature': {str(k): v for k, v in labels['nature'].items()},
            'talent': {str(k): v for k, v in labels['talent'].items()},
            'blood': {str(k): v for k, v in labels['blood'].items()},
        },
        'forms': forms_out,
        'by_form_uid': by_form_uid,
        'by_pet_name': by_pet_name,
    }

    OUT_REPORT.parent.mkdir(parents=True, exist_ok=True)
    OUT_REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2),
                          encoding='utf-8')
    payload = json.dumps(snapshot, ensure_ascii=False, separators=(',', ':'))
    for target in (OUT_SNAPSHOT, OUT_WEB_COPY):
        check_path(target).parent.mkdir(parents=True, exist_ok=True)
        check_path(target).write_text(payload, encoding='utf-8')
    print(f'WIKI_UPDATED 快照 {len(payload) // 1024}KB → '
          f'{OUT_SNAPSHOT.relative_to(PROJECT_ROOT)} + Web 副本；'
          f'报告 → {OUT_REPORT.relative_to(PROJECT_ROOT)}')
    return 0


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


if __name__ == '__main__':
    sys.exit(main())
