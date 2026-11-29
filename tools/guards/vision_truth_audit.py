#!/usr/bin/env python
"""视觉真值写入审计（L1-020 · RM-REC-001）：枚举写入真值的入口，判定来源参数是否收窄。

规则来源：`.trae/rules/整体.md` L1-020 + `.agents/skills/loy-codereview/SKILL.md` 10.12。
与 `vision_write_guard.py` 的分工：
  - `vision_write_guard.py` 是**事后 diff 闸**（只看新增行，命中「写入口 + 视觉来源」即失败）；
  - 本脚本是**存量审计**（枚举当前所有写入口，看它们的来源参数有没有被**类型收窄**成
    `TruthOrigin`，即 `desktop/web/packages/web-app/src/lib/truthOrigin.ts` 的示范契约）。
前者防"新写的违规"，后者回答"还有哪些写入口可以塞进任意字符串来源"——两者互补，不互相替代。

## 分类（每个入口一行）
- `yes`     ：来源形参已收窄为 `TruthOrigin`（`tsc` 会拒绝 `EvidenceOrigin` / `'vision'`）；
- `no`      ：来源形参是裸字符串（`string` / `String` / `&str` / `any` / `unknown`），
              第三方可传 `'vision'`——**历史欠账，不算硬失败**（否则一片红、闸失去信号）；
- `unknown` ：未见来源形参 / 来源用枚举但未与 `TruthOrigin` 建立对应，需人工裁定。

## 硬失败（唯一判「不通过」的条件）
某一行**同时**命中「写入口标识」+「视觉来源标识」且不是注释 ⇒ 已确认视觉写入真值路径。
其余非零退出码（2 = 路径错、3 = 谓词未落地）表示"没有判定"，不是"判定为违规"。

## 退出码
- `--json`      ：0（纯数据，不判定）；2 = 显式扫描根不存在（路径写错，不静默扫 0 个文件）；
- `--check`     ：0 = 通过（存在已收窄入口且无确认视觉写入）；1 = 存在确认视觉写入；
                  2 = 显式扫描根不存在；3 = 无任何已收窄入口（谓词无法证明约束真的存在，视为未落地）；
- `--self-test` ：0 = 3 个样例分类全对，1 = 有样例分类错误。

用法：
  python -I tools/guards/vision_truth_audit.py --json
  python -I tools/guards/vision_truth_audit.py --check
  python -I tools/guards/vision_truth_audit.py --self-test
  python -I tools/guards/vision_truth_audit.py --json --paths desktop/web/packages/web-app/src
  git diff --cached --name-only | python -I tools/guards/vision_truth_audit.py --json --stdin-paths

只读：全脚本只 `Path.read_text` / `rglob`，不写文件、不改仓库、不启动子进程。
"""

from __future__ import annotations

import importlib.util
import json
import re
import sys
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable, Iterator, Sequence

REPO_ROOT = Path(__file__).resolve().parents[2]
GUARD_PATH = Path(__file__).with_name("vision_write_guard.py")

# 语言族 → 文件后缀（TS 与 JS 同族：声明关键字与类型注解语法一致）
LANG_BY_SUFFIX = {
    ".ts": "ts",
    ".tsx": "ts",
    ".mts": "ts",
    ".cts": "ts",
    ".js": "ts",
    ".jsx": "ts",
    ".mjs": "ts",
    ".cjs": "ts",
    ".kt": "kotlin",
    ".kts": "kotlin",
    ".rs": "rust",
    ".dart": "dart",
}

# 声明关键字（用于把"调用点"与"定义"分开）
DECL_KEYWORDS = {
    "ts": ("function", "const", "let", "var", "type", "interface", "class"),
    "kotlin": ("fun", "val", "var", "class", "object"),
    "rust": ("fn", "struct", "enum", "const", "static"),
    "dart": ("void", "Future", "static", "const", "final", "class"),
}

# 遍历时跳过的目录（构建产物 / 依赖 / 中间态）
EXCLUDE_DIRS = {
    ".git", ".gradle", ".idea", ".venv", "venv", "__pycache__", "node_modules",
    "dist", "build", "target", "_loy_build", ".tmp_seedcmp", "generated",
}

