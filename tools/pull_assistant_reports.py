#!/usr/bin/env python3
"""拉取悬浮助手「报错快照」（ADR-172 · Beta 批量诊断）。

数据源 = 现有管理端反馈列表（无需新接口）：

    GET {base}/admin/feedbacks?type=assistant_report&page=N&page_size=200

管理端列表已返回完整 `env_info`（报错 bundle 的 JSON 字符串）。本工具按时间窗分页拉取，
展开为独立报告文件，供 `tools/assistant_mechanism_audit.py --dir` 聚类归因。

用法：
    # 生产管理端（nginx /api 前缀剥掉后转发到 battle-server 8787）
    python tools/pull_assistant_reports.py \
        --base-url https://admin.loyshowdown.com/api \
        --token "$LOY_ADMIN_TOKEN" \
        --since 24h \
        --out reports/2026-10-20

    # 本机直连（需显式 --allow-local）
    python tools/pull_assistant_reports.py --base-url http://127.0.0.1:8787 --allow-local --token ... --since 2h

输出：
    <out>/reports/<feedback_id>.json   报错 bundle（附 _feedback 元数据）
    <out>/index.json                   拉取索引（时间/版本/轨迹/缺口摘要）
    <out>/raw/<feedback_id>.json       管理端原始条目（含 env_info 原文）

只读、无第三方依赖。网络目标做协议/主机/解析 IP 边界校验（只允许官方站点；loopback 需显式
--allow-local），禁止重定向——防 SSRF/DNS rebinding。401/403 明确提示 token 权限。
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import os
import re
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

# 只允许官方站点（HTTPS）；本机调试走 --allow-local。
ALLOWED_HOSTS = {"admin.loyshowdown.com", "loyshowdown.com"}
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """禁止重定向（防被 302 到内网/元数据地址）。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def validate_base_url(raw: str, allow_local: bool) -> str:
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ("https", "http"):
        raise SystemExit(f"[url] 只允许 http/https：{raw}")
    if parsed.username or parsed.password:
        raise SystemExit("[url] 禁止在 URL 内携带凭据（请用 --token）")
    host = (parsed.hostname or "").lower()
    if not host:
        raise SystemExit(f"[url] 缺少主机名：{raw}")
    if host in LOOPBACK_HOSTS:
        if not allow_local:
            raise SystemExit("[url] loopback 目标需显式 --allow-local（防误配）")
    elif host in ALLOWED_HOSTS:
        if parsed.scheme != "https":
            raise SystemExit("[url] 官方站点只允许 https")
    else:
        raise SystemExit(
            f"[url] 主机不在允许列表：{host}（允许：{', '.join(sorted(ALLOWED_HOSTS))}；"
            "本机调试用 --allow-local + 127.0.0.1）"
        )
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise SystemExit(f"[url] 域名解析失败：{host}（{exc}）") from exc
    for _family, _type, _proto, _canon, sockaddr in infos:
        try:
            ip = ipaddress.ip_address(sockaddr[0])
        except ValueError:
            raise SystemExit(f"[url] 无法解析地址：{sockaddr[0]}")
        if ip.is_link_local or ip.is_multicast or ip.is_unspecified or ip.is_reserved:
            raise SystemExit(f"[url] 目标解析到受限地址：{ip}")
        if ip.is_private and not (allow_local and ip.is_loopback):
            raise SystemExit(f"[url] 目标解析到私网地址：{ip}（非 loopback 不允许）")
    return raw.rstrip("/")


