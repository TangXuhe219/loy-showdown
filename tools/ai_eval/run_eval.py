#!/usr/bin/env python3
"""AI 助手端到端评测 runner（ADR-421 P0 · 尺子先行）。

用途：
  1. `--check`：Schema 校验（CI 必跑，无网络/无 LLM/零成本）。
  2. live：调 `/api/ai/assistant/ask` 跑真实问法，按三指标确定性判分
     （意图命中 / 证据覆盖 / 幻觉率），产出 JSON 报告。

判分哲学（与 ADR-126/123 同源）：**不信任 LLM 判分，只做机械匹配**——
要点 = 同义词组（命中任一即通过），幻觉 = 禁止实体名子串命中或编造闸 error 事件。

契约依据：
  - SSE：`meta {conversation_id, intent}` / `delta {text}` / `thinking {text}` /
    `grounded_warning {entities}` / `error {message}` / `done {usage}`（llm_proxy.rs::chunk_to_sse）。
  - `POST /api/ai/assistant/ask`：JWT Bearer；BYOK 以 `model_profile_id` 指名档案。
  - `meta.intent` 为 ADR-421 P0 新增观测字段（增量，向后兼容）。

退出码：0 正常；2 参数/环境错误；3 schema 校验失败；4 幻觉红线；
        5 全部请求失败（多为鉴权/网络问题）；6 部分请求失败。
用法见 `docs/evals/README.md`。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

_HERE = Path(__file__).resolve()
# 允许脚本被拷到仓库外（如服务器 /tmp）运行：取不到仓库根时退回当前目录，
# 此时必须显式传 --cases / --out（默认路径仅作仓库内便捷值）。
REPO_ROOT = _HERE.parents[2] if len(_HERE.parents) > 2 else Path.cwd()
DEFAULT_CASES = REPO_ROOT / "docs" / "evals" / "ai_assistant" / "cases.jsonl"
DEFAULT_OUT = REPO_ROOT / "docs" / "evals" / "ai_assistant" / "last_run.json"

VALID_STATUS = {"draft", "needs-label", "labeled", "frozen"}
JUDGED_STATUS = {"labeled", "frozen"}
FABRICATION_MARK = "站内不存在的实体名称"
ID_RE = re.compile(r"^EV-(AI|PROD)-\d{3,}$")


def log(msg: str) -> None:
    print(msg, flush=True)


def load_cases(path: Path) -> tuple[list[dict], list[str]]:
    """读取 JSONL；返回 (cases, errors)。空行与 # 注释跳过。"""
    if not path.is_file():
        return [], [f"用例文件不存在: {path}"]
    cases: list[dict] = []
    errors: list[str] = []
    for lineno, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as exc:
            errors.append(f"{path.name}:{lineno} JSON 解析失败: {exc}")
            continue
        if not isinstance(obj, dict):
            errors.append(f"{path.name}:{lineno} 顶层必须是对象")
            continue
        obj["_line"] = lineno
        cases.append(obj)
    return cases, errors


def validate_cases(cases: list[dict], path_name: str) -> list[str]:
    """Schema 校验（CI 用）。"""
    errors: list[str] = []
    seen: set[str] = set()
    for case in cases:
        cid = case.get("id")
        prefix = f"{path_name}:{case.get('_line')} [{cid or '?'}]"

        def err(msg: str) -> None:
            errors.append(f"{prefix} {msg}")

        if not isinstance(cid, str) or not cid:
            err("缺少 id")
        else:
            if not ID_RE.match(cid):
                err(f"id 不符合 EV-(AI|PROD)-nnn 规范: {cid}")
            if cid in seen:
                err("id 重复")
            seen.add(cid)
        status = case.get("status")
        if status not in VALID_STATUS:
            err(f"status 非法: {status!r}（允许 {sorted(VALID_STATUS)}）")
        if not isinstance(case.get("question"), str) or not case["question"].strip():
            err("question 必填且非空")
        if not isinstance(case.get("source"), str) or not case["source"]:
            err("source 必填（seed/ADR-xxx/prod-gap/manual）")
        expect = case.get("expect")
        if not isinstance(expect, dict):
            err("expect 必填且为对象")
            continue
        intent_in = expect.get("intent_in", [])
        if not isinstance(intent_in, list) or not all(isinstance(x, str) and x for x in intent_in):
            err("expect.intent_in 必须是字符串数组")
            intent_in = []
        if status in JUDGED_STATUS and not intent_in:
            err("labeled/frozen 用例必须给 expect.intent_in")
        scope_in = expect.get("scope_in", [])
        if not isinstance(scope_in, list) or not all(isinstance(x, str) and x for x in scope_in):
            err("expect.scope_in 必须是字符串数组（in|adjacent|out）")
        if status in JUDGED_STATUS and case.get("labeled_by") not in {"human", "agent"}:
            err("labeled/frozen 用例必须给 labeled_by（human|agent）")
        if status == "frozen" and case.get("labeled_by") != "human":
            err("frozen 用例必须 labeled_by=human（agent 初标不得冻结）")
        points = expect.get("points", [])
        if not isinstance(points, list):
            err("expect.points 必须是数组")
        else:
            for idx, group in enumerate(points):
                if (
                    not isinstance(group, list)
                    or not group
                    or not all(isinstance(x, str) and x for x in group)
                ):
                    err(f"expect.points[{idx}] 必须是非空字符串数组（同义词组）")
        must_not = expect.get("must_not_entities", [])
        if not isinstance(must_not, list) or not all(isinstance(x, str) and x for x in must_not):
            err("expect.must_not_entities 必须是字符串数组")
        requires = case.get("requires", [])
        if not isinstance(requires, list) or not all(isinstance(x, str) and x for x in requires):
            err("requires 必须是字符串数组")
        if "context" in case and not isinstance(case["context"], dict):
            err("context 必须是对象（原样透传 AskRequest.context）")
    return errors


