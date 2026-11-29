#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""报错巡检摘要核心（ADR-319）——纯函数，无 IO，服务端与本机共用同一口径。

为什么单独抽一层（L1-016 隔离变化点）：
- 取数有两套适配器：服务端 `deploy/scripts/error_digest.py` 走 `docker exec psql`（零新凭据），
  本机 `tools/errors/triage.py` 走管理端 HTTP API（供 Agent 消费）。
- 若两套各自计算「新增指纹 / 待处理 / 闸判定」，口径必然漂移；故聚合与渲染只此一份，
  适配器只负责产出**同形的行列表**。

实际实现效果（2026-11-09）：
- 输入：匿名错误行（`client_error_reports`）+ 诊断行（`diagnostic_reports`，含 status）；
- 匿名通道按 `fingerprint` 合并（同指纹多行在服务端仍可能出现，无唯一约束）；
- 「新指纹」= `first_seen_at` 落在窗口内；「活跃指纹」= `last_seen_at` 落在窗口内；
- 闸（gate）只看诊断汇总：`status=pending` 且 level=error 且 `last_seen_at` 在
  `max_age_days` 内——匿名通道没有处理状态，进闸会造成「永远红」，故只观察不拦截；
- `report_count` 是服务端 300s 滚动窗口累计（DBT-OPS-003 D），文案统一写「窗口计数」，
  **不写成「错误次数」**（L1-019 禁止把近似口径说成真值）。

自检：
    python -I tools/errors/digest_core.py --self-test
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, Optional

# 覆盖范围声明：写进每条摘要，避免把「没上报」误读成「没报错」。
COVERAGE_NOTE = (
    "覆盖范围：Android 主动上报（匿名 client-errors + 诊断汇总）+ "
    "Web/Windows 悬浮助手诊断上报；Web 主站尚未接全局错误捕获。"
)

# 被视为「严重」的诊断等级（客户端映射 error；兼容 severe/fatal 以防历史数据）。
ERROR_LEVELS = {"error", "severe", "fatal"}

# 单条 message/summary 在表格里保留的字符数。
SNIPPET_CHARS = 80


def parse_ts(value: Any) -> Optional[datetime]:
    """解析 RFC3339 时间串为带时区的 datetime；无法解析返回 None。

    兼容两种生产形态：
    - `2026-11-09T01:02:03+00:00`（chrono to_rfc3339）；
    - `2026-11-09T01:02:03.123456Z`（部分客户端/工具链）。
    Python 3.11 之前 `fromisoformat` 不认 `Z`，故先手工替换。
    """
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).replace(microsecond=0).isoformat()


def _snippet(value: Any, limit: int = SNIPPET_CHARS) -> str:
    """单行化 + 截断；空白消息显式写 `(空消息)`，不产出空格子。"""
    text = " ".join(str(value or "").split())
    if not text:
        return "(空消息)"
    if len(text) <= limit:
        return text
    return text[: limit - 1] + "…"


def _context_field(context_json: Any, key: str) -> str:
    """从客户端 context_json 文本里取一个字段（取不到返回空串，不抛）。"""
    if not isinstance(context_json, str) or not context_json.strip():
        return ""
    try:
        payload = json.loads(context_json)
    except (TypeError, ValueError):
        return ""
    if not isinstance(payload, dict):
        return ""
    value = payload.get(key)
    return str(value) if value not in (None, "") else ""


def _fingerprint(row: dict[str, Any]) -> str:
    """聚合键：优先 fingerprint；缺失时退化为 event|message 前缀（显式可读）。"""
    fp = str(row.get("fingerprint") or "").strip()
    if fp:
        return fp
    event = str(row.get("event") or "unknown")
    return f"{event}|{_snippet(row.get('message') or row.get('summary'), 60)}"


