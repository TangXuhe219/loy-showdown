#!/usr/bin/env python3
"""生成 `battle_turns.jsonl`：协作方要的「逐回合真值锚」。

## 为什么

协作方拿到协议数据集后要求「按当回合校正」，避免从头 free-run 一步偏步步偏。
影子帧不是真值（影子 = 引擎推进 + 真值校准，带当前引擎缺陷），且这批 107 局
没有对应的影子日志。协议侧已有逐回合观测，直接导出即可：

- 回合号 / 在场：`0x131a`
- HP 真值：`0x1324` `PetSyncInfo.hp_after`
- 阵亡：HP 归零累计做差

本脚本只做**装配 + 脱敏映射**，解析全部复用
`core/boundary-common/src/bin/replay_facts_probe.rs`（其内部复用
`battle_core::replay_facts` 的单一实现），不在这里重写任何协议解析（L1-016）。

## 输出口径（`battle_turns/v1`）

- `session`：`sNNN`（与数据集其他文件同键）；
- `side`：`0` = 我方，`1` = 敌方；`slot`：**0 基**阵容序（0..=5）；
- `hpChanged`：本回合观测到的 HP 变化（同槽多次出现取**最后一次**，协议帧序）；
- `hpState`：按观测累计的「截至本回合的 HP 状态」（仅含观测过的槽；未观测不补）；
- `deathsNew` / `deaths`：本回合新增 / 截至本回合累计阵亡；
- `myOnField` / `enemyOnField`：本回合观测值，`null` = 未观测；
  `myOnFieldKnown` / `enemyOnFieldKnown`：最近一次观测值（便于直接重锚，仍不猜未来）；
- `hpMax`：从 `battle_roster.jsonl` 按 (side, slot) join；缺失为 `null`；
- `counters`：探针的拒收/未归属计数，如实透传（L1-019）。

## 用法

```bash
python -I tools/collab/build_battle_turns.py
```

退出码：0 = 成功；2 = 有会话装配失败（逐条列出，不静默跳过）。
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATASET = ROOT / "docs" / "collab" / "damage_dataset_20261130"
CORPUS = ROOT / "_tmp_corpus"
OUT = DATASET / "battle_turns.jsonl"

PROBE_CANDIDATES = (
    ROOT / "core" / "target" / "release" / "replay_facts_probe.exe",
    ROOT / "core" / "target" / "debug" / "replay_facts_probe.exe",
)


def find_probe() -> Path:
    for candidate in PROBE_CANDIDATES:
        if candidate.is_file():
            return candidate
    raise SystemExit("找不到 replay_facts_probe（先 cargo build -p boundary-common --bin replay_facts_probe）")


def load_session_map() -> dict[str, str]:
    with (DATASET / "_gen" / "session_map.json").open(encoding="utf-8") as handle:
        return json.load(handle)


def load_roster() -> dict[str, dict]:
    rows: dict[str, dict] = {}
    with (DATASET / "battle_roster.jsonl").open(encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            rows[rec["session"]] = rec
    return rows


def corpus_dir(source: str) -> Path | None:
    """语料目录；g3~g6 在 android_battles/ 下，其余直接以 source 命名。"""
    candidates = (CORPUS / source, CORPUS / "android_battles" / source)
    for candidate in candidates:
        if (candidate / "frames.jsonl").is_file():
            return candidate
    return None


def hp_max_by_slot(roster_row: dict) -> dict[tuple[int, int], int]:
    """从 roster 抽 (side, slot) -> hpMax。

    roster 的 sides 顺序不固定（本批实测 sides[0] 常为敌方 401..406），
    因此用簇号判侧：<400 = 我方(0)，>=400 = 敌方(1)。槽位 = slots 数组下标。
    """
    out: dict[tuple[int, int], int] = {}
    for side_rec in roster_row.get("sides", []):
        slots = side_rec.get("slots") or []
        clusters = [slot.get("cluster") for slot in slots if slot.get("cluster") is not None]
        if not clusters:
            continue
        side = 0 if min(clusters) < 400 else 1
        for index, slot in enumerate(slots):
            hp_max = slot.get("hpMax")
            if hp_max is not None:
                out[(side, index)] = int(hp_max)
    return out


def run_probe(probe: Path, path: Path) -> dict:
    request = json.dumps({"mode": "corpus", "path": str(path)}, ensure_ascii=False)
    proc = subprocess.run(
        [str(probe)],
        input=request.encode("utf-8"),
        capture_output=True,
        timeout=180,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"replay_facts_probe 退出码 {proc.returncode}: "
            f"{proc.stderr.decode('utf-8', 'replace').strip()}"
        )
    try:
        return json.loads(proc.stdout.decode("utf-8"))
    except json.JSONDecodeError as error:
        raise RuntimeError(f"探针输出非 JSON: {error}") from error


def build_session(
    session: str,
    source: str,
    probe: Path,
    roster_row: dict | None,
    meta: dict,
) -> dict:
    path = corpus_dir(source)
    if path is None:
        raise RuntimeError(f"找不到语料目录: {source}")
    probe_out = run_probe(probe, path)
    facts = probe_out.get("facts") or {}
    raw_turns = facts.get("turns") or []

    hp_max = hp_max_by_slot(roster_row) if roster_row else {}
    hp_state: dict[tuple[int, int], int] = {}
    deaths: set[tuple[int, int]] = set()
    last_my_on_field = None
    last_enemy_on_field = None
    turns: list[dict] = []

    for fact in raw_turns:
        turn = int(fact["turn"])
        # 同一回合同槽多次出现（多段/多次观测）取最后一条（帧序最后 = 最终值）。
        changed: dict[tuple[int, int], int] = {}
        for side, slot, hp in fact.get("hp") or []:
            changed[(int(side), int(slot))] = int(hp)
        hp_state.update(changed)
        for side, slot in fact.get("deaths") or []:
            deaths.add((int(side), int(slot)))

        my_on_field = fact.get("myOnField")
        enemy_on_field = fact.get("enemyOnField")
        if my_on_field is not None:
            last_my_on_field = int(my_on_field)
        if enemy_on_field is not None:
            last_enemy_on_field = int(enemy_on_field)

        def entries(source_map: dict[tuple[int, int], int]) -> list[dict]:
            rows = []
            for (side, slot), hp in sorted(source_map.items()):
                rows.append(
                    {
                        "side": side,
                        "slot": slot,
                        "hp": hp,
                        "hpMax": hp_max.get((side, slot)),
                    }
                )
            return rows

        turns.append(
            {
                "turn": turn,
                "myOnField": None if my_on_field is None else int(my_on_field),
                "enemyOnField": None if enemy_on_field is None else int(enemy_on_field),
                "myOnFieldKnown": last_my_on_field,
                "enemyOnFieldKnown": last_enemy_on_field,
                "hpChanged": entries(changed),
                "hpState": entries(hp_state),
                "deathsNew": [
                    {"side": side, "slot": slot}
                    for side, slot in sorted(
                        {(int(s), int(sl)) for s, sl in fact.get("deaths") or []}
                    )
                ],
                "deaths": [{"side": side, "slot": slot} for side, slot in sorted(deaths)],
            }
        )

    # 回合号必须严格递增（探针已保证；此处再守一道，防下游按序重建时静默错位）。
    for previous, current in zip(turns, turns[1:]):
        if current["turn"] <= previous["turn"]:
            raise RuntimeError(f"{session}: 回合号非递增 {previous['turn']} -> {current['turn']}")

    captured_at = None
    if roster_row:
        captured_at = roster_row.get("captured_at")
    if captured_at is None:
        captured_at = meta.get("started_at")

    return {
        "schema": "battle_turns/v1",
        "session": session,
        "source": (roster_row or {}).get("source") or meta.get("source") or "unknown",
        "fidelity": (roster_row or {}).get("fidelity") or meta.get("fidelity"),
        "mode": (roster_row or {}).get("mode"),
        "capturedAt": captured_at,
        "turnsObserved": len(turns),
        "firstTurn": turns[0]["turn"] if turns else None,
        "lastTurn": turns[-1]["turn"] if turns else None,
        "counters": {
            "frames": probe_out.get("frames"),
            "turnFrames": probe_out.get("turn_frames"),
            "performFrames": probe_out.get("perform_frames"),
            "hpEntries": probe_out.get("hp_entries"),
            "deathsTotal": probe_out.get("deaths_total"),
            "droppedByIngest": probe_out.get("dropped_by_ingest"),
            "clusterUnresolved": probe_out.get("cluster_unresolved"),
        },
        "note": None if turns else "no 0x131a turn frames (capture too short or mid-game only)",
        "turns": turns,
    }


def main() -> int:
    probe = find_probe()
    session_map = load_session_map()
    roster = load_roster()
    failures: list[str] = []
    records: list[dict] = []

    for source, session in session_map.items():
        path = corpus_dir(source)
        meta: dict = {}
        if path is not None and (path / "meta.json").is_file():
            try:
                meta = json.loads((path / "meta.json").read_text(encoding="utf-8"))
            except json.JSONDecodeError as error:
                failures.append(f"{source} ({session}): meta.json 非法: {error}")
                continue
        try:
            records.append(
                build_session(session, source, probe, roster.get(session), meta)
            )
        except Exception as error:  # noqa: BLE001 - 逐条收集，统一报错
            failures.append(f"{source} ({session}): {error}")

    if failures:
        print("装配失败（不写半份文件）：", file=sys.stderr)
        for item in failures:
            print(f"  - {item}", file=sys.stderr)
        return 2

    records.sort(key=lambda row: row["session"])
    tmp = OUT.with_suffix(".jsonl.tmp")
    with tmp.open("w", encoding="utf-8", newline="\n") as handle:
        for row in records:
            handle.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
    tmp.replace(OUT)

    turns = sum(row["turnsObserved"] for row in records)
    empty = [row["session"] for row in records if row["turnsObserved"] == 0]
    dropped = sum((row["counters"].get("droppedByIngest") or 0) for row in records)
    unresolved = sum((row["counters"].get("clusterUnresolved") or 0) for row in records)
    print(
        f"写出 {OUT.relative_to(ROOT)}: {len(records)} 局 / {turns} 回合 / "
        f"{OUT.stat().st_size} 字节；空局 {len(empty)} {empty}；"
        f"ingest 拒收 {dropped}；簇未归属 {unresolved}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