def parse_sse(resp) -> list[tuple[str | None, str]]:
    """把 SSE 响应读成 [(event, data)]；容错空行/注释/多行 data。"""
    events: list[tuple[str | None, str]] = []
    event: str | None = None
    data_lines: list[str] = []
    for raw in resp:
        line = raw.decode("utf-8", "replace").rstrip("\r\n")
        if not line:
            if data_lines:
                events.append((event, "\n".join(data_lines)))
            event, data_lines = None, []
            continue
        if line.startswith(":"):
            continue
        if line.startswith("event:"):
            event = line[len("event:") :].strip()
        elif line.startswith("data:"):
            data_lines.append(line[len("data:") :].lstrip())
    if data_lines:
        events.append((event, "\n".join(data_lines)))
    return events


def run_one(base_url: str, token: str, profile_id: str, case: dict, timeout: float) -> dict:
    """跑单例：返回判分结果（不抛异常，错误记入 result）。"""
    body: dict = {
        "question": case["question"],
        "style": "fact",
        "ephemeral": True,
        "history_limit": 0,
        "model_profile_id": profile_id,
    }
    if isinstance(case.get("context"), dict):
        body["context"] = case["context"]
    req = urllib.request.Request(
        base_url.rstrip("/") + "/api/ai/assistant/ask",
        data=json.dumps(body).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
        },
        method="POST",
    )
    started = time.monotonic()
    meta: dict = {}
    deltas: list[str] = []
    warnings: list[dict] = []
    errors: list[str] = []
    usage: dict | None = None
    proposal_events = 0
    transport_error: str | None = None
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            for event, data in parse_sse(resp):
                if event == "meta":
                    try:
                        meta = json.loads(data)
                    except json.JSONDecodeError:
                        meta = {}
                elif event == "delta":
                    try:
                        deltas.append(str(json.loads(data).get("text", "")))
                    except json.JSONDecodeError:
                        deltas.append(data)
                elif event == "grounded_warning":
                    try:
                        warnings.append(json.loads(data))
                    except json.JSONDecodeError:
                        warnings.append({"raw": data})
                elif event == "error":
                    try:
                        errors.append(str(json.loads(data).get("message", data)))
                    except json.JSONDecodeError:
                        errors.append(data)
                elif event == "done":
                    try:
                        usage = json.loads(data).get("usage")
                    except json.JSONDecodeError:
                        usage = None
                elif event == "proposal":
                    proposal_events += 1
    except urllib.error.HTTPError as exc:
        body_text = exc.read().decode("utf-8", "replace")[:300]
        transport_error = f"HTTP {exc.code}: {body_text}"
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        transport_error = f"{type(exc).__name__}: {exc}"
    latency_ms = int((time.monotonic() - started) * 1000)

    answer = "".join(deltas).strip()
    expect = case.get("expect") or {}
    intent_seen = meta.get("intent")
    intent_in = expect.get("intent_in") or []
    intent_pass: bool | None = None
    if intent_in:
        intent_pass = intent_seen in intent_in
    scope_seen = meta.get("scope")
    scope_in = expect.get("scope_in") or []
    scope_pass: bool | None = None
    if scope_in:
        scope_pass = scope_seen in scope_in
    points_detail = []
    for group in expect.get("points") or []:
        matched = [alias for alias in group if alias in answer]
        points_detail.append({"aliases": group, "hit": bool(matched), "matched": matched[:3]})
    coverage_pass: bool | None = None
    if points_detail:
        coverage_pass = all(p["hit"] for p in points_detail)
    halluc_hits = [name for name in (expect.get("must_not_entities") or []) if name in answer]
    fabricated = any(FABRICATION_MARK in msg for msg in errors)
    hallucination = bool(halluc_hits) or fabricated
    checks = [value for value in (intent_pass, scope_pass, coverage_pass) if value is not None]
    case_pass = (all(checks) and not hallucination) if checks or hallucination else None

    return {
        "id": case.get("id"),
        "status": case.get("status"),
        "labeled_by": case.get("labeled_by"),
        "question": case.get("question"),
        "intent_seen": intent_seen,
        "intent_pass": intent_pass,
        "scope_seen": scope_seen,
        "scope_pass": scope_pass,
        "coverage_pass": coverage_pass,
        "points_detail": points_detail,
        "halluc_hits": halluc_hits,
        "fabrication": fabricated,
        "hallucination": hallucination,
        "case_pass": case_pass,
        "grounded_warnings": warnings,
        "proposal_events": proposal_events,
        "errors": errors,
        "transport_error": transport_error,
        "latency_ms": latency_ms,
        "usage": usage,
        "answer_preview": answer[:200],
        "answer_chars": len(answer),
    }


