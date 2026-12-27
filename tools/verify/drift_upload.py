# -*- coding: utf-8 -*-
"""ADR-569 规则漂移哨兵 · 批2：把离线账单（pilot_drift_summary.py 产物）上传到
生产诊断通道 `POST /diagnostics/reports`（复用 ADR-199 通道；JWT + beta entitlement）。

服务端语义（core/battle-server routes/diagnostics.rs）：
- `battle_drift` 指纹 = `battle_drift:<桶哈希>`，**不走 5min 窗口**：
  同桶跨局/跨天重报只累加 report_count、并集 context.battle_keys / unmapped_ids；
- closed 桶被新上报自动复活（status 回 pending、resolved_at 复位）——
  「版本更新后规则又变了 → reopened」的存储语义；
- 管理端 `GET /admin/diagnostics?event=battle_drift` 直接可查（DiagnosticsView）。

本地聚合：把每局 summary 的同名桶（fingerprint_hash）跨局合并
（count 求和、battle_keys 并集、unmapped_ids 并集、implied/examples 取样），
因此**每个桶一行**，不是每局每桶一行。

用法：
    python tools/verify/drift_upload.py --dry-run                 # 只看聚合结果
    python tools/verify/drift_upload.py --token <JWT>             # 生产（默认 base）
    python tools/verify/drift_upload.py --token <JWT> --only rule_mismatch

JWT 账号需有 beta entitlement（/diagnostics/reports 挂 beta_protected）；
admin 账号天然可查（管理端直接用 admin JWT 查 /admin/diagnostics）。

SSRF 防护（对齐 tools/check_desktop_beta_version.py 的 _assert_safe_url 模板）：
仅允许 https + 生产域名白名单，DNS 解析结果落私网/环回/链路本地/保留段即拒绝，
禁用重定向跟随。本地语义验证走 cargo flow 测试（drift_diagnostics_flow.rs），
不依赖对本地端点的网络请求。
"""

from __future__ import annotations

import argparse
import collections
import hashlib
import ipaddress
import json
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DEFAULT_SUMMARY_DIR = Path("D:/VscodeWorkspace/_loy_teardown/drift_summaries")
DEFAULT_BASE = "https://loyshowdown.com/api"
ALLOWED_HOSTS = {"loyshowdown.com", "www.loyshowdown.com"}
BATCH_SIZE = 50
UA = "LoyShowdownDriftUpload/1.0"


def _assert_safe_url(url: str) -> None:
    """SSRF 三件套：https 白名单域 + DNS 解析落私网即拒 + 禁重定向（见模块头）。"""
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or parsed.hostname not in ALLOWED_HOSTS:
        raise ValueError(f"blocked URL host/scheme: {parsed.hostname}")
    for info in socket.getaddrinfo(parsed.hostname, 443, type=socket.SOCK_STREAM):
        ip = ipaddress.ip_address(info[4][0])
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
            or ip.is_unspecified
        ):
            raise ValueError(f"blocked resolved IP: {ip}")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _post_json(url: str, token: str, payload: str) -> tuple[int, str]:
    _assert_safe_url(url)
    req = urllib.request.Request(
        url,
        data=payload.encode("utf-8"),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json",
                 "User-Agent": UA},
        method="POST",
    )
    try:
        with _OPENER.open(req, timeout=30) as resp:
            return resp.status, resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")


def load_summaries(summary_dir: Path) -> list[dict]:
    out = []
    for p in sorted(summary_dir.glob("*.summary.json")):
        out.append(json.loads(p.read_text(encoding="utf-8")))
    return out


