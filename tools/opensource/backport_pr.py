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
1. 取 PR 元数据（gh pr view）：只接受 state=MERGED；改动文件清单取自 GitHub 的文件列表
   （合并提交 / squash 均适用）；同时取 PR 分支末次提交。
2. 把合并提交与 PR 末次提交 fetch 到本地（remote 名 _public_pr，不存在自动 add）。
3. 文件过滤（同步域 = sync_public.CODE_DIRS + ROOT_FILES，同一清单）：
   - 域外文件（docs/、.github/ 等公开仓自维护域）：列出并跳过；
   - 命中 PROTECT ⇒ 中止：公开面是 Stub / 公开专属副本，L2 接口变更须人工协调
     （OWNERSHIP §4.2 契约先行）；
   - 命中 STRIP ⇒ 中止：私有专属域不该有公开 PR。
4. 定基线：基线 = PR 末次提交 与 合并提交的父提交 的最近公共祖先（即 PR 分支分叉时的
   公开 master）。「PR 的增量」= 基线 → PR 末次提交 的逐文件差异，与合并方式无关，
   也不夹带合并前 master 上别的 PR 的改动（那些随各自的 PR 回灌）。
5. 禁词闸：改动文件在 PR 里的内容含 BAN / INFRA（参考口径/来源核对/基建 IP 等）⇒ 中止，
   先在公开仓侧处理（与 sync 导出闸同词典，SKIP_SCRUB_FILES 同豁免）。
6. 干净检查：目标文件在私有工作区有未提交改动 ⇒ 中止（--force 跳过，慎用）。
7. 逐文件定落地方式（只读）。先全部算完；任何一个文件无法自动落地 ⇒ 整体中止、
   一个文件都不写：
   - 私有仓没有这个文件，或私有仓内容 == 公开基线 ⇒ 取 PR 版；
   - 私有仓内容 == PR 版 ⇒ 保持不动；
   - 私有仓内容与公开基线不同 ⇒ 三方合并（私有仓现状 + PR 增量）：逐行自动合并，
     PR 没碰到的私有措辞原样保留；合并结果与私有仓现状相同也算保持不动；
   - 无法自动落地：PR 新增的文件在私有仓已存在且内容不同 / 三方合并有冲突 /
     两侧都有改动的二进制文件 / PR 删除的文件在私有仓有差异。已回灌过、但同一处后来
     又被别的 PR 改过的 PR 重跑也会报冲突（属于已回灌，不用处理）；
   - PR 删掉的文件且私有仓与基线一致 ⇒ git rm。
8. 提交：单条 `backport: <PR标题> (TangXuhe219/loy-showdown#N)`，只含本 PR 文件
   （带 pathspec，不用 git add -A），正文逐类列出落地方式；经 .githooks 闸；
   l1_owner_guard 对 L1 路径的拦截由本脚本置 LOY_ALLOW_PRIVATE_L1="backport PR#N" 留痕。
9. 收尾按改动路径给验证命令建议；不自动跑测试（跑什么由调用方决定，见 BRANCHING.md §6.1）。

退出码：0 成功；1 业务失败（PR 未合入 / 命中拦截 / 工作区脏 / 无法自动落地）；2 用法或环境错误。

