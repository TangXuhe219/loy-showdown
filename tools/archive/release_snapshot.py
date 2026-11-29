#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""版本快照归档（ADR-309 / RM-OPS-003）。

一个版本 = 一个目录：发布 JSON + 源码快照 + 实际产物 + manifest。
发布 JSON 是「这次到底部署了什么、从哪个提交构建」的真相源（ADR-232），本脚本只做
「把当时的东西钉下来」，不重新解释发布语义。

用法（仓库根执行）：
    # 1) 看这一版需要归档什么（不写盘；默认 --release latest）
    python tools/archive/release_snapshot.py --plan

    # 2) 暂存到本地（源码快照 + 产物拷贝 + manifest）
    python tools/archive/release_snapshot.py --stage --out D:/_nas_staging \\
        --artifact android=android/app/build/outputs/apk/release/app-release.apk \\
        --artifact windows=desktop/src-tauri/target/release/bundle/nsis/xxx-setup.exe \\
        --artifact web=desktop/web/packages/web-app/dist

    # 3) 对账（本地）
    python tools/archive/release_snapshot.py --verify D:/_nas_staging/releases/<release_id>

    # 4) 上传：二选一
    python tools/archive/release_snapshot.py --upload D:/_nas_staging/releases/<id>        # FTPS（需 NAS 开 FTPS）
    python tools/archive/release_snapshot.py --emit-upload-plan D:/_nas_staging/releases/<id>
    #    → 产出 upload-plan.json（文件清单 + 体积 + sha256），在**服务器**用既有备份链路执行上传
    python tools/archive/release_snapshot.py --verify-remote D:/_nas_staging/releases/<id>

加密要求（Mimosa 闸 / server-ops）：
    新增代码**禁止走明文 FTP**。本工具只实现 FTPS（FTP_TLS + prot_p，数据通道加密）；
    NAS 若未开 FTPS，则不要在本工具里退回明文，改走 `--emit-upload-plan` + 服务器侧既有链路。
    凭证只从环境变量读，绝不落盘、不入仓库：
        NAS_FTP_HOST   默认 <nas-ip>（Tailscale 内网）
        NAS_FTP_USER / NAS_FTP_PASS
        NAS_FTP_ROOT   默认 /sata1-18655124297/loy_showdown_archive/releases

判定语义（不是「尽力而为」）：
  - 发布 JSON 里 `deployed: true` 的端必须有产物，或在 `missing[]` 里写明理由
    （`--allow-missing platform=理由`）——**部署过但没归档**从未被静默放过；
  - `release_commit` 必须有对应源码快照；
  - 哈希不符 = 快照被动过，退出 1。

