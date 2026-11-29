#!/usr/bin/env python3
"""打法种子库校验器（ADR-368 批 2 前置 gate）。

校验 `assets/seed_data/lineup_playbooks.json`：
- schema = `lineup_playbooks/1`，`playbooks` 为数组；
- 每条按 `lineup_playbook/v1`：必填字段、单字段最低字数、总字数 ≥400；
- `community` 必须有至少 1 条 evidence；
- 当前种子库为空时直接通过（批 2 填充后逐条生效）。

用法：
    python tools/playbook/validate.py
    python tools/playbook/validate.py --check
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SEED = ROOT / "assets" / "seed_data" / "lineup_playbooks.json"

MIN_CHARS = {
    "win_condition": 120,
    "opening_plan": 100,
    "lead_rule": 60,
}
MIN_TECHNIQUE = 60
MIN_COUNTER = 80
MIN_TOTAL = 400


def text_len(value: object) -> int:
    return len(value.strip()) if isinstance(value, str) else 0


def validate_one(entry: dict, index: int) -> list[str]:
    errs: list[str] = []
    where = f"playbooks[{index}]"
    for key in ("schema", "id", "title", "archetype", "confidence", "updated_at"):
        if not isinstance(entry.get(key), str) or not entry[key].strip():
            errs.append(f"{where}: 缺少 {key}")
    if entry.get("schema") != "lineup_playbook/v1":
        errs.append(f"{where}: schema 必须是 lineup_playbook/v1")

    total = 0
    for key, minimum in MIN_CHARS.items():
        n = text_len(entry.get(key))
        total += n
        if n < minimum:
            errs.append(f"{where}.{key}: {n} 字 < {minimum}")
    techniques = entry.get("key_techniques") or []
    if not isinstance(techniques, list) or not techniques:
        errs.append(f"{where}.key_techniques: 至少 1 条")
    else:
        for j, tech in enumerate(techniques):
            n = text_len((tech or {}).get("detail"))
            total += n
            if n < MIN_TECHNIQUE:
                errs.append(f"{where}.key_techniques[{j}].detail: {n} 字 < {MIN_TECHNIQUE}")
    counters = entry.get("counters") or []
    if not isinstance(counters, list) or not counters:
        errs.append(f"{where}.counters: 至少 1 条")
    else:
        for j, counter in enumerate(counters):
            n = text_len((counter or {}).get("how"))
            total += n
            if n < MIN_COUNTER:
                errs.append(f"{where}.counters[{j}].how: {n} 字 < {MIN_COUNTER}")
    matchups = entry.get("matchups") or []
    if isinstance(matchups, list):
        for j, matchup in enumerate(matchups):
            total += text_len((matchup or {}).get("plan"))
    if total < MIN_TOTAL:
        errs.append(f"{where}: 总字数 {total} < {MIN_TOTAL}")

    evidence = entry.get("evidence") or []
    if entry.get("confidence") == "community" and not evidence:
        errs.append(f"{where}: community 条目必须有至少 1 条 evidence")
    return errs


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="只校验，不写文件（本工具只读）")
    parser.parse_args()

    if not SEED.exists():
        print(f"[FAIL] 缺少种子库：{SEED}")
        return 2
    data = json.loads(SEED.read_text(encoding="utf-8"))
    if data.get("schema") != "lineup_playbooks/1":
        print("[FAIL] 顶层 schema 必须是 lineup_playbooks/1")
        return 2
    entries = data.get("playbooks")
    if not isinstance(entries, list):
        print("[FAIL] playbooks 必须是数组")
        return 2

    errors: list[str] = []
    for i, entry in enumerate(entries):
        errors.extend(validate_one(entry, i))
    if errors:
        print(f"[FAIL] 种子库校验失败：{len(errors)} 项")
        for e in errors:
            print(f"  - {e}")
        return 1
    print(f"[ok] 种子库校验通过（{len(entries)} 条）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
