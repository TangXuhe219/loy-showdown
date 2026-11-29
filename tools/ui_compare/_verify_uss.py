# -*- coding: utf-8 -*-
"""验证批量采集产出的 USS 文件（Schema 合规 + 节点数统计）。"""
import json
import glob
import os
from collections import Counter

from jsonschema import Draft7Validator

SCHEMA_PATH = r"d:\VScodeWorkspace\loy_showdown\packages\design-tokens\ui-spec.schema.json"
SNAP_DIR = os.path.join(os.environ["TEMP"], "loy_uss_snapshots")


def count_nodes(node):
    return 1 + sum(count_nodes(c) for c in node.get("children") or [])


def main():
    schema = json.load(open(SCHEMA_PATH, encoding="utf-8"))
    v = Draft7Validator(schema)
    for f in sorted(glob.glob(os.path.join(SNAP_DIR, "*.uss.json"))):
        uss = json.load(open(f, encoding="utf-8"))
        errs = list(v.iter_errors(uss))
        n = count_nodes(uss["root"])
        name = os.path.basename(f)
        print(f"{name:28s} nodes={n:5d} schema_errors={len(errs)}")
        if errs:
            paths = Counter([
                "/".join(str(p) for p in e.absolute_path) or "<root>" for e in errs
            ])
            for p, c in paths.most_common(3):
                print(f"    x{c}  {p[:70]}")


if __name__ == "__main__":
    main()
