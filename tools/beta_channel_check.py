#!/usr/bin/env python3
"""Beta 前/后通道自检：协议账本、视觉证据、识别日志、反馈闭环。

用途（2026-10-18 用户口径）：拉群内 Beta 前，先跑一局确认「视觉识别 + 反馈」不是哑链路，
避免测试期数据白跑。本工具只读，不改任何文件。

检查项：
1. assistant.log 关键标记：起采 / 采钥 / 首发识别 / 回合观测 / 结算 / ledger·vision / 报错上传；
2. 最新账本：NDJSON 的 header/raw/event/settle；`vision/vision.ndjson` 与截图；
3. 最新 🐞 报错 bundle：含 ledger / ledgerExportPath / visionAudit；
4. 最新导出目录：NDJSON + raw + manifest；
5. 视觉 trace 文件新鲜度（assistant_vision_trace.jsonl）。

用法：
    python tools/beta_channel_check.py
    python tools/beta_channel_check.py --log <assistant.log> --ledger-root <dir>

退出码：0=关键项全过（可有 warning）；1=关键项缺失。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import time
from pathlib import Path

DEFAULT_LOG = Path(os.environ.get("LOCALAPPDATA", "")) / "com.loyshowdown.desktop" / "logs" / "assistant.log"
DEFAULT_ROAMING = Path(os.environ.get("APPDATA", "")) / "com.loyshowdown.desktop"
DEFAULT_LOCAL = Path(os.environ.get("LOCALAPPDATA", "")) / "com.loyshowdown.desktop"
DEFAULT_DOWNLOADS = Path(os.environ.get("USERPROFILE", "")) / "Downloads" / "LoyShowdown" / "ledger_exports"
DEFAULT_REPORTS = Path(tempfile.gettempdir()) / "loy_showdown_reports"

# (key, 说明, 正则/子串列表, 关键?)
LOG_CHECKS: list[tuple[str, str, list[str], bool]] = [
    ("capture_start", "协议采集已起采", ["已起采"], True),
    ("key_adopted", "会话密钥已采（0x1002）", ["采钥成功"], True),
    ("lineup_recog", "首发视觉/协议名单已产出", ["首发面板推送", "首发名单就绪", "0x3bc"], False),
    ("turn_observed", "回合观测已到达（0x131a）", ["协议回合观测", "0x131a"], True),
    ("settle", "协议结算已到达（0x132c）", ["协议结算", "battle_settle"], True),
    ("ledger_vision", "结算视觉证据已挂载", ["[ledger·vision]"], True),
    ("report_export", "🐞 报错已导出本地账本", ["[报错快照] 已导出", "[账本] 已导出"], True),
    ("report_upload", "🐞 报错已上传服务器", ["[报错快照] 已上传服务器"], False),
]


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="Beta 通道自检（只读）")
    ap.add_argument("--log", type=Path, default=DEFAULT_LOG)
    ap.add_argument("--ledger-root", type=Path, default=None,
                    help="账本根目录（默认自动找 %%APPDATA%%/com.loyshowdown.desktop/battle_ledger）")
    ap.add_argument("--downloads", type=Path, default=DEFAULT_DOWNLOADS)
    ap.add_argument("--reports-dir", type=Path, default=DEFAULT_REPORTS)
    ap.add_argument("--max-age-hours", type=float, default=24.0, help="只检查最近 N 小时的文件")
    return ap.parse_args()


def resolve_ledger_root(explicit: Path | None) -> Path | None:
    if explicit:
        return explicit
    for base in (DEFAULT_ROAMING, DEFAULT_LOCAL):
        p = base / "battle_ledger"
        if p.is_dir():
            return p
    return None


def newest_dir(root: Path | None) -> Path | None:
    if not root or not root.is_dir():
        return None
    dirs = [p for p in root.iterdir() if p.is_dir()]
    return max(dirs, key=lambda p: p.stat().st_mtime) if dirs else None


def newest_file(root: Path | None, pattern: str) -> Path | None:
    if not root or not root.is_dir():
        return None
    files = [p for p in root.glob(pattern) if p.is_file()]
    return max(files, key=lambda p: p.stat().st_mtime) if files else None


def check_log(path: Path, max_age_h: float) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    if not path.is_file():
        return [f"assistant.log 不存在：{path}"], warnings
    age_h = (time.time() - path.stat().st_mtime) / 3600
    if age_h > max_age_h:
        warnings.append(f"assistant.log 已 {age_h:.1f}h 未更新（是否刚跑过一局？）")
    text = path.read_text(encoding="utf-8", errors="replace")
    print(f"LOG  {path}  {len(text.splitlines())} lines")
    for key, desc, needles, critical in LOG_CHECKS:
        hit = any(n in text for n in needles)
        mark = "PASS" if hit else ("FAIL" if critical else "WARN")
        print(f"  [{mark}] {desc}")
        if not hit:
            (errors if critical else warnings).append(desc)
    if "[flow] 收到截图" in text:
        print("  [PASS] 视觉截图链路已触发（[flow] 收到截图）")
    else:
        warnings.append("未看到 [flow] 收到截图（视觉链未触发）")
    if ("与标定档位不匹配" in text) or ("已暂停识别" in text):
        print("  [WARN] 视觉识别被分辨率闸门暂停（截图仍在 vision/，协议真值有效）")
        warnings.append("视觉识别被分辨率闸门暂停（窗口分辨率 vs 标定档位）；截图已保留可回填")
    return errors, warnings


def check_ledger(root: Path | None) -> tuple[list[str], list[str], Path | None]:
    errors: list[str] = []
    warnings: list[str] = []
    ledger = newest_dir(root)
    if root is None:
        return ["未找到 battle_ledger 目录（协议采集是否起过？）"], warnings, None
    if ledger is None:
        return [f"battle_ledger 下没有账本目录：{root}"], warnings, None
    ndjson = ledger / f"{ledger.name}.ndjson"
    if not ndjson.is_file():
        candidates = sorted(ledger.glob("*.ndjson"))
        ndjson = candidates[0] if candidates else ndjson
    if not ndjson.is_file():
        return [f"账本 NDJSON 不存在：{ledger}"], warnings, ledger
    text = ndjson.read_text(encoding="utf-8", errors="replace")
    kinds = []
    for line in text.splitlines():
        try:
            kinds.append(json.loads(line).get("kind"))
        except json.JSONDecodeError:
            warnings.append("账本末行不完整（采集中导出可接受）")
    print(f"LEDGER  {ndjson}  {len(kinds)} records")
    for required in ("header", "raw", "event", "settle"):
        if required in kinds:
            print(f"  [PASS] {required}")
        else:
            print(f"  [FAIL] {required}")
            errors.append(f"账本缺 {required}")
    raw_dir = ledger / "raw"
    raw_n = len(list(raw_dir.glob("*.bin"))) if raw_dir.is_dir() else 0
    print(f"  raw files: {raw_n}")
    if raw_n == 0:
        errors.append("raw/ 无 .bin 文件")
    vision_manifest = ledger / "vision" / "vision.ndjson"
    if vision_manifest.is_file():
        records = [json.loads(x) for x in vision_manifest.read_text(encoding="utf-8").splitlines() if x.strip()]
        pending = sum(1 for r in records if r.get("parse_status") == "pending")
        print(f"  [PASS] vision: {len(records)} 张（pending={pending}）")
        for r in records:
            p = ledger / str(r.get("path", ""))
            if not p.is_file():
                errors.append(f"vision 截图缺失：{p}")
    else:
        print("  [FAIL] vision/vision.ndjson 不存在")
        errors.append("视觉证据 sidecar 缺失（段位/分数截图未挂载）")
    return errors, warnings, ledger


def check_report(reports_dir: Path | None) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    report = newest_file(reports_dir, "issue_*.json")
    if report is None:
        return [], ["未找到 🐞 报错 bundle（本次自检未触发反馈）"]
    try:
        data = json.loads(report.read_text(encoding="utf-8"))
    except Exception as exc:
        return [f"报错 bundle 解析失败：{report}: {exc}"], warnings
    print(f"REPORT  {report}")
    ledger = data.get("ledger")
    if isinstance(ledger, dict) and ledger.get("ledgerId"):
        print(f"  [PASS] ledger.ledgerId={ledger.get('ledgerId')}")
    else:
        print("  [FAIL] bundle 缺 ledger.ledgerId")
        errors.append("报错 bundle 缺 ledger.ledgerId")
    if data.get("ledgerExportPath"):
        print(f"  [PASS] ledgerExportPath={data.get('ledgerExportPath')}")
    else:
        print("  [FAIL] bundle 缺 ledgerExportPath")
        errors.append("报错 bundle 缺 ledgerExportPath")
    va = data.get("visionAudit")
    if isinstance(va, dict) and isinstance(va.get("count"), int):
        print(f"  [PASS] visionAudit.count={va.get('count')}")
        if va.get("count", 0) == 0:
            warnings.append("报错时 visionAudit.count=0（结算截图未挂上）")
    else:
        print("  [WARN] bundle 缺 visionAudit")
        warnings.append("报错 bundle 缺 visionAudit")
    return errors, warnings


def check_export(downloads: Path | None, ledger: Path | None) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    export = newest_dir(downloads)
    if export is None:
        return [], ["未找到导出目录（本次自检未点 🐞 导出）"]
    print(f"EXPORT  {export}")
    if not (export / "manifest.json").is_file():
        errors.append("导出目录缺 manifest.json")
    ndjsons = list(export.glob("*.ndjson"))
    if not ndjsons:
        errors.append("导出目录缺账本 NDJSON")
    if not (export / "raw").is_dir() or not list((export / "raw").glob("*.bin")):
        errors.append("导出目录缺 raw/*.bin")
    vision = export / "vision" / "vision.ndjson"
    if not vision.is_file():
        warnings.append("导出目录缺 vision/（若导出发生在补视觉 sidecar 前，可解释）")

    def count_records(path: Path | None) -> int:
        if not path or not path.is_file():
            return 0
        return sum(1 for line in path.read_text(encoding="utf-8", errors="replace").splitlines() if line.strip())

    export_vision_n = count_records(vision)
    ledger_vision_n = count_records(ledger / "vision" / "vision.ndjson") if ledger else 0
    if export_vision_n < ledger_vision_n:
        warnings.append(
            f"导出快照早于结算截图：export={export_vision_n} ledger={ledger_vision_n}；"
            "结算后自动导出/再点 🐞 可补齐"
        )
    elif export_vision_n > 0:
        print(f"  [PASS] vision 数量一致：export={export_vision_n} ledger={ledger_vision_n}")

    if not errors:
        print("  [PASS] manifest + NDJSON + raw" + (" + vision" if vision.is_file() else ""))
    return errors, warnings


def check_vision_trace() -> list[str]:
    warnings: list[str] = []
    trace = DEFAULT_ROAMING / "assistant_vision_trace.jsonl"
    if not trace.is_file():
        trace = DEFAULT_LOCAL / "assistant_vision_trace.jsonl"
    if not trace.is_file():
        return ["assistant_vision_trace.jsonl 不存在（视觉 trace 未落盘；协议-only 可接受）"]
    age_h = (time.time() - trace.stat().st_mtime) / 3600
    lines = sum(1 for _ in trace.open("rb"))
    print(f"VISION  {trace}  {lines} lines  {age_h:.1f}h ago")
    if age_h > 24:
        warnings.append("视觉 trace 超过 24h 未更新（本次是否用视觉识别？）")
    return warnings


def main() -> int:
    args = parse_args()
    print("=== Beta 通道自检（只读） ===")
    errors: list[str] = []
    warnings: list[str] = []

    e, w = check_log(args.log, args.max_age_hours)
    errors += e
    warnings += w
    ledger_root = resolve_ledger_root(args.ledger_root)
    e, w, ledger = check_ledger(ledger_root)
    errors += e
    warnings += w
    e, w = check_report(args.reports_dir)
    errors += e
    warnings += w
    e, w = check_export(args.downloads, ledger)
    errors += e
    warnings += w
    warnings += check_vision_trace()

    print("\n=== 结果 ===")
    for w in warnings:
        print(f"WARN  {w}")
    for e in errors:
        print(f"FAIL  {e}")
    if errors:
        print(f"\nFAIL: {len(errors)} critical issue(s), {len(warnings)} warning(s)")
        return 1
    print(f"\nPASS: 关键项全过，{len(warnings)} warning(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
