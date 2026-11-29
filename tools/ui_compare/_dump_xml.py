# -*- coding: utf-8 -*-
"""临时：打印 uiautomator dump XML 的可点击节点（text/content-desc/bounds）。"""
import re, sys

s = open(sys.argv[1], encoding="utf-8", errors="ignore").read()
# 匹配带 bounds 的节点
for m in re.finditer(r'<node[^>]*/?>', s):
    n = m.group(0)
    bounds = re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', n)
    text = re.search(r'text="([^"]*)"', n)
    desc = re.search(r'content-desc="([^"]*)"', n)
    clickable = re.search(r'clickable="true"', n)
    if not bounds:
        continue
    x1, y1, x2, y2 = map(int, bounds.groups())
    if x2 - x1 <= 0 or y2 - y1 <= 0:
        continue
    label = (text.group(1) if text and text.group(1) else "") or (desc.group(1) if desc and desc.group(1) else "")
    flag = "CLICK" if clickable else "    "
    # 只输出有内容或可点击的节点
    if flag == "CLICK" or label:
        print(f"{flag} [{x1},{y1}][{x2},{y2}] {label[:30]}")
