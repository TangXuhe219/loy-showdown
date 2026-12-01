#!/usr/bin/env python3
"""特性触发链路映射（ADR-434 · 2026-12-01 新发现）。

## 这是什么

协议 perform 流的 **`et=9` 是「归属/链路块」**（解析层注释：`f13 = {f1=actorCluster,
f2=targetCluster, f3=skillId}`）。它的 `skillId` 落在 **1xxxxxx 段**（不是技能表 id）——
实测这一段是**特性/被动的内部 id**：把 `actorCluster` 对到该簇精灵的特性名后按 id 聚合，
33 个 id 纯度 ≥90%、12 个 100%（蚀刻 25/25、悲悯 18/18、快锤 17/17、偏振四连 100%…）。

⇒ **协议能直接告诉我们「哪个特性在这回合触发了」**，不再只能靠「段数变化 + 文本」反推。

## 输出

`docs/proofs/observations/trait_link_map.json`（派生数据，Git 忽略）：

- `entries[]`：`{linkId, trait, hits, total, purity, confidence}`，
  `confidence = high`（purity ≥ 0.9 且 total ≥ 5）/ `low`；
- `low_purity`：纯度低但量大的 id（多为通用机制，如 1004117/1085006），**不作特性归属**。

## 纪律

纯度是**归纳证据**，不是定义：`low` 一律不用于判定；`high` 也要在具体判据里带样本数。
特性名来自 `form_traits`（confId → traitName），簇号来自 roster——两者都是静态/协议数据。

## 用法

```
python -I tools/proofs/trait_link_map.py            # 重生成
python -I tools/proofs/trait_link_map.py --check    # 只校验是否过期
```
"""

from __future__ import annotations

import argparse
import collections
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EVENTS_FULL = ROOT / "docs" / "proofs" / "observations" / "events_full.jsonl"
FORM_TRAITS = ROOT / "assets" / "seed_data" / "form_traits.json"
ROSTER = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_roster.jsonl"
OUT = ROOT / "docs" / "proofs" / "observations" / "trait_link_map.json"
SCHEMA = "trait_link_map/v1"
PURITY_HIGH = 0.9
MIN_SAMPLES = 5


def build() -> dict:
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

    link_trait: dict[int, collections.Counter] = collections.defaultdict(collections.Counter)
    for line in EVENTS_FULL.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        if event.get("kind") != "skillLink":
            continue
        trait = cluster_trait[event["session"]].get(event.get("actorCluster"))
        if trait:
            link_trait[event["skill"]][trait] += 1

    entries = []
    low_purity = []
    for link_id, counter in link_trait.items():
        total = sum(counter.values())
        trait, hits = counter.most_common(1)[0]
        purity = hits / total
        record = {
            "linkId": link_id,
            "trait": trait,
            "hits": hits,
            "total": total,
            "purity": round(purity, 3),
            "confidence": "high" if purity >= PURITY_HIGH and total >= MIN_SAMPLES else "low",
        }
        if record["confidence"] == "high":
            entries.append(record)
        elif total >= 10:
            low_purity.append(record)
    entries.sort(key=lambda r: (-r["total"], r["linkId"]))
    low_purity.sort(key=lambda r: (-r["total"], r["linkId"]))
    return {
        "schema": SCHEMA,
        "source": "events_full.jsonl(et=9) × form_traits × battle_roster",
        "rule": f"purity >= {PURITY_HIGH} 且 total >= {MIN_SAMPLES} 才标 high；low 不作特性归属",
        "entries": entries,
        "low_purity": low_purity,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="特性触发链路映射")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    payload = build()
    if args.check:
        if not OUT.is_file():
            print(f"缺 {OUT}（先跑本工具）", file=sys.stderr)
            return 1
        if json.loads(OUT.read_text(encoding="utf-8")) != payload:
            print(f"{OUT} 过期（重跑本工具）", file=sys.stderr)
            return 1
        print(f"{OUT.name} 最新（high {len(payload['entries'])} 条 / low {len(payload['low_purity'])} 条）")
        return 0
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"写出 {OUT.name}: high {len(payload['entries'])} 条 / low {len(payload['low_purity'])} 条")
    for entry in payload["entries"][:12]:
        print(f"  {entry['linkId']:>8} {entry['trait']:<10} {entry['hits']}/{entry['total']} purity={entry['purity']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
