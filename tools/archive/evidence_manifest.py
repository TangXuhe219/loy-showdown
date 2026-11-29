#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""证据包 manifest 生成 / 对账（ADR-309）。

用法（仓库根执行）：
    # 采集目录生成 manifest（可随后连同目录结构入 git，二进制本身进 NAS）
    python tools/archive/evidence_manifest.py --write <证据目录> --case A5-20261120 --device "Redmi Note13"
    # 校验：文件缺失 / 哈希不符 / nas_path 仍为 PENDING
    python tools/archive/evidence_manifest.py --check <证据目录>
    python tools/archive/evidence_manifest.py --check-all          # 扫 docs/evidence/*/manifest.json

manifest 契约（v1）：
    {
      "schema_version": 1,
      "case": "...", "captured_at": "ISO8601", "device": "...",
      "nas_path": "PENDING" | "/sata1-.../loy_showdown_archive/...",
      "files": [{"path": "相对路径", "bytes": 123, "sha256": "..."}]
    }

规则：
  - `nas_path` 未上传时必须写 PENDING（显式未完成，L1-019），不许省略；
  - `--check` 只读，不修复；哈希不符即退出 1（证据被替换/损坏必须当场发现）；
  - 不哈希 manifest 自身与隐藏文件（.DS_Store 之类）。
  - 不做上传（FTP 凭证不在开发机，见 ADR-309 §5）。

✅ 符合 L1-001~020，L2-001~018（运维工具层）
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
EVIDENCE_DIR = REPO / "docs" / "evidence"
SCHEMA_VERSION = 1
CHUNK = 1024 * 1024


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def iter_files(root: Path) -> list[Path]:
    out: list[Path] = []
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.is_symlink():
            continue
        if path.name == "manifest.json" or path.name.startswith("."):
            continue
        out.append(path)
    return out


def write_manifest(args: argparse.Namespace) -> int:
    root = Path(args.write).resolve()
    if not root.is_dir():
        print(f"[error] 目录不存在：{root}", file=sys.stderr)
        return 1
    files = iter_files(root)
    if not files:
        print(f"[error] 目录里没有可登记文件：{root}", file=sys.stderr)
        return 1

    tz = timezone(timedelta(hours=8))
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "case": args.case or root.name,
        "captured_at": args.captured_at or datetime.now(tz).isoformat(timespec="seconds"),
        "device": args.device or "PENDING",
        "nas_path": args.nas_path or "PENDING",
        "files": [
            {"path": p.relative_to(root).as_posix(), "bytes": p.stat().st_size, "sha256": sha256_of(p)}
            for p in files
        ],
    }
    out = root / "manifest.json"
    out.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    total = sum(f["bytes"] for f in manifest["files"])
    print(f"[ok] {out.relative_to(REPO) if out.is_relative_to(REPO) else out} "
          f"· {len(manifest['files'])} 文件 / {total / 1048576:.1f}MB · case={manifest['case']}")
    if manifest["nas_path"] == "PENDING":
        print("  nas_path=PENDING：上传 NAS 后回填（禁止省略该字段）")
    return 0


def check_manifest(manifest_path: Path, require_uploaded: bool = False) -> tuple[list[str], list[str]]:
    """返回 (problems, notes)。PENDING 只在 --require-uploaded 时算问题——
    完整性（哈希）与完成度（已上传）是两个谓词，混在一起会让上传前的合法状态变成红灯。"""
    problems: list[str] = []
    notes: list[str] = []
    root = manifest_path.parent
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError) as exc:
        return [f"manifest 无法解析：{exc}"], notes
    if data.get("schema_version") != SCHEMA_VERSION:
        problems.append(f"schema_version={data.get('schema_version')!r} != {SCHEMA_VERSION}")
    nas_path = str(data.get("nas_path", "")).strip()
    if not nas_path:
        problems.append("nas_path 缺失（未上传应显式写 PENDING）")
    elif nas_path == "PENDING":
        target = problems if require_uploaded else notes
        target.append("nas_path=PENDING（尚未上传 NAS；发布/验收前须回填）")
    elif not (nas_path.startswith("/") or ":" in nas_path):
        notes.append(f"nas_path 形状可疑：{nas_path!r}（应写绝对路径）")
    files = data.get("files")
    if not isinstance(files, list) or not files:
        problems.append("files 为空")
        return problems, notes
    for entry in files:
        rel = str(entry.get("path", ""))
        target = root / rel
        if not target.is_file():
            problems.append(f"缺失: {rel}")
            continue
        if target.stat().st_size != entry.get("bytes"):
            problems.append(f"体积不符: {rel}（manifest {entry.get('bytes')} / 实际 {target.stat().st_size}）")
            continue
        actual = sha256_of(target)
        if actual != entry.get("sha256"):
            problems.append(f"哈希不符: {rel}")
    return problems, notes


def main() -> int:
    ap = argparse.ArgumentParser(description="证据包 manifest 生成 / 对账")
    ap.add_argument("--write", metavar="DIR", help="在该目录生成 manifest.json")
    ap.add_argument("--check", metavar="DIR", help="校验该目录的 manifest.json")
    ap.add_argument("--check-all", action="store_true", help="校验 docs/evidence/*/manifest.json")
    ap.add_argument("--require-uploaded", action="store_true",
                    help="nas_path=PENDING 视为失败（发版/验收前置用）")
    ap.add_argument("--case", default="")
    ap.add_argument("--device", default="")
    ap.add_argument("--captured-at", default="")
    ap.add_argument("--nas-path", default="")
    args = ap.parse_args()

    if args.write:
        return write_manifest(args)

    if args.check:
        root = Path(args.check).resolve()
        manifest = root / "manifest.json"
        if not manifest.is_file():
            print(f"[error] 缺少 {manifest}", file=sys.stderr)
            return 1
        problems, notes = check_manifest(manifest, args.require_uploaded)
        for line in notes:
            print(f"[note] {manifest.parent.name}: {line}")
        if problems:
            print(f"[fail] {manifest.name}: {len(problems)} 项问题")
            for line in problems:
                print(f"  - {line}")
            return 1
        print(f"[ok] {manifest}: 全部哈希一致")
        return 0

    if args.check_all:
        manifests = sorted(EVIDENCE_DIR.glob("*/manifest.json")) if EVIDENCE_DIR.exists() else []
        if not manifests:
            print(f"[ok] 无证据包（{EVIDENCE_DIR.relative_to(REPO).as_posix()} 下暂无 manifest）")
            return 0
        failures = 0
        for manifest in manifests:
            problems, notes = check_manifest(manifest, args.require_uploaded)
            rel = manifest.parent.relative_to(REPO).as_posix()
            for line in notes:
                print(f"[note] {rel}: {line}")
            if problems:
                failures += 1
                print(f"[fail] {rel}: {len(problems)} 项")
                for line in problems:
                    print(f"  - {line}")
            else:
                print(f"[ok] {rel}")
        return 1 if failures else 0

    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