✅ 符合 L1-001~020，L2-001~018（运维工具层；L1-019 缺失必须显式、ADR-232 发布台账为唯一来源）
"""
from __future__ import annotations

import argparse
import ftplib
import hashlib
import json
import os
import shutil
import ssl
import subprocess
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
RELEASES_DIR = REPO / "deploy" / "releases"
SCHEMA_VERSION = 1

DEFAULT_FTP_HOST = "<nas-ip>"
DEFAULT_FTP_ROOT = "/sata1-18655124297/loy_showdown_archive/releases"


# ── 基础 ────────────────────────────────────────────────────────────────


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def _now() -> str:
    return datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")


def load_release(arg: str) -> tuple[Path, dict]:
    if arg == "latest":
        files = sorted(RELEASES_DIR.glob("[0-9]*.json"))
        if not files:
            raise SystemExit(f"[error] {RELEASES_DIR} 下没有发布 JSON")
        path = files[-1]
    else:
        path = Path(arg).resolve()
    if not path.is_file():
        raise SystemExit(f"[error] 发布 JSON 不存在：{path}")
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not data.get("id"):
        raise SystemExit(f"[error] 发布 JSON 缺 id（ADR-232 要求）：{path}")
    return path, data


def deployed(release: dict) -> list[dict]:
    rows = []
    for platform, comp in (release.get("components") or {}).items():
        if comp.get("deployed"):
            rows.append({
                "platform": platform,
                "commit": comp.get("commit", ""),
                "build": comp.get("build_id") or comp.get("image") or "",
            })
    return rows


def parse_artifacts(raw: list[str]) -> dict[str, Path]:
    out: dict[str, Path] = {}
    for item in raw:
        if "=" not in item:
            raise SystemExit(f"[error] --artifact 需要 platform=路径：{item!r}")
        platform, path = item.split("=", 1)
        target = Path(path).resolve()
        if not target.exists():
            raise SystemExit(f"[error] 产物不存在：{target}")
        out[platform.strip()] = target
    return out


# ── 暂存 ────────────────────────────────────────────────────────────────


def stage(args: argparse.Namespace) -> int:
    release_path, release = load_release(args.release)
    comps = deployed(release)
    artifacts = parse_artifacts(args.artifact)
    missing = dict(item.split("=", 1) for item in args.allow_missing if "=" in item)

    known = {c["platform"] for c in comps}
    for platform in artifacts:
        if platform not in known:
            print(f"[warn] 产物平台 {platform!r} 不在该版 deployed 列表里（仍会归档，但请确认）", file=sys.stderr)
    for platform in sorted(known - set(artifacts) - set(missing)):
        print(f"[error] {platform} 已部署但没给产物；补 --artifact {platform}=<path>，"
              f"或显式 --allow-missing {platform}=<理由>", file=sys.stderr)
        return 1

    out_dir = Path(args.out).resolve() / "releases" / release["id"]
    if out_dir.exists() and not args.force:
        print(f"[error] 目录已存在：{out_dir}（重跑加 --force）", file=sys.stderr)
        return 1
    if out_dir.exists():
        shutil.rmtree(out_dir)
    (out_dir / "source").mkdir(parents=True)
    (out_dir / "artifacts").mkdir()

    shutil.copy2(release_path, out_dir / "release.json")

    commits = sorted({c["commit"] for c in comps if c.get("commit")})
    if release.get("release_commit") and release["release_commit"] not in commits:
        commits.append(release["release_commit"])

    sources: list[dict] = []
    if args.skip_source:
        print("[warn] --skip-source：不生成源码快照（仅用于本机联通测试）", file=sys.stderr)
    else:
        for commit in commits:
            target = out_dir / "source" / f"source-{commit}.tar.gz"
            proc = subprocess.run(
                ["git", "archive", "--format=tar.gz", f"--prefix=source-{commit}/", commit, "-o", str(target)],
                cwd=str(REPO), capture_output=True,
            )
            if proc.returncode != 0:
                print(f"[error] git archive {commit} 失败：{proc.stderr.decode('utf-8', 'replace').strip()}",
                      file=sys.stderr)
                return 1
            sources.append({"commit": commit, "file": target.relative_to(out_dir).as_posix(),
                            "bytes": target.stat().st_size, "sha256": sha256_of(target)})

    entries = []
    for platform, source in artifacts.items():
        if source.is_dir():
            archive = out_dir / "artifacts" / f"{platform}.tar.gz"
            proc = subprocess.run(["tar", "-czf", str(archive), "-C", str(source.parent), source.name],
                                  capture_output=True)
            if proc.returncode != 0:
                print(f"[error] 打包目录产物失败：{source}", file=sys.stderr)
                return 1
            target, copied = archive, True
        else:
            copied = not args.no_copy
            target = out_dir / "artifacts" / f"{platform}-{source.name}" if copied else source
            if copied:
                shutil.copy2(source, target)
        entries.append({
            "platform": platform,
            "file": target.relative_to(out_dir).as_posix() if copied else str(target),
            "bytes": target.stat().st_size, "sha256": sha256_of(target), "copied": copied,
        })

    manifest = {
        "schema_version": SCHEMA_VERSION,
        "release_id": release["id"],
        "title": release.get("title", ""),
        "deployed_at": release.get("deployed_at", ""),
        "release_json": {"file": "release.json", "bytes": (out_dir / "release.json").stat().st_size,
                         "sha256": sha256_of(out_dir / "release.json")},
        "commits": commits,
        "components": comps,
        "sources": sources,
        "source_skipped": bool(args.skip_source),
        "artifacts": entries,
        "missing": [{"platform": k, "reason": v} for k, v in sorted(missing.items())],
        "nas_path": "PENDING",
        "created_at": _now(),
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

    print(f"[ok] 快照 -> {out_dir}")
    print(f"  {len(sources)} 个源码快照 / {len(entries)} 个产物 / {len(manifest['missing'])} 项显式缺失")
    for item in manifest["missing"]:
        print(f"  - missing {item['platform']}: {item['reason']}")
    return 0


def plan(args: argparse.Namespace) -> int:
    _, release = load_release(args.release)
    comps = deployed(release)
    print(f"版本 {release['id']}（{release.get('deployed_at', '?')}）")
    print(f"  release_commit = {release.get('release_commit', '—')}")
    if not comps:
        print("  （没有 deployed=true 的端）")
    for comp in comps:
        print(f"  - {comp['platform']:<8} commit={comp['commit'] or '—':<12} build={comp['build'] or '—'}")
    print("  待归档：发布 JSON + 源码快照（每 commit 一份）+ 各端产物")
    return 0


# ── 对账 ────────────────────────────────────────────────────────────────


def verify_dir(root: Path) -> list[str]:
    problems: list[str] = []
    manifest_path = root / "manifest.json"
    if not manifest_path.is_file():
        return [f"缺 manifest.json：{root}"]
    manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    if manifest.get("schema_version") != SCHEMA_VERSION:
        problems.append(f"schema_version={manifest.get('schema_version')!r} != {SCHEMA_VERSION}")

    release_json = root / manifest.get("release_json", {}).get("file", "release.json")
    if not release_json.is_file():
        problems.append("缺 release.json")
    elif sha256_of(release_json) != manifest.get("release_json", {}).get("sha256"):
        problems.append("release.json 哈希不符")

    for group in ("sources", "artifacts"):
        for entry in manifest.get(group, []):
            target = root / entry["file"]
            if not target.is_file():
                problems.append(f"缺文件: {entry['file']}")
                continue
            if target.stat().st_size != entry["bytes"]:
                problems.append(f"体积不符: {entry['file']}")
                continue
            if sha256_of(target) != entry["sha256"]:
                problems.append(f"哈希不符: {entry['file']}")

    covered = {a["platform"] for a in manifest.get("artifacts", [])}
    covered |= {m["platform"] for m in manifest.get("missing", [])}
    for comp in manifest.get("components", []):
        if comp["platform"] not in covered:
            problems.append(f"已部署但既没有产物也没有缺失说明: {comp['platform']}")

    archived = {s["commit"] for s in manifest.get("sources", [])}
    if not manifest.get("source_skipped"):
        for commit in manifest.get("commits", []):
            if commit not in archived:
                problems.append(f"提交没有源码快照: {commit}")

    if manifest.get("nas_path") == "PENDING":
        print("[note] nas_path=PENDING（尚未上传 NAS）")
    return problems


# ── 上传 / 远程对账（只走 FTPS）──────────────────────────────────────────


def _ftp_tls() -> ftplib.FTP_TLS:
    host = os.environ.get("NAS_FTP_HOST", DEFAULT_FTP_HOST)
    user = os.environ.get("NAS_FTP_USER", "")
    password = os.environ.get("NAS_FTP_PASS", "")
    if not user or not password:
        raise SystemExit("[error] 缺 NAS_FTP_USER / NAS_FTP_PASS（凭证只在服务器 .env，勿写入仓库）")
    ftp = ftplib.FTP_TLS(context=ssl.create_default_context(), timeout=60)
    try:
        ftp.connect(host)
        ftp.login(user, password)   # 登录成功即完成 AUTH TLS 升级
        ftp.prot_p()                # 数据通道加密（目录列表 / 文件内容）
        ftp.set_pasv(True)          # server-ops §1.3：被动模式
    except (ssl.SSLError, ftplib.error_perm, OSError) as exc:
        raise SystemExit(
            "[error] NAS 未接受 FTPS（AUTH TLS）。不要退回明文 FTP，改用：\n"
            "  python tools/archive/release_snapshot.py --emit-upload-plan <dir>\n"
            "  然后在服务器侧用既有备份链路（NAS_FTP_*）执行上传。"
        ) from exc
    return ftp


def emit_upload_plan(root: Path) -> int:
    root = root.resolve()
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8-sig"))
    remote_root = os.environ.get("NAS_FTP_ROOT", DEFAULT_FTP_ROOT).rstrip("/")
    files = []
    for path in sorted(root.rglob("*")):
        if path.is_file() and path.name != "upload-plan.json":
            files.append({"rel": path.relative_to(root).as_posix(), "bytes": path.stat().st_size,
                          "sha256": sha256_of(path)})
    plan_obj = {
        "schema_version": SCHEMA_VERSION,
        "release_id": manifest["release_id"],
        "remote_dir": f"{remote_root}/{manifest['release_id']}",
        "files": files,
        "note": "在有 FTP 凭证的机器/服务器上执行上传；本文件只描述清单，不含凭证。",
    }
    out = root / "upload-plan.json"
    out.write_text(json.dumps(plan_obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"[ok] {out}（{len(files)} 个文件，目标 {plan_obj['remote_dir']}）")
    return 0


def upload(root: Path) -> int:
    root = root.resolve()
    manifest_path = root / "manifest.json"
    if not manifest_path.is_file():
        print(f"[error] 缺 manifest：{root}", file=sys.stderr)
        return 1
    manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    remote_root = os.environ.get("NAS_FTP_ROOT", DEFAULT_FTP_ROOT).rstrip("/")
    remote_dir = f"{remote_root}/{manifest['release_id']}"

    manifest["nas_path"] = remote_dir
    manifest["uploaded_at"] = _now()
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
                             encoding="utf-8", newline="\n")

    ftp = _ftp_tls()
    try:
        _ensure_dirs(ftp, remote_root, manifest["release_id"])
        count = 0
        for path in sorted(root.rglob("*")):
            if not path.is_file() or path.name == "upload-plan.json":
                continue
            rel = path.relative_to(root)
            parent = rel.parent.as_posix()
            target_dir = remote_dir if parent == "." else f"{remote_dir}/{parent}"
            _ensure_dirs(ftp, target_dir, "")
            with path.open("rb") as handle:
                ftp.storbinary(f"STOR {path.name}", handle)
            count += 1
        print(f"[ok] 已上传 {count} 个文件 -> {remote_dir}")
    finally:
        try:
            ftp.quit()
        except ftplib.all_errors:
            pass
    return 0


def _ensure_dirs(ftp: ftplib.FTP, base: str, rel: str) -> None:
    ftp.cwd("/")
    for part in base.strip("/").split("/"):
        if not part:
            continue
        try:
            ftp.cwd(part)
        except ftplib.error_perm:
            ftp.mkd(part)
            ftp.cwd(part)
    for part in rel.strip("/").split("/"):
        if not part or part == ".":
            continue
        try:
            ftp.cwd(part)
        except ftplib.error_perm:
            ftp.mkd(part)
            ftp.cwd(part)


def verify_remote(root: Path) -> int:
    root = root.resolve()
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8-sig"))
    remote = manifest.get("nas_path", "PENDING")
    if remote == "PENDING":
        print("[error] manifest 里 nas_path 仍是 PENDING（先 --upload）", file=sys.stderr)
        return 1
    ftp = _ftp_tls()
    failures = 0
    try:
        for entry in manifest.get("sources", []) + manifest.get("artifacts", []):
            rel = entry["file"]
            try:
                size = ftp.size(f"{remote}/{rel}")
            except ftplib.all_errors as exc:
                print(f"[fail] {rel}: 远程不可读（{exc}）")
                failures += 1
                continue
            if size != entry["bytes"]:
                print(f"[fail] {rel}: 远端 {size}B != 本地 {entry['bytes']}B")
                failures += 1
        try:
            ftp.size(f"{remote}/manifest.json")
        except ftplib.all_errors:
            print("[fail] manifest.json 未上传")
            failures += 1
    finally:
        try:
            ftp.quit()
        except ftplib.all_errors:
            pass
    if failures:
        print(f"[fail] 远程对账 {failures} 项不一致")
        return 1
    print(f"[ok] 远程对账通过：{remote}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="版本快照归档（发布 JSON + 源码 + 产物 + manifest）")
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--plan", action="store_true", help="只打印该版需要归档什么")
    mode.add_argument("--stage", action="store_true", help="本地暂存")
    mode.add_argument("--verify", metavar="DIR", help="校验本地暂存目录")
    mode.add_argument("--upload", metavar="DIR", help="上传暂存目录到 NAS（FTPS，需环境变量）")
    mode.add_argument("--emit-upload-plan", metavar="DIR", help="产出 upload-plan.json（无网络、无凭证）")
    mode.add_argument("--verify-remote", metavar="DIR", help="与 NAS 远端逐文件对账（FTPS）")
    ap.add_argument("--release", default="latest", help="发布 JSON 路径，默认 latest")
    ap.add_argument("--out", default="", help="--stage 的输出根目录（会建 releases/<id>/）")
    ap.add_argument("--artifact", action="append", default=[], help="platform=路径（可重复；目录会被打包）")
    ap.add_argument("--allow-missing", action="append", default=[], help="platform=理由（已部署但本版不归档）")
    ap.add_argument("--skip-source", action="store_true", help="不生成源码快照（仅联通测试用）")
    ap.add_argument("--no-copy", action="store_true", help="产物只记录路径与哈希，不复制进暂存目录")
    ap.add_argument("--force", action="store_true", help="目标目录已存在时覆盖")
    args = ap.parse_args()

    if args.plan:
        return plan(args)
    if args.stage:
        if not args.out:
            print("[error] --stage 需要 --out", file=sys.stderr)
            return 1
        return stage(args)
    if args.verify:
        problems = verify_dir(Path(args.verify).resolve())
        if problems:
            print(f"[fail] {len(problems)} 项问题")
            for line in problems:
                print(f"  - {line}")
            return 1
        print("[ok] 本地暂存校验通过")
        return 0
    if args.upload:
        return upload(Path(args.upload))
    if args.emit_upload_plan:
        return emit_upload_plan(Path(args.emit_upload_plan))
    if args.verify_remote:
        return verify_remote(Path(args.verify_remote))
    return 2


if __name__ == "__main__":
    sys.exit(main())
