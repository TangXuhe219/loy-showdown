# -*- coding: utf-8 -*-
"""ADR-116 第二段：Android 数据包构建 + 发布（整包 + sha256 清单，用户拍板）。

流程：
  1. 组包：pets.json / skills.json / type_chart.json / traits.json / seed_rust.db
     （文件白名单 = 服务端 data_files.rs is_whitelisted_file 口径）。
  2. 生成 file_manifest.json（逐文件 sha256 + 总 data_sha256）。
  3. 上传到服务器 {DATA_FILES_DIR}/{version}/（SFTP；服务器 /data/files/{version}/{filename}
     本地分发，或经 DATA_PUBLIC_BASE_URL 302 到对象存储——部署形态无关）。
  4. 调 POST /admin/data/version/bump {build_id} → data_version+1 / data_build_id 覆写
     → Android /check-update 次判据（P0-2）识别 hotUpdate。

凭据：LOY_SSH_PASS / LOY_ADMIN_PASS 环境变量注入（不落盘）。

用法：
  python tools/build_data_package.py --version 1.1.0 --build-id <git短SHA>
  python tools/build_data_package.py --version 1.1.0 --build-id auto   # 自动取当前 HEAD
"""
import argparse
import hashlib
import json
import os
import posixpath
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEED_DIR = ROOT / "assets" / "seed_data"
WEB_DATA = ROOT / "desktop" / "web" / "packages" / "web-app" / "public" / "data"

