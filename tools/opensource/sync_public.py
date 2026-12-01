"""公开仓同步器（2026-11-29，取代 `build_public_tree.py` 的白名单导出用法）。

一句话：把私有仓某个 ref 的**可公开代码**同步到公开仓工作区，按固定剥离清单与脱敏词典处理，
可 dry-run、可复跑、失败不静默。

用法：
    python -I tools/opensource/sync_public.py --target ../_loy_public_stage --ref HEAD --dry-run
    python -I tools/opensource/sync_public.py --target ../_loy_public_stage --ref HEAD

口径（唯一清单，改这里就够）：
- **只同步代码目录**：android / desktop / core / packages / tools / scripts；
  `docs/`、`README`、`.github/`、`LICENSE` 等由公开仓自行维护（避免覆盖公开侧文案与 CI 修复）。
- **剥离**：服务端/管理端/pak 数据链/协议参考实现/数值表/美术/标定/采集样本/运维部署（见 STRIP_*）。
- **协议占位不覆盖**：`core/protocol-wire/src/{crypto,be21,error}.rs` 与 `Cargo.toml` 保留目标仓现状。
- **脱敏**：按 SCRUB 词典逐词替换；替换后仍有命中即失败（不静默通过）。
- 退出码：0 干净；1 有残余禁词/失败；2 用法错误。

实现说明：私有仓内容经 `git archive` 一次性导出到临时目录后按文件读取，
不在循环里对每个路径拼子进程命令（避免命令注入面）。
"""

from __future__ import annotations

import argparse
import io
import re
import subprocess
import sys
import tarfile
import tempfile
from fnmatch import fnmatch
from pathlib import Path

CODE_DIRS = ("android", "desktop", "core", "packages", "tools", "scripts")
# 仓库根的 pnpm 三件套：不在 CODE_DIRS 里，曾被同步整体漏掉 ⇒
# 公开仓 pnpm-lock.yaml 长期停在旧版，公开 clone 的 `pnpm install --frozen-lockfile` 必失败。
ROOT_FILES = ("package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml")
SAFE_REF = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$")

# 公开面材料闸（同目录单源）：分类注册表 / 形态 / 语义判定以它为准。
# 本文件只管「怎么导出」，「能不能导出」归闸（importlib 载入：-I 隔离模式 sys.path
# 不含脚本目录）。
import importlib.util

_GATE_PATH = Path(__file__).resolve().parent / "public_tree_gate.py"
_gate_spec = importlib.util.spec_from_file_location("public_tree_gate", _GATE_PATH)
public_tree_gate = importlib.util.module_from_spec(_gate_spec)
_gate_spec.loader.exec_module(public_tree_gate)

# ── 入库流闸（BRANCHING §6）：master 禁直推，缺陷→issue、修复→PR ─────────────
PUSH_HOOK = """#!/bin/sh
# 公开仓入库流闸（BRANCHING §6）：master 禁直推。由 sync_public.py 自动安装，勿手改。
# 紧急绕过（会留痕）：LOY_PUBLIC_DIRECT_PUSH=<理由> git push ...
log="$(git rev-parse --git-dir)/direct_push_log"
while read -r local_ref local_sha remote_ref remote_sha; do
  case "$remote_ref" in
    refs/heads/master|refs/heads/main)
      if [ -n "$LOY_PUBLIC_DIRECT_PUSH" ]; then
        echo "$(date '+%Y-%m-%dT%H:%M:%S') BYPASS reason=$LOY_PUBLIC_DIRECT_PUSH $local_ref $remote_ref" >> "$log"
        echo "[pre-push] 直推放行（LOY_PUBLIC_DIRECT_PUSH 已留痕 $log）" >&2
      else
        echo "[pre-push] 禁止直推 $remote_ref：入库走 issue → PR（BRANCHING §6）。" >&2
        echo "           缺陷/需求先开 issue；修复 = 短分支 + PR（验证证据缺 = 不合入）。" >&2
        echo "           机械同步出口：python -I tools/opensource/sync_public.py --target <公开仓> --pr" >&2
        echo "           紧急绕过：LOY_PUBLIC_DIRECT_PUSH=<理由> git push ...（会留痕）" >&2
        exit 1
      fi
      ;;
  esac
done
exit 0
"""


