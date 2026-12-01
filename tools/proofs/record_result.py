#!/usr/bin/env python3
"""证明账本写入闸（ADR-434 · 2026-12-01 用户要求「探针近似被当成引擎行为」不再犯）。

## 这是什么

`docs/proofs/results.jsonl` 是结论的唯一落点。本工具是**唯一**允许追加 disproved/proved
的入口，并在写入前机械检查三件事：

1. **证据来源必须是协议观测**（`evidence_protocol`），不能是「探针日志说 12 段」。
   探针输出只能作为 `evidence_engine` 附带，且必须同时给出该回合的 `comparable` 快照；
2. **disproved 必须附带 `comparable_ok_turns`（≥1 个 comparable=true 的回合编号）**，
   或者显式声明 `verdict_basis = "protocol_only"`（纯协议内矛盾，如 PF-005 两种 tick 顺序）；
3. **`observed_shape_inferred` 字段必须显式回答**：结论是否由「观测形状/数字巧合」推出？
   是 ⇒ 拒绝写入（星陨/悲悯/回旋风暴三次误判的共同形态）。

## 用法

```
python -I tools/proofs/record_result.py --payload payload.json
```

payload 是一条 results.jsonl 记录 + 上述闸字段。退出码 0 = 已追加；2 = 被闸拦下。
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LEDGER = ROOT / "docs" / "proofs" / "results.jsonl"

ALLOWED_STATUS = {"proved", "disproved", "inconclusive"}
VERDICT_STATUSES = {"proved", "disproved"}


def fail(msg: str) -> int:
    print(f"[ledger-gate] 拒绝：{msg}", file=sys.stderr)
    return 2


def main() -> int:
    parser = argparse.ArgumentParser(description="证明账本写入闸")
    parser.add_argument("--payload", required=True)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    payload = json.loads(Path(args.payload).read_text(encoding="utf-8"))
    for key in ("proof_id", "session", "status", "evidence_protocol", "observed_shape_inferred"):
        if key not in payload:
            return fail(f"缺必填字段 {key}")
    status = payload["status"]
    if status not in ALLOWED_STATUS:
        return fail(f"status 非法 {status}")
    if payload["observed_shape_inferred"] is not False:
        return fail(
            "observed_shape_inferred 必须显式为 false——结论若由观测形状/数字巧合推出，不得入账"
        )
    if not payload["evidence_protocol"]:
        return fail("evidence_protocol 为空：结论必须锚到协议观测")

    if status in VERDICT_STATUSES:
        basis = payload.get("verdict_basis")
        if basis not in ("comparable_engine_turns", "protocol_only"):
            return fail("verdict_basis 必须是 comparable_engine_turns 或 protocol_only")
        if basis == "comparable_engine_turns":
            turns = payload.get("comparable_ok_turns") or []
            if not turns:
                return fail(
                    "verdict_basis=comparable_engine_turns 但 comparable_ok_turns 为空："
                    "探针在不可比回合的输出没有判定资格（探针近似 ≠ 引擎行为）"
                )
            if "evidence_engine" not in payload:
                return fail("引擎侧判定必须附 evidence_engine（探针输出 + comparable 快照）")
        if basis == "protocol_only" and payload.get("evidence_engine"):
            return fail("protocol_only 判定不应附探针引擎证据")

    record = dict(payload)
    record.setdefault("ts", dt.datetime.now(dt.timezone.utc).isoformat())
    line = json.dumps(record, ensure_ascii=False)
    if args.dry_run:
        print("[ledger-gate] 通过（dry-run）：", line[:200])
        return 0
    with LEDGER.open("a", encoding="utf-8", newline="\n") as handle:
        handle.write(line + "\n")
    print(f"[ledger-gate] 已追加 {record['proof_id']} {status}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
