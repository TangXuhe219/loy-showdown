#!/usr/bin/env python3
"""契约指纹生成器（ADR-264 D3）。

## 为什么需要

FFI/WASM 的跨语言契约此前**没有任何机械指纹**：契约错配只能靠 `contract_parity.py`
（页模型字段名，提交前手工跑）与 `check_ffi_symbols.py`（符号存在性）事后发现。
历史上已出现「wasm 构建失败 ⇒ 桌面静默跑陈旧 wasm」的事故类型——运行时不可判定。

本生成器把**导出契约面**（函数签名 + 导出 Record/Enum 字段）规范化后取 SHA-256 前 16 位，
写入 `core/boundary-common/src/contract_hash_generated.rs`；`core/ffi` 与 `core/wasm`
各自导出 `contract_hash()`，客户端启动时比对本地存储的上次指纹 ⇒ 错配可判定。

数据面对齐：数据包有逐文件 sha256（ADR-256），本指纹补的是**结构面**（ADR-224 锁数值）。

## 口径（有意为之）

- 只抽**导出面**：`#[uniffi::export]` / `#[wasm_bindgen]` 及其标注的 Record/Enum；
  crate 内部实现变化不算契约变更（不制造噪音）。
- **排序后哈希**：仅文件内重排不算变更。
- 跳过 `contract_hash` 自身（自引用悖论）。
- 注释/文档行不参与（注释改动不算契约变更）。
- 不解析宏展开：`dto_macros` 生成的字段在平台 crate 的宏调用里，按调用行文本计入
  （宏参数变化会改变文本 ⇒ 指纹变化，符合预期）。

## 用法

```
python tools/gen_contract_hash.py --write   # 重新生成
python tools/gen_contract_hash.py --check   # 校验产物是否最新（过期退出 1；提交闸/CI 用）
python tools/gen_contract_hash.py           # 只打印指纹与条目数
```
"""

from __future__ import annotations

import argparse
import hashlib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FFI_SRC = ROOT / "core/ffi/src/lib.rs"
WASM_SRC = ROOT / "core/wasm/src/lib.rs"
OUT = ROOT / "core/boundary-common/src/contract_hash_generated.rs"

HASH_LEN = 16
SELF_FN = "contract_hash"


def _norm(text: str) -> str:
    """规范化：折叠空白、去行尾逗号差异（字段行统一无尾逗号）。"""
    s = re.sub(r"\s+", " ", text.strip())
    s = re.sub(r",\s*$", "", s)
    return s


def _is_doc_or_comment(line: str) -> bool:
    s = line.strip()
    return s.startswith("//") or s.startswith("/*") or s.startswith("*")


def _collect_item(lines: list[str], start: int) -> tuple[list[str], int]:
    """从 `pub fn` / `pub struct` 行开始收集到匹配结束，返回（规范化行列表, 下一索引）。

    函数：收到首个以 `{` 或 `;` 结尾的行为止（含返回类型跨行）。
    结构体/枚举/impl：按花括号配对收到闭合行。
    """
    head = _norm(lines[start])
    out = [head]
    # 函数签名（单行或多行，直到 `{` / `;`）
    if re.match(r"pub (async )?fn ", head) or head.startswith("fn "):
        i = start
        while not (lines[i].rstrip().endswith("{") or lines[i].rstrip().endswith(";")):
            i += 1
            if i >= len(lines):
                return out, i
            if not _is_doc_or_comment(lines[i]) and lines[i].strip():
                out.append(_norm(lines[i]))
        return out, i + 1

    # 带花括号的条目：配对计数
    depth = 0
    i = start
    opened = False
    while i < len(lines):
        line = lines[i]
        if not _is_doc_or_comment(line) and line.strip():
            if i > start:
                out.append(_norm(line))
            # 去掉字符串字面量里的花括号干扰（本仓导出面不含复杂字面量；保守起见剥引号内容）
            code = re.sub(r'"[^"]*"', '""', line)
            depth += code.count("{") - code.count("}")
            if "{" in code:
                opened = True
        if opened and depth <= 0:
            return out, i + 1
        i += 1
    return out, i