自测（--selftest）：在系统临时目录建一次性 git 仓，覆盖第 7 条的每一种落地方式，并验证
「有无法落地的文件时一个文件都不写」「落地并提交后重跑全部为保持不动」；0 = 全部符合预期。
"""

from __future__ import annotations

import argparse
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
PR_FIELDS = "state,mergeCommit,headRefOid,title,url,files"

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


def exists_at(oid: str, path: str) -> bool:
    return run_git("cat-file", "-e", f"{oid}:{path}").returncode == 0


# ── 落地：按增量 ──


def blob(repo: Path, rev: str, path: str) -> bytes | None:
    """某个提交里的文件内容（仓库内存储的字节）；该提交没有这个文件返回 None。"""
    r = run_git_at(repo, "show", f"{rev}:{path}")
    return r.stdout if r.returncode == 0 else None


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


def plan_landing(repo: Path, paths: list[str], base_oid: str, head_oid: str) -> list[Landing]:
    """逐文件定落地方式（只读，不写任何东西）。

    base_oid = 公开基线；head_oid = PR 末次提交。「PR 版」取自 PR 末次提交而不是合并
    提交——合并提交可能还夹带合并前 master 上别的 PR 的改动。
    """
    out: list[Landing] = []
    for p in paths:
        ours = blob(repo, "HEAD", p)
        base_b = blob(repo, base_oid, p)
        theirs = blob(repo, head_oid, p)
        if theirs is None:
            # PR 删除了这个文件（改名时表现为 删旧名 + 加新名）
            if ours is None:
                out.append(Landing(p, KEEP, "私有仓本就没有这个文件"))
            elif base_b is None or ours != base_b:
                out.append(Landing(p, CONFLICT, "PR 删除的文件在私有仓与公开基线不一致，无法判断"))
            else:
                out.append(Landing(p, RM, "私有仓与公开基线一致"))
        elif ours == theirs:
            out.append(Landing(p, KEEP, "私有仓已是 PR 版"))
        elif ours is None:
            out.append(Landing(p, TAKE, "PR 新增，私有仓没有"))
        elif base_b is None:
            out.append(Landing(p, CONFLICT, "PR 新增的文件在私有仓已存在且内容不同"))
        elif ours == base_b:
            out.append(Landing(p, TAKE, "私有仓与公开基线一致"))
        else:
            merged, conflicts = three_way(ours, base_b, theirs)
            if conflicts < 0:
                out.append(Landing(p, UNSUPPORTED, "两侧都有改动且无法逐行合并（二进制等）"))
            elif conflicts > 0:
                out.append(Landing(p, CONFLICT, f"三方合并有 {conflicts} 处冲突"))
            elif merged == ours:
                out.append(Landing(p, KEEP, "私有仓内容已包含 PR 的改动"))
            else:
                n = _diff_lines(ours, base_b)
                out.append(Landing(p, MERGE, f"私有侧有 {n} 行与公开基线不同，已保留；只带上 PR 增量", merged))
    return out


def apply_landing(repo: Path, landings: list[Landing], head_oid: str) -> str:
    """按计划写工作区并暂存（不提交，提交由调用方做）。有任何一个文件无法自动落地 ⇒
    什么都不写并返回说明文字；全部成功返回空串。"""
    blocked = [l for l in landings if l.action in BLOCKING]
    if blocked:
        return "以下文件无法自动落地，未写入任何文件（先人工处理，再重跑）：\n" + "\n".join(
            f"  - {l.path}：{l.detail}" for l in blocked
        )
    for l in landings:
        if l.action == TAKE:
            run_git_at(repo, "checkout", head_oid, "--", l.path).check_returncode()
        elif l.action == MERGE:
            target = (repo / l.path).resolve()
            if not target.is_relative_to(repo.resolve()):
                die(f"路径越出仓库目录，拒绝落地：{l.path}")
            target.write_bytes(l.content)
            run_git_at(repo, "add", "--", l.path).check_returncode()
        elif l.action == RM:
            if run_git_at(repo, "rm", "-f", "--quiet", "--", l.path).returncode != 0:
                print(f"  [note] {l.path} 在工作区已不存在，跳过删除")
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
            (repo / name).write_bytes(data)

        def commit(msg: str) -> str:
            git("add", "-A")
            git("commit", "-q", "-m", msg)
            return git("rev-parse", "HEAD").strip()

        # 先建仓再 config：仓外执行 git config 会写进用户的全局配置
        git("init", "-q")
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
        w("bin.dat", b"\x00\x01public\x00")
        base_oid = commit("base")

        # PR 分支末次提交 H（= 基线 + PR 增量）
        w("f_same.txt", b"a\nb\nc\nd\n")
        w("f_wash.txt", b"L1\nL2 public\nL3\nL4\nL5\n")
        w("f_conflict.txt", b"y\n")
        w("f_keep.txt", b"k1\n")
        w("new.txt", b"n\n")
        w("new_clash.txt", b"from pr\n")
        w("bin.dat", b"\x00\x01public-changed\x00")
        git("rm", "-q", "f_del_same.txt", "f_del_div.txt", "f_gone.txt")
        head_oid = commit("pr head")

        # 私有仓现状 P（从基线分叉：有自己的措辞与内容）
        git("checkout", "-q", "-b", "private", base_oid)
        w("f_wash.txt", b"L1\nL2 private\nL3\nL4\n")
        w("f_conflict.txt", b"z\n")
        w("f_del_div.txt", b"e private\n")
        w("f_keep.txt", b"k1\n")
        w("bin.dat", b"\x00\x01private\x00")
        w("new_clash.txt", b"private own\n")
        git("rm", "-q", "f_gone.txt")
        commit("private")

        expect = {
            "f_same.txt": TAKE, "f_wash.txt": MERGE, "f_conflict.txt": CONFLICT,
            "f_del_same.txt": RM, "f_del_div.txt": CONFLICT, "f_keep.txt": KEEP,
            "new.txt": TAKE, "new_clash.txt": CONFLICT, "bin.dat": UNSUPPORTED,
            "f_gone.txt": KEEP,
        }
        plan = plan_landing(repo, list(expect), base_oid, head_oid)
        by = {l.path: l.action for l in plan}
        for name, action in expect.items():
            check(f"{name} -> {ACTION_LABEL[action]}", by.get(name) == action, f"实际 {by.get(name)}")

        # 有无法落地的文件 ⇒ 整体拒绝，一个文件都不写
        err = apply_landing(repo, plan, head_oid)
        check("有无法落地的文件 ⇒ 拒绝落地", bool(err))
        check("拒绝时一个文件都不写", git("status", "--porcelain") == "")

        # 只跑能自动落地的子集
        ok_paths = ["f_same.txt", "f_wash.txt", "f_keep.txt", "new.txt", "f_del_same.txt"]
        err = apply_landing(repo, plan_landing(repo, ok_paths, base_oid, head_oid), head_oid)
        check("无冲突 ⇒ 落地成功", err == "", err)
        check("三方合并：保留私有措辞并带上 PR 增量",
              (repo / "f_wash.txt").read_bytes() == b"L1\nL2 private\nL3\nL4\nL5\n",
              repr((repo / "f_wash.txt").read_bytes()))
        check("取 PR 版", (repo / "f_same.txt").read_bytes() == b"a\nb\nc\nd\n")
        check("PR 新增落盘", (repo / "new.txt").read_bytes() == b"n\n")
        check("保持不动", (repo / "f_keep.txt").read_bytes() == b"k1\n")
        check("PR 删除生效", not (repo / "f_del_same.txt").exists())
        staged = set(git("diff", "--cached", "--name-only").split())
        check("暂存区只含本次落地的文件",
              staged == {"f_same.txt", "f_wash.txt", "new.txt", "f_del_same.txt"}, str(sorted(staged)))
        git("commit", "-q", "-m", "backport")
        again = plan_landing(repo, ok_paths, base_oid, head_oid)
        check("提交后重跑 ⇒ 全部保持不动", all(l.action == KEEP for l in again),
              str([(l.path, l.action) for l in again]))

    print(f"[selftest] {'全部通过' if not fails else str(len(fails)) + ' 项失败'}")
    return 1 if fails else 0


# ── 主流程 ──


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="公开仓 PR 回灌到私有仓（细粒度入库流）")
    ap.add_argument("--pr", type=int, help="公开仓 PR 号（须已合入）")
    ap.add_argument("--dry-run", action="store_true", help="只打印计划，不改任何东西")
    ap.add_argument("--force", action="store_true", help="目标文件有未提交改动也强行落地（慎用）")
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
    title = meta.get("title", "")
    url = meta.get("url", "")
    changed = sorted({f["path"].replace("\\", "/") for f in meta.get("files", [])})
    if not changed:
        die(f"PR #{args.pr} 无改动文件")

    # ── 2. 分类：域内 / 域外 / 拦截 ──
    in_domain: list[str] = []
    skipped: list[str] = []
    for p in changed:
        if not in_l1_domain(p):
            skipped.append(p)
            continue
        if p in sync_public.PROTECT:
            die(
                f"{p} 命中 PROTECT（公开面是 Stub / 公开专属副本，私有仓是真实现）。\n"
                f"       L2 接口变更须人工协调（OWNERSHIP §4.2 契约先行），不自动回灌。"
            )
        if sync_public.stripped(p):
            die(
                f"{p} 命中 STRIP 清单（私有专属域或受限材料）——公开 PR 不应触及此路径。\n"
                f"       若确需改动，走私有仓流程并人工核对公开侧契约。"
            )
        in_domain.append(p)
    if not in_domain:
        print("[ok] 无同步域改动（全部为公开仓自维护域），无需回灌")
        return 0

    # ── 3. 取内容：合并提交 + PR 末次提交；定基线 ──
    ensure_remote()
    for rev in (oid, head_oid):
        fetch = run_git("fetch", "--no-tags", REMOTE, rev)
        if fetch.returncode != 0:
            die(f"git fetch {rev[:9]} 失败：{fetch.stderr.decode('utf-8', 'replace').strip()}", 2)
    mb = run_git("merge-base", head_oid, f"{oid}^")
    if mb.returncode != 0:
        die(f"无法确定 PR #{args.pr} 的基线（merge-base 失败）：{mb.stderr.decode('utf-8', 'replace').strip()}")
    base_oid = mb.stdout.decode("ascii", "replace").strip()
    # PR 删掉、私有仓本来就没有的文件：无事可做
    to_land = [p for p in in_domain if exists_at(oid, p) or blob(REPO_ROOT, "HEAD", p) is not None]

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
        st = run_git("status", "--porcelain", "--", *to_land)
        dirty = [ln[3:] for ln in st.stdout.decode("utf-8", "replace").splitlines() if ln.strip()]
        if dirty:
            die(
                "以下文件在私有仓有未提交改动，回灌会覆盖（先 commit / stash，或 --force）：\n"
                + "\n".join(f"  - {d}" for d in dirty)
            )

    # ── 6. 逐文件定落地方式（只读）──
    landings = plan_landing(REPO_ROOT, to_land, base_oid, head_oid)

    # ── 7. 计划输出（dry-run 到此为止）──
    print(f"PR #{args.pr} {title}")
    print(f"  源: {url}")
    print(f"  合入提交: {oid[:9]}  PR 末次提交: {head_oid[:9]}  基线: {base_oid[:9]}")
    for l in landings:
        print(f"  [{l.action}] {l.path}（{l.detail}）")
    for p in skipped:
        print(f"  [skip]     {p}（公开仓自维护域）")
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
        ["git", "commit", "-m", msg, "--"] + paths,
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
