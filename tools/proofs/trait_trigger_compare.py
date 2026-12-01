#!/usr/bin/env python3
"""特性触发域对拍：引擎「认为触发了特性」vs 协议 `et=9` 链路（ADR-434 · C30）。

## 判据

- **协议侧**：`events_full` 的 `skillLink` 行（et=9）——`actorCluster` 是该簇精灵，`skill` 落在
  1xxxxxx 段（特性/被动的内部 id）。只取 `trait_link_map.json` 里 **confidence=high**
  （纯度 ≥90% 且样本 ≥5）的 id，且要求该簇精灵的特性**确实是**映射到的那个特性（双保险）。
- **引擎侧**：`trait_triggered`（驱动器在回合末从 `last_turn_triggered_traits` 快照的
  (side, slot)）。
- 比较粒度 = (回合, 特性名)：协议说某特性触发、引擎是否也认为触发。

## 三态（重要，别把「没标记」当「没触发」）

引擎只在特性钩子显式调用 `mark_trait_triggered` 时才留下标记，**不是所有特性都接线**。
所以三态而不是两态：

| 态 | 含义 |
|---|---|
| `both` | 协议有链路、引擎也标记 ✅ |
| `proto_only` | 协议有链路、引擎没标记 → **候选缺口**（要么钩子没接线，要么该特性在引擎没实现） |
| `engine_only` | 引擎标记了、协议没链路 → 可能是该特性不产生 et=9（展示型/免标记型），**不下结论** |

## 用法

```
python -I tools/proofs/trait_trigger_compare.py
python -I tools/proofs/trait_trigger_compare.py --detail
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
    parser = argparse.ArgumentParser(description="特性触发域对拍")
    parser.add_argument("--detail", action="store_true")
    parser.add_argument("--limit", type=int, default=0)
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
    cluster_trait: dict[str, dict[int, str]] = collections.defaultdict(dict)
    for line in ROSTER.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        for side in row.get("sides") or []:
            for slot in side.get("slots") or []:
                cluster = slot.get("cluster")
                if cluster is not None:
                    cluster_trait[row["session"]][cluster] = conf_trait.get(slot.get("confId"))

    # 协议侧：(session, turn, cluster) -> 触发的特性集合（仅高纯度且与持有者特性一致）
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
        cluster = event.get("actorCluster")
        holder_trait = cluster_trait[event["session"]].get(cluster)
        if holder_trait != trait:
            continue
        proto[(event["session"], event["turn"], cluster)].add(trait)

    facts_bin = find_probe("replay_facts_probe")
    engine_bin = find_probe("engine_replay_probe")
    bundle_bin = find_probe("bundle_replay_probe")
    session_map = json.loads((DATASET / "_gen" / "session_map.json").read_text(encoding="utf-8"))

    both = proto_only = engine_only = 0
    by_trait: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    details = []
    tmp = ROOT / "_tmp_trait.json"
    for source, session in session_map.items():
        directory = corpus_dir(source)
        if directory is None:
            continue
        facts = json.dumps(run_probe(facts_bin, {"mode": "corpus", "path": str(directory)})["facts"], ensure_ascii=False)
        run_probe(engine_bin, {"mode": "corpus", "path": str(directory), "facts": facts, "anchor": "start", "bundle_out": str(tmp)})
        out = run_probe(bundle_bin, {"bundle": str(tmp), "anchor": "start", "watch_status": True})
        bundle = json.loads(tmp.read_text(encoding="utf-8"))
        tmp.unlink(missing_ok=True)

        eligible = set(out["verdict_gate"]["count_domain"]["eligible_turn_numbers"])
        cluster_pos: dict[int, tuple[int, int]] = {}
        trait_of_pos: dict[tuple[int, int], str] = {}
        for side_idx, seed in enumerate(bundle.get("sides") or []):
            for pet in seed.get("pets") or []:
                cluster = pet.get("cluster")
                if cluster is None:
                    continue
                cluster_pos[int(cluster)] = (side_idx, int(pet["slot"]))
                if pet.get("traitName"):
                    trait_of_pos[(side_idx, int(pet["slot"]))] = pet["traitName"]
        engine_trig: dict[tuple[int, str], None] = {}
        for row in out.get("trait_triggered") or []:
            trait = trait_of_pos.get((row["side"], row["slot"]))
            if trait:
                engine_trig[(row["turn"], trait)] = None

        for turn in sorted(eligible):
            proto_traits: set[str] = set()
            for cluster, traits in (
                (c, t) for (s, tt, c), t in proto.items() if s == session and tt == turn
            ):
                proto_traits |= traits
            engine_traits = {trait for (tt, trait) in engine_trig if tt == turn}
            for trait in proto_traits & engine_traits:
                both += 1
                by_trait[trait]["both"] += 1
            for trait in proto_traits - engine_traits:
                proto_only += 1
                by_trait[trait]["proto_only"] += 1
                if len(details) < 30:
                    details.append((session, turn, trait, "proto_only"))
            for trait in engine_traits - proto_traits:
                engine_only += 1
                by_trait[trait]["engine_only"] += 1
                if len(details) < 60:
                    details.append((session, turn, trait, "engine_only"))
        if args.limit and both + proto_only + engine_only >= args.limit:
            break

    total = both + proto_only + engine_only
    print(f"特性触发域对拍（高纯度链路 id {len(high)} 个）：共 {total} 个 (回合,特性) 判定")
    print(f"  both={both}  proto_only={proto_only}（候选缺口）  engine_only={engine_only}（可能是免标记型）")
    if both:
        print(f"  一致率（both / (both+proto_only)）= {both / (both + proto_only) * 100:.1f}%")
    print("\n按特性：")
    for trait, counter in sorted(by_trait.items(), key=lambda kv: -(kv[1]["both"] + kv[1]["proto_only"] + kv[1]["engine_only"]))[:16]:
        print(f"  {trait:<12} both={counter['both']:<4} proto_only={counter['proto_only']:<4} engine_only={counter['engine_only']}")
    if args.detail:
        print("\n明细（proto_only 在前）：")
        for item in sorted(details, key=lambda x: 0 if x[3] == "proto_only" else 1)[:24]:
            print(f"  {item[0]} T{item[1]} {item[2]} {item[3]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
