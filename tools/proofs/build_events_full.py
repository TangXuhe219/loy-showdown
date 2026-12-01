#!/usr/bin/env python3
"""生成 `events_full.jsonl`：**我们自己的**全量协议事件流（ADR-434 · 2026-12-01）。

## 为什么不用协作者的 `battle_events.jsonl`

协作者那份只导七类事件（cast / damage / effect / switch / death / weather / resonance），
**没有 `et=5`（HP 变化行）**——治疗因此在我们分析里整段消失，被误判成「协议不给治疗」
（C26 已推翻）。本脚本用自家 `battle_event_export` bin 从原始帧导出**全量**事件
（cast / damage / hpChange / energyChange / effect / death / revive / skillLink / switch /
skillBar / supply / resonance / other），成为分析层的事件真相源。

## 输出（`docs/proofs/observations/events_full.jsonl`，Git 忽略）

一行一事件：`{session, turn, seq, et, kind, ...}`，按 `(session, turn, seq)` 升序。

## 用法

```
python -I tools/proofs/build_events_full.py             # 全量重生成
python -I tools/proofs/build_events_full.py --check     # 只报已有文件的行数/是否过期
```
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATASET = ROOT / "docs" / "collab" / "damage_dataset_20261130"
OUT = ROOT / "docs" / "proofs" / "observations" / "events_full.jsonl"
PROBE = ROOT / "core" / "target" / "debug" / "battle_event_export.exe"


def find_probe() -> Path:
    for candidate in (PROBE, PROBE.with_suffix(""), ROOT / "core" / "target" / "release" / "battle_event_export.exe"):
        if candidate.is_file():
            return candidate
    raise SystemExit("找不到 battle_event_export（先 cargo build -p boundary-common --bin battle_event_export）")


def corpus_dir(source: str) -> Path | None:
    for candidate in (ROOT / "_tmp_corpus" / source, ROOT / "_tmp_corpus" / "android_battles" / source):
        if (candidate / "frames.jsonl").is_file():
            return candidate
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description="生成全量协议事件流")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    session_map = json.loads((DATASET / "_gen" / "session_map.json").read_text(encoding="utf-8"))
    if args.check:
        if not OUT.is_file():
            print(f"缺 {OUT}（先跑本脚本）", file=sys.stderr)
            return 1
        count = sum(1 for line in OUT.read_text(encoding="utf-8").splitlines() if line.strip())
        print(f"{OUT.name}: {count} 行（{len(session_map)} 局映射）")
        return 0

    probe = find_probe()
    total = 0
    missing = []
    with OUT.open("w", encoding="utf-8", newline="\n") as handle:
        for source, session in sorted(session_map.items(), key=lambda kv: kv[1]):
            directory = corpus_dir(source)
            if directory is None:
                missing.append(session)
                continue
            proc = subprocess.run(
                [str(probe)],
                input=json.dumps({"path": str(directory), "session": session}).encode("utf-8"),
                capture_output=True,
                timeout=300,
                check=False,
            )
            if proc.returncode != 0:
                print(f"{session}: rc={proc.returncode} {proc.stderr.decode('utf-8', 'replace')[:200]}", file=sys.stderr)
                missing.append(session)
                continue
            for line in proc.stdout.decode("utf-8").splitlines():
                if line.strip():
                    handle.write(line + "\n")
                    total += 1
    print(f"写出 {OUT.relative_to(ROOT)}: {total} 事件 / {len(session_map) - len(missing)} 局"
          + (f"（缺帧 {missing}）" if missing else ""))
    kinds: dict[str, int] = {}
    for line in OUT.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        kind = json.loads(line).get("kind")
        kinds[kind] = kinds.get(kind, 0) + 1
    print("事件族分布：", dict(sorted(kinds.items(), key=lambda kv: -kv[1])))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
