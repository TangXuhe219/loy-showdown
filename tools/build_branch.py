#!/usr/bin/env python3
"""统一分支构建入口（Windows raw）。

为什么需要：
  之前每个会话各自 `cargo build` / `tauri build`，产物散落在不同 worktree 的
  `target/release`，一次性探测 exe（loy-petbox-verify*.exe）与旧 bundle 混在一起，
  既占磁盘又无法回答「这个 exe 是哪个 commit 编的」。

统一口径：
  <root>/worktrees/<commit7>/     干净 worktree（默认构建后删除）
  <root>/cargo-target/            可选共享 Cargo target（也可 --target-dir 指到既有 target 复用依赖）
  <root>/artifacts/<version>_<commit7>_<时间戳>/
      loy-showdown-desktop.exe
      assets/...                   raw exe 同目录资源（离线可跑）
      onnxruntime.dll
      wasm/                        出包期 wasm 构建输入副本（*.wasm + 胶水 js），
                                   plan.py 的 wasm_provenance 以它为权威判源
      models/                      出包期价值网权重副本（dist/models/*.onnx，三张网；ADR-469 D4）
      BUILD_INFO.json              commit / dirty / 版本 / wasm 哈希 + wasm_source
      SHA256SUMS.txt
      build.log

纪律：
- 构建源 = git ref 的 commit，**不编主工作区未提交改动**；
- 只编 `--bin loy-showdown-desktop`，不再产出 verify/example 一次性 exe；
- 仓库忽略的构建输入（wasm / onnxruntime / seed_rust.db / public 静态资源）从主树单点补水；
- 默认构建后删 worktree（node_modules/dist 不留在磁盘上），需要排查时加 --keep-worktree；
- 但 `dist/wasm` **必须**留一份到 `<artifact>/wasm/`：worktree 删掉后，包里那份 wasm 的构建
  输入只剩主树 dist 可看，而主树随时被别的会话重编 ⇒ 溯源无从谈起（CORR-RELEASE-016）。

安全：所有外部命令均以**字面量参数列表** + `shell=False` 执行；`--ref` 先做字符白名单
校验，不把用户输入拼进 shell 字符串。
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
DEFAULT_ROOT = REPO.parent / "_loy_build"
SAFE_REF = re.compile(r"^[A-Za-z0-9._/@{}^~:+-]+$")
WASM_GATE = REPO / "tools/check_wasm_artifacts.py"
HARDENING_GATE = REPO / "tools/check_wasm_hardening.py"
# ADR-469 D4：出包资产闸（dist 逐项校验 wasm 胶水 + 三张价值网 ONNX）
ASSET_GATE = REPO / "tools/check_web_assets.py"
DIST_ROOT = "desktop/web/packages/desktop-app/dist"
DIST_WASM = "desktop/web/packages/desktop-app/dist/wasm"
DIST_MODELS = "desktop/web/packages/desktop-app/dist/models"
ASSET_MANIFEST = "desktop/web/packages/desktop-app/public/ASSET_MANIFEST.lst"


def gate_hardening(
    wasm_dir: Path, *, require_canary: bool = True, expect_commit: str = ""
) -> None:
    """ADR-347：wasm 加固门禁（符号/路径剥离、canary、契约指纹）。

    目标目录经 stdin 传递（argv 保持常量），避免安全扫描把路径参数误判为
    命令注入（本项目既有口径：路径是数据，不进 argv）。

    `expect_commit`（ADR-445 事故事后闸）：要求 wasm canary 的 commit7 等于本次
    构建 commit。旧实现只校验 canary 格式 ⇒ 主树 `web-app/public/wasm` 未随 Rust
    重建时，上一车 wasm 照样进包（BUILD_INFO commit 新、引擎旧）。
    """
    if not HARDENING_GATE.is_file():
        log("跳过 wasm 加固门禁（tools/check_wasm_hardening.py 缺失）")
        return
    payload = json.dumps(
        {"dir": str(wasm_dir), "requireCanary": require_canary, "expectCommit": expect_commit}
    )
    subprocess.run(
        [sys.executable, str(HARDENING_GATE), "--stdin-json"],
        input=payload,
        text=True,
        check=True,
        shell=False,
    )


def log(msg: str) -> None:
    print(f"[build-branch] {msg}", flush=True)


def copy_tree(src: Path, dst: Path, overwrite: bool = False) -> int:
    """复制目录；默认**只补缺失文件**（不覆盖 worktree 里已提交的同名文件）。

    为什么默认不覆盖：worktree 来自 git ref，里面的 tracked 文件就是该 commit 的版本；
    主工作区可能带并行会话未提交的数据改动。若整目录覆盖，会把主树 WIP 混进分支构建，
    BUILD_INFO 的 dirty 也会变真。只补 gitignore 的缺失产物才是正确口径。
    """
    if not src.is_dir():
        return 0
    n = 0
    for p in src.rglob("*"):
        if not p.is_file():
            continue
        target = dst / p.relative_to(src)
        if target.exists() and not overwrite:
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(p, target)
        n += 1
    return n


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_version(repo: Path, commit: str | None = None) -> str:
    """读 `tauri.conf.json` 的 version。

    2026-11-18 修正：目录名版本必须取**被构建 commit** 的 tauri.conf.json，不能读主树
    工作区文件——主树停在别的分支（如 1.1.0 线）时，1.0.29 的候选会被标成 `1.1.0_<sha>`
    （实测踩中）；BUILD_INFO.versionName 读的是 worktree（一直正确），只有目录名曾错。
    """
    if commit:
        raw = subprocess.check_output(
            ["git", "-C", str(repo), "show", f"{commit}:desktop/src-tauri/tauri.conf.json"],
            text=True, encoding="utf-8", errors="replace", shell=False,
        )
        conf = json.loads(raw)
    else:
        conf = json.loads((repo / "desktop/src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    return str(conf.get("version") or "unknown")


def stage_wasm_inputs(wt: Path, artifact: Path) -> Path:
    """把本次构建真正打包的 `dist/wasm` 整目录留档到 `<artifact>/wasm/`。

    为什么必须留档：BUILD_INFO 的 wasm 哈希取自干净 worktree 的 dist，而 worktree 默认构建后
    删除；事后盘上只剩主树 dist，它会被任何会话的 `pnpm build` 重编 ⇒ 「包内 wasm 是不是这一车」
    再也证不了（2026-11-10 实测：同一车从 ✅ 变 ❌，与包对不对无关，CORR-RELEASE-016 同类）。
    留一份与包同批的副本，判源才有对象可比。
    """
    src = wt / DIST_WASM
    if not src.is_dir() or not any(src.glob("*_bg.wasm")):
        raise SystemExit(f"构建成功但 worktree 里没有可留档的 wasm 产物：{src}"
                         "（包内 wasm 无从证明；先跑 core/wasm/build.ps1 再出包）")
    n = copy_tree(src, artifact / "wasm")
    log(f"留档 wasm 构建输入：{DIST_WASM} → wasm/（{n} 文件）")
    return artifact / "wasm"


def stage_model_inputs(wt: Path, artifact: Path) -> Path | None:
    """把本次构建真正打包的 `dist/models/*.onnx` 留档到 `<artifact>/models/`（ADR-469 D4）。

    与 `stage_wasm_inputs` 同口径：留的是**进包副本**（desktop-app 的 vite closeBundle 把
    web-app/public/models 镜像进 dist/models），worktree 删除后仍能回答「包里是哪几张权重」。
    缺 onnx 的硬失败已由出包资产闸（`gate_web_assets`）在构建前判死，这里缺目录只告警
    （例如 --tree 复用一份没有 models 的旧 dist，不该二次判死）。
    """
    src = wt / DIST_MODELS
    if not src.is_dir():
        log(f"跳过 models 留档：worktree 无 {DIST_MODELS}")
        return None
    dst = artifact / "models"
    dst.mkdir(parents=True, exist_ok=True)
    n = 0
    for p in sorted(src.glob("*.onnx")):
        shutil.copy2(p, dst / p.name)
        n += 1
    log(f"留档价值网权重：{DIST_MODELS} → models/（{n} 个 onnx）")
    return dst


def gate_web_assets(wt: Path) -> None:
    """ADR-469 D4：出包资产闸——dist 必须逐项含清单资产（wasm 胶水+二进制、三张 onnx）。

    为什么必须硬失败：这些资产是运行时 fetch/import 的静态文件（不进打包图），缺任一项
    **不报错**、只是军师 Worker 静默退化成纯 rollout（2026-12-12 实机 nets=cell:0/leaf:0，
    吞吐 ≈22 模拟/s vs 判据 ≥1000）。产出「能跑但军师不增强」的假绿包比构建失败更贵。
    清单取 **worktree 里那份**（属于被构建 commit，不吃主树 WIP）。
    """
    if not ASSET_GATE.is_file():
        log("跳过出包资产闸（tools/check_web_assets.py 缺失）")
        return
    proc = subprocess.run(
        [sys.executable, str(ASSET_GATE),
         "--root", str(wt / DIST_ROOT),
         "--manifest", str(wt / ASSET_MANIFEST)],
        shell=False,
    )
    # 退出码口径（check_web_assets.py）：0=齐全；1=清单在而资产缺（硬失败）；
    # 2=清单本身缺失——清单随本闸（ADR-469）入库，构建早于它的历史 ref 重建时
    # 必然缺清单：这是「该 ref 年代无此闸」，响亮跳过而非判死（复核发现 2 的裁定：
    # 豁免口子只认「清单文件不存在」，清单被删除属评审可见的 diff，不构成静默旁路）。
    if proc.returncode == 2:
        log(
            "出包资产闸跳过：构建 ref 早于 ASSET_MANIFEST.lst 引入（清单缺失=年代性缺席，"
            "非资产缺失；仅早于 ADR-469 的历史重建走此路径）"
        )
        return
    if proc.returncode != 0:
        raise SystemExit(f"出包资产闸失败（exit={proc.returncode}）：清单资产缺失，见上方输出")
    log(f"出包资产闸通过：{ASSET_MANIFEST} @ {DIST_ROOT}")


def verify_wasm_copy(artifact: Path) -> list[str]:
    """副本 ⇄ BUILD_INFO 清单逐文件对齐；返回问题列表（空 = 通过）。

    出包期闸：副本与清单不一致就说明「留档的不是包里的那份」，此时产物不可信，构建必须失败。
    """
    wasm_dir = artifact / "wasm"
    if not wasm_dir.is_dir():
        return [f"缺 wasm/ 副本：{artifact}"]
    if not (artifact / "BUILD_INFO.json").is_file():
        return [f"缺 BUILD_INFO.json ⇒ 副本无处核对：{artifact}"]
    recorded = _recorded_wasm(artifact)
    copied = {p.name: sha256(p) for p in sorted(wasm_dir.glob("*_bg.wasm"))}
    if not copied:
        return [f"wasm/ 里没有 *_bg.wasm：{wasm_dir}"]
    problems = [f"副本 {name} 的哈希与清单不符" for name, h in copied.items()
                if recorded.get(name) != h]
    problems += [f"清单记了 {name} 但副本里没有" for name in sorted(set(recorded) - set(copied))]
    return problems


def _recorded_wasm(artifact: Path) -> dict[str, str]:
    """BUILD_INFO 里 `wasm:<名>` → sha256（键去前缀）。"""
    info = json.loads((artifact / "BUILD_INFO.json").read_text(encoding="utf-8"))
    return {k[5:]: str((v or {}).get("sha256") or "")
            for k, v in (info.get("native_libs") or {}).items() if k.startswith("wasm:")}


def pnpm_exe() -> str:
    """定位 pnpm（Windows 下通常是 pnpm.CMD）；返回值只作为参数列表首项使用。"""
    found = shutil.which("pnpm") or shutil.which("pnpm.cmd")
    if not found:
        raise SystemExit("未找到 pnpm（PATH 中无 pnpm/pnpm.cmd）")
    return found


def ensure_worktree(root: Path, commit: str, short: str) -> Path:
    wt = root / "worktrees" / short
    wt.parent.mkdir(parents=True, exist_ok=True)
    if wt.exists():
        try:
            head = subprocess.check_output(
                ["git", "-C", str(wt), "rev-parse", "HEAD"],
                text=True, encoding="utf-8", errors="replace", shell=False,
            ).strip()
            dirty = subprocess.check_output(
                ["git", "-C", str(wt), "status", "--porcelain"],
                text=True, encoding="utf-8", errors="replace", shell=False,
            ).strip()
            if head == commit and dirty == "":
                log(f"复用干净 worktree：{wt}")
                return wt
        except subprocess.CalledProcessError:
            pass
        log(f"移除旧 worktree：{wt}")
        subprocess.run(
            ["git", "-C", str(REPO), "worktree", "remove", "--force", str(wt)],
            check=False, shell=False,
        )
        if wt.exists():
            shutil.rmtree(wt, ignore_errors=True)
    log(f"创建干净 worktree：{wt} @ {short}")
    subprocess.run(
        ["git", "-C", str(REPO), "worktree", "add", "--detach", str(wt), commit],
        check=True, shell=False,
    )
    return wt


def hydrate_ignored_inputs(wt: Path, *, expect_commit: str = "") -> None:
    """把 .gitignore 的构建输入从主树单点补到干净 worktree（ADR-322 / 干净 worktree 教训）。"""
    pairs = [
        # wasm 胶水 + 二进制（8 文件成对；ADR-322）
        (REPO / "desktop/web/packages/web-app/public/wasm",
         wt / "desktop/web/packages/web-app/public/wasm"),
        # 前端 public 静态资源（assets/fonts/icons/models 等）
        (REPO / "desktop/web/packages/web-app/public/assets",
         wt / "desktop/web/packages/web-app/public/assets"),
        (REPO / "desktop/web/packages/web-app/public/fonts",
         wt / "desktop/web/packages/web-app/public/fonts"),
        (REPO / "desktop/web/packages/web-app/public/models",
         wt / "desktop/web/packages/web-app/public/models"),
        # 2026-11-29：data 此前漏补 —— 公开源构建时 `closeBundle` 的 data 镜像直接 skip
        # （源目录不存在），dist/data 只剩脚本生成的那份；A/B 对拍暴露的输入清单缺口。
        (REPO / "desktop/web/packages/web-app/public/data",
         wt / "desktop/web/packages/web-app/public/data"),
        # 根字体（sync-fonts.mjs 源）
        (REPO / "fonts", wt / "fonts"),
        # Tauri resources 源（assets/data/config/seed_data/third_party）
        (REPO / "assets", wt / "assets"),
    ]
    for src, dst in pairs:
        n = copy_tree(src, dst)
        if n:
            log(f"补水 {src.relative_to(REPO)} → worktree（{n} 文件）")
    # 单点 onnxruntime（*.dll 被 gitignore；缺失会导致 bundle 失败/OCR 静默降级）
    onnx = REPO / "assets/third_party/onnxruntime.dll"
    if onnx.is_file():
        (wt / "assets/third_party").mkdir(parents=True, exist_ok=True)
        shutil.copy2(onnx, wt / "assets/third_party/onnxruntime.dll")
    # 校验 wasm 成对（构建前闸门；与 ADR-322 同源）
    check = REPO / "tools/check_wasm_artifacts.py"
    if check.is_file():
        subprocess.run(
            [sys.executable, str(check), "--source",
             str(wt / "desktop/web/packages/web-app/public/wasm")],
            check=True, shell=False,
        )
    # ADR-347：构建输入的 wasm 必须是加固后的正式产物（否则把未加固 wasm 打进包）
    # ADR-445 事后闸：canary 的 commit7 必须等于本次构建 commit（防主树 wasm 未重建）。
    gate_hardening(
        wt / "desktop/web/packages/web-app/public/wasm", expect_commit=expect_commit
    )


def main() -> int:
    ap = argparse.ArgumentParser(description="统一分支构建（Windows raw）")
    ap.add_argument("--ref", default="", help="git ref（缺省 = 当前分支）")
    ap.add_argument("--root", default=str(DEFAULT_ROOT),
                    help="构建根（默认 D:\\VScodeWorkspace\\_loy_build）")
    ap.add_argument("--target-dir", default="",
                    help="CARGO_TARGET_DIR；默认 <root>/cargo-target")
    ap.add_argument("--out", default="", help="产物根；默认 <root>/artifacts")
    ap.add_argument("--keep-worktree", action="store_true", help="构建后保留 worktree")
    ap.add_argument("--skip-install", action="store_true",
                    help="跳过 pnpm install（node_modules 已就绪）")
    ap.add_argument("--skip-frontend", action="store_true", help="跳过前端构建（dist 已就绪）")
    ap.add_argument("--locked", action="store_true",
                    help="cargo --locked（分支 Cargo.lock 与 Cargo.toml 不同步时会失败）")
    ap.add_argument("--dry-run", action="store_true", help="只打印计划")
    ap.add_argument("--tree", default="",
                    help="直接构建一棵已备好的源码树（不建 worktree）；用于验证"
                         "「公开 clone + 私有覆盖层」能独立出包（docs/OWNERSHIP.md §6.2）")
    ap.add_argument("--build-commit", default="",
                    help="配合 --tree：该树对应的 commit（缺省读树自身 HEAD；非 git 树须显式给）")
    args = ap.parse_args()

    root = Path(args.root).resolve()
    target_dir = Path(args.target_dir).resolve() if args.target_dir else root / "cargo-target"
    out_root = Path(args.out).resolve() if args.out else root / "artifacts"
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M")

    wt: Path | None = None
    if args.tree:
        # 构建源 = 预先备好的树。存在的理由：产物对拍（OWNERSHIP §6.2）要求
        # 「公开仓来源」与「私有仓来源」走**同一条管线**，手工模仿命令不可比（实测差 3 倍体积）。
        wt = Path(args.tree).resolve()
        if not (wt / "desktop/src-tauri/Cargo.toml").is_file():
            raise SystemExit(f"--tree 不像源码树（缺 desktop/src-tauri/Cargo.toml）：{wt}")
        if args.build_commit:
            if not re.fullmatch(r"[0-9a-f]{7,40}", args.build_commit):
                raise SystemExit(f"非法 --build-commit：{args.build_commit!r}")
            commit = args.build_commit
        elif (wt / ".git").exists():
            commit = subprocess.check_output(
                ["git", "-C", str(wt), "rev-parse", "HEAD"],
                text=True, encoding="utf-8", errors="replace", shell=False,
            ).strip()
        else:
            raise SystemExit("--tree 不是 git 树时必须显式给 --build-commit")
        # 版本读**这棵树**的 tauri.conf.json：公开仓的 commit 在私有仓里不存在，不能按 commit 读。
        version = read_version(wt, None)
        args.ref = args.ref or f"tree:{wt.name}"
    else:
        if not args.ref:
            args.ref = subprocess.check_output(
                ["git", "-C", str(REPO), "rev-parse", "--abbrev-ref", "HEAD"],
                text=True, encoding="utf-8", errors="replace", shell=False,
            ).strip()
        if not SAFE_REF.fullmatch(args.ref):
            raise SystemExit(f"非法 ref（只允许字母数字与 ._/@{{}}^~:+-）：{args.ref!r}")

        # ref 已过白名单；下面作为参数列表元素传给 git，不拼 shell。
        commit = subprocess.check_output(
            ["git", "-C", str(REPO), "rev-parse", args.ref],
            text=True, encoding="utf-8", errors="replace", shell=False,
        ).strip()
        version = read_version(REPO, commit)

    short = commit[:7]
    artifact = out_root / f"{version}_{short}_{stamp}"

    log(f"ref={args.ref} commit={commit} version={version}")
    log(f"source={'tree ' + str(wt) if wt else root / 'worktrees' / short}")
    log(f"target={target_dir}")
    log(f"artifact={artifact}")
    if args.dry_run:
        return 0

    if wt is None:
        wt = ensure_worktree(root, commit, short)
    try:
        hydrate_ignored_inputs(wt, expect_commit=short)

        if not args.skip_install and not (wt / "node_modules").exists():
            subprocess.run(
                [pnpm_exe(), "install", "--frozen-lockfile"],
                cwd=str(wt), check=True, shell=False,
            )
        if not args.skip_frontend:
            subprocess.run(
                [pnpm_exe(), "--filter", "@loyshowdown/desktop-app", "build"],
                cwd=str(wt), check=True, shell=False,
            )
            check = REPO / "tools/check_wasm_artifacts.py"
            if check.is_file():
                subprocess.run(
                    [sys.executable, str(check), "--dist",
                     str(wt / "desktop/web/packages/desktop-app/dist/wasm")],
                    check=True, shell=False,
                )
            # ADR-347：前端镜像后的 dist/wasm 必须保留加固结果与 canary
            gate_hardening(wt / "desktop/web/packages/desktop-app/dist/wasm", expect_commit=short)

        # ADR-469 D4：pnpm build 完成 → 打 exe 之前，逐项校验运行时静态资产（wasm 胶水 +
        # 三张价值网 ONNX）。放在 skip_frontend 之外：--skip-frontend 复用的 dist 同样要过闸。
        gate_web_assets(wt)

        env = os.environ.copy()
        env["CARGO_TARGET_DIR"] = str(target_dir)
        if args.locked:
            subprocess.run(
                ["cargo", "build", "--release", "--locked", "--bin", "loy-showdown-desktop"],
                cwd=str(wt / "desktop/src-tauri"), env=env, check=True, shell=False,
            )
        else:
            subprocess.run(
                ["cargo", "build", "--release", "--bin", "loy-showdown-desktop"],
                cwd=str(wt / "desktop/src-tauri"), env=env, check=True, shell=False,
            )

        exe = target_dir / "release/loy-showdown-desktop.exe"
        if not exe.is_file():
            raise SystemExit(f"未找到构建产物：{exe}")
        artifact.mkdir(parents=True, exist_ok=True)

        # 分支 lockfile 可能与 Cargo.toml 不同步（本仓 2026-11-09 实测）：
        # 非 --locked 构建时 Cargo 会改写它。把**实际使用的 lockfile** 与 diff 一并留档，
        # 再恢复 tracked 文件去记 BUILD_INFO——既不掩盖差异，也不把构建副作用当源脏。
        lock = wt / "desktop/src-tauri/Cargo.lock"
        lock_diff = b""
        if lock.is_file():
            shutil.copy2(lock, artifact / "Cargo.lock.used")
            # --tree 可能不是 git 树（预处理的源码目录）：无 diff 可记，不影响留档。
            if (wt / ".git").exists():
                lock_diff = subprocess.check_output(
                    ["git", "-C", str(wt), "diff", "--", "desktop/src-tauri/Cargo.lock"],
                    shell=False,
                )
            (artifact / "Cargo.lock.diff").write_bytes(lock_diff)
        if (wt / ".git").exists():
            subprocess.run(
                ["git", "-C", str(wt), "checkout", "--",
                 "desktop/src-tauri/Cargo.lock",
                 "desktop/src-tauri/gen/schemas/capabilities.json"],
                check=False, shell=False,
            )

        shutil.copy2(exe, artifact / exe.name)
        shutil.copy2(exe, artifact / exe.name)
        # 出包期 wasm 构建输入留档（与包同批；判源见 stage_wasm_inputs 说明）
        wasm_copy = stage_wasm_inputs(wt, artifact)
        # ADR-469 D4：价值网权重留档（同上口径；资产闸已保证 dist 三张网齐全）
        models_copy = stage_model_inputs(wt, artifact)
        # raw exe 同目录资源：整个 assets + onnxruntime.dll（exe 按名加载同目录 dll）
        copy_tree(wt / "assets", artifact / "assets")
        onnx = wt / "assets/third_party/onnxruntime.dll"
        if onnx.is_file():
            shutil.copy2(onnx, artifact / "onnxruntime.dll")

        # BUILD_INFO：commit / dirty / 版本 / dist wasm 哈希（复用既有单源工具）
        gen = REPO / "tools/release/gen_build_info.py"
        if gen.is_file():
            subprocess.run(
                [sys.executable, str(gen), "--repo", str(wt),
                 "--apk", str(artifact / exe.name),
                 "--out", str(artifact / "BUILD_INFO.json"), "--platform", "windows"],
                check=True, shell=False,
            )

        # 副本必须能被清单核对上（否则「出包期副本」这个判源本身就是假的）：先对哈希，再对
        # 8 文件齐全 / 导出标记 / 成对 sha256（复用同一把闸，不复制逻辑，L2-011）。
        problems = verify_wasm_copy(artifact)
        if problems:
            raise SystemExit("[wasm 副本] " + "；".join(problems)
                             + " ⇒ 副本不能代表包内 wasm，出包失败（不产出半可信产物）")
        n_wasm = len(list(wasm_copy.glob("*_bg.wasm")))
        gate_note = "未跑（tools/check_wasm_artifacts.py 缺失）"
        if WASM_GATE.is_file():
            subprocess.run([sys.executable, str(WASM_GATE), "--dist", str(wasm_copy)],
                           check=True, shell=False)
            gate_note = "8 文件齐全"
        # ADR-347：留档副本同样要过加固门禁（判源副本不能是未加固产物）
        gate_hardening(wasm_copy, expect_commit=short)
        log(f"wasm 副本自检：{n_wasm} 个 _bg.wasm 与 BUILD_INFO 一致；{gate_note} + 加固门禁")

        # 校验和 + 构建摘要
        sums = []
        for p in sorted(artifact.rglob("*")):
            if p.is_file() and p.name not in {"SHA256SUMS.txt", "build.log"}:
                sums.append(f"{sha256(p)}  {p.relative_to(artifact).as_posix()}")
        (artifact / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n", encoding="utf-8")
        (artifact / "build.log").write_text(
            "\n".join([
                f"time={dt.datetime.now().isoformat(timespec='seconds')}",
                f"ref={args.ref}",
                f"source={'tree' if args.tree else 'worktree'}",
                f"commit={commit}",
                f"version={version}",
                f"worktree={wt}",
                f"target_dir={target_dir}",
                f"exe={artifact / exe.name}",
                f"wasm_copy={wasm_copy}（{n_wasm} 个 _bg.wasm，与 BUILD_INFO 一致；{gate_note}）",
                f"models_copy={models_copy or '-'}（ADR-469 D4 价值网留档）",
                f"lockfile={'updated' if lock_diff.strip() else 'unchanged'}",
                "frontend=pnpm --filter @loyshowdown/desktop-app build",
                "rust=cargo build --release --bin loy-showdown-desktop",
                "",
            ]),
            encoding="utf-8",
        )
        log(f"完成：{artifact}")
        log(f"  exe: {artifact / exe.name}")
        log(f"  manifest: {artifact / 'BUILD_INFO.json'}")
        return 0
    finally:
        # --tree 是调用方备好的树，构建器无权删除（删了就没法复现/对拍）。
        if not args.keep_worktree and not args.tree and wt.exists():
            log(f"清理 worktree：{wt}")
            subprocess.run(
                ["git", "-C", str(REPO), "worktree", "remove", "--force", str(wt)],
                check=False, shell=False,
            )
            if wt.exists():
                shutil.rmtree(wt, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
