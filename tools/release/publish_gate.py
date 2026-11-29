#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""发布闸：**发生产通道前，这车到底验没验过**（ADR-318 P1）。

为什么要有（2026-11-09 实例）：
  1.0.28 / 1.0.27+32 为修「版本线被内部号顶掉」直接发了生产通道（R2 + app-releases +
  /api/app/latest），整包实机复验还没做。修通道本身没错，但流程上**没有任何地方会问
  「这车验过吗」**——所以它只能靠人记得。本工具把这句话变成一条退出码。

判定（不追求 100% 验完，只拦「一个绿的都没有」）：
  - 该平台/版本在 `docs/verify/generated/queue.json` 里找不到构建 ⇒ 无凭据，需授权；
  - 有 FAIL ⇒ 需授权（先把失败项说清楚）；
  - 一条 PASS 都没有 ⇒ 需授权；
  - 至少一条 PASS 且无 FAIL ⇒ 放行。
  授权 = `--allow-unverified "REASON"`，理由非空且 ≥8 字，写进
  `docs/deploy/trains/allow_unverified.jsonl`（append-only，发版后可查）。

两条使用路径：
  1. 脚本内联（推荐）：`publish_desktop_beta.py` / `release_apk.ps1` 上传前调用本模块；
  2. 事后审计：`--audit` 扫 `deploy/releases/*.json`，列出「已部署但零验证」的车
     ——手工 `aws s3 cp` 绕过脚本也逃不掉周会。

用法：
    python tools/release/publish_gate.py --platform windows --version 1.0.28
    python tools/release/publish_gate.py --platform android --version 1.0.27 \\
        --allow-unverified "修发布通道：内部 1.0.34 泄漏进 app_releases，零真实安装"
    python tools/release/publish_gate.py --audit          # 审计已有部署（只读）

退出码：0 放行 / 2 拦截 / 3 配置错误（queue.json 缺失等）。

✅ 符合 ADR-318 §6.3（绿/红/半成品上车规则）、L1-019（无凭据=阻断并要求写明理由，不静默放行）。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from collections import Counter
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
QUEUE_PATH = REPO / "docs" / "verify" / "generated" / "queue.json"
TRAINS_DIR = REPO / "docs" / "deploy" / "trains"
RELEASES_DIR = REPO / "deploy" / "releases"
AUTH_LOG = TRAINS_DIR / "allow_unverified.jsonl"
MIN_REASON = 8


def _load_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError):
        return None


def build_state(platform: str, version: str) -> dict | None:
    """在验证队列里找这个平台+版本的构建，返回状态统计；找不到返回 None。"""
    queue = _load_json(QUEUE_PATH)
    if not queue:
        return None
    for build in queue.get("builds") or []:
        same_platform = str(build.get("platform", "")).strip() == platform
        same_version = str(build.get("version", "")).strip().lstrip("v") == version
        if same_platform and same_version:
            states: list[str] = []
            for run in build.get("runs") or []:
                for item in run.get("items") or []:
                    states.append(str(item.get("state", "")))
            counts = Counter(states)
            return {
                "build_id": build.get("id", ""),
                "status": build.get("status", ""),
                "counts": dict(counts),
                "total": len(states),
                "fail_ids": [
                    item.get("id", "")
                    for run in build.get("runs") or []
                    for item in run.get("items") or []
                    if str(item.get("state")) == "fail"
                ],
            }
    return None


def train_for(platform: str, version: str) -> dict | None:
    """按平台+版本找车记录（车记录里的 artifacts 不带 version，只能靠 artifacts/build_info 反查）。"""
    for path in sorted(TRAINS_DIR.glob("T-*.json")):
        data = _load_json(path)
        if not data or platform not in (data.get("platforms") or []):
            continue
        blob = json.dumps(data, ensure_ascii=False)
        if f'"{version}"' in blob or f"-{version}-" in blob or f"_{version}_" in blob:
            return data
    return None


def append_authorization(record: dict) -> None:
    TRAINS_DIR.mkdir(parents=True, exist_ok=True)
    line = json.dumps(record, ensure_ascii=False) + "\n"
    with AUTH_LOG.open("a", encoding="utf-8", newline="\n") as handle:
        handle.write(line)
        handle.flush()


def authorized_pairs() -> set[tuple[str, str]]:
    """已显式授权过的 (平台, 版本)。审计据此区分「零验证但有说法」与「零验证且没人管」。"""
    out: set[tuple[str, str]] = set()
    if not AUTH_LOG.exists():
        return out
    for line in AUTH_LOG.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rec = json.loads(line)
        except json.JSONDecodeError:
            continue
        out.add((str(rec.get("platform", "")), str(rec.get("version", ""))))
    return out


def decide(state: dict | None, reason: str) -> tuple[bool, str]:
    if state is None:
        return False, "验证队列里找不到该平台/版本的构建 ⇒ 无凭据"
    counts = state["counts"]
    if counts.get("fail"):
        return False, f"有 {counts['fail']} 条验证 FAIL（{', '.join(state['fail_ids'][:3])}…）"
    if not counts.get("pass"):
        return False, f"一条 PASS 都没有（共 {state['total']} 条：{counts or '空'}）"
    return True, f"至少一条 PASS 且无 FAIL（{counts.get('pass')}/{state['total']} 绿）"


