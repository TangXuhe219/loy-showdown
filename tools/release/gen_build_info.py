#!/usr/bin/env python3
"""生成 BUILD_INFO.json —— 记录「这个安装包里到底有哪些提交」。

为什么必须有（F-188 次生灾难的直接产物）：
  2026-11-06 在主树 `tauri build`，把并行会话的 WIP 一起打进了包，实机「面板不出现」
  被放大，定位时无法分清「已提交代码的行为」与「工作区 WIP 的行为」。
  之后又出现「源码已提交但安装包没重打」，只看 HEAD 会误以为包里有该修复。

所以每次出包都记：实际构建用的 commit + 该 commit 之前的若干提交 + 产物哈希。
**记录的是构建时的 commit，不是发版时的 HEAD**（ADR-232 §6.7 同款口径）。

用法：
  python tools/release/gen_build_info.py --repo ..\\loy_ws_rel_20261107a \\
      --apk ..\\loy_ws_rel_20261107a\\android\\app\\build\\outputs\\apk\\release\\app-release.apk \\
      --out evidence/2026-11-07/BUILD_INFO.json

  # 车次（ADR-318）：记 train_id / 装车条目 / core 子树哈希
  python tools/release/gen_build_info.py --repo <clean-worktree> --apk <apk> \\
      --out evidence/2026-11-10/T-20261110-01/BUILD_INFO.json \\
      --train-id T-20261110-01 --items RM-OVL-005,RM-OVL-006

  注意：Android 出包必须先 build_android_rust.*（产 .so）再 build_android_app.ps1
  （产 APK）。只打 .so 不打 APK 时，BUILD_INFO 记的 APK 里装的是旧 .so——正是本工具要防的事。
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

VERSION_RE = re.compile(r'versionCode\s*=\s*(\d+).*?versionName\s*=\s*"([^"]+)"', re.S)


def sh(repo: Path, *args: str) -> str:
    # 必须显式 utf-8：git 输出是 UTF-8，Windows 默认 GBK 会在中文提交信息上炸
    # （UnicodeDecodeError: 'gbk' codec ...）。
    return subprocess.check_output(
        ["git", "-C", str(repo), *args], text=True, encoding="utf-8", errors="replace"
    ).strip()


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    p = argparse.ArgumentParser(description="生成 BUILD_INFO.json（可归因的构建记录）")
    p.add_argument("--repo", required=True, help="构建所用的 worktree 路径")
    p.add_argument("--apk", required=True)
    p.add_argument("--out", required=True)
    p.add_argument(
        "--platform",
        choices=["android", "windows"],
        default="android",
        help="android=jniLibs .so 哈希；windows=dist 内 wasm 哈希（默认 android，向后兼容）",
    )
    p.add_argument("--commits", type=int, default=12, help="附带最近 N 条提交（默认 12）")
    p.add_argument("--train-id", default="", help="车次 id（如 T-20261110-01）；不传则 null")
    p.add_argument("--items", default="", help="本车装车的条目，逗号分隔（如 RM-OVL-005,RM-OVL-006）")
    p.add_argument("--core-tree-sha", default="",
                   help="core 子树 sha；默认自动取 git rev-parse <commit>:core（判 preflight 同源用）")
    p.add_argument("--public-version", default="",
                   help="公开版本号（版本线复位时内部构建号 ≠ 公开版本，如内部 1.0.34+31 → 公开 1.0.27+32）")
    args = p.parse_args()

    repo = Path(args.repo).resolve()
    apk = Path(args.apk).resolve()
    if not apk.is_file():
        print(f"✗ APK 不存在：{apk}", file=sys.stderr)
        return 2

    commit = sh(repo, "rev-parse", "HEAD")
    subject = sh(repo, "log", "-1", "--format=%s")
    dirty = sh(repo, "status", "--porcelain")
    log = sh(repo, "log", f"-{args.commits}", "--format=%h|%ad|%s", "--date=short").splitlines()

    # 版本来源必须按平台取：Windows 包的真实版本在 tauri.conf.json，
    # 旧实现一律读 Android gradle，导致 windows 包的 BUILD_INFO 恒报 android 版本（1.0.34 时实测错标 1.0.27）。
    version = None
    if args.platform == "windows":
        try:
            conf = json.loads((repo / "desktop/src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
            name = str(conf.get("version") or "").strip()
            version = {"versionCode": None, "versionName": name} if name else None
        except (OSError, json.JSONDecodeError):
            version = None
    else:
        gradle = (repo / "android/app/build.gradle.kts").read_text(encoding="utf-8")
        # 先剥行注释再匹配：取值行上方有大量历史注释（含旧版本号，如「公开版本接续
        # 上一版为 1.0.27，versionCode=32」）。不剥会让注释值抢在真实取值前命中
        # ⇒ BUILD_INFO 记错版本（2026-11-25 实测：APK 实际 46，BUILD_INFO 报 32）。
        gradle_code = "\n".join(line.split("//", 1)[0] for line in gradle.splitlines())
        m = VERSION_RE.search(gradle_code)
        version = {"versionCode": int(m.group(1)), "versionName": m.group(2)} if m else None

    jni_root = repo / "android/app/src/main/jniLibs"
    natives = {}
    apk_natives = {}
    # windows 的 wasm 哈希取自哪个目录（相对 repo）。build_branch.py 会把同一目录整份留档到
    # `<artifact>/wasm/`，plan.py 的 wasm_provenance 以那份副本为权威判源（见 CORR-RELEASE-016）。
    wasm_source: str | None = None
    if args.platform == "android":
        for abi_dir in sorted(jni_root.glob("*/")):
            so = abi_dir / "libloy_showdown_ffi.so"
            if so.is_file():
                natives[abi_dir.name] = {"size": so.stat().st_size, "sha256": sha256(so)}
        # 另记**包内** .so 哈希（AGP strip 后，与上面 jniLibs 的 strip 前产物不同物）。
        # 为什么两份都记：验证时权威判源是「用户真正装上的那份」= 包内 .so；
        # plan.py 的 abi_provenance 优先用它。只记 jniLibs 会让「包是否这一车」
        # 只能拿 strip 前产物去比，口径不同 ⇒ 恒 fail（2026-11-10 实测）。
        if apk.is_file():
            try:
                with zipfile.ZipFile(apk) as zf:
                    for name in zf.namelist():
                        m = re.match(r"lib/([^/]+)/libloy_showdown_ffi\.so$", name)
                        if m:
                            data = zf.read(name)
                            apk_natives[m.group(1)] = {
                                "size": len(data), "sha256": hashlib.sha256(data).hexdigest(),
                            }
            except (zipfile.BadZipFile, OSError) as exc:
                print(f"  [WARN] APK 内 .so 读取失败（apk_native_libs 留空）：{exc}")
    else:
        # Windows：引擎在 wasm 里（打包进 dist），记 wasm 哈希才能证明
        # 「包里的引擎 == 构建时的 core」（wasm 与 core 脱钩是历史高发坑）。
        # 目录写进 wasm_source：build_branch.py 把**同一目录**整份留档到 <artifact>/wasm/，
        # 出包后 plan.py 以那份副本为权威判源（主树 dist 会被后续重编，见 CORR-RELEASE-016）。
        wasm_source = "desktop/web/packages/desktop-app/dist/wasm"
        for wasm in sorted((repo / wasm_source).glob("*_bg.wasm")):
            natives[f"wasm:{wasm.name}"] = {"size": wasm.stat().st_size, "sha256": sha256(wasm)}

    # core 子树哈希：只记 commit 不够——同一 commit 下 core 也可能被本地改动，
    # preflight 用它与 HEAD:core 对比，才能回答「引擎和源码同源吗」。
    core_tree = args.core_tree_sha.strip()
    if not core_tree:
        try:
            core_tree = sh(repo, "rev-parse", f"{commit}:core")
        except subprocess.CalledProcessError:
            core_tree = ""

    info = {
        "schema": "build_info/v1",
        "built_at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "repo": str(repo),
        # ⚠️ 这是**构建所用**的 commit；发版时的 HEAD 可能已前移
        "commit": commit,
        "commit_subject": subject,
        "worktree_dirty": bool(dirty),
        "dirty_files": dirty.splitlines() if dirty else [],
        "version": version,
        "apk": {"path": str(apk), "size": apk.stat().st_size, "sha256": sha256(apk)},
        "native_libs": natives,
        # windows：native_libs 的 wasm 哈希取自这个目录（相对 repo）；null = 非 windows
        "wasm_source": wasm_source,
        # 包内 strip 后的 .so（android 才有）；null = 未取到 / 非 android
        "apk_native_libs": apk_natives or None,
        "train_id": args.train_id.strip() or None,
        "items": [x.strip() for x in args.items.split(",") if x.strip()],
        "public_version": args.public_version.strip() or None,
        "core_tree_sha": core_tree or None,
        "recent_commits": log,
    }

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"BUILD_INFO -> {out}")
    print(f"  commit {commit[:9]} {subject}")
    print(f"  apk    {apk.name} {apk.stat().st_size/1e6:.1f} MB sha256={info['apk']['sha256'][:16]}…")
    natives_str = ", ".join(f"{k}({v['size']/1e6:.1f}MB)" for k, v in natives.items())
    print(f"  natives {natives_str}")
    if apk_natives:
        print("  包内   " + ", ".join(f"{k}({v['size']/1e6:.1f}MB)" for k, v in apk_natives.items())
              + "  ← abi_provenance 的权威判源")
    if wasm_source:
        print(f"  wasm源 {wasm_source}（出包期副本由 build_branch.py 落 <artifact>/wasm/）")
    if dirty:
        print(f"  [WARN] worktree 有 {len(info['dirty_files'])} 个未提交文件——包内容与 commit 不完全一致！")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