def pct(numerator: int, denominator: int) -> float | None:
    return round(numerator * 100 / denominator, 1) if denominator else None


def summarize(rows: list[dict]) -> dict:
    judged = [r for r in rows if r.get("transport_error") is None]
    intent_rows = [r for r in judged if r.get("intent_pass") is not None]
    scope_rows = [r for r in judged if r.get("scope_pass") is not None]
    coverage_rows = [r for r in judged if r.get("coverage_pass") is not None]
    halluc_rows = [r for r in judged if r.get("hallucination")]
    return {
        "rows": len(rows),
        "judged": len(judged),
        "transport_errors": len(rows) - len(judged),
        "by_labeled_by": {
            key: sum(1 for r in judged if r.get("labeled_by") == key)
            for key in ("human", "agent")
        },
        "intent_hit": sum(1 for r in intent_rows if r["intent_pass"]),
        "intent_judged": len(intent_rows),
        "intent_rate_pct": pct(sum(1 for r in intent_rows if r["intent_pass"]), len(intent_rows)),
        "scope_hit": sum(1 for r in scope_rows if r["scope_pass"]),
        "scope_judged": len(scope_rows),
        "scope_rate_pct": pct(sum(1 for r in scope_rows if r["scope_pass"]), len(scope_rows)),
        "coverage_pass": sum(1 for r in coverage_rows if r["coverage_pass"]),
        "coverage_judged": len(coverage_rows),
        "coverage_rate_pct": pct(
            sum(1 for r in coverage_rows if r["coverage_pass"]), len(coverage_rows)
        ),
        "hallucination": len(halluc_rows),
        "hallucination_rate_pct": pct(len(halluc_rows), len(judged)),
        "fabrication_events": sum(1 for r in judged if r.get("fabrication")),
    }


def print_summary(title: str, summary: dict) -> None:
    log(
        f"  {title}: 判分 {summary['judged']}"
        f" | 意图命中 {summary['intent_hit']}/{summary['intent_judged']}"
        f" ({summary['intent_rate_pct']}%)"
        f" | scope {summary['scope_hit']}/{summary['scope_judged']}"
        f" ({summary['scope_rate_pct']}%)"
        f" | 证据覆盖 {summary['coverage_pass']}/{summary['coverage_judged']}"
        f" ({summary['coverage_rate_pct']}%)"
        f" | 幻觉 {summary['hallucination']}/{summary['judged']}"
        f" ({summary['hallucination_rate_pct']}%)"
        f" | 编造闸 {summary['fabrication_events']}"
        f" | 传输错误 {summary['transport_errors']}"
    )