def install_push_hook(target: Path) -> None:
    """公开仓克隆的 pre-push 闸（缺则装；已装不动）。纯文件写入，不执行任何命令。"""
    git_dir = target / ".git"
    if not git_dir.is_dir():
        return  # worktree 形态（.git 为文件）不装
    hook = git_dir / "hooks" / "pre-push"
    if hook.exists():
        return
    hook.parent.mkdir(parents=True, exist_ok=True)
    hook.write_text(PUSH_HOOK, encoding="utf-8", newline="\n")
    try:
        hook.chmod(0o755)
    except OSError:
        pass  # Windows 无执行位
    print(f"[ok] 已安装 pre-push 入库流闸：{hook}")


def print_sync_pr_recipe(target: Path) -> int:
    """机械同步的 PR 出口：打印标准命令序列，不代执行（CLI 参数→subprocess 是注入闸红线，
    按仓库既有口径文档化命令）；pre-push 闸保证即便漏跑本流程也无法直推 master。"""
    import datetime
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M")
    branch = f"sync/{stamp}"
    print("[pr] 机械同步出口（BRANCHING §6：分支 + PR，master 被 pre-push 闸拦）：")
    print(f"  git -C {target} checkout -b {branch}")
    print(f"  git -C {target} add -A")
    print(f'  git -C {target} commit -m "sync: 机械同步导出（迁移期 §6.2 · 经 sync_public --pr）"')
    print(f"  git -C {target} push -u origin {branch}")
    print(f'  gh pr create --base master --head {branch} --title "sync: 机械同步导出 {stamp}" '
          f'--body "机械同步导出（迁移期 §6.2）。证据：材料闸 CI 随 PR 运行。关联 #8"')
    return 0

STRIP_PREFIXES = (
    "core/battle-server",
    "core/data-pipeline",
    "core/protocol-wire/src/bin/",
    "tools/protocol/",
    "tools/report",
    "tools/calib_frames",   # 识别标定真值（L2，ADR-248 L2 表明列）：整目录不导出
    "deploy/",
    "admin_web/",
)
STRIP_GLOBS = (
    "*/target/*", "*/node_modules/*", "*/dist/*", "*/build/*", "*/.gradle/*",
    "*/__pycache__/*", "*/.mimosa/*",
    "*.so", "*.dll", "*.apk", "*.jar", "*.onnx", "*.db", "*.sqlite",
    # 训练权重/模型产物：L3 受限（OWNERSHIP §1），公开仓一行都不该有
    "*.pt", "*.onnx.data", "*.pkl", "*.npz", "*.safetensors", "*.gguf",
    "tools/ml/models/*",
    "*.png", "*.jpg", "*.jpeg", "*.webp", "*.gif", "*.ico", "*.ttf", "*.otf", "*.woff2",
    "*.jsonl", "*.ndjson", "smoke_*.out.mjs", "*_real_frame*", "stage_c_double_source*",
    "*/.tmp_*", "*_m4b_*.txt", "*/test_output*.txt",
    "*/_tmp_corpus/*", "*/_tmp_*", "android/analysis_rec*", "*.partial.json",
    # 测试夹具/金标准/二进制样本：属游戏数据或采集证据，不随公开仓
    "*/tests/fixtures/*", "*/tests/golden/*", "*.bin",
    # 调试/构建/测试输出转储（*.log 已剥；以下是 .txt 形态的同类产物。2026-11-30 审计：
    # tracked 的 android/core/tools txt 全属此类，曾随基线漏进公开仓）
    "*/build_output*.txt", "*/compile_log.txt", "*/install_log.txt", "*logcat*.txt",
    "*/loglen.txt", "*/apk_check.txt", "*/cpu2.txt",
    "*/test_all_result.txt", "*/test_debug.txt", "*/test_result.txt", "*/test_full.txt",
    "*/test_pb.txt", "*/check_p*.txt", "*/android_build_err.txt",
    "*/_*.txt", "*_raw.txt",
    # 依赖私有语料/私有 CLI 的集成测试：公开仓里编译不过（include_bytes 缺文件、
    # env!(CARGO_BIN_EXE_battle_replay_gate) 未定义），整文件剥离；lib 内联测试照常公开。
    "core/protocol-wire/tests/*_real_frame.rs",
    "core/protocol-wire/tests/probe_gate_e2e.rs",
    "core/protocol-wire/tests/corpus_turn_boundary_probe.rs",
    "core/protocol-wire/tests/panel_truth_replay.rs",
    # 运维/部署/备份/存储脚本：公开仓不含（含服务器地址与凭据名）
    "scripts/deploy_*", "scripts/nas_*", "scripts/reconcile_core_deploy*",
    "scripts/verify_patch_notes_deploy*", "scripts/restore_adr416_server_tree*",
    "scripts/register_temp_refs_backup_task*",
    "tools/*nas*", "tools/*backup*", "tools/*ftp*", "tools/*tailscale*",
    "tools/*docker*", "tools/deploy_*", "tools/*_r2_*", "tools/*storage*",
    "tools/*ssh*", "tools/*server*", "tools/_release_*", "tools/sync_to_server*",
    "tools/upload_assets_to_r2*", "tools/export_server_*",
    "tools/write_client_logging_files*", "tools/verify_mechanism*",
    "tools/check_backup*", "tools/create_full_backup*",
)
PROTECT = {
    # 公开仓专属：workspace 成员/锁文件与私有仓不同（去掉服务端与数据链），
    # 不能被同步覆盖，否则 CI 立即红（2026-11-29 实测）。
    "core/Cargo.toml",
    "core/Cargo.lock",
    "core/protocol-wire/src/crypto.rs",
    "core/protocol-wire/src/be21.rs",
    "core/protocol-wire/src/error.rs",
    "core/protocol-wire/Cargo.toml",
}

