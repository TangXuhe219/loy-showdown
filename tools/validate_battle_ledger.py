#!/usr/bin/env python3
"""battle_ledger/v1 NDJSON 校验器（契约：docs/设计_战斗账本与分歧台账契约_v1.md）。

做两层校验：
1. 逐行 JSON Schema（docs/data/battle_ledger_v1.schema.json）；
2. 账本级一致性：
   - 首行必须是 header 且 seq=0；
   - ledger_id 全文件一致；
   - seq 严格递增（不要求连续；缺口给 warning，崩溃恢复可接受）；
   - raw_ref.raw_id 必须能落到同文件 raw 记录（缺失给 warning，允许外部归档）；
   - advice.state_seq → snapshot；advice_outcome.advice_seq → advice；
   - correction.target_seq / divergence.repro_ref.seq_from..seq_to → 已存在的 seq；
   - battle_id 若出现多次，必须一致（晚到回填允许，但不允许两个不同 id）。

用法：
    python tools/validate_battle_ledger.py docs/data/battle_ledger_v1.example.ndjson
    python tools/validate_battle_ledger.py <ledger.ndjson> --schema <schema.json>

退出码：0=通过（可有 warning）；1=存在 error；2=输入/schema 错误。
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

try:
    import jsonschema
except ImportError:  # pragma: no cover - 环境缺依赖时显式失败，不静默跳过
    print("需要 jsonschema：pip install jsonschema", file=sys.stderr)
    sys.exit(2)

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SCHEMA = REPO_ROOT / "docs" / "data" / "battle_ledger_v1.schema.json"


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="校验 battle_ledger/v1 NDJSON")
    ap.add_argument("ledger", type=Path, help="账本 NDJSON 路径")
    ap.add_argument("--schema", type=Path, default=DEFAULT_SCHEMA, help="JSON Schema 路径")
    ap.add_argument("--strict-refs", action="store_true",
                    help="把引用缺口从 warning 升级为 error（CI 金标准语料建议开启）")
    ap.add_argument("--audit", action="store_true",
                    help="输出训练可用性审计（A/B/C 分级、raw/事件/结算/引用完整性）")
    ap.add_argument("--require-training-ready", action="store_true",
                    help="审计不达 A 级可训练时退出码 1（Beta 语料门禁）")
    return ap.parse_args()


def main() -> int:
    args = parse_args()
    if not args.ledger.is_file():
        print(f"账本不存在：{args.ledger}", file=sys.stderr)
        return 2
    try:
        schema = json.loads(args.schema.read_text(encoding="utf-8"))
        jsonschema.Draft7Validator.check_schema(schema)
    except Exception as exc:
        print(f"schema 读取/校验失败：{exc}", file=sys.stderr)
        return 2

    validator = jsonschema.Draft7Validator(schema)
    errors: list[str] = []
    warnings: list[str] = []
    records: list[tuple[int, dict]] = []

    for lineno, raw in enumerate(args.ledger.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line:
            continue
        try:
            rec = json.loads(line)
        except json.JSONDecodeError as exc:
            errors.append(f"line {lineno}: 非法 JSON：{exc}")
            continue
        if not isinstance(rec, dict):
            errors.append(f"line {lineno}: 顶层必须是对象")
            continue
        for err in sorted(validator.iter_errors(rec), key=lambda e: list(e.path)):
            path = "/".join(str(p) for p in err.path) or "<root>"
            errors.append(f"line {lineno} kind={rec.get('kind')} {path}: {err.message}")
        records.append((lineno, rec))

    if not records:
        print("账本为空", file=sys.stderr)
        return 1

    # ── 账本级一致性 ──────────────────────────────────────────────
    kind_counts = Counter(rec.get("kind") for _, rec in records)
    first_lineno, first = records[0]
    if first.get("kind") != "header":
        errors.append(f"line {first_lineno}: 首条必须是 header，实际 {first.get('kind')!r}")
    if first.get("seq") != 0:
        errors.append(f"line {first_lineno}: header seq 必须为 0，实际 {first.get('seq')!r}")

    ledger_id = first.get("ledger_id")
    battle_ids: set[str] = set()
    seqs: list[int] = []
    seq_set: set[int] = set()
    raw_ids: set[str] = set()
    snapshot_seqs: set[int] = set()
    advice_seqs: set[int] = set()

    for lineno, rec in records:
        if rec.get("ledger_id") != ledger_id:
            errors.append(
                f"line {lineno}: ledger_id={rec.get('ledger_id')!r} 与 header {ledger_id!r} 不一致"
            )
        if rec.get("battle_id"):
            battle_ids.add(rec["battle_id"])
        if isinstance(rec.get("seq"), int):
            if rec["seq"] in seq_set:
                errors.append(f"line {lineno}: seq={rec['seq']} 重复")
            seq_set.add(rec["seq"])
            seqs.append(rec["seq"])
        if rec.get("kind") == "raw" and rec.get("raw_id"):
            raw_ids.add(rec["raw_id"])
        if rec.get("kind") == "snapshot" and isinstance(rec.get("seq"), int):
            snapshot_seqs.add(rec["seq"])
        if rec.get("kind") == "advice" and isinstance(rec.get("seq"), int):
            advice_seqs.add(rec["seq"])

    if len(battle_ids) > 1:
        errors.append(f"battle_id 出现多个值：{sorted(battle_ids)}（晚到回填允许，冲突不允许）")

    for prev, cur in zip(seqs, seqs[1:]):
        if cur <= prev:
            errors.append(f"seq 非严格递增：{prev} -> {cur}")
        elif cur != prev + 1:
            warnings.append(f"seq 缺口：{prev} -> {cur}（崩溃恢复可接受）")

    def ref_check(lineno: int, label: str, value, pool: set[int]) -> None:
        if value is None:
            return
        if isinstance(value, int) and value not in pool:
            msg = f"line {lineno}: {label}={value} 未落到已存在的记录"
            (errors if args.strict_refs else warnings).append(msg)

    for lineno, rec in records:
        if rec.get("raw_ref"):
            raw_id = rec["raw_ref"].get("raw_id")
            if raw_id and raw_id not in raw_ids:
                msg = f"line {lineno}: raw_ref.raw_id={raw_id!r} 未落到同文件 raw 记录"
                (errors if args.strict_refs else warnings).append(msg)
        kind = rec.get("kind")
        if kind == "correction":
            ref_check(lineno, "correction.target_seq", rec.get("target_seq"), seq_set)
        elif kind == "advice":
            ref_check(lineno, "advice.state_seq", rec.get("state_seq"), snapshot_seqs)
        elif kind == "advice_outcome":
            ref_check(lineno, "advice_outcome.advice_seq", rec.get("advice_seq"), advice_seqs)
        elif kind == "divergence" and rec.get("repro_ref"):
            rr = rec["repro_ref"]
            a, b = rr.get("seq_from"), rr.get("seq_to")
            if isinstance(a, int) and isinstance(b, int):
                missing = [s for s in range(a, b + 1) if s not in seq_set]
                if missing:
                    msg = f"line {lineno}: repro_ref 区间缺 seq {missing}"
                    (errors if args.strict_refs else warnings).append(msg)

    # ── 输出 ─────────────────────────────────────────────────────
    print(f"files: {args.ledger}")
    print(f"records: {len(records)}  kinds: {dict(sorted(kind_counts.items()))}")
    for w in warnings:
        print(f"WARN  {w}")
    for e in errors:
        print(f"ERROR {e}")

    audit_ok = True
    if args.audit or args.require_training_ready:
        raw_ids = {rec.get("raw_id") for _, rec in records if rec.get("kind") == "raw" and rec.get("raw_id")}
        event_kinds = Counter(
            rec.get("event_kind") for _, rec in records if rec.get("kind") == "event"
        )
        raw_ref_total = 0
        raw_ref_ok = 0
        for _, rec in records:
            rr = rec.get("raw_ref")
            if isinstance(rr, dict):
                raw_ref_total += 1
                if rr.get("raw_id") in raw_ids:
                    raw_ref_ok += 1
        raw_count = kind_counts.get("raw", 0)
        event_count = kind_counts.get("event", 0)
        settle_count = kind_counts.get("settle", 0)
        has_start_context = any(
            rec.get("kind") == "event" and rec.get("event_kind") == "starter_lineup"
            for _, rec in records
        )
        header = next((rec for _, rec in records if rec.get("kind") == "header"), {})
        versions_ok = all(header.get(k) for k in ("engine_rev", "parser_rev", "data_rev"))
        if raw_count > 0 and event_count > 0:
            tier = "A"
        elif event_count > 0:
            tier = "B"
        else:
            tier = "C"
        training_ready = (
            tier == "A"
            and settle_count > 0
            and raw_ref_total == raw_ref_ok
            and versions_ok
            and has_start_context
        )
        print("AUDIT")
        print(
            f"  tier={tier} training_ready={str(training_ready).lower()} "
            f"raw={raw_count} events={event_count} settle={settle_count} "
            f"raw_refs={raw_ref_ok}/{raw_ref_total} versions_ok={str(versions_ok).lower()} "
            f"start_context={str(has_start_context).lower()}"
        )
        if event_kinds:
            print(f"  event_kinds: {dict(sorted(event_kinds.items()))}")
        if not training_ready:
            print(
                "  note: A 级可训练 = 有 raw + 有序事件 + settle + starter_lineup 开局上下文 + "
                "raw_ref 全落地 + 三版本戳；仍可为 B/C 级使用（B 可重算、C 仅弱标签）"
            )
        audit_ok = training_ready

    if errors:
        print(f"\nFAIL: {len(errors)} error(s), {len(warnings)} warning(s)")
        return 1
    if args.require_training_ready and not audit_ok:
        print("\nFAIL: --require-training-ready 未达 A 级可训练")
        return 1
    print(f"\nOK: {len(records)} record(s), {len(warnings)} warning(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