def aggregate_buckets(summaries: list[dict], kinds: set[str] | None) -> dict[str, dict]:
    """跨局合并同名桶：count 求和、battle_keys/unmapped_ids 并集（保序去重）。"""
    buckets: dict[str, dict] = {}
    for s in summaries:
        game_version = s.get("game_version")
        for b in s.get("buckets") or []:
            kind = b.get("kind")
            if kinds and kind not in kinds:
                continue
            key = b.get("fingerprint_hash")
            if not key:
                continue
            agg = buckets.setdefault(
                key,
                {
                    "kind": kind,
                    "fingerprint": b.get("fingerprint"),
                    "fingerprint_hash": key,
                    "count": 0,
                    "battle_keys": [],
                    "unmapped_ids": [],
                    "game_version": None,
                    "implied": None,
                    "examples": [],
                },
            )
            agg["count"] += int(b.get("count") or 0)
            bk = s.get("battle_key")
            if bk and bk not in agg["battle_keys"]:
                agg["battle_keys"].append(bk)
            for eid in b.get("unmapped_ids") or []:
                if eid not in agg["unmapped_ids"]:
                    agg["unmapped_ids"].append(eid)
            if game_version and not agg["game_version"]:
                agg["game_version"] = game_version  # 保留最先观测到的版本（升版变化由后续上报覆盖）
            if b.get("implied") and not agg["implied"]:
                agg["implied"] = b["implied"]
            for ex in (b.get("examples") or [])[:1]:
                if len(agg["examples"]) < 3:
                    agg["examples"].append({"battle_key": bk, **ex})
    return buckets


def bucket_to_item(agg: dict) -> dict:
    label = agg["fingerprint"]
    # 指纹哈希兜底重算（账单自带 fingerprint_hash，这里只作一致性防御）。
    digest = hashlib.sha256(label.encode("utf-8")).hexdigest()[:12]
    return {
        "fingerprint": f"battle_drift:{agg['fingerprint_hash'] or digest}",
        "event": "battle_drift",
        "level": "warning",
        # 服务端 summary 优先用 context.label；这里兜底同值。
        "summary": label[:2000],
        "app_version": agg.get("game_version"),
        # engine_rev（引擎规则指纹）离线语料工具不产生，生产账单由驱动器填充。
        "context": {
            "schema": "battle_drift_summary/v1",
            "kind": agg["kind"],
            "label": label,
            "game_version": agg.get("game_version"),
            "count": agg["count"],
            "battle_keys": agg["battle_keys"][:200],
            "unmapped_ids": agg["unmapped_ids"][:200],
            "implied": agg.get("implied"),
            "examples": agg.get("examples"),
        },
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dir", type=Path, default=DEFAULT_SUMMARY_DIR, help="账单目录")
    ap.add_argument("--base", default=DEFAULT_BASE, help="服务端 API base（仅生产域名白名单）")
    ap.add_argument("--token", default="", help="JWT（账号需 beta entitlement）")
    ap.add_argument("--only", default="", help="只上传指定 kind（逗号分隔，如 rule_mismatch,structural）")
    ap.add_argument("--limit", type=int, default=0, help="只上传前 N 个桶（按计数降序）")
    ap.add_argument("--dry-run", action="store_true", help="只打印聚合结果，不上传")
    args = ap.parse_args()

    summaries = load_summaries(args.dir)
    kinds = {k.strip() for k in args.only.split(",") if k.strip()} or None
    buckets = aggregate_buckets(summaries, kinds)
    ordered = sorted(buckets.values(), key=lambda b: -b["count"])
    if args.limit > 0:
        ordered = ordered[: args.limit]
    items = [bucket_to_item(b) for b in ordered]

    by_kind = collections.Counter(b["kind"] for b in ordered)
    print(f"summaries={len(summaries)} buckets={len(ordered)} by_kind={dict(by_kind)}")
    for b in ordered[:10]:
        print(f"  [{b['kind']}] {b['fingerprint'][:70]} count={b['count']} battles={len(b['battle_keys'])}")

    if args.dry_run:
        print("dry-run：未上传")
        return 0
    if not args.token:
        ap.error("--token 必填（或使用 --dry-run）")
    url = args.base.rstrip("/") + "/diagnostics/reports"
    for i in range(0, len(items), BATCH_SIZE):
        batch = items[i : i + BATCH_SIZE]
        status, body = _post_json(url, args.token, json.dumps(batch))
        print(f"  batch {i // BATCH_SIZE + 1}: HTTP {status} {body[:200]}")
        if status not in (200, 202):
            print("上传失败，中止剩余批次")
            return 2
    print(f"uploaded {len(items)} bucket items")
    return 0


if __name__ == "__main__":
    sys.exit(main())