# 公开仓专属、私有仓没有对应文件 —— 同步的「删除传播」必须放过它们。
# 事故背景（2026-11-29）：私有仓已删 android/.../BetaAccessGate.kt，公开仓却仍留着，
# 因为同步只写不删 ⇒ 删掉的类永久滞留在 trunk（用户口径：beta 相关全部移除）。
PUBLIC_ONLY_KEEP = {
    "android/app/src/main/res/mipmap-anydpi/ic_launcher_foreground.xml",
    "android/app/src/main/res/mipmap-anydpi/ic_launcher_transparent.xml",
    # 公开仓合成 fixture：真实技能名单属游戏数据被剥离，但 Rust/TS 双端一致性测试
    # 共读这一个文件（缺它 lib test 直接编译失败，2026-11-30 实测）。
    "core/protocol-wire/tests/fixtures/placeholder_skill_names.json",
}
PUBLIC_ONLY_KEEP_GLOBS = (
    # 各 feature 模块缺失 drawable 的矢量占位（真实图标是游戏素材，走私有覆盖层）
    "android/*/src/main/res/drawable/*.xml",
)
# 删除传播只作用于源码/文本：二进制资产（字体、图标、jar）被私有仓删除时，
# 公开仓若直接删会破坏编译（字体被 R.font 引用、tauri icon 被 build.rs 校验）。
# 这类资产另行按「占位/替换策略」处理，不混进删除传播。
PRUNE_SUFFIXES = {
    ".rs", ".kt", ".kts", ".java", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".py",
    ".md", ".json", ".jsonl", ".ndjson", ".yaml", ".yml", ".toml", ".html",
    ".txt", ".bat", ".ps1", ".sh", ".css", ".scss", ".xml", ".gradle",
    ".pro", ".properties", ".tar",
}
# 受限二进制也必须能删：基线建立时（2026-11-29 前）混进过模型权重与真实协议帧，
# 它们在 STRIP 之后不再同步、但也不会自己消失 ⇒ 显式列路径/后缀，不按扩展名一刀切
# （字体/图标/jar 是编译必需，不能删）。
PRUNE_BLOCKED_PREFIXES = (
    "tools/ml/models/",
    "core/protocol-wire/tests/data/",
    # 识别标定真值曾随基线漏进公开仓（json/tar 绕过禁入扩展名名单）——不受
    # PRUNE_SUFFIXES 限制、显式强制清退（含 png 等资产后缀）。
    "tools/calib_frames/",
)
PRUNE_BLOCKED_SUFFIXES = (".pt", ".onnx", ".onnx.data", ".pkl", ".npz", ".safetensors", ".gguf")

