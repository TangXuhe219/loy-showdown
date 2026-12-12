#!/usr/bin/env python3
"""验证探针回填器（ADR-472 D3）——**判定单点**。

一句话：从服务端诊断表拉 `event=verify_probe` 的行，按谓词表机械判定，回填
`docs/verify/results.jsonl`（复用 plan.record_event，`by=probe`）。

判定单点材料（L1-019 / ADR-472 D3）：客户端探针只报**事实**（检出逻辑与 CI 同一份
Rust 代码，如 fallback 边界 = pipeline.rs 既有守卫）；本工具是唯一判定点。
**禁止**客户端自判 pass，开判前先问一句：谓词消费的是不是事实键？
**禁止**第二把尺子。

数据源（二选一）：
  --sqlite PATH             直读本地 battle-server 的 diagnostic_reports 表（本地端到端用）
  --base URL --token JWT    GET /admin/diagnostics?event=verify_probe（生产；admin JWT）

用法：
  python -I tools/verify/probe_ingest.py --sqlite <path>            # 默认 dry-run
  python --sqlite <path> --apply                                    # 真回填
  python --base https://loyshowdown.com/api --token <adminJWT> --apply --since 2026-12-13

谓词表（首探针 fallback_1316 → V-WIN-170，判据文本见 plan.yaml）：
  H1 面板弹出   = capture 事实（starter_absent）与 panel auto_open(source=fallback_starter) 10min 内成对
  H2 连续两局   = capture 行 report_count 合计 ≥ 2（服务端 5min 聚合保计数）
  H3 停局抑制   = panel 序列 auto_open(fb) → manual_stop → stop_latch_skip(≥1) → auto_open(fb)，中间无新 capture
  H4 观战不误判 = settle_mode 行只是判读材料；判定需人工核（自动只打印，不记 result）
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sqlite3
import sys
import urllib.parse
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tools" / "verify"))
sys.stdout.reconfigure(encoding="utf-8")

import plan  # noqa: E402

EVIDENCE_DIR = REPO / "docs" / "verify" / "evidence" / "probe"
EVENT_NAME = "verify_probe"
PROBE = "fallback_1316"
ITEM = "V-WIN-170"
PAIR_WINDOW_MIN = 10

# SSRF 防护（Mimosa 整改口径）：admin API 只允许已知生产域与本机回环（本地端到端），
# 协议仅 https/http。要加主机改这份白名单——不提供任意主机口子。
ALLOWED_HOSTS = ("loyshowdown.com", "127.0.0.1", "localhost")
ALLOWED_SCHEMES = ("https", "http")


def _validate_base(base: str) -> str:
    parsed = urllib.parse.urlparse(base)
    if parsed.scheme not in ALLOWED_SCHEMES:
        raise SystemExit(f"[E] --base 协议必须是 http/https：{parsed.scheme!r}")
    if parsed.hostname not in ALLOWED_HOSTS:
        raise SystemExit(f"[E] --base 主机不在白名单 {ALLOWED_HOSTS}（改代码加白名单）")
    return base.rstrip("/")


def fetch_rows_sqlite(db_path: str, since: str) -> list[dict]:
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    sql = "SELECT id, fingerprint, summary, context_json, report_count, app_version, first_seen_at, last_seen_at FROM diagnostic_reports WHERE event = ? AND last_seen_at >= ? ORDER BY first_seen_at ASC"
    rows = [dict(r) for r in conn.execute(sql, (EVENT_NAME, since))]
    conn.close()
    return rows


def fetch_rows_admin(base: str, token: str, since: str) -> list[dict]:
    root = _validate_base(base)
    out: list[dict] = []
    page = 1
    while True:
        params = urllib.parse.urlencode({
            "event": EVENT_NAME, "since": since, "page": page, "page_size": 100,
        })
        url = root + "/admin/diagnostics?" + params  # 主机/协议已经白名单校验
        req = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        items = data.get("items") or []
        out.extend(items)
        if len(out) >= int(data.get("total") or 0) or not items:
            break
        page += 1
    return out


def parse_rows(rows: list[dict]) -> list[dict]:
    """行 → 事件视图：fingerprint 拆层/kind，context 落 facts，按时间可排序。"""
    events = []
    for r in rows:
        try:
            ctx = json.loads(r.get("context_json") or "{}")
        except json.JSONDecodeError:
            ctx = {}
        parts = (r.get("fingerprint") or "").split(":")  # verify_probe:<probe>:<layer>[:<kind>]
        layer = parts[2] if len(parts) > 2 else "na"
        kind = parts[3] if len(parts) > 3 else ""
        ts = r.get("first_seen_at") or ""
        events.append({
            "row": r,
            "probe_id": ctx.get("probe_id", parts[1] if len(parts) > 1 else "?"),
            "layer": layer or (ctx.get("layer") or "na"),
            "kind": kind or (ctx.get("kind") or ""),
            "facts": ctx,
            "count": int(r.get("report_count") or 1),
            "ts": ts,
            "app_version": r.get("app_version") or "",
        })
    return events


def _ts(v: str) -> dt.datetime:
    return dt.datetime.fromisoformat(v.replace("Z", "+00:00"))


def judge(events: list[dict]) -> dict[str, tuple[str, list[dict], str]]:
    """返回 {check: (verdict, 证据行, 说明)}；verdict ∈ pass / need_human / no_evidence。"""
    by_probe = [e for e in events if e["probe_id"] == PROBE]
    capture = sorted((e for e in by_probe if e["layer"] == "capture"), key=lambda e: e["ts"])
    panel = sorted((e for e in by_probe if e["layer"] == "panel"), key=lambda e: e["ts"])
    panel_open = [e for e in panel if e["kind"] == "auto_open"
                  and e["facts"].get("source") == "fallback_starter"]
    out: dict[str, tuple[str, list[dict], str]] = {}

    # H1：capture 与面板 auto_open 时间窗内成对（fallback 边界 ⇒ 面板自动弹出）
    h1_rows: list[dict] = []
    for c in capture:
        ct = _ts(c["ts"])
        pair = next((p for p in panel_open
                     if abs((_ts(p["ts"]) - ct).total_seconds()) <= PAIR_WINDOW_MIN * 60), None)
        if pair:
            h1_rows = [c, pair]
            break
    if h1_rows:
        out["H1"] = ("pass", h1_rows,
                     f"capture({h1_rows[0]['ts']}) 与 panel auto_open({h1_rows[1]['ts']}) "
                     f"在 {PAIR_WINDOW_MIN}min 内成对；starter_absent="
                     f"{h1_rows[0]['facts'].get('starter_absent')}")
    else:
        out["H1"] = ("no_evidence", [], "无 capture×panel auto_open 成对事实（等真实无 0x3bc 局）")

    # H2：capture 计数合计 ≥ 2（每局至多一条 capture 事实，count = 局数）
    total_captures = sum(e["count"] for e in capture)
    if total_captures >= 2:
        out["H2"] = ("pass", capture,
                     f"capture 事实合计 {total_captures} 局（聚合保计数；epochs="
                     f"{[e['facts'].get('epoch') for e in capture]}）")
    else:
        out["H2"] = ("no_evidence", [], f"capture 事实仅 {total_captures} 局，不足两局")

    # H3：停局闩序列；两 auto_open 之间不得出现新 capture（停了就真没重开）
    seq: list[dict] = []
    h3_note = "无完整序列（等真实停局场景）"
    for o in panel_open:
        stops = [e for e in panel if e["kind"] == "manual_stop" and e["ts"] > o["ts"]]
        h3_done = False
        for s in stops:
            latches = [e for e in panel if e["kind"] == "stop_latch_skip" and e["ts"] > s["ts"]]
            if not latches:
                continue
            nxt = next((p for p in panel_open if p["ts"] > latches[0]["ts"]), None)
            if not nxt:
                continue
            st, nt = _ts(s["ts"]), _ts(nxt["ts"])
            leaked = [c for c in capture if st < _ts(c["ts"]) < nt]
            if leaked:
                h3_note = (f"stop({s['ts']}) 与重开({nxt['ts']}) 之间出现 capture 事实 "
                           f"({leaked[0]['ts']})——停局后仍开了新局，序列不成立")
                continue
            seq = [o, s, latches[0], nxt]
            h3_done = True
            break
        if h3_done:
            break
    if seq:
        out["H3"] = ("pass", seq,
                     "停局闩序列成立：" + " → ".join(f"{e['kind']}@{e['ts'][11:19]}" for e in seq))
    else:
        out["H3"] = ("no_evidence", [], h3_note)

    # H4：只给材料，不自动判（身份裁决语义需人工核对）
    modes = [e for e in panel if e["kind"] == "settle_mode"]
    if modes:
        out["H4"] = ("need_human", modes,
                     "settle_mode 材料就绪（mode 分布："
                     f"{[e['facts'].get('mode') for e in modes]}）；判定需人工核对，不自动记")
    else:
        out["H4"] = ("no_evidence", [], "无 settle_mode 材料（等真实观战局）")
    return out


def dump_evidence(item: str, check: str, ev_rows: list[dict], note: str) -> str:
    day = dt.date.today().isoformat()
    d = EVIDENCE_DIR / day
    d.mkdir(parents=True, exist_ok=True)
    path = d / f"{item}-{check}.json"
    path.write_text(json.dumps({
        "item": item,
        "check": check,
        "probe": PROBE,
        "note": note,
        "captured_at": dt.datetime.now().isoformat(timespec="seconds"),
        "rows": ev_rows,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(path)


def main() -> int:
    ap = argparse.ArgumentParser(description="验证探针回填（ADR-472 D3 判定单点）")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--sqlite", metavar="PATH", help="直读本地 battle-server sqlite")
    src.add_argument("--base", metavar="URL", help="生产 admin API base（配合 --token）")
    ap.add_argument("--token", default="", help="admin JWT")
    ap.add_argument("--since", default=(dt.date.today() - dt.timedelta(days=30)).isoformat(),
                    help="时间下界（默认近 30 天）")
    ap.add_argument("--apply", action="store_true", help="真回填（默认 dry-run）")
    args = ap.parse_args()

    if args.base and not args.token:
        ap.error("--base 需要 --token <admin JWT>")
    rows = (fetch_rows_sqlite(args.sqlite, args.since) if args.sqlite
            else fetch_rows_admin(args.base, args.token, args.since))
    events = parse_rows(rows)
    hits = sum(1 for e in events if e["probe_id"] == PROBE)
    print(f"拉到 {len(rows)} 行 verify_probe（{PROBE} 命中 {hits} 条事实行）")
    if not rows:
        return 0

    verdicts = judge(events)
    plan_obj = plan.load_plan()
    results, _ = plan.load_results()
    item = next((i for i in plan_obj.items if i.id == ITEM), None)
    if item is None:
        print(f"[E] plan.yaml 无条目 {ITEM}")
        return 1

    for check, (verdict, ev_rows, note) in verdicts.items():
        prev = results.get((ITEM, check))
        if prev and str(prev.get("result")) == "pass":
            print(f"[skip] {ITEM}/{check} 已 pass（幂等）")
            continue
        if verdict == "pass":
            if args.apply:
                evidence = dump_evidence(ITEM, check, ev_rows, note)
                print(f"[pass] {ITEM}/{check} — {note}")
                print(f"       证据：{evidence}")
                plan.record_event(ITEM, check, "pass", build=item.build,
                                  evidence=evidence, by="probe",
                                  note=f"probe={PROBE} app_version={ev_rows[0]['app_version']}")
            else:
                print(f"[pass] {ITEM}/{check} — {note}（dry-run：不落证据不回填）")
        elif verdict == "need_human":
            print(f"[human] {ITEM}/{check} — {note}")
        else:
            print(f"[wait] {ITEM}/{check} — {note}")
    if not args.apply:
        print("\n(dry-run：未写任何结果；--apply 真回填)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
