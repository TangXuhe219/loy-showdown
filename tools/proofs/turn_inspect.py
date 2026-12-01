#!/usr/bin/env python3
"""单回合取证（ADR-434 计数域对拍不一致条目的归因入口）。

## 这是什么

对拍脚本只给出「引擎 N 段 vs 协议 M 段」和引擎侧通道分解；要归因，还得把**同一回合**的
协议观测、双方种子（精灵 / 特性）、引擎动作与状态快照并排看。本工具把这几样一次打全：

1. **协议侧**：`casts.jsonl` 该回合全部施放行——actor / 技能 / 每目标段数 / 施放前状态 /
   施放期间效果增量（按 effect 聚合）；
2. **种子侧**：bundle `PetSeed`——每侧 6 槽的 cluster / 名字 / 特性 / 技能面，以及契约 `initial`；
3. **引擎侧**：`bundle_replay_probe` 的 `hit_explanations`（段数通道分解）+ 该回合 actions /
   observed / 可比性 reasons + 状态快照（`watch_status`）。

只读、只调用仓库内白名单探针（与 `count_domain_compare.py` 同一套约束），不下结论——
结论要走 `record_result.py` 账本闸。

## 用法

```
python -I tools/proofs/turn_inspect.py s076 16            # 看协议 + 种子 + 引擎
python -I tools/proofs/turn_inspect.py s076 16 --proto    # 只看协议侧
python -I tools/proofs/turn_inspect.py s076 16 --status   # 附带引擎状态快照（trait_buffs 等）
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
from count_domain_compare import CASTS, DATASET, corpus_dir, find_probe, run_probe  # noqa: E402


def proto_turn(session: str, turn: int) -> list[dict]:
    rows = []
    for line in CASTS.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        record = json.loads(line)
        if record["session"] == session and record["turn"] == turn:
            rows.append(record)
    return rows


def print_proto(rows: list[dict]) -> None:
    print(f"== 协议施放（{len(rows)} 行）==")
    for record in rows:
        targets = [(t.get("target"), t["hit_count"]) for t in record["targets"]]
        effects = collections.Counter()
        deltas: dict[int, list[str]] = collections.defaultdict(list)
        for effect in record.get("effects_during_cast") or []:
            key = effect.get("effect")
            effects[key] += 1
            if effect.get("change") is not None:
                deltas[key].append(f"@{effect.get('target')}:{effect.get('change')}→{effect.get('stacks')}")
        before = {actor: {k: v for k, v in (st or {}).items()} for actor, st in (record.get("status_before_cast") or {}).items()}
        print(f"- actor={record['actor']}({record.get('actor_name')}) skill={record['skill']}({record.get('skill_name')}) "
              f"targets={targets} energy_delta={record.get('energy_delta')}")
        for actor, st in before.items():
            if st:
                print(f"    before[{actor}]: {st}")
        for key, count in effects.items():
            detail = " ".join(deltas.get(key, []))
            print(f"    effect {key} ×{count}" + (f"  增量 {detail}" if detail else ""))


def build_bundle(session: str, source: str, with_status: bool) -> dict:
    facts_bin = find_probe("replay_facts_probe")
    engine_bin = find_probe("engine_replay_probe")
    bundle_bin = find_probe("bundle_replay_probe")
    path = corpus_dir(source)
    if path is None:
        raise SystemExit(f"语料目录缺失：{source}")
    tmp = ROOT / "_tmp_turn_inspect_bundle.json"
    facts = json.dumps(run_probe(facts_bin, {"mode": "corpus", "path": str(path)})["facts"], ensure_ascii=False)
    run_probe(engine_bin, {"mode": "corpus", "path": str(path), "facts": facts, "anchor": "start", "bundle_out": str(tmp)})
    out = run_probe(bundle_bin, {"bundle": str(tmp), "watch_status": with_status})
    out["_bundle"] = json.loads(tmp.read_text(encoding="utf-8"))
    tmp.unlink(missing_ok=True)
    return out


def print_seeds(bundle: dict) -> None:
    print("== 种子（PetSeed）==")
    for side_idx, seed in enumerate(bundle.get("sides", [])):
        pets = seed.get("pets", [])
        summary = [(p.get("slot"), p.get("cluster"), p.get("name"), p.get("traitName")) for p in pets]
        print(f"- side{side_idx}: " + " | ".join(f"slot{s} c{c} {n}〔{t}〕" for s, c, n, t in summary))


def print_hp_series(bundle: dict, turn: int) -> None:
    """该回合在场精灵的逐回合 HP 序列（契约 observed.hp，回合收束点取值）。
    嫁祸这类「按已损 HP 比例」的特性，没有 HP 序列就无法归因。"""
    replay_turns = bundle.get("turns") or []
    on_field: dict[tuple[int, int], None] = {}
    for replay_turn in replay_turns:
        if replay_turn.get("turn") == turn:
            for entry in (replay_turn.get("observed") or {}).get("hp") or []:
                on_field[(entry["side"], entry["slot"])] = None
    if not on_field:
        return
    print("== 在场精灵 HP 序列（T:hp）==")
    for (side, slot) in on_field:
        series = []
        for replay_turn in replay_turns:
            for entry in (replay_turn.get("observed") or {}).get("hp") or []:
                if entry["side"] == side and entry["slot"] == slot:
                    series.append(f"T{replay_turn['turn']}:{entry['hp']}")
        max_hp = None
        for seed in bundle.get("sides", [])[side : side + 1]:
            for pet in seed.get("pets", []):
                if pet.get("slot") == slot:
                    max_hp = pet.get("maxHp")
        print(f"- side{side} slot{slot} maxHp={max_hp}: " + " ".join(series))


def print_turn(out: dict, turn: int) -> None:
    bundle = out["_bundle"]
    replay_turns = bundle.get("turns") or []
    print(f"== 引擎侧 T{turn} ==")
    for replay_turn in replay_turns:
        if replay_turn.get("turn") != turn:
            continue
        for side_idx, actions in enumerate(replay_turn.get("actions") or []):
            for action in actions or []:
                print(f"- action side{side_idx}: {json.dumps(action, ensure_ascii=False)}")
        observed = replay_turn.get("observed") or {}
        print(f"- observed: {json.dumps(observed, ensure_ascii=False)[:600]}")
        comparable = replay_turn.get("comparable") or {}
        print(f"- comparable: {json.dumps(comparable, ensure_ascii=False)[:600]}")
    rows = [row for row in out.get("hit_explanations") or [] if row.get("turn") == turn]
    for row in rows:
        print(f"- hit_explanation side{row.get('side')} {row.get('skillName')}: "
              + json.dumps({k: row[k] for k in row if k not in ("turn", "side", "skillName")}, ensure_ascii=False))
    for block in out.get("logs") or []:
        if block.get("turn") == turn:
            print(f"- 引擎叙述: " + " ｜ ".join(block.get("lines") or []))
    for buff in out.get("trait_buffs") or []:
        if buff.get("turn") == turn:
            print(f"- trait_buff: {json.dumps(buff, ensure_ascii=False)}")


def main() -> int:
    parser = argparse.ArgumentParser(description="单回合取证")
    parser.add_argument("session")
    parser.add_argument("turn", type=int)
    parser.add_argument("--proto", action="store_true", help="只看协议侧")
    parser.add_argument("--status", action="store_true", help="附带引擎状态快照")
    args = parser.parse_args()

    print_proto(proto_turn(args.session, args.turn))
    if args.proto:
        return 0

    session_map = json.loads((DATASET / "_gen" / "session_map.json").read_text(encoding="utf-8"))
    # session_map 是 source → session；这里按 session 反查
    source = next((src for src, sess in session_map.items() if sess == args.session), None)
    if source is None:
        raise SystemExit(f"session_map 无 {args.session}")
    out = build_bundle(args.session, source, with_status=args.status)
    print_seeds(out["_bundle"])
    print_hp_series(out["_bundle"], args.turn)
    print_turn(out, args.turn)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
