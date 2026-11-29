#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
gen_app_links_assets.py —— 生成深链验证文件（ADR-Web-015 基建项 #11）

背景:
    Android「已验证 App Link」与 iOS「Universal Links」要求站点在
    https://loyshowdown.com/.well-known/ 下托管两个校验文件:
      - assetlinks.json            （Android 数字资产链接 DAL）
      - apple-app-site-association （iOS，无扩展名）
    这两个文件里的签名指纹 / Team ID 无法在本地凭空获得:
      * Android 需要 release 签名证书的 SHA256（来自 android/loy_release.keystore）
      * iOS 需要 Apple Developer Team ID
    本脚本从与 Gradle 完全一致的来源（LOY_* 环境变量 > android/keystore.properties）
    读取 keystore，调用 keytool 提取 SHA256 并写入模板，避免人工抄写错误。

用法:
    # 仅打印 release 证书 SHA256（不写文件，用于核对）
    python tools/gen_app_links_assets.py --print-only

    # 生成 assetlinks.json（写入 deploy/well-known/）
    python tools/gen_app_links_assets.py

    # 同时生成 AASA（需提供 Team ID，或通过环境变量 LOY_APPLE_TEAM_ID）
    python tools/gen_app_links_assets.py --team-id ABCD123456

    # 显式指定 keystore / 密码（覆盖 env / properties 探测）
    python tools/gen_app_links_assets.py --keystore android/loy_release.keystore \
        --store-pass '***' --alias loy-release

前置:
    - 本地或 CI 环境 keytool 在 PATH（JDK 自带）
    - release keystore 存在（本地 android/loy_release.keystore，或 CI 经 LOY_STORE_FILE 注入）

