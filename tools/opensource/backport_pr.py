#!/usr/bin/env python3
"""公开仓 PR 回灌器（2026-11-30，细粒度入库流的公开→私有方向；2026-12-07 改为按增量落地）。

一句话：公开仓（TangXuhe219/loy-showdown）某个**已合入** PR 的改动，按「只回放本 PR
的增量」回灌到私有仓——私有侧自己的差异（导出洗词、私有独有改动）原样保留；带
PROTECT 拦截 / 禁词闸 / 干净工作区保护，可 dry-run，可自测。

为什么存在（docs/BRANCHING.md §6 细粒度入库与协作流）：
- 细粒度入库流 = 代码先落公开仓 PR（合入即入库交付，不攒发版批）；
- 迁移期（→ 2026-12-06 或 build --source public 落地）私有仓仍持有 L1 副本，
  公开 PR 合入后**不回灌**，下次 sync_public.py（删除传播）就会把 PR 内容抹掉；
- 迁移完成后（公开仓即 trunk、构建 --source public）本脚本退役。

用法（私有仓根）：
    python -I tools/opensource/backport_pr.py --pr 42 --dry-run   # 只看计划，不改东西
    python -I tools/opensource/backport_pr.py --pr 42             # 落地 + 提交 + 留痕
    python -I tools/opensource/backport_pr.py --selftest          # 临时仓自测，不碰本仓

为什么按增量而不是整文件覆盖（2026-12-07 用户裁定）：
- 公开仓导出时对同步域做了洗词，公开 master 与私有 master 的同名文件之间存在措辞差异
  （注释、locale 用户可见文案等）。原先整文件 `git checkout <合并提交> -- <路径>` 会把
  私有措辞悄悄换掉，已发生两次。
- 现在的口径：回灌 = 把「本 PR 自己的改动」叠加到私有仓现状上，不是「私有向公开看齐」。

当前实际实现效果（逐条）：
1. 取 PR 元数据（gh pr view）：只接受 state=MERGED；同时取 PR 分支末次提交与 GitHub 报告的
   改动文件条目数。改动文件清单走 REST 分页取全（`gh api repos/<仓>/pulls/<N>/files
   --paginate`）——`gh pr view --json files` 最多只给 100 个文件，超出部分会被静默截断，
   不能用；条目数与 GitHub 报告的总数对不上（或取不到总数）⇒ 中止。改名在清单里是**一条**
   条目（新名 + 旧名），这里把旧名也列进来，旧名那一侧按「PR 删除了它」回放。
   PR 的提交清单同样走 REST 分页取全并与条目数核对——它用来判断基线有没有落在 PR 自己的
   提交上（第 4 条），取不全或取不到 ⇒ 中止。
2. 把合并提交与 PR 末次提交 fetch 到本地（remote 名 _public_pr，不存在自动 add）。
3. 文件过滤（同步域 = sync_public.CODE_DIRS + ROOT_FILES，同一清单）：
   - 域外文件（docs/、.github/ 等公开仓自维护域）：列出并跳过；
   - 命中 PROTECT ⇒ 中止：公开面是 Stub / 公开专属副本，L2 接口变更须人工协调
     （OWNERSHIP §4.2 契约先行）；
   - 命中 STRIP ⇒ 中止：私有专属域不该有公开 PR。
4. 定基线：基线 = PR 末次提交 与 合并提交父提交 的最近公共祖先（PR 分支分叉时的公开
   master；分支后来合并 / 变基过 master 的，取它吸收进来的最新 master 状态）。
   「PR 的增量」= 基线 → PR 末次提交 的逐文件差异，不夹带合并前 master 上别的 PR 的改动
   （那些随各自的 PR 回灌）。GitHub 生成了独立合并提交的三种合并方式（merge / squash /
   rebase）下都成立。基线一旦落在 PR 自己的提交上就会塌缩、丢掉 PR 的增量 ⇒ **直接中止，
   不猜**（算出基线后对照 GitHub 的 PR 提交清单核对）。会落到这步的都不是合并按钮生成的：
   快进合入（合并提交就是 PR 末次提交）；手工合并后直接推上 master——包括把 master 合进
   PR 分支再推上去，或 master 先直接收下 PR 的早期提交、再补一个合并提交。
   落地前做**增量自洽校验**：把这段增量叠加到**合并前的 master** 上，结果必须正好等于
   合并提交里的内容；对不上 ⇒ 该文件判无法自动落地。合并前的 master 这样定位：merge /
   squash 合并就是合并提交的父提交；rebase 合并时合并提交是 PR 自己被改写后的末次提交，
   沿父链跳过所有「补丁与 PR 某个提交相同」的提交，第一个对不上的才是。双方删了同一个
   文件、或两边改成了相同内容，视为自洽。
5. 禁词闸：改动文件在 PR 里的内容含 BAN / INFRA（参考口径/来源核对/基建 IP 等）⇒ 中止，
   先在公开仓侧处理（与 sync 导出闸同词典，SKIP_SCRUB_FILES 同豁免）。
6. 干净检查：目标文件在私有工作区有未提交改动（含未跟踪的文件 / 非空目录）⇒ 中止（--force
   跳过，慎用——`git checkout` 落地新文件时会直接冲掉挡路的未跟踪文件与目录，不会自己失败）。
   未跟踪的空目录 git 看不见、拦不住，但它没有数据，被替换也无损失。
7. 逐文件定落地方式（只读）。路径必须在仓库目录内；三路（私有仓 / 公开基线 / PR）在这个
   路径上凡存在的都必须是文件——是目录或子模块 ⇒ 判无法自动落地，不把目录列表当成文件内容。
   新文件的上级路径上有一个普通文件挡着 ⇒ 同样判无法自动落地（`git checkout` 会把它直接
   冲掉换成目录，连未跟踪的文件也不放过）。
   先全部算完；任何一个文件无法自动落地 ⇒ 整体中止、一个文件都不写：
   - PR 删掉的文件而私有仓本来就没有 ⇒ 保持不动（主流程里直接不计入）；
   - 私有仓没有这个文件，或私有仓内容 == 公开基线 ⇒ 取 PR 版；
   - 私有仓内容 == PR 版 ⇒ 保持不动；
   - 私有仓内容与公开基线不同 ⇒ 三方合并（私有仓现状 + PR 增量）：逐行自动合并，
     PR 没碰到的私有措辞原样保留；合并结果与私有仓现状相同也算保持不动；
   - 无法自动落地：PR 新增的文件在私有仓已存在且内容不同 / 三方合并有冲突 /
     两侧都有改动的二进制文件 / PR 删除的文件在私有仓有差异 / 增量自洽校验对不上。
     已回灌过、但同一处后来又被别的 PR 改过的 PR 重跑也会报冲突（属于已回灌，不用处理）；
   - PR 删掉的文件且私有仓与基线一致 ⇒ git rm。
   写入阶段中途出错 ⇒ 把碰过的文件全部还原到 HEAD 再退出，不留写了一半的状态。
8. 提交：单条 `backport: <PR标题> (TangXuhe219/loy-showdown#N)`，只含本 PR 文件
   （带 pathspec 且按字面匹配文件名——文件名里的 * ? [ 不当通配符；不用 git add -A），
   正文逐类列出落地方式；经 .githooks 闸；l1_owner_guard 对 L1 路径的拦截由本脚本置
   LOY_ALLOW_PRIVATE_L1="backport PR#N" 留痕。
9. 收尾按改动路径给验证命令建议；不自动跑测试（跑什么由调用方决定，见 BRANCHING.md §6.1）。

退出码：0 成功；1 业务失败（PR 未合入 / 命中拦截 / 工作区脏 / 无法自动落地）；2 用法或环境错误。

自测（--selftest）：在系统临时目录建一次性 git 仓，覆盖第 4 条与第 7 条的主要情形（增量校验的
「两侧二进制改动」分支没有单独用例），并验证「有无法落地的文件时一个文件都不写」「写入中途
出错时已处理的文件被还原、只清本次建出来的空目录」「不夹带别的 PR 的改动」「rebase 合并下
合并前 master 定位正确」「基线落在 PR 自己提交上的三种形态（快进 / 反向合并 / master 先收下早期
提交）被拒绝」「文件名含 [ 时只动字面那一个文件」「落地并提交后
重跑全部为保持不动」；0 = 全部符合预期。
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

# 常量单源：PROTECT / STRIP / BAN / INFRA 与导出器 sync_public.py 共用（L1-016）。
# python -I 不把脚本目录放进 sys.path，这里显式加入（本目录受信任，防 cwd 影子模块）。
sys.path.insert(0, str(Path(__file__).resolve().parent))
import sync_public  # noqa: E402

PUBLIC_REPO = "TangXuhe219/loy-showdown"
PUBLIC_URL = f"https://github.com/{PUBLIC_REPO}.git"
REMOTE = "_public_pr"
PR_FIELDS = "state,mergeCommit,headRefOid,title,url,changedFiles,commits"

# 单个文件的落地方式
TAKE = "take"                # 取 PR 版
KEEP = "keep"                # 保持不动
MERGE = "merge"              # 三方合并（只带 PR 增量）
RM = "rm"                    # PR 已删除
CONFLICT = "conflict"        # 无法自动落地（合并有冲突 / 两侧各建各的 / 删除有差异）
UNSUPPORTED = "unsupported"  # 无法自动落地（无法逐行合并，如二进制）
BLOCKING = (CONFLICT, UNSUPPORTED)
ACTION_LABEL = {
    TAKE: "取 PR 版",
    KEEP: "保持不动",
    MERGE: "三方合并（只带 PR 增量，私有侧差异保留）",
    RM: "PR 已删除",
    CONFLICT: "无法自动落地",
    UNSUPPORTED: "无法自动落地",
}


def run_git(*argv: str) -> subprocess.CompletedProcess:
    """在私有仓根执行 git：参数列表、不经 shell（路径类参数由调用方放在 `--` 之后）。"""
    return subprocess.run(["git", *argv], cwd=REPO_ROOT, capture_output=True, shell=False)


def run_git_at(repo: Path, *argv: str) -> subprocess.CompletedProcess:
    """同 run_git，在指定仓库目录执行（自测的临时仓用）。"""
    return subprocess.run(["git", *argv], cwd=str(repo), capture_output=True, shell=False)


def die(msg: str, code: int = 1) -> "None":
    print(f"[fail] {msg}", file=sys.stderr)
    raise SystemExit(code)


def ensure_remote() -> None:
    if run_git("remote", "get-url", REMOTE).returncode != 0:
        run_git("remote", "add", REMOTE, PUBLIC_URL).check_returncode()


def in_l1_domain(path: str) -> bool:
    for d in sync_public.CODE_DIRS:
        if path == d or path.startswith(d + "/"):
            return True
    return path in sync_public.ROOT_FILES


def lit(path: str) -> str:
    """作为 git pathspec 使用的路径：按字面匹配，文件名里的 * ? [ 不当通配符。"""
    return ":(literal)" + path


def object_type(repo: Path, rev: str, path: str) -> str | None:
    """某个提交里这个路径上的对象类型（blob = 文件 / tree = 目录 / commit = 子模块）；
    不存在返回 None。"""
    if not rev:
        return None  # 空的 rev 会被 git 当成「暂存区里的这个路径」，不能让它比错对象
    r = run_git_at(repo, "cat-file", "-t", f"{rev}:{path}")
    return r.stdout.decode("ascii", "replace").strip() if r.returncode == 0 else None


def exists_at(oid: str, path: str) -> bool:
    """合并提交里这个路径上是一个文件（目录 / 子模块不算）。"""
    return object_type(REPO_ROOT, oid, path) == "blob"


# ── 落地：按增量 ──


def blob(repo: Path, rev: str, path: str) -> bytes | None:
    """某个提交里的文件内容（仓库内存储的字节）；该提交没有这个文件返回 None。
    这个路径上是目录 / 子模块时抛 ValueError——不把目录列表当成文件内容。"""
    if not rev:
        raise ValueError("blob() 的 rev 不能为空")  # 同上：空 rev 会静默读到暂存区
    r = run_git_at(repo, "cat-file", "blob", f"{rev}:{path}")
    if r.returncode == 0:
        return r.stdout
    kind = object_type(repo, rev, path)
    if kind is not None:
        raise ValueError(f"{rev[:9]}:{path} 是{kind}，不是文件")
    return None


def three_way(ours: bytes, base: bytes, theirs: bytes) -> tuple[bytes, int]:
    """git merge-file 逐行三方合并。返回 (合并结果, 冲突块数)；无法逐行合并（如二进制）
    时冲突块数为 -1、合并结果为空。"""
    with tempfile.TemporaryDirectory() as d:
        o, b, t = Path(d) / "ours", Path(d) / "base", Path(d) / "theirs"
        o.write_bytes(ours)
        b.write_bytes(base)
        t.write_bytes(theirs)
        r = subprocess.run(
            ["git", "merge-file", "-p", str(o), str(b), str(t)],
            cwd=d, capture_output=True, shell=False,
        )
    # 退出码 = 冲突块数（上限 127）；255 / 负值 = 出错（如二进制）。
    if r.returncode < 0 or r.returncode > 127:
        return b"", -1
    return r.stdout, r.returncode


@dataclass
class Landing:
    path: str
    action: str
    detail: str = ""
    content: bytes = b""  # 仅 MERGE：合并结果


def _diff_lines(a: bytes, b: bytes) -> int:
    """按行逐位比较的不同行数（含长度差）；只用于给人看的说明。"""
    la, lb = a.split(b"\n"), b.split(b"\n")
    return sum(x != y for x, y in zip(la, lb)) + abs(len(la) - len(lb))


@dataclass
class PrRefs:
    """定位一个已合入 PR 的四个提交。"""

    merged: str  # 合并提交（公开 master 上）
    head: str    # PR 分支末次提交（「PR 版」取自它）
    base: str    # 公开基线 = merge-base(head, merged^)
    master: str  # 合并前的 master（定位规则见 master_before）


def _patch_ids(repo: Path, *rev_args: str) -> set[str]:
    """`git log --no-merges <rev_args…>` 选中的每个提交的稳定 patch-id（逐提交补丁喂给
    `git patch-id`；只喂提交号它是不认的）。"""
    r = run_git_at(repo, "log", "--no-merges", "-p", "--no-color", *rev_args)
    r.check_returncode()
    if b"diff --git " not in r.stdout:
        return set()
    p = subprocess.run(
        ["git", "patch-id", "--stable"],
        cwd=str(repo), input=r.stdout, capture_output=True, shell=False,
    )
    # 每行输出：<patch-id> <提交>
    return {line.split()[0] for line in p.stdout.decode("ascii", "replace").splitlines() if line.strip()}


def _first_parent(repo: Path, rev: str) -> str | None:
    """提交的第一个父提交；根提交返回 None。"""
    r = run_git_at(repo, "rev-list", "--parents", "-n", "1", rev)
    r.check_returncode()
    parts = r.stdout.split()
    return parts[1].decode("ascii") if len(parts) >= 2 else None


def master_before(repo: Path, refs: PrRefs) -> str:
    """合并前的 master 提交。merge / squash 合并 = 合并提交的父提交；rebase 合并时合并提交是
    PR 自己被改写后的末次提交，父链上先是 PR 的其余提交——跳过所有「补丁与 PR 某个提交
    相同」的提交，第一个对不上的才是 master。调用前 refs.master 可以是空串。"""
    pr_ids = _patch_ids(repo, f"{refs.base}..{refs.head}")
    cur = _first_parent(repo, refs.merged)
    if cur is None:
        die(f"合并提交 {refs.merged[:9]} 没有父提交，无法定位合并前的 master")
    while cur != refs.base and _patch_ids(repo, "--no-walk=unsorted", cur) & pr_ids:
        nxt = _first_parent(repo, cur)
        if nxt is None:
            break
        cur = nxt
    return cur


def check_increment(
    master: bytes | None, base: bytes | None, head: bytes | None, merged: bytes | None
) -> str:
    """增量自洽校验：把「基线 → PR 末次提交」这段增量叠加到合并前的 master 上，结果必须正好是
    合并提交里的内容。返回空串 = 自洽；否则返回对不上的说明。"""
    if head == master or master == base:
        # 两边改成了相同内容（含双方都删了这个文件），或 master 自基线以来没动过这个文件：
        # 合并提交里就该是 PR 版
        return "" if merged == head else "合并提交里的内容与 PR 末次提交对不上"
    if head is None:
        return "master 改过这个文件、PR 把它删了，合并结果不是 PR 原始增量"
    if merged is None or master is None or base is None:
        return "master 与 PR 在合并前都新增 / 改动过这个文件，无法核对增量"
    got, conflicts = three_way(master, base, head)
    if conflicts != 0:
        return "master 与 PR 改到了同一处，合并提交里的内容不是机械合并的结果"
    return "" if got == merged else "「master + PR 增量」与合并提交里的内容对不上"


def _blocking_ancestor(repo: Path, p: str) -> str | None:
    """新文件的上级路径上有一个普通文件挡着时返回它的路径——`git checkout` 会直接把它冲掉
    换成目录（连未跟踪的文件也不放过），所以落地前就得拦下。"""
    anc = (repo / p).parent
    while anc != repo and not anc.exists():
        anc = anc.parent
    if anc != repo and not anc.is_dir():
        return anc.relative_to(repo).as_posix()
    return None


def _plan_one(repo: Path, p: str, refs: PrRefs) -> Landing:
    """一个文件的落地方式（只读）。路径越出仓库目录 ⇒ 无法落地；三路里有一路不是文件 ⇒
    抛 ValueError（由调用方记为无法落地）。"""
    if not (repo / p).resolve().is_relative_to(repo.resolve()):
        return Landing(p, UNSUPPORTED, "路径越出仓库目录")
    ours = blob(repo, "HEAD", p)
    base_b = blob(repo, refs.base, p)
    theirs = blob(repo, refs.head, p)
    why = check_increment(blob(repo, refs.master, p), base_b, theirs, blob(repo, refs.merged, p))
    if why:
        return Landing(p, CONFLICT, f"增量自洽校验未通过：{why}")
    blocker = _blocking_ancestor(repo, p) if ours is None else None
    if blocker is not None:
        return Landing(p, CONFLICT, f"上级路径 {blocker} 是一个文件，落地会把它冲掉")
    if theirs is None:
        # PR 删除了这个文件（改名时旧名那一侧也走这里）
        if ours is None:
            return Landing(p, KEEP, "私有仓本就没有这个文件")
        if ours != base_b:
            return Landing(p, CONFLICT, "PR 删除的文件在私有仓与公开基线不一致，无法判断")
        return Landing(p, RM, "私有仓与公开基线一致")
    if ours == theirs:
        return Landing(p, KEEP, "私有仓已是 PR 版")
    if ours is None:
        return Landing(p, TAKE, "PR 新增，私有仓没有")
    if base_b is None:
        return Landing(p, CONFLICT, "PR 新增的文件在私有仓已存在且内容不同")
    if ours == base_b:
        return Landing(p, TAKE, "私有仓与公开基线一致")
    merged, conflicts = three_way(ours, base_b, theirs)
    if conflicts < 0:
        return Landing(p, UNSUPPORTED, "两侧都有改动且无法逐行合并（二进制等）")
    if conflicts > 0:
        return Landing(p, CONFLICT, f"三方合并有 {conflicts} 处冲突")
    if merged == ours:
        return Landing(p, KEEP, "私有仓内容已包含 PR 的改动")
    n = _diff_lines(ours, base_b)
    return Landing(p, MERGE, f"私有侧有 {n} 行与公开基线不同，已保留；只带上 PR 增量", merged)


def plan_landing(repo: Path, paths: list[str], refs: PrRefs) -> list[Landing]:
    """逐文件定落地方式（只读，不写任何东西）。「PR 版」取自 PR 末次提交而不是合并提交——
    合并提交可能还夹带合并前 master 上别的 PR 的改动。"""
    out: list[Landing] = []
    for p in paths:
        try:
            out.append(_plan_one(repo, p, refs))
        except ValueError as e:
            out.append(Landing(p, CONFLICT, str(e)))
    return out


def _restore(repo: Path, path: str, created: list[Path]) -> None:
    """把一个路径还原到 HEAD 的状态（工作区 + 暂存区）；HEAD 里没有这个文件就删掉工作区文件。
    created = 这次写入之前还不存在、由这次写入建出来的上级目录（由深到浅）：还原时把它们清掉
    （git 不跟踪空目录）；用户原有的目录不动。"""
    if object_type(repo, "HEAD", path) is not None:
        run_git_at(repo, "checkout", "HEAD", "--", lit(path)).check_returncode()
        return
    run_git_at(repo, "reset", "-q", "--", lit(path))  # 不在暂存区时也无害
    target = repo / path
    if target.is_file():
        target.unlink()
    for d in created:
        if d.is_dir() and not any(d.iterdir()):
            d.rmdir()


def apply_landing(repo: Path, landings: list[Landing], head_oid: str) -> str:
    """按计划写工作区并暂存（不提交，提交由调用方做）。有任何一个文件无法自动落地 ⇒
    什么都不写并返回说明文字；全部成功返回空串。写入中途出错 ⇒ 把碰过的文件全部还原到
    HEAD 再返回说明文字（还原失败的文件会一并列出）。"""
    blocked = [l for l in landings if l.action in BLOCKING]
    if blocked:
        return "以下文件无法自动落地，未写入任何文件（先人工处理，再重跑）：\n" + "\n".join(
            f"  - {l.path}：{l.detail}" for l in blocked
        )
    touched: list[tuple[str, list[Path]]] = []
    try:
        for l in landings:
            if l.action not in (TAKE, MERGE, RM):
                continue
            # 记下这次写入之前还不存在的上级目录（由深到浅），回滚时只清这些
            created: list[Path] = []
            anc = (repo / l.path).parent
            while anc != repo and not anc.exists():
                created.append(anc)
                anc = anc.parent
            touched.append((l.path, created))
            if l.action == TAKE:
                run_git_at(repo, "checkout", head_oid, "--", lit(l.path)).check_returncode()
            elif l.action == MERGE:
                (repo / l.path).write_bytes(l.content)
                run_git_at(repo, "add", "--", lit(l.path)).check_returncode()
            elif run_git_at(repo, "rm", "-f", "--quiet", "--", lit(l.path)).returncode != 0:
                touched.pop()
                print(f"  [note] {l.path} 在工作区已不存在，跳过删除")
    except Exception as e:  # 回滚之后把原样错误报出去，不吞
        not_restored = []
        for p, created in touched:
            try:
                _restore(repo, p, created)
            except Exception as e2:  # 还原失败只记录，继续还原其余文件
                not_restored.append(f"{p}（{e2}）")
        msg = f"落地中途出错，已把碰过的 {len(touched)} 个文件还原到 HEAD（未提交）：{e}"
        if not_restored:
            msg += "\n以下文件没能还原，请手动检查：\n" + "\n".join(f"  - {x}" for x in not_restored)
        return msg
    return ""


def landing_summary(landings: list[Landing]) -> str:
    by: dict[str, list[str]] = {}
    for l in landings:
        by.setdefault(l.action, []).append(l.path)
    return "\n".join(
        f"  {ACTION_LABEL[a]}：{', '.join(by[a])}" for a in (TAKE, MERGE, KEEP, RM) if by.get(a)
    )


# ── 自测 ──


def selftest() -> int:
    """在系统临时目录建一次性 git 仓，验证每一种落地方式；退出码 0 = 全部符合预期。"""
    fails: list[str] = []

    def check(name: str, cond: bool, detail: str = "") -> None:
        print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else f" —— {detail}"))
        if not cond:
            fails.append(name)

    with tempfile.TemporaryDirectory() as d:
        repo = Path(d)

        def git(*argv: str) -> str:
            r = run_git_at(repo, *argv)
            if r.returncode != 0:
                raise RuntimeError(f"git {argv[0]} 失败：{r.stderr.decode('utf-8', 'replace')}")
            return r.stdout.decode("utf-8", "replace")

        def w(name: str, data: bytes) -> None:
            target = repo / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)

        def commit(msg: str) -> str:
            git("add", "-A")
            git("commit", "-q", "-m", msg)
            return git("rev-parse", "HEAD").strip()

        def staged_names() -> set[str]:
            return set(git("diff", "--cached", "--name-only").split())

        def base_of(merged: str, head: str, commits: set[str]) -> str | None:
            """merge_base 的结果；被拒绝（die 抛 SystemExit）时返回 None。"""
            with contextlib.redirect_stderr(io.StringIO()):  # 拒绝时的 [fail] 提示不算自测失败
                try:
                    return merge_base(repo, merged, head, commits, 0)
                except SystemExit:
                    return None

        # 先建仓再 config：仓外执行 git config 会写进用户的全局配置
        git("init", "-q")
        git("checkout", "-q", "-b", "pubmaster")  # 默认分支名因配置而异，显式命名
        for k, v in (("user.name", "selftest"), ("user.email", "selftest@example.invalid"),
                     ("core.autocrlf", "false"), ("commit.gpgsign", "false")):
            git("config", k, v)

        # 公开基线 B
        w("f_same.txt", b"a\nb\nc\n")
        w("f_wash.txt", b"L1\nL2 public\nL3\nL4\n")
        w("f_conflict.txt", b"x\n")
        w("f_del_same.txt", b"d\n")
        w("f_del_div.txt", b"e\n")
        w("f_keep.txt", b"k0\n")
        w("f_gone.txt", b"g\n")
        w("f_both.txt", b"1\n2\n")
        w("bin.dat", b"\x00\x01public\x00")
        w("a[1].txt", b"old-a\n")
        w("a1.txt", b"old-a1\n")
        w("f_ddel.txt", b"dd\n")
        w("r_old.txt", b"rename me\n")
        base_oid = commit("base")

        # 本 PR 的分支末次提交 H（= 基线 + PR 增量）
        git("checkout", "-q", "-b", "pr", base_oid)
        w("f_same.txt", b"a\nb\nc\nd\n")
        w("f_wash.txt", b"L1\nL2 public\nL3\nL4\nL5\n")
        w("f_conflict.txt", b"y\n")
        w("f_keep.txt", b"k1\n")
        w("new.txt", b"n\n")
        w("new_clash.txt", b"from pr\n")
        w("bin.dat", b"\x00\x01public-changed\x00")
        w("f_both.txt", b"P\n2\n")
        w("f_tree.txt", b"file in pr\n")
        w("a[1].txt", b"new-a\n")
        w("sub/new.txt", b"deep\n")
        w("f_sameadd.txt", b"S\n")
        git("mv", "r_old.txt", "r_new.txt")
        git("rm", "-q", "f_del_same.txt", "f_del_div.txt", "f_gone.txt", "f_ddel.txt")
        head_oid = commit("pr head")

        # 另一个 PR（pr2）：两个提交改同一行——用来验证 rebase 合并下「合并前 master」的定位
        git("checkout", "-q", "-b", "pr2", base_oid)
        w("f_seq.txt", b"v1\n")
        git("add", "-A")
        git("commit", "-q", "-m", "seq 1")
        w("f_seq.txt", b"v2\n")
        pr2_oid = commit("seq 2")

        # 公开 master 在合入本 PR 之前先合了别的 PR（M0）：改到 f_wash.txt 的另一处、f_both.txt 的同一处
        git("checkout", "-q", "pubmaster")
        w("f_wash.txt", b"L1-master\nL2 public\nL3\nL4\n")
        w("f_both.txt", b"M\n2\n")
        w("f_sameadd.txt", b"S\n")  # 与 PR 新增了相同内容
        git("rm", "-q", "f_ddel.txt")  # 与 PR 删了同一个文件
        m0_oid = commit("other pr")

        # 合并提交（merge，两个父提交）：f_both.txt 冲突 ⇒ 人工解决成 R
        run_git_at(repo, "merge", "--no-ff", "--no-commit", "pr")  # 有冲突，退出码非 0 属预期
        w("f_both.txt", b"R\n2\n")
        merge_oid = commit("merge pr (manual resolution)")
        # 合入后 master 上又被改写过一个文件的提交（模拟「合并提交与 PR 末次提交对不上」）
        w("f_same.txt", b"tampered after merge\n")
        tampered_oid = commit("tamper")

        # rebase 合并 = 把 pr2 的提交逐个接到 master 上（合并提交是 PR 自己被改写后的末次提交）
        git("checkout", "-q", "-b", "rb", m0_oid)
        git("cherry-pick", f"{pr2_oid}^")
        git("cherry-pick", pr2_oid)
        rb_oid = git("rev-parse", "HEAD").strip()

        # 反向合并：把 master 合进 PR 分支，再把这个合并提交直接推上 master（第一父 = PR 末次提交）
        git("checkout", "-q", "pr2")
        git("merge", "--no-ff", "-q", m0_oid)
        reverse_oid = git("rev-parse", "HEAD").strip()

        # 第三种形态：master 先直接收下 PR 的第一个提交，再用合并提交收尾
        git("checkout", "-q", "-b", "third", f"{pr2_oid}^")
        git("merge", "--no-ff", "-q", pr2_oid)
        third_oid = git("rev-parse", "HEAD").strip()

        # squash 合并提交：内容应与 merge 完全相同
        git("checkout", "-q", "-b", "sq", m0_oid)
        run_git_at(repo, "merge", "--squash", "pr")  # 同样在 f_both.txt 冲突
        w("f_both.txt", b"R\n2\n")
        squash_oid = commit("squash pr")
        check("自测前置：squash 与 merge 的合并结果逐字节相同",
              git("rev-parse", f"{merge_oid}^{{tree}}") == git("rev-parse", f"{squash_oid}^{{tree}}"))

        # 私有仓现状 P（从基线分叉：有自己的措辞与内容）
        git("checkout", "-q", "-b", "private", base_oid)
        w("f_wash.txt", b"L1\nL2 private\nL3\nL4\n")
        w("f_conflict.txt", b"z\n")
        w("f_del_div.txt", b"e private\n")
        w("f_keep.txt", b"k1\n")
        w("bin.dat", b"\x00\x01private\x00")
        w("new_clash.txt", b"private own\n")
        w("a1.txt", b"private-a1\n")
        w("f_tree.txt/inner.txt", b"dir\n")
        git("rm", "-q", "f_gone.txt")
        commit("private")

        refs = PrRefs(merged=merge_oid, head=head_oid, base=base_oid, master=m0_oid)
        check("merge 合并：合并前 master = 合并提交的父提交", master_before(repo, refs) == m0_oid)
        expect = {
            "f_same.txt": TAKE, "f_wash.txt": MERGE, "f_conflict.txt": CONFLICT,
            "f_del_same.txt": RM, "f_del_div.txt": CONFLICT, "f_keep.txt": KEEP,
            "new.txt": TAKE, "new_clash.txt": CONFLICT, "bin.dat": UNSUPPORTED,
            "f_gone.txt": KEEP, "f_both.txt": CONFLICT, "f_tree.txt": CONFLICT,
            "a[1].txt": TAKE, "sub/new.txt": TAKE, "f_ddel.txt": RM, "f_sameadd.txt": TAKE,
            "r_old.txt": RM, "r_new.txt": TAKE,
        }
        plan = plan_landing(repo, list(expect), refs)
        by = {l.path: l.action for l in plan}
        detail = {l.path: l.detail for l in plan}
        for name, action in expect.items():
            check(f"{name} -> {ACTION_LABEL[action]}", by.get(name) == action, f"实际 {by.get(name)}")
        check("合并时被人工解决过的文件：增量对不上，判无法落地", "增量自洽校验" in detail.get("f_both.txt", ""),
              detail.get("f_both.txt", ""))
        check("本仓在该路径上是目录：判无法落地", "不是文件" in detail.get("f_tree.txt", ""),
              detail.get("f_tree.txt", ""))
        check("合并前 master 先进了别的 PR：基线仍是分叉点",
              git("merge-base", head_oid, f"{merge_oid}^").strip() == base_oid)
        check("改名条目：新名与旧名都进清单",
              entry_paths([{"filename": "a/new.ts", "previous_filename": "a/old.ts"}, {"filename": "b/x.py"}])
              == ["a/new.ts", "a/old.ts", "b/x.py"])
        sq_refs = PrRefs(merged=squash_oid, head=head_oid, base=base_oid, master="")
        sq_refs.master = master_before(repo, sq_refs)
        check("squash 合并：合并前 master = 合并提交的父提交", sq_refs.master == m0_oid)
        by_squash = {l.path: l.action for l in plan_landing(repo, list(expect), sq_refs)}
        check("squash 合并与 merge 合并结论相同", by_squash == by,
              str({k: (by.get(k), by_squash.get(k)) for k in set(by) | set(by_squash) if by.get(k) != by_squash.get(k)}))
        rb = PrRefs(merged=rb_oid, head=pr2_oid, base=base_oid, master="")
        rb.master = master_before(repo, rb)
        check("rebase 合并：跳过被改写的 PR 提交，合并前 master 仍是 master 自己的提交",
              rb.master == m0_oid and git("merge-base", pr2_oid, f"{rb_oid}^").strip() == base_oid)
        seq = plan_landing(repo, ["f_seq.txt"], rb)[0]
        check("rebase 合并的多提交 PR：增量自洽校验通过", seq.action == TAKE, f"{seq.action} {seq.detail}")
        naive = PrRefs(merged=rb_oid, head=pr2_oid, base=base_oid, master=f"{rb_oid}^")
        seq2 = plan_landing(repo, ["f_seq.txt"], naive)[0]
        check("对照：把合并提交的父提交当成合并前 master 会误判冲突", seq2.action == CONFLICT,
              f"{seq2.action} {seq2.detail}")
        bad = plan_landing(repo, ["f_same.txt"], PrRefs(tampered_oid, head_oid, base_oid, merge_oid))[0]
        check("合并提交与 PR 末次提交对不上：判无法落地", bad.action == CONFLICT, bad.detail)

        # 有无法落地的文件 ⇒ 整体拒绝，一个文件都不写
        err = apply_landing(repo, plan, head_oid)
        check("有无法落地的文件 => 拒绝落地", bool(err))
        check("拒绝时一个文件都不写", git("status", "--porcelain") == "")

        # 文件名含 [ ：按字面匹配，只动那一个文件
        check("文件名含 [ 时只落字面那一个文件",
              apply_landing(repo, plan_landing(repo, ["a[1].txt"], refs), head_oid) == ""
              and (repo / "a[1].txt").read_bytes() == b"new-a\n"
              and (repo / "a1.txt").read_bytes() == b"private-a1\n"
              and staged_names() == {"a[1].txt"},
              str(sorted(staged_names())))
        _restore(repo, "a[1].txt", [])
        check("还原后工作区干净", git("status", "--porcelain") == "")

        # 新文件的上级路径上有个普通文件挡着：判无法落地（git checkout 会把挡路的文件直接冲掉）
        w("sub", b"would be wiped by git checkout\n")
        blocked = plan_landing(repo, ["sub/new.txt"], refs)[0]
        check("上级路径是文件 => 判无法落地，不冲掉它",
              blocked.action == CONFLICT and (repo / "sub").read_bytes() == b"would be wiped by git checkout\n",
              f"{blocked.action} {blocked.detail}")
        (repo / "sub").unlink()

        # 写入中途出错 ⇒ 碰过的文件全部还原。git checkout 连挡路的未跟踪目录都会直接冲掉、
        # 不会自己失败（靠主流程的干净检查拦），所以这里用一个模拟的 git 报错来触发回滚路径。
        real_run_git_at = run_git_at

        def failing_run_git_at(repo_: Path, *argv: str) -> subprocess.CompletedProcess:
            if argv[0] in ("checkout", "add", "rm") and any(a.endswith("sub/new.txt") for a in argv):
                (repo_ / "sub").mkdir(exist_ok=True)  # 模拟 checkout 建了目录之后才失败
                return subprocess.CompletedProcess(list(argv), 128, b"", b"simulated failure")
            return real_run_git_at(repo_, *argv)

        def failing_apply() -> str:
            globals()["run_git_at"] = failing_run_git_at
            try:
                return apply_landing(repo, plan_landing(repo, ["f_same.txt", "sub/new.txt"], refs), head_oid)
            finally:
                globals()["run_git_at"] = real_run_git_at

        err = failing_apply()
        check("写入中途出错 => 报错并还原已处理的文件、清掉本次建出来的空目录",
              bool(err) and (repo / "f_same.txt").read_bytes() == b"a\nb\nc\n"
              and not (repo / "sub").exists() and staged_names() == set(), err[:200])
        (repo / "sub").mkdir()  # 用户原有的空目录
        failing_apply()
        check("回滚只清本次建出来的目录：用户原有的空目录保留",
              (repo / "sub").is_dir() and staged_names() == set())
        (repo / "sub").rmdir()
        pr_commits = {head_oid}
        pr2_commits = {git("rev-parse", f"{pr2_oid}^").strip(), pr2_oid}
        check("正常合并：基线 = 分叉点（merge 与 rebase 两种合并提交）",
              base_of(merge_oid, head_oid, pr_commits) == base_oid
              and base_of(rb_oid, pr2_oid, pr2_commits) == base_oid)
        check("快进合入（合并提交 = PR 末次提交）：拒绝，不猜基线",
              base_of(head_oid, head_oid, pr_commits) is None)
        check("反向合并（把 master 合进 PR 分支再推上 master）：拒绝",
              base_of(reverse_oid, pr2_oid, pr2_commits) is None)
        check("master 先直接收下 PR 的早期提交、再补合并提交：拒绝",
              base_of(third_oid, pr2_oid, pr2_commits) is None)

        # 只跑能自动落地的子集
        ok_paths = ["f_same.txt", "f_wash.txt", "f_keep.txt", "new.txt", "sub/new.txt", "f_del_same.txt", "a[1].txt"]
        err = apply_landing(repo, plan_landing(repo, ok_paths, refs), head_oid)
        check("无冲突 => 落地成功", err == "", err)
        check("三方合并：保留私有措辞并带上 PR 增量",
              (repo / "f_wash.txt").read_bytes() == b"L1\nL2 private\nL3\nL4\nL5\n",
              repr((repo / "f_wash.txt").read_bytes()))
        check("不夹带合并前 master 上别的 PR 的改动（L1-master 不在）",
              b"L1-master" not in (repo / "f_wash.txt").read_bytes())
        check("取 PR 版", (repo / "f_same.txt").read_bytes() == b"a\nb\nc\nd\n")
        check("PR 新增落盘（含新目录）", (repo / "sub" / "new.txt").read_bytes() == b"deep\n")
        check("保持不动", (repo / "f_keep.txt").read_bytes() == b"k1\n")
        check("PR 删除生效", not (repo / "f_del_same.txt").exists())
        check("暂存区只含本次落地的文件",
              staged_names() == {"f_same.txt", "f_wash.txt", "new.txt", "sub/new.txt", "f_del_same.txt", "a[1].txt"},
              str(sorted(staged_names())))
        git("commit", "-q", "-m", "backport")
        again = plan_landing(repo, ok_paths, refs)
        check("提交后重跑 => 全部保持不动", all(l.action == KEEP for l in again),
              str([(l.path, l.action) for l in again]))

    print(f"[selftest] {'全部通过' if not fails else str(len(fails)) + ' 项失败'}")
    return 1 if fails else 0


# ── 主流程 ──


def merge_base(repo: Path, merged: str, head: str, pr_commits: set[str], pr: int) -> str:
    """基线 = PR 末次提交与合并提交父提交的最近公共祖先。基线一旦落在 PR 自己的提交上就会塌缩、
    丢掉 PR 的增量，而自洽校验还放行 ⇒ 明确拒绝。会落到这步的都不是 GitHub 合并按钮生成的
    独立合并提交：快进合入（合并提交就是 PR 末次提交）；手工合并后直接推上 master——包括把
    master 合进 PR 分支再推上去，或 master 先直接收下 PR 的早期提交、再补一个合并提交。"""
    if merged == head:
        die(
            f"PR #{pr} 以快进方式合入（合并提交 = PR 分支末次提交），无法定位基线，中止。"
            f"本工具只处理 GitHub 生成了独立合并提交的 PR（merge / squash / rebase 合并）。"
        )
    mb = run_git_at(repo, "merge-base", head, f"{merged}^")
    if mb.returncode != 0:
        die(f"无法确定 PR #{pr} 的基线（merge-base 失败）：{mb.stderr.decode('utf-8', 'replace').strip()}")
    base = mb.stdout.decode("ascii", "replace").strip()
    if base in pr_commits:
        # PR 有改动而「基线 → PR 末次提交」只是它的尾部：基线不是公开 master 上的提交
        die(
            f"PR #{pr} 的基线落在了 PR 自己的提交上（{base[:9]}），说明合并提交不是 GitHub 生成的独立"
            f"合并提交（手工合并后直接推上 master？）：基线会塌缩、丢掉 PR 的增量，中止。"
        )
    return base


def entry_paths(entries: list[dict]) -> list[str]:
    """把 PR 文件条目变成要去处理的路径清单。改名在清单里是一条条目（filename = 新名、
    previous_filename = 旧名），把旧名也列进来——旧名那一侧的「PR 删除了它」靠它回放。"""
    paths: set[str] = set()
    for f in entries:
        paths.add(f["filename"].replace("\\", "/"))
        if f.get("previous_filename"):
            paths.add(f["previous_filename"].replace("\\", "/"))
    return sorted(paths)


def changed_files(pr: int) -> tuple[list[str], int]:
    """PR 的改动文件（REST 分页取全）。返回 (要去处理的路径清单, GitHub 的条目数)；条目数用来
    与 GitHub 报告的总数核对——`gh pr view --json files` 最多只给 100 个文件，超出部分被静默
    截断，所以不能用它。"""
    # --method GET 必须显式写：带 -f 参数时 gh api 默认改成 POST
    r = subprocess.run(
        ["gh", "api", "--method", "GET", f"repos/{PUBLIC_REPO}/pulls/{pr}/files",
         "--paginate", "--slurp", "-f", "per_page=100"],
        cwd=REPO_ROOT, capture_output=True, shell=False,
    )
    if r.returncode != 0:
        die(f"gh api pulls/{pr}/files 失败：{r.stderr.decode('utf-8', 'replace').strip()}", 2)
    pages = json.loads(r.stdout)  # --slurp：每页一个数组
    entries = [f for page in pages for f in page]
    return entry_paths(entries), len(entries)


def commit_shas(pr: int, expected: int) -> set[str]:
    """PR 的提交清单（REST 分页取全），用来判断基线有没有落在 PR 自己的提交上。与 `gh pr view
    --json commits` 的条数核对：清单不全就会漏判，对不上即中止。"""
    r = subprocess.run(
        ["gh", "api", "--method", "GET", f"repos/{PUBLIC_REPO}/pulls/{pr}/commits",
         "--paginate", "--slurp", "-f", "per_page=100"],
        cwd=REPO_ROOT, capture_output=True, shell=False,
    )
    if r.returncode != 0:
        die(f"gh api pulls/{pr}/commits 失败：{r.stderr.decode('utf-8', 'replace').strip()}", 2)
    shas = [c["sha"] for page in json.loads(r.stdout) for c in page]
    if len(shas) != expected:
        die(
            f"PR #{pr} 的提交清单不完整或无法确认：分页取到 {len(shas)} 个，GitHub 报告 {expected} 个。"
            f"中止（基线是否落在 PR 自己的提交上依赖这份清单）。"
        )
    return set(shas)


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="公开仓 PR 回灌到私有仓（细粒度入库流）")
    ap.add_argument("--pr", type=int, help="公开仓 PR 号（须已合入）")
    ap.add_argument("--dry-run", action="store_true", help="只打印计划，不改任何东西")
    ap.add_argument("--force", action="store_true", help="目标文件有未提交改动也强行落地（慎用）")
    ap.add_argument(
        "--skip-paths",
        default="",
        help=(
            "逗号分隔的路径：从回灌中排除并大声留痕（PROTECT 的人工协调出口，"
            "2026-12-09 #80 首用：core/Cargo.lock 为生成物，私有侧由 cargo 重建）。"
            "只能跳 PROTECT 命中项；跳别的路径无效（域外本来就跳，STRIP 仍中止）。"
        ),
    )
    ap.add_argument("--selftest", action="store_true", help="在临时仓自测落地逻辑（不碰本仓）")
    args = ap.parse_args(argv)
    # Windows 控制台/管道默认 GBK：PR 标题里的 emoji 等编不了的字符只替换显示，不让打印中断流程；
    # stdout 走管道时默认整块缓冲，会让计划与 stderr 的报错顺序颠倒 ⇒ 按行刷新
    sys.stdout.reconfigure(errors="replace", line_buffering=True)
    sys.stderr.reconfigure(errors="replace")
    if args.selftest:
        return selftest()
    if args.pr is None:
        ap.error("需要 --pr <N>（或 --selftest）")

    # ── 1. PR 元数据（只认 MERGED；文件清单取自 GitHub，不依赖合并方式）──
    view = subprocess.run(
        ["gh", "pr", "view", str(args.pr), "--repo", PUBLIC_REPO, "--json", PR_FIELDS],
        cwd=REPO_ROOT, capture_output=True, shell=False,
    )
    if view.returncode != 0:
        die(f"gh pr view 失败：{view.stderr.decode('utf-8', 'replace').strip()}", 2)
    meta = json.loads(view.stdout)
    if meta.get("state") != "MERGED":
        die(f"PR #{args.pr} 状态为 {meta.get('state')}，只回灌已合入 master 的 PR")
    oid = (meta.get("mergeCommit") or {}).get("oid")
    if not oid:
        die(f"PR #{args.pr} 取不到 mergeCommit（合入信息缺失），无法定位内容")
    head_oid = meta.get("headRefOid")
    if not head_oid:
        die(f"PR #{args.pr} 取不到 headRefOid（PR 分支末次提交），无法确定 PR 增量")
    n_commits = len(meta.get("commits", []))
    if n_commits == 0:
        die(f"PR #{args.pr} 取不到提交清单，无法核对基线（基线不能落在 PR 自己的提交上），中止")
    pr_commits = commit_shas(args.pr, n_commits)
    title = meta.get("title", "")
    url = meta.get("url", "")
    changed, n_entries = changed_files(args.pr)
    if not changed:
        die(f"PR #{args.pr} 无改动文件")
    total = meta.get("changedFiles")
    if total != n_entries:
        die(
            f"PR #{args.pr} 的改动文件清单不完整或无法确认：取到 {n_entries} 条，GitHub 报告 {total} 条。"
            f"中止（宁可不动，也不少回灌）。"
        )

    # ── 2. 分类：域内 / 域外 / 拦截 ──
    manual_skips = [s.strip() for s in args.skip_paths.split(",") if s.strip()]
    in_domain: list[str] = []
    skipped: list[str] = []
    protect_skipped: list[str] = []
    for p in changed:
        if not in_l1_domain(p):
            skipped.append(p)
            continue
        if p in sync_public.PROTECT:
            if p in manual_skips:
                # 人工协调出口（2026-12-09 #80 首用）：跳过 PROTECT 命中项并大声留痕——
                # 调用方承诺私有侧自行处理（如 Cargo.lock 由 cargo 重建，不回放公开副本）。
                protect_skipped.append(p)
                continue
            die(
                f"{p} 命中 PROTECT（公开面是 Stub / 公开专属副本，私有仓是真实现）。\n"
                f"       L2 接口变更须人工协调（OWNERSHIP §4.2 契约先行），不自动回灌。\n"
                f"       生成物类路径可显式 --skip-paths {p} 排除（留痕 + 私有侧自行重建）。"
            )
        if sync_public.stripped(p):
            die(
                f"{p} 命中 STRIP 清单（私有专属域或受限材料）——公开 PR 不应触及此路径。\n"
                f"       若确需改动，走私有仓流程并人工核对公开侧契约。"
            )
        in_domain.append(p)
    for p in manual_skips:
        if p not in protect_skipped:
            print(f"[warn] --skip-paths {p} 不在本次回灌的 PROTECT 命中清单里，未起作用")
    if not in_domain:
        print("[ok] 无同步域改动（全部为公开仓自维护域），无需回灌")
        return 0

    # ── 3. 取内容：合并提交 + PR 末次提交；定基线 ──
    ensure_remote()
    for rev in (oid, head_oid):
        fetch = run_git("fetch", "--no-tags", REMOTE, rev)
        if fetch.returncode != 0:
            die(f"git fetch {rev[:9]} 失败：{fetch.stderr.decode('utf-8', 'replace').strip()}", 2)
    base_oid = merge_base(REPO_ROOT, oid, head_oid, pr_commits, args.pr)
    # PR 删掉、私有仓本来就没有的文件：无事可做
    to_land = [p for p in in_domain if exists_at(oid, p) or object_type(REPO_ROOT, "HEAD", p) is not None]

    # ── 4. 禁词闸（与 sync 导出闸同词典；公开内容本就该是干净的）──
    for p in to_land:
        if p in sync_public.SKIP_SCRUB_FILES:
            continue
        content = blob(REPO_ROOT, head_oid, p)
        if content is None:
            continue  # PR 删除的文件没有「公开内容」可查
        m = sync_public.BAN.search(content.decode("utf-8", "replace")) or sync_public.INFRA.search(
            content.decode("utf-8", "replace")
        )
        if m:
            die(f"{p} 的公开内容含禁词/基建标识「{m.group(0)}」，先在公开仓侧处理再回灌")

    # ── 5. 干净检查（防覆盖未提交改动）──
    if not args.force and to_land:
        st = run_git("status", "--porcelain", "--", *[lit(p) for p in to_land])
        dirty = [ln[3:] for ln in st.stdout.decode("utf-8", "replace").splitlines() if ln.strip()]
        if dirty:
            die(
                "以下文件在私有仓有未提交改动，回灌会覆盖（先 commit / stash，或 --force）：\n"
                + "\n".join(f"  - {d}" for d in dirty)
            )

    # ── 6. 逐文件定落地方式（只读；含增量自洽校验）──
    refs = PrRefs(merged=oid, head=head_oid, base=base_oid, master="")
    refs.master = master_before(REPO_ROOT, refs)
    landings = plan_landing(REPO_ROOT, to_land, refs)

    # ── 7. 计划输出（dry-run 到此为止）──
    print(f"PR #{args.pr} {title}")
    print(f"  源: {url}")
    print(f"  合入提交: {oid[:9]}  PR 末次提交: {head_oid[:9]}  基线: {base_oid[:9]}  合并前 master: {refs.master[:9]}")
    for l in landings:
        print(f"  [{l.action}] {l.path}（{l.detail}）")
    for p in skipped:
        print(f"  [skip]     {p}（公开仓自维护域）")
    for p in protect_skipped:
        print(f"  [PROTECT-skip] {p}（人工协调出口：公开副本不回放，私有侧自行处理/重建）")
    blocked = [l for l in landings if l.action in BLOCKING]
    if blocked:
        print(
            "[fail] 以下文件无法自动落地，未写入任何文件。先人工处理，再重跑：",
            file=sys.stderr,
        )
        for l in blocked:
            print(f"  - {l.path}：{l.detail}", file=sys.stderr)
        print(
            "  三个版本可用 git show <提交>:<路径> 取出后手工合并"
            "（私有 HEAD / 上面的基线 / 上面的 PR 末次提交）",
            file=sys.stderr,
        )
        return 1
    if all(l.action == KEEP for l in landings):
        print("[ok] 全部文件已是 PR 版，无需回灌")
        return 0
    if args.dry_run:
        print("[dry-run] 未做任何修改")
        return 0

    # ── 8. 落地 + 提交 ──
    err = apply_landing(REPO_ROOT, landings, head_oid)
    if err:
        die(err)
    paths = [l.path for l in landings if l.action != KEEP]
    if not paths:
        # 不带 pathspec 的 git commit 会提交暂存区里的全部内容，绝不能让它发生
        die("没有需要落地的文件（不应走到这里）", 2)
    msg = (
        f"backport: {title} ({PUBLIC_REPO}#{args.pr})\n\n"
        f"源: {url}\n"
        f"合入提交: {oid}\n"
        f"PR 末次提交: {head_oid}\n"
        f"经 tools/opensource/backport_pr.py 回灌（细粒度入库流，BRANCHING.md §6）。\n"
        f"落地方式（按增量：只回放本 PR 的改动，私有侧差异保留）：\n{landing_summary(landings)}\n"
    )
    # 显式留痕（l1_owner_guard 2026-12-06 后要求）：回灌是 L1 路径私有提交的唯一合法形态
    env = dict(os.environ)
    env.setdefault("LOY_ALLOW_PRIVATE_L1", f"backport PR#{args.pr}")
    commit = subprocess.run(
        ["git", "commit", "-m", msg, "--"] + [lit(p) for p in paths],
        cwd=REPO_ROOT, shell=False, env=env,
    )
    if commit.returncode != 0:
        die("git commit 失败（闸失败或无变更？见上方输出）", 2)

    # ── 9. 验证建议（按改动顶层域给；不自动跑）──
    tops = {p.split("/", 1)[0] for p in in_domain}
    hints = []
    if "core" in tops:
        hints.append("cd core && cargo test -p battle-core")
    if "desktop" in tops:
        hints.append("cd desktop && pnpm -r test（或 tsc 相关闸）")
    if "android" in tops:
        hints.append("cd android && ./gradlew test（或 compileDebugKotlin）")
    hints.append("python -I tools/guards/run_gates.py")
    print(f"[done] 已回灌 {len(paths)} 个文件并提交。建议验证：")
    for h in hints:
        print(f"  - {h}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
