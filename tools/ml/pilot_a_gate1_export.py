# -*- coding: utf-8 -*-
"""Pilot A Gate 1 样本导出：v0 全事件 + v1 动态态补事件（只读离线）。

为什么需要：
- Gate 0 的 battle_event_export 已补 weather / effect category / skillState / buffSnapshot /
  energyInit；但单视角（v0）对侧（side_b） 的 creature 动态技能在部分回合不下发
  （例如 1013794783606352961 turn1 只有 my 侧 skillState），需用另一视角 v1 的
  `skillState` / `buffSnapshot` / `weather` 补状态；v1 是观察者 B 视角，cluster_id 为
  全局簇号（401..406），与 v0 同空间，可直接按 turn 起始状态合并。
- 只合并状态类事件（skillState / buffSnapshot / weather），不合并 v1 的 effect/damage/cast
  以免重复或错序；补充事件保持原 turn/seq 并带 `dualViewSupplement=true`，由探针按
  「同回合状态类优先」排序。

用法（默认 prereg 60 局抽样）：
    python tools/ml/pilot_a_gate1_export.py \
      --out-events D:/VscodeWorkspace/_loy_teardown/_gate1_sample_events.jsonl
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
POOL = Path("D:/VscodeWorkspace/_loy_teardown/battle_pool_v1_rawlinked/events.jsonl")
RAW_INDEX = ROOT / "docs/data/raw_evidence_index_744.json"
EXPORTER = ROOT / "core/target/debug/battle_event_export"
if not EXPORTER.exists():
    EXPORTER = ROOT / "core/target/debug/battle_event_export.exe"
DEFAULT_OUT = Path("D:/VscodeWorkspace/_loy_teardown/_gate1_sample_events.jsonl")
SEED = 20261226
ANOMALY_N = 30
REGULAR_N = 30
DYN_KINDS = {"skillState", "buffSnapshot", "weather"}


def select_sample(pool: Path) -> tuple[list[str], list[str]]:
    anomaly: set[str] = set()
    regular: set[str] = set()
    for line in pool.open(encoding="utf-8"):
        x = json.loads(line)
        if x.get("event_kind") != "damage":
            continue
        b = x["battle_key"]
        f = x.get("fields") or {}
        if f.get("skill") in (0, None, "0") or f.get("actorSlot") == f.get("target"):
            anomaly.add(b)
        else:
            regular.add(b)
    regular -= anomaly
    rng = random.Random(SEED)
    a = sorted(rng.sample(sorted(anomaly), min(ANOMALY_N, len(anomaly))))
    r = sorted(rng.sample(sorted(regular), min(REGULAR_N, len(regular))))
    return a, r


def export_view(path: Path, battle_key: str, skill_meta: Path | None) -> list[dict]:
    payload = {"path": str(path), "session": battle_key}
    if skill_meta and skill_meta.exists():
        payload["skill_meta"] = str(skill_meta)
    proc = subprocess.run(
        [str(EXPORTER)], input=json.dumps(payload).encode("utf-8"),
        capture_output=True, check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"export failed {battle_key}: rc={proc.returncode} {proc.stderr.decode('utf-8', 'replace')[:200]}"
        )
    return [json.loads(l) for l in proc.stdout.decode("utf-8", "replace").splitlines() if l.strip()]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-events", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--pool", type=Path, default=POOL)
    ap.add_argument("--raw-index", type=Path, default=RAW_INDEX)
    ap.add_argument("--skill-meta", type=Path, default=None)
    ap.add_argument("--all", action="store_true", help="导出全部 744 局（默认仅 prereg 60 局）")
    args = ap.parse_args()

    idx = json.loads(args.raw_index.read_text(encoding="utf-8"))
    game_index = idx["game_index"]
    raw_root = Path(idx["raw_root"])

    if args.all:
        battles = sorted(game_index)
    else:
        a, r = select_sample(args.pool)
        battles = a + r

    args.out_events.parent.mkdir(parents=True, exist_ok=True)
    n_games = 0
    n_v0 = 0
    n_v1_dyn = 0
    missing = []
    with args.out_events.open("w", encoding="utf-8", newline="\n") as w:
        for b in battles:
            ent = game_index.get(b)
            if not ent:
                missing.append(b)
                continue
            views = {}
            for e in ent.get("entries", []):
                views[str(e.get("view"))] = e
            v0 = views.get("0")
            v1 = views.get("1")
            if not v0:
                missing.append(b)
                continue
            got = 0
            rows0 = export_view(raw_root / v0["path"], b, args.skill_meta)
            n_games += 1
            for x in rows0:
                w.write(json.dumps(x, ensure_ascii=False, separators=(",", ":")) + "\n")
                n_v0 += 1
                got += 1
            if v1:
                for x in export_view(raw_root / v1["path"], b, args.skill_meta):
                    if x.get("kind") in DYN_KINDS:
                        x["dualViewSupplement"] = True
                        x["view"] = "1"
                        w.write(json.dumps(x, ensure_ascii=False, separators=(",", ":")) + "\n")
                        n_v1_dyn += 1
                        got += 1
            if got == 0:
                missing.append(b)

    sha = hashlib.sha256(args.out_events.read_bytes()).hexdigest()
    summary = {
        "schema": "pilot_a_gate1_export/v1",
        "out_events": str(args.out_events),
        "battles": len(battles),
        "exported_games": n_games,
        "missing": missing,
        "v0_rows": n_v0,
        "v1_dynamic_supplement_rows": n_v1_dyn,
        "sha256": sha,
        "bytes": args.out_events.stat().st_size,
        "note": "v1 仅补 skillState/buffSnapshot/weather；v0 全事件；不覆盖 battle_pool/v1 旧 L1。",
    }
    summary_path = args.out_events.with_suffix(".summary.json")
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
