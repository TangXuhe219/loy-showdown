#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""NAS 归档候选扫描（ADR-309）。

用法（仓库根执行）：
    python tools/archive/candidates.py                 # 全量报告（文本表）
    python tools/archive/candidates.py --summary       # 一行摘要（checkpoint 用）
    python tools/archive/candidates.py --format md     # Markdown 表格
    python tools/archive/candidates.py --strict        # 存在「待定」即退出 1

只读扫描：不移动 / 不删除 / 不上传任何文件（D6：破坏性动作须人确认）。
判定来自 `docs/ops/archive-policy.json`（首命中生效，fnmatch 大小写敏感，跨平台一致）；
未命中 = 「待定」，必须显式补一条判定——禁止让「没人决定」变成「默认忽略」。

纳入报告的两类：
  1. 判定 = archive（无论体量）；
  2. 判定 = undecided 且体量超阈值（已入库 ≥ large_tracked_mb；未跟踪 ≥ undecided_untracked_kb
     —— 否则新建的几百字节文档也会被当成「数据」刷屏）。

✅ 符合 L1-001~020，L2-001~018（运维工具层；L1-019 待定必须显式 / L1-016 策略单一真相源）
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
POLICY_PATH = REPO / "docs" / "ops" / "archive-policy.json"

VERDICT_LABEL = {
    "archive": "建议归档",
    "archive_bulk": "裸归档",
    "undecided": "待定",
    "keep": "留 git",
    "gitignore": "不入库",
}


def _git(*args: str) -> bytes:
    proc = subprocess.run(
        ["git", "-c", "core.quotepath=false", *args],
        cwd=str(REPO),
        capture_output=True,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} 失败：{proc.stderr.decode('utf-8', 'replace').strip()}")
    return proc.stdout


def _paths(raw: bytes) -> list[str]:
    return [p.decode("utf-8", "surrogateescape") for p in raw.split(b"\0") if p]


def load_policy() -> tuple[int, int, list[dict]]:
    data = json.loads(POLICY_PATH.read_text(encoding="utf-8-sig"))
    tracked_floor = int(float(data.get("large_tracked_mb", 2.0)) * 1024 * 1024)
    untracked_floor = int(float(data.get("undecided_untracked_kb", 256)) * 1024)
    return tracked_floor, untracked_floor, list(data.get("rules", []))


def verdict_for(path: str, rules: list[dict]) -> tuple[str, str, str]:
    for rule in rules:
        if fnmatch.fnmatchcase(path, rule.get("pattern", "")):
            return rule.get("verdict", "undecided"), rule.get("reason", ""), rule.get("pattern", "")
    return "undecided", "策略表未命中", ""


def _size(path: str) -> int:
    try:
        return (REPO / path).stat().st_size
    except OSError:
        return 0


def _human(bytes_: int) -> str:
    if bytes_ >= 1024 * 1024:
        return f"{bytes_ / 1048576:.1f}MB"
    if bytes_ >= 1024:
        return f"{bytes_ / 1024:.0f}KB"
    return f"{bytes_}B"


def action_for(verdict: str, tracked: bool) -> str:
    if verdict == "archive":
        return "git rm --cached + 入 NAS + manifest" if tracked else "入 NAS + manifest（nas_path 不写 PENDING）"
    if verdict == "archive_bulk":
        return "git rm --cached + 入 NAS（裸归档，无需 manifest）" if tracked else "入 NAS（裸归档）"
    if verdict == "undecided":
        return "在 docs/ops/archive-policy.json 补一条判定"
    return ""


