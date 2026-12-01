#!/usr/bin/env python3
"""能量域对拍诊断（ADR-434 · **当前不可判：时点不齐**）。

## 判据与实测

```
协议侧 = `battle_events` cast 行的 `energyAfter`（**施放时刻**的值，带 actor 簇号）
引擎侧 = `energy_deltas[].after`（**回合末**的值）
```

实测 **63.5%**（1243 个 (回合,槽)）。偏差形态是「引擎 8→8 / 10→10 而协议 6 / 5」——
**不是引擎不扣能**，而是两个时点之间还夹着回合末回复/其它结算。

## 为什么不可判（两条路都试过了）

1. **用 `events_full` 的 `energyChange`（et=6）**：它带 target 簇号但没有「施放扣能」
   （扣能在 et=1 的能量块里，只有 actorSlot、无簇）⇒ 只取 et=6 会漏扣能（实测 70.8% 亦不成立）。
2. **自算「槽位编码 → 簇」映射**：`1..6` = 我方槽、`401..406` = 敌方槽，但 roster 内序与此
   未必同序——实测出现「替补精灵 引擎 10→10 vs 协议递减」这类归属错（第二次踩同一坑，
   见 ADR-434：cast 的簇映射一律以协作者 `battle_events` 为准，不自算）。

⇒ 要判能量域，需要**逐动作能量快照**（驱动器在每次 action 结算后拍一次），当前只有回合级；
且协议侧的「回合末能量」本身不可得（只有施放时刻 + 部分 et=6 行）。
本工具保留为**诊断**，不作判定。

## 用法

```
python -I tools/proofs/energy_compare.py --detail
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


def main() -> int:
    parser = argparse.ArgumentParser(description="能量域对拍")
    parser.add_argument("--detail", action="store_true")
    args = parser.parse_args()

    if not EVENTS_FULL.is_file():
        raise SystemExit(f"缺 {EVENTS_FULL}（先跑 tools/proofs/build_events_full.py）")

    # 协议侧回合末能量：用**协作者 `battle_events` 的 cast 行**——它带 `actor`（簇号）与
    # `energyAfter`，簇映射天然正确。自家 `events_full` 的 `energyChange` 只带 target（簇）
    # 但缺 cast 扣能；而自算「槽位编码 → 簇」的映射两次踩坑（替补精灵错位），不再重复。
    proto_energy: dict[tuple, int] = {}
    events_path = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_events.jsonl"
    for line in events_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        if event.get("kind") != "cast":
            continue
        after = event.get("energyAfter")
        actor = event.get("actor")
        if after is None or actor is None:
            continue
        proto_energy[(event.get("session"), event.get("turn"), int(actor))] = int(after)

    facts_bin = find_probe("replay_facts_probe")
    engine_bin = find_probe("engine_replay_probe")
    bundle_bin = find_probe("bundle_replay_probe")
    session_map = json.loads((DATASET / "_gen" / "session_map.json").read_text(encoding="utf-8"))

    rows = []
    tmp = ROOT / "_tmp_energy.json"
    for source, session in session_map.items():
        directory = corpus_dir(source)
        if directory is None:
            continue
        facts = json.dumps(run_probe(facts_bin, {"mode": "corpus", "path": str(directory)})["facts"], ensure_ascii=False)
        run_probe(engine_bin, {"mode": "corpus", "path": str(directory), "facts": facts, "anchor": "start", "bundle_out": str(tmp)})
        out = run_probe(bundle_bin, {"bundle": str(tmp), "anchor": "each_turn"})
        bundle = json.loads(tmp.read_text(encoding="utf-8"))
        tmp.unlink(missing_ok=True)

        eligible = set(out["verdict_gate"]["count_domain"]["eligible_turn_numbers"])
        cluster_pos: dict[int, tuple[int, int]] = {}
        for side_idx, seed in enumerate(bundle.get("sides") or []):
            for pet in seed.get("pets") or []:
                if pet.get("cluster") is not None:
                    cluster_pos[int(pet["cluster"])] = (side_idx, int(pet["slot"]))
        for row in out.get("energy_deltas") or []:
            turn, side, slot = row["turn"], row["side"], row["slot"]
            if turn not in eligible:
                continue
            cluster = next((c for c, (s2, sl2) in cluster_pos.items() if s2 == side and sl2 == slot), None)
            if cluster is None:
                continue
            key = (session, turn, cluster)
            if key not in proto_energy:
                continue
            rows.append(
                {
                    "session": session,
                    "turn": turn,
                    "side": side,
                    "slot": slot,
                    "engine": row["after"],
                    "proto": proto_energy[key],
                    "engine_before": row["before"],
                    "cluster": cluster,
                    "ok": row["after"] == proto_energy[key],
                }
            )

    total = len(rows)
    hit = sum(1 for r in rows if r["ok"])
    rate = f"{hit / total * 100:.1f}%" if total else "-"
    print(f"能量域对拍（回合末能量）：{total} 个 (回合,槽)，命中 {hit} = {rate}")
    first_turn = [r for r in rows if r["turn"] == 1]
    if first_turn:
        first_hit = sum(1 for r in first_turn if r["ok"])
        print(f"  T1（初值 Default10 影响）：{first_hit}/{len(first_turn)}")
    rest = [r for r in rows if r["turn"] != 1]
    if rest:
        rest_hit = sum(1 for r in rest if r["ok"])
        print(f"  T2+（初值影响已衰减）：{rest_hit}/{len(rest)} = {rest_hit / len(rest) * 100:.1f}%")
    if args.detail:
        worst = [r for r in rows if not r["ok"]][:12]
        for r in worst:
            print(
                f"  {r['session']} T{r['turn']} side{r['side']}slot{r['slot']} "
                f"引擎 {r['engine_before']}→{r['engine']} 协议末值={r['proto']}"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