def _merge_anonymous(rows: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """按 fingerprint 合并匿名错误行（计数相加、首见取最小、末见取最大）。"""
    merged: dict[str, dict[str, Any]] = {}
    for row in rows:
        key = _fingerprint(row)
        first = parse_ts(row.get("first_seen_at"))
        last = parse_ts(row.get("last_seen_at"))
        count = int(row.get("report_count") or 0)
        current = merged.get(key)
        if current is None:
            merged[key] = {
                "fingerprint": key,
                "level": str(row.get("level") or "severe"),
                "event": str(row.get("event") or "unknown"),
                "message": str(row.get("message") or ""),
                "count": count,
                "first_seen": first,
                "last_seen": last,
                "context_json": row.get("context_json"),
            }
            continue
        current["count"] += count
        if first and (current["first_seen"] is None or first < current["first_seen"]):
            current["first_seen"] = first
        if last and (current["last_seen"] is None or last > current["last_seen"]):
            # 以最新一行为代表（level/event/message 随版本可能变化）。
            current["last_seen"] = last
            current["level"] = str(row.get("level") or current["level"])
            current["event"] = str(row.get("event") or current["event"])
            current["message"] = str(row.get("message") or current["message"])
            current["context_json"] = row.get("context_json") or current["context_json"]
    return list(merged.values())


def summarize(
    anon_rows: Iterable[dict[str, Any]],
    diag_rows: Iterable[dict[str, Any]],
    *,
    now: Optional[datetime] = None,
    window_hours: int = 24,
    max_age_days: int = 14,
    top_n: int = 5,
    prev_success_at: Optional[datetime] = None,
    anonymous_truncated: bool = False,
    diagnostics_truncated: bool = False,
) -> dict[str, Any]:
    """产出摘要字典（JSON 可序列化）。语义全部在返回值里，调用方不再二次判定。"""
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    window_start = now - timedelta(hours=window_hours)
    gate_start = now - timedelta(days=max_age_days)

    # ── 匿名错误收集 ──────────────────────────────────────────────
    anon_merged = _merge_anonymous(anon_rows)
    anon_active = [r for r in anon_merged if r["last_seen"] and r["last_seen"] >= window_start]
    anon_new = [r for r in anon_active if r["first_seen"] and r["first_seen"] >= window_start]
    for row in anon_merged:
        row["is_new"] = bool(row["first_seen"] and row["first_seen"] >= window_start)
        row["app_version"] = _context_field(row.get("context_json"), "app_version")
        row["os"] = _context_field(row.get("context_json"), "os")

    anon_top = sorted(
        anon_active,
        key=lambda r: (
            r["is_new"],
            r["level"] in ERROR_LEVELS,
            r["count"],
            r["last_seen"] or window_start,
        ),
        reverse=True,
    )[:top_n]

    anonymous = {
        "active_fingerprints": len(anon_active),
        "new_fingerprints": len(anon_new),
        "window_count_sum": sum(r["count"] for r in anon_active),
        "truncated": bool(anonymous_truncated),
        "top": [
            {
                "fingerprint": r["fingerprint"],
                "level": r["level"],
                "event": r["event"],
                "message": _snippet(r["message"]),
                "count": r["count"],
                "first_seen_at": _iso(r["first_seen"]) if r["first_seen"] else None,
                "last_seen_at": _iso(r["last_seen"]) if r["last_seen"] else None,
                "app_version": r["app_version"],
                "os": r["os"],
                "is_new": r["is_new"],
            }
            for r in anon_top
        ],
    }

    # ── 诊断汇总（唯一有处理状态的通道，闸只用它）──────────────────
    pending: list[dict[str, Any]] = []
    for row in diag_rows:
        if str(row.get("status") or "pending") != "pending":
            continue
        first = parse_ts(row.get("first_seen_at"))
        last = parse_ts(row.get("last_seen_at"))
        pending.append(
            {
                "id": str(row.get("id") or ""),
                "fingerprint": _fingerprint(row),
                "level": str(row.get("level") or "warning"),
                "event": str(row.get("event") or "unknown"),
                "summary": str(row.get("summary") or ""),
                "app_version": str(row.get("app_version") or ""),
                "platform": str(row.get("platform") or ""),
                "report_count": int(row.get("report_count") or 0),
                "first_seen": first,
                "last_seen": last,
            }
        )

    by_level: dict[str, int] = {"error": 0, "warning": 0, "info": 0}
    for row in pending:
        by_level[row["level"]] = by_level.get(row["level"], 0) + 1

    gate_rows = [
        r
        for r in pending
        if r["level"] in ERROR_LEVELS and r["last_seen"] and r["last_seen"] >= gate_start
    ]
    oldest_days: Optional[int] = None
    firsts = [r["first_seen"] for r in pending if r["first_seen"]]
    if firsts:
        oldest_days = max(0, (now - min(firsts)).days)

    pending_new = [r for r in pending if r["first_seen"] and r["first_seen"] >= window_start]
    diag_top = sorted(
        pending,
        key=lambda r: (r["level"] in ERROR_LEVELS, r["report_count"], r["last_seen"] or window_start),
        reverse=True,
    )[:top_n]

    diagnostics = {
        "pending_total": len(pending),
        "pending_by_level": by_level,
        "new_pending": len(pending_new),
        "oldest_pending_days": oldest_days,
        "gate_errors": len(gate_rows),
        "gate_max_age_days": max_age_days,
        "truncated": bool(diagnostics_truncated),
        "top": [
            {
                "id": r["id"],
                "fingerprint": r["fingerprint"],
                "level": r["level"],
                "event": r["event"],
                "summary": _snippet(r["summary"]),
                "app_version": r["app_version"],
                "platform": r["platform"],
                "report_count": r["report_count"],
                "first_seen_at": _iso(r["first_seen"]) if r["first_seen"] else None,
                "last_seen_at": _iso(r["last_seen"]) if r["last_seen"] else None,
            }
            for r in diag_top
        ],
    }

    unhandled = len(gate_rows)
    verdict = {
        "unhandled_error": unhandled,
        "status": "fail" if unhandled else "ok",
        "message": (
            f"近 {max_age_days} 天有 {unhandled} 条未处理 error → 发版前置闸 FAIL"
            if unhandled
            else f"近 {max_age_days} 天无未处理 error"
        ),
    }

    return {
        "schema": "error-digest/v1",
        "generated_at": _iso(now),
        "window_hours": window_hours,
        "window_start": _iso(window_start),
        "prev_success_at": _iso(prev_success_at) if prev_success_at else None,
        "coverage_note": COVERAGE_NOTE,
        "anonymous": anonymous,
        "diagnostics": diagnostics,
        "verdict": verdict,
    }


def render_compact(digest: dict[str, Any]) -> str:
    """单行结论（供 verify.py 证据行 / checkpoint 提示；verify 只保留前 220 字符）。"""
    anon = digest.get("anonymous", {})
    diag = digest.get("diagnostics", {})
    return (
        f"匿名：活跃 {anon.get('active_fingerprints', 0)} / 新增 {anon.get('new_fingerprints', 0)}"
        f" / 窗口计数 {anon.get('window_count_sum', 0)}；"
        f"诊断：待处理 {diag.get('pending_total', 0)}（error {diag.get('pending_by_level', {}).get('error', 0)}）"
        f"；{digest.get('verdict', {}).get('message', '')}"
    )


def render_markdown(digest: dict[str, Any], *, max_bytes: int = 4096, title: str = "客户端报错巡检") -> str:
    """渲染为企微 markdown（无表格、无 # 标题，企微不渲染标题）。

    企微 markdown 内容上限 4096 字节；超限时从尾部整行丢弃并显式标注，
    保证「截断了」这件事本身可见（禁止静默截断，L1-019）。
    """
    anon = digest.get("anonymous", {})
    diag = digest.get("diagnostics", {})
    by_level = diag.get("pending_by_level", {})

    lines: list[str] = []
    generated = str(digest.get("generated_at", ""))
    generated_local = ""
    generated_dt = parse_ts(generated)
    if generated_dt:
        generated_local = generated_dt.astimezone(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M")
    lines.append(
        f"**{title} · 北京 {generated_local}（UTC {generated}）**"
        if generated_local
        else f"**{title} · {generated}（UTC）**"
    )
    window = digest.get("window_hours", 24)
    prev = digest.get("prev_success_at")
    lines.append(
        f"窗口：近 {window}h（起点 {digest.get('window_start', '')}）"
        + (f"；上次成功 {prev}" if prev else "")
    )
    # 漏跑时如实标注：窗口固定 24h，若上次成功早于 2×窗口则提示覆盖缺口。
    if prev:
        prev_dt = parse_ts(prev)
        if prev_dt and (datetime.now(timezone.utc) - prev_dt) > timedelta(hours=window * 2):
            lines.append("> ⚠ 定时任务未按期运行：本摘要只覆盖近一窗口，缺口请查 journal")
    lines.append("")

    lines.append("**匿名错误收集**（无处理状态，仅观察）")
    lines.append(
        f"活跃指纹 {anon.get('active_fingerprints', 0)} · 新指纹 {anon.get('new_fingerprints', 0)} · "
        f"窗口计数 {anon.get('window_count_sum', 0)}（300s 窗口累计，非真实次数）"
    )
    if anon.get("truncated"):
        lines.append("> 取数已达上限，以下统计为截断口径")
    top_anon = anon.get("top") or []
    if not top_anon:
        lines.append("- 本窗口无匿名错误上报")
    for index, row in enumerate(top_anon, 1):
        mark = "🆕" if row.get("is_new") else "  "
        platform = " · ".join(x for x in (row.get("app_version"), row.get("os")) if x)
        lines.append(
            f"{index}. {mark} [{row.get('level')}] {row.get('event')} ×{row.get('count')}"
            f" · {row.get('last_seen_at')}" + (f" · {platform}" if platform else "")
        )
        lines.append(f"   {row.get('message')}")
    lines.append("")

    lines.append("**诊断汇总**（pending/in_progress/closed 状态机）")
    lines.append(
        f"待处理 {diag.get('pending_total', 0)}"
        f"（error {by_level.get('error', 0)} / warning {by_level.get('warning', 0)}"
        f" / info {by_level.get('info', 0)}）· 新增 {diag.get('new_pending', 0)}"
        + (
            f" · 最老未处理 {diag.get('oldest_pending_days')} 天"
            if diag.get("oldest_pending_days") is not None
            else ""
        )
    )
    top_diag = diag.get("top") or []
    if not top_diag:
        lines.append("- 无待处理诊断")
    for index, row in enumerate(top_diag, 1):
        platform = " · ".join(x for x in (row.get("platform"), row.get("app_version")) if x)
        lines.append(
            f"{index}. [{row.get('level')}] {row.get('event')} ×{row.get('report_count')}"
            f" · {row.get('last_seen_at')}" + (f" · {platform}" if platform else "")
        )
        lines.append(f"   {row.get('summary')}")
    lines.append("")

    verdict = digest.get("verdict", {})
    if verdict.get("status") == "fail":
        lines.append(f"**⚠ {verdict.get('message')}**")
    else:
        lines.append(f"**✅ {verdict.get('message')}**")
    lines.append("")
    lines.append(f"> {digest.get('coverage_note', '')}")

    content = "\n".join(lines).strip()
    encoded = content.encode("utf-8")
    if len(encoded) <= max_bytes:
        return content

    # 超限：逐行丢弃尾部，保留头部结论与列表前几条。
    kept = list(lines)
    notice = "…（内容超长已截断，完整内容见管理端错误收集 / 诊断汇总页）"
    while kept:
        kept.pop()
        candidate = "\n".join(kept + [notice]).strip()
        if len(candidate.encode("utf-8")) <= max_bytes:
            return candidate
    return notice


def render_json(digest: dict[str, Any]) -> str:
    return json.dumps(digest, ensure_ascii=False, indent=2, sort_keys=True)


# ─────────────────────────── self-test ───────────────────────────


def _row(**overrides: Any) -> dict[str, Any]:
    base = {
        "fingerprint": "fp",
        "level": "severe",
        "event": "unknown",
        "message": "boom",
        "report_count": 1,
        "first_seen_at": "2026-11-09T00:00:00+00:00",
        "last_seen_at": "2026-11-09T00:00:00+00:00",
        "context_json": "{}",
    }
    base.update(overrides)
    return base


def self_test() -> int:
    """夹具自检：断言必须是「具体数值」，禁止空洞通过。"""
    now = datetime(2026, 11, 9, 1, 10, tzinfo=timezone.utc)
    failures: list[str] = []

    def check(name: str, condition: bool) -> None:
        if not condition:
            failures.append(name)

    # 1. 零数据：三项都必须显式为 0（避免 0/0 沉默）
    empty = summarize([], [], now=now)
    check("empty.active=0", empty["anonymous"]["active_fingerprints"] == 0)
    check("empty.pending=0", empty["diagnostics"]["pending_total"] == 0)
    check("empty.verdict=ok", empty["verdict"]["status"] == "ok")
    md_empty = render_markdown(empty)
    check("empty.md.says-zero", "活跃指纹 0" in md_empty and "本窗口无匿名错误上报" in md_empty)

    # 2. 同指纹多行合并：计数相加、首见取最小
    merged = summarize(
        [
            _row(report_count=3, first_seen_at="2026-11-06T20:00:00+00:00"),
            _row(
                report_count=4,
                first_seen_at="2026-11-06T02:00:00+00:00",
                last_seen_at="2026-11-09T00:30:00+00:00",
                message="later",
            ),
        ],
        [],
        now=now,
    )
    check("merge.count=7", merged["anonymous"]["top"][0]["count"] == 7)
    check("merge.first=oldest", merged["anonymous"]["top"][0]["first_seen_at"] == "2026-11-06T02:00:00+00:00")
    check("merge.message=latest", merged["anonymous"]["top"][0]["message"] == "later")
    # 首见早于窗口 ⇒ 不是新指纹
    check("merge.not-new", merged["anonymous"]["new_fingerprints"] == 0)

    # 3. 新指纹 + 待处理 error 在闸期内 ⇒ fail
    failing = summarize(
        [
            _row(
                fingerprint="fp-new",
                first_seen_at="2026-11-09T00:10:00+00:00",
                last_seen_at="2026-11-09T00:10:00+00:00",
                context_json='{"app_version":"1.0.33","os":"android 16"}',
            )
        ],
        [
            {
                "id": "d1",
                "fingerprint": "fp-new",
                "level": "error",
                "event": "native_crash",
                "summary": "crash",
                "status": "pending",
                "report_count": 2,
                "first_seen_at": "2026-11-09T00:10:00+00:00",
                "last_seen_at": "2026-11-09T00:20:00+00:00",
                "app_version": "1.0.33",
                "platform": "android",
            }
        ],
        now=now,
    )
    check("fail.new=1", failing["anonymous"]["new_fingerprints"] == 1)
    check("fail.is_new", failing["anonymous"]["top"][0]["is_new"] is True)
    check("fail.app_version", failing["anonymous"]["top"][0]["app_version"] == "1.0.33")
    check("fail.gate=1", failing["verdict"]["unhandled_error"] == 1)
    check("fail.status", failing["verdict"]["status"] == "fail")
    check("fail.md.warn", "发版前置闸 FAIL" in render_markdown(failing))

    # 4. 闸期外的老 pending error 不拦截（但待处理总数仍计入）
    stale = summarize(
        [],
        [
            {
                "id": "d2",
                "fingerprint": "old",
                "level": "error",
                "event": "old_event",
                "summary": "old",
                "status": "pending",
                "report_count": 1,
                "first_seen_at": "2026-10-01T00:00:00+00:00",
                "last_seen_at": "2026-10-01T00:00:00+00:00",
            }
        ],
        now=now,
    )
    check("stale.pending=1", stale["diagnostics"]["pending_total"] == 1)
    check("stale.gate=0", stale["verdict"]["unhandled_error"] == 0)
    check("stale.oldest>=30", (stale["diagnostics"]["oldest_pending_days"] or 0) >= 30)

    # 5. closed 的诊断不计入待处理
    closed = summarize(
        [],
        [
            {
                "id": "d3",
                "fingerprint": "f",
                "level": "error",
                "summary": "s",
                "status": "closed",
                "report_count": 9,
                "first_seen_at": "2026-11-09T00:00:00+00:00",
                "last_seen_at": "2026-11-09T00:00:00+00:00",
            }
        ],
        now=now,
    )
    check("closed.pending=0", closed["diagnostics"]["pending_total"] == 0)

    # 6. 超长内容按字节截断且显式标注
    rows = [
        _row(fingerprint=f"fp{i}", message="极长消息" * 60, report_count=i + 1)
        for i in range(120)
    ]
    huge = summarize(rows, [], now=now, top_n=50, anonymous_truncated=True)
    huge_md = render_markdown(huge)
    check("huge.bytes<=4096", len(huge_md.encode("utf-8")) <= 4096)
    check("huge.truncated-notice", "已截断" in huge_md)
    check("huge.truncated-flag", huge["anonymous"]["truncated"] is True)

    # 7. compact 单行必含关键数字
    compact = render_compact(failing)
    check("compact.has-gate", "未处理" in compact and "1" in compact)

    total = 7
    if failures:
        print(f"self-test FAILED：{len(failures)} 项")
        for name in failures:
            print(f"  - {name}")
        return 1
    print(f"self-test: {total}/{total} groups passed")
    return 0


def main(argv: list[str]) -> int:
    if "--self-test" in argv:
        return self_test()
    print(__doc__)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
