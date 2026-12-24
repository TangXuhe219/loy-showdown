#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""服务端/NAS 决策数据上传归档 → decision_samples.jsonl + overlays（B 轨数据回流 · 2026-12-25）。

输入：`/app/data/decision_traces`（或 NAS 导出的 `decision_traces_*.tar.gz` 解包目录）下
按账号/批次保存的 `*.jsonl`（每行 = `realtime_decision_sample/v1` 或
`decision_trace_overlay/v1`；也兼容一行 `{schema:"decision_trace_upload/v1",rows:[...]}`）。

输出（`--out-dir`）：
- `decision_samples.jsonl`：样本行（sample + settle），按内容 sha256 去重、确定性排序；
- `decision_trace_overlays.jsonl`：LLM 侧车行（去重、确定性排序）；
- `manifest.json`：文件数 / 读取行 / 去重数 / 跳过数 / 按 schema 计数。
随后可直接喂给 `tools/ml/build_decision_trace_v1.py --input <samples> --overlay <overlays>`。

注意：晚到的 overlay 以新批次追加 → 本工具按内容去重合并到同一输出；不伪造、不改写原字段。
用法：
    python tools/ml/export_decision_traces.py --selftest
    python tools/ml/export_decision_traces.py --input <dir_or_file> --out-dir <dir>
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import tempfile
from pathlib import Path
from typing import Any

SAMPLE_SCHEMA = "realtime_decision_sample/v1"
OVERLAY_SCHEMA = "decision_trace_overlay/v1"
UPLOAD_SCHEMA = "decision_trace_upload/v1"


def _canonical_hash(row: dict[str, Any]) -> str:
    raw = json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _iter_jsonl_files(inputs: list[Path]) -> list[Path]:
    files: list[Path] = []
    for p in inputs:
        if p.is_file():
            files.append(p)
        elif p.is_dir():
            for f in sorted(p.rglob("*.jsonl")):
                files.append(f)
    return files


