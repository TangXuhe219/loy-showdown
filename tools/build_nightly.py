#!/usr/bin/env python3
"""夜版（Nightly）**独立身份**构建 —— 与正式版并存，互不覆盖。

背景（用户 2026-11-28）：「nightly 版本是独立于正式版本、可共存的，类似游戏里的测试服」。
正式版与夜版必须是**两个应用**：

| 维度 | 正式版 | 夜版 |
|---|---|---|
| productName | Loy Showdown | Loy Showdown Nightly |
| identifier | com.loyshowdown.desktop | com.loyshowdown.desktop.nightly |
| 数据目录 | %APPDATA%/com.loyshowdown.desktop | %APPDATA%/com.loyshowdown.desktop.nightly |
| 单实例锁 | 各自独立（identifier 维度） | 各自独立 |
| 更新通道 | beta/latest.json | windows/nightly/latest.json（未发布时检查静默失败） |
| 安装目录/开始菜单 | 各自独立（NSIS 按 productName/identifier） | 同左 |

构建流程与统一构建同源：干净 worktree（拒绝未提交 WIP）→ 补 ignored 输入 → 同 worktree
`tauri build --config tauri.nightly.conf.json --bundles nsis`（构建期 `LOY_NIGHTLY=1`，
主窗标题带 Nightly）→ 产物落 `_loy_build/artifacts/<ver>_nightly_<commit7>_<ts>/`，
带 BUILD_INFO.json（commit / dirty / 版本 / 每 wasm 哈希 / 安装器哈希）。

用法：
  python tools/build_nightly.py --ref <分支|commit> [--keep-worktree] [--skip-install]

前置：签名私钥 `%USERPROFILE%\\.loy\\updater.key` + `.password`（与正式版同一把，签名校验不区分身份）。
"""

from __future__ import annotations

import argparse
import datetime as dt
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
DEFAULT_ROOT = Path(r"D:\VScodeWorkspace\_loy_build")


