#!/usr/bin/env python3
"""从 NAS 拉取 vision dataset v1（ADR-200）。

默认路径：本机 SSH → 服务器 → 服务器用 NAS SSH 通道读取
`<NAS_ARCHIVE_ROOT>/datasets/vision/v1/`，再回传到本机数据提取。
也支持 `--local-dir` 直接消费已构建好的本地数据集（离线联调）。

凭据只从环境变量 / SSH key 读取：
  LOY_SERVER_HOST  LOY_SERVER_PORT(默认22)  LOY_SERVER_USER
  LOY_SERVER_PASS 或 LOY_SERVER_KEY
禁止把密码写入仓库/日志。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import tempfile
import uuid
import zipfile
from pathlib import Path

try:
    import paramiko  # type: ignore
except Exception:  # pragma: no cover - local-dir 模式不需要
    paramiko = None

DATASET_SCHEMA = "vision_dataset_v1"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def load_manifest(path: Path) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("schema") != DATASET_SCHEMA:
        raise SystemExit(f"manifest schema 不符: {data.get('schema')!r}")
    return data


def select_bundles(manifest: dict, categories: list[str], platforms: list[str]) -> list[dict]:
    out = []
    for b in manifest.get("bundles") or []:
        if categories and b.get("category") not in categories:
            continue
        if platforms and b.get("platform") not in platforms:
            continue
        out.append(b)
    return out


def extract_local(manifest_path: Path, selected: list[dict], out_dir: Path) -> None:
    manifest = load_manifest(manifest_path)
    if out_dir.exists() and any(out_dir.iterdir()):
        looks_generated = (out_dir / "manifest.json").is_file() or (out_dir / "images").is_dir()
        if not looks_generated:
            raise SystemExit(f"拒绝清空非数据集目录: {out_dir}")
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    base = manifest_path.parent
    images_root = out_dir / "images"
    labels: list[dict] = []
    for b in selected:
        bundle = base / b["bundle"]
        if not bundle.is_file():
            raise SystemExit(f"bundle 缺失: {bundle}")
        if bundle.stat().st_size != b.get("size"):
            raise SystemExit(f"bundle 大小不符: {bundle}")
        if sha256_file(bundle) != b.get("sha256"):
            raise SystemExit(f"bundle sha256 不符: {bundle}")
        cat = b["category"]
        plat = b["platform"]
        dest = images_root / cat / plat
        dest.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(bundle) as zf:
            rows = [json.loads(x) for x in zf.read("index.jsonl").decode("utf-8").splitlines() if x.strip()]
            for row in rows:
                member = row.get("file")
                if not isinstance(member, str):
                    continue
                data = zf.read(member)
                if hashlib.sha256(data).hexdigest() != row.get("sha256"):
                    raise SystemExit(f"图像 sha256 不符: {bundle}::{member}")
                name = Path(member).name
                target = dest / name
                # 同一 bundle 内文件名已按 sha 去重；不同 bundle 分目录。
                target.write_bytes(data)
                row = dict(row)
                row["file"] = f"images/{cat}/{plat}/{name}"
                row["bundle"] = b["bundle"]
                labels.append(row)
        print(f"[bundle] {cat}/{plat}: {len(rows)} 张")
    # 顶层 labels/matches/manifest
    (out_dir / "labels.jsonl").write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in labels) + ("\n" if labels else ""),
        encoding="utf-8",
    )
    matches_src = base / "matches.jsonl"
    if matches_src.is_file():
        shutil.copy2(matches_src, out_dir / "matches.jsonl")
    readme_src = base / "README.md"
    if readme_src.is_file():
        shutil.copy2(readme_src, out_dir / "README.md")
    # 拉取清单：只保留选中 bundle，避免用户误以为全量。
    manifest = dict(manifest)
    manifest["pulled_at"] = __import__("datetime").datetime.now(
        __import__("datetime").timezone.utc
    ).strftime("%Y-%m-%dT%H:%M:%SZ")
    manifest["selected_bundles"] = selected
    (out_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[done] {out_dir} crops={len(labels)} bundles={len(selected)}")


def remote_pull(args, selected_spec: dict) -> Path:
    if paramiko is None:
        raise SystemExit("缺少 paramiko；请 pip install paramiko，或使用 --local-dir")
    host = os.environ.get("LOY_SERVER_HOST", "").strip()
    user = os.environ.get("LOY_SERVER_USER", "root").strip()
    port = int(os.environ.get("LOY_SERVER_PORT", "22") or 22)
    password = os.environ.get("LOY_SERVER_PASS") or None
    key = os.environ.get("LOY_SERVER_KEY") or None
    if not host:
        raise SystemExit("缺少 LOY_SERVER_HOST（本机拉取需 SSH 到服务器）")
    client = paramiko.SSHClient()
    # 严格校验服务器 host key（不静默接受未知主机）；首次使用先：
    #   ssh-keyscan -p <port> <host> >> ~/.ssh/known_hosts
    client.load_system_host_keys()
    client.set_missing_host_key_policy(paramiko.RejectPolicy())
    client.connect(host, port=port, username=user, password=password, key_filename=key,
                   timeout=25, banner_timeout=25, auth_timeout=25)
    remote_tmp = f"/tmp/loy_vision_pull_{uuid.uuid4().hex[:10]}"
    spec_literal = json.dumps(selected_spec, ensure_ascii=False)
    remote_code = f'''
import os, sys, json, pathlib, hashlib
env = pathlib.Path('/opt/loy_showdown/deploy/rust/.env')
if env.exists():
    for line in env.read_text(encoding='utf-8', errors='replace').splitlines():
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line: continue
        k, v = line.split('=', 1)
        if k.startswith('NAS_'):
            v = v.strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in ('"', "'"): v = v[1:-1]
            os.environ.setdefault(k, v)
sys.path.insert(0, '/opt/loy_showdown/deploy/scripts')
from archive_samples_to_nas import SshExecTransport
spec = {spec_literal}
root = os.environ.get('NAS_ARCHIVE_ROOT', '').rstrip('/')
if not root:
    raise SystemExit('NAS_ARCHIVE_ROOT 缺失')
remote_root = root + '/datasets/vision/v1'
out = pathlib.Path('{remote_tmp}')
out.mkdir(parents=True, exist_ok=True)
t = SshExecTransport()
try:
    for rel in ('manifest.json', 'README.md', 'labels.jsonl', 'matches.jsonl'):
        try:
            t.download(remote_root + '/' + rel, out / rel)
        except Exception as exc:
            print('WARN ' + rel + ': ' + str(exc), file=sys.stderr)
    manifest_path = out / 'manifest.json'
    if not manifest_path.is_file():
        raise SystemExit('远端 manifest.json 下载失败')
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    cats = set(spec.get('categories') or [])
    plats = set(spec.get('platforms') or [])
    picked = []
    for b in manifest.get('bundles') or []:
        if cats and b.get('category') not in cats: continue
        if plats and b.get('platform') not in plats: continue
        remote = remote_root + '/' + b['bundle']
        local = out / b['bundle']
        local.parent.mkdir(parents=True, exist_ok=True)
        t.download(remote, local)
        h = hashlib.sha256(local.read_bytes()).hexdigest()
        if local.stat().st_size != b.get('size') or h != b.get('sha256'):
            raise SystemExit('bundle 校验失败: ' + b['bundle'])
        picked.append(b)
    (out / 'selected.json').write_text(json.dumps(picked, ensure_ascii=False), encoding='utf-8')
    print('READY', str(out), flush=True)
finally:
    t.close()
'''
    _in, out, err = client.exec_command("python3 - <<'PY'\n" + remote_code + "\nPY", timeout=600)
    stdout = out.read().decode("utf-8", "replace")
    stderr = err.read().decode("utf-8", "replace")
    if stderr.strip():
        print(stderr.strip(), file=sys.stderr)
    ready = None
    for line in stdout.splitlines():
        if line.startswith("READY "):
            ready = line[len("READY "):].strip()
    if not ready:
        client.close()
        raise SystemExit("服务器侧 NAS 拉取失败（见上）")
    # 收集远端文件清单
    sftp = client.open_sftp()
    remote_files: list[str] = []
    def walk(path: str) -> None:
        for attr in sftp.listdir_attr(path):
            full = path.rstrip("/") + "/" + attr.filename
            if attr.st_mode & 0o040000:  # directory
                walk(full)
            else:
                remote_files.append(full)
    walk(ready)
    local_tmp = Path(tempfile.mkdtemp(prefix="loy_vision_pull_"))
    for remote in remote_files:
        rel = remote[len(ready):].lstrip("/")
        local = local_tmp / rel
        local.parent.mkdir(parents=True, exist_ok=True)
        sftp.get(remote, str(local))
    sftp.close()
    client.exec_command(f"rm -rf {ready}")
    client.close()
    return local_tmp


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--category", action="append", default=[])
    ap.add_argument("--platform", action="append", default=[])
    ap.add_argument("--local-dir", help="离线模式：直接读本地构建产物")
    args = ap.parse_args()
    out_dir = Path(args.out)
    if args.local_dir:
        base = Path(args.local_dir)
        manifest_path = base / "manifest.json"
        if not manifest_path.is_file():
            raise SystemExit(f"缺少 {manifest_path}")
        manifest = load_manifest(manifest_path)
        selected = select_bundles(manifest, args.category, args.platform)
        if not selected:
            raise SystemExit("没有匹配的 category/platform bundle")
        extract_local(manifest_path, selected, out_dir)
        return 0
    tmp = remote_pull(args, {"categories": args.category, "platforms": args.platform})
    manifest_path = tmp / "manifest.json"
    manifest = load_manifest(manifest_path)
    selected = select_bundles(manifest, args.category, args.platform)
    if not selected:
        raise SystemExit("没有匹配的 category/platform bundle")
    extract_local(manifest_path, selected, out_dir)
    shutil.rmtree(tmp, ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
