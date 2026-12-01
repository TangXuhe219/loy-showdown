#!/usr/bin/env python3
"""特性生效点对拍：引擎「特性真正贡献了多少」vs 协议 `et=9` 链路（ADR-434 · C31 修正版）。

## 与上一版的区别（关键）

上一版（`trait_trigger_compare.py`）拿引擎的 `mark_trait_triggered` 比对，结论是**不可判**：
那个标记只服务 UI 高亮，特性被查询就标，与「是否生效」无关（C31）。

本版用**引擎新导出的生效点** `trait_effects`（`explain_stat_bonus`：逐特性 × 六维的非中性
加成 `(特性名, 属性, 值)`）——这是「真正贡献了数值」的信号，与协议链路语义可比。

## 判据

- **协议侧**：`skillLink`（et=9）+ `trait_link_map.json` 的 `confidence=high`，且该簇精灵特性
  与映射一致；
- **引擎侧**：`trait_effects` 里该侧该回合出现的特性名；
- 粒度 (回合, 侧, 特性)：both / proto_only / engine_only。

## 解读纪律

- `proto_only` = 协议说该特性触发、引擎没算出任何属性贡献 → **候选缺口**（但注意：有些
  特性的效果不在「属性加成」通道上——连击/威力/减伤各有通道，本版只覆盖属性通道，
  其余通道见 `explain_hit_count` / `get_power_*_breakdown`）；
- `engine_only` = 引擎算出贡献、协议无链路 → 可能是该特性不产生 et=9，也可能是引擎多算，
  **不下结论**，只列量。

## 用法

```
python -I tools/proofs/trait_effect_compare.py
python -I tools/proofs/trait_effect_compare.py --detail
```
"""

from __future__ import annotations

import argparse
import collections
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from count_domain_compare import DATASET, corpus_dir, find_probe, run_probe  # noqa: E402

EVENTS_FULL = ROOT / "docs" / "proofs" / "observations" / "events_full.jsonl"
LINK_MAP = ROOT / "docs" / "proofs" / "observations" / "trait_link_map.json"
ROSTER = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_roster.jsonl"
FORM_TRAITS = ROOT / "assets" / "seed_data" / "form_traits.json"


def main() -> int:
    parser = argparse.ArgumentParser(description="特性生效点对拍")
    parser.add_argument("--detail", action="store_true")
    args = parser.parse_args()

    for path in (EVENTS_FULL, LINK_MAP):
        if not path.is_file():
            raise SystemExit(f"缺 {path}（先跑 build_events_full.py / trait_link_map.py）")

    link_map = json.loads(LINK_MAP.read_text(encoding="utf-8"))
    high = {e["linkId"]: e["trait"] for e in link_map.get("entries") or [] if e.get("confidence") == "high"}

    ft = json.loads(FORM_TRAITS.read_text(encoding="utf-8"))
    rows = ft.get("forms") or ft
    rows = rows if isinstance(rows, list) else list(rows.values())
    conf_trait = {r["confId"]: r.get("traitName") for r in rows if r.get("confId")}
    cluster_side: dict[str, dict[int, int]] = collections.defaultdict(dict)
    cluster_trait: dict[str, dict[int, str]] = collections.defaultdict(dict)
    for line in ROSTER.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        for side_idx, side in enumerate(row.get("sides") or []):
            for slot in side.get("slots") or []:
                cluster = slot.get("cluster")
                if cluster is None:
                    continue
                cluster_side[row["session"]][cluster] = side_idx
                cluster_trait[row["session"]][cluster] = conf_trait.get(slot.get("confId"))

    proto: dict[tuple, set[str]] = collections.defaultdict(set)
    for line in EVENTS_FULL.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        if event.get("kind") != "skillLink":
            continue
        trait = high.get(event.get("skill"))
        if not trait:
            continue
        session, cluster = event["session"], event.get("actorCluster")
        if cluster_trait[session].get(cluster) != trait:
            continue
        side = cluster_side[session].get(cluster)
        if side is None:
            continue
        proto[(event["turn"], side)].add(trait)

    facts_bin = find_probe("replay_facts_probe")
    engine_bin = find_probe("engine_replay_probe")
    bundle_bin = find_probe("bundle_replay_probe")
    session_map = json.loads((DATASET / "_gen" / "session_map.json").read_text(encoding="utf-8"))

    both = proto_only = engine_only = 0
    by_trait: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    gaps = []
    tmp = ROOT / "_tmp_te.json"
    for source, session in session_map.items():
        directory = corpus_dir(source)
        if directory is None:
            continue
        facts = json.dumps(run_probe(facts_bin, {"mode": "corpus", "path": str(directory)})["facts"], ensure_ascii=False)
        run_probe(engine_bin, {"mode": "corpus", "path": str(directory), "facts": facts, "anchor": "start", "bundle_out": str(tmp)})
        out = run_probe(bundle_bin, {"bundle": str(tmp), "anchor": "start", "watch_status": True})
        tmp.unlink(missing_ok=True)

        eligible = set(out["verdict_gate"]["count_domain"]["eligible_turn_numbers"])
        engine_effects: dict[tuple[int, int], set[str]] = collections.defaultdict(set)
        for row in out.get("trait_effects") or []:
            engine_effects[(row["turn"], row["side"])].add(row["traitName"])

        for (turn, side), proto_traits in list(proto.items()):
            if turn not in eligible:
                continue
            if not any(s == session for s in [session]):
                continue
            engine_traits = engine_effects.get((turn, side), set())
            for trait in proto_traits & engine_traits:
                both += 1
                by_trait[trait]["both"] += 1
            for trait in proto_traits - engine_traits:
                proto_only += 1
                by_trait[trait]["proto_only"] += 1
                if len(gaps) < 40:
                    gaps.append((session, turn, side, trait))
            for trait in engine_traits - proto_traits:
                engine_only += 1
                by_trait[trait]["engine_only"] += 1

    total = both + proto_only + engine_only
    print(f"特性生效点对拍（属性加成通道；高纯度链路 {len(high)} 个）：{total} 个 (回合,侧,特性)")
    print(f"  both={both}  proto_only={proto_only}  engine_only={engine_only}")
    if both + proto_only:
        print(f"  协议阳性侧一致率 = {both / (both + proto_only) * 100:.1f}%")
    print("\n按特性：")
    for trait, counter in sorted(
        by_trait.items(), key=lambda kv: -(kv[1]["both"] + kv[1]["proto_only"] + kv[1]["engine_only"])
    )[:14]:
        print(f"  {trait:<12} both={counter['both']:<4} proto_only={counter['proto_only']:<4} engine_only={counter['engine_only']}")
    if args.detail:
        print("\nproto_only 明细（协议触发但引擎无属性贡献；注意非属性通道的特性不计入）：")
        for item in gaps[:24]:
            print(f"  {item[0]} T{item[1]} side{item[2]} {item[3]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
