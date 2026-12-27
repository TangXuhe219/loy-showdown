# -*- coding: utf-8 -*-
"""Pilot A 技能 ID 元数据归一映射（ADR-553 / prereg v2 分类器输入）。

把仓库既有四份种子表按固定优先级合并为 `skill_id -> {category, power, name, source}`：
1. `assets/seed_data/skills.json`（id / game_skill_id，634 条，含 counter_type）
2. `assets/seed_data/skills_game_conf.json`（game_conf 6 位 ID 空间）
3. `assets/seed_data/skills_game_conf_143_supplement.json`（143 补缺）
4. `assets/seed_data/counter_skill_ids.json`（700xxx 协议动作 ID 空间，如 7000010 聚能）

同时展开协议截断家族前缀（`N` 或 `NN` 位短 ID → `N*100 + 0..99`），
仅用于 et=4 damage 行的来源分类，不写回真值（L1-019）。

用法：
    python tools/ml/pilot_a_skill_meta.py --out <path> [--report <path>]
"""

from __future__ import annotations

import argparse
import collections
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SEED = ROOT / "assets/seed_data"

PRIORITY = ["skills.json", "skills_game_conf.json", "skills_game_conf_143_supplement.json", "counter_skill_ids.json"]


def _num_power(p) -> int:
    if isinstance(p, dict):
        v = p.get("value")
        return int(v) if isinstance(v, (int, float)) else 0
    return int(p) if isinstance(p, (int, float)) else 0


def build_meta() -> dict[str, dict]:
    out: dict[str, dict] = {}

    def add(sid, name, category, power, source, counter_type=None):
        if sid is None:
            return
        k = str(sid)
        if k in out:
            return
        out[k] = {
            "name": name,
            "category": category,
            "power": _num_power(power),
            "source": source,
            "counter_type": counter_type,
        }

    sk = json.loads((SEED / "skills.json").read_text(encoding="utf-8"))["skills"]
    for x in sk:
        for k in ("id", "game_skill_id"):
            add(x.get(k), x.get("name"), x.get("category"), x.get("power"), "skills.json", x.get("counter_type"))

    for fname in ("skills_game_conf.json", "skills_game_conf_143_supplement.json"):
        data = json.loads((SEED / fname).read_text(encoding="utf-8"))["skills"]
        for sid, v in data.items():
            add(sid, v.get("name"), v.get("category"), v.get("power"), fname)

    for x in json.loads((SEED / "counter_skill_ids.json").read_text(encoding="utf-8")):
        add(x.get("id"), x.get("name"), None, None, "counter_skill_ids.json")

    return out


def expand_truncated(meta: dict[str, dict]) -> dict[str, dict]:
    """协议 et=4 常见 /100 截断（如 70801 -> 7080110 等）：仅从**已存在精确技能**反推前缀，
    不枚举 100 个不存在的 ID；前缀下 category/power 不一致标 `ambiguous`（L1-019）。"""
    out = dict(meta)
    groups: dict[str, list[dict]] = collections.defaultdict(list)
    for key, item in meta.items():
        if key.isdigit() and len(key) >= 7:
            groups[str(int(key) // 100)].append(item)
    expanded = 0
    for prefix, items in groups.items():
        if prefix in out:
            continue
        cats = {(i.get("category"), i.get("power")) for i in items}
        if len(cats) == 1:
            cat, power = next(iter(cats))
            out[prefix] = {"name": None, "category": cat, "power": power, "source": "truncated100_prefix_exact"}
        else:
            out[prefix] = {"name": None, "category": "ambiguous", "power": 0, "source": "truncated100_prefix_ambiguous"}
        expanded += 1
    return out, expanded


def coverage_report(meta: dict[str, dict]) -> dict:
    pool = Path("D:/VScodeWorkspace/_loy_teardown/battle_pool_v1_rawlinked")
    res = {}
    for label, fname, key_fn, filt in [
        ("actions", "actions.jsonl", lambda x: x.get("skill_id"), lambda x: x.get("kind") == "skill"),
        ("damage", "events.jsonl", lambda x: (x.get("fields") or {}).get("skill"), lambda x: x.get("event_kind") == "damage"),
    ]:
        total = miss = 0
        unknown = collections.Counter()
        for line in (pool / fname).open(encoding="utf-8"):
            x = json.loads(line)
            if not filt(x):
                continue
            total += 1
            k = str(key_fn(x))
            if k not in meta:
                miss += 1
                unknown[k] += 1
        res[label] = {
            "total": total,
            "unmatched": miss,
            "coverage": round((total - miss) / total, 4) if total else None,
            "unknown_top": unknown.most_common(10),
        }
    return res


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, help="输出 skill_id 元数据 JSON 路径")
    ap.add_argument("--report", help="可选覆盖率报告 JSON 路径")
    args = ap.parse_args()
    base = build_meta()
    meta, expanded = expand_truncated(base)
    out = {
        "schema": "pilot_a_skill_meta/v1",
        "policy": "first_source_wins: " + " > ".join(PRIORITY),
        "exact_entries": len(base),
        "truncated_expansions": expanded,
        "total_entries": len(meta),
        "skills": {k: {"category": v["category"], "power": v["power"]} for k, v in meta.items()},
    }
    Path(args.out).write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    rep = {"exact_entries": len(base), "truncated_expansions": expanded, "total_entries": len(meta), "coverage": coverage_report(meta)}
    if args.report:
        Path(args.report).write_text(json.dumps(rep, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(rep, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