# 默认扫描根（写入真值的代码实际所在的目录；只读扫描）
DEFAULT_ROOTS = (
    "desktop/web/packages/web-app/src",
    "desktop/web/packages/desktop-app/src",
    "desktop/web/packages/shared-ui/src",
    "core/ffi/src",
    "core/wasm/src",
    "core/battle-core/src",
    "core/boundary-common/src",
    "core/protocol-wire/src",
    "android/app/src/main/kotlin",
    # RM-REC-001 write_scope 内的识别模块（当前无写入口命中；纳入是为让新代码一加进来就被审计到）
    "android/feature/ai-assistant",
)

# 注释前缀（命中即不参与判定：注释里提"视觉"是正常的文档写法）
COMMENT_PREFIXES = ("//", "#", "*", "/*", "--")

# 导入/导出/use 声明前缀：这些行只是把符号引进作用域，不是写入路径
IMPORT_PREFIXES = ("import ", "from ", "use ", "export {", "export type {", "pub use ")

# 裸字符串来源类型（可接收任意字符串 ⇒ 也能接收 'vision' / 'ocr'）
STRINGISH_TYPES = {"string", "str", "&str", "&'static str", "&'a str", "any", "unknown"}

# 来源形参名（origin 族优先，其次 source 族）
ORIGIN_PARAM_RE = re.compile(r"\b(origin|provenance|truth_?origin)\w*\s*\??\s*:\s*([^,)\n=]+)")
SOURCE_PARAM_RE = re.compile(r"\b(source|src|via|channel|from)\w*\s*\??\s*:\s*([^,)\n=]+)")

# 形参窗口结束条件（签名读完即停，避免把函数体算进"签名"）
WINDOW_STOP_SUFFIX = ("{", "}", ";", "=>")
WINDOW_MAX_LINES = 14


# ── 同目录闸复用口径（单一真相源，L1-016） ──────────────────────────────


