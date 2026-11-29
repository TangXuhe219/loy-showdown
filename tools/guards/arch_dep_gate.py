#!/usr/bin/env python
"""架构依赖闸 + FFI/WASM 导出面基线（RM-ARCH-001 · L1-001 / L1-012 / L1-016）。

## 为什么需要

L1-001（高层禁依赖低层反方向）此前只是文字规则，没有机械拦截点；
导出面（FFI/WASM 符号）此前只有 `tools/gen_contract_hash.py` 的**签名级指纹**
（任意面变化都变哈希，面向运行时错配检测，且只扫两个 lib.rs）——
它回答不了「这次变更有没有**减少**导出」：加一个函数与删一个函数同样变哈希。
2026-11-09 Windows 1.0.28 事故（包内缺 wasm 胶水，页面 catch 吞成「解析失败」）
正是「导出面缩水却无人被拦」的形态。本闸把两件事变成退出非零的谓词：

1. **依赖方向**（提交期谓词，无基线）：
   - core 内任何 crate 禁止依赖 `loy-showdown-ffi` / `loy-showdown-wasm`
     （FFI/WASM 是顶层边界，被反向依赖 = 低层感知高层，L1-001/L1-012）；
   - core 下任何 Cargo.toml 禁止 path 依赖逃逸进仓库根的 `desktop/` 或 `android/`；
   - core 内（ffi/wasm 自身除外）源码禁止出现 uniffi / wasm_bindgen /
     loy_showdown_ffi / loy_showdown_wasm 标记（注释已剥离，只看代码）。
2. **导出面基线**（符号名单级，只降即败）：
   枚举 `core/ffi/src/**` 与 `core/wasm/src/**` 的导出符号（fn / impl 方法 /
   callback trait / struct / uniffi scaffolding），与
   `tools/guards/arch_dep_gate_baseline.json` 对比——**基线有而当前无 = FAIL**；
   新增导出只提示刷新基线，不阻断。

## 与既有工具的分工（勿合并口径）

- `tools/gen_contract_hash.py`（ADR-264 D3）：签名级 SHA 指纹，任意变化即变，
  运行时错配检测；只扫 lib.rs，不覆盖 `core/ffi/src/decision_record/`。
- `tools/check_wasm_artifacts.py`：打包态产物完整性（8 个 wasm 胶水文件）。
- `tools/check_ffi_symbols.py`：.so 二进制侧符号存在性（一次性脚本）。
- 本闸：**符号名单集合的单调性**（shrink = fail）+ 依赖方向谓词。
  三者不变量不同，非重复实现（L1-016：收敛不变量，不是收敛工具）。

## 用法

  python -I tools/guards/arch_dep_gate.py --check             # 默认：依赖方向 + 导出面基线
  python -I tools/guards/arch_dep_gate.py --update-baseline   # 刷新基线（有意新增导出后）
  python -I tools/guards/arch_dep_gate.py --self-test         # 负例自测（含真实树冒烟）

退出码：0 = 通过；2 = 违规（依赖越界 / 导出收缩 / 覆盖率缺口）；1 = 用法或内部错误。
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import tempfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # 仓库根（脚本位于 tools/guards/）
DEFAULT_BASELINE = Path(__file__).resolve().parent / "arch_dep_gate_baseline.json"

TAG = "[arch-dep-gate]"

BOUNDARY_CRATE_NAMES = {"loy-showdown-ffi", "loy-showdown-wasm"}
BOUNDARY_TOKEN_RE = re.compile(r"\b(?:loy_showdown_ffi|loy_showdown_wasm|uniffi|wasm_bindgen)\b")

# 导出条目头：pub / pub(crate) / async / unsafe 可选组合 + 条目关键字 + 名称。
ITEM_RE = re.compile(
    r"^\s*(?:pub(?:\([A-Za-z0-9_, ]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?"
    r"(fn|struct|enum|trait|impl|mod|type|const|static|use|union)\s+([A-Za-z_][A-Za-z0-9_]*)"
)
# impl 块内的方法行（含顶层 pub 变体）。
FN_LINE_RE = re.compile(
    r"^\s*(?:pub(?:\([A-Za-z0-9_, ]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)"
)
CHAR_LIT_RE = re.compile(r"'(?:\\.|[^'\\\n])'")

# ---------------------------------------------------------------------------
# Rust 源码「净化」：逐字符剥离注释与字符串字面量（保留换行与行列对齐）。
# 只有净化后的文本参与：标记识别、条目/方法识别、花括号深度、越界 token 扫描。
# ---------------------------------------------------------------------------


def _raw_string_hashes(prefix: str) -> int | None:
    """判断引号前的标识符尾巴是否构成 raw-string 前缀（r#\"..\"# / br#\"..\"#），返回 # 数。"""
    m = re.search(r"([A-Za-z0-9_#]*)$", prefix)
    tok = m.group(1) if m else ""
    if re.fullmatch(r"(?:b?r|rb)(#+)", tok) or tok == "r":
        return tok.count("#")
    return None


