#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Windows 宿主交叉编译 Android：修补 tun / tun2proxy 的 build.rs。

背景（ADR-181）：
- `tun` / `tun2proxy` 的 build.rs 按**宿主**编译；Windows 宿主下
  `#[cfg(target_os = "windows")]` 分支会调用 `cargo metadata` 定位 wintun-bindings。
- 交叉编译 Android 时 wintun-bindings 不在依赖图中 ⇒ `get_crate_dir` 失败 ⇒ 整次构建 exit 101。
- 本脚本在 `get_crate_dir` 开头加一个「目标 OS = android 时直接返回占位路径」的守卫；
  后续 wintun.dll 复制失败只写日志、不阻断编译。Windows 本机构建不受影响（目标 OS=windows）。

幂等：已修补的文件跳过；找不到锚点时非零退出（提示 cargo registry 版本变化）。
只改本机 cargo registry 缓存，不改仓库源码；重装/升级 crate 后需重跑。
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

MARKER = 'std::env::var("CARGO_CFG_TARGET_OS")'
GUARD = '''    // Windows 宿主交叉编译 Android 时 wintun-bindings 不在依赖图中：跳过定位，
    // 后续 wintun.dll 复制失败只会写日志、不阻断编译（本机构建补丁，非仓库源码）。
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        return Ok(std::path::PathBuf::from("."));
    }
'''
ANCHOR = (
    "fn get_crate_dir(crate_name: &str) -> Result<std::path::PathBuf, Box<dyn std::error::Error>> {\n"
)
CRATES = ("tun-0.8.14", "tun2proxy-0.7.21")


def registry_roots() -> list[Path]:
    home = Path(os.environ.get("USERPROFILE") or Path.home())
    return sorted((home / ".cargo" / "registry" / "src").glob("*"))


def main() -> int:
    roots = registry_roots()
    if not roots:
        print("✗ 未找到 cargo registry（~/.cargo/registry/src）", file=sys.stderr)
        return 1

    results: list[tuple[str, str]] = []
    missing: list[str] = []
    for root in roots:
        for crate in CRATES:
            build_rs = root / crate / "build.rs"
            if not build_rs.is_file():
                continue
            text = build_rs.read_text(encoding="utf-8")
            if MARKER in text:
                results.append((str(build_rs), "already"))
                continue
            if ANCHOR not in text:
                missing.append(str(build_rs))
                continue
            os.chmod(build_rs, 0o644)
            build_rs.write_text(text.replace(ANCHOR, ANCHOR + GUARD, 1), encoding="utf-8")
            results.append((str(build_rs), "patched"))

    for path, status in results:
        print(f"[{status}] {path}")
    for path in missing:
        print(f"[anchor-missing] {path}（crate 版本可能变了，请手工检查）", file=sys.stderr)

    if not results:
        print("✗ 未找到 tun / tun2proxy 的 build.rs", file=sys.stderr)
        return 1
    return 1 if missing else 0


if __name__ == "__main__":
    raise SystemExit(main())