def extract(path: Path, marker: str) -> tuple[list[str], int, list[tuple[int, str]], int]:
    """抽取被 `marker` 标注的导出条目（函数/结构体/枚举/impl）。

    返回 (entries, 条目数, 跳过的标记 [(行号, 头部)], 标记总数)——
    **覆盖率断言**用：标记总数 ≠ 条目数 ⇒ 有静默漏项，必须暴露而不是糊过去。
    """
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    entries: list[str] = []
    skipped: list[tuple[int, str]] = []
    markers = 0
    i = 0
    while i < len(lines):
        s = lines[i].strip()
        if not s.startswith(marker):
            i += 1
            continue
        # `#[wasm_bindgen(...)]` 前缀匹配会误吃 `#[wasm_bindgen_test]`——排除测试属性
        if marker == "#[wasm_bindgen" and s.startswith("#[wasm_bindgen_test"):
            i += 1
            continue
        marker_line = i
        markers += 1
        j = i + 1
        # 跳过连续属性/文档行，定位真正的条目起点
        while j < len(lines):
            t = lines[j].strip()
            if not t or _is_doc_or_comment(lines[j]) or t.startswith("#["):
                j += 1
                continue
            break
        if j >= len(lines):
            skipped.append((marker_line + 1, "<EOF>"))
            break
        item, nxt = _collect_item(lines, j)
        if not item:
            skipped.append((marker_line + 1, lines[j].strip()[:80]))
        # 自引用排除：`contract_hash` 本身不进指纹
        elif not re.match(rf"pub (async )?fn {SELF_FN}\b", item[0]):
            entries.extend(item)
            entries.append("---")  # 条目分隔符（防跨条目文本拼接歧义）
        i = max(nxt, i + 1)
    return entries, len([e for e in entries if e == "---"]), skipped, markers


def digest(entries: list[str]) -> str:
    payload = "\n".join(sorted(entries)).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()[:HASH_LEN]


def compute() -> tuple[str, str, str, int, int, list[tuple[int, str]], list[tuple[int, str]], int, int]:
    ffi_entries, ffi_count, ffi_skipped, ffi_markers = extract(FFI_SRC, "#[uniffi::export]")
    wasm_entries, wasm_count, wasm_skipped, wasm_markers = extract(WASM_SRC, "#[wasm_bindgen")
    ffi_hash = digest(ffi_entries)
    wasm_hash = digest(wasm_entries)
    combined = hashlib.sha256(f"{ffi_hash}|{wasm_hash}".encode()).hexdigest()[:HASH_LEN]
    return (
        ffi_hash,
        wasm_hash,
        combined,
        ffi_count,
        wasm_count,
        ffi_skipped,
        wasm_skipped,
        ffi_markers,
        wasm_markers,
    )


def render(ffi_hash: str, wasm_hash: str, combined: str, ffi_n: int, wasm_n: int) -> str:
    return (
        "// 由 tools/gen_contract_hash.py 生成，**勿手改**（ADR-264 D3）。\n"
        "//\n"
        "// 重生成：`python tools/gen_contract_hash.py --write`\n"
        "// 校验：`python tools/gen_contract_hash.py --check`（过期退出 1）\n"
        "//\n"
        "// 口径：只取导出面（`#[uniffi::export]` / `#[wasm_bindgen]` 标注的函数与\n"
        "// Record/Enum 字段），规范化后排序取 SHA-256 前 16 位——仅重排不算变更，\n"
        "// 注释不算变更，实现内部变化不算变更（契约面变化才算）。\n"
        "\n"
        f"/// FFI（UniFFI → Kotlin）导出面指纹；条目数 {ffi_n}。\n"
        f'pub const FFI_CONTRACT_HASH: &str = "{ffi_hash}";\n'
        f"/// WASM（wasm-bindgen → Web/桌面）导出面指纹；条目数 {wasm_n}。\n"
        f'pub const WASM_CONTRACT_HASH: &str = "{wasm_hash}";\n'
        "/// 合并指纹（两端任一变化即变）——客户端只需比对这一个值。\n"
        f'pub const CONTRACT_HASH: &str = "{combined}";\n'
    )


def _artifact_paths() -> list[Path]:
    """本地 wasm 产物（构建输出，不入库；缺失 ⇒ 跳过而非失败）。"""
    base = ROOT / "desktop/web/packages/web-app/public/wasm"
    return [base / "battle-core_bg.wasm", base / "damage-core_bg.wasm"]


