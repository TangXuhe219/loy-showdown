#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Desktop beta version preflight: refuse to reuse an already-published version.

Why: parallel work sessions can pick the same next version; overwriting an immutable
`loy-showdown-v<version>-beta-setup.exe` or publishing a manifest for an existing build
causes updater conflicts. Run this BEFORE building and again before publishing.

Checks:
1. `windows/beta/loy-showdown-v<version>-beta-setup.exe` must NOT exist (HEAD 404/403).
2. Current `windows/beta/latest.json` version must be < target (semver numeric compare).

Public HTTP is restricted to https://dist.loyshowdown.com with resolved-IP private/
loopback/link-local rejection (SSRF guard). Network failure => fail closed.
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request

PUBLIC_BASE = "https://dist.loyshowdown.com"
ALLOWED_HOST = "dist.loyshowdown.com"
MANIFEST_PATH = "/windows/beta/latest.json"
INSTALLER_PATH = "/windows/beta/loy-showdown-v{version}-beta-setup.exe"
UA = "LoyShowdownVersionCheck/1.0"


def _assert_safe_url(url: str) -> None:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or parsed.hostname != ALLOWED_HOST:
        raise ValueError("blocked URL host/scheme")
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
            raise ValueError("blocked resolved IP")


def _request(url: str, method: str = "GET", timeout: int = 20) -> tuple[int, bytes]:
    _assert_safe_url(url)
    req = urllib.request.Request(url, method=method, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, b""


def _parse_semver(text: str) -> tuple[int, ...] | None:
    parts = text.strip().lstrip("v").split(".")
    if not parts or not all(p.isdigit() for p in parts):
        return None
    return tuple(int(p) for p in parts)


def check_version(version: str, base: str = PUBLIC_BASE,
                  allow_downgrade: str = "", allow_republish: str = "") -> tuple[bool, str]:
    """Return (free, message). free=False => do not build/publish this version.

    allow_downgrade: 非空即授权「公开版本号回退」（版本线复位），值必须是人写理由，
    会原样打进发布日志与 release 记录；空字符串 = 保持「只许递增」铁律。

    allow_republish: 非空即授权「同版本重打包」（覆盖已存在的版本化安装器），值必须是人写理由。
    仅在该版本**零真实用户**时可用（如 1.0.28 事故：包缺 wasm 胶水，发布当天重打包）；
    版本化对象本是"不可覆盖"，线上还是 immutable 缓存 ⇒ 调用方必须同时做缓存失效
    （见 publish_desktop_beta.py 的 `?b=<sha8>`）。默认为空 = 仍拒绝覆盖。
    """
    target = _parse_semver(version)
    if target is None:
        return False, f"版本号不是数字点分格式：{version!r}"
    if base.rstrip("/") != PUBLIC_BASE:
        return False, f"只允许固定 CDN 基址 {PUBLIC_BASE}"

    installer_url = base.rstrip("/") + INSTALLER_PATH.format(version=version)
    try:
        status, _ = _request(installer_url, method="HEAD")
    except Exception as e:  # noqa: BLE001
        return False, f"版本占用检查失败（网络不可达，拒绝继续）：{e}"
    if status == 200:
        if not allow_republish.strip():
            return False, f"v{version} 的安装器已存在（{installer_url}）——不可覆盖，请改版本号"
        return True, (f"v{version} 的安装器已存在，按「同版本重打包」授权覆盖"
                      f"（理由：{allow_republish.strip()}）；调用方必须带缓存失效参数")
    if status not in (403, 404):
        return False, f"版本占用检查异常：HEAD {installer_url} -> HTTP {status}"

    try:
        status, body = _request(base.rstrip("/") + MANIFEST_PATH)
    except Exception as e:  # noqa: BLE001
        return False, f"latest.json 检查失败（网络不可达，拒绝继续）：{e}"
    if status != 200:
        return False, f"latest.json 读取失败：HTTP {status}"
    try:
        latest = str(json.loads(body.decode("utf-8")).get("version", ""))
    except Exception:  # noqa: BLE001
        return False, "latest.json 解析失败（不猜当前线上版本）"
    latest_sem = _parse_semver(latest)
    if latest_sem is None:
        return False, f"latest.json 版本号非法：{latest!r}"
    if latest_sem >= target:
        if not allow_downgrade.strip():
            return False, f"线上 latest.json 已是 v{latest}，目标 v{version} 不递增——请改版本号"
        return True, (f"v{version} 低于线上 v{latest}，按「版本线复位」授权放行"
                      f"（理由：{allow_downgrade.strip()}）")
    return True, f"v{version} 可用（线上 latest=v{latest}，版本化安装器不存在）"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--version", required=True, help="待构建/发布的版本号，如 1.0.22")
    ap.add_argument("--base", default=PUBLIC_BASE, help="固定 CDN 基址（只允许官方域名）")
    ap.add_argument("--allow-downgrade", default="", metavar="REASON",
                    help="授权版本号回退（版本线复位），必须给理由；不带则仍拒绝降版")
    ap.add_argument("--allow-republish", default="", metavar="REASON",
                    help="授权同版本重打包（覆盖已存在的版本化安装器），必须给理由；"
                         "仅限该版本零真实用户（调用方还需缓存失效）")
    args = ap.parse_args()
    free, msg = check_version(args.version, args.base, args.allow_downgrade, args.allow_republish)
    print(f"[version-check] {'OK' if free else 'BLOCK'} {msg}")
    return 0 if free else 3


if __name__ == "__main__":
    sys.exit(main())