def parse_since(raw: str, now: datetime) -> datetime:
    """`24h` / `7d` / `90m` / ISO8601。"""
    m = re.fullmatch(r"\s*(\d+)\s*([mhd])\s*", raw, re.IGNORECASE)
    if m:
        n = int(m.group(1))
        unit = m.group(2).lower()
        delta = {"m": timedelta(minutes=n), "h": timedelta(hours=n), "d": timedelta(days=n)}[unit]
        return now - delta
    text = raw.strip().replace("Z", "+00:00")
    dt = datetime.fromisoformat(text)
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def parse_iso(raw: Any) -> datetime | None:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def http_json(url: str, token: str, timeout: float = 30.0) -> tuple[int, Any]:
    """GET JSON。url 必须已通过 `validate_base_url` 的主机校验（调用方保证）。"""
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "User-Agent": "loy-assistant-report-puller/1",
        },
    )
    try:
        with _OPENER.open(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8")
            return resp.status, json.loads(body) if body else None
    except urllib.error.HTTPError as exc:
        if 300 <= exc.code < 400:
            raise SystemExit(f"[http] 拒绝重定向（{exc.code}）——只允许直连管理端地址") from exc
        body = exc.read().decode("utf-8", errors="replace")[:400]
        if exc.code in (401, 403):
            raise SystemExit(
                f"[auth] {exc.code}：token 无效或无 admin/maintainer 权限。"
                f"请从管理端登录态取 JWT（或检查 --base-url 是否指向正确站点）。响应：{body}"
            ) from exc
        raise SystemExit(f"[http] {exc.code} {url}：{body}") from exc
    except urllib.error.URLError as exc:
        raise SystemExit(f"[net] 无法连接 {url}：{exc.reason}") from exc


def loads_env_info(raw: Any) -> dict[str, Any] | None:
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, str) or not raw:
        return None
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def report_stats(bundle: dict[str, Any]) -> dict[str, Any]:
    trace = bundle.get("sessionTrace") if isinstance(bundle.get("sessionTrace"), dict) else {}
    turns = trace.get("turns") if isinstance(trace.get("turns"), list) else []
    damage = sum(len(t.get("damage") or []) for t in turns if isinstance(t, dict))
    meta = trace.get("meta") if isinstance(trace.get("meta"), dict) else {}
    build = bundle.get("build") if isinstance(bundle.get("build"), dict) else {}
    coverage = bundle.get("mechanismCoverage")
    unmapped = coverage.get("unmappedEffects") if isinstance(coverage, dict) else None
    beliefs = bundle.get("beliefsBySlot")
    if isinstance(beliefs, dict):
        iterable = beliefs.values()
    elif isinstance(beliefs, list):
        iterable = beliefs
    else:
        iterable = []
    belief_bad = 0
    for b in iterable:
        if not isinstance(b, dict):
            continue
        if b.get("contradictions") or b.get("rejected") or b.get("hasBelief") is False:
            belief_bad += 1
    return {
        "traceSchema": trace.get("schema"),
        "traceTurns": len(turns),
        "traceDamage": damage,
        "traceFlags": trace.get("flags") or [],
        "traceDroppedTurns": trace.get("droppedTurns"),
        "traceDroppedDamage": trace.get("droppedDamage"),
        "appVersion": build.get("appVersion") or meta.get("appVersion"),
        "engineRev": build.get("engineRev") or meta.get("engineRev"),
        "dataRev": build.get("dataRev") or meta.get("dataRev"),
        "parserRev": build.get("parserRev") or meta.get("parserRev"),
        "unmappedCount": len(unmapped) if isinstance(unmapped, list) else 0,
        "beliefAnomalies": belief_bad,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="拉取悬浮助手报错快照（ADR-172）")
    parser.add_argument("--base-url", default=os.environ.get("LOY_API_BASE", ""), help="如 https://admin.loyshowdown.com/api")
    parser.add_argument("--token", default=os.environ.get("LOY_ADMIN_TOKEN", ""), help="管理员 JWT（或设 LOY_ADMIN_TOKEN）")
    parser.add_argument("--allow-local", action="store_true", help="允许 loopback 目标（本机 127.0.0.1 调试）")
    parser.add_argument("--since", default="24h", help="时间窗起点：24h / 7d / ISO8601（默认 24h）")
    parser.add_argument("--until", default=None, help="时间窗终点（默认 now）")
    parser.add_argument("--out", type=Path, default=Path("reports/latest"), help="输出目录")
    parser.add_argument("--page-size", type=int, default=200, help="每页条数（服务端上限 200）")
    parser.add_argument("--max-pages", type=int, default=50, help="最大页数（防误拉全库）")
    parser.add_argument("--type", default="assistant_report", help="反馈类型（默认 assistant_report）")
    parser.add_argument("--dry-run", action="store_true", help="只统计，不写文件")
    args = parser.parse_args()

    if not args.base_url:
        raise SystemExit("缺少 --base-url（或 LOY_API_BASE），例如 https://admin.loyshowdown.com/api")
    if not args.token:
        raise SystemExit("缺少 --token（或 LOY_ADMIN_TOKEN）：管理端 JWT（admin/maintainer 角色）")
    base = validate_base_url(args.base_url, args.allow_local)

    now = datetime.now(timezone.utc)
    since = parse_since(args.since, now)
    until = parse_since(args.until, now) if args.until else now

    reports_dir = args.out / "reports"
    raw_dir = args.out / "raw"
    if not args.dry_run:
        reports_dir.mkdir(parents=True, exist_ok=True)
        raw_dir.mkdir(parents=True, exist_ok=True)

    index: list[dict[str, Any]] = []
    scanned = 0
    pulled = 0
    empty_env = 0
    page = 1
    stop = False
    while page <= args.max_pages and not stop:
        query = urllib.parse.urlencode(
            {"page": page, "page_size": max(1, min(args.page_size, 200)), "type": args.type}
        )
        url = f"{base}/admin/feedbacks?{query}"
        print(f"[pull] page {page}: {url}", file=sys.stderr)
        status, payload = http_json(url, args.token)
        if status != 200:
            raise SystemExit(f"[http] 非 200：{status} {payload}")
        rows = payload.get("feedbacks") if isinstance(payload, dict) else payload
        if not isinstance(rows, list) or not rows:
            break
        for row in rows:
            if not isinstance(row, dict):
                continue
            scanned += 1
            created = parse_iso(row.get("created_at"))
            if created and created < since:
                # 列表按 id DESC（≈时间倒序）⇒ 本页出现早于窗口的行即可停。
                stop = True
                continue
            if created and created > until:
                continue
            bundle = loads_env_info(row.get("env_info"))
            if bundle is None:
                empty_env += 1
                continue
            fid = row.get("id")
            stats = report_stats(bundle)
            bundle_with_meta = {
                **bundle,
                "_feedback": {
                    "id": fid,
                    "created_at": row.get("created_at"),
                    "status": row.get("status"),
                    "reporter_display_name": row.get("reporter_display_name"),
                },
            }
            index.append(
                {
                    "feedbackId": fid,
                    "createdAt": row.get("created_at"),
                    "reporter": row.get("reporter_display_name"),
                    "status": row.get("status"),
                    **stats,
                }
            )
            pulled += 1
            if not args.dry_run:
                (reports_dir / f"{fid}.json").write_text(
                    json.dumps(bundle_with_meta, ensure_ascii=False, indent=2), encoding="utf-8"
                )
                (raw_dir / f"{fid}.json").write_text(
                    json.dumps(row, ensure_ascii=False, indent=2), encoding="utf-8"
                )
            else:
                print(
                    f"[dry] #{fid} {row.get('created_at')} ver={stats['appVersion']} "
                    f"trace={stats['traceTurns']}回合/{stats['traceDamage']}伤害 "
                    f"flags={','.join(stats['traceFlags'][:5]) or '-'} "
                    f"unmapped={stats['unmappedCount']} beliefBad={stats['beliefAnomalies']}",
                    file=sys.stderr,
                )
        page += 1

    versions = sorted({str(r.get("appVersion")) for r in index if r.get("appVersion")})
    with_trace = sum(1 for r in index if (r.get("traceTurns") or 0) > 0)
    summary = {
        "pulledAt": now.isoformat(),
        "baseUrl": base,
        "since": since.isoformat(),
        "until": until.isoformat(),
        "scanned": scanned,
        "pulled": pulled,
        "emptyEnvInfo": empty_env,
        "withSessionTrace": with_trace,
        "appVersions": versions,
        "reports": index,
    }
    if not args.dry_run:
        (args.out / "index.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    print(
        f"[done] 扫描 {scanned} 条 / 拉取 {pulled} 条 / 空 env_info {empty_env} / "
        f"带轨迹 {with_trace} / 版本 {', '.join(versions) or '-'} → {args.out}"
    )
    print(f"        下一步：python tools/assistant_mechanism_audit.py --dir {reports_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
