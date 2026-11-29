#!/usr/bin/env python3
"""拉取 Beta 账本上传（ADR-172 数据管道）。

依赖服务端 `GET /admin/ledger-uploads`（admin JWT）：
    GET 列表：/admin/ledger-uploads?page=N&page_size=100[&account_id=...&ledger_id=...]
    GET 下载：/admin/ledger-uploads/{account_id}/{ledger_id}

用法：
    python tools/pull_ledger_uploads.py \
        --base-url https://admin.loyshowdown.com/api \
        --token "$LOY_ADMIN_TOKEN" \
        --out ledger_uploads/20261020 \
        --extract

输出：
    <out>/<account_id>/<ledger_id>.zip
    <out>/index.json
    （--extract 时额外解压到 <out>/<account_id>/<ledger_id>/，已做路径穿越校验）

只读远端；网络目标校验与 reports puller 同口径（官方 HTTPS；loopback 需 --allow-local）。
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import re
import shutil
import sys
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pull_assistant_reports import validate_base_url  # noqa: E402


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def http_json(url: str, token: str) -> Any:
    req = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {token}", "Accept": "application/json",
                 "User-Agent": "loy-ledger-puller/1"},
    )
    try:
        with _OPENER.open(req, timeout=60) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if 300 <= exc.code < 400:
            raise SystemExit(f"[http] 拒绝重定向（{exc.code}）") from exc
        body = exc.read().decode("utf-8", "replace")[:300]
        raise SystemExit(f"[http] {exc.code} {url}：{body}") from exc
    except urllib.error.URLError as exc:
        raise SystemExit(f"[net] 无法连接 {url}：{exc.reason}") from exc


def http_download(url: str, token: str, dest: Path) -> str:
    req = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {token}", "Accept": "application/zip",
                 "User-Agent": "loy-ledger-puller/1"},
    )
    sha = hashlib.sha256()
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        with _OPENER.open(req, timeout=180) as resp, dest.open("wb") as out:
            while True:
                chunk = resp.read(1024 * 1024)
                if not chunk:
                    break
                sha.update(chunk)
                out.write(chunk)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", "replace")[:300]
        raise SystemExit(f"[http] {exc.code} {url}：{body}") from exc
    except urllib.error.URLError as exc:
        raise SystemExit(f"[net] 无法连接 {url}：{exc.reason}") from exc
    return sha.hexdigest()


def safe_extract(zip_path: Path, dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    root = dest.resolve()
    with zipfile.ZipFile(zip_path) as zf:
        for member in zf.infolist():
            target = (dest / member.filename).resolve()
            if root != target and root not in target.parents:
                raise SystemExit(f"[zip] 拒绝路径穿越：{member.filename}")
        for member in zf.infolist():
            target = (dest / member.filename).resolve()
            if member.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(member) as src, target.open("wb") as out:
                shutil.copyfileobj(src, out)


def safe_name(raw: str) -> str:
    cleaned = re.sub(r"[^0-9A-Za-z._-]+", "_", raw).strip("._")
    return cleaned[:128] or "unknown"


def main() -> int:
    parser = argparse.ArgumentParser(description="拉取 Beta 账本上传（ADR-172）")
    parser.add_argument("--base-url", default=os.environ.get("LOY_API_BASE", ""))
    parser.add_argument("--token", default=os.environ.get("LOY_ADMIN_TOKEN", ""))
    parser.add_argument("--allow-local", action="store_true", help="允许 loopback")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--account-id", default=None)
    parser.add_argument("--ledger-id", default=None)
    parser.add_argument("--page-size", type=int, default=100)
    parser.add_argument("--max-pages", type=int, default=100)
    parser.add_argument("--extract", action="store_true")
    args = parser.parse_args()

    if not args.base_url:
        raise SystemExit("缺少 --base-url（或 LOY_API_BASE）")
    if not args.token:
        raise SystemExit("缺少 --token（或 LOY_ADMIN_TOKEN）")
    base = validate_base_url(args.base_url, args.allow_local)

    entries: list[dict[str, Any]] = []
    page = 1
    while page <= args.max_pages:
        params = {"page": page, "page_size": max(1, min(args.page_size, 200))}
        if args.account_id:
            params["account_id"] = args.account_id
        if args.ledger_id:
            params["ledger_id"] = args.ledger_id
        data = http_json(f"{base}/admin/ledger-uploads?{urllib.parse.urlencode(params)}", args.token)
        rows = data.get("uploads") if isinstance(data, dict) else None
        if not isinstance(rows, list) or not rows:
            break
        entries.extend([r for r in rows if isinstance(r, dict)])
        total = int(data.get("total") or 0)
        if len(entries) >= total:
            break
        page += 1

    args.out.mkdir(parents=True, exist_ok=True)
    index: list[dict[str, Any]] = []
    ok = 0
    failed = 0
    for row in entries:
        account = str(row.get("account_id") or "")
        ledger = str(row.get("ledger_id") or "")
        if not account or not ledger:
            continue
        account_dir = safe_name(account)
        ledger_file = safe_name(ledger)
        dest = args.out / account_dir / f"{ledger_file}.zip"
        url = f"{base}/admin/ledger-uploads/{urllib.parse.quote(account)}/{urllib.parse.quote(ledger)}"
        try:
            sha = http_download(url, args.token, dest)
            expected = str(row.get("sha256") or "")
            verified = not expected or expected.lower() == sha.lower()
            if args.extract:
                safe_extract(dest, args.out / account_dir / ledger_file)
            index.append({**row, "path": str(dest), "downloadedSha256": sha, "shaVerified": verified})
            ok += 1
            print(f"[ok] {account[:8]}…/{ledger} {dest.stat().st_size} B sha={sha[:12]}… verified={verified}")
        except SystemExit as exc:
            failed += 1
            print(f"[fail] {account[:8]}…/{ledger}: {exc}", file=sys.stderr)

    (args.out / "index.json").write_text(
        json.dumps(
            {"pulledAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
             "count": len(index), "uploads": index},
            ensure_ascii=False, indent=2,
        ),
        encoding="utf-8",
    )
    print(f"[done] 列表 {len(entries)} / 下载成功 {ok} / 失败 {failed} → {args.out}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
