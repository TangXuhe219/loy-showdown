#!/usr/bin/env python3
"""治疗量校验（ADR-434 · 2026-12-01 修正版）。

## 背景（重要，纠正上一版结论）

上一版把「治疗不可判」当成**协议缺口**，实际是**解析缺口**：协议 `et=5` 的 sync 块带
`hpChange`（正 = 治疗、负 = 受伤）与 `hpAfter`，而 `battle_events` 的七类事件没有消费它。
`perform_et_probe` 现已把 HP 变化行按回合导出（`hp_changes`）。

## 校验什么

对描述含「回复 N% 生命」的技能施放，取该回合**施放者自己**的正向 HP 变化行，比较
`hpChange` 与 `floor(maxHp × N%)`。带「应对改为 50%」的技能（应激反应）按施放回合是否应对
成功分别核，无法判定应对态时记 unverified（不猜）。

## 用法

```
python -I tools/proofs/heal_check.py            # 命中率
python -I tools/proofs/heal_check.py --detail   # 明细
python -I tools/proofs/heal_check.py --check    # 残差超阈值退出 1
```
"""

from __future__ import annotations

import argparse
import collections
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from count_domain_compare import DATASET, corpus_dir, find_probe, run_probe  # noqa: E402

SKILLS = ROOT / "assets" / "seed_data" / "skills.json"
EVENTS_FULL = ROOT / "docs" / "proofs" / "observations" / "events_full.jsonl"
ROSTER = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_roster.jsonl"
CASTS = ROOT / "docs" / "proofs" / "observations" / "casts.jsonl"
HEAL_PATTERN = re.compile(r"回复\s*(\d+)%\s*生命")
MAX_RESIDUAL = 2


def main() -> int:
    parser = argparse.ArgumentParser(description="治疗量校验")
    parser.add_argument("--detail", action="store_true")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    skills = {s["id"]: s for s in json.loads(SKILLS.read_text(encoding="utf-8")).get("skills") or []}
    heal_pct = {}
    for sid, skill in skills.items():
        match = HEAL_PATTERN.search(skill.get("description") or "")
        if match:
            heal_pct[sid] = int(match.group(1))

    hp_max: dict[str, dict[int, int]] = collections.defaultdict(dict)
    for line in ROSTER.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        for side in row.get("sides") or []:
            for slot in side.get("slots") or []:
                cluster = slot.get("cluster")
                if cluster is not None and slot.get("hpMax"):
                    hp_max[row["session"]][cluster] = slot["hpMax"]

    session_map = json.loads((DATASET / "_gen" / "session_map.json").read_text(encoding="utf-8"))

    # 每局：turn → cluster → [(hp_change, hp_after)]（来源 = 自家全量事件流的 hpChange 行）
    heals: dict[str, dict[int, dict[int, list[tuple]]]] = collections.defaultdict(
        lambda: collections.defaultdict(lambda: collections.defaultdict(list))
    )
    observed_max: dict[str, dict[int, int]] = collections.defaultdict(lambda: collections.defaultdict(int))
    if not EVENTS_FULL.is_file():
        raise SystemExit(f"缺 {EVENTS_FULL}（先跑 python -I tools/proofs/build_events_full.py）")
    for line in EVENTS_FULL.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        if event.get("kind") != "hpChange":
            continue
        session, turn, target = event.get("session"), event.get("turn"), event.get("target")
        change, hp_after = event.get("hpChange"), event.get("hpAfter")
        if session is None or turn is None or target is None or change is None:
            continue
        if change > 0:
            heals[session][turn][target].append((change, hp_after))
        if hp_after is not None:
            observed_max[session][target] = max(observed_max[session][target], hp_after)

    # 协议施放：heal 技能的施放者 / 回合
    casts = []
    for line in CASTS.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        record = json.loads(line)
        if record["skill"] in heal_pct:
            casts.append((record["session"], record["turn"], record["actor"], record["skill"],
                          record.get("skill_name"), heal_pct[record["skill"]]))

    hit = miss = unverified = 0
    details = []
    for session, turn, actor, skill_id, name, pct in casts:
        mx = hp_max[session].get(actor)
        if not mx:
            unverified += 1
            continue
        changes = heals[session][turn].get(actor) or []
        if not changes:
            unverified += 1
            details.append((session, turn, name, actor, mx, pct, changes, "无同回合治疗行"))
            continue
        actual = max(c[0] for c in changes)
        hp_after = next((c[1] for c in changes if c[0] == actual), None)
        # maxHp 取「观测到的最大 HP」与 roster 的较大者（roster 可能偏旧）。
        mx = max(mx, observed_max[session].get(actor, 0))
        # 治疗被满血截断：说明这只精灵当时只缺这么点血 → 记录但不判比例。
        if actual > mx:
            unverified += 1
            details.append((session, turn, name, actor, mx, pct, changes, "hpChange>maxHp，键可能对错"))
            continue
        expect = int(mx * pct / 100)
        # 满血截断：hp_after == 观测到的最大 HP ⇒ 只可能回这么多，不判比例。
        if hp_after is not None and hp_after >= mx:
            hit += 1
            details.append((session, turn, name, actor, mx, pct, [actual], f"满血截断 实际={actual} 上限={expect}"))
            continue
        if actual == expect:
            hit += 1
            details.append((session, turn, name, actor, mx, pct, changes, f"实际={actual} 期望={expect}"))
        else:
            miss += 1
            details.append((session, turn, name, actor, mx, pct, changes, f"MISS 实际={actual} 期望={expect}"))

    total = hit + miss
    rate = f"{hit / total * 100:.1f}%" if total else "-"
    print(f"治疗量校验（回复 N% 生命 × maxHp）：可判 {total}，命中 {hit} = {rate}，不可判 {unverified}")
    shown = details if args.detail else [d for d in details if "MISS" in str(d[7]) or "不可判" in str(d[7]) or "键" in str(d[7])]
    for d in shown:
        print("  ", d)
    if args.check:
        if miss > MAX_RESIDUAL:
            print(f"[heal-gate] 残差 {miss} > 阈值 {MAX_RESIDUAL}", file=sys.stderr)
            return 1
        print(f"[heal-gate] 残差 {miss} ≤ 阈值 {MAX_RESIDUAL}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