# 整包成员（与服务端 data_files.rs 白名单对齐；存在的才打包）。
# ADR-264 D4：`prior.json` = 可选先验包（BuildPriorDB 产物，ADR-093/ADR-141 schema），
# 引擎启动时装载为初始信念 prior；缺失不影响数据包有效性（更不触发规则面热更）。
FILES = ["pets.json", "skills.json", "type_chart.json", "traits.json", "seed_rust.db", "prior.json"]
HOST = os.environ.get("LOY_SSH_HOST", "<server-ip>")
PORT = int(os.environ.get("LOY_SSH_PORT", "29818"))
USER = os.environ.get("LOY_SSH_USER", "root")
# 服务器 DATA_FILES_DIR（deploy/rust compose 注入；默认对齐 battle-server config 缺省）。
# 服务端 DATA_FILES_DIR 缺省为 `./data/data_files`（config.rs），容器工作目录 /app，
# 且 /app/data 是 volume `rust_server-data` ⇒ 宿主机真实落点是 volume 内路径。
# 2026-11-02 实证修复：原默认值写到 `/opt/.../deploy/rust/data_files`，容器看不到，
# /data/active 的 files 恒为空数组（发布"成功"但客户端拿不到清单）。
REMOTE_DATA_DIR = os.environ.get(
    "LOY_DATA_FILES_DIR",
    "/var/lib/docker/volumes/rust_server-data/_data/data_files",
)


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--version", required=True, help="数据包版本（X.Y.Z）")
    ap.add_argument("--build-id", required=True, help="git 短 SHA 或 auto")
    ap.add_argument("--skip-upload", action="store_true", help="只组包不发布")
    ap.add_argument(
        "--bump",
        action="store_true",
        help="忽略 --build-id，用当前 UTC 时间戳重算（内容已变、需强制让客户端重下时用）",
    )
    args = ap.parse_args()

    build_id = args.build_id
    if args.bump:
        # ADR-256 §9 遗留①：export_db_to_packet 的 build_id bump 只看 .dev_data 内容，
        # 感知不到下游产物（seed_rust.db 由 migrate 生成，export 在它之前跑）。
        # 发布时显式 --bump 用当前 UTC 时间戳重算，避免「内容已变但 build_id 不变
        # ⇒ 客户端判定不更新、静默用旧数据」。
        #
        # 注意：本脚本不回写 assets/seed_data/manifest.json（生成产物由工具链维护），
        # 发布后需把同一 build_id 同步到该 manifest，否则下次 generate_seed_db 生成的
        # 内置库版本与已发布版本错位（客户端会反复判定「有更新」）。
        import time as _time

        build_id = _time.strftime("%Y%m%d%H%M%S", _time.gmtime())
        print(f"[bump] build_id={build_id}")
        print("[bump] 记得同步 assets/seed_data/manifest.json 的 build_id 为该值")
    elif build_id == "auto":
        import subprocess

        build_id = (
            subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=str(ROOT), capture_output=True, text=True)
            .stdout.strip()
        )
    if not build_id:
        print("[FAIL] build_id 为空")
        return 2

    # 1+2. 组包 + 清单。
    files_meta = []
    total = hashlib.sha256()
    for name in FILES:
        src = SEED_DIR / name
        if not src.exists():
            src = WEB_DATA / name
        if not src.exists():
            print(f"[跳过] {name} 不存在")
            continue
        sha = sha256_file(src)
        total.update(sha.encode())
        files_meta.append({"filename": name, "sha256": sha, "size": src.stat().st_size})
        print(f"  {name}: {src.stat().st_size}B sha256={sha[:12]}…")
    if not files_meta:
        print("[FAIL] 无可打包文件")
        return 2
    manifest = {
        "version": args.version,
        "build_id": build_id,
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "data_sha256": total.hexdigest(),
        "files": files_meta,
    }
    out_dir = ROOT / "dist_data_packages" / args.version
    out_dir.mkdir(parents=True, exist_ok=True)
    import shutil

    for name in [f["filename"] for f in files_meta]:
        src = SEED_DIR / name if (SEED_DIR / name).exists() else WEB_DATA / name
        shutil.copy2(src, out_dir / name)
    (out_dir / "file_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"[OK] 包已组装 {out_dir}（data_sha256={manifest['data_sha256'][:12]}…）")

    if args.skip_upload:
        print("[skip-upload] 结束")
        return 0

    password = os.environ.get("LOY_SSH_PASS")
    admin_pass = os.environ.get("LOY_ADMIN_PASS")
    if not password or not admin_pass:
        print("[FAIL] 缺少 LOY_SSH_PASS / LOY_ADMIN_PASS")
        return 2

    # 3. SFTP 上传 {REMOTE_DATA_DIR}/{version}/。
    import paramiko

    client = paramiko.SSHClient()
    client.load_system_host_keys()
    client.connect(HOST, port=PORT, username=USER, password=password, timeout=20,
                   allow_agent=False, look_for_keys=False)
    sftp = client.open_sftp()
    remote_base = f"{REMOTE_DATA_DIR}/{args.version}"
    _, o, e = client.exec_command(f"mkdir -p {remote_base}", timeout=60)
    o.channel.recv_exit_status()

    def run(cmd: str, t: int = 60) -> str:
        _, o2, e2 = client.exec_command(cmd, timeout=t)
        return o2.read().decode("utf-8", "replace") + e2.read().decode("utf-8", "replace")

    for p in sorted(out_dir.iterdir()):
        sftp.put(str(p), posixpath.join(remote_base, p.name))
        print(f"  uploaded {p.name}")
    sftp.close()

    # 4. 服务器内网登录 + bump 版本键（8787 仅容器/内网可达，命令经 SSH 执行）。
    login_body = json.dumps({"username": "admin", "password": admin_pass})
    raw = run(
        "curl -s -X POST http://127.0.0.1:8787/auth/login -H 'Content-Type: application/json' "
        "-d '" + login_body.replace("'", "'\\''") + "'"
    )
    try:
        tok = json.loads(raw).get("access_token") or json.loads(raw).get("token")
    except Exception:
        tok = None
    if not tok:
        print(f"[FAIL] 服务器内登录失败: {raw[:150]}")
        client.close()
        return 1
    bump_body = json.dumps({"build_id": build_id, "version": args.version})
    raw = run(
        "curl -s -X POST http://127.0.0.1:8787/admin/data/version/bump "
        "-H 'Content-Type: application/json' -H 'Authorization: Bearer " + tok + "' "
        "-d '" + bump_body.replace("'", "'\\''") + "'"
    )
    client.close()
    print(f"bump: {raw.strip()[:200]}")
    if '"data_build_id"' not in raw:
        print("[FAIL] 版本键 bump 未生效")
        return 1
    print(f"""
=== 发布完成 ===
- 包：{remote_base}（{len(files_meta)} 文件 + manifest）
- 版本键：data_version+1，data_build_id={build_id} → Android /check-update 将判定 hotUpdate
- Android 端：下次启动/对局结束触发 DataPackageUpdater 拉取 → 重启后生效
- 验证：curl https://loyshowdown.com/data/active | jq""")
    return 0


if __name__ == "__main__":
    sys.exit(main())
