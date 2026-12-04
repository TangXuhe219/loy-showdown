#!/usr/bin/env python3
"""WASM 产物加固门禁（ADR-347）。

检查 `public/wasm`（或构建暂存目录）是否满足：

1. `name` / `producers` / `target_features` / 调试类 custom section 已剥离；
2. 源码结构与本机路径字符串已消失（denylist，0 命中）；
3. 契约指纹仍在（剥离不能误伤数据段）；
4. `contract_hash` / `build_canary` / `trait_incoming_preview` 导出仍在；
5. `damage-core_bg.wasm` 与 `battle-core_bg.wasm` 逐字节相等（wasm-bindgen 胶水契约）；
6. `--require-canary` 时必须是正式构建（`loy-<commit7>-<UTC>`），不接受 `dev`。

用法：
```
python tools/check_wasm_hardening.py                 # 默认 web-app/public/wasm
python tools/check_wasm_hardening.py --dir <dir> --require-canary
```

退出码：0 通过，1 失败，2 用法/缺文件。
"""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))

from strip_wasm_custom_sections import MAGIC, iter_sections  # noqa: E402

DROP_SECTIONS = ("name", "producers", "target_features")
DROP_PREFIXES = (".debug", "dwarf", "sourceMappingURL", "external_debug_info")

# 剥离/重映射后必须消失的字符串（源码结构与机器路径）。
# 注：`skill_phase_resolver` / `trait_registry` 等**不作为 denylist**——它们出现在
# 内嵌的 `trait_materials.json`（战斗 AI 材料表）等数据资产里，属于业务数据而非
# 代码结构；抹除会破坏数据。代码结构的判据用 `crate::` 全限定名与源码目录。
DENY_STRINGS = (
    b"battle-core\\src",
    b"battle-core/src",
    b"boundary-common\\src",
    b"boundary-common/src",
    b"battle_core::",
)

# 必须存在的导出/数据标记。
REQUIRE_STRINGS = (
    b"contract_hash",
    b"build_canary",
    b"trait_incoming_preview",
)

CANARY_RE = re.compile(rb"loy-[0-9a-f]{7}-\d{14}")


def contract_hash_value() -> str:
    path = ROOT / "core/boundary-common/src/contract_hash_generated.rs"
    if not path.is_file():
        return ""
    text = path.read_text(encoding="utf-8")
    match = re.search(
        r'pub const CONTRACT_HASH:\s*&str\s*=\s*"([0-9a-f]+)"', text
    )
    return match.group(1) if match else ""


def custom_sections(data: bytes) -> list[str]:
    names = []
    for section_id, _payload, name, _start, _end in iter_sections(data):
        if section_id == 0:
            names.append(name or "<unnamed>")
    return names


def check_wasm(path: Path, require_canary: bool, expect_commit: str = "") -> list[str]:
    errors: list[str] = []
    data = path.read_bytes()
    if data[:4] != MAGIC:
        return [f"{path.name}: 不是 wasm（magic 不符）"]

    for name in custom_sections(data):
        if name in DROP_SECTIONS or any(name.startswith(p) for p in DROP_PREFIXES):
            errors.append(f"{path.name}: custom section 未剥离：{name!r}")

    for needle in DENY_STRINGS:
        count = data.count(needle)
        if count:
            errors.append(f"{path.name}: denylist 命中 {needle!r} ×{count}")

    # 机器相关：本机仓库绝对路径与用户名不得出现。
    repo = str(ROOT).encode()
    if repo in data:
        errors.append(f"{path.name}: 含仓库绝对路径 {repo!r}")
    user = os.environ.get("USERNAME") or os.environ.get("USER") or ""
    if user and user.encode() in data:
        errors.append(f"{path.name}: 含本机用户名 {user!r}")

    for needle in REQUIRE_STRINGS:
        if needle not in data:
            errors.append(f"{path.name}: 缺少必需标记 {needle!r}")

    contract = contract_hash_value()
    if contract and contract.encode("ascii") not in data:
        errors.append(f"{path.name}: 契约指纹 {contract} 不在产物中（疑似剥离误伤数据段）")

    canary = CANARY_RE.search(data)
    if require_canary and canary is None:
        errors.append(f"{path.name}: 未找到正式 canary（loy-<commit7>-<UTC>）")
    # ADR-445 事故事后闸（2026-12-02）：canary 的 commit7 必须等于本次构建 commit。
    # 旧实现只校验格式 ⇒ 主树 web-app/public/wasm 未随 Rust 重建时，上一车 wasm
    # 照样过闸进包（BUILD_INFO commit 是新的，引擎却是旧的）。
    if expect_commit:
        expected = expect_commit[:7]
        if canary is None:
            errors.append(f"{path.name}: 需要 canary 以校验构建 commit {expected}，但未找到")
        else:
            got = canary.group(0)[4:11].decode("ascii", "replace")
            if got != expected:
                errors.append(
                    f"{path.name}: wasm canary commit {got} ≠ 本次构建 commit {expected}"
                    "（wasm 未随 Rust 重建：先在同 commit 干净 worktree 跑 core/wasm/build.ps1）"
                )
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="WASM 产物加固门禁（ADR-347）")
    parser.add_argument(
        "--dir",
        default=str(ROOT / "desktop/web/packages/web-app/public/wasm"),
        help="wasm 产物目录",
    )
    parser.add_argument(
        "--require-canary",
        action="store_true",
        help="要求正式构建 canary（发布闸用；开发构建会失败）",
    )
    parser.add_argument(
        "--stdin-json",
        action="store_true",
        help='从 stdin 读 {"dir": "...", "requireCanary": true}（构建脚本用：argv 保持常量）',
    )
    parser.add_argument(
        "--expect-commit",
        default="",
        help="要求 wasm canary 的 commit7 等于该 commit（出包时防「wasm 未随 Rust 重建」）",
    )
    args = parser.parse_args(argv)

    if args.stdin_json:
        import json

        try:
            payload = json.loads(sys.stdin.read() or "{}")
        except json.JSONDecodeError:
            print("[wasm-hardening] stdin JSON 解析失败", file=sys.stderr)
            return 2
        if isinstance(payload.get("dir"), str) and payload["dir"]:
            args.dir = payload["dir"]
        if payload.get("requireCanary"):
            args.require_canary = True
        if isinstance(payload.get("expectCommit"), str) and payload["expectCommit"]:
            args.expect_commit = payload["expectCommit"]

    out_dir = Path(args.dir)
    damage = out_dir / "damage-core_bg.wasm"
    battle = out_dir / "battle-core_bg.wasm"
    missing = [str(p) for p in (damage, battle) if not p.is_file()]
    if missing:
        print(f"[wasm-hardening] 缺产物：{missing}", file=sys.stderr)
        return 2

    errors: list[str] = []
    errors += check_wasm(damage, args.require_canary, args.expect_commit)
    errors += check_wasm(battle, args.require_canary, args.expect_commit)

    digest_damage = hashlib.sha256(damage.read_bytes()).hexdigest()
    digest_battle = hashlib.sha256(battle.read_bytes()).hexdigest()
    if digest_damage != digest_battle:
        errors.append("damage-core_bg.wasm 与 battle-core_bg.wasm 不一致")

    if errors:
        print("[wasm-hardening] FAIL")
        for err in errors:
            print(f"  - {err}")
        return 1

    size = damage.stat().st_size
    print(
        f"[wasm-hardening] OK {out_dir}  wasm={size} bytes  sha256={digest_damage[:16]}…"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