def blank_code_lines(text: str) -> list[str]:
    """返回与输入等行数的列表：注释/字符串体的字符替换为空格（换行保留）。

    状态机覆盖：行注释、块注释、普通字符串（含转义）、raw 字符串（含 # 深度）、
    字符字面量（与生命周期撇号区分）。字符串里的花括号不再干扰深度计数。
    """
    out: list[str] = []
    buf: list[str] = []
    raw: list[str] = []
    i, n = 0, len(text)
    state = "code"
    escape = False
    raw_hashes = 0
    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if c == "\n":
            out.append("".join(buf))
            buf = []
            if state == "line_comment":
                state = "code"
            i += 1
            continue
        raw.append(c)
        if state == "code":
            if c == "/" and nxt == "/":
                state = "line_comment"
                buf.append(" ")
                raw.append(nxt)
                buf.append(" ")
                i += 2
                continue
            if c == "/" and nxt == "*":
                state = "block_comment"
                buf.append(" ")
                raw.append(nxt)
                buf.append(" ")
                i += 2
                continue
            if c == '"':
                hashes = _raw_string_hashes("".join(buf))
                if hashes is not None:
                    raw_hashes = hashes
                    state = "raw_string"
                else:
                    state = "string"
                    escape = False
                buf.append(" ")
                i += 1
                continue
            if c == "'":
                m = CHAR_LIT_RE.match(text, i)
                if m:
                    span = m.end() - m.start()
                    buf.append(" " * span)
                    raw.append(text[i + 1 : m.end()])
                    i = m.end()
                    continue
                buf.append(c)  # 生命周期标注，原样保留
                i += 1
                continue
            buf.append(c)
            i += 1
            continue
        if state == "line_comment":
            buf.append(" ")
            i += 1
            continue
        if state == "block_comment":
            if c == "*" and nxt == "/":
                buf.append("  ")
                raw.append(nxt)
                i += 2
                state = "code"
                continue
            buf.append(" ")
            i += 1
            continue
        if state == "string":
            if escape:
                escape = False
            elif c == "\\":
                escape = True
            elif c == '"':
                state = "code"
            buf.append(" ")
            i += 1
            continue
        # raw_string：引号后跟 >= raw_hashes 个 # 才闭合
        if c == '"':
            h = 0
            while h < raw_hashes and i + 1 + h < n and text[i + 1 + h] == "#":
                h += 1
            if h == raw_hashes:
                raw.append(text[i + 1 : i + 1 + h])
                buf.append(" " * (1 + h))
                i += 1 + h
                state = "code"
                continue
        buf.append(" ")
        i += 1
    if buf or raw:
        out.append("".join(buf))
    return out