def git_commit() -> str | None:
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            timeout=5,
        )
        return out.stdout.strip() or None
    except (OSError, subprocess.SubprocessError):
        return None


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except AttributeError:
        pass
    ap = argparse.ArgumentParser(description="AI 助手端到端评测 runner（ADR-421 P0）")
    ap.add_argument("--cases", type=Path, default=DEFAULT_CASES, help="用例 JSONL 路径")
    ap.add_argument("--check", action="store_true", help="只做 schema 校验（CI 用）")
    ap.add_argument("--url", default="http://127.0.0.1:8080", help="服务端 base URL")
    ap.add_argument("--token", default=os.environ.get("LOY_EVAL_TOKEN"), help="JWT Bearer token（live 必填；可用环境变量 LOY_EVAL_TOKEN 传入，避免进 argv）")
    ap.add_argument("--profile-id", help="BYOK 模型档案 id（live 必填）")
    ap.add_argument("--only", help="只跑指定 id（逗号分隔）")
    ap.add_argument("--limit", type=int, default=0, help="最多跑 N 例（0 = 不限）")
    ap.add_argument("--include-draft", action="store_true", help="同时跑 draft/needs-label")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT, help="报告输出路径（不写磁盘用 -）")
    ap.add_argument("--timeout", type=float, default=300.0, help="单例超时秒数（默认 300，对齐服务端 TIMEOUT_MS）")
    ap.add_argument("--delay", type=float, default=1.5, help="用例间隔秒数（限速，默认 1.5）")
    ap.add_argument("--fail-on-hallucination", action="store_true", help="幻觉红线触发时退出码 4")
    args = ap.parse_args()

    cases, load_errors = load_cases(args.cases)
    errors = load_errors + validate_cases(cases, args.cases.name)
    if errors:
        log(f"✗ 用例校验失败（{len(errors)} 处）：")
        for item in errors:
            log(f"  - {item}")
        return 3
    log(f"✓ 用例校验通过：{len(cases)} 例（{args.cases}）")
    if args.check:
        counts: dict[str, int] = {}
        for case in cases:
            counts[case.get("status", "?")] = counts.get(case.get("status", "?"), 0) + 1
        log(f"  状态分布：{dict(sorted(counts.items()))}")
        return 0

    if not args.token or not args.profile_id:
        log("✗ live 运行需要 --token 与 --profile-id（BYOK 档案）")
        return 2
    selected = cases
    if args.only:
        wanted = {x.strip() for x in args.only.split(",") if x.strip()}
        selected = [c for c in selected if c.get("id") in wanted]
        missing = wanted - {c.get("id") for c in selected}
        if missing:
            log(f"✗ --only 未命中：{sorted(missing)}")
            return 2
    if not args.include_draft:
        selected = [c for c in selected if c.get("status") in JUDGED_STATUS]
        log(f"  只跑 labeled/frozen：{len(selected)} 例（--include-draft 可跑草稿）")
    if args.limit > 0:
        selected = selected[: args.limit]
    if not selected:
        log("✗ 没有可跑的用例（生产基线需先导入并标注，见 docs/evals/README.md §3）")
        return 2

    rows: list[dict] = []
    for index, case in enumerate(selected, 1):
        requires = case.get("requires") or []
        if requires and not isinstance(case.get("context"), dict):
            rows.append({"id": case.get("id"), "status": case.get("status"), "skipped": f"缺少 {requires}"})
            log(f"[{index}/{len(selected)}] {case.get('id')} SKIP（缺少 {requires}）")
            continue
        log(f"[{index}/{len(selected)}] {case.get('id')} … {case.get('question')}")
        result = run_one(args.url, args.token, args.profile_id, case, args.timeout)
        rows.append(result)
        if result.get("transport_error"):
            log(f"    ✗ 传输错误：{result['transport_error']}")
        else:
            flags = []
            if result.get("intent_pass") is not None:
                flags.append("intent✓" if result["intent_pass"] else "intent✗")
            if result.get("scope_pass") is not None:
                flags.append("scope✓" if result["scope_pass"] else "scope✗")
            if result.get("coverage_pass") is not None:
                flags.append("cover✓" if result["coverage_pass"] else "cover✗")
            if result.get("hallucination"):
                flags.append("HALLUC✗")
            if result.get("fabrication"):
                flags.append("FABRIC")
            log(f"    {' '.join(flags) or '—'}  {result['latency_ms']}ms")
        if args.delay > 0 and index < len(selected):
            time.sleep(args.delay)

    baseline_rows = [r for r in rows if r.get("status") in JUDGED_STATUS and not r.get("skipped")]
    draft_rows = [r for r in rows if r.get("status") not in JUDGED_STATUS and not r.get("skipped")]
    skipped = [r for r in rows if r.get("skipped")]
    summary_baseline = summarize(baseline_rows)
    summary_draft = summarize(draft_rows)
    log("\n=== 汇总 ===")
    print_summary("基线（labeled/frozen）", summary_baseline)
    if draft_rows:
        print_summary("草稿（仅参考）", summary_draft)
    if skipped:
        log(f"  跳过 {len(skipped)} 例：{[r['id'] for r in skipped]}")

    report = {
        "schema": "ai_eval_report_v1",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "git_commit": git_commit(),
        "cases_file": str(args.cases),
        "endpoint": args.url,
        "profile_id_masked": (args.profile_id[:8] + "…") if len(args.profile_id) > 9 else "***",
        "summary_baseline": summary_baseline,
        "summary_draft": summary_draft,
        "rows": rows,
    }
    if str(args.out) != "-":
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        log(f"  报告已写入：{args.out}")
    else:
        log(json.dumps(report, ensure_ascii=False, indent=2))

    if summary_baseline["transport_errors"] and summary_baseline["judged"] == 0:
        return 5
    if summary_baseline["transport_errors"]:
        return 6
    if args.fail_on_hallucination and summary_baseline["hallucination"] > 0:
        return 4
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
