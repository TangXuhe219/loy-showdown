"""external-source「精灵采用率」API 采集器（ADR-227 P1，2026-10-29 建立）。

背景：external-source（ROCO Wiki 开发者）赠送 `usage` 权限 API key，按 pet_base_id 查
world/PVP 两组 top_skill/top_talent/top_nature/top_blood 采用率。与 BWIKI
TrainingReference（ADR-093，本仓既有单源）同槽位、同 gid 基础配置粒度，但
快照当日级（逐精灵滚动更新）。ADR-227 D1 拍板：以**平行快照**接入、双源并行
对账、禁静默换源；本脚本只落数据面，消费面零改动。

职责（单向：API → 本地快照，禁止反向写库）：
1. 扫描键 = 我方 pets.json `game_base_conf_id` 全集 + 5 例 gid_conflict 的
   wiki 侧 gid（ADR-227 D3 冲突佐证用途，kind=wiki_conflict_witness）；
2. 30rpm 节流（≥2.1s 间隔+抖动）；502=该精灵本周期无统计（记缺不报错）；
   429 退避重试；401/403=key 失效立即中止；连续非 502 错误 >10 中止（防自旋）；
3. 产出平行快照 assets/seed_data/external-source_pet_stat.json（forms[gid] 形状对齐
   training_reference.json：scenes.{pvp,world}.{skills,natures,talents,bloods}
   [].{id,name,ratio,share}，share=ratio/10000；TOP 裁剪对齐 BWiki 口径
   skills 15/natures 8/bloods 3/talents 6 全量；逐精灵 version/queried_at/
   cache 全量留痕——其上游为逐精灵滚动快照，全库无单一「统计日」）；
4. 映射报告 docs/data/external-source_pet_stat_mapping.json：sweep 计数、gid_conflict
   双侧佐证（id 存在性+数据有无，非终裁）、external-source 收集 id↔名 × BWiki labels
   一致性校验、技能名解析率。

凭证治理：key 只从环境变量 ROCO_API_KEY 或 ~/.loy/external-source_rocom_pet_stat_api_key.txt
读取；日志只打来源与后 4 位指纹，禁止全文入库/入日志。key 为可撤凭证：401/403
优雅中止，不重试自旋。

用法：
  python tools/fetch_external-source_pet_stat.py                 # 全量扫描并重写快照
  python tools/fetch_external-source_pet_stat.py --limit 5       # 只扫前 5 个 gid（调试）
  python tools/fetch_external-source_pet_stat.py --gids 3002,3397
  python tools/fetch_external-source_pet_stat.py --check         # 只校验现有快照健康度
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
import random
import sys
import time
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
PETS_JSON = PROJECT_ROOT / 'assets' / 'seed_data' / 'pets.json'
BREF_JSON = PROJECT_ROOT / 'assets' / 'seed_data' / 'training_reference.json'
OUT_SNAPSHOT = PROJECT_ROOT / 'assets' / 'seed_data' / 'external-source_pet_stat.json'
OUT_REPORT = PROJECT_ROOT / 'docs' / 'data' / 'external-source_pet_stat_mapping.json'
# NAS 容器运行时经 external-source_OUT_DIR 把产出引到挂载卷（如 /data），仓库树保持干净；
# 未设该 env 时维持本机默认路径不变（ADR-227 §4 调度）。
if os.environ.get('external-source_OUT_DIR'):
    _out = Path(os.environ['external-source_OUT_DIR'])
    OUT_SNAPSHOT = _out / OUT_SNAPSHOT.name
    OUT_REPORT = _out / OUT_REPORT.name
KEY_FILE = Path(os.environ.get('USERPROFILE', str(Path.home()))) / '.loy' / \
    'external-source_rocom_pet_stat_api_key.txt'

API = 'https://api.external-source.com/api/v1/games/rocom/ingame/pet/stat'
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) loy_showdown-pet-stat/1.0 '
      '(seed-data reference ingestion; contact: repo maintainer)')
ALLOWED_SCHEMES = {'https'}
ALLOWED_HOSTS = {'api.external-source.com'}

# TOP 裁剪对齐 BWiki 快照口径（ADR-227 D4）；talent 全量（6 项）
TOP_SKILLS = 15
TOP_NATURES = 8
TOP_BLOODS = 3

THROTTLE_BASE_S = 2.1      # 30/min 限流下留余量（约 28/min）
RETRY_429_SLEEP_S = 65     # 限流窗口整分钟 + 余量
RETRY_5XX_SLEEP_S = 10
MAX_CONSECUTIVE_ERRORS = 10

# 节流抖动用加密安全源（Mimosa：不使用可预测随机）
rng = random.SystemRandom()


def check_path(p: Path) -> Path:
    resolved = Path(p).resolve()
    if not resolved.is_relative_to(PROJECT_ROOT):
        raise SystemExit(f'路径越界，拒绝访问: {p}')
    return resolved


def validate_url(url: str) -> None:
    from urllib.parse import urlparse
    parsed = urlparse(url)
    if parsed.scheme not in ALLOWED_SCHEMES or parsed.hostname not in ALLOWED_HOSTS:
        raise SystemExit(f'URL 不在白名单内，拒绝请求: {parsed.scheme}://{parsed.hostname}')
    import ipaddress
    import socket
    try:
        infos = socket.getaddrinfo(parsed.hostname, None)
    except OSError as exc:
        raise SystemExit(f'主机解析失败，拒绝请求: {parsed.hostname}（{exc}）')
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if (ip.is_private or ip.is_loopback or ip.is_link_local
                or ip.is_reserved or ip.is_multicast or ip.is_unspecified):
            raise SystemExit(f'主机解析到非公网地址，拒绝请求: {parsed.hostname} → {ip}')


def load_key() -> tuple[str, str]:
    """→ (key, 来源描述)。日志只打来源与后 4 位指纹。"""
    env = os.environ.get('ROCO_API_KEY', '').strip()
    if env:
        return env, 'env ROCO_API_KEY'
    if KEY_FILE.exists():
        key = KEY_FILE.read_text(encoding='utf-8').strip()
        if key:
            return key, f'~/.loy/{KEY_FILE.name}'
    raise SystemExit(f'未找到 API key：设 ROCO_API_KEY 或写入 {KEY_FILE}')


def now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def display_path(p: Path) -> str:
    """日志友好路径：仓库内显示相对路径，覆盖输出目录（NAS 卷）显示绝对路径。"""
    try:
        return str(p.relative_to(PROJECT_ROOT))
    except ValueError:
        return str(p)


def load_sweep_list() -> tuple[list[dict], dict[int, list[dict]]]:
    """→ (扫描清单[{gid,kind}], forms_by_gid)。清单 = 我方 gid 全集 + 冲突佐证 wiki gid。"""
    pets = json.loads(check_path(PETS_JSON).read_text(encoding='utf-8'))['pets']
    forms_by_gid: dict[int, list[dict]] = {}
    for fam in pets:
        for form in fam['forms']:
            gid = form.get('game_base_conf_id')
            if isinstance(gid, int):
                forms_by_gid.setdefault(gid, []).append(form)
    entries: dict[int, dict] = {}
    for gid, forms in forms_by_gid.items():
        primary = next((f for f in forms if not (f.get('form_name') or '')), forms[0])
        entries[gid] = {
            'gid': gid, 'kind': 'our_gid',
            'pet_name': primary.get('pet_name'),
            'form_uids': [f.get('form_uid') for f in forms],
        }
    conflict_gids: list[int] = []
    report_path = PROJECT_ROOT / 'docs' / 'data' / 'bwiki_training_reference_mapping.json'
    if report_path.exists():
        fm = json.loads(report_path.read_text(encoding='utf-8')).get('form_mapping', {})
        for item in fm.get('gid_conflict', []):
            wgid = (item.get('gid_mismatch') or {}).get('wiki_gid')
            if isinstance(wgid, int) and wgid not in entries:
                entries[wgid] = {
                    'gid': wgid, 'kind': 'wiki_conflict_witness',
                    'pet_name': item.get('wiki_name'), 'form_uids': [],
                }
                conflict_gids.append(wgid)
    return sorted(entries.values(), key=lambda e: e['gid']), forms_by_gid


def fetch_one(session, key: str, gid: int) -> dict:
    """单 gid 查询。返回 {status, payload?}：status ∈ ok/no_stats/error。"""
    import requests
    validate_url(API)
    headers = {'X-API-Key': key, 'Content-Type': 'application/json', 'User-Agent': UA}
    body = json.dumps({'pet_base_id': gid})
    last_err = ''
    for attempt in (1, 2):
        try:
            resp = session.post(API, data=body, headers=headers, timeout=30,
                                allow_redirects=False)
        except requests.RequestException as exc:
            last_err = f'request:{exc}'
            time.sleep(RETRY_5XX_SLEEP_S)
            continue
        if resp.status_code == 200:
            payload = resp.json()
            if payload.get('code') != 0:
                return {'status': 'error', 'err': f"code={payload.get('code')} {payload.get('message')}"}
            return {'status': 'ok', 'payload': payload}
        if resp.status_code in (401, 403):
            raise SystemExit(f'key 鉴权失败（HTTP {resp.status_code}）——'
                             f'key 可能被停用/轮换，中止不重试（来源指纹 …{key[-4:]}）')
        if resp.status_code == 429:
            if attempt == 1:
                print(f'    429 限流，退避 {RETRY_429_SLEEP_S}s …')
                time.sleep(RETRY_429_SLEEP_S)
                continue
            return {'status': 'error', 'err': '429 限流（退避后仍限）'}
        if resp.status_code == 502:
            # 上游无统计或暂不可用且无缓存：按「本周期缺记」处理（ADR-227 §2）
            return {'status': 'no_stats'}
        last_err = f'http:{resp.status_code}'
        if attempt == 1:
            time.sleep(RETRY_5XX_SLEEP_S)
    return {'status': 'error', 'err': last_err}


def trim_items(items: list[dict], top: int) -> list[dict]:
    """API 列表 → [{id,name,ratio,share}]（share=ratio/10000，保持返回序=rank 序）。"""
    out = []
    for it in items[:top]:
        ratio = it.get('ratio')
        if ratio is None:
            pct = it.get('percent')
            ratio = int(round(pct * 100)) if pct is not None else 0
        out.append({'id': it.get('id'), 'name': it.get('name') or str(it.get('id')),
                    'ratio': ratio, 'share': round(ratio / 10000, 4)})
    return out


def parse_payload(payload: dict, gid: int, meta: dict) -> dict | None:
    """成功响应 → forms[gid] 记录；无 records 时返回 None。"""
    data = payload.get('data') or {}
    recs = data.get('records') or []
    if not recs:
        return None
    rec = recs[0]
    if rec.get('pet_base_id') != gid:
        # 回包身份不符：按错误处理，禁止静默错挂（L1-019）
        raise ValueError(f'回包 pet_base_id={rec.get("pet_base_id")} ≠ 请求 {gid}')
    scenes: dict[str, dict] = {}
    for group in rec.get('statistics') or []:
        team = group.get('team_name')
        if team not in ('pvp', 'world'):
            continue
        scenes[team] = {
            'skills': trim_items(group.get('top_skill') or [], TOP_SKILLS),
            'natures': trim_items(group.get('top_nature') or [], TOP_NATURES),
            'talents': trim_items(group.get('top_talent') or [], None),
            'bloods': trim_items(group.get('top_blood') or [], TOP_BLOODS),
        }
    cache = payload.get('cache') or {}
    return {
        'handbook_id': rec.get('handbook_id'),
        'kind': meta['kind'],
        'ours': {'pet_name': meta['pet_name'], 'form_uids': meta['form_uids']},
        'version': data.get('version'),
        'queried_at': data.get('queried_at'),
        'cache': {'status': cache.get('status'), 'updated_at': cache.get('updated_at')},
        'scenes': scenes,
    }


def collect_labels(forms: dict) -> dict:
    """从全量返回收集 nature/talent/blood 的 id↔名（BWiki 快照 labels 同位）。"""
    labels: dict[str, dict] = {'nature': {}, 'talent': {}, 'blood': {}}
    for rec in forms.values():
        for scene in rec['scenes'].values():
            for dim, key in (('natures', 'nature'), ('talents', 'talent'),
                             ('bloods', 'blood')):
                for it in scene[dim]:
                    labels[key].setdefault(str(it['id']), {'name': it['name']})
    return labels


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--limit', type=int, default=0, help='只扫前 N 个 gid（调试）')
    parser.add_argument('--gids', type=str, default='', help='逗号分隔 gid 清单（调试）')
    parser.add_argument('--check', action='store_true', help='只校验现有快照健康度，不联网')
    args = parser.parse_args()

    if args.check:
        if not OUT_SNAPSHOT.exists():
            print('快照不存在')
            return 1
        snap = json.loads(OUT_SNAPSHOT.read_text(encoding='utf-8'))
        forms = snap.get('forms', {})
        hits = sum(1 for f in forms.values() if f['scenes'])
        versions = {f['version'] for f in forms.values() if f.get('version')}
        print(f"快照 forms={len(forms)} 有数据={hits} 无统计={len(forms) - hits} "
              f"distinct_version={len(versions)} "
              f"fetched_at={snap.get('source', {}).get('fetched_at')}")
        return 0

    key, key_source = load_key()
    print(f'key 来源: {key_source}（指纹 …{key[-4:]}）')

    sweep_list, _ = load_sweep_list()
    if args.gids:
        want = {int(g) for g in args.gids.split(',')}
        sweep_list = [e for e in sweep_list if e['gid'] in want]
    if args.limit:
        sweep_list = sweep_list[:args.limit]
    total = len(sweep_list)
    print(f'扫描清单 {total} 个 gid'
          f'（our_gid={sum(1 for e in sweep_list if e["kind"] == "our_gid")}，'
          f'冲突佐证={sum(1 for e in sweep_list if e["kind"] != "our_gid")}）')

    import requests
    session = requests.Session()
    forms: dict[str, dict] = {}
    counts = {'hit': 0, 'no_stats': 0, 'error': 0}
    errors: list[dict] = []
    consecutive_errors = 0
    started = time.time()

    for i, meta in enumerate(sweep_list, 1):
        gid = meta['gid']
        result = fetch_one(session, key, gid)
        if result['status'] == 'ok':
            try:
                rec = parse_payload(result['payload'], gid, meta)
            except ValueError as exc:
                print(f'  ✗ {gid}: {exc}')
                errors.append({'gid': gid, 'err': str(exc)})
                counts['error'] += 1
                consecutive_errors += 1
            else:
                if rec is None:
                    counts['no_stats'] += 1
                else:
                    forms[str(gid)] = rec
                    counts['hit'] += 1
                consecutive_errors = 0
        elif result['status'] == 'no_stats':
            counts['no_stats'] += 1
            consecutive_errors = 0
        else:
            counts['error'] += 1
            consecutive_errors += 1
            errors.append({'gid': gid, 'err': result.get('err')})
        if consecutive_errors >= MAX_CONSECUTIVE_ERRORS:
            print(f'  连续错误 {consecutive_errors} 次达到上限，中止（不写快照，'
                  f'映射报告保留已扫结果）')
            break
        if i % 50 == 0 or i == total:
            rate = i / max(time.time() - started, 1) * 60
            print(f'  [{i}/{total}] hit={counts["hit"]} no_stats={counts["no_stats"]} '
                  f'error={counts["error"]}（{rate:.0f} 次/分）')
        time.sleep(THROTTLE_BASE_S + rng.uniform(0, 0.4))

    # ── 冲突佐证（ADR-227 D3：id 存在性 + 数据有无，非终裁）──
    conflict_report: list[dict] = []
    mapping_path = (PROJECT_ROOT / 'docs' / 'data'
                    / 'bwiki_training_reference_mapping.json')
    if mapping_path.exists():
        fm = json.loads(mapping_path.read_text(encoding='utf-8')).get('form_mapping', {})
        for item in fm.get('gid_conflict', []):
            mis = item.get('gid_mismatch') or {}
            our, wiki = mis.get('our_gid'), mis.get('wiki_gid')
            conflict_report.append({
                'wiki_name': item.get('wiki_name'),
                'our_gid': our, 'wiki_gid': wiki,
                'our_hit': str(our) in forms, 'wiki_hit': str(wiki) in forms,
                'our_handbook': forms.get(str(our), {}).get('handbook_id'),
                'wiki_handbook': forms.get(str(wiki), {}).get('handbook_id'),
            })

    # ── id↔名 三方一致性（external-source 收集 × BWiki labels；我方语义表已经过
    # ADR-093 管道与 labels 对齐，此处校验两源）──
    labels = collect_labels(forms)
    labels_check: dict[str, dict] = {}
    if BREF_JSON.exists():
        bref_labels = json.loads(BREF_JSON.read_text(encoding='utf-8')).get('labels', {})
        for dim in ('nature', 'talent', 'blood'):
            mine = labels.get(dim, {})
            ref = {str(k): v.get('name') for k, v in (bref_labels.get(dim) or {}).items()}
            mismatch = [
                {'id': k, 'external-source': v['name'], 'bwiki': ref[k]}
                for k, v in mine.items() if k in ref and ref[k] != v['name']
            ]
            labels_check[dim] = {
                'external-source_ids': len(mine), 'bwiki_ids': len(ref),
                'overlap': sum(1 for k in mine if k in ref),
                'name_mismatch': mismatch,
            }

    unparsed = parsed = 0
    for rec in forms.values():
        for scene in rec['scenes'].values():
            for it in scene['skills']:
                if it['name'].startswith('ID '):
                    unparsed += 1
                else:
                    parsed += 1

    report = {
        'generated_at': now_iso(),
        'sweep': {
            'total': total, **counts,
            'aborted_consecutive_errors': consecutive_errors >= MAX_CONSECUTIVE_ERRORS,
            'elapsed_s': round(time.time() - started, 1),
            'errors': errors[:50],
        },
        'gid_conflict_evidence': conflict_report,
        'labels_check': labels_check,
        'skill_name_resolution': {'parsed': parsed, 'unparsed_placeholder': unparsed},
        'note': ('502=该精灵本周期无统计（非 id 不存在的证明）；'
                 'id↔名一致性以 BWiki labels 为参照（ADR-093 管道已与我方对齐）'),
    }
    OUT_REPORT.parent.mkdir(parents=True, exist_ok=True)
    OUT_REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=1),
                          encoding='utf-8')
    print(f"映射报告 → {display_path(OUT_REPORT)}")
    print(f"  冲突佐证: " + '; '.join(
        f"{c['wiki_name']} our={c['our_gid']}({'有' if c['our_hit'] else '无'})"
        f"/wiki={c['wiki_gid']}({'有' if c['wiki_hit'] else '无'})"
        for c in conflict_report))

    if counts['error'] and counts['hit'] == 0:
        print('零命中且有错误，不写快照')
        return 2
    if args.limit or args.gids:
        print('（--limit/--gids 调试模式：不写快照）')
        return 0

    snapshot = {
        'schema_version': 1,
        'generated_at': now_iso(),
        'source': {
            'name': 'external-source ROCO Wiki · ingame/pet/stat（usage 权限）',
            'url': API,
            'semantics': (
                'pet_base_id 维度（与我方 game_base_conf_id / BWIKI game_id 同一'
                '官方基础配置 id 空间，实测见 ADR-227 §2）×场景（pvp/world）四维'
                '采用率；ratio=万分比原始值，share=ratio/10000；无样本量/时段/段位'
                '元数据；top_talent=个体加成类别级（非整套 IV 组合分布）；技能/个体'
                '为多选、比例不加和 100%'),
            'known_bias': (
                '第三方聚合（external-source 魔法盒用户群，采集/去重/观战处理口径未披露）；'
                '技能名多为未解析占位（「ID 7050270」形式），id 为稳定键；'
                '近似等级见 DBT-DATA-024（ADR-227 不升级）'),
            'convergence_path': (
                '双源并行对账期（ADR-227 D1），换源决策另出须用户拍板；本地实战 '
                'pet-builds（ADR-091）仍是唯一收敛路径；禁止回填用户槽位养成'
                '（CORR-LINEUP-003）'),
            'fetched_at': now_iso(),
            'sweep': {'total': total, **counts},
            'version_note': '上游为逐精灵滚动快照：version 为各精灵自己的统计版本，'
                            '全库无单一「统计日」',
        },
        'labels': labels,
        'forms': dict(sorted(forms.items(), key=lambda kv: int(kv[0]))),
    }
    tmp = OUT_SNAPSHOT.with_suffix('.json.tmp')
    tmp.write_text(json.dumps(snapshot, ensure_ascii=False, indent=1),
                   encoding='utf-8')
    tmp.replace(OUT_SNAPSHOT)
    print(f"平行快照 → {display_path(OUT_SNAPSHOT)} "
          f"（forms={len(forms)} hit={counts['hit']} no_stats={counts['no_stats']}）")
    return 0


if __name__ == '__main__':
    sys.exit(main())
