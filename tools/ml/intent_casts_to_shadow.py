#!/usr/bin/env python3
"""P1.5 影子输入转换：协议施放事件 JSONL → intent_shadow 批次 JSONL。

输入（desktop 协议采集自动落盘，%TEMP%/loy_intent_casts.jsonl）：
  {"schema":"intent_cast_v1","run":0,"turn":3,"t_wall":...,"packet":56,
   "skill_id":7020890,"actor_side":401,"actor_slot":403,"target_cluster":...}

输出（core/battle-ai/examples/intent_shadow.rs 输入；每行一个 k=3 批）：
  {"actions":[{"bucket":"A1"},{"bucket":"A5"},{"bucket":"A11"}]}

口径：
- **只取敌方**：actor_side == --enemy-side（默认 401）；actor_side 缺失时回落
  actor_slot >= 400（协议槽号编码侧别：<400 我方 / ≥400 敌方）。
- **每回合一个动作**：同 (run,turn) 多条施放取 packet 最大者（后到为准）；
  index/ordinal 会跨施放撞车（F-75b），不得作去重键。
- 技能 id → 桶：skill_buckets.json 的 by_game_skill_id；未命中计入 unresolved（L1-019 不猜）。
- **合法集缺失**：输出不写 available（= 全动作可用降级口径），报告须注明；
  待回合技能池物化后收紧。
- 无账号/昵称/role id：输入输出均只有局序号/回合/技能 id/槽位。
"""

import argparse
import collections
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BUCKETS = ROOT / "core" / "battle-ai" / "src" / "data" / "skill_buckets.json"


def load_bucket_map():
    j = json.loads(BUCKETS.read_text(encoding="utf-8"))
    return {str(k): v for k, v in (j.get("by_game_skill_id") or {}).items()}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input", help="loy_intent_casts.jsonl")
    ap.add_argument("output", help="影子批次 JSONL")
    ap.add_argument("--enemy-side", type=int, default=401)
    ap.add_argument("--batch-turns", type=int, default=3)
    args = ap.parse_args()

    bucket_of = load_bucket_map()
    by_run = collections.defaultdict(lambda: collections.defaultdict(list))
    total = enemy = 0
    unresolved = collections.Counter()
    for line in Path(args.input).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        try:
            e = json.loads(line)
        except json.JSONDecodeError:
            continue
        total += 1
        side = e.get("actor_side")
        slot = e.get("actor_slot")
        is_enemy = (side == args.enemy_side) or (side is None and isinstance(slot, int) and slot >= 400)
        if not is_enemy:
            continue
        enemy += 1
        sid = e.get("skill_id")
        b = bucket_of.get(str(sid))
        if not b:
            unresolved[str(sid)] += 1
            continue
        key = (e.get("run", 0), e.get("turn"))
        by_run[key[0]][key[1]].append((int(e.get("packet") or 0), b))

    actions = []
    runs = 0
    for run, turns in sorted(by_run.items()):
        runs += 1
        seq = []
        for turn, casts in sorted(turns.items(), key=lambda kv: (kv[0] is None, kv[0])):
            seq.append(max(casts, key=lambda x: x[0])[1])  # 后到为准
        actions.extend(seq)

    k = max(1, args.batch_turns)
    out_lines = []
    for i in range(0, len(actions), k):
        chunk = actions[i:i + k]
        out_lines.append(json.dumps({"actions": [{"bucket": b} for b in chunk]}, ensure_ascii=False))
    Path(args.output).write_text("\n".join(out_lines) + ("\n" if out_lines else ""), encoding="utf-8")

    resolved = enemy - sum(unresolved.values())
    print(f"[convert] casts={total} enemy={enemy} resolved={resolved} "
          f"({resolved/max(enemy,1):.1%}) actions={len(actions)} runs={runs} batches={len(out_lines)}")
    if unresolved:
        print(f"[convert] unresolved skill_id (top): {unresolved.most_common(8)}")
    print("[convert] 注意：未写 available（全动作可用降级口径）；P1.5 报告须注明")


if __name__ == "__main__":
    main()