def line_depths(clean_lines: list[str]) -> list[tuple[int, int]]:
    """每行的 (进入深度, 离开深度)；花括号在净化文本上计数。"""
    recs: list[tuple[int, int]] = []
    depth = 0
    for ln in clean_lines:
        delta = ln.count("{") - ln.count("}")
        recs.append((depth, depth + delta))
        depth += delta
    return recs


# ---------------------------------------------------------------------------
# 导出面枚举
# ---------------------------------------------------------------------------


def _impl_type_name(header: str) -> str:
    h = header.split("{")[0].split("where")[0]
    h = re.sub(r"<[^<>]*>", "", h)  # 去泛型参数（嵌套泛型的 impl 头本仓不存在）
    toks = re.findall(r"[A-Za-z_][A-Za-z0-9_]*", h)
    return toks[-1] if toks else "?"


def enumerate_crate(crate_dir: Path, marker: str) -> tuple[set[str], list[str]]:
    """枚举 crate src 下被 marker 标注的导出符号。

    返回 (符号集合, 未解析清单)。符号带种类前缀：fn: / struct: / trait: /
    impl:Type / method:Type.name / macro:setup_scaffolding。
    未解析 = 标记后面跟了不认识的条目形态（覆盖率断言，宁可失败不可糊过）。
    """
    symbols: set[str] = set()
    unresolved: list[str] = []
    src = crate_dir / "src"
    files = sorted(src.rglob("*.rs")) if src.is_dir() else []
    for path in files:
        rel = path.relative_to(crate_dir.parent.parent)  # 相对 core/
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError as e:  # pragma: no cover - 只读失败按未解析上报
            unresolved.append(f"{rel}: 读取失败 {e}")
            continue
        clean = blank_code_lines(text)
        raw_lines = text.splitlines()
        depths = line_depths(clean)
        if marker == "#[uniffi::export" and "uniffi::setup_scaffolding" in text:
            symbols.add("macro:setup_scaffolding")
        i = 0
        while i < len(clean):
            s = clean[i].strip()
            if not s.startswith(marker) or s.startswith("#[wasm_bindgen_test"):
                i += 1
                continue
            # wasm_bindgen 的 js_name 覆盖导出名（当前树未用，防御性支持）
            js_name = None
            m_js = re.search(r'js_name\s*=\s*"([^"]+)"', raw_lines[i] if i < len(raw_lines) else "")
            if m_js:
                js_name = m_js.group(1)
            # 定位标记后的第一个条目行（跳过属性/空行；注释已被净化为空白）
            j = i + 1
            while j < len(clean) and (not clean[j].strip() or clean[j].strip().startswith("#[")):
                j += 1
            if j >= len(clean):
                unresolved.append(f"{rel}:{i + 1}: 标记后到 EOF 无条目")
                break
            m = ITEM_RE.match(clean[j])
            if not m:
                unresolved.append(f"{rel}:{j + 1}: 标记后条目未识别: {clean[j].strip()[:60]}")
                i = j + 1
                continue
            kind, name = m.group(1), m.group(2)
            if kind == "fn":
                symbols.add(f"fn:{js_name or name}")
                i = j + 1
            elif kind == "struct":
                symbols.add(f"struct:{js_name or name}")
                i = j + 1
            elif kind == "trait":
                symbols.add(f"trait:{name}")
                i = j + 1
            elif kind == "impl":
                ty = _impl_type_name(clean[j])
                symbols.add(f"impl:{ty}")
                d0 = depths[j][0]
                # 找到块体开括号（{ 可能在头行或 where 换行之后）
                k = j
                while k < len(clean) and depths[k][1] <= d0 and k < j + 60:
                    if depths[k][1] < d0:
                        break
                    k += 1
                k += 1  # 进入块体
                while k < len(clean) and depths[k][1] > d0:
                    fm = FN_LINE_RE.match(clean[k])
                    if fm and depths[k][0] == d0 + 1:
                        symbols.add(f"method:{ty}.{fm.group(1)}")
                    k += 1
                i = k
            else:
                # mod/type/const/static/use/union 不是导出形态 -> 覆盖率缺口
                unresolved.append(f"{rel}:{j + 1}: 标记后条目非导出形态: {kind} {name}")
                i = j + 1
    return symbols, unresolved