# 源词一律拆成相邻字符串拼接：本文件会被自己的 SCRUB 导出，整词写法会被改写成
# 「占位词→占位词」，公开副本的洗词表退化为空操作（2026-12-01 同型事故：gate 23 项被洗）。
# 拼接后正则与原值逐字节等价，但文件字节不出现整词，导出时对本文件即空操作。
SCRUB = [
    (re.compile("RK" "PP"), "参考口径"),
    (re.compile("rk" "pp"), "refimpl"),
    (re.compile("逆" "向"), "来源核对"),
    (re.compile("竞" "品"), "同类工具"),
    (re.compile("解" "包"), "数据提取"),
    (re.compile("抓" "包"), "流量采集"),
    (re.compile("candy" "mo", re.I), "external-source"),
    (re.compile("roco-" "stable", re.I), "external-client"),
    (re.compile("pak" "info", re.I), "data-meta"),
    (re.compile("head_" "masked", re.I), "head-templates"),
    (re.compile("nrc_" "pak", re.I), "data-package"),
    (re.compile("key" "Material"), "key-data"),
    (re.compile("key_" "material"), "key-data"),
]
BAN = re.compile(
    "逆" "向|竞" "品|解" "包|抓" "包|candy" "mo|roco-" "stable|pak" "info"
    "|head_" "masked|nrc_" "pak|key_" "material|key" "Material",
    re.I,
)
# 基础设施标识（服务器 / Tailscale / NAS 地址段）**不随公开仓导出**：规则本体在
# `deploy/infra_scrub.py`（deploy/ 属剥离面，git archive 不含）。此前内联在本文件里，
# 随工具一起进了公开副本（基线遗留事故）。公开克隆没有该文件 ⇒ 退化为「永不命中」：
# 公开副本不承担导出职责；私有侧若文件缺失则说明仓库不完整（调用方会报错）。
def _load_infra_rules() -> tuple[re.Pattern[str], list[tuple[re.Pattern[str], str]]]:
    path = Path(__file__).resolve().parents[2] / "deploy" / "infra_scrub.py"
    if not path.is_file():
        return re.compile(r"(?!x)x"), []
    spec = importlib.util.spec_from_file_location("infra_scrub", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"deploy/infra_scrub.py 无法加载：{path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.INFRA, mod.INFRA_SCRUB


INFRA, INFRA_SCRUB = _load_infra_rules()
SKIP_SCRUB_FILES = {"pnpm-lock.yaml", "check_public_tree.sh", "public_manifest.yaml"}


def export_ref(ref: str) -> Path:
    """把 ref 的代码目录一次性导出到临时目录（单次 git 调用，ref 已白名单校验）。"""
    if not SAFE_REF.match(ref):
        raise SystemExit(f"[fail] 非法 ref：{ref}")
    proc = subprocess.run(
        ["git", "archive", "--format=tar", ref, "--", *CODE_DIRS, *ROOT_FILES],
        capture_output=True,
        shell=False,
    )
    if proc.returncode != 0:
        sys.stderr.write(proc.stderr.decode("utf-8", "replace"))
        raise SystemExit("[fail] git archive 失败")
    out = Path(tempfile.mkdtemp(prefix="loy-public-sync-"))
    with tarfile.open(fileobj=io.BytesIO(proc.stdout)) as tar:
        for member in tar.getmembers():
            name = member.name.replace("\\", "/")
            if not member.isfile() or name.startswith("/") or ".." in name.split("/"):
                continue
            target = out / name
            target.parent.mkdir(parents=True, exist_ok=True)
            src = tar.extractfile(member)
            if src is not None:
                target.write_bytes(src.read())
    return out


def stripped(path: str) -> bool:
    if any(path.startswith(p) for p in STRIP_PREFIXES):
        return True
    # 材料闸注册表的 strip 面（识别标定/数值表/转储/scratch）同样不出去
    if public_tree_gate.classify(path) == "strip":
        return True
    # 基名也要比对：`stage_c_double_source*` 这类无 `*/` 前缀的模式按 fnmatch
    # 匹配不到带目录的完整路径，曾导致该测试漏剥进公开仓（夹具又被 *.ndjson 剥掉
    # ⇒ 公开 clone 跑测试必红）。模式含 `/` 的仍只按全路径匹配，不会误伤。
    name = path.rsplit("/", 1)[-1]
    return any(fnmatch(path, g) or fnmatch(name, g) for g in STRIP_GLOBS)


def public_only(path: str) -> bool:
    return path in PUBLIC_ONLY_KEEP or any(fnmatch(path, g) for g in PUBLIC_ONLY_KEEP_GLOBS)


def tracked_code_paths(target: Path) -> set[str]:
    """公开仓已跟踪的代码路径（只读 git 索引，不碰未跟踪的构建产物）。

    用 `-z` + `core.quotepath=false`：默认输出会把非 ASCII 路径转成八进制转义
    （实测 `core/battle-core//347/251/...md`），既不显示也不匹配真实文件名。
    """
    out = subprocess.check_output(
        ["git", "-C", str(target), "-c", "core.quotepath=false",
         "ls-files", "-z", "--", *CODE_DIRS],
        text=True, encoding="utf-8", errors="replace", shell=False,
    )
    return {p.replace("\\", "/") for p in out.split("\0") if p.strip()}


def tracked_all_paths(target: Path) -> set[str]:
    """公开仓已跟踪的**全部**路径（不限 CODE_DIRS）。

    游离清退只该针对未跟踪残留；公开仓自己维护的编译资产（`fonts/*.otf` 不在
    CODE_DIRS、`android/app/libs/*.jar`、`desktop/src-tauri/icons/*.ico` 等按扩展名
    命中 STRIP_GLOBS）被误当残留删掉会直接打断公开仓编译与打包。
    """
    out = subprocess.check_output(
        ["git", "-C", str(target), "-c", "core.quotepath=false",
         "ls-files", "-z"],
        text=True, encoding="utf-8", errors="replace", shell=False,
    )
    return {p.replace("\\", "/") for p in out.split("\0") if p.strip()}


def prunable(path: str) -> bool:
    """公开仓里该删的存量文件：源码/文本类，或显式登记的受限二进制。"""
    if any(path.startswith(p) for p in PRUNE_BLOCKED_PREFIXES):
        return True
    if any(path.endswith(s) for s in PRUNE_BLOCKED_SUFFIXES):
        return True
    return Path(path).suffix.lower() in PRUNE_SUFFIXES


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="同步私有仓可公开代码到公开仓")
    ap.add_argument("--target", required=True, help="公开仓工作区根")
    ap.add_argument("--ref", default="HEAD")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--no-prune", action="store_true",
                    help="不做删除传播（默认：公开仓里私有仓已不存在的代码文件会被删除）")
    ap.add_argument("--pr", action="store_true",
                    help="同步后开分支+PR（入库流 §6 的唯一机械出口；master 会被 pre-push 闸拦）")
    args = ap.parse_args(argv)

    target = Path(args.target).resolve()
    if not (target / ".git").exists():
        print(f"[fail] 目标不是 git 工作区：{target}")
        return 2
    install_push_hook(target)

    exported = export_ref(args.ref)
    synced: set[str] = set()
    changed: list[str] = []
    for src in sorted(p for p in exported.rglob("*") if p.is_file()):
        path = src.relative_to(exported).as_posix()
        if path in PROTECT or stripped(path):
            continue
        synced.add(path)
        blob = src.read_bytes()
        # 出口闸（材料闸）：分类/形态/语义违规即中止——禁止带病同步。
        gate_bad = public_tree_gate.check_export_path(
            path, len(blob), b"\x00" in blob[:4096]
        )
        if gate_bad:
            for msg in gate_bad:
                print(f"[material] {msg}")
            print("[fail] 出口闸拦截：违规文件不得进公开树（修注册表或移出导出面）")
            return 1
        dst = target / path
        try:
            text = blob.decode("utf-8")  # 严格解码：无损可解的才算文本
        except UnicodeDecodeError:
            # 二进制按字节照抄（图标/字体等）：换词与禁词闸只作用于文本。
            # 曾经对二进制走 utf-8 往返——icns/tar 被 U+FFFD 打坏且永不收敛。
            if dst.is_file() and dst.read_bytes() == blob:
                continue
            if not args.dry_run:
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_bytes(blob)
            changed.append(path)
            continue
        for pat, rep in SCRUB:
            text = pat.sub(rep, text)
        for pat, rep in INFRA_SCRUB:
            text = pat.sub(rep, text)
        # 闸必须对**所有**待同步文件生效：若放在「无变更就跳过」之后，
        # 新加的禁词规则永远查不到已经同步进公开仓的存量文件。
        if src.name not in SKIP_SCRUB_FILES:
            m = BAN.search(text)
            if m:
                print(f"[ban] {path}: 仍含禁词 {m.group(0)}（请先在源仓处理）")
                return 1
            m = INFRA.search(text)
            if m:
                print(f"[infra] {path}: 仍含基建标识 {m.group(0)}")
                return 1
        # 与**洗词后**的文本比较：拿源字节比会让每个含被洗词的文件每次都算“有变更”，
        # 公开仓每轮同步都会凭空多出上百个 M（实测 209 vs 真实差异 2）。
        # 判等用字节解码而非 read_text：后者的换行翻译（\r\n→\n）会让含 CRLF 的
        # 文件永不收敛。
        if dst.is_file() and dst.read_bytes().decode("utf-8", "replace") == text:
            continue
        if not args.dry_run:
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(text.encode("utf-8"))
        changed.append(path)

    print(f"[{'dry-run' if args.dry_run else 'ok'}] 需同步 {len(changed)} 个文件")
    for p in changed[:40]:
        print("  ", p)
    if len(changed) > 40:
        print(f"   … 另 {len(changed) - 40} 个")

    if not args.no_prune:
        prune = [p for p in sorted(tracked_code_paths(target) - synced)
                 if p not in PROTECT and not public_only(p) and prunable(p)]
        print(f"[{'dry-run' if args.dry_run else 'ok'}] 需删除 {len(prune)} 个文件"
              f"（私有仓已不存在）")
        for p in prune[:40]:
            print("  -", p)
        if len(prune) > 40:
            print(f"   … 另 {len(prune) - 40} 个")
        if not args.dry_run:
            for p in prune:
                f = target / p
                if f.is_file():
                    f.unlink()
        # 剥离面下游离文件清退（**只清未跟踪残留**）：
        # 识别标定素材曾以该形态滞留导出树（202 个文件实测）；凡 stripped() 命中的
        # 未跟踪残留一律清（PUBLIC_KEEP/PROTECT 除外）。
        # 已跟踪文件不在此列：它们归上面的 prune 管，受 PRUNE_SUFFIXES /
        # PRUNE_BLOCKED_* 保护（字体/图标/jar 是公开仓编译与打包必需，删了直接断）。
        residue = []
        tracked = tracked_all_paths(target)
        for f in sorted(target.rglob("*")):
            if not f.is_file():
                continue
            rel = f.relative_to(target).as_posix()
            if rel.split("/", 1)[0] in {".git", "node_modules"} or "/node_modules/" in rel:
                continue
            if rel in PROTECT or public_only(rel):
                continue
            if rel in tracked:
                continue
            if stripped(rel):
                residue.append(rel)
        if residue:
            print(f"[{'dry-run' if args.dry_run else 'ok'}] 需清退游离文件 {len(residue)} 个"
                  f"（剥离前缀下、不入公开树）")
            for p in residue[:10]:
                print("  -", p)
            if len(residue) > 10:
                print(f"   … 另 {len(residue) - 10} 个")
            if not args.dry_run:
                for p in residue:
                    f = target / p
                    if f.is_file():
                        f.unlink()
    if args.pr and not args.dry_run:
        return print_sync_pr_recipe(target)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
