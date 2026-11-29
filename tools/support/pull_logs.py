#!/usr/bin/env python3
"""拉取客户端「一键日志包」（ADR-365）。

依赖服务端：
    GET 列表：/admin/log-uploads?page=N&page_size=100[&account_id=...&upload_id=...]
    GET 下载：/admin/log-uploads/{account_id}/{upload_id}

用法：
    # 看最近有哪些包（不下载）
    python tools/support/pull_logs.py --list

    # 拉最新一包并解压（报障用户把回显编号发来后最常用）
    python tools/support/pull_logs.py --latest --extract

    # 按编号 / 账号 / 只拉某天之后
    python tools/support/pull_logs.py --upload-id 1732..._a1b2c3 --extract
    python tools/support/pull_logs.py --account-id <uuid> --since 2026-11-19 --extract

凭据（优先级：命令行 > 环境变量 > deploy/_admin_creds.env）：
    LOY_API_BASE（默认 https://admin.loyshowdown.com/api）
    LOY_ADMIN_TOKEN，或 LOY_ADMIN_USER + LOY_ADMIN_PASSWORD

输出：<out>/<account_id>/<upload_id>.zip + <out>/index.json
      （--extract 时解压到 <out>/<account_id>/<upload_id>/，已做路径穿越校验）
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import sys
import urllib.parse
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "tools"))
sys.path.insert(0, str(REPO_ROOT / "tools" / "errors"))

from pull_assistant_reports import validate_base_url  # noqa: E402
from pull_ledger_uploads import http_download, http_json, safe_name  # noqa: E402
from triage import CREDS_FILE, login, read_env_file  # noqa: E402

DEFAULT_BASE_URL = "https://admin.loyshowdown.com/api"


def pick(env_file: dict[str, str], *names: str) -> str:
    """命令行之外取值的优先级：环境变量 > 凭据文件。"""
    for name in names:
        value = os.environ.get(name, "").strip()
        if value:
            return value
    for name in names:
        value = (env_file.get(name) or "").strip()
        if value:
            return value
    return ""


def resolve_token(base_url: str, env_file: dict[str, str], explicit: str | None) -> str:
    token = (explicit or "").strip() or pick(env_file, "LOY_ADMIN_TOKEN")
    if token:
        return token
    user = pick(env_file, "LOY_ADMIN_USER")
    password = pick(env_file, "LOY_ADMIN_PASSWORD")
    if not user or not password:
        raise SystemExit(
            "缺少凭据：设置 LOY_ADMIN_TOKEN，或 LOY_ADMIN_USER + LOY_ADMIN_PASSWORD"
            f"（也可写入 {CREDS_FILE}）"
        )
    return login(base_url, user, password)


def fetch_rows(base_url: str, token: str, args: argparse.Namespace) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    page = 1
    while page <= args.max_pages:
        params: dict[str, Any] = {"page": page, "page_size": max(1, min(args.page_size, 200))}
        if args.account_id:
            params["account_id"] = args.account_id
        if args.upload_id:
            params["upload_id"] = args.upload_id
        data = http_json(
            f"{base_url}/admin/log-uploads?{urllib.parse.urlencode(params)}", token
        )
        items = data.get("uploads") if isinstance(data, dict) else None
        if not isinstance(items, list) or not items:
            break
        rows.extend([r for r in items if isinstance(r, dict)])
        total = int(data.get("total") or 0)
        if len(rows) >= total:
            break
        page += 1
    if args.since:
        rows = [r for r in rows if str(r.get("received_at") or "") >= args.since]
    return rows


def human_size(size: Any) -> str:
    try:
        n = float(size)
    except (TypeError, ValueError):
        return "-"
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f}{unit}" if unit == "B" else f"{n:.1f}{unit}"
        n /= 1024
    return f"{n:.1f}GB"


def print_table(rows: list[dict[str, Any]]) -> None:
    if not rows:
        print("（无匹配的日志包）")
        return
    print(f"{'received_at':24} {'account':10} {'upload_id':24} {'size':>8}  {'platform':8} version  ledger")
    for r in rows:
        print(
            f"{str(r.get('received_at') or '')[:23]:24} "
            f"{str(r.get('account_id') or '')[:8]:10} "
            f"{str(r.get('upload_id') or ''):24} "
            f"{human_size(r.get('size')):>8}  "
            f"{str(r.get('platform') or '-'):8} "
            f"{str(r.get('app_version') or '-'):8} "
            f"{str(r.get('ledger_id') or '-')}"
        )
        note = str(r.get("note") or "").strip()
        if note:
            print(f"{'':24} note: {note[:100]}")


def main() -> int:
    parser = argparse.ArgumentParser(description="拉取客户端一键日志包（ADR-365）")
    parser.add_argument("--base-url", default=None, help=f"默认 {DEFAULT_BASE_URL} 或 LOY_API_BASE")
    parser.add_argument("--token", default=None, help="admin JWT（默认读 LOY_ADMIN_TOKEN / 凭据文件）")
    parser.add_argument("--allow-local", action="store_true", help="允许 loopback（本地联调）")
    parser.add_argument("--list", action="store_true", help="只列清单，不下载")
    parser.add_argument("--latest", action="store_true", help="只下载最新一包")
    parser.add_argument("--upload-id", default=None)
    parser.add_argument("--account-id", default=None)
    parser.add_argument("--since", default=None, help="received_at >= YYYY-MM-DD（ISO 字符串前缀比较）")
    parser.add_argument("--page-size", type=int, default=100)
    parser.add_argument("--max-pages", type=int, default=50)
    parser.add_argument("--out", type=Path, default=None, help="默认 _tmp_logs/<UTC 时间戳>")
    parser.add_argument("--extract", action="store_true")
    args = parser.parse_args()

    env_file = read_env_file(CREDS_FILE)
    base_url = (args.base_url or "").strip() or pick(env_file, "LOY_API_BASE") or DEFAULT_BASE_URL
    base = validate_base_url(base_url, args.allow_local)
    token = resolve_token(base, env_file, args.token)

    rows = fetch_rows(base, token, args)
    if args.latest and rows:
        rows = rows[:1]
    if args.list:
        print_table(rows)
        return 0
    if not rows:
        print("[done] 无匹配的日志包（先用 --list 看看）")
        return 1

    out = args.out or (
        REPO_ROOT / "_tmp_logs" / datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    )
    out.mkdir(parents=True, exist_ok=True)
    index: list[dict[str, Any]] = []
    ok = 0
    failed = 0
    for row in rows:
        account = str(row.get("account_id") or "")
        upload = str(row.get("upload_id") or "")
        if not account or not upload:
            continue
        dest = out / safe_name(account) / f"{safe_name(upload)}.zip"
        url = (
            f"{base}/admin/log-uploads/"
            f"{urllib.parse.quote(account)}/{urllib.parse.quote(upload)}"
        )
        try:
            sha = http_download(url, token, dest)
            expected = str(row.get("sha256") or "")
            verified = not expected or expected.lower() == sha.lower()
            if args.extract:
                from pull_ledger_uploads import safe_extract

                safe_extract(dest, out / safe_name(account) / safe_name(upload))
            index.append({**row, "path": str(dest), "downloadedSha256": sha, "shaVerified": verified})
            ok += 1
            print(
                f"[ok] {account[:8]}…/{upload} {dest.stat().st_size} B "
                f"sha={sha[:12]}… verified={verified}"
            )
        except SystemExit as exc:
            failed += 1
            print(f"[fail] {account[:8]}…/{upload}: {exc}", file=sys.stderr)

    (out / "index.json").write_text(
        json.dumps(
            {
                "pulledAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "count": len(index),
                "uploads": index,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"[done] 匹配 {len(rows)} / 下载成功 {ok} / 失败 {failed} → {out}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
