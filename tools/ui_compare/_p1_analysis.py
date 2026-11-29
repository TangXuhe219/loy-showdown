# -*- coding: utf-8 -*-
"""一次性分析：P1 geometry 差异按 (attribute, flutter值, android值) 聚类，判定系统基线与组件几何。"""
import json, glob, collections, os

os.chdir(r'd:\VScodeWorkspace\loy_showdown\reports')
files = glob.glob('*-vs-*.diff.json')

combos = collections.Counter()      # (attr, F, A) -> count
page_by_combo = collections.defaultdict(set)

for f in files:
    with open(f, encoding='utf-8') as fp:
        d = json.load(fp)
    page = os.path.basename(f).split('-vs-')[0]
    for x in d.get('differences', []):
        if x.get('severity') != 'P1' or x.get('kind') != 'geometry':
            continue
        attr = x.get('attribute', '')
        if attr.startswith('geometry.relative'):
            continue  # rect 派生，跳过
        fv = x.get('flutter', {}).get('value')
        av = x.get('android', {}).get('value')
        combo = (attr, fv, av)
        combos[combo] += 1
        page_by_combo[combo].add(page)

print('=== P1 geometry 组合聚类（count>=3） ===')
rows = [(c, k) for k, c in combos.items() if c >= 3]
rows.sort(key=lambda kv: -kv[0])
for c, (attr, fv, av) in rows[:40]:
    pages = sorted(page_by_combo[(attr, fv, av)])
    print('%5d  %-18s F=%-8s A=%-8s  [%s...]' % (c, attr, fv, av, ','.join(pages[:6])))
