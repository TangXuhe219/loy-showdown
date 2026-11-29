#!/usr/bin/env python3
"""从能力缺口台账导出 AI 评测候选用例（ADR-421 P0）。

数据源（二选一）：
  1. `--in export.json`：离线导出文件（管理端 `GET /admin/ai/capability-gaps` 的原样响应或裸 gaps 数组）；
  2. `--url + --admin-token`：在线拉取（管理员 JWT，生产环境执行）。

输出：`cases.prod.jsonl`（默认，**含用户问法原文，禁止入库**——`.gitignore` 已排除），
每行 `status: needs-label`，需人工标注 `expect.intent_in / points / must_not_entities`
（流程见 `docs/evals/README.md` §3）。

字段口径：台账行 = `CapabilityGapRow`（question_norm / intent / gap_kind / hit_count /
sample_question / first_seen_at / last_seen_at）。`sample_question` 为截断原文，优先用它。
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO_ROOT / "docs" / "evals" / "ai_assistant" / "cases.prod.jsonl"
VALID_KINDS = {"out_of_scope", "tool_empty", "answer_declined", "user_dislike"}


def log(msg: str) -> None:
    print(msg, flush=True)


def fetch_gaps(base_url: str, token: str, limit: int, timeout: float) -> dict:
    req = urllib.request.Request(
        base_url.rstrip("/") + f"/admin/ai/capability-gaps?limit={limit}",
        headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def load_gaps(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except AttributeError:
        pass
    ap = argparse.ArgumentParser(description="能力缺口台账 → 评测候选用例（ADR-421 P0）")
    source = ap.add_mutually_exclusive_group(required=True)
    source.add_argument("--in", dest="infile", type=Path, help="离线导出 JSON（响应或裸数组）")
    source.add_argument("--url", help="服务端 base URL（在线拉取）")
    ap.add_argument("--admin-token", help="管理员 JWT（在线拉取必填）")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT, help="输出 JSONL 路径")
    ap.add_argument("--limit", type=int, default=200, help="拉取条数（服务端上限 200）")
    ap.add_argument("--min-hits", type=int, default=1, help="最小命中次数过滤（默认 1）")
    ap.add_argument(
        "--kinds",
        default="",
        help="只看指定缺口类别（逗号分隔：out_of_scope,tool_empty,answer_declined,user_dislike）",
    )
    ap.add_argument("--timeout", type=float, default=60.0, help="在线拉取超时秒数")
    args = ap.parse_args()

    kinds = {x.strip() for x in args.kinds.split(",") if x.strip()}
    unknown = kinds - VALID_KINDS
    if unknown:
        log(f"✗ --kinds 含未知类别：{sorted(unknown)}（允许 {sorted(VALID_KINDS)}）")
        return 2

    if args.infile:
        try:
            payload = load_gaps(args.infile)
        except (OSError, json.JSONDecodeError) as exc:
            log(f"✗ 读取导出文件失败：{exc}")
            return 2
    else:
        if not args.admin_token:
            log("✗ --url 模式需要 --admin-token")
            return 2
        try:
            payload = fetch_gaps(args.url, args.admin_token, args.limit, args.timeout)
        except urllib.error.HTTPError as exc:
            log(f"✗ 拉取失败：HTTP {exc.code}（需管理员权限）")
            return 2
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            log(f"✗ 拉取失败：{type(exc).__name__}: {exc}")
            return 2

    gaps = payload.get("gaps") if isinstance(payload, dict) else payload
    if not isinstance(gaps, list):
        log("✗ 无法识别的导出结构：需要 {gaps:[...]} 或裸数组")
        return 2

    filtered = []
    for gap in gaps:
        if not isinstance(gap, dict):
            continue
        kind = str(gap.get("gap_kind") or "")
        if kinds and kind not in kinds:
            continue
        try:
            hits = int(gap.get("hit_count") or 0)
        except (TypeError, ValueError):
            hits = 0
        if hits < args.min_hits:
            continue
        question = str(gap.get("sample_question") or gap.get("question_norm") or "").strip()
        if not question:
            continue
        filtered.append((hits, kind, gap, question))

    filtered.sort(key=lambda item: (-item[0], item[1]))
    cases = []
    for index, (hits, kind, gap, question) in enumerate(filtered, 1):
        intent = str(gap.get("intent") or "")
        # out_of_scope 的期望意图是确定的；其余留空待人工标注（不猜）。
        intent_in = ["out_of_scope"] if intent == "out_of_scope" else []
        cases.append(
            {
                "id": f"EV-PROD-{index:03d}",
                "status": "needs-label",
                "source": "prod-gap",
                "question": question,
                "gap_kind": kind,
                "hits": hits,
                "expect": {"intent_in": intent_in, "points": [], "must_not_entities": []},
                "notes": (
                    f"台账 intent={intent or '?'} gap_kind={kind or '?'} hits={hits}"
                    f" first_seen={gap.get('first_seen_at', '?')}"
                ),
            }
        )

    if not cases:
        log("✗ 过滤后没有可用缺口（放宽 --min-hits / --kinds，或台账为空）")
        return 2

    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf-8", newline="\n") as fh:
        for case in cases:
            fh.write(json.dumps(case, ensure_ascii=False) + "\n")

    by_kind: dict[str, int] = {}
    for case in cases:
        by_kind[case["gap_kind"] or "?"] = by_kind.get(case["gap_kind"] or "?", 0) + 1
    log(f"✓ 已生成 {len(cases)} 例 → {args.out}")
    log(f"  缺口类别分布：{dict(sorted(by_kind.items()))}")
    log("  ⚠️ 下一步：逐条人工标注（status → labeled），流程见 docs/evals/README.md §3")
    log("  ⚠️ 本文件含用户问法原文，默认路径已 .gitignore；提交前必须脱敏改写。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
