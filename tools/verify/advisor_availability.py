#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""军师可用性观测报告（ADR-513 P1 / ADR-459 P1）。

从 `assistant.log` 的 `[advice-audit]` / `[llm-audit]` 行离线计算可用性口径：
  - 决策点建议可用率（可用 / 关闭点总数）与 `ready` 率；
  - stale/mismatch 率与 gate（mismatch / best_action_illegal）计数；
  - 决策点延迟 p50/p95（开点 → 首个 ready 建议的 `sinceOpenMs`；旧日志全 0 行剔除并显式标注）；
  - 停发原因分布（按决策点去重计数；`state=unavailable` 的 reason）；
  - LLM 撤回次数（`[llm-summary] withdraw=`；仅汇总带该字段的行，全旧日志无字段时为 null 不编 0）；
  - local 档网络请求计数（`[llm-summary] local_net=`，应恒为 0；同 withdraw 口径）。
另附 LLM 决策结局 / 原因 / total_ms p50/p95 供对照。

支持 `--since "YYYY-MM-DD HH:MM:SS"` / `--until "..."` 只取日志时间窗（闭区间；用于单局报告）。
只读、纯标准库；解析缺失的字段一律 null / unknown（L1-019 不猜）。
用法：
  python -I tools/verify/advisor_availability.py --log <assistant.log> [--since ...] [--until ...] [--out report.json] [--md report.md]
  python -I tools/verify/advisor_availability.py --selftest