def _load_build_branch():
    spec = importlib.util.spec_from_file_location("build_branch", REPO / "tools" / "build_branch.py")
    if spec is None or spec.loader is None:
        raise SystemExit("无法加载 tools/build_branch.py（统一构建的 worktree/补水实现）")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def sh(cmd: list[str], cwd: Path | None = None, env: dict[str, str] | None = None) -> str:
    proc = subprocess.run(
        cmd, cwd=str(cwd) if cwd else None, env=env,
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    if proc.returncode != 0:
        raise SystemExit(f"命令失败（{proc.returncode}）：{' '.join(cmd)}\n{proc.stdout[-2000:]}\n{proc.stderr[-2000:]}")
    return (proc.stdout or "").strip()


def sha256(path: Path) -> str:
    import hashlib

    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def main() -> int:
    bb = _load_build_branch()
    ap = argparse.ArgumentParser(description="夜版独立身份构建（与正式版并存）")
    ap.add_argument("--ref", default="HEAD", help="git ref（分支/commit；缺省 HEAD）")
    ap.add_argument("--root", default=str(DEFAULT_ROOT), help="构建根（默认 D:\\VScodeWorkspace\\_loy_build）")
    ap.add_argument("--keep-worktree", action="store_true", help="构建后保留 worktree")
    ap.add_argument("--skip-install", action="store_true", help="跳过 pnpm install")
    args = ap.parse_args()

    root = Path(args.root)
    commit = sh(["git", "-C", str(REPO), "rev-parse", args.ref])
    short = commit[:7]
    # 夜版 worktree 前缀区分：不与正式版同 short 的 worktree 抢目录。
    wt = bb.ensure_worktree(root, commit, f"nightly-{short}")
    bb.hydrate_ignored_inputs(wt)
    bb.log(f"夜版 worktree：{wt}")

    desktop = wt / "desktop"
    src_tauri = desktop / "src-tauri"
    if not args.skip_install:
        bb.log("pnpm install（离线优先；夜版与正式版共用 store）")
        sh([bb.pnpm_exe(), "install", "--frozen-lockfile", "--prefer-offline"], cwd=desktop)

    key = Path(os.environ["USERPROFILE"]) / ".loy" / "updater.key"
    pwd = Path(os.environ["USERPROFILE"]) / ".loy" / "updater.password"
    if not key.is_file() or not pwd.is_file():
        raise SystemExit(f"签名私钥缺失：{key} / {pwd}（与正式版同一把）")
    env = dict(os.environ)
    env["LOY_NIGHTLY"] = "1"
    env["TAURI_SIGNING_PRIVATE_KEY"] = key.read_text(encoding="utf-8")
    env["TAURI_SIGNING_PRIVATE_KEY_PASSWORD"] = pwd.read_text(encoding="utf-8").strip()
    env["CARGO_TARGET_DIR"] = str(root / "cargo-target")

    cli = desktop / "web" / "packages" / "desktop-app" / "node_modules" / "@tauri-apps" / "cli" / "tauri.js"
    if not cli.is_file():
        raise SystemExit(f"tauri CLI 缺失：{cli}（pnpm install 未完成？）")
    bb.log("tauri build --config tauri.nightly.conf.json --bundles nsis（夜版身份）")
    sh(
        ["node", str(cli), "build",
         "--config", str(src_tauri / "tauri.nightly.conf.json"), "--bundles", "nsis"],
        cwd=src_tauri, env=env,
    )

    version = read_json(src_tauri / "tauri.conf.json")["version"]
    bundle_dir = Path(env["CARGO_TARGET_DIR"]) / "release" / "bundle" / "nsis"
    installer = bundle_dir / f"Loy Showdown Nightly_{version}_x64-setup.exe"
    sig = installer.with_suffix(installer.suffix + ".sig")
    if not installer.is_file():
        raise SystemExit(f"构建成功但安装器不存在：{installer}")
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    artifact = root / "artifacts" / f"{version}_nightly_{short}_{stamp}"
    artifact.mkdir(parents=True, exist_ok=True)
    dest = artifact / installer.name
    shutil.copy2(installer, dest)
    if sig.is_file():
        shutil.copy2(sig, artifact / sig.name)

    dirty = sh(["git", "-C", str(wt), "status", "--porcelain"]).splitlines()
    wasm = {
        f"wasm:{p.name}": {"size": p.stat().st_size, "sha256": sha256(p)}
        for p in sorted((desktop / "web" / "packages" / "desktop-app" / "dist" / "wasm").glob("*_bg.wasm"))
    }
    info = {
        "schema": "build_info/v1",
        "built_at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "channel": "nightly",
        "identity": {
            "productName": "Loy Showdown Nightly",
            "identifier": "com.loyshowdown.desktop.nightly",
            "data_dir": "%APPDATA%/com.loyshowdown.desktop.nightly（与正式版分离）",
            "updater_endpoint": "https://dist.loyshowdown.com/windows/nightly/latest.json",
        },
        "repo": str(wt),
        "commit": commit,
        "commit_subject": sh(["git", "-C", str(wt), "log", "-1", "--format=%s"]),
        # core 子树哈希（plan --preflight 的 core_tree 判据；与 build_branch 同口径）。
        "core_tree_sha": sh(["git", "-C", str(wt), "rev-parse", f"{commit}:core"]),
        "worktree_dirty": bool(dirty),
        "dirty_files": dirty,
        "version": {"versionCode": None, "versionName": version},
        "installer": {
            "path": str(dest),
            "size": dest.stat().st_size,
            "sha256": sha256(dest),
            "sig": (artifact / sig.name).name if sig.is_file() else None,
        },
        "native_libs": wasm,
        "wasm_source": "desktop/web/packages/desktop-app/dist/wasm",
    }
    (artifact / "BUILD_INFO.json").write_text(json.dumps(info, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    # ★ 顺序：BUILD_INFO 先落盘 —— wasm 副本校验要读它核对（2026-11-28 首跑顺序写反 ⇒ 校验失败）。
    wasm_copy = bb.stage_wasm_inputs(wt, artifact)
    problems = bb.verify_wasm_copy(artifact)
    if problems:
        raise SystemExit(f"[wasm 副本] {'；'.join(problems)} ⇒ 副本不能代表包内 wasm")
    bb.gate_hardening(wasm_copy)
    (artifact / "SHA256SUMS").write_text(
        f"{info['installer']['sha256']} *{dest.name}\n", encoding="utf-8"
    )
    bb.log(f"夜版产物：{artifact}")
    bb.log(f"  安装器：{dest.name}（{info['installer']['size']}B sha256={info['installer']['sha256']}）")
    if not args.keep_worktree:
        bb.log(f"清理 worktree：{wt}")
        sh(["git", "-C", str(REPO), "worktree", "remove", "--force", str(wt)])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
