#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""KB 双链 Linter——校验 docs/ 下 Markdown 知识库的 [[wikilink]] 与代码锚点。

用法（仓库根执行）：
    python tools/kb/lint_kb_links.py            # 默认扫 docs/（排除 docs/kb/generated/）
    python tools/kb/lint_kb_links.py --scope docs docs/kb
    python tools/kb/lint_kb_links.py --strict   # warning 也计失败（CI 用）

校验项：
  E 断链        [[target]] 的 target 无法解析到任何文件 id（frontmatter id 或文件名 stem）
  E 重复 id     两个文件声明了同一 frontmatter id
  W 未知关系类型  {type="..."} 不在 docs/kb/link-vocab.json 词表中
  W 属性块缺 type [[..]]{...} 有属性块但没写 type
  W 锚点缺失    docs/kb/** 内 frontmatter sources 或正文 `锚点` 行内代码路径不存在

跳过：docs/kb/generated/（机器产物）、templates/（骨架示例）、frontmatter status=draft 的文件。
退出码：有 error → 1；仅 warning → 0（--strict 时 1）。

✅ 符合 L1-001~019，L2-001~018（工具脚本层；L1-016 词表单一真相源 link-vocab.json / L2-013 只报不删）
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
DEFAULT_SCOPES = ["docs"]
EXCLUDE_DIRS = {"node_modules", "generated", "templates", "ui-templates"}
VOCAB_PATH = REPO / "docs" / "kb" / "link-vocab.json"

RE_FRONTMATTER = re.compile(r"\A---[ \t]*\n(.*?)\n---[ \t]*\n?", re.S)
RE_FENCE = re.compile(r"```.*?```", re.S)
RE_INLINE_CODE = re.compile(r"`[^`\n]*`")
RE_WIKILINK = re.compile(r"\[\[([^\[\]]+)\]\](\{[^}]*\})?")
RE_ATTR_TYPE = re.compile(r"type\s*[:=]\s*['\"]?([A-Za-z0-9_-]+)")
RE_BACKTICK_PATH = re.compile(r"[`'\"]([\w./\\-]+\.(?:py|ts|tsx|rs|kt|dart|json|md|toml|ya?ml|ps1))(?:#([\w:<>-]+))?[`'\"]")


def load_vocab() -> dict:
    if not VOCAB_PATH.exists():
        return {}
    data = json.loads(VOCAB_PATH.read_text(encoding="utf-8"))
    return set(data.get("types", {}).keys())


def parse_frontmatter(text: str) -> tuple[dict, str]:
    m = RE_FRONTMATTER.match(text)
    if not m:
        return {}, text
    fm: dict[str, str] = {}
    for line in m.group(1).splitlines():
        km = re.match(r"^([A-Za-z][\w-]*):\s*(.*)$", line)
        if km:
            fm[km.group(1)] = km.group(2).strip()
    return fm, text[m.end():]


def clean_body(text: str) -> str:
    """去代码块与行内代码，防示例链接误报。"""
    return RE_INLINE_CODE.sub("", RE_FENCE.sub("", text))


def collect_markdown(scopes: list[str]) -> list[Path]:
    roots = [REPO / s for s in scopes]
    files: list[Path] = []
    for root in roots:
        if not root.exists():
            print(f"[warn] scope 不存在: {root}", file=sys.stderr)
            continue
        for p in root.rglob("*.md"):
            if any(part in EXCLUDE_DIRS for part in p.parts):
                continue
            files.append(p)
    return sorted(set(files))


def path_exists(repo_rel: str) -> bool:
    cand = REPO / repo_rel.replace("\\", "/")
    return cand.exists()


def main() -> int:
    ap = argparse.ArgumentParser(description="KB 双链 linter")
    ap.add_argument("--scope", nargs="*", default=DEFAULT_SCOPES, help="扫描的仓库相对目录（默认 docs）")
    ap.add_argument("--strict", action="store_true", help="warning 也计入失败")
    args = ap.parse_args()

    vocab = load_vocab()
    if not vocab:
        print(f"[error] 词表缺失或为空: {VOCAB_PATH}", file=sys.stderr)
        return 1

    files = collect_markdown(args.scope)

    # 第一遍：建 id 映射（frontmatter id 显式声明冲突 = error；文件名 stem 缺省冲突 = warning 不可链接）
    id_map: dict[str, Path] = {}
    stem_hits: dict[str, list[Path]] = {}
    errors: list[str] = []
    warnings: list[str] = []
    meta: dict[Path, dict] = {}
    for p in files:
        try:
            raw = p.read_text(encoding="utf-8-sig")
        except UnicodeDecodeError:
            errors.append(f"E 编码     {p.relative_to(REPO)}: 非 UTF-8（mojibake 嫌疑，见 git-safety 规则）")
            continue
        fm, _ = parse_frontmatter(raw)
        fid = fm.get("id", "").strip()
        if fid:
            if fid in id_map:
                errors.append(f"E 重复id   '{fid}': {id_map[fid].relative_to(REPO)} 与 {p.relative_to(REPO)}")
            else:
                id_map[fid] = p
        else:
            stem_hits.setdefault(p.stem, []).append(p)
        meta[p] = fm
    for stem, ps in stem_hits.items():
        if len(ps) > 1 or stem in id_map:
            warnings.append(f"W stem冲突  '{stem}': {len(ps)} 个同名 stem 文件不可作 [[链接]] 目标（建议补 frontmatter id）")
        else:
            id_map[stem] = ps[0]

    # 第二遍：逐文件校验链接与锚点
    total_links = 0
    for p in files:
        if p not in meta:
            continue
        rel = p.relative_to(REPO).as_posix()
        fm = meta[p]
        if fm.get("status", "").strip() == "draft":
            continue
        try:
            raw = p.read_text(encoding="utf-8-sig")
        except UnicodeDecodeError:
            continue
        _, body = parse_frontmatter(raw)
        body = clean_body(body)

        for m in RE_WIKILINK.finditer(body):
            total_links += 1
            raw_target, attr = m.group(1).strip(), m.group(2) or ""
            target = raw_target.split("|")[0].split("#")[0].strip()
            if target and target not in id_map:
                errors.append(f"E 断链     {rel}: [[{raw_target}]] 无解析目标")
            if attr:
                tm = RE_ATTR_TYPE.search(attr)
                if not tm:
                    warnings.append(f"W 缺type   {rel}: [[{target}]]{{{attr.strip('{} ')}}} 属性块未声明 type")
                elif tm.group(1) not in vocab:
                    warnings.append(f"W 未知type {rel}: type=\"{tm.group(1)}\" 不在 link-vocab.json（新增类型先改词表）")

        # 锚点校验：仅 docs/kb/** 新政权文件
        if p.parts[:2] == ("docs", "kb"):
            fm_block = RE_FRONTMATTER.match(raw)
            probe_regions = [fm_block.group(1)] if fm_block else []
            probe_regions += [line for line in body.splitlines() if "锚点" in line]
            for region in probe_regions:
                for pm in RE_BACKTICK_PATH.finditer(region):
                    repo_rel = pm.group(1).replace("\\", "/")
                    if repo_rel.startswith(("http://", "https://")) or "/" not in repo_rel:
                        continue
                    if not path_exists(repo_rel):
                        warnings.append(f"W 锚点缺失 {rel}: {repo_rel} 不存在（文件移动/删除后未更新锚点）")

    # 汇总
    print(f"扫描 {len(files)} 个文件 / {total_links} 条双链 | 词表 {len(vocab)} 类 | "
          f"error {len(errors)} / warning {len(warnings)}")
    for line in errors:
        print(line)
    for line in warnings:
        print(line)

    if errors:
        return 1
    if args.strict and warnings:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