"""

from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import math
import os
import re
import sys
from pathlib import Path

DEFAULT_LOG = (
    Path(os.environ.get("LOCALAPPDATA", ""))
    / "com.loyshowdown.desktop"
    / "logs"
    / "assistant.log"
)
FIELD_RE = re.compile(r"(?:^|\s)([A-Za-z_][\w-]*)=(\S+)")
TS_RE = re.compile(r"^\[(\d{4}-\d{2}-\d{2})\]\[(\d{2}:\d{2}:\d{2})\]")


def _fields(body: str) -> dict[str, str]:
    return {k: v for k, v in FIELD_RE.findall(body)}


def _num(v: str | None) -> int | float | None:
    if v is None:
        return None
    try:
        if "." in v:
            return float(v)
        return int(v)
    except ValueError:
        return None


def _as_int(v: str | None) -> int | None:
    n = _num(v)
    return int(n) if isinstance(n, (int, float)) else None


def _percentile(xs: list[float], p: float) -> float | None:
    """最近秩分位数（与 TS `[llm-summary]` p95 同口径）。"""
    if not xs:
        return None
    s = sorted(xs)
    return s[max(0, math.ceil(len(s) * p) - 1)]


def _rate(n: int, d: int) -> float | None:
    return round(n / d, 4) if d > 0 else None


def _norm_reason(raw: str | None) -> str:
    v = (raw or "").strip()
    if v in ("", "-", "none", "null"):
        return "unspecified"
    return v


def parse_log_lines(lines: list[str]) -> dict:
    """纯解析：输入日志行，输出报告 dict（不碰磁盘）。"""
    points: list[dict] = []
    current: dict | None = None
    unmatched_results = 0
    ignored_after_close_results = 0
    llm_decisions: list[dict] = []
    llm_summaries: list[dict] = []

    def finalize(end_reason: str) -> None:
        nonlocal current
        if current is None:
            return
        current["end_reason"] = end_reason
        points.append(current)
        current = None

    for raw_line in lines:
        line = raw_line.rstrip("\n")
        if "[advice-audit]" in line:
            body = line.split("[advice-audit]", 1)[1].strip()
            f = _fields(body)
            if body.startswith("kind=decision "):
                event = f.get("event", "")
                if event in ("opened", "superseded"):
                    finalize("superseded")
                    current = {
                        "seq": _as_int(f.get("seq")),
                        "turn": _as_int(f.get("turn")),
                        "fp": f.get("fp"),
                        "availability": f.get("avail"),
                        "availability_events": [(event, f.get("avail"))],
                        "end_reason": None,
                        "samples": [],
                    }
                elif event == "availability":
                    if current is not None:
                        current["availability"] = f.get("avail")
                        current["availability_events"].append((event, f.get("avail")))
                elif event == "closed":
                    finalize("closed")
                elif event == "revised":
                    if current is not None:
                        current["availability_events"].append((event, f.get("avail")))
                continue
            # 建议结果行：含 state 且带 stale/gate/ready 之一（旧/新格式兼容）
            if body.startswith("state=") and (
                "stale=" in body or "gate=" in body or "ready=" in body
            ):
                if current is None:
                    # 点关闭后仍有少量迟到的装配行（实机 8 行）；不是新决策点，不并入统计。
                    ignored_after_close_results += 1
                    continue
                seq = _as_int(f.get("seq"))
                # `decisionEventSeq` 是全局事件号：点内 availability/superseded 推进会让
                # 结果行的 seq 大于开点 seq（实机 1762 行均 >= 开点 seq），只排除回退。
                if seq is not None and current["seq"] is not None and seq < current["seq"]:
                    unmatched_results += 1
                    continue
                current["samples"].append(
                    {
                        "state": f.get("state"),
                        "reason": f.get("reason"),
                        "stale": f.get("stale"),
                        "gate": f.get("gate"),
                        "ready": f.get("ready") in ("1", "true"),
                        "since_open_ms": _as_int(f.get("sinceOpenMs")),
                        "search_ms": _as_int(f.get("searchMs")),
                    }
                )
                continue
        elif "[llm-audit]" in line:
            body = line.split("[llm-audit]", 1)[1].strip()
            if body.startswith("[llm-summary]"):
                llm_summaries.append(_fields(body))
            elif body.startswith("kind=decision "):
                llm_decisions.append(_fields(body))

    finalize("open_at_eof")

    # ── 引擎建议（advice）口径 ─────────────────────────────────────────────
    total = len(points)
    available = 0
    ready_points = 0
    stale_mismatch = 0
    stale_unknown = 0
    gate_mismatch = 0
    gate_illegal = 0
    stop_reason_points: collections.Counter[str] = collections.Counter()
    availability_events: collections.Counter[str] = collections.Counter()
    latency_values: list[float] = []
    latency_zero_ignored = 0
    points_without_samples = 0

    for pt in points:
        samples = pt["samples"]
        if not samples:
            points_without_samples += 1
        has_ok = any(s["state"] == "ok" for s in samples)
        has_ready = any(s["ready"] for s in samples)
        if has_ok:
            available += 1
        if has_ready:
            ready_points += 1
        if any(s["stale"] == "mismatch" for s in samples):
            stale_mismatch += 1
        if any(s["stale"] == "unknown" for s in samples):
            stale_unknown += 1
        if any(s["gate"] == "mismatch" for s in samples):
            gate_mismatch += 1
        if any(s["gate"] == "best_action_illegal" for s in samples):
            gate_illegal += 1
        reasons = {
            _norm_reason(s["reason"])
            for s in samples
            if s["state"] != "ok" and s["state"] is not None
        }
        for r in reasons:
            stop_reason_points[r] += 1
        for _, avail in pt["availability_events"]:
            if avail and avail not in ("-", "ok"):
                availability_events[avail] += 1
        if has_ready:
            first_ready = next((s for s in samples if s["ready"]), None)
            if first_ready and first_ready["since_open_ms"] is not None:
                if first_ready["since_open_ms"] > 0:
                    latency_values.append(float(first_ready["since_open_ms"]))
                else:
                    # 旧日志混钟（performance.now 混 Date.now ⇒ 恒负钳 0）：不能混进分位数。
                    latency_zero_ignored += 1

    latency_warning = None
    latency_p50 = _percentile(latency_values, 0.50)
    latency_p95 = _percentile(latency_values, 0.95)
    if not latency_values and latency_zero_ignored > 0:
        latency_warning = "all_sinceOpenMs_zero_legacy_clock（旧日志混钟；新日志应 >0）"
    elif latency_zero_ignored > 0:
        latency_warning = f"ignored_zero_sinceOpenMs={latency_zero_ignored}（旧日志混钟行已剔除）"

    # ── LLM 口径 ──────────────────────────────────────────────────────────
    llm_total_ms = [
        float(x)
        for d in llm_decisions
        if (x := _num(d.get("total_ms"))) is not None
    ]
    llm_outcome = collections.Counter(d.get("outcome", "unknown") for d in llm_decisions)
    llm_reason = collections.Counter(
        _norm_reason(d.get("reason"))
        for d in llm_decisions
        if d.get("reason") not in (None, "-", "")
    )
    llm_mode = collections.Counter(d.get("mode", "unknown") for d in llm_decisions)
    # 混合日志：旧 summary 行没有 withdraw/local_net 键，不得把新行的数值抹成 null；
    # 只汇总带整数字段的行，并给出带字段行数供核对（全无字段 ⇒ null 不编 0）。
    withdraw_sum: int | None = None
    local_net_sum: int | None = None
    with_withdraw = 0
    with_local_net = 0
    for s in llm_summaries:
        w = _as_int(s.get("withdraw"))
        if w is not None:
            with_withdraw += 1
            withdraw_sum = (withdraw_sum or 0) + w
        n = _as_int(s.get("local_net"))
        if n is not None:
            with_local_net += 1
            local_net_sum = (local_net_sum or 0) + n

    advice = {
        "decision_points": total,
        "points_with_advice": total - points_without_samples,
        "available_points": available,
        "ready_points": ready_points,
        "availability_rate": _rate(available, total),
        "ready_rate": _rate(ready_points, total),
        "stale_mismatch_points": stale_mismatch,
        "stale_mismatch_rate": _rate(stale_mismatch, total),
        "stale_unknown_points": stale_unknown,
        "gate_mismatch_points": gate_mismatch,
        "gate_best_action_illegal_points": gate_illegal,
        "stop_reason_points": dict(stop_reason_points.most_common()),
        "availability_event_points": dict(availability_events.most_common()),
        "latency_p50_ms": latency_p50,
        "latency_p95_ms": latency_p95,
        "latency_samples": len(latency_values),
        "latency_zero_ignored": latency_zero_ignored,
        "latency_warning": latency_warning,
        "unmatched_result_lines": unmatched_results,
        "ignored_after_close_results": ignored_after_close_results,
    }
    llm = {
        "decisions": len(llm_decisions),
        "outcome_counts": dict(llm_outcome.most_common()),
        "reason_counts": dict(llm_reason.most_common()),
        "mode_counts": dict(llm_mode.most_common()),
        "total_ms_p50": _percentile(llm_total_ms, 0.50),
        "total_ms_p95": _percentile(llm_total_ms, 0.95),
        "total_ms_samples": len(llm_total_ms),
        "summary_lines": len(llm_summaries),
        "summary_lines_with_withdraw": with_withdraw,
        "summary_lines_with_local_net": with_local_net,
        "withdraw_count": withdraw_sum,
        "local_net_requests": local_net_sum,
        "state_not_ok_decisions": sum(
            1 for d in llm_decisions if _norm_reason(d.get("reason")) == "state_not_ok"
        ),
    }
    return {
        "schema": "advisor_availability/v1",
        "advice": advice,
        "llm": llm,
    }


def _toml_safe_md(report: dict, source: str) -> str:
    a = report["advice"]
    l = report["llm"]
    win = report.get("window") or {}
    lines = [
        "# 军师可用性观测报告",
        "",
        f"- 日志：`{source}`",
        *((
            [f"- 时间窗：`{win.get('since') or '开头'} .. {win.get('until') or '结尾'}`"]
        ) if win.get("since") or win.get("until") else []),
        f"- 生成时间：{report.get('generated_at', '-')}",
        "",
        "## 引擎建议（advice-audit）",
        "",
        "| 指标 | 值 |",
        "|---|---|",
        f"| 决策点总数 | {a['decision_points']} |",
        f"| 建议可用点 / 可用率 | {a['available_points']} / {a['availability_rate']} |",
        f"| ready 点 / 率 | {a['ready_points']} / {a['ready_rate']} |",
        f"| stale=mismatch 点 / 率 | {a['stale_mismatch_points']} / {a['stale_mismatch_rate']} |",
        f"| gate=mismatch / illegal | {a['gate_mismatch_points']} / {a['gate_best_action_illegal_points']} |",
        f"| 延迟 p50 / p95 (ms) | {a['latency_p50_ms']} / {a['latency_p95_ms']}（n={a['latency_samples']}） |",
        f"| 停发原因（按点） | `{json.dumps(a['stop_reason_points'], ensure_ascii=False)}` |",
        "",
        "## LLM 管线（llm-audit）",
        "",
        "| 指标 | 值 |",
        "|---|---|",
        f"| 决策点 | {l['decisions']} |",
        f"| 结局分布 | `{json.dumps(l['outcome_counts'], ensure_ascii=False)}` |",
        f"| 原因分布 | `{json.dumps(l['reason_counts'], ensure_ascii=False)}` |",
        f"| total_ms p50 / p95 | {l['total_ms_p50']} / {l['total_ms_p95']} |",
        f"| 撤回次数 | {l['withdraw_count']} |",
        f"| local 档网络请求 | {l['local_net_requests']} |",
    ]
    if a.get("latency_warning"):
        lines += ["", f"> 注意：{a['latency_warning']}"]
    return "\n".join(lines) + "\n"


def _norm_bound(v: str | None) -> str:
    return (v or "").strip().replace("T", " ")


def build_report(log_path: Path | None, since: str = "", until: str = "") -> dict:
    src = str(log_path) if log_path else "<selftest>"
    since = _norm_bound(since)
    until = _norm_bound(until)
    if log_path is None:
        report = parse_log_lines([])
    else:
        def keep(line: str) -> bool:
            if not since and not until:
                return True
            m = TS_RE.match(line)
            if not m:
                return False
            ts = f"{m.group(1)} {m.group(2)}"
            if since and ts < since:
                return False
            if until and ts > until:
                return False
            return True

        with log_path.open("r", encoding="utf-8", errors="replace") as fh:
            report = parse_log_lines([ln for ln in fh if keep(ln)])
    report["source_log"] = src
    report["window"] = {"since": since or None, "until": until or None}
    report["generated_at"] = dt.datetime.now().isoformat(timespec="seconds")
    return report


def selftest() -> int:
    fixture = [
        "[2026-12-23][10:00:00][loy::assistant][INFO] [advice-audit] kind=decision event=opened turn=1 fp=fp1 avail=ok from=- source=mirror seq=1",
        "[2026-12-23][10:00:01][loy::assistant][INFO] [advice-audit] state=ok reason=- best=撞击 acts=2 inter=2/2 decTurn=1 decIdFp=fp1 revFp=st1 legalTurn=1 legalIdFp=fp1 legalFp=st1 stale=ok gate=ok seq=1 sinceOpenMs=1200 searchMs=3 sims=64 suff=sufficient ready=1 status=running",
        "[2026-12-23][10:00:02][loy::assistant][INFO] [advice-audit] kind=decision event=superseded turn=2 fp=fp2 avail=ok from=1/fp1 source=mirror seq=2",
        "[2026-12-23][10:00:02][loy::assistant][INFO] [advice-audit] state=unavailable reason=state_incomplete best=- acts=0 inter=0/0 decTurn=- decIdFp=- revFp=- legalTurn=2 legalIdFp=fp2 legalFp=st2 stale=mismatch gate=mismatch seq=2 sinceOpenMs=800 searchMs=0 sims=- suff=- ready=0 status=finished",
        "[2026-12-23][10:00:03][loy::assistant][INFO] [advice-audit] kind=decision event=closed turn=2 fp=fp2 avail=ok from=- source=session seq=3",
        "[2026-12-23][10:00:04][loy::assistant][INFO] [llm-audit] kind=decision seq=2 pt=1 turn=1 fp=fp1 outcome=ran reason=- trigger=auto mode=explain profile=yes card=visible advice=ok suff=sufficient ms=100 fetch_ms=1 doc_ms=2 ttft_ms=50 total_ms=120 detail=-",
        "[2026-12-23][10:00:04][loy::assistant][INFO] [llm-audit] kind=decision seq=2 pt=2 turn=2 fp=fp2 outcome=failed reason=state_not_ok trigger=auto mode=explain profile=yes card=visible advice=unavailable suff=- ms=30 fetch_ms=- doc_ms=- ttft_ms=- total_ms=30 detail=state_not_ok",
        "[2026-12-23][10:00:04][loy::assistant][INFO] [llm-audit] [llm-summary] points=2 ran=1 superseded=0 skipped=0 failed=1 pending=- med_life_ms=55 med_total_ms=75 p95_life_ms=80 p95_total_ms=120 withdraw=1 local_net=0",
    ]
    r = parse_log_lines(fixture)
    a = r["advice"]
    l = r["llm"]
    checks = [
        (a["decision_points"] == 2, f"points={a['decision_points']}"),
        (a["available_points"] == 1, f"available={a['available_points']}"),
        (a["ready_points"] == 1, f"ready={a['ready_points']}"),
        (a["availability_rate"] == 0.5, f"rate={a['availability_rate']}"),
        (a["stale_mismatch_points"] == 1 and a["stale_mismatch_rate"] == 0.5, "stale"),
        (a["gate_mismatch_points"] == 1, "gate"),
        (a["stop_reason_points"] == {"state_incomplete": 1}, f"stops={a['stop_reason_points']}"),
        (a["latency_p50_ms"] == 1200 and a["latency_p95_ms"] == 1200, "latency"),
        (l["decisions"] == 2 and l["withdraw_count"] == 1, "llm withdraw"),
        (l["local_net_requests"] == 0, "local net"),
        (l["total_ms_p50"] == 30 and l["total_ms_p95"] == 120, "llm latency"),
    ]
    ok = all(c for c, _ in checks)
    for good, label in checks:
        if not good:
            print(f"[selftest] FAIL {label}")
    # 旧日志：sinceOpenMs 全 0 ⇒ 不报 p50=0 冒充，显式 warning。
    legacy = parse_log_lines(
        [
            "[2026-01-01][00:00:00][X] [advice-audit] kind=decision event=opened turn=1 fp=fp avail=ok from=- source=mirror seq=1",
            "[2026-01-01][00:00:01][X] [advice-audit] state=ok reason=- stale=ok gate=ok seq=1 sinceOpenMs=0 ready=1",
        ]
    )
    if (
        legacy["advice"]["latency_p50_ms"] is not None
        or not legacy["advice"]["latency_warning"]
    ):
        ok = False
        print("[selftest] FAIL legacy latency warning")
    # 混合日志（旧+新）：旧 0 延迟行剔除、新行仍出 p50；旧 summary 缺字段不得抹掉新行汇总。
    mixed = parse_log_lines(
        [
            "[2026-01-01][00:00:00][X] [advice-audit] kind=decision event=opened turn=1 fp=old avail=ok from=- source=mirror seq=1",
            "[2026-01-01][00:00:01][X] [advice-audit] state=ok reason=- stale=ok gate=ok seq=1 sinceOpenMs=0 ready=1",
            "[2026-12-23][10:00:00][X] [advice-audit] kind=decision event=opened turn=2 fp=new avail=ok from=- source=mirror seq=2",
            "[2026-12-23][10:00:01][X] [advice-audit] state=ok reason=- stale=ok gate=ok seq=2 sinceOpenMs=1500 ready=1",
            "[2026-01-01][00:00:02][X] [llm-audit] [llm-summary] points=1 ran=0 superseded=1 skipped=0 failed=0 pending=- med_life_ms=10 med_total_ms=10",
            "[2026-12-23][10:00:02][X] [llm-audit] [llm-summary] points=2 ran=1 superseded=1 skipped=0 failed=0 pending=- med_life_ms=50 med_total_ms=60 p95_life_ms=80 p95_total_ms=90 withdraw=3 local_net=0",
        ]
    )
    ma = mixed["advice"]
    ml = mixed["llm"]
    if (
        ma["latency_p50_ms"] != 1500
        or ma["latency_zero_ignored"] != 1
        or ml["withdraw_count"] != 3
        or ml["local_net_requests"] != 0
        or ml["summary_lines_with_withdraw"] != 1
    ):
        ok = False
        print(f"[selftest] FAIL mixed legacy/new: {ma} {ml}")
    print(f"[selftest] {'PASS' if ok else 'FAIL'}")
    return 0 if ok else 1


def main() -> int:
    ap = argparse.ArgumentParser(description="军师可用性观测报告（离线 assistant.log）")
    ap.add_argument("--log", default=str(DEFAULT_LOG), help="assistant.log 路径")
    ap.add_argument("--since", default="", help="起始时间（含）：YYYY-MM-DD HH:MM:SS")
    ap.add_argument("--until", default="", help="结束时间（含）：YYYY-MM-DD HH:MM:SS")
    ap.add_argument("--out", default="", help="JSON 报告输出路径（可选）")
    ap.add_argument("--md", default="", help="Markdown 报告输出路径（可选）")
    ap.add_argument("--selftest", action="store_true", help="解析器自测")
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError):
        pass
    if args.selftest:
        return selftest()
    log_path = Path(args.log)
    if not log_path.is_file():
        print(f"[advisor-availability] 日志不存在：{log_path}", file=sys.stderr)
        return 2
    report = build_report(log_path, since=args.since, until=args.until)
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    if args.md:
        md = Path(args.md)
        md.parent.mkdir(parents=True, exist_ok=True)
        md.write_text(_toml_safe_md(report, report["source_log"]), encoding="utf-8")
    print(json.dumps(report["advice"], ensure_ascii=False))
    print(json.dumps(report["llm"], ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
