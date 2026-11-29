#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""技能校准反馈导出器（ADR-115 P1，2026-10-18）。

用途：调用管理端只读导出端点，把 `skill_score_feedback` 的理由原文保存为 TSV / JSONL，
供离线审阅与词簇分析；同时产出 `.meta.json` manifest（筛选条件/行数/导出时间）。

为什么走管理端 API 而不是直连库：
  - 服务端已 join 权威库技能名，输出带 `skill_name`，且筛选口径与看板完全一致；
  - 管理端端点本身 `require_admin`，权限与审计面单点；
  - 避免本工具持有数据库凭据（L1-019 更少的敏感面）。
  需要直连库做自定义 SQL 时，请用运维侧只读账号在服务器上自行导出，不经本脚本。

安全口径（Mimosa 复核后）：
  - API host 必须在白名单（默认 loyshowdown.com；本机调试允许 localhost/127.0.0.1）；
  - 非本机 host 解析出的 IP 必须是公网地址；
  - 禁止 HTTP 重定向（防 3xx 跳内网）——与 deploy_skill_feedback.py 的 SSRF 防护同口径。

隐私口径：导出含 `user_id`（管理端/运维分析需要去重与追溯）；文件按管理端数据对待，
不得公开分发。

用法：
  python tools/export_skill_feedback.py --token "$LOY_ADMIN_TOKEN" --out skill_feedback.tsv
  python tools/export_skill_feedback.py --token ... --out fb.jsonl --verdict low --has-reason
  python tools/export_skill_feedback.py --token ... --out fb.tsv --skill-id 7120290 --q 伤害

令牌 = admin_web 登录后的 access_token（localStorage `loy_admin_access_token`）。
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import os
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_API = "https://loyshowdown.com/api"
ALLOWED_API_HOSTS = {"loyshowdown.com", "localhost", "127.0.0.1"}
HEADER = [
    "skill_id",
    "skill_name",
    "verdict",
    "reason",
    "seen_score",
    "seen_version",
    "source",
    "user_id",
    "created_at",
    "updated_at",
]


def die(msg: str) -> None:
    print(f"[error] {msg}", file=sys.stderr)
    raise SystemExit(1)


def clean_cell(value) -> str:
    if value is None:
        return ""
    return str(value).replace("\t", " ").replace("\r", " ").replace("\n", " ")


def write_rows(rows: list[dict], out_path: Path, fmt: str) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "jsonl":
        with out_path.open("w", encoding="utf-8", newline="\n") as f:
            for row in rows:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
        return
    # TSV 带 BOM：Excel 直接双击打开不乱码（与 /admin/skill-feedback/export 同口径）。
    with out_path.open("w", encoding="utf-8-sig", newline="\n") as f:
        f.write("\t".join(HEADER) + "\n")
        for row in rows:
            f.write("\t".join(clean_cell(row.get(k)) for k in HEADER) + "\n")


def write_manifest(out_path: Path, query: dict, count: int) -> None:
    meta = {
        "source": "admin_api",
        "query": query,
        "row_count": count,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "note": "含 user_id，按管理端数据保管；理由文本只进分析，不进公式回流（ADR-115 §六）。",
    }
    out_path.with_suffix(out_path.suffix + ".meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """禁止自动重定向：目标必须一次命中白名单域，防 3xx 跳内网。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: N802
        return None


def validate_api_base(raw: str) -> str:
    """API 目标校验：scheme + host 白名单 + 公网 IP；返回去掉尾斜杠的 base。"""
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ("https", "http"):
        die("--api-base 必须是 http(s) URL")
    if parsed.username or parsed.password:
        die("--api-base 不允许携带账号密码")
    host = parsed.hostname or ""
    if host not in ALLOWED_API_HOSTS:
        die(f"--api-base host 不在白名单 {sorted(ALLOWED_API_HOSTS)}: {host!r}")
    if parsed.scheme == "http" and host not in ("localhost", "127.0.0.1"):
        die("非本机 API 必须使用 https")
    if host not in ("localhost", "127.0.0.1"):
        try:
            infos = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
        except OSError as e:
            die(f"API host 解析失败: {e}")
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            if (ip.is_private or ip.is_loopback or ip.is_link_local
                    or ip.is_reserved or ip.is_multicast):
                die(f"API host 解析到非公网地址，拒绝请求: {ip}")
    return raw.rstrip("/")


def build_query(args: argparse.Namespace) -> dict[str, str]:
    params: dict[str, str] = {}
    if args.skill_id is not None:
        params["skill_id"] = str(args.skill_id)
    if args.verdict:
        params["verdict"] = args.verdict
    if args.source:
        params["source"] = args.source
    if args.has_reason is not None:
        params["has_reason"] = "true" if args.has_reason else "false"
    if args.q:
        params["q"] = args.q
    if args.user_id:
        params["user_id"] = args.user_id
    return params


def fetch_api(token: str, api_base: str, params: dict[str, str]) -> list[dict]:
    base = validate_api_base(api_base)
    url = base + "/admin/skill-feedback/export"
    if params:
        url += "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(req, timeout=60) as resp:
            body = resp.read()
    except urllib.error.HTTPError as e:
        die(f"管理端 API 返回 {e.code}: {e.read()[:300].decode('utf-8', 'replace')}")
    except urllib.error.URLError as e:
        die(f"管理端 API 连接失败: {e}")

    # 管理端直接回 TSV（带 BOM）；这里解析成行再统一输出，便于 JSONL 转换与复核。
    text = body.decode("utf-8-sig")
    lines = [ln for ln in text.splitlines() if ln.strip()]
    if not lines:
        return []
    header = lines[0].split("\t")
    rows: list[dict] = []
    for line in lines[1:]:
        cells = line.split("\t")
        rows.append({k: (cells[i] if i < len(cells) else "") for i, k in enumerate(header)})
    return rows


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="导出技能校准反馈（ADR-115 P1，管理端 API）")
    p.add_argument("--api-base", default=DEFAULT_API, help=f"管理端 API 前缀（默认 {DEFAULT_API}）")
    p.add_argument("--token", help="管理端 access_token（或环境变量 LOY_ADMIN_TOKEN）")
    p.add_argument("--out", required=True, help="输出文件（.tsv / .jsonl）")
    p.add_argument("--format", choices=("tsv", "jsonl"), help="输出格式；缺省按扩展名推断")
    p.add_argument("--skill-id", type=int, help="只导出指定技能 id")
    p.add_argument("--verdict", choices=("low", "ok", "high"), help="三态筛选")
    p.add_argument("--source", choices=("daily", "spontaneous"), help="来源筛选")
    p.add_argument("--has-reason", dest="has_reason", action="store_true", default=None,
                   help="只看带理由")
    p.add_argument("--no-reason", dest="has_reason", action="store_false",
                   help="只看空理由")
    p.add_argument("--q", help="理由包含关键词")
    p.add_argument("--user-id", help="指定用户 id")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    token = args.token or os.environ.get("LOY_ADMIN_TOKEN", "")
    if not token:
        die("需要 --token 或环境变量 LOY_ADMIN_TOKEN（admin_web 登录后的 access_token）")

    out_path = Path(args.out)
    fmt = args.format or ("jsonl" if out_path.suffix.lower() == ".jsonl" else "tsv")
    params = build_query(args)
    rows = fetch_api(token, args.api_base, params)
    write_rows(rows, out_path, fmt)
    write_manifest(out_path, params, len(rows))
    print(f"[ok] {len(rows)} 行 → {out_path}（{fmt}）")
    print(f"[ok] manifest → {out_path}.meta.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