def _load_sibling_guard() -> tuple[tuple[str, ...], tuple[str, ...]]:
    """按绝对路径加载 `vision_write_guard.py`，复用它唯一的写入口 / 视觉来源清单。

    走 importlib 而非 `import vision_write_guard`：`python -I` 是隔离模式
    （3.11 起隐含 `-P`，sys.path 不含脚本目录），普通 import 会失败。
    若同目录闸缺失，直接硬退——宁可不跑，也不在这里复制一份会漂移的清单（L1-016）。
    """
    if not GUARD_PATH.is_file():
        raise SystemExit(f"缺少同目录闸 {GUARD_PATH}（写入口清单唯一真相源），审计无法进行")
    spec = importlib.util.spec_from_file_location("loy_vision_write_guard", GUARD_PATH)
    if spec is None or spec.loader is None:
        raise SystemExit(f"无法加载 {GUARD_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return tuple(module.WRITE_CALLS), tuple(module.VISION_TOKENS)


WRITE_CALLS, VISION_TOKENS = _load_sibling_guard()

_WRITE_ID_RE = re.compile(
    r"\b(" + "|".join(re.escape(i) for i in sorted(WRITE_CALLS, key=len, reverse=True)) + r")\b",
    re.IGNORECASE,
)


# ── 数据结构 ────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Entry:
    """一个写入真值的入口（或一处调用点）。"""

    entry: str
    kind: str  # declaration | call_site
    file: str  # 仓库相对路径（posix）
    line: int
    lang: str
    narrowed: str  # yes | no | unknown
    evidence: str


@dataclass(frozen=True)
class VisionHit:
    """已确认的视觉写入行（写入口 + 视觉来源同现，非注释）。"""

    entry: str
    file: str
    line: int
    text: str


@dataclass
class AuditResult:
    entries: list[Entry]
    vision_confirmed: list[VisionHit]
    scanned_files: int
    roots: list[str]

    @property
    def narrowed(self) -> list[Entry]:
        return [e for e in self.entries if e.narrowed == "yes"]

    @property
    def not_narrowed(self) -> list[Entry]:
        return [e for e in self.entries if e.narrowed == "no"]

    @property
    def unknown(self) -> list[Entry]:
        return [e for e in self.entries if e.narrowed == "unknown"]

    def to_json(self) -> dict:
        return {
            "rule": "L1-020 视觉零权级（视觉/OCR 恒零权级，只校准不赋值）",
            "item": "RM-REC-001",
            "roots": self.roots,
            "scanned_files": self.scanned_files,
            "entries": [asdict(e) for e in self.entries],
            "vision_confirmed": [asdict(v) for v in self.vision_confirmed],
            "summary": {
                "entries": len(self.entries),
                "declarations": len([e for e in self.entries if e.kind == "declaration"]),
                "call_sites": len([e for e in self.entries if e.kind == "call_site"]),
                "narrowed": len(self.narrowed),
                "not_narrowed": len(self.not_narrowed),
                "unknown": len(self.unknown),
                "vision_confirmed": len(self.vision_confirmed),
            },
        }


# ── 文本判定 ────────────────────────────────────────────────────────────


def is_comment(line: str) -> bool:
    s = line.strip()
    if not s:
        return True
    return s.startswith(COMMENT_PREFIXES)


def starts_import_block(line: str) -> bool:
    """是否为导入块的首行（含 `import {` / `export type {` / `use ...::{` 这类多行写法）。"""
    return line.strip().startswith(IMPORT_PREFIXES)


def closes_import_block(line: str) -> bool:
    """导入块结束判定：出现 ` from `、或以 `;` / `}` 收尾（TS 与 Rust 的常见收尾）。"""
    s = line.strip()
    return (" from " in s) or s.endswith(";") or s.endswith("}")


def _norm_type(raw: str) -> str:
    return re.sub(r"\s+", " ", raw).strip().rstrip("?").strip().strip(";").strip()


def classify_signature(window: str) -> tuple[str, str]:
    """按签名窗口判定来源收窄情况，返回 (narrowed, evidence)。

    window 是「声明行 + 形参区」（不含函数体）；判定只看形参的类型注解。
    """
    origin = ORIGIN_PARAM_RE.search(window)
    if origin:
        name, raw_type = origin.group(1), _norm_type(origin.group(2))
        if "truthorigin" in raw_type.lower():
            return "yes", f"来源形参 {name}: {raw_type}（已收窄为 TruthOrigin）"
        if raw_type.lower() in STRINGISH_TYPES:
            return "no", f"来源形参 {name}: {raw_type}（裸字符串，可传 'vision'/'ocr'）"
        return "unknown", f"来源形参 {name}: {raw_type}（非 TruthOrigin，需人工裁定）"

    source = SOURCE_PARAM_RE.search(window)
    if source:
        name, raw_type = source.group(1), _norm_type(source.group(2))
        if raw_type.lower() in STRINGISH_TYPES:
            return "no", f"来源形参 {name}: {raw_type}（裸字符串，可传 'vision'/'ocr'）"
        return "unknown", f"来源形参 {name}: {raw_type}（枚举收口，未与 TruthOrigin 建立对应）"

    return "unknown", "未见来源形参（历史欠账：无法证明来源收窄）"


def _decl_re(lang: str, ident: str) -> re.Pattern[str]:
    keywords = "|".join(DECL_KEYWORDS[lang])
    # 必须 IGNORECASE：清单里同时有 snake_case 与 camelCase 变体，实际源码写法可能与之
    # 大小写不同（如 `upsert_side_pet` 清单项去捕捉 `upsertSidePet` 的声明行）。
    return re.compile(rf"\b(?:{keywords})\s+{re.escape(ident)}\b", re.IGNORECASE)


_ANY_DECL_RE = {
    lang: re.compile(
        r"\b(?:" + "|".join(keywords) + r")\s+([A-Za-z_$][\w$]*)"
    )
    for lang, keywords in DECL_KEYWORDS.items()
}

_TRUTH_ORIGIN_PARAM_RE = re.compile(r"\borigin\s*\??\s*:\s*TruthOrigin\b")


def _signature_window(lines: Sequence[str], start: int) -> tuple[str, int]:
    """从声明行（0 基）向后取形参区，返回 (窗口文本, 结束行号 1 基)。"""
    collected: list[str] = []
    for idx in range(start, min(start + WINDOW_MAX_LINES, len(lines))):
        raw = lines[idx].rstrip("\n")
        collected.append(raw)
        s = raw.strip()
        if s.endswith(WINDOW_STOP_SUFFIX) or s.startswith("}"):
            break
    return "\n".join(collected), start + len(collected)


def _rel(path: Path, root: Path) -> str:
    try:
        return path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return path.as_posix()


def _vision_token_in(line: str) -> bool:
    low = line.lower()
    return any(token in low for token in VISION_TOKENS)


# ── 扫描 ────────────────────────────────────────────────────────────────


def iter_source_files(roots: Iterable[Path]) -> Iterator[Path]:
    seen: set[Path] = set()
    for root in roots:
        if not root.exists():
            continue
        candidates = [root] if root.is_file() else sorted(root.rglob("*"))
        for path in candidates:
            if not path.is_file() or path.suffix.lower() not in LANG_BY_SUFFIX:
                continue
            if any(part in EXCLUDE_DIRS for part in path.parts):
                continue
            resolved = path.resolve()
            if resolved in seen:
                continue
            seen.add(resolved)
            yield path


def scan_file(path: Path, base: Path) -> tuple[list[Entry], list[VisionHit]]:
    """扫描单个文件：产出入口行 + 已确认视觉写入行。"""
    lang = LANG_BY_SUFFIX.get(path.suffix.lower())
    if lang is None:
        return [], []
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return [], []
    lines = text.splitlines()
    rel = _rel(path, base)

    occurrences: dict[str, list[int]] = {}
    spellings: dict[str, str] = {}  # lower_name -> 源码里的真实写法（camelCase / snake_case）
    declarations: dict[str, tuple[int, str, str]] = {}  # lower_name -> (行号, 签名窗口, 显示名)
    hits: list[VisionHit] = []
    decl_res = {ident: _decl_re(lang, ident) for ident in WRITE_CALLS}

    in_import_block = False

    for idx, raw in enumerate(lines):
        stripped = raw.strip()

        # 多行导入块（`import {` / `export type {` / `use x::{` 后逐行列名）整体跳过：
        # 块内的裸名字只是符号引用，不是写入路径（desktop-app 的 20 项 import 块就是这种形态）。
        if in_import_block:
            in_import_block = not closes_import_block(stripped)
            continue
        if starts_import_block(stripped):
            in_import_block = not closes_import_block(stripped)
            continue

        matched = _WRITE_ID_RE.findall(raw)

        if matched:
            # 注释行只提及符号，不构成写入路径（否则契约文档自己会被当成写入口）
            if not is_comment(raw):
                for ident in matched:
                    occurrences.setdefault(ident.lower(), []).append(idx + 1)
                    spellings.setdefault(ident.lower(), ident)
                    if _vision_token_in(raw):
                        hits.append(
                            VisionHit(entry=ident, file=rel, line=idx + 1, text=raw.strip()[:160])
                        )
            matched_lower = {m.lower() for m in matched}
            for ident, pattern in decl_res.items():
                if ident.lower() in matched_lower and pattern.search(raw):
                    window, _end = _signature_window(lines, idx)
                    declarations.setdefault(ident.lower(), (idx + 1, window, ident))
            continue

        # 非清单名、但形参已收窄为 TruthOrigin 的写入口（示范契约的落地处）。
        # 声明行常把形参换行（`= (` / `(` 后换行），故先认声明行、再看签名窗口。
        if "(" not in raw:
            continue
        generic = _ANY_DECL_RE[lang].search(raw)
        if not generic:
            continue
        window, _end = _signature_window(lines, idx)
        if _TRUTH_ORIGIN_PARAM_RE.search(window):
            name = generic.group(1)
            declarations.setdefault(name.lower(), (idx + 1, window, name))

    entries: list[Entry] = []
    for lowered, (line_no, window, display) in sorted(declarations.items()):
        narrowed, evidence = classify_signature(window)
        entries.append(
            Entry(
                entry=spellings.get(lowered, display),
                kind="declaration",
                file=rel,
                line=line_no,
                lang=lang,
                narrowed=narrowed,
                evidence=evidence,
            )
        )

    # 仅见调用点（定义在别的文件）：来源无法从本文件判定 ⇒ unknown，但仍是写入路径
    for ident, lines_hit in sorted(occurrences.items()):
        if ident in declarations:
            continue
        entries.append(
            Entry(
                entry=spellings.get(ident, _canonical_name(ident)),
                kind="call_site",
                file=rel,
                line=lines_hit[0],
                lang=lang,
                narrowed="unknown",
                evidence=f"仅见调用点（{len(lines_hit)} 处），定义在别处，来源需在定义处收窄",
            )
        )

    return entries, hits


_CANONICAL = {ident.lower(): ident for ident in WRITE_CALLS}


def _canonical_name(lowered: str) -> str:
    return _CANONICAL.get(lowered, lowered)


def scan_roots(roots: Sequence[Path], base: Path | None = None) -> AuditResult:
    base = base or REPO_ROOT
    entries: list[Entry] = []
    hits: list[VisionHit] = []
    files = 0
    for path in iter_source_files(roots):
        files += 1
        file_entries, file_hits = scan_file(path, base)
        entries.extend(file_entries)
        hits.extend(file_hits)
    entries.sort(key=lambda e: (e.file, e.line, e.entry.lower()))
    return AuditResult(
        entries=entries,
        vision_confirmed=hits,
        scanned_files=files,
        roots=[_rel(r, base) if r.is_absolute() else r.as_posix() for r in roots],
    )


# ── 输出 ────────────────────────────────────────────────────────────────


def format_check(result: AuditResult) -> tuple[str, int]:
    """谓词模式输出，返回 (文本, 退出码)。"""
    narrowed = result.narrowed
    lines = [
        "视觉真值写入审计（L1-020 · RM-REC-001）",
        f"  扫描根 {len(result.roots)} 处 / 源文件 {result.scanned_files} 个",
        f"  已收窄(yes)          : {len(narrowed)}",
        f"  裸字符串来源(no)     : {len(result.not_narrowed)}",
        f"  未标注/枚举(unknown) : {len(result.unknown)}",
        f"  已确认视觉写入(硬失败): {len(result.vision_confirmed)}",
    ]

    for entry in narrowed:
        lines.append(f"  OK   {entry.file}:{entry.line} {entry.entry} —— {entry.evidence}")
    for entry in result.not_narrowed[:20]:
        lines.append(f"  OPEN {entry.file}:{entry.line} {entry.entry} —— {entry.evidence}")
    if len(result.not_narrowed) > 20:
        lines.append(f"  ...（裸字符串来源另有 {len(result.not_narrowed) - 20} 条，见 --json）")
    for hit in result.vision_confirmed:
        lines.append(f"  FAIL {hit.file}:{hit.line} {hit.entry} —— {hit.text}")

    if result.vision_confirmed:
        lines.append(
            "判定：不通过——写入口与视觉来源同现（L1-020：视觉只校准不赋值，须改为协议/引擎/配置来源）"
        )
        return "\n".join(lines), 1
    if not narrowed:
        lines.append(
            "判定：未落地——没有任何来源已收窄为 TruthOrigin 的入口，谓词无法证明约束存在"
            "（示范契约见 web-app/src/lib/truthOrigin.ts）"
        )
        return "\n".join(lines), 3

    lines.append(
        f"判定：通过——存在 {len(narrowed)} 处已收窄入口（TruthOrigin 拒绝 EvidenceOrigin），"
        "未发现已确认的视觉写入；裸字符串/未标注入口为历史欠账（见上 OPEN 行，不阻断）"
    )
    return "\n".join(lines), 0


# ── 自测 ────────────────────────────────────────────────────────────────


def self_test() -> int:
    """3 个样例（真值写入 / 证据写入 / 未标注），断言分类正确。"""
    truth_sample = (
        "import type { TruthOrigin } from './truthOrigin';\n"
        "export type ApplyTruthField = (\n"
        "  origin: TruthOrigin,\n"
        "  field: string,\n"
        ") => void;\n"
        "export const ok = (origin: TruthOrigin) => applyTruthField(origin, 'roster');\n"
    )
    evidence_sample = (
        "export function setCarriedSkills(\n"
        "  side: number,\n"
        "  idx: number,\n"
        "  skills: string,\n"
        "  origin: string,\n"
        "): void {}\n"
        "const ocrIds = ['a'];\n"
        "setCarriedSkills(1, 2, ocrIds, 'vision');\n"
    )
    unlabeled_sample = (
        "export function upsertSidePet(side: number, idx: number, petJson: string): void {}\n"
        "upsertSidePet(0, 1, '{}');\n"
    )

    failures = 0
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "truth_write.ts").write_text(truth_sample, encoding="utf-8")
        (root / "evidence_write.ts").write_text(evidence_sample, encoding="utf-8")
        (root / "unlabeled.ts").write_text(unlabeled_sample, encoding="utf-8")
        result = scan_roots([root], base=root)

    # 名字归一化（去掉下划线/大小写差异）再建索引：清单里同名入口有 snake_case 与
    # camelCase 两种写法，断言按"归一化名"查找才不会因拼写变体误判缺失。
    def key(name: str) -> str:
        return re.sub(r"[^a-z0-9]", "", name.lower())

    by_name = {key(e.entry): e for e in result.entries}

    def expect(label: str, ok: bool, detail: str) -> None:
        nonlocal failures
        if ok:
            print(f"  OK   {label}: {detail}")
        else:
            failures += 1
            print(f"  FAIL {label}: {detail}")

    truth = by_name.get(key("ApplyTruthField"))
    expect(
        "真值写入样例",
        truth is not None and truth.narrowed == "yes",
        f"narrowed={truth.narrowed if truth else 'MISSING'}（期望 yes）",
    )

    evidence = by_name.get(key("setCarriedSkills"))
    expect(
        "证据写入样例",
        evidence is not None and evidence.narrowed == "no",
        f"narrowed={evidence.narrowed if evidence else 'MISSING'}（期望 no）",
    )
    expect(
        "证据写入样例·硬失败",
        any(key(h.entry) == key("setCarriedSkills") for h in result.vision_confirmed),
        f"vision_confirmed={len(result.vision_confirmed)} 条（期望 ≥1）",
    )

    unlabeled = by_name.get(key("upsertSidePet"))
    expect(
        "未标注样例",
        unlabeled is not None and unlabeled.narrowed == "unknown",
        f"narrowed={unlabeled.narrowed if unlabeled else 'MISSING'}（期望 unknown）",
    )

    total = 4
    print(f"self-test: {total - failures}/{total} passed")
    return 1 if failures else 0


