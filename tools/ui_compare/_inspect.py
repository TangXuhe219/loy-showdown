# -*- coding: utf-8 -*-
"""临时检查脚本：递归打印 USS 快照的 key / 文本 / 角色（前 N 节点）。"""
import json, sys

def walk(node, out):
    loc = node.get("locator") or {}
    g = node.get("geometry") or {}
    text = (node.get("text") or {}).get("content") or node.get("label")
    if text is None:
        tt = node.get("text")
        if isinstance(tt, dict):
            text = tt.get("content")
    out.append((loc.get("key"), node.get("role"), (text or "")[:40], (g.get("rect") or {}).get("h")))
    for c in node.get("children", []) or []:
        walk(c, out)

def main():
    path = sys.argv[1]
    limit = int(sys.argv[2]) if len(sys.argv) > 2 else 80
    d = json.load(open(path, encoding="utf-8"))
    out = []
    walk(d.get("root", {}), out)
    print("total nodes:", len(out))
    for i, (k, role, t, h) in enumerate(out[:limit]):
        print("%4d key=%-28s role=%-14s h=%-6s %s" % (i, str(k), role, str(h), t))

if __name__ == "__main__":
    main()
