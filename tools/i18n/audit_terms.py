#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ADR-010 S1 复核辅助：扫描 en_terms.yaml 英文字段中的中文残留 / [TODO] 标记。"""
import re
import sys
import io

import yaml

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

data = yaml.safe_load(open("tools/i18n/en_terms.yaml", encoding="utf-8"))
cjk = re.compile(r"[\u4e00-\u9fff]")

for table in ["resonance_magics", "term_glossaries", "skills", "traits", "pet_forms"]:
    entries = data.get(table, []) or []
    if not entries:
        continue
    total = len(entries)
    with_cjk, with_todo = 0, 0
    cjk_keys, todo_keys = [], []
    for e in entries:
        key = e.get("uid") or e.get("id") or e.get("name") or e.get("form_uid")
        en_vals = {k: v for k, v in e.items() if k.endswith("_en")}
        has_cjk = any(cjk.search(str(v)) for v in en_vals.values())
        has_todo = any("TODO" in str(v) for v in en_vals.values())
        if has_cjk:
            with_cjk += 1
            cjk_keys.append(str(key))
        if has_todo:
            with_todo += 1
            todo_keys.append(str(key))
    print(f"{table}: total={total} 中文残留={with_cjk} [TODO]={with_todo}")
    if cjk_keys:
        print(f"  中文残留样例: {cjk_keys[:12]}")
    if todo_keys:
        print(f"  [TODO] 样例: {todo_keys[:8]}")
