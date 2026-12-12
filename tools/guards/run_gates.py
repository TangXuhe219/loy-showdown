#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""阻断闸统一入口（RM-ARCH-011）：按改动文件选闸、单独可跑、绕过留痕。

## 为什么存在

2026-11-14 鲁棒性体检 M3：5 个阻断闸（凭据 / 架构依赖 / 视觉零权级 / 视觉真值审计 /
Android UI 基座）**只活在** `scripts/git_auto_commit.ps1` 里，而该脚本 2026-10-30 后未再
执行（此后全是 scoped 提交）⇒ 闸全部断环。同一脚本里路线图步骤还指向已迁走/字节级损坏的
路径，每次空跑不阻断。

本入口把「跑哪个闸」与「谁来跑」解耦：

- **一个入口**：`python -I tools/guards/run_gates.py --staged`（提交路径）
  按**暂存文件**选择需要跑的闸，退出码可判（0 通过 / 1 阻断 / 2 用法或配置错误）。
- **单独可跑**：`--gate <名字> --staged` 只跑一个闸；`--list` 列出全部闸与触发规则。
- **全量体检**：`--all` 全部闸全仓扫描（人手/CI 用；提交路径不做全仓扫描）。
- **绕过留痕**：`LOY_GATE_ALLOW="<闸名>=<理由>"` 或 `--allow <闸名> --reason <理由>`，
  每次绕过都写 JSONL（谁 / 何时 / 理由 / 命中哪个闸 / 涉及文件），并打印到控制台。
  理由为空 ⇒ 拒绝（退出 2），不允许「无声放行」。

## 判定口径（每个闸的单一真相源仍是它自己的脚本）

| 闸名 | 脚本 | 触发（按改动文件） | 退出码 |
|---|---|---|---|
| check_secrets | `tools/check_secrets.py` | 暂存文件命中它自己的扫描面（SCAN_ROOTS×SCAN_SUFFIXES） | 0/1 |
| arch_dep_gate | `tools/guards/arch_dep_gate.py` | `core/**`、`Cargo.toml/lock`、闸自身/基线 | 0/2 |
| vision_write_guard | `tools/guards/vision_write_guard.py` | 源码后缀（.ts/.tsx/.js/.jsx/.kt/.rs/.dart/.swift） | 0/1 |
| vision_truth_audit | `tools/guards/vision_truth_audit.py` | 改动落在它自己的 DEFAULT_ROOTS | 0/1；3=未落地（告警不阻断） |
| android_ui_lint | `tools/guards/android_ui_lint.py` | `android/**/*.kt` | 0/1（`--all` 为存量盘点，只报告） |
| presentation_derivation_guard | `tools/guards/presentation_derivation_guard.py` | 它自己登记的管控/观察文件 | 0/2 |
| test_fixture_gate | `tools/guards/check_test_fixtures.py` | 测试树 / 夹具 / seed 表 / 清单与跳过接线 / 导出剥离配置 | 0/2 |
| public_material_gate | `tools/opensource/public_tree_gate.py` | 导出根任意入库（android/desktop/core/packages/tools/scripts） | 0/2 |
| skill_id_space | `tools/audit_skill_id_space.py` | `assets/seed_data/**` 技能数据 / server name_map / 映射工具 / SkillNameFixes 表 | 0/1 |

触发常量（扫描根 / 后缀 / 受控文件清单）**不在本文件复制**：运行时用 importlib 从各闸
源文件读取，闸改了口径这里自动跟随（L1-016 单一真相源）。

`check_secrets` 的增量口径：它没有 `--staged`/`--paths` 参数，本入口用
`git cat-file --batch` 把**索引内容**（不是工作区）导出到临时镜像目录，再让脚本以镜像为
根扫描——因此「暂存了真凭据、随后又在工作区改掉」也能被抓住，且提交不会被历史欠账卡死。
全仓扫描仍走 `--all`。

## 绕过痕迹

默认写 `tools/guards/bypass_log.jsonl`（可用 `LOY_GATE_BYPASS_LOG` 覆盖；一行一条，
append-only，随仓库版本化；发生绕过的那次提交应把它一并入库）。
出包闸 `build_path_guard.py` 的 `LOY_ALLOW_ADHOC_BUILD=1` 绕过同样写这份日志
（只在本该被拦的命令上留痕）。`git commit --no-verify` 是 git 原生口子，
本入口挡不住——但它是显式的、可在提交历史里看出来的动作。

用法：
  python -I tools/guards/run_gates.py --staged              # 提交路径（hook 调用）
  python -I tools/guards/run_gates.py --all                 # 全量体检
  python -I tools/guards/run_gates.py --gate check_secrets --staged
  python -I tools/guards/run_gates.py --list
  python -I tools/guards/run_gates.py --self-test           # 负例自测（临时仓库跑真实提交）
  python -I tools/guards/run_gates.py --install-hooks       # 安装/校验 core.hooksPath
  LOY_GATE_ALLOW="vision_write_guard=存量误报，已登记 RM-XXX" git commit ...