def check_artifact(combined: str) -> int:
    """扫本地 wasm 二进制里是否含当前契约指纹（ADR-264 D3 的「陈旧产物」检测）。

    wasm-bindgen 的 `&str` 常量以明文落在数据段 ⇒ `strings` 级搜索即可判定：
    - 含当前指纹 ⇒ 产物与源同步；
    - 不含（但文件存在）⇒ **产物陈旧**（构建早于契约变更）——历史事故类型，
      表现是「字段莫名缺失/调用静默失败」；
    - 文件不存在 ⇒ 跳过（未构建，不是错误）。
    """
    found_any = False
    stale: list[str] = []
    for p in _artifact_paths():
        if not p.exists():
            continue
        found_any = True
        data = p.read_bytes()
        if combined.encode("ascii") in data:
            print(f"[gen_contract_hash] artifact OK {p.name} contains {combined}")
            continue
        stale.append(p.name)
    if not found_any:
        print("[gen_contract_hash] artifact SKIP (no built wasm present)")
        return 0
    if stale:
        print(
            "[gen_contract_hash] artifact STALE: "
            + ", ".join(stale)
            + f" does not contain {combined} -- rebuild wasm (sync-wasm / wasm-pack) before release",
            file=sys.stderr,
        )
        return 1
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true", help="写入生成文件")
    ap.add_argument("--check", action="store_true", help="校验生成文件是否最新（过期退出 1）")
    ap.add_argument(
        "--check-artifact",
        action="store_true",
        help="校验本地 wasm 产物是否含当前契约指纹（陈旧退出 1；产物缺失跳过）",
    )
    args = ap.parse_args()

    if not FFI_SRC.exists() or not WASM_SRC.exists():
        print("[gen_contract_hash] source not found", file=sys.stderr)
        return 2

    ffi_hash, wasm_hash, combined, ffi_n, wasm_n, ffi_skipped, wasm_skipped, ffi_m, wasm_m = compute()
    expected = render(ffi_hash, wasm_hash, combined, ffi_n, wasm_n)

    # 覆盖率断言（ADR-264 D3）：标记数 ≠ 条目数 ⇒ 有静默漏项，指纹不可信。
    # 唯一允许的缺口 = `contract_hash` 自身被排除（存在时恰少 1 条）。
    problems: list[str] = []
    for label, skipped, markers, count, src in (
        ("ffi", ffi_skipped, ffi_m, ffi_n, FFI_SRC),
        ("wasm", wasm_skipped, wasm_m, wasm_n, WASM_SRC),
    ):
        self_present = bool(
            re.search(rf"pub (async )?fn {SELF_FN}\b", src.read_text(encoding="utf-8", errors="replace"))
        )
        allowed = 1 if self_present else 0
        if markers - count != allowed or skipped:
            problems.append(
                f"{label}: markers={markers} entries={count} allowed_missing={allowed} skipped={skipped[:3]}"
            )
    if problems:
        print(
            "[gen_contract_hash] COVERAGE: export markers not fully captured -- fingerprint untrusted:\n  "
            + "\n  ".join(problems),
            file=sys.stderr,
        )
        return 1

    if args.check_artifact:
        return check_artifact(combined)

    if args.check:
        if not OUT.exists():
            print(f"[gen_contract_hash] MISSING {OUT.relative_to(ROOT)} -- run --write", file=sys.stderr)
            return 1
        actual = OUT.read_text(encoding="utf-8", errors="replace")
        if actual.strip() != expected.strip():
            print(
                "[gen_contract_hash] STALE: contract surface changed but generated hash not regenerated.\n"
                "  fix: python tools/gen_contract_hash.py --write",
                file=sys.stderr,
            )
            return 1
        print(f"[gen_contract_hash] OK {combined} (ffi {ffi_n} / wasm {wasm_n})")
        return 0

    if args.write:
        OUT.parent.mkdir(parents=True, exist_ok=True)
        # newline='\n'：产物跨平台一致（--check 不因 CRLF 抖动）
        OUT.write_text(expected, encoding="utf-8", newline="\n")
        print(f"[gen_contract_hash] wrote {OUT.relative_to(ROOT)} {combined} (ffi {ffi_n} / wasm {wasm_n})")
        return 0

    print(f"ffi={ffi_hash} wasm={wasm_hash} combined={combined} entries=({ffi_n},{wasm_n})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
