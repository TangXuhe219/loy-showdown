#!/usr/bin/env python3
r"""剥离 wasm 自定义段（ADR-347 · WASM 产物加固）。

## 为什么需要

`wasm-bindgen` 产物默认保留 Rust 的 `name` 自定义段（函数名 + 文件路径），
2026-11 实测 `battle-core_bg.wasm` 19.28MB 中 `name` 段占 **5.6MB**：反编译后
接近「带函数名的源码地图」。客户端计算无法完全隐藏逻辑（L1-019 口径见
ADR-347），但可以移除这份免费地图，抬高阅读成本。

本脚本只删 custom section（id=0）里的元数据，**不动代码段 / 数据段 / export 段**：

- `name`（函数名/局部变量名）
- `producers`（工具链版本）
- `target_features`（编译特性）
- `sourceMappingURL` / `external_debug_info` / `.debug*` / `dwarf*`

并做**同长度**源码路径抹除：panic/诊断字符串里的 `battle-core\src\...rs`、
`/loy/...rs`、`C:\Users\<user>` 被替换为等长 `_`（偏移与长度不变，wasm 结构
与数据段引用保持有效）。保留 export 段与数据段，因此 wasm-bindgen 胶水、
`contract_hash()`、`build_canary()` 等导出不受影响。

## 用法

```
python tools/strip_wasm_custom_sections.py --in <a.wasm> --out <a.wasm>
python tools/strip_wasm_custom_sections.py --in <a.wasm> --list   # 只看段
```

幂等：已剥离的文件再跑一次输出不变。退出码：0 成功，1 失败，2 用法错误。
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

MAGIC = b"\0asm"
VERSION = b"\x01\x00\x00\x00"

# 需要删除的 custom section 名（精确匹配）。
DROP_EXACT = {
    "name",
    "producers",
    "target_features",
    "sourceMappingURL",
    "external_debug_info",
}
# 需要删除的 custom section 名前缀（调试信息）。
DROP_PREFIX = (".debug", "dwarf")

# 本仓 crate 的源码路径（相对形式，如 `battle-core\src\engine\x.rs`）。
# `--remap-path-prefix` 已把大部分改写成 `/loy/...`；这里兜底清除遗漏。
OUR_CRATES = (
    "battle-core",
    "battle-ai",
    "boundary-common",
    "damage-core",
    "self-play",
    "lineup-code",
    "team-advisor",
    "protocol-wire",
    "content-render",
    "data-pipeline",
    "data-p2",
    "android-capture",
    "capture-agent",
    "voice-terms",
    "wasm",
)
SOURCE_PATH_RE = re.compile(
    rb"(?:[A-Za-z]:[\\/][^\x00\r\n]{0,240}?\.rs"
    rb"|/loy[\\/][^\x00\r\n]{0,240}?\.rs"
    rb"|(?:" + b"|".join(c.encode() for c in OUR_CRATES) + rb")[\\/]src[\\/][^\x00\r\n]{0,240}?\.rs)",
    re.IGNORECASE,
)
# 用户名段（`C:\Users\<name>`）——只抹名字，保持路径结构。
USER_PATH_RE = re.compile(rb"([A-Za-z]:\\Users\\)([^\\\x00\r\n]{1,64})")


def read_uleb(buf: bytes, pos: int) -> tuple[int, int]:
    """读无符号 LEB128，返回 (value, next_pos)。"""
    result = 0
    shift = 0
    while True:
        if pos >= len(buf):
            raise ValueError("LEB128 越界")
        byte = buf[pos]
        pos += 1
        result |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return result, pos
        shift += 7
        if shift > 35:
            raise ValueError("LEB128 过长")


def write_uleb(value: int) -> bytes:
    """写无符号 LEB128（wasm 段长度）。"""
    if value < 0:
        raise ValueError("长度为负")
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def iter_sections(data: bytes):
    """遍历 wasm 段，产出 (section_id, payload, name_or_None, start, end)。"""
    if data[:4] != MAGIC or data[4:8] != VERSION:
        raise ValueError("不是合法的 wasm 模块（magic/version 不符）")
    pos = 8
    while pos < len(data):
        start = pos
        section_id = data[pos]
        pos += 1
        size, pos = read_uleb(data, pos)
        payload_start = pos
        payload_end = payload_start + size
        if payload_end > len(data):
            raise ValueError(f"段越界：id={section_id} size={size}")
        payload = data[payload_start:payload_end]
        name = None
        if section_id == 0:
            name_len, name_pos = read_uleb(payload, 0)
            name = payload[name_pos : name_pos + name_len].decode("utf-8", "replace")
        yield section_id, payload, name, start, payload_end
        pos = payload_end


def should_drop(name: str | None) -> bool:
    if name is None:
        return False
    if name in DROP_EXACT:
        return True
    return any(name.startswith(prefix) for prefix in DROP_PREFIX)


def scrub_source_paths(data: bytes) -> tuple[bytes, int, int]:
    """同长度抹除源码路径字符串（不改变任何 section 长度）。

    返回 (新字节, 抹除的 .rs 路径条数, 抹除的用户名段数)。只替换 ASCII 字符，
    不改变偏移与长度，因此 wasm 结构、数据段引用全部保持有效；被抹除的只是
    panic/诊断字符串里的源码结构信息。
    """
    count_paths = 0
    count_users = 0

    def blank_user(match: re.Match[bytes]) -> bytes:
        nonlocal count_users
        count_users += 1
        return match.group(1) + b"_" * len(match.group(2))

    def replace_path(match: re.Match[bytes]) -> bytes:
        nonlocal count_paths
        count_paths += 1
        return b"_" * len(match.group(0))

    data = SOURCE_PATH_RE.sub(replace_path, data)
    data = USER_PATH_RE.sub(blank_user, data)
    return data, count_paths, count_users


def strip_wasm(data: bytes, scrub_paths: bool = True) -> tuple[bytes, list[str], int, int]:
    """返回 (剥离+抹除后的字节, 被删除的 custom section 名列表, 抹除路径数, 抹除用户名数)。"""
    out = bytearray(MAGIC + VERSION)
    dropped: list[str] = []
    for section_id, payload, name, _start, _end in iter_sections(data):
        if section_id == 0 and should_drop(name):
            dropped.append(name or "<unnamed>")
            continue
        out.append(section_id)
        out += write_uleb(len(payload))
        out += payload
    result = bytes(out)
    paths = users = 0
    if scrub_paths:
        result, paths, users = scrub_source_paths(result)
    return result, dropped, paths, users


def list_sections(data: bytes) -> list[str]:
    rows = []
    for section_id, payload, name, _start, _end in iter_sections(data):
        if section_id == 0:
            rows.append(f"custom  {name!r}  {len(payload)} bytes")
        else:
            rows.append(f"section id={section_id}  {len(payload)} bytes")
    return rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="剥离 wasm custom sections（ADR-347）")
    parser.add_argument("--in", dest="src", required=True, help="输入 wasm")
    parser.add_argument("--out", dest="dst", help="输出 wasm（可等于输入）")
    parser.add_argument("--list", action="store_true", help="只列出段，不写文件")
    parser.add_argument(
        "--no-scrub",
        action="store_true",
        help="不做同长度源码路径抹除（默认开启；仅用于排查）",
    )
    args = parser.parse_args(argv)

    src = Path(args.src)
    if not src.is_file():
        print(f"[strip-wasm] 输入不存在：{src}", file=sys.stderr)
        return 2
    data = src.read_bytes()
    try:
        if args.list:
            for row in list_sections(data):
                print(row)
            return 0
        if not args.dst:
            print("[strip-wasm] 缺少 --out（或加 --list）", file=sys.stderr)
            return 2
        stripped, dropped, paths, users = strip_wasm(data, scrub_paths=not args.no_scrub)
    except ValueError as exc:
        print(f"[strip-wasm] 失败：{exc}", file=sys.stderr)
        return 1

    dst = Path(args.dst)
    dst.write_bytes(stripped)
    saved = len(data) - len(stripped)
    print(
        f"[strip-wasm] {src.name}: {len(data)} → {len(stripped)} bytes "
        f"(-{saved}, {saved / max(len(data), 1) * 100:.1f}%)；"
        f"删除 {len(dropped)} 个段：{dropped}；抹除源码路径 {paths} 条 / 用户名 {users} 处"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