def export_decision_traces(
    inputs: list[Path], out_dir: Path
) -> dict[str, Any]:
    samples: dict[str, dict[str, Any]] = {}
    overlays: dict[str, dict[str, Any]] = {}
    counts = {
        "files": 0,
        "lines_read": 0,
        "invalid_lines": 0,
        "skipped_rows": 0,
        "duplicate_rows": 0,
        "samples_unique": 0,
        "overlays_unique": 0,
    }
    for fp in _iter_jsonl_files(inputs):
        counts["files"] += 1
        try:
            lines = fp.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for line in lines:
            line = line.strip()
            if not line:
                continue
            counts["lines_read"] += 1
            try:
                obj = json.loads(line)
            except Exception:
                counts["invalid_lines"] += 1
                continue
            rows: list[Any]
            if isinstance(obj, dict) and obj.get("schema") == UPLOAD_SCHEMA and isinstance(obj.get("rows"), list):
                rows = obj["rows"]
            else:
                rows = [obj]
            for row in rows:
                if not isinstance(row, dict):
                    counts["skipped_rows"] += 1
                    continue
                schema = row.get("schema")
                sid = row.get("sessionId")
                if not isinstance(sid, str) or not sid.strip():
                    counts["skipped_rows"] += 1
                    continue
                if schema == SAMPLE_SCHEMA:
                    target = samples
                elif schema == OVERLAY_SCHEMA:
                    target = overlays
                else:
                    counts["skipped_rows"] += 1
                    continue
                h = _canonical_hash(row)
                if h in target:
                    counts["duplicate_rows"] += 1
                    continue
                target[h] = row

    def sort_key(row: dict[str, Any]) -> tuple[Any, ...]:
        sid = str(row.get("sessionId") or "")
        turn = int(row.get("turn")) if isinstance(row.get("turn"), int) else -1
        t = row.get("tWallUs") if isinstance(row.get("tWallUs"), (int, float)) else row.get("ts", 0)
        typ = str(row.get("type") or "")
        return (sid, turn, float(t or 0), typ, _canonical_hash(row))

    sample_rows = sorted(samples.values(), key=sort_key)
    overlay_rows = sorted(overlays.values(), key=sort_key)
    counts["samples_unique"] = len(sample_rows)
    counts["overlays_unique"] = len(overlay_rows)

    out_dir.mkdir(parents=True, exist_ok=True)
    sp = out_dir / "decision_samples.jsonl"
    op = out_dir / "decision_trace_overlays.jsonl"
    sp.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in sample_rows) + ("\n" if sample_rows else ""), encoding="utf-8")
    op.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in overlay_rows) + ("\n" if overlay_rows else ""), encoding="utf-8")
    manifest = {
        "schema": "decision_trace_export/v1",
        "inputs": [str(p) for p in inputs],
        "counts": counts,
        "samples_sha256": hashlib.sha256(sp.read_bytes()).hexdigest(),
        "overlays_sha256": hashlib.sha256(op.read_bytes()).hexdigest(),
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return manifest


def selftest() -> None:
    with tempfile.TemporaryDirectory(prefix="export_decision_traces_") as td:
        root = Path(td)
        inp = root / "in"
        (inp / "acct1").mkdir(parents=True)
        s1 = {"schema": SAMPLE_SCHEMA, "type": "sample", "sessionId": "sess_1", "turn": 1, "tWallUs": 10}
        s2 = {"schema": SAMPLE_SCHEMA, "type": "settle", "sessionId": "sess_1", "resultCode": 10, "result": "win", "value": 1, "tWallMs": 20}
        o1 = {"schema": OVERLAY_SCHEMA, "sessionId": "display-2", "turn": 1, "stateFingerprint": "fp1", "ts": 11}
        # 批次1：s1 + 一条坏行 + 重复 s1
        (inp / "acct1" / "batch1.jsonl").write_text(
            "\n".join([json.dumps(s1), "{bad json", json.dumps(s1)]) + "\n", encoding="utf-8"
        )
        # 批次2（晚到）：s2 + overlay（二者内容不同 hash）
        (inp / "acct1" / "batch2.jsonl").write_text(
            "\n".join([json.dumps(s2), json.dumps(o1)]) + "\n", encoding="utf-8"
        )
        out = root / "out"
        m = export_decision_traces([inp], out)
        c = m["counts"]
        assert c["files"] == 2, c
        assert c["invalid_lines"] == 1, c
        assert c["duplicate_rows"] == 1, c
        assert c["samples_unique"] == 2 and c["overlays_unique"] == 1, c
        assert (out / "decision_samples.jsonl").read_text(encoding="utf-8").strip().count("\n") == 1
        rows = [json.loads(x) for x in (out / "decision_trace_overlays.jsonl").read_text(encoding="utf-8").splitlines() if x.strip()]
        assert rows[0]["stateFingerprint"] == "fp1"
        # 重复导出确定性
        out2 = root / "out2"
        m2 = export_decision_traces([inp], out2)
        assert (out / "decision_samples.jsonl").read_bytes() == (out2 / "decision_samples.jsonl").read_bytes()
        assert m["counts"] == m2["counts"]
    print("export_decision_traces selftest PASS")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="服务端/NAS 决策上传归档 → build_decision_trace_v1 输入")
    ap.add_argument("--input", action="append", default=[], help="上传归档目录或 JSONL 文件（可多次）")
    ap.add_argument("--out-dir", default="tools/ml/training_data/decision_trace_import")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args(argv)
    if args.selftest:
        selftest()
        return 0
    if not args.input:
        print("[error] 缺少 --input", file=sys.stderr)
        return 2
    inputs = [Path(p) for p in args.input]
    if not any(p.exists() for p in inputs):
        print("[error] 输入不存在", file=sys.stderr)
        return 2
    m = export_decision_traces(inputs, Path(args.out_dir))
    print(f"[export] {json.dumps(m['counts'], ensure_ascii=False)}")
    return 0 if m["counts"]["samples_unique"] > 0 or m["counts"]["overlays_unique"] > 0 else 3


if __name__ == "__main__":
    raise SystemExit(main())