def run_gate(platform: str, version: str, reason: str, artifact: str, by: str) -> int:
    state = build_state(platform, version)
    train = train_for(platform, version)
    ok, why = decide(state, reason)

    print(f"[gate] {platform} {version}")
    if state:
        print(f"  验证队列：{state['build_id']}（{state['status']}）· {state['counts']}")
    else:
        print("  验证队列：（无对应构建）")
    print(f"  车次：{train.get('train_id') if train else '（无）'}"
          f"{' · ' + str(train.get('status')) if train else ''}")
    verdict_text = "放行" if ok else ("拦截（已授权放行）" if reason else "拦截")
    print(f"  判定：{verdict_text} —— {why}")

    if ok and not reason:
        return 0
    if not ok and not reason:
        sys.stdout.flush()
        print("\n[blocked] 除非显式授权，否则不发生产通道：", file=sys.stderr)
        print(f'  --allow-unverified "为什么允许未验就发（≥{MIN_REASON} 字，写清风险与回滚）"', file=sys.stderr)
        return 2
    if len(reason.strip()) < MIN_REASON:
        sys.stdout.flush()
        print(f"\n[config] 授权理由太短（<{MIN_REASON} 字）：{reason!r}", file=sys.stderr)
        return 3

    record = {
        "date": dt.date.today().isoformat(),
        "time": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "platform": platform,
        "version": version,
        "train_id": (train or {}).get("train_id"),
        "commit": (train or {}).get("commit"),
        "artifact": artifact,
        "reason": reason.strip(),
        "by": by,
        "queue": (state or {}).get("counts"),
        "verdict": "allowed_with_reason",
    }
    append_authorization(record)
    try:
        shown = AUTH_LOG.relative_to(REPO).as_posix()
    except ValueError:
        shown = AUTH_LOG.as_posix()
    print(f"\n[warn] 已记授权：{shown}")
    print(f"  理由：{reason.strip()}")
    return 0


def audit(all_platforms: bool = False) -> int:
    """扫已部署快照：哪些车「部署过但零验证」。只读，不发版。

    默认只看客户端整包（windows/android）——web/server 的准入由 `verify.py` 的谓词负责，
    把它们混进来会让「零验证」变成噪音（历史几十次部署都会被点名）。
    """
    client = {"windows", "android"}
    authorized = authorized_pairs()
    rows = []
    for path in sorted(RELEASES_DIR.glob("*.json")):
        snap = _load_json(path)
        if not snap:
            continue
        for platform, comp in (snap.get("components") or {}).items():
            if not isinstance(comp, dict) or not comp.get("deployed"):
                continue
            if not all_platforms and platform not in client:
                continue
            version = str(comp.get("version", "")).strip().lstrip("v")
            if not version:
                continue
            state = build_state(platform, version)
            counts = (state or {}).get("counts") or {}
            rows.append({
                "release": snap.get("id", path.stem),
                "platform": platform,
                "version": version,
                "pass": counts.get("pass", 0),
                "fail": counts.get("fail", 0),
                "total": (state or {}).get("total", 0),
                "known": state is not None,
                "authorized": (platform, version) in authorized,
            })
    if not rows:
        print("（deploy/releases/ 里没有已部署组件）")
        return 0
    gaps = [r for r in rows if r["known"] and r["pass"] == 0 and r["fail"] == 0 and not r["authorized"]]
    fails = [r for r in rows if r["known"] and r["fail"]]
    legacy = [r for r in rows if not r["known"]]
    excused = [r for r in rows if r["known"] and r["pass"] == 0 and r["fail"] == 0 and r["authorized"]]
    print("| 发布快照 | 平台 | 版本 | PASS | FAIL | 总 | 验证队列 | 授权 |")
    print("|---|---|---|---:|---:|---:|---|---|")
    for row in rows:
        print(f"| {row['release']} | {row['platform']} | {row['version']} | "
              f"{row['pass']} | {row['fail']} | {row['total']} | "
              f"{'有' if row['known'] else '无'} | {'是' if row['authorized'] else '否'} |")
    print(f"\n共 {len(rows)} 个客户端部署：**{len(gaps)} 个零验证且未授权**、{len(fails)} 个有 FAIL、"
          f"{len(excused)} 个零验证但有授权、{len(legacy)} 个早于验证机制（无法回溯，不追认）。")
    for row in gaps:
        print(f"  - 零验证：{row['release']} · {row['platform']} {row['version']}（{row['total']} 条全 pending）")
    for row in fails:
        print(f"  - 有 FAIL：{row['release']} · {row['platform']} {row['version']}（{row['fail']} 条）")
    if gaps or fails:
        sys.stdout.flush()
        print("[audit] 补跑远征单（plan.py --gen → --record）或补授权理由（publish_gate.py --allow-unverified）。",
              file=sys.stderr)
        return 1
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="发布闸：发生产通道前确认这车验过（ADR-318）")
    ap.add_argument("--platform", choices=["windows", "android", "web", "server"])
    ap.add_argument("--version", default="")
    ap.add_argument("--artifact", default="", help="产物路径（写进授权记录，便于反查）")
    ap.add_argument("--allow-unverified", default="", metavar="REASON",
                    help="显式授权未验发布；理由 ≥8 字，会 append 到 allow_unverified.jsonl")
    ap.add_argument("--by", default="user", help="授权人（默认 user）")
    ap.add_argument("--audit", action="store_true", help="审计已有部署（只读）")
    ap.add_argument("--all-platforms", action="store_true", help="审计时连 web/server 一起看")
    args = ap.parse_args()

    if args.audit:
        return audit(args.all_platforms)
    if not args.platform or not args.version.strip():
        ap.error("必须给 --platform 与 --version（或 --audit）")
    return run_gate(args.platform, args.version.strip().lstrip("v"),
                    args.allow_unverified, args.artifact, args.by)


if __name__ == "__main__":
    raise SystemExit(main())
