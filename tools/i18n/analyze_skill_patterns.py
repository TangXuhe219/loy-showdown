#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""分析 skills description_en 中的中文残留模式，输出高频模板统计。"""
import io
import re
import sys
import yaml
from collections import Counter

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")
cjk = re.compile(r"[\u4e00-\u9fff]+")

data = yaml.safe_load(open("tools/i18n/en_terms.yaml", encoding="utf-8"))
patterns: list[str] = []
samples: dict[str, list] = {}  # pattern前缀 → 示例id列表

for e in data.get("skills", []) or []:
    desc = e.get("description_en") or ""
    matches = cjk.findall(desc)
    if not matches:
        continue
    key = e.get("id")
    # 提取每个中文片段及前后5字
    for m in matches:
        idx = desc.index(m)
        start = max(0, idx - 8)
        end = min(len(desc), idx + len(m) + 8)
        snippet = desc[start:end]
        patterns.append(snippet)
        prefix = snippet[:20]
        if prefix not in samples:
            samples[prefix] = []
        if len(samples[prefix]) < 3:
            samples[prefix].append(str(key))

print(f"共 {len([e for e in data.get('skills', []) if cjk.search(str(e.get('description_en','')))])} 条技能描述含中文")
print(f"\n高频中文片段 (top 30):")
counter = Counter(patterns)
for text, count in counter.most_common(30):
    print(f"  [{count:>3}x] {text}")
