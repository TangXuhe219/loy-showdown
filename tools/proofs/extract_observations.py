#!/usr/bin/env python3
"""协议观测提取器（ADR-434 第 1 层 · 零解释）。

## 这是什么

从 `battle_events.jsonl` 提取**每次施放的可观测事实**，作为「机制事实表」的种子。
输出里的每个字段都是**协议字段或协议字段的直接计数**，不含任何机制解释：
段数 = 同一施放的 damage 行条数；层数 = effect 行的 stacks；顺序 = 文件序。

它**不**判断「哪个 effect 是毒印」「哪个 damage 是 tick」——那是推导层的事。
观测层只回答「协议在这一刻说了什么」。

## 一次「施放」的切分

- `cast` 行（kind=cast）开启一次施放，直到下一个 cast 行或回合结束；
- 同一施放内的 damage 行按 `(actor, skill, target)` 聚合；段数 = 该聚合的行数；
- 施放时目标的状态 = 施放前**该目标最后一次出现的** `(effect → stacks)` 快照；
- 回合末尾「效果移除行」（change/stacks 皆空）后的 damage 行记为 `tick` 候选，
  **只登记不断言**：是否真是被动 tick 由 trigger 字段（推导层）决定。

## 用法

```
python -I tools/proofs/extract_observations.py            # 写 docs/proofs/observations/casts.jsonl
python -I tools/proofs/extract_observations.py --check    # 校验过期
```
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EVENTS = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_events.jsonl"
EFFECT_NAMES = ROOT / "core" / "protocol-wire" / "src" / "effect_names_generated.rs"
ROSTER = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_roster.jsonl"
# 自家全量事件流（`build_events_full.py` 产出）：补 `battle_events` 缺失的族，
# 尤其是 **et=5 HP 变化行（治疗的唯一通道）**——协作者那份没导出，导致「治疗」在
# 分析里整段消失（C26 已推翻）。
EVENTS_FULL = ROOT / "docs" / "proofs" / "observations" / "events_full.jsonl"
OUT_DIR = ROOT / "docs" / "proofs" / "observations"
SCHEMA = "protocol_observations/v1"


def load_effect_names() -> dict[int, str]:
    names: dict[int, str] = {}
    for line in EFFECT_NAMES.read_text(encoding="utf-8").splitlines():
        match = re.match(r'\s*\((2\d{7}), "(.*)"\),\s*$', line)
        if match:
            names[int(match.group(1))] = match.group(2)
    return names


def load_roster() -> dict[str, dict[int, str]]:
    """session → cluster → pet name（只读名字，不做身份推断）。"""
    out: dict[str, dict[int, str]] = defaultdict(dict)
    for line in ROSTER.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        for side in row.get("sides", []):
            for slot in side.get("slots", []):
                cluster = slot.get("cluster")
                if cluster is not None and slot.get("name"):
                    out[row["session"]][cluster] = slot["name"]
    return out


def load_skill_names() -> dict[int, str]:
    skills = ROOT / "assets" / "seed_data" / "skills.json"
    out: dict[int, str] = {}
    for row in json.loads(skills.read_text(encoding="utf-8")).get("skills", []):
        if row.get("id") is not None and row.get("name"):
            out[int(row["id"])] = row["name"]
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="协议观测提取器")
    parser.add_argument("--events", default=str(EVENTS))
    parser.add_argument("--out", default=str(OUT_DIR / "casts.jsonl"))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    names = load_effect_names()
    skill_names = load_skill_names()
    roster = load_roster()

    # (session, turn, cluster) → 正向 HP 变化合计（治疗）；来源 = 自家全量事件流。
    hp_gain: dict[tuple, int] = {}
    if EVENTS_FULL.is_file():
        for line in EVENTS_FULL.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            event = json.loads(line)
            if event.get("kind") != "hpChange":
                continue
            change = event.get("hpChange")
            if not change or change <= 0:
                continue
            key = (event.get("session"), event.get("turn"), event.get("target"))
            hp_gain[key] = hp_gain.get(key, 0) + int(change)

    events: list[dict] = []
    for line in Path(args.events).read_text(encoding="utf-8").splitlines():
        if line.strip():
            events.append(json.loads(line))
    events.sort(key=lambda e: (e["session"], e.get("t_epoch_ms") or 0, e.get("t_ms") or 0))

    # 逐会话顺序扫描。原则：
    # - effect 行**既**更新状态表，**也**登记进当前施放（两件事不互斥）；
    # - 快照只在 cast 行出现时拍（施放前），不把本次施放的效果算进前提；
    # - 换下 ⇒ 清该簇状态（协议不发 REMOVE；离场视为未知，不沿用旧值）。
    casts: list[dict] = []
    current_cast: dict | None = None
    status: dict[int, dict[int, int]] = defaultdict(dict)  # cluster -> effect -> stacks
    session = None

    def snapshot() -> dict:
        return {
            cluster: {
                f"{effect}:{names.get(effect, '?')}": stacks
                for effect, stacks in sorted(effects.items())
            }
            for cluster, effects in sorted(status.items())
            if effects
        }

    for event in events:
        if event["session"] != session:
            session = event["session"]
            current_cast = None
            status = defaultdict(dict)
        kind = event.get("kind")
        turn = event.get("turn")
        if kind == "effect":
            effect = event.get("effect")
            target = event.get("target")
            stacks = event.get("stacks")
            change = event.get("change")
            if target is not None and stacks is not None and change in (1, 2):
                status[target][effect] = stacks
            elif target is not None and effect is not None and change == 3:
                status[target].pop(effect, None)
            # 归属：优先用协议 effect 行自带的 `actor`（效果来源）判归属——它比
            # 「target == 某次施放的 actor」可靠：后者会把「我方给敌方的中毒」算到
            # 同回合出手的敌方施放上（2026-12-01 实测 8 例假违规）。无 actor 时
            # 回退旧启发式（同回合 target==施放者 ⇒ 归该施放；否则归最近一条）。
            if current_cast is not None:
                owner = None
                source_actor = event.get("actor")
                if source_actor is not None:
                    for candidate in reversed(casts[-4:] + [current_cast]):
                        if candidate["turn"] == turn and candidate["actor"] == source_actor:
                            owner = candidate
                            break
                elif target is not None:
                    for candidate in reversed(casts[-4:] + [current_cast]):
                        if candidate["turn"] == turn and candidate["actor"] == target:
                            owner = candidate
                            break
                (owner or current_cast)["effect_rows"].append(
                    {
                        "effect": effect,
                        "change": change,
                        "stacks": stacks,
                        "target": target,
                        "source_actor": source_actor,
                    }
                )
            continue
        if kind == "cast":
            if current_cast is not None:
                casts.append(current_cast)
            actor = event.get("actor")
            skill = event.get("skill")
            current_cast = {
                "session": session,
                "turn": turn,
                "actor": actor,
                "actor_name": roster.get(session, {}).get(actor),
                "skill": skill,
                "skill_name": skill_names.get(skill),
                "energy_delta": event.get("energyDelta"),
                "energy_after": event.get("energyAfter"),
                "status_before_cast": snapshot(),
                "damage_rows": [],
                "effect_rows": [],
                "tick_rows": [],
                "other_rows": [],
            }
            continue
        if kind == "switch":
            # 换下 ⇒ 该簇状态置为「离场」（观测层事实：毒/毒印等精灵级状态换下即消失，
            # 不像奉献那样队伍级累积——用户 2026-12-01 纠正）。
            # 这里**只做一件事**：把离场簇的快照清空，并在 other_rows 留痕；不做任何
            # 「哪些保留/哪些转化」的机制判断（蚀刻/水母的转化是机制层的事）。
            if event.get("from") is not None:
                status.pop(event["from"], None)
            if current_cast is not None:
                current_cast["other_rows"].append(
                    {"kind": kind, **{k: v for k, v in event.items() if k not in ("kind", "session")}}
                )
            continue
        if kind == "damage":
            if current_cast is None:
                continue
            row = {
                "actor": event.get("actor"),
                "target": event.get("target"),
                "target_name": roster.get(session, {}).get(event.get("target")),
                "skill": event.get("skill"),
                "damage": event.get("damage"),
                "overflow": event.get("overflow"),
                "hp_after": event.get("hpAfter"),
                "status_at_hit": snapshot(),
            }
            if row["skill"] == current_cast["skill"] and row["actor"] == current_cast["actor"]:
                current_cast["damage_rows"].append(row)
            else:
                current_cast["tick_rows"].append(row)
            continue
        if current_cast is not None:
            current_cast["other_rows"].append(
                {"kind": kind, **{k: v for k, v in event.items() if k not in ("kind", "session")}}
            )
    if current_cast is not None:
        casts.append(current_cast)

    # 聚合：同一施放、同目标的 damage 行 = 段。
    records: list[dict] = []
    for cast in casts:
        by_target: dict[int, list[dict]] = defaultdict(list)
        for row in cast["damage_rows"]:
            by_target[row["target"]].append(row)
        targets = []
        for target, rows in sorted(by_target.items(), key=lambda kv: (kv[0] is None, kv[0])):
            targets.append(
                {
                    "target": target,
                    "target_name": rows[0]["target_name"] if rows else None,
                    "hit_count": len(rows),
                    "damage_sequence": [row["damage"] for row in rows],
                    "status_at_first_hit": rows[0]["status_at_hit"] if rows else None,
                }
            )
        # 21080150 = 游戏对「本次施放连击加成」的临时展示（施放期间加、回合末移除，
        # 施放前从不持久存在——C18/PF-009）。**层数就是本次加成值**（协议下发数，
        # 不自算）：s076 T20 音波弹 1+2=3；s060 T31 缠丝劲 2+19=21。取施放期间
        # change∈{1,2} 行的 stacks 最大值；无行 = None（协议没展示，不是 0）。
        combo_bonus = None
        for row in cast["effect_rows"]:
            if row.get("effect") == 21080150 and row.get("change") in (1, 2) and row.get("stacks") is not None:
                stacks = int(row["stacks"])
                combo_bonus = stacks if combo_bonus is None else max(combo_bonus, stacks)
        records.append(
            {
                "schema": SCHEMA,
                "session": cast["session"],
                "turn": cast["turn"],
                "actor": cast["actor"],
                "actor_name": cast["actor_name"],
                "skill": cast["skill"],
                "skill_name": cast["skill_name"],
                "energy_delta": cast["energy_delta"],
                # 本回合施放者自己的正向 HP 变化（治疗量；`None` = 未观测到）。
                "hp_gain": hp_gain.get((cast["session"], cast["turn"], cast["actor"])),
                "status_before_cast": cast["status_before_cast"],
                "combo_bonus": combo_bonus,
                "targets": targets,
                "effects_during_cast": cast["effect_rows"],
                "tick_rows_after_cast": cast["tick_rows"],
                "other_rows": cast.get("other_rows", []),
            }
        )

    if args.check:
        out = Path(args.out)
        if not out.is_file():
            print(f"缺 {out}", file=sys.stderr)
            return 1
        existing = [json.loads(line) for line in out.read_text(encoding="utf-8").splitlines() if line.strip()]
        # records 里簇号是 int，JSON 往返后变 str；按序列化后的文本比较，避免类型假阴性。
        serialized = [json.dumps(record, ensure_ascii=False) for record in records]
        if [json.dumps(row, ensure_ascii=False) for row in existing] != serialized:
            print(f"{out} 过期（重跑）", file=sys.stderr)
            return 1
        print(f"{out} 最新（{len(records)} 次施放）")
        return 0

    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    with Path(args.out).open("w", encoding="utf-8", newline="\n") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    hits = Counter(t["hit_count"] for r in records for t in r["targets"])
    shown = Path(args.out).resolve()
    try:
        shown = shown.relative_to(ROOT)
    except ValueError:
        pass
    print(f"写出 {shown}: {len(records)} 次施放；段数分布 {dict(sorted(hits.items()))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