# ── 入口 ────────────────────────────────────────────────────────────────


def _parse_paths(argv: list[str]) -> list[Path] | None:
    """`--paths a b c` / `--stdin-paths`；未指定返回 None（用默认扫描根）。"""
    raw: list[str] = []
    if "--paths" in argv:
        idx = argv.index("--paths") + 1
        while idx < len(argv) and not argv[idx].startswith("--"):
            raw.append(argv[idx])
            idx += 1
    if "--stdin-paths" in argv:
        raw.extend(line.strip() for line in sys.stdin if line.strip())
    if not raw:
        return None
    paths: list[Path] = []
    for item in raw:
        p = Path(item)
        paths.append(p if p.is_absolute() else REPO_ROOT / p)
    return paths


def _ensure_utf8_stdout() -> None:
    """`--json` 数据通道强制 UTF-8。

    实际效果：Windows 下 Python 的 stdout 被管道 / 文件接管时按 locale 编码（本机 cp936），
    JSON 落盘就成了非 UTF-8 字节，任何 `json.load(encoding="utf-8")` 的消费方会直接解码失败。
    只对 `--json` 生效：人读的 `--check` 输出保持平台默认编码，避免在 936 代码页的控制台 /
    采集管道里把中文写成乱码（与同目录 `vision_write_guard.py` 的输出行为一致）。
    """
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, OSError):  # 老解释器 / 已被替换的流：不阻断判定
        pass


def main(argv: list[str]) -> int:
    if "--self-test" in argv:
        return self_test()

    explicit = _parse_paths(argv)
    if explicit is None:
        # 默认扫描根按存在性过滤（仓库布局变化时少几个根不算错）
        roots = [REPO_ROOT / r for r in DEFAULT_ROOTS if (REPO_ROOT / r).exists()]
    else:
        missing = [p for p in explicit if not p.exists()]
        if missing:
            # 路径写错时不能静默扫 0 个文件（那会把路径错误伪装成「口径未落地」）
            for p in missing:
                print(f"扫描根不存在：{p}", file=sys.stderr)
            return 2
        roots = explicit
    if not roots:
        print("没有任何可扫描的根目录", file=sys.stderr)
        return 2

    result = scan_roots(roots)

    if "--json" in argv:
        _ensure_utf8_stdout()
        print(json.dumps(result.to_json(), ensure_ascii=False, indent=2))
        return 0

    text, code = format_check(result)
    print(text)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
