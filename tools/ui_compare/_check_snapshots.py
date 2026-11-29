# -*- coding: utf-8 -*-
"""检查 snapshots/android 下所有快照的 capturedAt 是否为新采集（>= 2026-08-21 02:40）。"""
import json
import os

d = r"d:\VScodeWorkspace\loy_showdown\snapshots\android"
old = []
new = []
for f in sorted(os.listdir(d)):
    if not f.endswith(".uss.json"):
        continue
    p = os.path.join(d, f)
    try:
        with open(p, encoding="utf-8") as fh:
            data = json.load(fh)
        ts = data.get("meta", {}).get("capturedAt", "")
        if "2026-08-21T02:4" in ts or "2026-08-21T02:5" in ts or "2026-08-21T03:" in ts:
            new.append((f, ts))
        else:
            old.append((f, ts))
    except Exception as e:
        old.append((f, "ERROR: %s" % e))

print("NEW count:", len(new))
for f, ts in new:
    print("  OK", f, ts)
print("OLD/ERROR count:", len(old))
for f, ts in old:
    print("  OLD", f, ts)

with open(r"d:\VScodeWorkspace\loy_showdown\reports\snapshot_check.txt", "w", encoding="utf-8") as fh:
    fh.write("NEW %d, OLD %d\n" % (len(new), len(old)))
    for f, ts in old:
        fh.write("OLD %s %s\n" % (f, ts))
