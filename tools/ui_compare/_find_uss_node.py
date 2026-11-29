# -*- coding: utf-8 -*-
"""调试辅助：从 uiautomator dump XML 中提取 USS 采集按钮坐标。
用法：python _find_uss_node.py <dump.xml>
"""
import re
import sys

path = sys.argv[1] if len(sys.argv) > 1 else r"d:\VScodeWorkspace\loy_showdown\reports\window_dump2.xml"
s = open(path, encoding="utf-8").read()
for m in re.findall(r"<node[^>]*content-desc=\"([^\"]*)\"[^>]*bounds=\"(\[[0-9,\[\]]+\])\"[^>]*>", s):
    desc, bounds = m
    if "UI 快照" in desc or "USS" in desc:
        print(f"content-desc={desc!r} bounds={bounds}")
print("done")
