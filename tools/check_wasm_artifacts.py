#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""WASM 产物完整性闸门（ADR-322）：胶水 + 二进制必须成对齐全。

Why（事故）：Windows 1.0.28 的构建 worktree 里 `public/wasm/` 只有两个 `*_bg.wasm`，
wasm-bindgen 的胶水 `*.js` 没补进去 ⇒ 打包态 `import('/wasm/damage-core.js')` 404 ⇒
阵容码导入 / 战斗引擎 / 伤害计算 / 军师全部不可用（页面还把错误吞成「阵容码解析失败」）。
`public/wasm/` 是 gitignore 的构建产物，任何一环都没有校验，就会静默产出"半套 wasm"的安装包。

Checks（任一不满足即 exit 2，禁止只告警）：
1. 8 个文件齐全：`{damage,battle}-core.{js,d.ts}` + `{damage,battle}-core_bg.wasm{,.d.ts}`；
2. `*.js` 含关键导出标记（`lineup_decode_code` / `battle_start`）—— 防"胶水是旧的/是别的产物"；
3. 二阶名副本（battle-core.* 是 damage-core.* 的字节副本）逐文件 sha256 一致；
4. `*_bg.wasm` 以 `\\0asm` 魔数开头且非空。

用法：
    python tools/check_wasm_artifacts.py                      # 校验 web-app/public/wasm（构建前）
    python tools/check_wasm_artifacts.py --dist desktop/web/packages/desktop-app/dist/wasm
    python tools/check_wasm_artifacts.py --source <dir>       # 显式指定产物目录
"""
from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE = REPO_ROOT / "desktop" / "web" / "packages" / "web-app" / "public" / "wasm"

# 产物清单（core/wasm/build.ps1 第 2/4 步产出；`battle-core.*` 是 `damage-core.*` 的等名副本）
BASENAMES = ("damage-core", "battle-core")
SUFFIXES = (".js", "_bg.wasm", ".d.ts", "_bg.wasm.d.ts")
# 胶水必须含的关键导出（缺任一 ⇒ 旧产物或别的 crate 的产物）
REQUIRED_JS_MARKERS = ("lineup_decode_code", "battle_start")
WASM_MAGIC = b"\x00asm"


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def check(dir_path: Path, *, label: str) -> list[str]:
    """返回失败原因列表（空 = 通过）。"""
    problems: list[str] = []
    if not dir_path.is_dir():
        return [f"{label} 目录不存在：{dir_path}"]

    expected = [f"{base}{suffix}" for base in BASENAMES for suffix in SUFFIXES]
    missing = [name for name in expected if not (dir_path / name).is_file()]
    if missing:
        problems.append(f"{label} 缺 {len(missing)} 个文件：{', '.join(missing)}")
        # 缺文件时后续校验无意义（但仍把「有 .wasm 没 .js」这类诊断说清楚）
        present_wasm = [n for n in expected if n.endswith("_bg.wasm") and (dir_path / n).is_file()]
        if present_wasm and any(n.endswith(".js") for n in missing):
            problems.append(
                "  ⇒ 典型形态：只有 *_bg.wasm 没有 wasm-bindgen 胶水 *.js（1.0.28 事故同款）。"
                " 先跑 core\\wasm\\build.ps1 重新生成产物，禁止手工只拷二进制（ADR-322）。"
            )
        return problems

    for base in BASENAMES:
        js = dir_path / f"{base}.js"
        text = js.read_text(encoding="utf-8", errors="replace")
        lost = [m for m in REQUIRED_JS_MARKERS if m not in text]
        if lost:
            problems.append(f"{label} {js.name} 缺关键导出标记：{', '.join(lost)}（旧产物或非本 crate 产物）")

        wasm = dir_path / f"{base}_bg.wasm"
        size = wasm.stat().st_size
        if size == 0:
            problems.append(f"{label} {wasm.name} 为空文件")
        else:
            with wasm.open("rb") as f:
                if f.read(len(WASM_MAGIC)) != WASM_MAGIC:
                    problems.append(f"{label} {wasm.name} 不是 wasm 二进制（魔数不符）")

    # 二阶名副本一致性（build.ps1 第 4 步是文件复制；不一致说明产物混批）
    for suffix in SUFFIXES:
        a = dir_path / f"damage-core{suffix}"
        b = dir_path / f"battle-core{suffix}"
        if a.is_file() and b.is_file() and _sha256(a) != _sha256(b):
            problems.append(f"{label} {a.name} 与 {b.name} 不一致（应为字节副本，混批产物）")

    return problems


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="WASM 产物完整性闸门（ADR-322）")
    ap.add_argument("--source", help=f"wasm 产物目录（默认 {DEFAULT_SOURCE}）")
    ap.add_argument("--dist", help="校验已构建的 dist/wasm 目录（构建后）")
    args = ap.parse_args(argv)

    targets: list[tuple[Path, str]] = []
    if args.dist:
        targets.append((Path(args.dist).resolve(), "dist/wasm"))
    if args.source:
        targets.append((Path(args.source).resolve(), "wasm 源"))
    if not targets:
        targets.append((DEFAULT_SOURCE, "web-app/public/wasm"))

    failed = False
    for dir_path, label in targets:
        problems = check(dir_path, label=label)
        if problems:
            failed = True
            print(f"[check-wasm] FAIL {label}: {dir_path}")
            for p in problems:
                print(f"  - {p}")
        else:
            parts = []
            for base in BASENAMES:
                size_mb = (dir_path / (base + "_bg.wasm")).stat().st_size / 1024 / 1024
                parts.append(base + "_bg.wasm=%.2fMB" % size_mb)
            print(f"[check-wasm] OK {label}: 8 文件齐全（{', '.join(parts)}）")
    return 2 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
