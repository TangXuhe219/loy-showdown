#!/usr/bin/env python3
"""HP 变化域对拍诊断（ADR-434 · **结论：回放路径下不可判**）。

## 做了什么

按 (回合, 槽) 比较「引擎单回合净 HP 变化」与「协议同回合该簇 hpChange 合计」：

```
引擎 = hp_deltas[].after - before（驱动器执行前后各拍一次）
协议 = Σ events_full 的 hpChange（正=治疗、负=受伤，et=5）
```

## 为什么不可判（2026-12-01 实测 20.4%，根因已定位）

1. **引擎的 HP 水平本身就是错的**：伤害域不可判（防守方六维=0）⇒ 引擎里某只精灵可能
   **全程满血**，而协议里它已被打到 ~40%（实证 s009 T9：引擎 435/435，协议回血 261 = 60%
   ⇒ 协议侧施放前约 174）。此时 `heal()` 被 maxHp 截断成 0，**看起来像「引擎不治疗」**。
2. **改 `anchor=each_turn` 也不行**：每回合把 HP 设成协议「回合末」值（已含该回合治疗结果）
   ⇒ 引擎施放治疗技时已满血，heal 同样加不上去（此版命中率反而更低）。
3. 引擎**治疗规则本身是对的**：`QiChenDanTianSkillEffect` 走 `apply_status_effect → ctx.heal`，
   单测 `test_qi_chen_dan_tian_heals_sixty_percent` 通过。

⇒ 结论：**HP 变化量要在回放里判，前提是 HP 水平先对**；而 HP 水平取决于伤害数值，正卡在
敌方六维缺口（DBT-PROTO-087）。因此本工具只作**诊断**（看偏差形态），不作判定。
引擎侧的治疗规则改用**单测**判（`cargo test -p battle-core qi_chen_dan_tian`），协议侧用
`heal_check.py`（28/30）判——两条都不依赖 HP 水平。

## 用法

```
python -I tools/proofs/hp_delta_compare.py --detail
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
    parser = argparse.ArgumentParser(description="HP 变化域对拍")
    parser.add_argument("--detail", action="store_true")
    parser.add_argument("--limit", type=int, default=0)
    args = parser.parse_args()

    if not EVENTS_FULL.is_file():
        raise SystemExit(f"缺 {EVENTS_FULL}（先跑 tools/proofs/build_events_full.py）")

    # 协议侧：(session, turn, cluster) → hpChange 合计
    proto: dict[tuple, int] = collections.defaultdict(int)
    for line in EVENTS_FULL.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        if event.get("kind") != "hpChange":
            continue
        change = event.get("hpChange")
        if change is None:
            continue
        proto[(event.get("session"), event.get("turn"), event.get("target"))] += int(change)

    facts_bin = find_probe("replay_facts_probe")
    engine_bin = find_probe("engine_replay_probe")
    bundle_bin = find_probe("bundle_replay_probe")
    session_map = json.loads((DATASET / "_gen" / "session_map.json").read_text(encoding="utf-8"))

    rows = []
    tmp = ROOT / "_tmp_hpd.json"
    for source, session in session_map.items():
        directory = corpus_dir(source)
        if directory is None:
            continue
        facts = json.dumps(run_probe(facts_bin, {"mode": "corpus", "path": str(directory)})["facts"], ensure_ascii=False)
        run_probe(engine_bin, {"mode": "corpus", "path": str(directory), "facts": facts, "anchor": "start", "bundle_out": str(tmp)})
        # **必须 anchor=start**： 会在每回合初把 HP 设成协议「回合末」值
        # （已含该回合的治疗结果）⇒ 引擎施放治疗技时已满血，heal 加不上去，
        # 会把「引擎没治疗」误判成 0 变化（2026-12-01 实测 32.5% 即此假象）。
        out = run_probe(bundle_bin, {"bundle": str(tmp), "anchor": "start"})
        bundle = json.loads(tmp.read_text(encoding="utf-8"))
        tmp.unlink(missing_ok=True)

        eligible = set(out["verdict_gate"]["count_domain"]["eligible_turn_numbers"])
        cluster_pos: dict[int, tuple[int, int]] = {}
        for side_idx, seed in enumerate(bundle.get("sides") or []):
            for pet in seed.get("pets") or []:
                if pet.get("cluster") is not None:
                    cluster_pos[int(pet["cluster"])] = (side_idx, int(pet["slot"]))
        for row in out.get("hp_deltas") or []:
            turn, side, slot = row["turn"], row["side"], row["slot"]
            if turn not in eligible:
                continue
            cluster = next((c for c, (s, sl) in cluster_pos.items() if s == side and sl == slot), None)
            if cluster is None:
                continue
            key = (session, turn, cluster)
            if key not in proto:
                continue
            engine_delta = row["after"] - row["before"]
            rows.append(
                {
                    "session": session,
                    "turn": turn,
                    "side": side,
                    "slot": slot,
                    "cluster": cluster,
                    "engine": engine_delta,
                    "proto": proto[key],
                    "ok": engine_delta == proto[key],
                }
            )
        if args.limit and len(rows) >= args.limit:
            break

    total = len(rows)
    hit = sum(1 for r in rows if r["ok"])
    rate = f"{hit / total * 100:.1f}%" if total else "-"
    print(f"HP 变化域对拍（单回合净变化，count_domain_ok 回合）：{total} 个 (回合,槽)，命中 {hit} = {rate}")
    by_side = collections.Counter((r["side"], r["ok"]) for r in rows)
    print(f"  我方(side0)：{by_side[(0, True)]}/{by_side[(0, True)] + by_side[(0, False)]}；"
          f"敌方(side1)：{by_side[(1, True)]}/{by_side[(1, True)] + by_side[(1, False)]}")
    print("⚠ 变化量对得上只说明方向与幅度一致；伤害逐值仍受敌方六维缺失限制（§5.9）")
    if args.detail:
        worst = sorted([r for r in rows if not r["ok"]], key=lambda r: -abs(r["engine"] - r["proto"]))[:12]
        for r in worst:
            print(f"  {r['session']} T{r['turn']} side{r['side']}slot{r['slot']} "
                  f"引擎={r['engine']:+d} 协议={r['proto']:+d}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
