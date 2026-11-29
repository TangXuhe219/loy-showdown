#!/usr/bin/env python3
"""提取所有技能的能耗和分类信息，按能耗从低到高排序输出为 JSON 文件。"""
import json
from pathlib import Path

src = Path('d:/VScodeWorkspace/loy_showdown/data_packet_v2/skills.json')
dst = Path('d:/VScodeWorkspace/loy_showdown/tools/docs_gen/_skills_with_cost.json')

with src.open('r', encoding='utf-8') as f:
    data = json.load(f)

skills = data['skills']

out = []
for s in skills:
    power_obj = s.get('power') or {}
    out.append({
        'id': s.get('id'),
        'name': s.get('name'),
        'cost': (s.get('cost') or {}).get('base', 0),
        'category': s.get('category'),
        'usage': s.get('usage'),
        'type': s.get('type'),
        'power': power_obj.get('value') if isinstance(power_obj, dict) else None,
        'priority': s.get('priority', 0),
        'max_hits': s.get('max_hits'),
        'description': s.get('description'),
        'counter_type': s.get('counter_type'),
        'transmission': s.get('transmission', 0),
        'has_burst': s.get('has_burst', False),
        'is_combo': s.get('is_combo', False),
        'is_interrupt': s.get('is_interrupt', False),
        'is_charge_skill': s.get('is_charge_skill', False),
        'is_common': s.get('is_common', False),
        'has_additional_effects': s.get('has_additional_effects', False),
        'defense_damage_reduction': s.get('defense_damage_reduction', 0.0),
    })

# 按能耗从低到高排序，同能耗按名称排序
out.sort(key=lambda x: (x['cost'], x['name']))

with dst.open('w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False, indent=2)

print(f'Written {len(out)} skills to {dst}')

# 打印分类汇总
from collections import Counter
cat_dist = Counter(s['category'] for s in out)
print('Category distribution:')
for k, v in sorted(cat_dist.items(), key=lambda x: -x[1]):
    print(f'  {k}: {v}')

usage_dist = Counter(s['usage'] for s in out)
print('Usage distribution:')
for k, v in sorted(usage_dist.items(), key=lambda x: -x[1]):
    print(f'  {k}: {v}')