def enumerate_surface(root: Path) -> tuple[set[str], set[str], list[str]]:
    ffi, warn1 = enumerate_crate(root / "core" / "ffi", "#[uniffi::export")
    wasm, warn2 = enumerate_crate(root / "core" / "wasm", "#[wasm_bindgen")
    if not ffi and root.joinpath("core/ffi/src").is_dir():
        warn1.append("core/ffi: 枚举结果为空（解析器失明或源被清空，一律视为不可信）")
    if not wasm and root.joinpath("core/wasm/src").is_dir():
        warn2.append("core/wasm: 枚举结果为空（解析器失明或源被清空，一律视为不可信）")
    return ffi, wasm, warn1 + warn2


# ---------------------------------------------------------------------------
# 依赖方向（L1-001 / L1-012）
# ---------------------------------------------------------------------------


def core_crates(core_root: Path) -> list[Path]:
    out = []
    if not core_root.is_dir():
        return out
    for child in sorted(core_root.iterdir()):
        if not child.is_dir():
            continue
        if child.name.startswith(("target", "_", "artifacts")):
            continue
        if (child / "Cargo.toml").exists():
            out.append(child)
    return out


def cargo_deps(cargo_path: Path) -> list[tuple[int, str, str]]:
    """解析依赖表：返回 (行号, 依赖名, path 值或空)。只认 *dependencies* 节，
    [workspace].members 等不算依赖（core/Cargo.toml 里合法列着 "ffi"/"wasm"）。"""
    deps: list[tuple[int, str, str]] = []
    section = ""
    for idx, raw in enumerate(cargo_path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
        line = raw.split("#")[0].rstrip() if not raw.strip().startswith("#") else ""
        s = line.strip()
        if s.startswith("[") and s.endswith("]"):
            section = s.strip("[]")
            continue
        if "dependencies" not in section:
            continue
        m = re.match(r'([A-Za-z0-9_-]+)\s*=\s*(.*)', s)
        if not m:
            continue
        name, val = m.group(1), m.group(2).strip()
        pm = re.search(r'path\s*=\s*"([^"]+)"', val)
        deps.append((idx, name, pm.group(1) if pm else ""))
    return deps


def check_dependency_direction(root: Path) -> tuple[list[str], list[str], int]:
    """返回 (违规清单, 提示清单, 扫描 crate 数)。"""
    violations: list[str] = []
    notes: list[str] = []
    core_root = root / "core"
    crates = core_crates(core_root)
    for crate in crates:
        rel = f"core/{crate.name}"
        for line_no, dep, dep_path in cargo_deps(crate / "Cargo.toml"):
            if dep in BOUNDARY_CRATE_NAMES:
                violations.append(
                    f"{rel}/Cargo.toml:{line_no} 依赖 {dep} -- L1-001/L1-012："
                    f"FFI/WASM 是顶层边界，core 内禁止反向依赖"
                )
            if not dep_path:
                continue
            resolved = (crate / dep_path).resolve()
            try:
                in_core = resolved.is_relative_to(core_root.resolve())
            except AttributeError:  # pragma: no cover - py<3.9
                in_core = str(resolved).startswith(str(core_root.resolve()))
            if in_core:
                # 指回 ffi/wasm 目录但用别名（名字对不上）同样算越界
                for b in ("ffi", "wasm"):
                    if crate.name != b and resolved == (core_root / b).resolve():
                        violations.append(
                            f"{rel}/Cargo.toml:{line_no} path 依赖指向 core/{b}（{dep}）-- L1-001/L1-012"
                        )
                continue
            for top in ("desktop", "android"):
                top_dir = root / top
                if top_dir.is_dir() and resolved.is_relative_to(top_dir.resolve()):
                    violations.append(
                        f"{rel}/Cargo.toml:{line_no} path 依赖逃逸进仓库根 {top}/（{dep} -> {dep_path}）-- L1-001"
                    )
                    break
            else:
                notes.append(f"{rel}/Cargo.toml:{line_no} path 依赖逃逸出 core/（{dep} -> {dep_path}），请确认")
    # 源码级 token：注释已剥离，只惩罚真实代码
    for crate in crates:
        if crate.name in ("ffi", "wasm"):
            continue
        src = crate / "src"
        if not src.is_dir():
            continue
        for rs in sorted(src.rglob("*.rs")):
            text = rs.read_text(encoding="utf-8", errors="replace")
            clean = blank_code_lines(text)
            for idx, ln in enumerate(clean, 1):
                m = BOUNDARY_TOKEN_RE.search(ln)
                if m:
                    rel = rs.relative_to(root).as_posix()
                    violations.append(
                        f"{rel}:{idx} 源码出现边界标记 {m.group(0)} -- L1-012：FFI/WASM 边界只允许存在于 core/ffi、core/wasm"
                    )
    return violations, notes, len(crates)


# ---------------------------------------------------------------------------
# 基线与总闸
# ---------------------------------------------------------------------------


def load_baseline(path: Path) -> dict | None:
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def write_baseline(root: Path, baseline: Path) -> tuple[int, list[str]]:
    """刷新基线；依赖违规或覆盖率缺口时拒绝写入（不把不可信状态固化为基线）。"""
    lines: list[str] = []
    dep_violations, _, _ = check_dependency_direction(root)
    ffi, wasm, unresolved = enumerate_surface(root)
    if dep_violations:
        lines.append(f"{TAG} FAIL 依赖方向存在违规 {len(dep_violations)} 条，拒绝刷新基线：")
        lines.extend(f"    {v}" for v in dep_violations[:10])
        return 2, lines
    if unresolved:
        lines.append(f"{TAG} FAIL 导出标记覆盖率缺口（枚举不可信），拒绝刷新基线：")
        lines.extend(f"    {u}" for u in unresolved[:10])
        return 2, lines
    payload = {
        "version": 1,
        "updated": date.today().isoformat(),
        "note": "由 tools/guards/arch_dep_gate.py --update-baseline 生成；导出面只增不减（RM-ARCH-001）。有意新增导出后刷新；删除/改名导出需架构裁定。",
        "ffi": sorted(ffi),
        "wasm": sorted(wasm),
    }
    baseline.parent.mkdir(parents=True, exist_ok=True)
    baseline.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    lines.append(f"{TAG} 基线已写入 {baseline}（ffi {len(ffi)} / wasm {len(wasm)}）")
    return 0, lines


def run_gate(root: Path, baseline: Path) -> tuple[int, list[str]]:
    """--check 主路径。返回 (退出码, 输出行)。"""
    lines: list[str] = []
    failed = False

    dep_violations, dep_notes, crate_count = check_dependency_direction(root)
    if dep_violations:
        failed = True
        lines.append(f"{TAG} FAIL 依赖方向（L1-001/L1-012）违规 {len(dep_violations)} 条：")
        lines.extend(f"    {v}" for v in dep_violations)
    else:
        lines.append(f"{TAG} 依赖方向: OK（扫描 {crate_count} 个 core crate）")
    for note in dep_notes:
        lines.append(f"{TAG} WARN {note}")

    ffi, wasm, unresolved = enumerate_surface(root)
    if unresolved:
        failed = True
        lines.append(f"{TAG} FAIL 导出标记覆盖率缺口（枚举不可信，先修解析或补形态支持）：")
        lines.extend(f"    {u}" for u in unresolved)

    base = load_baseline(baseline)
    if base is None:
        failed = True
        lines.append(f"{TAG} FAIL 基线缺失 {baseline} -- 先跑: python -I tools/guards/arch_dep_gate.py --update-baseline")
        return (2 if failed else 0), lines

    for side, current in (("ffi", ffi), ("wasm", wasm)):
        baseline_syms = set(base.get(side, []))
        removed = sorted(baseline_syms - current)
        added = sorted(current - baseline_syms)
        if removed:
            failed = True
            lines.append(
                f"{TAG} FAIL 导出面收缩({side}): 基线 {len(baseline_syms)} -> 当前 {len(current)}，"
                f"缺失 {len(removed)} 个符号（11-09 Windows 缺 wasm 胶水同类事故）:"
            )
            lines.extend(f"    - {s}" for s in removed)
        if added:
            lines.append(
                f"{TAG} INFO 导出面新增({side}) {len(added)} 个（不阻断；有意保留请刷新基线）:"
            )
            lines.extend(f"    + {s}" for s in added[:20])
        if not removed and not added:
            lines.append(f"{TAG} 导出面({side}): 与基线一致（{len(current)} 符号）")

    return (2 if failed else 0), lines


# ---------------------------------------------------------------------------
# 自测（负例 >= 3：在临时 fixture 上走与正式路径完全相同的 run_gate / write_baseline）
# ---------------------------------------------------------------------------

FIXTURE_FFI_LIB = '''\
uniffi::setup_scaffolding!();

/// 文档注释里的标记必须被忽略：`#[uniffi::export] fn doc_trap() {}`
#[uniffi::export]
pub fn alpha(x: i64) -> i64 { x + 1 }

#[uniffi::export]
fn beta() -> String { format!("{{brace}} {}", "{}") }

/// raw 字符串里的标记 + 不配对花括号，都必须被净化掉
const TRAP_RAW: &str = r#"#[uniffi::export] fn phantom() -> u8 { 7 }"#;

#[uniffi::export]
impl Gizmo {
    fn spin(&self) -> u8 { 1 }
    fn zoom(&self, v: u8) -> u8 {
        let s = "{unbalanced";
        v
    }
    fn outer(&self) -> u8 { fn inner_helper() -> u8 { 9 } inner_helper() }
}

#[uniffi::export]
fn gamma() {}

mod sub;
'''

FIXTURE_FFI_SUB = '''\
#[uniffi::export]
pub fn sub_alpha() -> u64 { 1 }
'''

FIXTURE_WASM_LIB = '''\
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn walpha(v: f64) -> f64 { v * 2.0 }

#[wasm_bindgen]
pub fn wbeta() -> String { "s}".to_string() }

// 注释里的标记必须被忽略：#[wasm_bindgen] pub fn trap() {}
'''

FIXTURE_CORE_TOML = """\
[package]
name = "battle-core"
version = "0.1.0"

[dependencies]
damage-core = { path = "../damage-core" }
serde = "1"
"""


def build_fixture(root: Path) -> None:
    (root / "core/battle-core/src").mkdir(parents=True)
    (root / "core/battle-core/Cargo.toml").write_text(FIXTURE_CORE_TOML, encoding="utf-8")
    (root / "core/battle-core/src/lib.rs").write_text("pub fn add(a: u8, b: u8) -> u8 { a + b }\n", encoding="utf-8")
    (root / "core/ffi/src").mkdir(parents=True)
    (root / "core/ffi/Cargo.toml").write_text(
        '[package]\nname = "loy-showdown-ffi"\nversion = "0.1.0"\n', encoding="utf-8"
    )
    (root / "core/ffi/src/lib.rs").write_text(FIXTURE_FFI_LIB, encoding="utf-8")
    (root / "core/ffi/src/sub.rs").write_text(FIXTURE_FFI_SUB, encoding="utf-8")
    (root / "core/wasm/src").mkdir(parents=True)
    (root / "core/wasm/Cargo.toml").write_text(
        '[package]\nname = "loy-showdown-wasm"\nversion = "0.1.0"\n', encoding="utf-8"
    )
    (root / "core/wasm/src/lib.rs").write_text(FIXTURE_WASM_LIB, encoding="utf-8")


def self_test() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="arch_dep_gate_st_"))
    passed = failed = 0

    def report(name: str, ok: bool, detail: str = "") -> None:
        nonlocal passed, failed
        if ok:
            passed += 1
            print(f"{TAG} [self-test] PASS {name}")
        else:
            failed += 1
            print(f"{TAG} [self-test] FAIL {name} {detail}")

    def fresh(case: str) -> tuple[Path, Path]:
        root = tmp / case
        base = root.parent / f"{case}_baseline.json"
        build_fixture(root)
        return root, base

    # T1 正例：刷基线后干净树必须通过
    root, base = fresh("t01_pass")
    rc, _ = write_baseline(root, base)
    rc2, out = run_gate(root, base)
    report("T1 干净 fixture 通过", rc == 0 and rc2 == 0, f"rc={rc}/{rc2} out={out}")

    # T2 负例：基线缺失
    root, base = fresh("t02_no_baseline")
    rc, out = run_gate(root, base)
    report("T2 基线缺失退出非零", rc != 0 and any("基线缺失" in x for x in out), f"rc={rc}")

    # T3 负例：删一个 ffi 导出函数（alpha）
    root, base = fresh("t03_ffi_fn_removed")
    write_baseline(root, base)
    p = root / "core/ffi/src/lib.rs"
    p.write_text(p.read_text(encoding="utf-8").replace(
        "#[uniffi::export]\npub fn alpha(x: i64) -> i64 { x + 1 }\n\n", ""), encoding="utf-8")
    rc, out = run_gate(root, base)
    report("T3 删 ffi 导出 fn:alpha 退出非零", rc != 0 and any("fn:alpha" in x for x in out), f"rc={rc}")

    # T4 负例：删一个 wasm 导出函数
    root, base = fresh("t04_wasm_fn_removed")
    write_baseline(root, base)
    p = root / "core/wasm/src/lib.rs"
    p.write_text(p.read_text(encoding="utf-8").replace(
        "#[wasm_bindgen]\npub fn walpha(v: f64) -> f64 { v * 2.0 }\n\n", ""), encoding="utf-8")
    rc, out = run_gate(root, base)
    report("T4 删 wasm 导出 fn:walpha 退出非零", rc != 0 and any("fn:walpha" in x for x in out), f"rc={rc}")

    # T5 负例：删 impl 内单个方法（证明方法级枚举有效）
    root, base = fresh("t05_impl_method_removed")
    write_baseline(root, base)
    p = root / "core/ffi/src/lib.rs"
    p.write_text(p.read_text(encoding="utf-8").replace(
        "    fn zoom(&self, v: u8) -> u8 {\n        let s = \"{unbalanced\";\n        v\n    }\n", ""), encoding="utf-8")
    rc, out = run_gate(root, base)
    report("T5 删 impl 方法 method:Gizmo.zoom 退出非零", rc != 0 and any("method:Gizmo.zoom" in x for x in out), f"rc={rc}")

    # T6 负例：battle-core 依赖 ffi（L1-001 反向依赖）
    root, base = fresh("t06_dep_on_ffi")
    write_baseline(root, base)
    p = root / "core/battle-core/Cargo.toml"
    p.write_text(p.read_text(encoding="utf-8") + 'loy-showdown-ffi = { path = "../ffi" }\n', encoding="utf-8")
    rc, out = run_gate(root, base)
    report("T6 battle-core 依赖 loy-showdown-ffi 退出非零",
           rc != 0 and any("loy-showdown-ffi" in x and "依赖" in x for x in out), f"rc={rc}")

    # T7 负例：path 依赖逃逸进 desktop/
    root, base = fresh("t07_dep_escape_desktop")
    (root / "desktop/src-tauri").mkdir(parents=True)
    write_baseline(root, base)
    p = root / "core/battle-core/Cargo.toml"
    p.write_text(p.read_text(encoding="utf-8") + 'tauri-thing = { path = "../../desktop/src-tauri" }\n', encoding="utf-8")
    rc, out = run_gate(root, base)
    report("T7 path 依赖逃逸进 desktop/ 退出非零", rc != 0 and any("desktop" in x for x in out), f"rc={rc}")

    # T8 负例：battle-core 源码出现 wasm_bindgen（源码级 token，注释除外）
    root, base = fresh("t08_source_token_leak")
    write_baseline(root, base)
    p = root / "core/battle-core/src/lib.rs"
    p.write_text(p.read_text(encoding="utf-8") + "\n// 注释里的 wasm_bindgen 不算\nuse wasm_bindgen::prelude::*;\n", encoding="utf-8")
    rc, out = run_gate(root, base)
    report("T8 源码级 wasm_bindgen 泄漏退出非零（注释行不算）",
           rc != 0 and any("wasm_bindgen" in x and "battle-core" in x for x in out), f"rc={rc}")

    # T9 负例：标记后跟非导出形态（覆盖率断言，宁可失败不可糊过）
    root, base = fresh("t09_unresolved_marker")
    write_baseline(root, base)
    p = root / "core/ffi/src/lib.rs"
    p.write_text(p.read_text(encoding="utf-8") + "\n#[uniffi::export]\nconst WEIRD: u8 = 1;\n", encoding="utf-8")
    rc, out = run_gate(root, base)
    report("T9 标记后非导出形态退出非零（覆盖率缺口）",
           rc != 0 and any("未识别" in x or "非导出形态" in x for x in out), f"rc={rc}")

    # T10 真实树冒烟：枚举非空且量级在线（低于地板 = 解析器失明或源被清空）
    ffi, wasm, unresolved = enumerate_surface(ROOT)
    n_impl = sum(1 for s in ffi if s.startswith("impl:"))
    report(
        "T10 真实树冒烟（ffi>=180 / wasm>=140 / scaffolding / >=2 impl）",
        len(ffi) >= 180 and len(wasm) >= 140
        and "macro:setup_scaffolding" in ffi and n_impl >= 2 and not unresolved,
        f"ffi={len(ffi)} wasm={len(wasm)} impl={n_impl} unresolved={unresolved[:3]}",
    )

    shutil.rmtree(tmp, ignore_errors=True)
    print(f"{TAG} [self-test] {passed} pass / {failed} fail（负例 8 个：T2-T9）")
    return 0 if failed == 0 else 1


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="架构依赖闸 + FFI/WASM 导出面基线（RM-ARCH-001）")
    ap.add_argument("--check", action="store_true", help="依赖方向 + 导出面基线（默认动作）")
    ap.add_argument("--update-baseline", action="store_true", help="用当前树刷新导出面基线")
    ap.add_argument("--self-test", action="store_true", help="负例自测")
    ap.add_argument("--root", default=None, help="仓库根（默认：脚本所在仓库）")
    ap.add_argument("--baseline", default=None, help="基线路径（默认：tools/guards/arch_dep_gate_baseline.json）")
    args = ap.parse_args(argv)

    modes = [args.check, args.update_baseline, args.self_test]
    if sum(bool(x) for x in modes) > 1:
        print(f"{TAG} --check / --update-baseline / --self-test 只能选一个", file=sys.stderr)
        return 1
    if args.self_test:
        return self_test()

    root = Path(args.root).resolve() if args.root else ROOT
    baseline = Path(args.baseline).resolve() if args.baseline else DEFAULT_BASELINE
    if args.update_baseline:
        rc, lines = write_baseline(root, baseline)
    else:
        rc, lines = run_gate(root, baseline)
    print("\n".join(lines))
    if rc == 0:
        print(f"{TAG} --check OK" if not args.update_baseline else f"{TAG} done")
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