"""

from __future__ import annotations

import argparse
import fnmatch
import getpass
import importlib.util
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Iterable, Sequence

TAG = "[gates]"
ROOT = Path(__file__).resolve().parents[2]
GUARDS_DIR = ROOT / "tools" / "guards"
BYPASS_LOG = Path(os.environ.get("LOY_GATE_BYPASS_LOG") or (GUARDS_DIR / "bypass_log.jsonl"))
HOOKS_DIR_NAME = ".githooks"

#: 控制台输出裁剪（阻断时人只需要看到要点，全量日志用 --all 或直接跑单个闸）。
MAX_OUTPUT_LINES = 40


# ── 闸注册表 ────────────────────────────────────────────────────────────────


@dataclass
class Gate:
    """一个阻断闸的声明。判定逻辑不在这里，脚本才是单一真相源。"""

    name: str
    title: str
    script: str                     # 仓库相对路径
    #: 提交路径参数（staged / files 模式）；None = 特殊处理（check_secrets 镜像）
    staged_args: tuple[str, ...] | None
    #: 全量体检参数
    all_args: tuple[str, ...]
    #: 触发判定：参数是 posix 相对路径列表，返回命中的说明（空串 = 不触发）
    match: Callable[[Sequence[str]], str]
    #: 阻断退出码（其余非零码按「未判定/告警」处理，不阻断）
    blocking_codes: tuple[int, ...] = (1,)
    #: 告警退出码（打印但不阻断）
    warn_codes: tuple[int, ...] = ()
    #: `--all` 全量体检时该闸的非零码是否阻断（False = 存量盘点，只报告）
    all_blocking: bool = True


def _load_module(path: Path, alias: str):
    """按路径加载（不改 sys.path，也不执行 `__main__` 分支）。

    注意：必须先登记 sys.modules——`@dataclass` 在装饰期会用 `cls.__module__` 回查模块，
    未登记时报 `'NoneType' object has no attribute '__dict__'`。
    """
    spec = importlib.util.spec_from_file_location(alias, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"无法加载 {path}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[alias] = mod
    try:
        spec.loader.exec_module(mod)
    except Exception:
        sys.modules.pop(alias, None)
        raise
    return mod


class _Consts:
    """各闸的触发常量（懒加载 + 缓存）。常量缺失时降级为保守触发。"""

    _cache: dict[str, object] = {}

    @classmethod
    def secrets(cls):
        if "secrets" not in cls._cache:
            cls._cache["secrets"] = _load_module(ROOT / "tools/check_secrets.py", "loy_check_secrets")
        return cls._cache["secrets"]

    @classmethod
    def vwg(cls):
        if "vwg" not in cls._cache:
            cls._cache["vwg"] = _load_module(GUARDS_DIR / "vision_write_guard.py", "loy_vwg")
        return cls._cache["vwg"]

    @classmethod
    def truth(cls):
        if "truth" not in cls._cache:
            cls._cache["truth"] = _load_module(GUARDS_DIR / "vision_truth_audit.py", "loy_truth")
        return cls._cache["truth"]

    @classmethod
    def ui(cls):
        if "ui" not in cls._cache:
            cls._cache["ui"] = _load_module(GUARDS_DIR / "android_ui_lint.py", "loy_uilint")
        return cls._cache["ui"]

    @classmethod
    def pres(cls):
        if "pres" not in cls._cache:
            cls._cache["pres"] = _load_module(
                GUARDS_DIR / "presentation_derivation_guard.py", "loy_pres"
            )
        return cls._cache["pres"]


def _posix(rel: str) -> str:
    return rel.replace("\\", "/").lstrip("./")


def _would_scan_secret(rel: str, size: int) -> bool:
    """复刻 check_secrets.iter_files 的**准入判定**（常量从它自己读，逻辑保持等价）。

    只用于决定「这次提交要不要跑凭据闸 / 镜像里放哪些文件」；真正的判定仍由脚本做。
    """
    try:
        c = _Consts.secrets()
        scan_roots = tuple(c.SCAN_ROOTS)
        suffixes = set(c.SCAN_SUFFIXES)
        skip_parts = set(c.SKIP_DIR_PARTS)
        skip_names = tuple(c.SKIP_NAME_PATTERNS)
        max_bytes = int(c.MAX_BYTES)
    except Exception:  # 脚本形态变化时保守：任何文件都跑闸
        return True
    parts = _posix(rel).split("/")
    if not parts or parts[0] not in scan_roots:
        return False
    for part in parts[:-1]:
        if part in skip_parts or part.startswith(".venv") or part == "site-packages":
            return False
    name = parts[-1]
    if Path(name).suffix.lower() not in suffixes:
        return False
    if any(fnmatch.fnmatch(name, pat) for pat in skip_names):
        return False
    return size <= max_bytes


def _match_secrets(files: Sequence[str]) -> str:
    hits = [f for f in files if _would_scan_secret(f, 1)]
    # 扫描脚本自身 / 放行清单变更时必跑（口径或例外变了，必须让新口径生效）
    watch = ("tools/check_secrets.py", "tools/secrets_allowlist.txt")
    changed = sorted({f for f in files if _posix(f) in watch})
    if hits or changed:
        detail = f"扫描面内 {len(hits)} 个文件"
        if changed:
            detail += f"；闸/清单变更 {len(changed)} 个"
        return detail
    return ""


def _match_arch(files: Sequence[str]) -> str:
    hits = []
    for f in files:
        p = _posix(f)
        if (
            p.startswith("core/")
            or p.rsplit("/", 1)[-1] in ("Cargo.toml", "Cargo.lock")
            or p.startswith("tools/guards/arch_dep_gate")
        ):
            hits.append(p)
    return f"架构面 {len(hits)} 个文件（core/Cargo/闸自身）" if hits else ""


def _match_vision_write(files: Sequence[str]) -> str:
    try:
        exts = tuple(_Consts.vwg().SOURCE_EXT)
    except Exception:
        exts = (".ts", ".tsx", ".js", ".jsx", ".kt", ".rs", ".dart", ".swift")
    hits = [f for f in files if _posix(f).endswith(exts)]
    return f"源码后缀 {len(hits)} 个文件" if hits else ""


def _match_truth(files: Sequence[str]) -> str:
    try:
        roots = tuple(_Consts.truth().DEFAULT_ROOTS)
    except Exception:
        roots = (
            "desktop/web/packages/web-app/src",
            "desktop/web/packages/desktop-app/src",
            "desktop/web/packages/shared-ui/src",
            "core/ffi/src",
            "core/wasm/src",
            "core/battle-core/src",
            "core/boundary-common/src",
            "core/protocol-wire/src",
            "android/app/src/main/kotlin",
            "android/feature/ai-assistant",
        )
    hits = [f for f in files if any(_posix(f).startswith(r) for r in roots)]
    return f"审计根内 {len(hits)} 个文件" if hits else ""


def _match_ui_lint(files: Sequence[str]) -> str:
    try:
        prefix = _Consts.ui().TARGET_PREFIX
        ext = _Consts.ui().TARGET_EXT
    except Exception:
        prefix, ext = "android/", ".kt"
    hits = [f for f in files if _posix(f).startswith(prefix) and _posix(f).endswith(ext)]
    return f"Android Kotlin {len(hits)} 个文件" if hits else ""


def _match_presentation(files: Sequence[str]) -> str:
    try:
        scoped = tuple(_Consts.pres().SCOPED_FILES)
    except Exception:
        scoped = ("desktop/web/packages/desktop-app/src/overlay/", "HudController.kt")
    hits = [f for f in files if _posix(f) in scoped]
    return f"渲染层 {len(hits)} 个文件" if hits else ""


def _match_verify_ledger(files: Sequence[str]) -> str:
    # 验证账本（判据/判读/审计器本体）变动时必审：这是证据债的唯一写入口
    watch = ("docs/verify/plan.yaml", "docs/verify/results.jsonl", "tools/verify/plan.py")
    hits = sorted({_posix(f) for f in files if _posix(f) in watch
                   or _posix(f).startswith("docs/verify/generated/")})
    return f"验证账本 {len(hits)} 个文件" if hits else ""


def _match_adr434_proofs(files: Sequence[str]) -> str:
    """ADR-434 证明链：分析/探针脚本或验证器本体变动时，跑一遍「纯协议断言 + 对拍 + DOT + 治疗」四闸。"""
    hits = sorted(
        {
            _posix(f)
            for f in files
            if _posix(f).startswith("tools/proofs/")
            or _posix(f).startswith("core/boundary-common/")
        }
    )
    return f"ADR-434 证明链 {len(hits)} 个文件" if hits else ""


def _match_test_fixtures(files: Sequence[str]) -> str:
    # 测试夹具矩阵变动必审：夹具本体、吃夹具的测试、清单/跳过接线、导出剥离配置
    hits = []
    for f in files:
        p = _posix(f)
        if (
            ("/tests/" in f"/{p}" and p.endswith(".rs"))
            or p.startswith("assets/seed_data/")
            or p.startswith("tools/test_support/")
            or p.startswith("tools/guards/check_test_fixtures")
            or p == "tools/opensource/sync_public.py"
            or "/fixtures/" in f"/{p}"
        ):
            hits.append(p)
    return f"测试夹具面 {len(hits)} 个文件" if hits else ""


def _match_public_material(files: Sequence[str]) -> str:
    # 公开面材料闸：导出根下的任何入库都要过分类/形态/语义（未分类=不放行）
    roots = ("android/", "desktop/", "core/", "packages/", "tools/", "scripts/")
    hits = sorted({
        _posix(f) for f in files
        if _posix(f).startswith(roots)
        or _posix(f).startswith("tools/opensource/public_tree_gate")
        or _posix(f).startswith("tools/opensource/sync_public")
    })
    return f"公开面材料 {len(hits)} 个文件" if hits else ""


def _match_skill_id_space(files: Sequence[str]) -> str:
    """技能 id 双空间/邻行复制族（DBT-DATA-086）：数据源或映射产物变动时跑四源对拍。"""
    watch_exact = {
        "assets/seed_data/skills.json",
        "assets/seed_data/seed.db",
        "assets/seed_data/seed_rust.db",
        "assets/seed_data/skills_game_conf.json",
        "core/battle-server/src/data/skill_name_map.json",
        "tools/fix_skill_id_space.py",
        "tools/audit_skill_id_space.py",
        "tools/export_server_skill_map.py",
    }
    watch_suffix = ("src/data/skillNameFixes.ts", "constants/SkillNameFixes.kt")
    hits = sorted({
        _posix(f) for f in files
        if _posix(f) in watch_exact or _posix(f).endswith(watch_suffix)
    })
    return f"技能 id 数据/映射面 {len(hits)} 个文件" if hits else ""


def _match_pet_derived(files: Sequence[str]) -> str:
    """精灵种子变动 ⇒ 必须重算六维/技能分（ADR-249 D3 / ADR-111 SOP）。"""
    watch = {
        "assets/seed_data/pets.json",
        "assets/seed_data/skills.json",
        "assets/seed_data/seed.db",
        "assets/seed_data/seed_rust.db",
    }
    hits = sorted({_posix(f) for f in files if _posix(f) in watch})
    return f"精灵/技能种子 {len(hits)} 个文件" if hits else ""


GATES: tuple[Gate, ...] = (
    Gate(
        name="check_secrets",
        title="凭据闸（硬编码口令/私钥）",
        script="tools/check_secrets.py",
        staged_args=None,  # 镜像模式（见 _run_secrets_mirror）
        all_args=(),
        match=_match_secrets,
        blocking_codes=(1,),
    ),
    Gate(
        name="arch_dep_gate",
        title="架构依赖闸（L1-001/L1-012 + 导出面基线）",
        script="tools/guards/arch_dep_gate.py",
        staged_args=("--check",),
        all_args=("--check",),
        match=_match_arch,
        blocking_codes=(1, 2),
    ),
    Gate(
        name="vision_write_guard",
        title="识别域零权级闸（L1-020，只看暂存新增行）",
        script="tools/guards/vision_write_guard.py",
        staged_args=("--staged",),
        all_args=("--all",),
        match=_match_vision_write,
        blocking_codes=(1,),
    ),
    Gate(
        name="vision_truth_audit",
        title="视觉真值写入审计（L1-020 · RM-REC-001，全仓存量）",
        script="tools/guards/vision_truth_audit.py",
        staged_args=("--check",),
        all_args=("--check",),
        match=_match_truth,
        blocking_codes=(1,),
        warn_codes=(3,),  # 3 = 没有任何已收窄入口（存量欠账，不挡提交）
    ),
    Gate(
        name="android_ui_lint",
        title="Android UI 基座闸（B54/W3，只看暂存新增行）",
        script="tools/guards/android_ui_lint.py",
        staged_args=("--staged",),
        all_args=("--all",),
        match=_match_ui_lint,
        blocking_codes=(1,),
        # 全仓存量欠账（377 处）不是本次回归；--all 只做盘点，提交路径仍只看新增行
        all_blocking=False,
    ),
    Gate(
        name="presentation_derivation_guard",
        title="呈现层推导守卫闸（ADR-351 D5① · RM-ARCH-016）",
        script="tools/guards/presentation_derivation_guard.py",
        staged_args=("--check",),
        all_args=("--check",),
        match=_match_presentation,
        blocking_codes=(1, 2),
    ),
    Gate(
        name="verify_ledger_audit",
        title="验证账本审计闸（RM-REL-002：pass 证据 / fail 复验绑定 / 发布车 0 站 / 产物引用）",
        script="tools/verify/plan.py",
        staged_args=("--audit",),
        all_args=("--audit",),
        match=_match_verify_ledger,
        blocking_codes=(1,),
    ),
    Gate(
        name="test_fixture_gate",
        title="测试夹具清单闸（缺夹具=红 · 显式跳过接线 · 公开仓剥除口径单源）",
        script="tools/guards/check_test_fixtures.py",
        staged_args=("--check",),
        all_args=("--check",),
        match=_match_test_fixtures,
        blocking_codes=(1, 2),
    ),
    Gate(
        name="adr434_verify",
        title="ADR-434 证明链闸（纯协议断言 7 组 + 段数对拍 + DOT tick + 治疗量）",
        script="tools/proofs/run_all.py",
        staged_args=("--fast",),
        all_args=("--fast",),
        match=_match_adr434_proofs,
        blocking_codes=(1,),
    ),
    Gate(
        name="public_material_gate",
        title="公开面材料闸（未分类=不放行 · L2/L3 防漏总闸）",
        script="tools/opensource/public_tree_gate.py",
        staged_args=("--staged",),
        all_args=("--staged",),
        match=_match_public_material,
        blocking_codes=(1, 2),
        all_blocking=False,
    ),
    Gate(
        name="skill_id_space",
        title="技能 id 双空间闸（DBT-DATA-086：pak/skills.json/seed.db/seed_rust 四源对拍）",
        script="tools/audit_skill_id_space.py",
        staged_args=("--check",),
        all_args=("--check",),
        match=_match_skill_id_space,
        blocking_codes=(1,),
    ),
    Gate(
        name="pet_derived_coverage",
        title="精灵派生评分覆盖闸（ADR-249 D3：新形态/技能必须重算六维/技能分）",
        script="tools/check_pet_derived_coverage.py",
        staged_args=("--staged",),
        all_args=(),
        match=_match_pet_derived,
        blocking_codes=(1, 2),
    ),
)

GATES_BY_NAME = {g.name: g for g in GATES}


# ── 改动文件与镜像 ──────────────────────────────────────────────────────────


def _git(args: Sequence[str], cwd: Path, *, text: bool = True, input_bytes: bytes | None = None):
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        capture_output=True,
        text=text,
        input=input_bytes,
        encoding="utf-8" if text else None,
        errors="replace" if text else None,
        check=False,
    )


def staged_files(root: Path) -> list[str]:
    """暂存区全部路径（含删除；重命名给新旧两条）。"""
    p = _git(["diff", "--cached", "--name-only", "-z", "--no-renames"], root)
    if p.returncode != 0:
        raise RuntimeError(f"git diff --cached 失败：{p.stderr.strip()}")
    return [x for x in p.stdout.split("\0") if x]


def staged_present_files(root: Path) -> list[str]:
    """暂存区里**内容存在**的路径（删除项排除）。"""
    p = _git(
        ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR", "--no-renames"],
        root,
    )
    if p.returncode != 0:
        raise RuntimeError(f"git diff --cached 失败：{p.stderr.strip()}")
    return [x for x in p.stdout.split("\0") if x]


def _index_blobs(root: Path, paths: Sequence[str]) -> dict[str, bytes]:
    """用一次 `git cat-file --batch` 读出**索引内容**（不是工作区）。

    暂存后又在工作区改掉的文件也按暂存内容判——否则「暂存真凭据 → 工作区抹掉」即可绕过。
    """
    if not paths:
        return {}
    payload = "".join(f":{p}\n" for p in paths).encode("utf-8")
    p = _git(["cat-file", "--batch"], root, text=False, input_bytes=payload)
    if p.returncode != 0:
        raise RuntimeError(f"git cat-file --batch 失败：{p.stderr.decode('utf-8', 'replace').strip()}")
    data = p.stdout
    pos = 0
    out: dict[str, bytes] = {}
    for path in paths:
        nl = data.find(b"\n", pos)
        if nl < 0:
            break
        header = data[pos:nl]
        pos = nl + 1
        if header.endswith(b" missing"):
            continue
        try:
            _sha, _typ, size_s = header.rsplit(b" ", 2)
            size = int(size_s)
        except ValueError:
            continue
        content = data[pos : pos + size]
        pos += size + 1  # 内容后跟一个 \n
        out[path] = content
    return out


def _mirror_secret_scan(root: Path, contents: dict[str, bytes], label: str) -> tuple[Path, int]:
    """把待扫内容放进临时镜像（保留相对路径）并复制扫描器本身，返回 (镜像根, 文件数)。"""
    tmp = Path(tempfile.mkdtemp(prefix="loy_gate_mirror_"))
    tools = tmp / "tools"
    tools.mkdir(parents=True, exist_ok=True)
    shutil.copy2(root / "tools/check_secrets.py", tools / "check_secrets.py")
    allow = root / "tools/secrets_allowlist.txt"
    if allow.exists():
        shutil.copy2(allow, tools / "secrets_allowlist.txt")
    count = 0
    for rel, data in contents.items():
        if not _would_scan_secret(rel, len(data)):
            continue
        dest = tmp / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        count += 1
    print(f"{TAG}   凭据闸镜像（{label}）：{count} 个文件（扫描器自身/放行清单按原样复用）")
    return tmp, count


# ── 运行 ────────────────────────────────────────────────────────────────────


@dataclass
class GateResult:
    gate: str
    status: str            # PASS / FAIL / WARN / BYPASS / SKIP
    code: int
    seconds: float
    output: str = ""
    detail: str = ""
    bypass_reason: str = ""


def _child_env() -> dict[str, str]:
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"  # 子进程被管道接管时默认 cp936，会把中文写成乱码
    return env


def _run_script(
    script: Path, args: Sequence[str], cwd: Path, env_extra: dict[str, str] | None = None
) -> tuple[int, str, float]:
    t0 = time.perf_counter()
    # `-I` 隐含 `-E`（忽略 PYTHONIOENCODING），被管道接管时子进程会退回 cp936——
    # 故编码必须走命令行 `-X utf8`，环境变量在隔离模式下无效。
    env = _child_env()
    if env_extra:
        env.update(env_extra)
    p = subprocess.run(
        [sys.executable, "-I", "-X", "utf8", str(script), *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        check=False,
    )
    seconds = time.perf_counter() - t0
    output = "\n".join(
        x for x in (p.stdout.strip(), p.stderr.strip()) if x
    )
    return p.returncode, output, seconds


def _emit(output: str) -> None:
    lines = output.splitlines()
    if len(lines) > MAX_OUTPUT_LINES:
        lines = ["…（输出已裁剪，完整日志请直接跑该闸）"] + lines[-MAX_OUTPUT_LINES:]
    for line in lines:
        print(f"{TAG}     {line}")


def _ensure_utf8_stdout() -> None:
    """输出被管道/文件接管时 Python 默认 cp936，会把中文写成乱码甚至抛 UnicodeEncodeError。

    钩子与 PowerShell 都按 UTF-8 读本入口的输出（ps1 已设 Console::OutputEncoding）。
    """
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except (AttributeError, OSError):
            pass


def _classify(gate: Gate, code: int) -> str:
    if code == 0:
        return "PASS"
    if code in gate.blocking_codes:
        return "FAIL"
    if code in gate.warn_codes:
        return "WARN"
    return "FAIL" if code not in (0,) else "PASS"


def _run_one(gate: Gate, root: Path, mode: str, files: Sequence[str], present: Sequence[str]) -> GateResult:
    script = root / gate.script
    if not script.exists():
        return GateResult(gate.name, "SKIP", 0, 0.0, "", f"脚本不存在：{gate.script}")

    if mode == "all":
        code, output, seconds = _run_script(script, gate.all_args, root)
        status = "PASS" if code == 0 else ("FAIL" if gate.all_blocking else "WARN")
        return GateResult(gate.name, status, code, seconds, output)

    # --files 模式：diff 型闸读不到暂存区，诚实标 SKIP 而不是假绿
    if mode == "files" and gate.staged_args == ("--staged",):
        return GateResult(
            gate.name, "SKIP", 0, 0.0, "",
            "--files 模式无法提供暂存区 diff（请先 git add 后改用 --staged）",
        )

    if gate.name == "check_secrets":
        if mode == "files":
            contents = {}
            for rel in present:
                p = root / rel
                try:
                    contents[rel] = p.read_bytes()
                except OSError:
                    continue
            tmp, _n = _mirror_secret_scan(root, contents, "工作区文件")
        else:
            contents = _index_blobs(root, present)
            tmp, _n = _mirror_secret_scan(root, contents, "暂存索引")
        try:
            code, output, seconds = _run_script(tmp / "tools/check_secrets.py", (), tmp)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        return GateResult(gate.name, _classify(gate, code), code, seconds, output)

    args: list[str] = list(gate.staged_args or ())
    if gate.name == "vision_truth_audit" and mode == "files":
        existing = [rel for rel in present if (root / rel).exists()]
        if not existing:
            return GateResult(gate.name, "SKIP", 0, 0.0, "", "没有可扫描的现存文件")
        args += ["--paths", *existing]
    code, output, seconds = _run_script(script, args, root)
    return GateResult(gate.name, _classify(gate, code), code, seconds, output)


# ── 绕过留痕 ────────────────────────────────────────────────────────────────


def _who() -> str:
    name = email = ""
    p = _git(["config", "--get", "user.name"], ROOT)
    if p.returncode == 0:
        name = p.stdout.strip()
    p = _git(["config", "--get", "user.email"], ROOT)
    if p.returncode == 0:
        email = p.stdout.strip()
    try:
        os_user = getpass.getuser()
    except Exception:
        os_user = "?"
    who = f"{name} <{email}>" if email else name
    return f"{who} | os:{os_user}@{socket.gethostname()}" if who else f"os:{os_user}@{socket.gethostname()}"


class UsageError(Exception):
    """用法/配置错误：退出码 2（与「闸判定失败」的 1 区分）。"""


def parse_bypasses(env_value: str, cli_gates: Sequence[str], cli_reason: str) -> dict[str, str]:
    """合并 env 与 CLI 的绕过声明；任何一条缺理由都按用法错误退出。"""
    out: dict[str, str] = {}
    for part in (env_value or "").split(";"):
        part = part.strip()
        if not part:
            continue
        if "=" not in part:
            raise UsageError(f"{TAG} LOY_GATE_ALLOW 格式错误（应为 闸名=理由）：{part!r}")
        name, reason = part.split("=", 1)
        name, reason = name.strip(), reason.strip()
        if not reason:
            raise UsageError(f"{TAG} 绕过必须写理由：{name}")
        out[name] = reason
    for name in cli_gates:
        reason = (cli_reason or "").strip()
        if not reason:
            raise UsageError(
                f"{TAG} --allow {name} 必须同时给 --reason（绕过必须留痕，禁止无声放行）"
            )
        out[name.strip()] = reason
    unknown = [n for n in out if n not in GATES_BY_NAME]
    if unknown:
        raise UsageError(f"{TAG} 未知闸名：{', '.join(unknown)}（可用：{', '.join(GATES_BY_NAME)}）")
    return out


def record_bypass(gate: Gate, reason: str, files: Sequence[str], source: str) -> Path:
    rec = {
        "ts": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "gate": gate.name,
        "reason": reason,
        "who": _who(),
        "cwd": str(ROOT),
        "source": source,
        "file_count": len(files),
        "files": list(files[:20]),
    }
    BYPASS_LOG.parent.mkdir(parents=True, exist_ok=True)
    with BYPASS_LOG.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    return BYPASS_LOG


# ── CLI ─────────────────────────────────────────────────────────────────────


def _print_gate_table() -> None:
    print(f"{TAG} 已注册 {len(GATES)} 个阻断闸（判定逻辑在各脚本内，本入口只负责调度）：")
    for g in GATES:
        codes = "/".join(str(c) for c in (0, *g.blocking_codes))
        print(f"  - {g.name:<30} {g.title}")
        print(f"      脚本：{g.script}")
        print(f"      退出码：{codes}（阻断码 {g.blocking_codes}；告警码 {g.warn_codes or '无'}）")
        if not g.all_blocking:
            print("      全量体检：只报告存量（不阻断）")
    print(f"{TAG} 提交路径：python -I tools/guards/run_gates.py --staged")
    print(f"{TAG} 单个闸：  python -I tools/guards/run_gates.py --gate <名字> --staged")
    print(f"{TAG} 绕过：    LOY_GATE_ALLOW=\"<闸名>=<理由>\" git commit ...（痕迹：{BYPASS_LOG.relative_to(ROOT)}）")


def _hooks_path(root: Path) -> str:
    p = _git(["config", "--get", "core.hooksPath"], root)
    return p.stdout.strip() if p.returncode == 0 else ""


def _install_hooks(root: Path, force: bool) -> int:
    hook = root / HOOKS_DIR_NAME / "pre-commit"
    if not hook.exists():
        print(f"{TAG} 找不到 {HOOKS_DIR_NAME}/pre-commit（版本库内钩子应当被跟踪）", file=sys.stderr)
        return 2
    current = _hooks_path(root)
    if current and current != HOOKS_DIR_NAME:
        if not force:
            print(
                f"{TAG} core.hooksPath 已指向其他目录（{current}），拒绝覆盖。\n"
                f"      确认要改用 {HOOKS_DIR_NAME} 请加 --force。",
                file=sys.stderr,
            )
            return 2
    if current != HOOKS_DIR_NAME:
        p = _git(["config", "core.hooksPath", HOOKS_DIR_NAME], root)
        if p.returncode != 0:
            print(f"{TAG} 设置 core.hooksPath 失败：{p.stderr.strip()}", file=sys.stderr)
            return 2
        print(f"{TAG} 已安装：core.hooksPath = {HOOKS_DIR_NAME}（每次 commit 自动跑阻断闸）")
    else:
        print(f"{TAG} 已安装：core.hooksPath = {HOOKS_DIR_NAME}")
    return 0


def _ensure_hooks(root: Path) -> int:
    hook = root / HOOKS_DIR_NAME / "pre-commit"
    if not hook.exists():
        print(f"{TAG} 版本库缺少 {HOOKS_DIR_NAME}/pre-commit（钩子脚本应被跟踪）", file=sys.stderr)
        return 2
    current = _hooks_path(root)
    if current == HOOKS_DIR_NAME:
        return 0
    if not current:
        return _install_hooks(root, force=False)
    print(
        f"{TAG} core.hooksPath={current}，本仓库的阻断钩子未生效。\n"
        f"      处置：python -I tools/guards/run_gates.py --install-hooks --force",
        file=sys.stderr,
    )
    return 2


def _gather_files(args, root: Path) -> tuple[str, list[str], list[str]]:
    if args.all:
        return "all", [], []
    if args.files:
        files = [_posix(f) for f in args.files]
        present = [f for f in files if (root / f).exists()]
        return "files", files, present
    files = staged_files(root)
    present = staged_present_files(root)
    return "staged", files, present


def main(argv: list[str] | None = None) -> int:
    _ensure_utf8_stdout()
    ap = argparse.ArgumentParser(
        description="阻断闸统一入口（RM-ARCH-011）：按改动选闸、单独可跑、绕过留痕",
    )
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--staged", action="store_true", help="按暂存区改动选闸（提交路径，默认）")
    mode.add_argument("--files", nargs="+", metavar="PATH", help="按给定文件选闸（手动诊断）")
    mode.add_argument("--all", action="store_true", help="全部闸全仓扫描（人手/CI）")
    mode.add_argument("--list", action="store_true", help="列出闸与触发规则")
    mode.add_argument("--self-test", action="store_true", help="负例自测（临时仓库跑真实提交）")
    mode.add_argument("--install-hooks", action="store_true", help="安装 core.hooksPath=.githooks")
    mode.add_argument("--ensure-hooks", action="store_true", help="校验钩子已安装（未安装则尝试安装）")
    ap.add_argument("--check-hooks", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--gate", action="append", default=[], metavar="NAME", help="只跑指定闸（可重复）")
    ap.add_argument("--allow", action="append", default=[], metavar="NAME", help="绕过指定闸（必须配 --reason）")
    ap.add_argument("--reason", default="", help="绕过理由（与 --allow 配对；会写入痕迹日志）")
    ap.add_argument("--hook", action="store_true", help="由 git hook 调用（影响失败提示文案）")
    ap.add_argument("--force", action="store_true", help="--install-hooks 时覆盖已有 core.hooksPath")
    args = ap.parse_args(argv)

    if args.list:
        _print_gate_table()
        return 0
    if args.self_test:
        return self_test()
    if args.install_hooks:
        return _install_hooks(ROOT, force=args.force)
    if args.ensure_hooks or args.check_hooks:
        return _ensure_hooks(ROOT)

    if args.gate:
        unknown = [g for g in args.gate if g not in GATES_BY_NAME]
        if unknown:
            print(f"{TAG} 未知闸名：{', '.join(unknown)}", file=sys.stderr)
            return 2
        selected = [GATES_BY_NAME[g] for g in args.gate]
    else:
        selected = list(GATES)

    try:
        bypasses = parse_bypasses(os.environ.get("LOY_GATE_ALLOW", ""), args.allow, args.reason)
        mode_name, files, present = _gather_files(args, ROOT)
    except UsageError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except RuntimeError as exc:
        print(f"{TAG} {exc}", file=sys.stderr)
        return 2
    if mode_name != "all" and not files and not args.gate:
        print(f"{TAG} 暂存区无改动，跳过（0 个文件）")
        return 0

    if mode_name == "all":
        # 全量体检：不看触发，全部闸都跑（这正是它和提交路径的区别）
        print(f"{TAG} 全量体检：{len(selected)} 个闸全仓扫描")
    elif not args.gate:
        picked: list[Gate] = []
        for g in selected:
            detail = g.match(files)
            if detail:
                picked.append(g)
                print(f"{TAG} 选中 {g.name}：{detail}")
        selected = picked
        if not selected:
            print(f"{TAG} 本次改动不触发任何阻断闸（{len(files)} 个文件）")
            return 0
    else:
        print(f"{TAG} 显式指定闸：{', '.join(g.name for g in selected)}（{len(files)} 个文件）")

    results: list[GateResult] = []
    for g in selected:
        if g.name in bypasses:
            reason = bypasses[g.name]
            src = "env:LOY_GATE_ALLOW" if any(
                part.strip().startswith(g.name + "=") for part in os.environ.get("LOY_GATE_ALLOW", "").split(";")
            ) else "cli:--allow"
            log = record_bypass(g, reason, files, src)
            print(f"{TAG} BYPASS {g.name} —— {reason}")
            print(f"{TAG}    痕迹已写入 {log}（{_who()}）")
            results.append(GateResult(g.name, "BYPASS", 0, 0.0, "", bypass_reason=reason))
            continue
        print(f"{TAG} 运行 {g.name}（{g.title}）…")
        r = _run_one(g, ROOT, mode_name, files, present)
        results.append(r)
        print(f"{TAG} {r.status:<6} {g.name}（{r.seconds:.1f}s）{('：' + r.detail) if r.detail else ''}")
        if r.output:
            _emit(r.output)

    failed = [r for r in results if r.status == "FAIL"]
    warn = [r for r in results if r.status == "WARN"]
    skipped = [r for r in results if r.status == "SKIP"]
    bypassed = [r for r in results if r.status == "BYPASS"]
    print(
        f"{TAG} 结果：{len(results) - len(failed) - len(warn) - len(skipped) - len(bypassed)} 通过 / "
        f"{len(failed)} 失败 / {len(warn)} 告警 / {len(skipped)} 跳过 / {len(bypassed)} 绕过"
    )
    if failed:
        names = ", ".join(r.gate for r in failed)
        print(f"{TAG} 阻断：{names}")
        if args.hook:
            print(f"{TAG} 修好再提交；确需绕过（会写入 {BYPASS_LOG.relative_to(ROOT)}）：")
            print(f'{TAG}   LOY_GATE_ALLOW="<闸名>=<理由>" git commit ...')
        return 1
    return 0


# ── 负例自测（临时仓库，跑真实 git commit） ─────────────────────────────────


def _self_test_copy_repo(dest: Path) -> None:
    """把「入口 + 各闸 + 凭据扫描器 + 钩子」复制进临时仓库（模拟一次真实 clone）。"""
    (dest / "tools/guards").mkdir(parents=True, exist_ok=True)
    (dest / ".githooks").mkdir(parents=True, exist_ok=True)
    for item in GUARDS_DIR.iterdir():
        if item.is_file() and item.suffix in (".py", ".json") and not item.name.startswith("bypass_log"):
            shutil.copy2(item, dest / "tools/guards" / item.name)
    shutil.copy2(ROOT / "tools/check_secrets.py", dest / "tools/check_secrets.py")
    allow = ROOT / "tools/secrets_allowlist.txt"
    if allow.exists():
        shutil.copy2(allow, dest / "tools/secrets_allowlist.txt")
    shutil.copy2(ROOT / ".githooks/pre-commit", dest / ".githooks/pre-commit")
    shutil.copy2(ROOT / "tools/guards/arch_dep_gate_baseline.json", dest / "tools/guards/arch_dep_gate_baseline.json")


def _refresh_fixture_baseline(root: Path) -> None:
    """fixture 没有 core/ 时生成空基线（否则会沿用真仓库的基线 ⇒ 假红）。"""
    arch = _load_module(root / "tools/guards/arch_dep_gate.py", "loy_arch_fixture")
    rc, lines = arch.write_baseline(root, root / "tools/guards/arch_dep_gate_baseline.json")
    if rc != 0:
        raise RuntimeError(f"fixture 基线生成失败：{lines}")


def _git_ok(args: Sequence[str], cwd: Path) -> None:
    p = _git(args, cwd)
    if p.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} 失败：{p.stderr.strip()}")


def _mk_fixture_repo(tmp: Path) -> Path:
    root = tmp / "repo"
    root.mkdir(parents=True, exist_ok=True)
    _self_test_copy_repo(root)
    _git_ok(["init", "-q"], root)
    _git_ok(["config", "user.name", "gate-selftest"], root)
    _git_ok(["config", "user.email", "gate-selftest@example.invalid"], root)
    _git_ok(["config", "commit.gpgsign", "false"], root)
    _git_ok(["config", "core.hooksPath", HOOKS_DIR_NAME], root)
    _refresh_fixture_baseline(root)
    # fixture 的骨架基线用 --no-verify 落库：用例只测「本次追加的文件」，
    # 不让脚手架文件（扫描器自身/闸脚本）反复参与每个用例的判定。
    _git_ok(["add", "-A"], root)
    _git_ok(["commit", "--no-verify", "-q", "-m", "fixture baseline"], root)
    return root


def _commit(root: Path, msg: str, env_extra: dict[str, str] | None = None):
    env = _child_env()
    env["LOY_PYTHON"] = sys.executable
    env.pop("LOY_GATE_ALLOW", None)
    if env_extra:
        env.update(env_extra)
    t0 = time.perf_counter()
    p = subprocess.run(
        ["git", "commit", "-q", "-m", msg],
        cwd=str(root),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        check=False,
    )
    return p, time.perf_counter() - t0


def self_test() -> int:
    """负例自测：夹带假凭据 / 依赖逃逸 / 视觉写链的**真实提交**必须被拦。

    凭据值全部**运行期拼装**（本文件不落真字面量，也不落「像口令」的样例）。
    """
    passed = failed = 0
    failures: list[str] = []

    def report(name: str, ok: bool, detail: str = "") -> None:
        nonlocal passed, failed
        if ok:
            passed += 1
            print(f"{TAG} [self-test] PASS {name}")
        else:
            failed += 1
            failures.append(name)
            print(f"{TAG} [self-test] FAIL {name} {detail}")

    tmp_root = Path(tempfile.mkdtemp(prefix="run_gates_st_"))
    try:
        # T0：各闸自身自测（闸内规则的正确性由各自脚本负责）
        t0_cases = (
            ("check_secrets", ROOT / "tools/check_secrets.py", ("--self-test",)),
            ("arch_dep_gate", GUARDS_DIR / "arch_dep_gate.py", ("--self-test",)),
            ("vision_write_guard", GUARDS_DIR / "vision_write_guard.py", ("--self-test",)),
            ("vision_truth_audit", GUARDS_DIR / "vision_truth_audit.py", ("--self-test",)),
            ("android_ui_lint", GUARDS_DIR / "android_ui_lint.py", ("--self-test",)),
            (
                "presentation_derivation_guard",
                GUARDS_DIR / "presentation_derivation_guard_selftest.py",
                (),
            ),
            ("build_path_guard", GUARDS_DIR / "build_path_guard_selftest.py", ()),
        )
        for name, script, args in t0_cases:
            # build_path_guard 自测会走「绕过开关」分支；把痕迹导向临时文件，别污染真仓库日志
            extra = {"LOY_BYPASS_LOG": str(tmp_root / "t0_bypass_log.jsonl")}
            code, output, _ = _run_script(script, args, ROOT, extra)
            report(f"T0 {name} --self-test", code == 0, f"rc={code}\n{output[-400:]}")

        # T1 负例：夹带假凭据的提交必须被拦（凭据名/值运行期拼装）
        fx = _mk_fixture_repo(tmp_root / "t1")
        cred_name = "API_" + "TOKEN"
        cred_value = "Qz" + "7xK9mP2vLd8"
        (fx / "deploy").mkdir(parents=True, exist_ok=True)
        (fx / "deploy" / "leak.py").write_text(
            f'{cred_name} = "{cred_value}"\n', encoding="utf-8"
        )
        _git_ok(["add", "-A"], fx)
        p, secs = _commit(fx, "t1 leak")
        report(
            "T1 假凭据提交被 hook 拦截",
            p.returncode != 0 and "check_secrets" in (p.stdout + p.stderr),
            f"rc={p.returncode} {secs:.1f}s\n{(p.stdout + p.stderr)[-500:]}",
        )

        # T2 负例：依赖逃逸（core crate 反向依赖 ffi）必须被拦
        fx = _mk_fixture_repo(tmp_root / "t2")
        arch_mod = _load_module(GUARDS_DIR / "arch_dep_gate.py", "loy_arch_st")
        arch_mod.build_fixture(fx)
        arch_mod.write_baseline(fx, fx / "tools/guards/arch_dep_gate_baseline.json")
        (fx / "core/leaky/src").mkdir(parents=True, exist_ok=True)
        (fx / "core/leaky/Cargo.toml").write_text(
            '[package]\nname = "leaky"\nversion = "0.1.0"\nedition = "2021"\n\n'
            '[dependencies]\nffi = { path = "../ffi" }\n',
            encoding="utf-8",
        )
        (fx / "core/leaky/src/lib.rs").write_text("pub fn leak() {}\n", encoding="utf-8")
        _git_ok(["add", "-A"], fx)
        p, secs = _commit(fx, "t2 dep escape")
        report(
            "T2 依赖逃逸提交被 hook 拦截",
            p.returncode != 0 and "arch_dep_gate" in (p.stdout + p.stderr),
            f"rc={p.returncode} {secs:.1f}s\n{(p.stdout + p.stderr)[-600:]}",
        )

        # T3 负例：视觉写链（写入口 + 视觉来源同现）必须被拦
        fx = _mk_fixture_repo(tmp_root / "t3")
        bad = fx / "desktop/web/packages/web-app/src/lib/bad.ts"
        bad.parent.mkdir(parents=True, exist_ok=True)
        # 写入口 + 视觉来源标识同一行（用注释避免本仓库自己的闸扫到本文件）
        bad.write_text(
            "// fixture: 视觉写链负例\n"
            "const ocrName = readName();\n"
            "upsertSidePet(row, ocrName);\n",
            encoding="utf-8",
        )
        _git_ok(["add", "-A"], fx)
        p, secs = _commit(fx, "t3 vision write")
        report(
            "T3 视觉写链提交被 hook 拦截",
            p.returncode != 0 and "vision_write_guard" in (p.stdout + p.stderr),
            f"rc={p.returncode} {secs:.1f}s\n{(p.stdout + p.stderr)[-600:]}",
        )

        # T4 正例：干净提交必须放行（防止闸把一切提交都拦死）
        fx = _mk_fixture_repo(tmp_root / "t4")
        (fx / "docs").mkdir(parents=True, exist_ok=True)
        (fx / "docs" / "note.md").write_text("clean\n", encoding="utf-8")
        _git_ok(["add", "-A"], fx)
        p, secs = _commit(fx, "t4 clean")
        report(
            "T4 干净提交放行",
            p.returncode == 0,
            f"rc={p.returncode} {secs:.1f}s\n{(p.stdout + p.stderr)[-500:]}",
        )

        # T5 绕过留痕：显式理由的绕过放行并写痕迹（谁/何时/理由/闸名）
        fx = _mk_fixture_repo(tmp_root / "t5")
        (fx / "deploy").mkdir(parents=True, exist_ok=True)
        (fx / "deploy" / "leak.py").write_text(
            f'{cred_name} = "{cred_value}"\n', encoding="utf-8"
        )
        _git_ok(["add", "-A"], fx)
        p, secs = _commit(
            fx,
            "t5 bypass",
            {"LOY_GATE_ALLOW": "check_secrets=自测：验证绕过留痕"},
        )
        log = fx / "tools/guards/bypass_log.jsonl"
        rec_ok = False
        if log.exists():
            try:
                rec = json.loads(log.read_text(encoding="utf-8").splitlines()[-1])
                rec_ok = (
                    rec.get("gate") == "check_secrets"
                    and rec.get("reason") == "自测：验证绕过留痕"
                    and bool(rec.get("ts"))
                    and bool(rec.get("who"))
                )
            except (ValueError, IndexError):
                rec_ok = False
        report(
            "T5 绕过放行且留下痕迹（谁/何时/理由/闸）",
            p.returncode == 0 and rec_ok,
            f"rc={p.returncode} rec_ok={rec_ok} {secs:.1f}s\n{(p.stdout + p.stderr)[-400:]}",
        )

        # T6 配置错误：绕过不写理由必须拒绝（退出码 2）
        fx = _mk_fixture_repo(tmp_root / "t6")
        (fx / "deploy").mkdir(parents=True, exist_ok=True)
        (fx / "deploy" / "leak.py").write_text(
            f'{cred_name} = "{cred_value}"\n', encoding="utf-8"
        )
        _git_ok(["add", "-A"], fx)
        # 直接调入口，验证「无理由绕过」被拒（不要真的提交）
        env = _child_env()
        env["LOY_PYTHON"] = sys.executable
        q = subprocess.run(
            [
                sys.executable,
                "-I",
                "-X",
                "utf8",
                str(fx / "tools/guards/run_gates.py"),
                "--staged",
                "--allow",
                "check_secrets",
            ],
            cwd=str(fx),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
            check=False,
        )
        report(
            "T6 无理由绕过被拒（退出码 2）",
            q.returncode == 2,
            f"rc={q.returncode}\n{(q.stdout + q.stderr)[-300:]}",
        )

        # T7 出包闸（build_path_guard）三态：拦 / 放 / 绕过必留痕
        fx = _mk_fixture_repo(tmp_root / "t7")
        guard = fx / "tools/guards/build_path_guard.py"
        block_cmd = "CARGO_TARGET_DIR=./out cargo build --release"
        payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": block_cmd}})
        base_env = _child_env()
        base_env["ZCODE_PROJECT_DIR"] = str(fx)
        base_env.pop("LOY_ALLOW_ADHOC_BUILD", None)
        base_env["LOY_BYPASS_LOG"] = str(tmp_root / "t7_bypass.jsonl")

        def _guard_run(extra: dict[str, str] | None = None):
            env = dict(base_env)
            if extra:
                env.update(extra)
            return subprocess.run(
                [sys.executable, "-I", "-X", "utf8", str(guard)],
                input=payload,
                cwd=str(fx),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=env,
                check=False,
            )

        denied = _guard_run()
        allowed = _guard_run(
            {
                "LOY_ALLOW_ADHOC_BUILD": "1",
                "LOY_ALLOW_ADHOC_BUILD_REASON": "自测：出包闸绕过留痕",
            }
        )
        t7_log = Path(base_env["LOY_BYPASS_LOG"])
        t7_ok = False
        if t7_log.exists():
            try:
                rec = json.loads(t7_log.read_text(encoding="utf-8").splitlines()[-1])
                t7_ok = (
                    rec.get("gate") == "build_path_guard"
                    and rec.get("reason") == "自测：出包闸绕过留痕"
                    and rec.get("rule") == "custom-cargo-target"
                    and bool(rec.get("ts"))
                    and bool(rec.get("who"))
                )
            except (ValueError, IndexError):
                t7_ok = False
        report(
            "T7 出包闸绕过留痕（拦 / 放 / 痕迹三态）",
            denied.returncode == 2 and allowed.returncode == 0 and t7_ok,
            f"deny={denied.returncode} allow={allowed.returncode} trace={t7_ok}",
        )
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)

    print(f"{TAG} [self-test] {passed} pass / {failed} fail（负例：T1/T2/T3/T6/T7；正例：T4；留痕：T5/T7）")
    if failures:
        print(f"{TAG} [self-test] 未通过：{', '.join(failures)}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
