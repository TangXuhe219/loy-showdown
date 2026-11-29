#!/usr/bin/env python3
"""battle_ledger 视觉证据回填器（battle_ledger_vision/v1 → rank_obs/v1）。

背景（2026-10-18 用户口径）：
- Beta 期间段位/分数区域尚未标定，**先存全图 + 元数据**（`vision/vision.ndjson`），
  不解析、不猜值；
- 标定/识别器完成后，用本工具把识别结果按 `ledger_id` 回填成 `rank_obs/v1`；
- 原始截图与原账本**不修改**，回填是追加的派生层；换 `--calibration-rev` 可整批重跑。

输入：
    <ledger.ndjson> 或 <ledger_dir> 或 <vision/vision.ndjson>
    --labels labels.json     # 识别器/人工标注产物（见下）
输出：
    rank_obs_v1.ndjson（默认写在 ledger 目录；--out 可指定聚合文件）

labels.json 支持两种形态：
1) 以 raw_id 或 sha256 为键：
   {"vision_172...": {"values": {"my": {"rank": "大师", "score": 1234},
                                  "enemy": {"rank": "钻石", "score": 1200}},
                       "confidence": 1.0}}
2) 列表：
   [{"raw_id": "vision_...", "values": {...}, "confidence": 1.0}, ...]

`values` 是字段自描述对象；本工具不解释段位名/分数语义（不猜），只做可靠拼接。

用法：
    python tools/backfill_vision.py <ledger_dir> --audit
    python tools/backfill_vision.py <ledger_dir> --labels labels.json \
        --calibration-rev rank-calib-2026-11 --out rank_obs_v1.ndjson

退出码：0=成功（audit 恒 0）；1=有可回填记录但未给 labels；2=输入/格式错误。
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SCHEMA = "rank_obs/v1"


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="battle_ledger 视觉证据回填（rank_obs/v1）")
    ap.add_argument("ledger", type=Path, help="ledger NDJSON / ledger 目录 / vision.ndjson")
    ap.add_argument("--labels", type=Path, help="识别器/人工标注 JSON")
    ap.add_argument("--field", default="rank_score", help="回填字段（默认 rank_score）")
    ap.add_argument("--calibration-rev", default="", help="标定版本（必填于回填）")
    ap.add_argument("--recognizer-rev", default="manual-label-v1", help="识别器版本")
    ap.add_argument("--out", type=Path, help="输出 NDJSON（默认 ledger 目录/rank_obs_v1.ndjson）")
    ap.add_argument("--audit", action="store_true", help="只审计截图/待回填数量，不写文件")
    return ap.parse_args()


def discover_manifests(target: Path) -> list[Path]:
    if target.is_dir():
        found = sorted(target.glob("**/vision/vision.ndjson"))
        if not found and (target / "vision.ndjson").is_file():
            found = [target / "vision.ndjson"]
        return found
    if target.is_file() and target.name == "vision.ndjson":
        return [target]
    if target.is_file() and target.suffix == ".ndjson":
        sibling = target.parent / "vision" / "vision.ndjson"
        return [sibling] if sibling.is_file() else []
    return []


def load_labels(path: Path | None) -> dict[str, dict[str, Any]]:
    if path is None:
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    out: dict[str, dict[str, Any]] = {}
    if isinstance(data, dict):
        for key, val in data.items():
            if isinstance(val, dict):
                out[str(key)] = val
        return out
    if isinstance(data, list):
        for item in data:
            if not isinstance(item, dict):
                continue
            key = item.get("raw_id") or item.get("sha256")
            if key:
                out[str(key)] = item
        return out
    raise ValueError("labels 必须是对象或数组")


def ledger_dir_of(manifest: Path) -> Path:
    return manifest.parent.parent if manifest.parent.name == "vision" else manifest.parent


def emit_obs(record: dict[str, Any], label: dict[str, Any], args: argparse.Namespace, ledger_dir: Path) -> dict[str, Any]:
    values = label.get("values")
    if not isinstance(values, dict):
        raise ValueError(f"label {record.get('raw_id')} 缺少 values 对象")
    raw_path = record.get("path")
    if raw_path:
        p = ledger_dir / raw_path
        if not p.is_file():
            raise ValueError(f"截图文件不存在：{p}")
    return {
        "schema": SCHEMA,
        "ledger_id": record.get("ledger_id"),
        "battle_id": record.get("battle_id"),
        "field": args.field,
        "raw_id": record.get("raw_id"),
        "sha256": record.get("sha256"),
        "path": raw_path,
        "stage": record.get("stage"),
        "screen": record.get("screen"),
        "resolution": record.get("resolution"),
        "captured_at": record.get("captured_at"),
        "values": values,
        "confidence": float(label.get("confidence", 1.0)),
        "source": label.get("source", "manual_label"),
        "recognizer_rev": label.get("recognizer_rev", args.recognizer_rev),
        "calibration_rev": args.calibration_rev or label.get("calibration_rev", ""),
        "created_at": datetime.now(timezone.utc).isoformat(),
    }


def main() -> int:
    args = parse_args()
    manifests = discover_manifests(args.ledger)
    if not manifests:
        print(f"未找到 vision/vision.ndjson：{args.ledger}", file=sys.stderr)
        return 2
    try:
        labels = load_labels(args.labels)
    except Exception as exc:
        print(f"labels 读取失败：{exc}", file=sys.stderr)
        return 2

    total = 0
    pending = 0
    labeled = 0
    outputs: list[tuple[Path, list[dict[str, Any]]]] = []
    for manifest in manifests:
        ledger_dir = ledger_dir_of(manifest)
        obs: list[dict[str, Any]] = []
        for line in manifest.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                print(f"WARN 跳过坏行：{manifest}: {line[:80]}", file=sys.stderr)
                continue
            total += 1
            key_raw = str(record.get("raw_id") or "")
            key_sha = str(record.get("sha256") or "")
            label = labels.get(key_raw) or labels.get(key_sha)
            if not label:
                pending += 1
                continue
            try:
                obs.append(emit_obs(record, label, args, ledger_dir))
                labeled += 1
            except Exception as exc:
                print(f"WARN 跳过 {key_raw or key_sha}：{exc}", file=sys.stderr)
        outputs.append((ledger_dir, obs))

    print(f"vision manifests: {len(manifests)}  screenshots={total} labeled={labeled} pending={pending}")
    if args.audit:
        for ledger_dir, obs in outputs:
            print(f"  {ledger_dir}: obs={len(obs)}")
        return 0
    if not args.calibration_rev:
        print("回填必须显式给 --calibration-rev（标定版本是回填可追溯的一部分）", file=sys.stderr)
        return 2
    if labeled == 0:
        print("没有可回填记录：请提供 --labels（识别器/人工标注产物）", file=sys.stderr)
        return 1

    all_obs = [o for _, group in outputs for o in group]
    if args.out:
        out = args.out
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(
            "\n".join(json.dumps(o, ensure_ascii=False, separators=(",", ":")) for o in all_obs) + "\n",
            encoding="utf-8",
        )
        print(f"written: {out} ({len(all_obs)} records)")
    else:
        for ledger_dir, group in outputs:
            if not group:
                continue
            out = ledger_dir / "rank_obs_v1.ndjson"
            out.write_text(
                "\n".join(json.dumps(o, ensure_ascii=False, separators=(",", ":")) for o in group) + "\n",
                encoding="utf-8",
            )
            print(f"written: {out} ({len(group)} records)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
