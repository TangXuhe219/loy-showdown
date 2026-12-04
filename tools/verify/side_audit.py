#!/usr/bin/env python3
"""每局侧别审计回放（ADR-454 D9）。

只读 battle_ledger：校验
  1. `identity` 记录：`my_player_id`（若有）必须落在本局 `sides` 两组之内，且带 `side_source`；
  2. `battle_roster.rows`（真值侧别化行）：每行 `side` ∈ {my, enemy, null}；
     与 `roster` 的 `playerId` 按 cluster join 后，`side` 必须与 `playerId == my` 一致；
  3. 同一侧同一槽不得出现两行（槽锚唯一）；
  4. 旧账本无 rows/identity ⇒ SKIP（不猜、不算通过）。

用法：
  python -I tools/verify/side_audit.py --ledger <ledger_* 目录>
  python -I tools/verify/side_audit.py --root <battle_ledger 根> [--json out.json]
  python -I tools/verify/side_audit.py --ledger <dir> --strict   # 有 FAIL 时 exit 1
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass, field
from pathlib import Path

PASS = "PASS"
PASS_NO_IDENTITY = "PASS_NO_IDENTITY"  # 旧账本无 identity，但 rows 内部自洽
SKIP_NO_ROWS = "SKIP_NO_ROWS"
FAIL_SIDE_MISMATCH = "FAIL_SIDE_MISMATCH"
FAIL_IDENTITY_NOT_IN_SIDES = "FAIL_IDENTITY_NOT_IN_SIDES"
FAIL_BAD_SIDE = "FAIL_BAD_SIDE"
FAIL_DUP_SLOT = "FAIL_DUP_SLOT"
FAIL_NO_SIDE_SOURCE = "FAIL_NO_SIDE_SOURCE"


@dataclass
class LedgerAudit:
    ledger: str
    status: str = PASS
    identity_present: bool = False
    my_player_id: int | None = None
    side_source: str | None = None
    sides: list[int] = field(default_factory=list)
    rows: int = 0
    rows_with_side: int = 0
    rows_with_slot: int = 0
    same_name: int = 0
    problems: list[str] = field(default_factory=list)

    def fail(self, code: str, msg: str) -> None:
        if not self.status.startswith("FAIL"):
            # SKIP 可被 FAIL 覆盖（有 rows 却坏）。
            self.status = code
        self.problems.append(f"{code}: {msg}")

    def as_dict(self) -> dict:
        return {
            "ledger": self.ledger,
            "status": self.status,
            "identityPresent": self.identity_present,
            "myPlayerId": self.my_player_id,
            "sideSource": self.side_source,
            "sides": self.sides,
            "rows": self.rows,
            "rowsWithSide": self.rows_with_side,
            "rowsWithSlot": self.rows_with_slot,
            "sameName": self.same_name,
            "problems": self.problems[:20],
        }


def _load_ndjson(path: Path) -> list[dict]:
    out: list[dict] = []
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    out.append(json.loads(line))
                except json.JSONDecodeError:
                    continue
    except OSError:
        pass
    return out


def _as_int(v) -> int | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, str) and v.isdigit():
        return int(v)
    return None


def audit_ledger(ledger_dir: Path) -> LedgerAudit:
    audit = LedgerAudit(ledger=ledger_dir.name)
    ndjson = next(iter(sorted(ledger_dir.glob("*.ndjson"))), None)
    if ndjson is None:
        return audit
    records = _load_ndjson(ndjson)

    identity = next((r for r in records if r.get("kind") == "identity"), None)
    if identity:
        audit.identity_present = True
        audit.my_player_id = _as_int(identity.get("my_player_id", identity.get("myPlayerId")))
        audit.side_source = identity.get("side_source") or identity.get("sideSource")
        sides = identity.get("sides")
        if isinstance(sides, list):
            audit.sides = [x for x in (_as_int(v) for v in sides) if x is not None]
        if audit.my_player_id is not None:
            if audit.my_player_id not in audit.sides:
                audit.fail(
                    FAIL_IDENTITY_NOT_IN_SIDES,
                    f"myPlayerId={audit.my_player_id} 不在 sides={audit.sides}",
                )
            if not audit.side_source:
                audit.fail(FAIL_NO_SIDE_SOURCE, "identity 有 myPlayerId 但 sideSource 为空")

    roster_event = None
    for r in records:
        if r.get("kind") == "event" and r.get("event_kind") == "battle_roster":
            roster_event = r
    if not roster_event:
        audit.status = SKIP_NO_ROWS
        return audit

    payload = roster_event.get("payload") or {}
    rows = payload.get("rows")
    if not isinstance(rows, list) or not rows:
        audit.status = SKIP_NO_ROWS
        return audit

    # roster（名单帧原值）→ cluster 视图，仅用于 join playerId。
    roster_raw = payload.get("roster")
    roster_rows: list[dict] = []
    if isinstance(roster_raw, str):
        try:
            parsed = json.loads(roster_raw)
            if isinstance(parsed, list):
                roster_rows = [x for x in parsed if isinstance(x, dict)]
        except json.JSONDecodeError:
            roster_rows = []
    by_cluster = {}
    for rr in roster_rows:
        c = _as_int(rr.get("cluster"))
        if c is not None:
            by_cluster[c] = rr

    seen_slots: set[tuple[str, int]] = set()
    player_sides: dict[int, set[str]] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        audit.rows += 1
        side = row.get("side")
        if side not in (None, "my", "enemy"):
            audit.fail(FAIL_BAD_SIDE, f"side={side!r} name={row.get('name')!r}")
            continue
        if side is None:
            continue
        audit.rows_with_side += 1
        if not (row.get("sideSource") or row.get("side_source")):
            audit.fail(
                FAIL_NO_SIDE_SOURCE,
                f"行 side={side} name={row.get('name')!r} 缺 sideSource",
            )
        slot = _as_int(row.get("slot"))
        if slot is not None and 0 <= slot < 6:
            audit.rows_with_slot += 1
            key = (side, slot)
            if key in seen_slots:
                audit.fail(FAIL_DUP_SLOT, f"同侧同槽重复 side={side} slot={slot}")
            seen_slots.add(key)
        cluster = _as_int(row.get("cluster"))
        if cluster is None or cluster not in by_cluster:
            continue
        pid = _as_int(by_cluster[cluster].get("playerId"))
        if pid is None or pid == 0:
            continue
        player_sides.setdefault(pid, set()).add(side)
        if audit.my_player_id is not None:
            expected = "my" if pid == audit.my_player_id else "enemy"
            if side != expected:
                audit.fail(
                    FAIL_SIDE_MISMATCH,
                    f"cluster={cluster} name={row.get('name')!r} side={side} "
                    f"playerId={pid} 期望={expected}",
                )

    for pid, sides in player_sides.items():
        if len(sides) > 1:
            audit.fail(
                FAIL_SIDE_MISMATCH,
                f"playerId={pid} 同一局同时出现在 {'/'.join(sorted(sides))} 两侧",
            )

    if audit.my_player_id is None and not audit.problems:
        audit.status = PASS_NO_IDENTITY
    return audit


def _selftest() -> int:
    """合成账本自测：PASS / 侧别翻转 FAIL / 旧账本 SKIP 三态（不依赖实机数据）。"""
    import tempfile

    root = Path(tempfile.mkdtemp(prefix="side_audit_selftest_"))
    identity = {
        "kind": "identity",
        "my_player_id": 604,
        "side_source": "explicit_1316",
        "participating": True,
        "sides": [604, 336],
    }
    roster = json.dumps([{"cluster": 401, "playerId": 604}, {"cluster": 1, "playerId": 336}])
    good = [
        {"name": "A", "cluster": 401, "entity": 11, "side": "my", "sideSource": "init", "slot": 0},
        {"name": "B", "cluster": 1, "entity": 21, "side": "enemy", "sideSource": "init", "slot": 0},
    ]
    cases = {
        "ledger_pass": [identity, {"kind": "event", "event_kind": "battle_roster",
                                   "payload": {"rows": good, "roster": roster}}],
        "ledger_flip": [identity, {"kind": "event", "event_kind": "battle_roster",
                                   "payload": {"rows": [dict(good[0], side="enemy"), good[1]],
                                               "roster": roster}}],
        "ledger_old": [{"kind": "event", "event_kind": "battle_roster", "payload": {"roster": roster}}],
    }
    audits = {}
    for name, recs in cases.items():
        d = root / name
        d.mkdir()
        (d / "l.ndjson").write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in recs), encoding="utf-8"
        )
        audits[name] = audit_ledger(d)
    ok = (
        audits["ledger_pass"].status == PASS
        and audits["ledger_flip"].status == FAIL_SIDE_MISMATCH
        and audits["ledger_old"].status == SKIP_NO_ROWS
    )
    print(
        "[side-audit] selftest "
        + ("PASS" if ok else "FAIL")
        + f"：pass={audits['ledger_pass'].status}"
        + f" flip={audits['ledger_flip'].status}"
        + f" old={audits['ledger_old'].status}"
    )
    return 0 if ok else 1


def main() -> int:
    # Windows 控制台默认 GBK：统一 UTF-8，防中文名/JSON 输出被截断（machine_checks 按 UTF-8 读）。
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--selftest", action="store_true", help="合成账本自测（不读实机数据）")
    src = ap.add_mutually_exclusive_group(required=False)
    src.add_argument("--ledger", type=Path, help="单个 ledger_* 目录")
    src.add_argument("--root", type=Path, help="battle_ledger 根目录（逐个子目录）")
    ap.add_argument("--strict", action="store_true", help="有 FAIL 时 exit 1")
    ap.add_argument("--json", type=Path, help="输出 JSON 报告")
    args = ap.parse_args()

    if args.selftest:
        return _selftest()
    if not args.ledger and not args.root:
        ap.error("--ledger/--root/--selftest 至少给一个")

    ledgers = [args.ledger] if args.ledger else sorted(
        p for p in args.root.iterdir() if p.is_dir() and p.name.startswith("ledger_")
    )
    audits = [audit_ledger(p) for p in ledgers]
    counts: dict[str, int] = {}
    for a in audits:
        counts[a.status] = counts.get(a.status, 0) + 1

    for a in audits:
        if a.status.startswith("FAIL"):
            print(f"[side-audit] {a.ledger} {a.status}")
            for p in a.problems[:6]:
                print(f"  - {p}")
    print(f"[side-audit] 账本 {len(audits)} 局：" + " ".join(f"{k}={v}" for k, v in sorted(counts.items())))

    if args.json:
        args.json.write_text(
            json.dumps(
                {"schema": "side_audit/v1", "counts": counts, "ledgers": [a.as_dict() for a in audits]},
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
    fails = sum(v for k, v in counts.items() if k.startswith("FAIL"))
    return 1 if args.strict and fails else 0


if __name__ == "__main__":
    sys.exit(main())