生成后部署:
    python deploy/web_deploy.py --host <ip> --port <port> --user root --password '***'
    （web_deploy.py 已集成将 deploy/well-known/* 同步到 /var/www/html/.well-known/）
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ANDROID_DIR = os.path.join(PROJECT_ROOT, "android")
KEYSTORE_PROPS = os.path.join(ANDROID_DIR, "keystore.properties")
WELL_KNOWN_DIR = os.path.join(PROJECT_ROOT, "deploy", "well-known")
ASSETLINKS_PATH = os.path.join(WELL_KNOWN_DIR, "assetlinks.json")
AASA_PATH = os.path.join(WELL_KNOWN_DIR, "apple-app-site-association")

PACKAGE_NAME = "com.loyshowdown.app"
BUNDLE_ID = "com.loyshowdown.app"
DOMAIN = "loyshowdown.com"


def _read_keystore_properties() -> dict[str, str]:
    """读取 android/keystore.properties（与 build.gradle.kts 同格式）。"""
    props: dict[str, str] = {}
    if not os.path.isfile(KEYSTORE_PROPS):
        return props
    with open(KEYSTORE_PROPS, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if "=" not in line:
                continue
            key, _, val = line.partition("=")
            props[key.strip()] = val.strip()
    return props


def resolve_keystore_args(args: argparse.Namespace) -> tuple[str | None, str | None, str | None]:
    """解析 keystore 路径 / 密码 / alias，优先级: CLI > LOY_* 环境变量 > keystore.properties。"""
    props = _read_keystore_properties()

    store_file = args.keystore or os.environ.get("LOY_STORE_FILE") or props.get("storeFile")
    if not store_file:
        return None, None, None
    # keystore.properties 中 storeFile 相对 android/ 根目录
    store_path = store_file if os.path.isabs(store_file) else os.path.join(ANDROID_DIR, store_file)

    store_pass = (
        args.store_pass
        or os.environ.get("LOY_STORE_PASSWORD")
        or props.get("storePassword")
    )
    alias = (
        args.alias
        or os.environ.get("LOY_KEY_ALIAS")
        or props.get("keyAlias")
    )
    return store_path, store_pass, alias


def _decode(raw: bytes | None) -> str:
    """容错解码子进程输出：Windows 下 keytool 可能使用 GBK 等非 UTF-8 代码页。"""
    if not raw:
        return ""
    for enc in ("utf-8", "gbk", "cp936", "latin-1"):
        try:
            return raw.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return raw.decode("utf-8", errors="replace")


def extract_sha256(store_path: str, store_pass: str, alias: str) -> str:
    """调用 keytool 提取 release 证书 SHA256（冒号分隔大写十六进制）。"""
    keytool = shutil.which("keytool")
    if not keytool:
        raise RuntimeError(
            "未找到 keytool（JDK 未在 PATH）。请先安装 JDK 或在 CI 镜像中确保 keytool 可用。"
        )
    cmd = [
        keytool, "-list", "-v",
        "-keystore", store_path,
        "-storepass", store_pass,
    ]
    if alias:
        cmd += ["-alias", alias]
    try:
        # 不使用 text=True：Windows 下 keytool 输出为系统代码页（如 GBK），
        # 直接按 UTF-8 解码会在 reader 线程抛 UnicodeDecodeError（stdout 变 None）。
        # 改为读取字节后按 utf-8 → gbk/cp936 → latin-1 顺序容错解码。
        result = subprocess.run(cmd, capture_output=True, timeout=60)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("keytool 执行超时（60s）") from exc
    stdout = _decode(result.stdout)
    stderr = _decode(result.stderr)
    if result.returncode != 0:
        err = (stderr or stdout).strip()
        raise RuntimeError(
            f"keytool 执行失败（exit={result.returncode}）:\n{err}\n"
            f"请确认 keystore 路径/密码/alias 正确: store={store_path} alias={alias}"
        )
    match = re.search(r"SHA256:\s*([0-9A-Fa-f:]+)", stdout)
    if not match:
        raise RuntimeError("keytool 输出中未找到 SHA256 指纹，请检查 keystore 是否包含目标 alias。")
    return match.group(1).upper()


def write_assetlinks(sha256: str) -> None:
    """写入 assetlinks.json（保留 _comment 人工说明；Android DAL 解析器忽略未知字段）。"""
    doc = [
        {
            "_comment": (
                "Android App Links 数字资产链接（DAL）验证文件 —— ADR-Web-015 基建项 #10。"
                "本文件由 tools/gen_app_links_assets.py 从 release keystore 自动生成，请勿手改指纹。"
                "部署: deploy/web_deploy.py 同步至 /var/www/html/.well-known/assetlinks.json。"
            ),
            "relation": ["delegate_permission/common.handle_all_urls"],
            "target": {
                "namespace": "android_app_id",
                "package_name": PACKAGE_NAME,
                "sha256_cert_fingerprints": [sha256],
            },
        }
    ]
    os.makedirs(WELL_KNOWN_DIR, exist_ok=True)
    with open(ASSETLINKS_PATH, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=2)
        fh.write("\n")


def write_aasa(team_id: str) -> None:
    """写入 apple-app-site-association（iOS，严格 JSON，无注释，无扩展名）。"""
    doc = {
        "applinks": {
            "apps": [],
            "details": [
                {
                    "appID": f"{team_id}.{BUNDLE_ID}",
                    "paths": ["/article/*"],
                }
            ],
        }
    }
    os.makedirs(WELL_KNOWN_DIR, exist_ok=True)
    with open(AASA_PATH, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=2)
        fh.write("\n")


def main() -> int:
    parser = argparse.ArgumentParser(description="生成深链验证文件（assetlinks.json / AASA）")
    parser.add_argument("--keystore", help="keystore 路径（覆盖 LOY_STORE_FILE / keystore.properties）")
    parser.add_argument("--store-pass", help="keystore 密码（覆盖 LOY_STORE_PASSWORD / properties）")
    parser.add_argument("--alias", help="key 别名（覆盖 LOY_KEY_ALIAS / properties）")
    parser.add_argument("--team-id", help="Apple Developer Team ID（或由环境变量 LOY_APPLE_TEAM_ID 提供）")
    parser.add_argument("--print-only", action="store_true", help="仅打印 SHA256，不写文件")
    args = parser.parse_args()

    team_id = args.team_id or os.environ.get("LOY_APPLE_TEAM_ID")

    store_path, store_pass, alias = resolve_keystore_args(args)
    if not store_path:
        print(
            "ERROR: 无法确定 keystore 来源。请提供以下任一:\n"
            "  ① 环境变量 LOY_STORE_FILE / LOY_STORE_PASSWORD / LOY_KEY_ALIAS（CI 模式）\n"
            "  ② android/keystore.properties（本地模式）\n"
            "  ③ --keystore / --store-pass / --alias 命令行显式指定",
            file=sys.stderr,
        )
        return 1
    if not os.path.isfile(store_path):
        print(f"ERROR: keystore 文件不存在: {store_path}", file=sys.stderr)
        return 1
    if not store_pass:
        print("ERROR: 缺少 keystore 密码（--store-pass / LOY_STORE_PASSWORD / keystore.properties）。", file=sys.stderr)
        return 1

    try:
        sha256 = extract_sha256(store_path, store_pass, alias or "")
    except RuntimeError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    print(f"release 证书 SHA256: {sha256}")

    if args.print_only:
        return 0

    write_assetlinks(sha256)
    print(f"✓ 已写入 {os.path.relpath(ASSETLINKS_PATH, PROJECT_ROOT)}")

    if team_id:
        write_aasa(team_id)
        print(f"✓ 已写入 {os.path.relpath(AASA_PATH, PROJECT_ROOT)} (appID={team_id}.{BUNDLE_ID})")
    else:
        print(
            "! 未提供 Team ID（--team-id 或 LOY_APPLE_TEAM_ID），跳过 AASA 生成。\n"
            "  部署 iOS Universal Links 前必须生成，否则苹果验证失败（链接退化为 Safari 打开）。"
        )

    return 0


if __name__ == "__main__":
    sys.exit(main())