def collect() -> list[dict]:
    tracked_floor, untracked_floor, rules = load_policy()
    rows: list[dict] = []

    for path in _paths(_git("ls-files", "-z")):
        verdict, reason, pattern = verdict_for(path, rules)
        size = _size(path)
        if verdict in ("archive", "archive_bulk") or (verdict == "undecided" and size >= tracked_floor):
            rows.append({
                "path": path, "tracked": True, "bytes": size,
                "verdict": verdict, "reason": reason, "pattern": pattern,
                "action": action_for(verdict, True),
            })

    for path in _paths(_git("ls-files", "--others", "--exclude-standard", "-z")):
        verdict, reason, pattern = verdict_for(path, rules)
        size = _size(path)
        if verdict in ("archive", "archive_bulk") or (verdict == "undecided" and size >= untracked_floor):
            rows.append({
                "path": path, "tracked": False, "bytes": size,
                "verdict": verdict, "reason": reason, "pattern": pattern,
                "action": action_for(verdict, False),
            })

    return aggregate(rows)


def aggregate(rows: list[dict]) -> list[dict]:
    """同一条策略命中 4 个以上文件时折叠成一行（calib_frames 这类几十个 3.7MB 的包会刷屏）。"""
    groups: dict[tuple, list[dict]] = {}
    for row in rows:
        groups.setdefault((row["verdict"], row["pattern"], row["tracked"]), []).append(row)

    out: list[dict] = []
    for (verdict, pattern, _tracked), items in groups.items():
        if pattern and len(items) >= 4:
            sample = max(items, key=lambda i: i["bytes"])["path"]
            out.append({
                "path": f"{pattern}（{len(items)} 个文件，例：{sample}）",
                "tracked": items[0]["tracked"],
                "bytes": sum(i["bytes"] for i in items),
                "verdict": verdict,
                "reason": items[0]["reason"],
                "action": items[0]["action"],
            })
        else:
            out.extend(items)

    out.sort(key=lambda r: ({"archive": 0, "archive_bulk": 1, "undecided": 2}.get(r["verdict"], 3),
                            -r["bytes"], r["path"]))
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="NAS 归档候选扫描（只读）")
    ap.add_argument("--summary", action="store_true", help="只打一行摘要（checkpoint 用）")
    ap.add_argument("--format", choices=("text", "md"), default="text")
    ap.add_argument("--strict", action="store_true", help="存在「待定」即退出 1")
    args = ap.parse_args()

    if not POLICY_PATH.exists():
        print(f"[error] 策略表缺失：{POLICY_PATH}", file=sys.stderr)
        return 1

    rows = collect()
    archive = [r for r in rows if r["verdict"] == "archive"]
    bulk = [r for r in rows if r["verdict"] == "archive_bulk"]
    undecided = [r for r in rows if r["verdict"] == "undecided"]

    if args.summary:
        print(f"NAS 归档候选 {len(rows)}（需 manifest {len(archive)} / 裸归档 {len(bulk)} / 待定 {len(undecided)}）"
              f"  详查: python tools/archive/candidates.py")
        if undecided:
            print("  待定: " + ", ".join(r["path"] for r in undecided[:5])
                  + (" …" if len(undecided) > 5 else ""))
        return 1 if (args.strict and undecided) else 0

    if args.format == "md":
        print("| 路径 | 现状 | 体量 | 判定 | 理由 | 建议动作 |")
        print("|---|---|---:|---|---|---|")
        for r in rows:
            print(f"| `{r['path']}` | {'已入库' if r['tracked'] else '未跟踪'} | {_human(r['bytes'])} | "
                  f"{VERDICT_LABEL[r['verdict']]} | {r['reason']} | {r['action']} |")
    else:
        print(f"{'判定':<8}{'现状':<8}{'体量':>9}  路径 / 理由")
        for r in rows:
            state = "已入库" if r["tracked"] else "未跟踪"
            print(f"{VERDICT_LABEL[r['verdict']]:<8}{state:<8}{_human(r['bytes']):>9}  {r['path']}")
            print(f"{'':<26}└ {r['reason']} → {r['action']}" if r["action"] else f"{'':<26}└ {r['reason']}")

    print()
    print(f"合计 {len(rows)} 条：需 manifest {len(archive)} / 裸归档 {len(bulk)} / 待定 {len(undecided)}"
          f"{'（--strict 下退出 1）' if args.strict and undecided else ''}")
    return 1 if (args.strict and undecided) else 0


if __name__ == "__main__":
    sys.exit(main())
