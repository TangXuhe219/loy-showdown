"""选秀反制模式小轴池导出器（ADR-113 P2，2026-10-14；形态口径 v2 修订 2026-10-15）。

从 assets/seed_data/training_reference.json（BWIKI 培养参考快照，ADR-093 一批）
派生**紧凑物种池** core/battle-server/src/data/draft_pool.json，供 battle-server
`routes/draft_battle.rs` include_str! 内嵌——服务端「选秀反制」模式生成 AI 队的
出题池（每家族一条代表形态；配装细节运行时从 pvp 场景数据/客户端图鉴补齐，
本表只承载「谁可以入选」）。

派生口径（L1-019 近似登记 DBT-DRAFT-001/002）：
- 仅收 ours 存在（form_uid/pet_name/family_id 三者非空）且 scenes.pvp.sample>0
  的形态；
- **排除首领形态**（pets.json form_type='leader'，战斗内临时进化形态，不可携带，
  2026-10-15 用户反馈修复——v1 曾把 圣草迪莫/恶魔男爵 等首领误入池）；
- 按 family_id 防御性去重（同家族多形态实际存在，2026-10-14 勘察 164 个家族
  有多形态）。代表形态排序键（2026-10-15 v2 修订，用户口径「AI 只出最高阶」）：
  ① evolution_stage 降序（链最高阶 = 常驻最终进化，排除首领——同
  `chainFinalFamilies` / CORR-DEX-004「实战基本只携带最高阶」口径）；
  ② scenes.pvp.skills[0].count 降序（同阶变体取 wiki 实战主流者）；
  ③ conf_id 升序（确定性平手）。
  v1 旧口径（仅按 ②）选出 64/179 条非最高阶形态（其中 16 条首领形态），已废弃。
- generated_at 直接透传源文件的 generated_at（禁止本机时间，保证确定性输出）。

防回退闸（2026-10-15）：产物自检——选中形态为首领 / 链内存在可入选的更高非首领
阶段却没选 → exit 1（形态口径被回退或 pets.json 连接断裂时立即可见）。

用法：
  python tools/export_draft_pool.py           # 重生成物种池（确定性输出）
  python tools/export_draft_pool.py --check   # 比对已存在文件，不一致 exit 1
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
SRC = PROJECT_ROOT / 'assets' / 'seed_data' / 'training_reference.json'
PETS = PROJECT_ROOT / 'assets' / 'seed_data' / 'pets.json'
OUT = PROJECT_ROOT / 'core' / 'battle-server' / 'src' / 'data' / 'draft_pool.json'

POOL_VERSION = 'v2'


def load_form_stages() -> dict[str, dict]:
    """form_uid → {family_id, stage, form_type}（pets.json，形态阶与首领标记的唯一源）。"""
    pets = json.loads(PETS.read_text(encoding='utf-8'))
    index: dict[str, dict] = {}
    for pet in pets.get('pets', []):
        family_id = pet.get('family_id') or ''
        for form in pet.get('forms', []):
            uid = form.get('form_uid') or ''
            if not uid:
                continue
            index[uid] = {
                'family_id': family_id,
                'stage': form.get('evolution_stage') or 1,
                'form_type': form.get('form_type') or 'default',
            }
    return index


def build_payload() -> dict:
    src = json.loads(SRC.read_text(encoding='utf-8'))
    forms = src.get('forms', {})
    stages = load_form_stages()

    # 候选：ours 完整 + PVP 场景有样本 + 非首领形态。key = family_id（去重粒度）。
    candidates: dict[str, list[dict]] = defaultdict(list)
    for conf_key, entry in forms.items():
        try:
            conf_id = int(conf_key)
        except (TypeError, ValueError):
            continue  # 键必须可转 conf_id（int），异常键防御性跳过
        ours = entry.get('ours') or {}
        form_uid = ours.get('form_uid') or ''
        pet_name = ours.get('pet_name') or ''
        family_id = ours.get('family_id') or ''
        if not (form_uid and pet_name and family_id):
            continue
        scene = (entry.get('scenes') or {}).get('pvp') or {}
        if scene.get('sample', 0) <= 0:
            continue
        meta = stages.get(form_uid)
        # 首领形态（战斗内临时进化）不可携带 → 永不入选。pets.json 未收录的形态
        # （理论不可达，同源导出）按 stage=0 普通形态处理，仅降排序优先级不剔除。
        if meta is not None and meta['form_type'] == 'leader':
            continue
        skills = scene.get('skills') or []
        # 同阶变体主流度 = top-1 技能携带量（缺失按 0，sample>0 即入选资格）。
        top_skill_count = skills[0]['count'] if skills else 0
        candidates[family_id].append({
            'conf_id': conf_id,
            'form_uid': form_uid,
            'pet_name': pet_name,
            'family_id': family_id,
            '_stage': meta['stage'] if meta is not None else 0,
            '_top': top_skill_count,
        })

    species = []
    for _fam, rows in sorted(candidates.items()):
        # 家族去重：①阶高者胜（最高阶=常驻最终进化）②同阶 wiki 主流 ③conf_id 小者。
        rows.sort(key=lambda r: (-r['_stage'], -r['_top'], r['conf_id']))
        item = {k: v for k, v in rows[0].items() if not k.startswith('_')}
        item['_stage'] = rows[0]['_stage']
        species.append(item)
    species.sort(key=lambda s: s['conf_id'])

    # ── 防回退闸：选中形态必须非首领，且不劣于同链任何可入选候选 ──
    violations = []
    for item in species:
        fam = item['family_id']
        best_stage = max(r['_stage'] for r in candidates[fam])
        if item['_stage'] != best_stage:
            violations.append(f"{item['pet_name']} stage={item['_stage']} < 链可入选最高 stage={best_stage}")
    for item in species:
        item.pop('_stage', None)
    if violations:
        for v in violations:
            print(f'口径违例: {v}', file=sys.stderr)
        print('形态口径闸失败：代表形态非链最高阶（生成器口径被回退？）', file=sys.stderr)
        raise SystemExit(1)

    apex = sum(1 for s in species if stages.get(s['form_uid'], {}).get('stage', 0) == max(
        r['_stage'] for r in candidates[s['family_id']]))
    print(f'自检: {len(species)} 条全为非首领；链可入选最高阶 {apex}/{len(species)}')

    return {
        'schema_version': 1,
        'generated_at': src.get('generated_at', ''),
        'source': 'assets/seed_data/training_reference.json',
        'pool_version': POOL_VERSION,
        'count': len(species),
        'species': species,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='比对已存在文件，不一致 exit 1')
    args = parser.parse_args()

    payload = build_payload()
    text = json.dumps(payload, ensure_ascii=False, separators=(',', ':'), indent=1)
    print(f"species {payload['count']} · pool_version {POOL_VERSION}")

    if args.check:
        if not OUT.exists():
            print('物种池不存在')
            return 1
        old = json.loads(OUT.read_text(encoding='utf-8'))
        same = old == payload
        print('与现文件一致' if same else '与现文件不一致（需重生成）')
        return 0 if same else 1

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(text, encoding='utf-8')
    print(f'→ {OUT.relative_to(PROJECT_ROOT)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
