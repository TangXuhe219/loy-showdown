#!/usr/bin/env python3
"""蒸馏 external-source stat-f32-round-down 金标准数据为 damage-core 测试 fixture。

用法：
    python tools/fetch_stat_f32_fixture.py            # 抓取并蒸馏（写 fixture）
    python tools/fetch_stat_f32_fixture.py --check    # 只校验既有 fixture 与远端一致

数据源（公开分页端点，含 growth_stat_bonus —— export.json 版会剔除该字段，故用分页版）：
    https://api.external-source.com/api/v1/analysis/stat-f32-round-down?limit=200&offset=N

出网安全（SSRF 防护）：
    - 域名白名单（仅 api.external-source.com），路径为固定常量，无外部输入拼 URL；
    - DNS 解析后拒绝环回/私网/链路本地/保留/组播地址；
    - TLS 连接钉死已校验 IP（server_hostname 仍为白名单域名），防 DNS rebinding；
    - http.client 不跟随重定向。
"""

import http.client
import ipaddress
import json
import socket
import ssl
import sys
from pathlib import Path

ALLOWED_HOST = "api.external-source.com"
PAGE_PATH = "/api/v1/analysis/stat-f32-round-down?limit=200&offset={offset}"
FIXTURE_PATH = (
    Path(__file__).resolve().parent.parent
    / "core" / "damage-core" / "tests" / "fixtures" / "stat_f32_audit.json"
)

# 对拍所需字段：种族/等级/突破/个体/精确原值/f32值/舍入结果/星级成长值
ROW_FIELDS = (
    "pet_name",
    "stat_key",
    "level",
    "breakthrough_stage",
    "total_race",
    "raw_individual",
    "formula_individual_value",
    "exact_raw_value",
    "float32_raw_value",
    "mathematical_rounded",
    "server_rounded",
    "growth_stat_bonus",
    "server_rounded_with_growth",
)


def _validated_public_ips(host: str) -> list[str]:
    infos = socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)
    ips = sorted({info[4][0] for info in infos})
    for ip in ips:
        addr = ipaddress.ip_address(ip)
        if (
            addr.is_private
            or addr.is_loopback
            or addr.is_link_local
            or addr.is_reserved
            or addr.is_multicast
            or addr.is_unspecified
        ):
            raise RuntimeError(f"blocked non-public resolved address for {host}: {ip}")
    if not ips:
        raise RuntimeError(f"no address resolved for {host}")
    return ips


def _https_get(path: str) -> bytes:
    if ALLOWED_HOST != "api.external-source.com":
        raise RuntimeError("host allowlist violated")
    ips = _validated_public_ips(ALLOWED_HOST)
    last_err: Exception | None = None
    for ip in ips:
        try:
            sock = socket.create_connection((ip, 443), timeout=60)
            tls = ssl.create_default_context().wrap_socket(sock, server_hostname=ALLOWED_HOST)
            conn = http.client.HTTPSConnection(ALLOWED_HOST, 443, timeout=60)
            conn.sock = tls
            conn.request("GET", path, headers={"User-Agent": "loy-showdown-fixture/1.0"})
            resp = conn.getresponse()
            body = resp.read()
            conn.close()
            if resp.status != 200:
                raise RuntimeError(f"HTTP {resp.status} for {path}")
            return body
        except Exception as exc:  # 换下一个已校验 IP 重试
            last_err = exc
    raise RuntimeError(f"all validated addresses failed for {ALLOWED_HOST}: {last_err}")


def fetch() -> dict:
    rows = []
    metadata = {}
    total = None
    offset = 0
    while total is None or offset < total:
        page = json.loads(_https_get(PAGE_PATH.format(offset=offset)).decode("utf-8"))
        metadata = page.get("metadata", metadata)
        total = page.get("total", 0)
        items = page.get("items", [])
        rows.extend(items)
        offset += 200
        if not items:
            break
    return {"metadata": metadata, "combinations": rows}


def distill(payload: dict) -> dict:
    rows = [{k: c[k] for k in ROW_FIELDS if k in c} for c in payload.get("combinations", [])]
    return {
        "source": f"https://{ALLOWED_HOST}{PAGE_PATH.format(offset=0).split('?')[0]}",
        "distilled_by": "tools/fetch_stat_f32_fixture.py",
        "row_fields": list(ROW_FIELDS),
        "metadata": payload.get("metadata", {}),
        "combinations": rows,
    }


def main() -> int:
    check_only = "--check" in sys.argv
    distilled = distill(fetch())
    if check_only:
        existing = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
        if existing == distilled:
            print(f"OK: fixture 与远端一致（{len(distilled['combinations'])} 行）")
            return 0
        print("STALE: fixture 与远端不一致，请重跑（不带 --check）更新")
        return 1
    FIXTURE_PATH.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE_PATH.write_text(
        json.dumps(distilled, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    print(f"wrote {FIXTURE_PATH} rows={len(distilled['combinations'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
