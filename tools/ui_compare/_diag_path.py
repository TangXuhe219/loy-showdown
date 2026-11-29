# -*- coding: utf-8 -*-
"""诊断：定位指定页面 P1 geometry 差异的匹配对身份（两端 path/role/text/rect）。"""
import json
import sys

SNAP_F = r"d:\VScodeWorkspace\loy_showdown\snapshots\flutter"
SNAP_A = r"d:\VScodeWorkspace\loy_showdown\snapshots\android"
REPORTS = r"d:\VScodeWorkspace\loy_showdown\reports"

fs, as_, page = sys.argv[1], sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else None)
fb = json.load(open(rf"{SNAP_F}\{fs}.uss.json", encoding="utf-8"))
ab = json.load(open(rf"{SNAP_A}\{as_}.uss.json", encoding="utf-8"))
report = page or f"{fs}-vs-{as_}"

# 重建两端节点 id → node 映射
def build_index(root):
    idx = {}
    def walk(n):
        idx[n["id"]] = n
        for c in (n.get("children") or []):
            walk(c)
    walk(root)
    return idx

fi = build_index(fb["root"])
ai = build_index(ab["root"])

d = json.load(open(rf"{REPORTS}\{report}.diff.json", encoding="utf-8"))
# diff.json 的 matched 对信息不在 differences 里；改为直接复算 geometry 差异。
# 简易方案：按 path 逐节点对比两端（path 由 assignPaths 生成，同构路径可比）。
def collect(n, path="root"):
    out = []
    loc = n.get("locator") or {}
    out.append((path, n))
    for i, c in enumerate(n.get("children") or []):
        out.extend(collect(c, f"{path}/{n.get('role')}[{i}]"))
    return out

fp = {p: n for p, n in collect(fb["root"])}
ap = {p: n for p, n in collect(ab["root"])}

def rect(n):
    g = n.get("geometry") or {}
    r = g.get("rect") or {}
    return (r.get("x"), r.get("y"), r.get("w"), r.get("h"))

def text(n):
    t = n.get("text")
    return (t or {}).get("content") if isinstance(t, dict) else None

print(f"=== {report}: path 对齐对比（两端同路径节点几何差） ===")
for p in sorted(set(fp) & set(ap)):
    a, b = fp[p], ap[p]
    ra, rb = a.get("role"), b.get("role")
    if ra != rb:
        continue
    ra_ = rect(a); rb_ = rect(b)
    if all(x is None or y is None for x, y in zip(ra_, rb_)):
        continue
    dx = [abs((x or 0) - (y or 0)) for x, y in zip(ra_, rb_) if x is not None and y is not None]
    if dx and max(dx) > 1.0:
        print(f"\n{p}")
        print(f"  F {ra:10s} rect={ra_} text={text(a)!r}")
        print(f"  A {rb:10s} rect={rb_} text={text(b)!r}")
