#!/usr/bin/env python3
"""上传区域标定热更包（复用 /phash 包通道，2026-10-18）。

用途：把开发机标定好的 `regions_*.json`（如 `regions_pc_1_33(800x600).json`）
打进服务端热更包；客户端 `/phash/latest` 拉取后写入 `assets/config/regions_override/`，
下一次识别即生效（桌面端）；Android 后续复用同一包契约。

SSRF 防护（安全钩子要求）：`--server` 仅允许 http/https；解析主机并拒绝私网/环回/
链路本地/保留地址；`--allow-local` 仅放行 localhost/127.0.0.1/::1；禁用 HTTP 重定向。

用法：
    python tools/upload_calibration_package.py \
        --server https://loyshowdown.com \
        --admin-token <ADMIN_JWT> \
        --version calib-2026-10-18-1 \
        --description "800x600 标定" \
        --file "D:/calib/regions_pc_1_33(800x600).json" \
        --activate

    # 或直接给目录（自动收 regions_*.json）
    python tools/upload_calibration_package.py ... --dir D:/calib --activate

退出码：0=成功；1=参数/文件错误；2=token 缺失；3=版本冲突；4=HTTP 错误；5=网络错误。
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import socket
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

try:
    import requests
except ImportError:
    print("请安装依赖: pip install requests", file=sys.stderr)
    sys.exit(1)

UPLOAD_PATH = "/phash/upload"
ACTIVATE_PATH = "/phash/activate"
MAX_RETRIES = 3
RETRY_BASE = 2
TIMEOUT = (10, 60)
ALLOWED_RE_PREFIX = "regions_"
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def parse_args() -> argparse.Namespace:
    ap = argparse.ArgumentParser(description="上传区域标定热更包（regions_*.json）")
    ap.add_argument("--server", required=True, help="服务端基地址（不含尾部斜杠）")
    ap.add_argument("--admin-token", required=True, help="管理员 JWT")
    ap.add_argument("--version", required=True, help="包版本（同一版本不可重复上传）")
    ap.add_argument("--description", default="", help="版本描述")
    ap.add_argument("--file", action="append", default=[], help="标定文件（可重复）")
    ap.add_argument("--dir", help="标定目录（自动收 regions_*.json）")
    ap.add_argument("--activate", action="store_true", help="上传成功后立即 activate")
    ap.add_argument(
        "--allow-local",
        action="store_true",
        help="允许 http(s)://localhost / 127.0.0.1 / ::1（仅本机联调）",
    )
    return ap.parse_args()


def validate_server_url(raw: str, allow_local: bool) -> str:
    """SSRF 边界：协议 + 主机解析 + 私网/环回/链路本地阻断。"""
    u = urlparse(raw)
    if u.scheme not in ("http", "https"):
        raise ValueError("server 仅允许 http/https")
    if not u.hostname or u.username or u.password:
        raise ValueError("server 主机非法（禁止 userinfo）")
    host = u.hostname
    if allow_local and host in LOCAL_HOSTS:
        return raw.rstrip("/")
    try:
        infos = socket.getaddrinfo(host, u.port or (443 if u.scheme == "https" else 80), type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"server 主机解析失败: {exc}") from exc
    if not infos:
        raise ValueError("server 主机无解析结果")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
            or ip.is_unspecified
        ):
            raise ValueError(f"拒绝私网/环回/链路本地地址: {ip}（本机联调请加 --allow-local）")
    return raw.rstrip("/")


def valid_calibration_name(name: str) -> bool:
    if not name.startswith(ALLOWED_RE_PREFIX) or not name.endswith(".json"):
        return False
    if ".." in name or "/" in name or "\\" in name:
        return False
    stem = name[len(ALLOWED_RE_PREFIX):-len(".json")]
    if not stem:
        return False
    return all(c.isalnum() or c in "_- .()" for c in stem)


def collect_files(args: argparse.Namespace) -> list[Path]:
    files = [Path(p) for p in args.file]
    if args.dir:
        files.extend(sorted(Path(args.dir).glob("regions_*.json")))
    seen: set[Path] = set()
    out: list[Path] = []
    for p in files:
        rp = p.resolve()
        if rp in seen:
            continue
        seen.add(rp)
        out.append(p)
    return out


def main() -> int:
    args = parse_args()
    if not args.admin_token:
        print("[ERROR] admin-token 缺失", file=sys.stderr)
        return 2
    try:
        server = validate_server_url(args.server, args.allow_local)
    except ValueError as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1

    files = collect_files(args)
    if not files:
        print("[ERROR] 未提供标定文件（--file / --dir）", file=sys.stderr)
        return 1
    for p in files:
        if not p.is_file():
            print(f"[ERROR] 文件不存在: {p}", file=sys.stderr)
            return 1
        if not valid_calibration_name(p.name):
            print(f"[ERROR] 非法标定文件名: {p.name}（须 regions_*.json，纯文件名）", file=sys.stderr)
            return 1

    metadata = json.dumps(
        {"version": args.version, "description": args.description}, ensure_ascii=False
    )
    multipart: dict[str, tuple] = {
        "metadata": (None, metadata, "application/json"),
    }
    for p in files:
        multipart[p.name] = (p.name, p.read_bytes(), "application/json")

    url = f"{server}{UPLOAD_PATH}"
    headers = {"Authorization": f"Bearer {args.admin_token}"}
    print(f"[INFO] 上传标定包 → {url}")
    print(f"[INFO] version={args.version} files={[p.name for p in files]}")

    for attempt in range(1, MAX_RETRIES + 2):
        try:
            resp = requests.post(
                url, files=multipart, headers=headers, timeout=TIMEOUT, allow_redirects=False
            )
            if resp.status_code == 409:
                print(f"[ERROR] 版本冲突：{args.version} 已存在", file=sys.stderr)
                return 3
            if resp.status_code not in (200, 201):
                print(f"[ERROR] HTTP {resp.status_code}: {resp.text[:300]}", file=sys.stderr)
                if 400 <= resp.status_code < 500 and resp.status_code not in (408, 429):
                    return 4
                if attempt <= MAX_RETRIES:
                    time.sleep(RETRY_BASE * (2 ** (attempt - 1)))
                    continue
                return 4
            data = resp.json()
            print(f"[INFO] 上传成功（staging）：version={data.get('version')} created_at={data.get('created_at')}")
            if args.activate:
                act = requests.put(
                    f"{server}{ACTIVATE_PATH}",
                    headers=headers,
                    json={"version": args.version},
                    timeout=TIMEOUT,
                    allow_redirects=False,
                )
                if act.status_code not in (200, 201):
                    print(f"[ERROR] activate 失败 HTTP {act.status_code}: {act.text[:300]}", file=sys.stderr)
                    return 4
                print(f"[INFO] 已激活：{args.version}（客户端下次 /phash/latest 检查生效）")
            else:
                print(f"[INFO] 未激活；放行下发：PUT {server}{ACTIVATE_PATH} {{\"version\":\"{args.version}\"}}")
            return 0
        except requests.exceptions.RequestException as e:
            print(f"[WARN] 网络错误（attempt {attempt}）：{e}", file=sys.stderr)
            if attempt <= MAX_RETRIES:
                time.sleep(RETRY_BASE * (2 ** (attempt - 1)))
                continue
            return 5
    return 5


if __name__ == "__main__":
    raise SystemExit(main())
