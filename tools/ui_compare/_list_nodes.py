# -*- coding: utf-8 -*-
"""调试辅助：列出 dump XML 中的文本节点与按钮位置。
用法：python _list_nodes.py <dump.xml>
"""
import re
import sys

path = sys.argv[1] if len(sys.argv) > 1 else r"d:\VScodeWorkspace\loy_showdown\reports\window_dump2.xml"
s = open(path, encoding="utf-8").read()
# 文本节点（title 行）
for m in re.findall(r'text="([^"]+)"[^>]*class="android.widget.TextView"[^>]*bounds="(\[[0-9,\[\]]+\])"', s):
    if m[0].strip():
        print(f"TEXT {m[0]!r} {m[1]}")
# clickable 节点
for m in re.findall(r'<node[^>]*class="android.view.View"[^>]*clickable="true"[^>]*bounds="(\[[0-9,\[\]]+\])"', s):
    print(f"CLICK {m}")
print("done")
