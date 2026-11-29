"""BWiki 培养参考 × external-source 采用率 双源对账工具（ADR-227 D1/P1，2026-10-29）。

两份平行快照逐 gid × 场景 × 维度对比，产出机器报告 + 控制台摘要，为
ADR-227 P2「换源主裁」提供输入。本工具只读快照、只写报告，**不改任何
消费面**（换源决策另出，禁静默换源）。

对齐口径：
- gid 交集 = BWIKI forms 键 ∩ external-source forms 键（同一官方基础配置 id 空间，
  实测见 ADR-227 §2）；
- share 差值单位为百分点（pp = (external-source.share − bwiki.share) × 100）；
- BWIKI 技能条目 id 已是「我方技能 id」（456 直连 + 105 名字反查）；external-source
  为官方 id。直连部分 id 相同可比；名字反查部分经
  `bwiki_training_reference_mapping.json` 的 `skill_mapping.name_join`
  （wiki_id→our_id）桥接后再比，桥接不中的计入技能可比缺口（已知、留痕）；
- 头部换血 = 双方 top-3 id 集合不同；top5 相似度 = Jaccard；
- external-source 无样本量元数据（近似等级见 DBT-DATA-024），差值只描述两份
  第三方聚合样本的分歧，不判定谁对谁错。

用法：
  python tools/compare_training_reference_sources.py           # 对账并写报告
  python tools/compare_training_reference_sources.py --check   # 报告须新于两快照
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
import statistics
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BREF = PROJECT_ROOT / 'assets' / 'seed_data' / 'training_reference.json'
CANDY = PROJECT_ROOT / 'assets' / 'seed_data' / 'external-source_pet_stat.json'
MAPPING = PROJECT_ROOT / 'docs' / 'data' / 'bwiki_training_reference_mapping.json'
OUT = PROJECT_ROOT / 'docs' / 'data' / 'external-source_bwiki_reconciliation.json'
# NAS 容器运行时经 external-source_OUT_DIR 读/写挂载卷中的 external-source 快照与对账报告
# （fetch 同名 env），仓库树保持干净；未设该 env 时维持本机默认路径不变。
# 注意必须置于上方常量定义之后（覆盖式赋值）。
if os.environ.get('external-source_OUT_DIR'):
    _out = Path(os.environ['external-source_OUT_DIR'])
    CANDY = _out / 'external-source_pet_stat.json'
    OUT = _out / 'external-source_bwiki_reconciliation.json'

DIMS = ('skills', 'natures', 'talents', 'bloods')
SCENES = ('pvp', 'world')
HEAD_N = 3
TOP_N = 5


def percentile(values: list[float], q: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    idx = min(len(s) - 1, max(0, round(q * (len(s) - 1))))
    return s[idx]


def load_skill_bridge() -> dict[int, int]:
    """名字反查桥：wiki_id → our_id（仅含 id 不同者）。"""
    if not MAPPING.exists():
        return {}
    joins = json.loads(MAPPING.read_text(encoding='utf-8')) \
        .get('skill_mapping', {}).get('name_join', []) or []
    bridge = {}
    for j in joins:
        wid, oid = j.get('wiki_id'), j.get('our_id')
        if isinstance(wid, int) and isinstance(oid, int) and wid != oid:
            bridge[wid] = oid
    return bridge


def compare_dim(b_items: list[dict], c_items: list[dict],
                bridge: dict[int, int]) -> dict:
    """单 gid × 场景 × 维度对比。技能 id 先直配、再走名字反查桥。"""

    def resolve(ids: set[int], from_external-source: bool) -> dict[int, int]:
        """external-source→比较键映射：直配返回自身；桥接返回 our_id。"""
        if not from_external-source:
            return {i: i for i in ids}
        out = {}
        for i in ids:
            if i in b_ids:
                out[i] = i
            elif i in bridge and bridge[i] in b_ids:
                out[i] = bridge[i]
        return out

    b_ids = {it['id'] for it in b_items}
    c_map = resolve({it['id'] for it in c_items}, from_external-source=True)
    b_share = {it['id']: it['share'] for it in b_items}
    c_share = {}
    c_name = {}
    bridged = 0
    for it in c_items:
        key = c_map.get(it['id'])
        if key is None:
            continue
        if key != it['id']:
            bridged += 1
        c_share[key] = it['share']
        c_name[key] = it['name']

    diffs = [(k, round((c_share[k] - b_share[k]) * 100, 2))
             for k in c_share if k in b_share]
    b_head = [it['id'] for it in b_items[:HEAD_N]]
    c_head = [c_map.get(it['id']) for it in c_items[:HEAD_N] if c_map.get(it['id'])]
    b_top5 = {it['id'] for it in b_items[:TOP_N]}
    c_top5 = {c_map.get(it['id']) for it in c_items[:TOP_N] if c_map.get(it['id'])}
    jaccard = (len(b_top5 & c_top5) / len(b_top5 | c_top5)) if (b_top5 or c_top5) else 1.0
    name_mismatch = [
        {'id': k, 'external-source': c_name[k],
         'bwiki': next((it['name'] for it in b_items if it['id'] == k), None)}
        for k in c_name
        if k in b_share
        and c_name[k] != next((it['name'] for it in b_items if it['id'] == k), None)
    ]
    return {
        'n_common': len(diffs),
        'n_bridged': bridged,
        'n_external-source_unmatched': sum(1 for it in c_items if it['id'] not in c_map),
        'diffs_pp': diffs,
        'head3_changed': sorted(b_head) != sorted(c_head),
        'top5_jaccard': round(jaccard, 3),
        'name_mismatch': name_mismatch,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true',
                        help='报告须存在且新于两快照（定时闸用）')
    args = parser.parse_args()

    if args.check:
        if not OUT.exists():
            print('对账报告不存在')
            return 1
        rep_t = OUT.stat().st_mtime
        for p in (BREF, CANDY):
            if not p.exists() or p.stat().st_mtime > rep_t:
                print(f'报告过期或快照缺失：{p.name}')
                return 1
        print('对账报告为最新')
        return 0

    bref = json.loads(BREF.read_text(encoding='utf-8'))
    candy = json.loads(CANDY.read_text(encoding='utf-8'))
    b_forms = bref.get('forms', {})
    c_forms = candy.get('forms', {})
    bridge = load_skill_bridge()

    overlap = sorted(set(b_forms) & set(c_forms), key=int)
    b_only = sorted(set(b_forms) - set(c_forms), key=int)
    c_only = sorted(set(c_forms) - set(b_forms), key=int)

    per_cell: dict[str, dict] = {}
    worst: dict[str, list] = {}
    name_divergences: list[dict] = []
    for scene in SCENES:
        for dim in DIMS:
            agg_diffs: list[float] = []
            head_changed = 0
            jaccards: list[float] = []
            unmatched = 0
            common_gids = 0
            for gid in overlap:
                b_scene = (b_forms[gid].get('scenes') or {}).get(scene) or {}
                c_scene = (c_forms[gid].get('scenes') or {}).get(scene) or {}
                b_items = b_scene.get(dim) or []
                c_items = c_scene.get(dim) or []
                if not b_items and not c_items:
                    continue
                r = compare_dim(b_items, c_items, bridge)
                if r['n_common'] or r['n_external-source_unmatched']:
                    common_gids += 1
                agg_diffs.extend(abs(d) for _, d in r['diffs_pp'])
                unmatched += r['n_external-source_unmatched']
                if r['head3_changed']:
                    head_changed += 1
                    worst.setdefault(f'{scene}/{dim}', []).append(
                        {'gid': int(gid),
                         'pet_name': (c_forms[gid].get('ours') or {}).get('pet_name')
                         or (b_forms[gid].get('ours') or {}).get('pet_name'),
                         'bwiki_head': [it['name'] for it in b_items[:HEAD_N]],
                         'external-source_head': [it['name'] for it in c_items[:HEAD_N]]})
                jaccards.append(r['top5_jaccard'])
                for m in r['name_mismatch']:
                    name_divergences.append({'gid': int(gid), 'scene': scene,
                                             'dim': dim, **m})
            cell = {
                'gids_compared': common_gids,
                'mean_abs_diff_pp': round(statistics.mean(agg_diffs), 2) if agg_diffs else None,
                'median_abs_diff_pp': round(statistics.median(agg_diffs), 2) if agg_diffs else None,
                'p95_abs_diff_pp': round(percentile(agg_diffs, 0.95), 2) if agg_diffs else None,
                'entries_gt_10pp': sum(1 for d in agg_diffs if d > 10),
                'entries_total': len(agg_diffs),
                'head3_changed_ratio': round(head_changed / common_gids, 3) if common_gids else None,
                'top5_jaccard_mean': round(statistics.mean(jaccards), 3) if jaccards else None,
                'external-source_unmatched_entries': unmatched,
            }
            per_cell[f'{scene}/{dim}'] = cell

    versions = [f.get('version') for f in c_forms.values() if f.get('version')]
    report = {
        'generated_at': datetime.datetime.now(datetime.timezone.utc)
        .strftime('%Y-%m-%dT%H:%M:%SZ'),
        'adr': 'ADR-227 D1/P1（双源并行对账，非换源决策）',
        'coverage': {
            'bwiki_forms': len(b_forms),
            'external-source_forms': len(c_forms),
            'overlap_gids': len(overlap),
            'bwiki_only': len(b_only),
            'external-source_only': [int(g) for g in c_only],
        },
        'version_spread': {
            'distinct': len(set(versions)),
            'min': min(versions) if versions else None,
            'max': max(versions) if versions else None,
        },
        'per_cell': per_cell,
        'head_changed_examples': {k: v[:10] for k, v in worst.items()},
        'name_divergences': name_divergences[:100],
        'skill_bridge': {
            'name_join_pairs': len(bridge),
            'note': ('BWiki 技能条目 id=我方 id（456 直连 + 105 名字反查）；'
                     'external-source=官方 id。反查对经桥接可比，桥外计入 unmatched'),
        },
        'reading_guide': ('差值=external-source−bwiki（百分点）；两源均为第三方聚合样本，'
                          '分歧只登记不裁判（DBT-DATA-024 / ADR-227 D2）'),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding='utf-8')

    try:
        out_display = str(OUT.relative_to(PROJECT_ROOT))
    except ValueError:
        out_display = str(OUT)
    print(f'对账完成：重叠 gid {len(overlap)}（BWiki 独有 {len(b_only)} / '
          f'external-source 独有 {len(c_only)}）→ {out_display}')
    print(f"{'场景/维度':<14}{'比较gid':>8}{'均差pp':>9}{'P95pp':>9}"
          f"{'>10pp':>7}{'头部换血':>9}{'top5J':>8}")
    for key, cell in per_cell.items():
        print(f"{key:<14}{cell['gids_compared']:>8}"
              f"{cell['mean_abs_diff_pp']:>9}"
              f"{cell['p95_abs_diff_pp']:>9}"
              f"{cell['entries_gt_10pp']:>7}"
              f"{cell['head3_changed_ratio']:>9}"
              f"{cell['top5_jaccard_mean']:>8}")
    print(f"version 分布：distinct={report['version_spread']['distinct']} "
          f"min={report['version_spread']['min']} max={report['version_spread']['max']}")
    if name_divergences:
        print(f"id↔名分歧 {len(name_divergences)} 条（报告前 100 条）")
    return 0


if __name__ == '__main__':
    sys.exit(main())
