#!/usr/bin/env python3
"""生成 Windows 桌面端 beta 的「应用内更新」发布物（manifest + 版本化安装器副本）。

背景（2026-10-21 用户拍板「beta 直接上应用内更新」）：
beta 更新频率远高于正式版，不能再让测试者每次去网页重下载。桌面端已接入 Tauri
updater：启动检查 `https://dist.loyshowdown.com/windows/beta/latest.json`
→ 下载安装器 → minisign 验签 → passive 安装 → 自动重启。

本脚本把「构建产物 → 可上传三件套」一次做完：

    <out>/loy-showdown-v<version>-beta-setup.exe   # 版本化安装器（immutable 缓存）
    <out>/loy-showdown-v<version>-beta-setup.exe.sig
    <out>/latest.json                              # updater manifest（no-cache）
    <out>/publish.json                             # sha256/大小/上传清单（审计）

上传由既有发布通道完成（脚本只打印清单，不持有/调用凭据）：

    windows/beta/loy-showdown-v<version>-beta-setup.exe   （immutable）
    windows/beta/latest-setup.exe                          （no-cache，新用户下载入口）
    windows/beta/latest.json                               （no-cache，updater 入口）

用法：
    python tools/publish_desktop_beta.py \
        --installer "desktop/src-tauri/target/release/bundle/nsis/Loy Showdown_1.0.20_x64-setup.exe" \
        --notes-file deploy/beta_20261021_notes.md

签名：同目录必须存在 `<installer>.sig`（tauri build 且 createUpdaterArtifacts=true
时自动生成；缺它拒绝发布——未签名包 updater 一定拒装）。
"""

from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import json
import os
import re
import shutil
import sys
import urllib.parse
from pathlib import Path

BETA_PREFIX = "windows/beta"
DEFAULT_PUBLIC_BASE = "https://dist.loyshowdown.com"
SAFE_TOKEN = re.compile(r"^[A-Za-z0-9._+-]+$")


def die(message: str) -> None:
    print(f"[publish-beta] 错误：{message}", file=sys.stderr)
    raise SystemExit(1)


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def read_version_from_conf(repo_root: Path) -> str:
    conf = repo_root / "desktop" / "src-tauri" / "tauri.conf.json"
    try:
        data = json.loads(conf.read_text(encoding="utf-8"))
        v = data.get("version")
        if isinstance(v, str) and v:
            return v
    except (OSError, json.JSONDecodeError):
        pass
    die(f"无法从 {conf} 读取版本号（请显式传 --version）")
    return ""  # unreachable


def validate_public_base(raw: str) -> str:
    """公开 CDN 基址只允许 https（不做网络探测：本脚本离线可跑）。"""
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme != "https" or not parsed.hostname:
        die(f"公开 CDN 基址必须是 https 绝对地址：{raw}")
    if parsed.username or parsed.password:
        die(f"公开 CDN 基址禁止携带凭据：{raw}")
    return raw.rstrip("/")


