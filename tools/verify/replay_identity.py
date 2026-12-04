#!/usr/bin/env python3
"""对局身份回放校验（ADR-453 D9）。

只读 battle_ledger：用 名单帧 roster 的 `(playerId, cluster)` 真值，逐条校验
dead_info 的「死者 / 击杀者」是否落在正确玩家/簇上。不依赖 myPlayerId（避免
身份判定本身成为误差源）——owner 就是死者归属，另一名玩家即击杀方。

校验规则：
  - dead = deadId（新契约）或 myId（legacy；值语义 = f2）；
  - killer = killerId（新契约）或 enemyId（legacy；值语义 = f1）；
  - dead 必须命中 `(ownerId, dead)` ⇒ PASS；命中另一玩家的簇 ⇒ CROSS_SIDE（旧假死）；
  - dead 未命中任何 roster 行 ⇒ UNRESOLVED（缺帧/名单不全，不猜）；
  - killer 命中 owner 自己（且 killer != dead）⇒ KILLER_SELF（自伤以外的异常）；
  - killer 未命中任何玩家 ⇒ UNRESOLVED_KILLER（只记，不否定 dead 结论）。

用法：
  python -I tools/verify/replay_identity.py --ledger <dir>
  python -I tools/verify/replay_identity.py --root <battle_ledger 根> [--json out.json]
  python -I tools/verify/replay_identity.py --ledger <dir> --strict   # 有 FAIL 时 exit 1
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

PASS = "PASS"
PASS_DERIVED = "PASS_CLUSTER_UNIQUE"  # owner 不在 roster（PVE role id 等），但 dead 簇唯一归属一名玩家
PASS_RAW = "PASS_RAW_CLUSTER"          # 名单帧 缺席，用 replay_facts_probe 从 raw 解出 cluster→side
CROSS_SIDE = "CROSS_SIDE"
CROSS_SIDE_RAW = "CROSS_SIDE_RAW"
UNRESOLVED = "UNRESOLVED"
UNRESOLVED_KILLER = "UNRESOLVED_KILLER"
KILLER_SELF = "KILLER_SELF"


@dataclass
class FaintCheck:
    seq: int
    round_no: int | None
    dead: int
    killer: int
    owner: int
    dead_row: dict | None
    killer_row: dict | None
    status: str
    detail: str = ""

    def as_dict(self) -> dict:
        return {
            "seq": self.seq,
            "round": self.round_no,
            "dead": self.dead,
            "killer": self.killer,
            "owner": self.owner,
            "deadRow": self.dead_row,
            "killerRow": self.killer_row,
            "status": self.status,
            "detail": self.detail,
        }


@dataclass
class LedgerReport:
    ledger: str
    roster_rows: int = 0
    players: list[int] = field(default_factory=list)
    faints: list[FaintCheck] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)

    def counts(self) -> dict[str, int]:
        out: dict[str, int] = {}
        for f in self.faints:
            out[f.status] = out.get(f.status, 0) + 1
        return out


def _json_maybe(value):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return None
    return value


def _iter_events(ndjson: Path):
    with ndjson.open("r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue


def _load_roster(events) -> tuple[dict[tuple[int, int], dict], list[int], int, list[str]]:
    by_key: dict[tuple[int, int], dict] = {}
    players: set[int] = set()
    rows = 0
    notes: list[str] = []
    for ev in events:
        if ev.get("event_kind") != "battle_roster":
            continue
        payload = ev.get("payload") or {}
        roster = _json_maybe(payload.get("roster"))
        if not isinstance(roster, list):
            notes.append(f"seq={ev.get('seq')} roster 不是数组")
            continue
        for r in roster:
            if not isinstance(r, dict):
                continue
            pid = int(r.get("playerId") or 0)
            cluster = int(r.get("cluster") or 0)
            if cluster <= 0:
                continue
            # playerId=0：PVE 敌方/旧账本的未知归属行。保留作「簇唯一归属」兜底，
            # 但不计入 players（侧别未知，不能当玩家 id 使用）。
            by_key[(pid, cluster)] = r
            if pid > 0:
                players.add(pid)
            rows += 1
    # 名单帧 结算帧通常只有一份；若多份，后者覆盖同键（同局一致）。
    return by_key, sorted(players), rows, notes


def _load_pools(events) -> tuple[dict[int, set[int]], int | None]:
    """回合帧 skill_pools → {playerId: {cluster}}；池最大的玩家视作「我方」锚。"""
    pools: dict[int, set[int]] = {}
    for ev in events:
        if ev.get("event_kind") != "turn_observation":
            continue
        payload = ev.get("payload") or {}
        rows = _json_maybe(payload.get("skill_pools"))
        if not isinstance(rows, list):
            continue
        for r in rows:
            if not isinstance(r, dict):
                continue
            pid = int(r.get("playerId") or 0)
            cluster = int(r.get("cluster") or 0)
            if pid > 0 and cluster > 0:
                pools.setdefault(pid, set()).add(cluster)
    my_pid = None
    if pools:
        my_pid = max(pools, key=lambda p: len(pools[p]))
    return pools, my_pid


def _raw_clusters(probe: Path, ledger_dir: Path) -> dict[int, int]:
    """调用 replay_facts_probe 从 raw 解 cluster→side（0=my/1=enemy）。失败返回 {}。"""
    req = json.dumps({"mode": "ledger", "path": str(ledger_dir)})
    try:
        proc = subprocess.run(
            [str(probe)],
            input=req,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired):
        return {}
    if proc.returncode != 0:
        return {}
    try:
        data = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return {}
    out: dict[int, int] = {}
    for row in data.get("clusters") or []:
        if not isinstance(row, dict):
            continue
        cluster = int(row.get("cluster") or 0)
        side = int(row.get("side") if row.get("side") is not None else -1)
        if cluster > 0 and side in (0, 1):
            out[cluster] = side
    return out


def _other_player(players: list[int], owner: int) -> int | None:
    for p in players:
        if p != owner:
            return p
    return None


def _find_player_by_cluster(by_key: dict[tuple[int, int], dict], cluster: int) -> list[int]:
    return [pid for (pid, c) in by_key if c == cluster]


def analyze_ledger(ledger_dir: Path, probe: Path | None = None) -> LedgerReport:
    report = LedgerReport(ledger=ledger_dir.name)
    ndjsons = sorted(ledger_dir.glob("*.ndjson"))
    if not ndjsons:
        report.notes.append("无 ndjson")
        return report
    events = list(_iter_events(ndjsons[0]))
    by_key, players, rows, notes = _load_roster(events)
    report.players = players
    report.roster_rows = rows
    report.notes.extend(notes)
    if not players:
        report.notes.append("roster 无 playerId/cluster（名单帧 缺席？）")
    pools, pool_pid = _load_pools(events)
    raw_side: dict[int, int] = {}
    if probe is not None and (rows == 0 or not players):
        raw_side = _raw_clusters(probe, ledger_dir)
        if raw_side:
            report.notes.append(f"raw cluster→side 补锚 {len(raw_side)} 条")

    for ev in events:
        if ev.get("event_kind") != "faint":
            continue
        payload = ev.get("payload") or {}
        deaths = _json_maybe(payload.get("deaths"))
        if not isinstance(deaths, list):
            report.notes.append(f"seq={ev.get('seq')} deaths 不是数组")
            continue
        for d in deaths:
            if not isinstance(d, dict):
                continue
            dead = int(d.get("deadId", d.get("myId", 0)) or 0)
            killer = int(d.get("killerId", d.get("enemyId", 0)) or 0)
            owner = int(d.get("ownerId") or 0)
            if dead <= 0:
                report.faints.append(FaintCheck(
                    seq=int(ev.get("seq") or 0), round_no=ev.get("round_no"),
                    dead=dead, killer=killer, owner=owner, dead_row=None, killer_row=None,
                    status=UNRESOLVED, detail="deadId 缺失",
                ))
                continue
            dead_row = by_key.get((owner, dead))
            killer_row = by_key.get((owner, killer))
            if dead_row is not None:
                status = PASS
                detail = ""
                if killer_row is not None and killer != dead:
                    status = KILLER_SELF
                    detail = "killer 与 dead 同属 owner（自伤以外的异常）"
            else:
                # owner 不在 roster（PVE role id / 旧账本）⇒ 若 dead 簇唯一归属一名玩家，
                # 以簇唯一性兜底（不猜侧别，只消除 owner 空间差异）。
                owners = sorted(set(_find_player_by_cluster(by_key, dead)))
                if len(owners) == 1:
                    dead_row = by_key.get((owners[0], dead))
                    status = PASS_DERIVED
                    detail = f"owner {owner} 不在 roster；dead 簇唯一归属玩家 {owners[0]}"
                    killer_row = by_key.get((owners[0], killer))
                elif raw_side and pool_pid is not None:
                    # 名单帧 整局缺席的旧账本：用 replay_facts_probe 的 raw cluster→side
                    # （0=my/1=enemy）与 skill_pools 的 myPlayerId 定侧；仍不猜名字。
                    expected = 0 if owner == pool_pid else 1
                    if dead in raw_side:
                        if raw_side[dead] == expected:
                            status = PASS_RAW
                            detail = f"raw side={raw_side[dead]} 与 owner 侧一致（{expected}）"
                        else:
                            status = CROSS_SIDE_RAW
                            detail = f"raw side={raw_side[dead]} ≠ owner 侧 {expected}"
                    else:
                        status = UNRESOLVED
                        detail = f"dead 簇 {dead} 不在 raw cluster 映射（owner {owner}）"
                else:
                    other_owner = [p for p in owners if p != owner]
                    if other_owner:
                        status = CROSS_SIDE
                        detail = f"dead 簇 {dead} 属于另一玩家 {other_owner[0]}，不是 owner {owner}"
                    else:
                        status = UNRESOLVED
                        detail = f"dead 簇 {dead} 不在 roster（owner {owner}）"
            killer_owner = _find_player_by_cluster(by_key, killer) if killer > 0 else []
            if killer > 0 and not killer_owner:
                if status == PASS:
                    status = UNRESOLVED_KILLER
                    detail = "killer 簇不在 roster（不影响 dead 结论）"
            report.faints.append(FaintCheck(
                seq=int(ev.get("seq") or 0), round_no=ev.get("round_no"),
                dead=dead, killer=killer, owner=owner,
                dead_row=_row_brief(dead_row), killer_row=_row_brief(killer_row),
                status=status, detail=detail,
            ))
    return report


def _row_brief(row: dict | None) -> dict | None:
    if not row:
        return None
    return {
        "playerId": row.get("playerId"),
        "cluster": row.get("cluster"),
        "confId": row.get("confId"),
        "formConfId": row.get("formConfId"),
        "hp": row.get("hp"),
        "state": row.get("state"),
    }


def _iter_ledgers(root: Path):
    for p in sorted(root.iterdir()):
        if p.is_dir() and p.name.startswith("ledger_") and any(p.glob("*.ndjson")):
            yield p


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="对局身份回放校验（ADR-453 D9）")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--ledger", type=Path, help="单个 ledger_* 目录")
    src.add_argument("--root", type=Path, help="battle_ledger 根（扫描 ledger_*）")
    ap.add_argument("--json", type=Path, help="输出 JSON 报告")
    ap.add_argument(
        "--probe",
        type=Path,
        help="replay_facts_probe 可执行文件（名单帧 缺席时用 raw cluster→side 补锚）",
    )
    ap.add_argument("--strict", action="store_true", help="出现 FAIL/UNRESOLVED 时 exit 1")
    args = ap.parse_args(argv)

    ledgers = [args.ledger] if args.ledger else list(_iter_ledgers(args.root))
    if args.ledger and not args.ledger.is_dir():
        print(f"ledger 不存在: {args.ledger}", file=sys.stderr)
        return 2
    probe = args.probe if args.probe and args.probe.is_file() else None

    reports = [analyze_ledger(p, probe) for p in ledgers]
    total: dict[str, int] = {}
    for r in reports:
        for k, v in r.counts().items():
            total[k] = total.get(k, 0) + v

    payload = {
        "schema": "identity_replay/v1",
        "ledgers": [r.__dict__ | {"counts": r.counts(), "faints": [f.as_dict() for f in r.faints]}
                    for r in reports],
        "summary": {"ledgers": len(reports), "statusCounts": total},
    }
    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        args.json.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    for r in reports:
        counts = r.counts()
        print(f"{r.ledger}: roster={r.roster_rows} players={r.players} faints={len(r.faints)} {counts}")
        for f in r.faints:
            if f.status not in (PASS, PASS_DERIVED, PASS_RAW):
                print(f"  ! {f.status} seq={f.seq} R{f.round_no} dead={f.dead} "
                      f"killer={f.killer} owner={f.owner} deadRow={f.dead_row} {f.detail}")
    print(f"SUMMARY ledgers={len(reports)} {total}")
    bad = sum(v for k, v in total.items() if k not in (PASS, PASS_DERIVED, PASS_RAW))
    return 1 if args.strict and bad else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
