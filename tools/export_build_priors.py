"""wiki 培养参考 → 局内 AI 配置先验表导出器（ADR-093 五批，2026-10-10）。

从 assets/seed_data/training_reference.json（BWIKI 培养参考快照，ADR-093 一批）
派生**紧凑先验表** core/battle-ai/src/data/wiki_build_priors.json，供
`battle_ai::perception::belief::BuildPriorDB::from_wiki()`（include_str! 内嵌）
填充对手建模先验——MCTS 对手动作采样（WikiPriorOpponentSampler）按
P(skill | species) 加权未揭示/假设技能的选择倾向。

派生口径（L1-019 近似登记 DBT-DATA-024）：
- 键 = 我方 pet_name（多形态同名取主形态 form_name 空者，否则首个）；
- skills = PVP 场景携带率 top-12（share = count/10000）；
- bloodlines = PVP 场景血脉占比 top-3；
- 天分/性格不入本表（局内先验只消费技能/血脉）。

用法：
  python tools/export_build_priors.py           # 重生成先验表（确定性输出）
  python tools/export_build_priors.py --check   # 只比对内容哈希，不写文件
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
SRC = PROJECT_ROOT / 'assets' / 'seed_data' / 'training_reference.json'
OUT = PROJECT_ROOT / 'core' / 'battle-ai' / 'src' / 'data' / 'wiki_build_priors.json'

TOP_SKILLS = 12
TOP_BLOODS = 3


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='只比对哈希，不写文件')
    args = parser.parse_args()

    src = json.loads(SRC.read_text(encoding='utf-8'))
    forms = src.get('forms', {})
    species: dict[str, dict] = {}
    for _gid, entry in forms.items():
        ours = entry.get('ours') or {}
        name = ours.get('pet_name') or entry.get('wiki_name') or ''
        if not name:
            continue
        scene = (entry.get('scenes') or {}).get('pvp') or {}
        if scene.get('sample', 0) <= 0 or not scene.get('skills'):
            continue
        # 多形态同名：主形态（form_name 空）优先，否则先到先得
        prev = species.get(name)
        is_primary = not (ours.get('form_name') or '')
        if prev is not None and (prev['_primary'] or not is_primary):
            continue
        species[name] = {
            '_primary': is_primary,
            'form_uid': ours.get('form_uid'),
            'skills': [
                {'name': s['name'], 'share': s['share']}
                for s in scene['skills'][:TOP_SKILLS]
            ],
            'bloodlines': [
                {'name': b['name'], 'share': b['share']}
                for b in scene.get('bloods', [])[:TOP_BLOODS]
            ],
        }

    out_species = {}
    for name in sorted(species):
        rec = species.pop(name)
        rec.pop('_primary', None)
        out_species[name] = rec

    payload = {
        'schema_version': 1,
        'generated_at': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'source': 'assets/seed_data/training_reference.json（BWIKI 培养参考快照 · ADR-093 一批）',
        'semantics': (
            'PVP 场景每形态 10000 样本池：skills[].share = 技能携带率、'
            'bloodlines[].share = 血脉占比；仅作对手建模先验（近似见 DBT-DATA-024）'),
        'species': out_species,
    }
    text = json.dumps(payload, ensure_ascii=False, separators=(',', ':'), indent=1)
    digest = hashlib.sha256(text.encode('utf-8')).hexdigest()[:16]
    print(f'species {len(out_species)} · {len(text) // 1024}KB · sha256:{digest}')
    if args.check:
        if OUT.exists():
            old = json.loads(OUT.read_text(encoding='utf-8'))
            old.pop('generated_at', None)
            new = json.loads(text)
            new.pop('generated_at', None)
            print('与现文件一致' if old == new else '与现文件不一致（需重生成）')
            return 0 if old == new else 1
        print('先验表不存在')
        return 1
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(text, encoding='utf-8')
    print(f'→ {OUT.relative_to(PROJECT_ROOT)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
