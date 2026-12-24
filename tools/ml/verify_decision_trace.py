#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""decision_trace/v1 校验器（B 轨 · ADR-530 / ADR-531）。

实际实现效果
------------
- 读取 JSONL（builder 产物或后续桌面异步 trace），逐行按 `decision_trace_schema.validate_trace_row` 校验：
  schema/版本、必填字段、枚举、三方臂缺失 nullReason、合法动作非空、隐藏真值键扫描、
  `truth_*` 拒绝、`pseudonymous_export` 模式 PII 键检查；
- 输出 JSON 摘要（行数 / 错误数 / 前若干错误）；全部通过 exit 0，否则 exit 1。

用法：
    python tools/ml/verify_decision_trace.py --selftest
    python tools/ml/verify_decision_trace.py --input <jsonl> --mode raw_local
    python tools/ml/verify_decision_trace.py --input <jsonl> --mode pseudonymous_export

纯只读 + 标准库；不联网、不写业务数据。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from decision_trace_schema import REDACTION_STATES, SCHEMA, validate_trace_row  # noqa: E402


def verify_file(path: Path, mode: str) -> dict[str, Any]:
    rows = 0
    bad_lines = 0
    error_rows: list[dict[str, Any]] = []
    with path.open(encoding="utf-8") as f:
        for line_no, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            rows += 1
            try:
                row = json.loads(line)
            except Exception as e:
                bad_lines += 1
                if len(error_rows) < 10:
                    error_rows.append({"line": line_no, "errors": [f"invalid json: {e}"]})
                continue
            errs = validate_trace_row(row, mode=mode)
            if errs and len(error_rows) < 10:
                error_rows.append(
                    {
                        "line": line_no,
                        "traceId": row.get("traceId") if isinstance(row, dict) else None,
                        "errors": errs,
                    }
                )
    return {
        "schema": SCHEMA,
        "mode": mode,
        "rows": rows,
        "badLines": bad_lines,
        "invalidRows": len(error_rows),
        "sampleErrors": error_rows[:10],
        "ok": rows > 0 and bad_lines == 0 and not error_rows,
    }


def _minimal_valid_row() -> dict[str, Any]:
    return {
        "schema": SCHEMA,
        "traceId": "t1",
        "sessionId": "s1",
        "gameId": None,
        "battleUid": None,
        "decisionKind": "action_selection",
        "turn": 1,
        "decisionSeq": None,
        "stateFingerprint": "fp",
        "identityFingerprint": None,
        "capturedAt": "prev_tick",
        "platform": None,
        "appVersion": None,
        "engineRuleHash": "hash",
        "compiledSource": None,
        "rulesHash": None,
        "dbHash": None,
        "priorRef": None,
        "priorVersion": None,
        "sourceClass": "real_interaction",
        "redactionState": "raw_local",
        "consent": {
            "privacyPolicy": None,
            "traceLocal": True,
            "traceUploadOptin": False,
            "consentVersion": "local-pilot-v1",
        },
        "observed": {
            "featuresRef": None,
            "featuresSha256": None,
            "featuresDim": None,
            "encoderVersion": None,
            "legalActions": [
                {
                    "actionId": "use_skill:0",
                    "slot": 0,
                    "label": "skill",
                    "energyCost": 1,
                    "affordable": True,
                    "isForcedSwitch": False,
                }
            ],
            "beliefSummary": None,
            "visibleHistoryDigest": None,
        },
        "human": {
            "chosen": {"actionId": "use_skill:0", "slot": 0, "label": "skill"},
            "inLegal": True,
            "decisionLatencyMs": None,
        },
        "localModel": {"present": False, "nullReason": "no_advice_at_decision"},
        "llm": {"present": False, "nullReason": "not_requested"},
        "adviceExposure": "none",
        "adviceShown": None,
        "adviceSurface": None,
        "adviceFollowed": None,
        "followedWhich": None,
        "outcome": {"result": "unknown", "resultCode": None, "value": None, "totalTurns": None},
        "teamContext": {"myTeamHash": None, "myArchetypeTags": [], "opponentArchetypeTags": []},
        "rankTier": None,
    }


def selftest() -> int:
    import tempfile

    row = _minimal_valid_row()
    if validate_trace_row(row, mode="raw_local"):
        print("selftest: minimal row should be valid", validate_trace_row(row), file=sys.stderr)
        return 1
    # 1) hidden truth scan
    bad = dict(row)
    bad["observed"] = dict(row["observed"], hidden_iv="31")
    if not any("hidden_iv" in e for e in validate_trace_row(bad, mode="raw_local")):
        print("selftest: hidden_iv not caught", file=sys.stderr)
        return 1
    # 2) truth_* key rejected
    bad = dict(row)
    bad["truth_nature"] = "adamant"
    if not any("truth_" in e for e in validate_trace_row(bad, mode="raw_local")):
        print("selftest: truth_* not caught", file=sys.stderr)
        return 1
    # 3) missing nullReason
    bad = dict(row)
    bad["llm"] = {"present": False}
    if not any("nullReason" in e for e in validate_trace_row(bad, mode="raw_local")):
        print("selftest: missing nullReason not caught", file=sys.stderr)
        return 1
    # 4) pseudonymous export PII key scan
    bad = dict(row)
    bad["redactionState"] = "pseudonymous_export"
    bad["playerId"] = "12345"
    errs = validate_trace_row(bad, mode="pseudonymous_export")
    if not any("PII" in e or "playerId" in e or "forbidden key" in e for e in errs):
        print("selftest: pseudonymous PII not caught", errs, file=sys.stderr)
        return 1
    # 5) file roundtrip
    with tempfile.TemporaryDirectory(prefix="verify_trace_selftest_") as td:
        p = Path(td) / "trace.jsonl"
        p.write_text(json.dumps(row, ensure_ascii=False) + "\n", encoding="utf-8")
        out = verify_file(p, "raw_local")
        if not out["ok"]:
            print("selftest: roundtrip failed", out, file=sys.stderr)
            return 1
    print("verify_decision_trace selftest PASS")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default="")
    ap.add_argument("--mode", choices=list(REDACTION_STATES), default="raw_local")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    if args.selftest:
        return selftest()
    if not args.input:
        print("缺 --input", file=sys.stderr)
        return 2
    p = Path(args.input)
    if not p.is_file():
        print(f"文件不存在：{p}", file=sys.stderr)
        return 2
    out = verify_file(p, args.mode)
    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 0 if out["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