def main() -> int:
    ap = argparse.ArgumentParser(description="生成 Windows 桌面 beta 的 updater 发布物")
    ap.add_argument("--installer", required=True, help="NSIS 安装器 .exe 路径")
    ap.add_argument("--version", default="", help="版本号（缺省读 tauri.conf.json）")
    group = ap.add_mutually_exclusive_group()
    group.add_argument("--notes", default="", help="更新说明（纯文本）")
    group.add_argument("--notes-file", default="", help="更新说明文件路径（Markdown/纯文本均可）")
    ap.add_argument("--out", default="", help="本地输出目录（缺省 %%LOCALAPPDATA%%\\LoyShowdown\\releases\\beta_<时间戳>，仓库外）")
    ap.add_argument("--allow-downgrade", default="", metavar="REASON",
                    help="授权版本号回退（版本线复位），必须给理由；不带则拒绝降版")
    ap.add_argument("--allow-republish", default="", metavar="REASON",
                    help="授权同版本重打包（覆盖已存在的版本化安装器，仅限该版本零真实用户）。"
                         "manifest 的安装器 URL 会自动追加 `?b=<sha8>` 缓存失效参数。")
    ap.add_argument("--allow-unverified", default="", metavar="REASON",
                    help="授权「未验就发生产通道」（ADR-318）：默认要求该车至少一条 PASS；"
                         "给理由则放行并写入 docs/deploy/trains/allow_unverified.jsonl")
    args = ap.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    installer = Path(args.installer).expanduser().resolve()
    if not installer.is_file() or installer.suffix.lower() != ".exe":
        die(f"安装器不存在或不是 .exe：{installer}")
    sig_path = Path(str(installer) + ".sig")
    if not sig_path.is_file():
        die(
            "缺少签名文件 <installer>.sig —— tauri build 时需设置签名环境变量"
            "（TAURI_SIGNING_PRIVATE_KEY / TAURI_SIGNING_PRIVATE_KEY_PASSWORD）且"
            " tauri.conf.json > bundle.createUpdaterArtifacts=true"
        )

    version = (args.version.strip() or read_version_from_conf(repo_root)).lstrip("v")
    if not SAFE_TOKEN.fullmatch(version):
        die(f"版本号含非法字符：{version}")
    # 2026-10-21：发布前最后一道版本占用闸（与 build_desktop_beta.ps1 的预检同源）。
    # 并行会话可能已经发布了同一版本；版本化安装器是不可覆盖对象，线上 latest 也不得回退。
    from check_desktop_beta_version import check_version

    free, msg = check_version(
        version, allow_downgrade=args.allow_downgrade, allow_republish=args.allow_republish
    )
    print(f"[publish-beta] 版本预检：{'OK' if free else 'BLOCK'} {msg}")
    if args.allow_downgrade.strip():
        print(f"[publish-beta][WARN] 降版授权：{args.allow_downgrade.strip()}")
    if args.allow_republish.strip():
        print(f"[publish-beta][WARN] 同版本重打包授权：{args.allow_republish.strip()}"
              "（将覆盖版本化安装器，manifest URL 自动追加缓存失效参数）")
    if not free:
        die(msg)

    # 验证闸（ADR-318）：发生产通道前必须能回答「这车验过吗」。默认拦未验车，
    # 给 --allow-unverified REASON 才放行并留痕（理由写进 allow_unverified.jsonl）。
    sys.path.insert(0, str(Path(__file__).resolve().parent / "release"))
    import publish_gate  # noqa: E402

    gate_code = publish_gate.run_gate(
        "windows", version, args.allow_unverified, str(installer), "publish_desktop_beta"
    )
    if gate_code != 0:
        die("验证闸未通过：未验的车不得进生产通道（见上方输出）")

    notes = args.notes.strip()
    if args.notes_file:
        try:
            notes = Path(args.notes_file).read_text(encoding="utf-8").strip()
        except OSError as e:
            die(f"读取 notes 文件失败：{e}")
    if not notes:
        notes = f"Loy Showdown {version} beta"

    stamp = _dt.datetime.now().strftime("%Y%m%d_%H%M")
    if args.out:
        out_dir = Path(args.out).expanduser().resolve()
    else:
        # 默认输出到仓库外：发布物含 148MB 安装器，绝不进工作区（防被 checkpoint 扫入）。
        local_appdata = os.environ.get("LOCALAPPDATA")
        base = Path(local_appdata) if local_appdata else repo_root / "dist"
        out_dir = base / "LoyShowdown" / "releases" / f"beta_{stamp}"
    out_dir.mkdir(parents=True, exist_ok=True)

    url_name = f"loy-showdown-v{version}-beta-setup.exe"
    url_installer = out_dir / url_name
    shutil.copy2(installer, url_installer)
    shutil.copy2(sig_path, out_dir / f"{url_name}.sig")

    signature = sig_path.read_text(encoding="utf-8").strip()
    if not signature:
        die("签名文件为空")

    public_base = validate_public_base(
        os.environ.get("LOY_R2_DIST_PUBLIC_BASE_URL", DEFAULT_PUBLIC_BASE)
    )
    republish = bool(args.allow_republish.strip())
    versioned_url = f"{public_base}/{BETA_PREFIX}/{url_name}"
    stable_url = f"{public_base}/{BETA_PREFIX}/latest-setup.exe"

    sha = sha256_of(url_installer)
    size = url_installer.stat().st_size
    pub_date = _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")

    # 同版本重打包：版本化对象被覆盖，而它是 immutable 缓存 ⇒ 换新 sha 后缀让客户端拿到新字节。
    # （否则 CDN/浏览器可能继续用旧对象的缓存，updater 会装回坏包 —— 比缓存未命中严重得多。）
    manifest_installer_url = f"{versioned_url}?b={sha[:8]}" if republish else versioned_url

    manifest = {
        "version": version,
        "notes": notes,
        "pub_date": pub_date,
        "platforms": {
            "windows-x86_64": {
                "signature": signature,
                "url": manifest_installer_url,
            }
        },
    }
    manifest_path = out_dir / "latest.json"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    publish_meta = {
        "version": version,
        "installer": url_name,
        "sha256": sha,
        "size": size,
        "pub_date": pub_date,
        "updater_endpoint": f"{public_base}/{BETA_PREFIX}/latest.json",
        "stable_download_url": stable_url,
        "uploads": [
            {"local": url_name, "key": f"{BETA_PREFIX}/{url_name}", "cache_control": "immutable"},
            {"local": url_name, "key": f"{BETA_PREFIX}/latest-setup.exe", "cache_control": "no-cache"},
            {"local": "latest.json", "key": f"{BETA_PREFIX}/latest.json", "cache_control": "no-cache"},
        ],
    }
    if republish:
        publish_meta["republish"] = {
            "reason": args.allow_republish.strip(),
            "cache_bust": f"?b={sha[:8]}",
            "note": "同版本重打包：版本化对象被覆盖（immutable 语义按一次性授权放弃），"
                    "manifest URL 带 sha 后缀避免 old-bytes 缓存",
        }
    (out_dir / "publish.json").write_text(
        json.dumps(publish_meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    print("[publish-beta] 完成（本地）：")
    print(f"  版本        : {version}")
    print(f"  安装器      : {url_installer}（{size} 字节）")
    print(f"  SHA256      : {sha}")
    print(f"  签名        : {out_dir / (url_name + '.sig')}")
    print(f"  manifest    : {manifest_path}")
    print(f"  updater URL : {public_base}/{BETA_PREFIX}/latest.json")
    print(f"  新用户下载  : {stable_url}")
    if republish:
        print(f"[publish-beta][WARN] 同版本重打包：manifest 内安装器 URL = {manifest_installer_url}")
        print("[publish-beta][WARN] 版本化对象将被覆盖（immutable 缓存按 sha 后缀绕过）；"
              "上传时三条都必须带 no-cache/immutable 同原策略")
    print("[publish-beta] 上传顺序（先安装器后 manifest，避免客户端拿到半发布状态）：")
    print(f"  1) {url_name} → {BETA_PREFIX}/{url_name}（immutable）")
    print(f"  2) 同一文件 → {BETA_PREFIX}/latest-setup.exe（no-cache）")
    print(f"  3) latest.json → {BETA_PREFIX}/latest.json（no-cache）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
