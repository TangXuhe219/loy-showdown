#!/usr/bin/env python3
"""公开仓 PR 回灌器（2026-11-30，细粒度入库流的公开→私有方向）。

一句话：公开仓（TangXuhe219/loy-showdown）某个**已合入** PR 的改动，按公开字节
回灌到私有仓，带 PROTECT 拦截 / 禁词闸 / 干净工作区保护，可 dry-run。

为什么存在（docs/BRANCHING.md §6 细粒度入库与协作流）：
- 细粒度入库流 = 代码先落公开仓 PR（合入即入库交付，不攒发版批）；
- 迁移期（→ 2026-12-06 或 build --source public 落地）私有仓仍持有 L1 副本，
  公开 PR 合入后**不回灌**，下次 sync_public.py（删除传播）就会把 PR 内容抹掉；
- 迁移完成后（公开仓即 trunk、构建 --source public）本脚本退役。

用法（私有仓根）：
    python -I tools/opensource/backport_pr.py --pr 42 --dry-run   # 只看要做什么
    python -I tools/opensource/backport_pr.py --pr 42             # 落地 + 提交 + 留痕

当前实际实现效果（逐条）：
1. `gh pr view <N> --json state,mergeCommit,title,files` 取元数据 —— 只接受
   state=MERGED 的 PR；改动文件清单取自 GitHub 文件列表（不依赖合并方式，
   merge commit / squash 均适用），文件是否被删除用「合并树里是否存在」判定
   （重命名自然表现为 删旧 + 加新）。
2. `git fetch` 公开仓 mergeCommit 到本地（remote 名 `_public_pr`，不存在自动 add）。
3. 文件过滤（同步域 = sync_public.CODE_DIRS + ROOT_FILES，同一清单）：
   - 域外文件（docs/、.github/ 等公开仓自维护域）：列出并跳过，不回灌；
   - 命中 PROTECT（core/protocol-wire 真实现 / 公开专属 Cargo 配置）⇒ **中止**：
     公开面是 Stub/专属副本，L2 接口变更须人工协调（OWNERSHIP §4.2 契约先行）；
   - 命中 STRIP（core/battle-server 等私有域）⇒ **中止**：私有域不该有公开 PR。
4. 禁词闸：改动文件的公开内容含 BAN / INFRA（参考口径/来源核对/基建 IP 等）⇒ 中止，
   先在公开仓侧处理（与 sync 导出闸同词典，SKIP_SCRUB_FILES 同豁免）。
5. 干净检查：目标文件在私有工作区有未提交改动 ⇒ 中止（--force 跳过，慎用）。
6. 落地：合并树里存在的文件 `git checkout <commit> -- <path>`（公开字节进
   工作区并暂存）；PR 删掉的文件 `git rm`。**按公开字节落地**——脱敏占位词
   （「参考口径」等）随行，这正是「公开仓 = L1 真相源」的方向；私有侧术语
   以公开面为准（L1 代码本就禁止私有词，SCRUB 在同步域应是无操作）。
7. 提交：单条 `backport: <PR标题> (TangXuhe219/loy-showdown#N)` 提交（只含本
   PR 文件，git commit 带 pathspec，不用 git add -A）；经 .githooks 闸（pre-commit
   自动跑 run_gates.py）；l1_owner_guard 对 L1 路径告警、2026-12-06 后拦截 ——
   本脚本自动置 LOY_ALLOW_PRIVATE_L1="backport PR#N" 留痕 bypass_log.jsonl。
8. 收尾提示按改动路径给验证命令建议（cargo test / web 测试）；**不自动跑测试**
   （跑什么由调用方决定，见 BRANCHING.md §6.1 步骤 2 证据要求）。

退出码：0 成功；1 业务失败（PR 未合入 / 命中拦截 / 工作区脏）；2 用法或环境错误。
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

# 常量单源：PROTECT / STRIP / BAN / INFRA 与导出器 sync_public.py 共用（L1-016）。
# python -I 不把脚本目录放进 sys.path，这里显式加入（本目录受信任，防 cwd 影子模块）。
sys.path.insert(0, str(Path(__file__).resolve().parent))
import sync_public  # noqa: E402

PUBLIC_REPO = "TangXuhe219/loy-showdown"
PUBLIC_URL = f"https://github.com/{PUBLIC_REPO}.git"
REMOTE = "_public_pr"


def run(cmd: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, cwd=REPO_ROOT, capture_output=True, shell=False, **kw)


def die(msg: str, code: int = 1) -> "None":
    print(f"[fail] {msg}", file=sys.stderr)
    raise SystemExit(code)


def ensure_remote() -> None:
    if run(["git", "remote", "get-url", REMOTE]).returncode != 0:
        run(["git", "remote", "add", REMOTE, PUBLIC_URL]).check_returncode()


def in_l1_domain(path: str) -> bool:
    for d in sync_public.CODE_DIRS:
        if path == d or path.startswith(d + "/"):
            return True
    return path in sync_public.ROOT_FILES


def exists_at(oid: str, path: str) -> bool:
    return run(["git", "cat-file", "-e", f"{oid}:{path}"]).returncode == 0


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="公开仓 PR 回灌到私有仓（细粒度入库流）")
    ap.add_argument("--pr", type=int, required=True, help="公开仓 PR 号（须已合入）")
    ap.add_argument("--dry-run", action="store_true", help="只打印计划，不改任何东西")
    ap.add_argument("--force", action="store_true", help="目标文件有未提交改动也强行覆盖（慎用）")
    args = ap.parse_args(argv)

    # ── 1. PR 元数据（只认 MERGED；文件清单取自 GitHub，不依赖合并方式）──
    view = run([
        "gh", "pr", "view", str(args.pr), "--repo", PUBLIC_REPO,
        "--json", "state,mergeCommit,title,url,files",
    ])
    if view.returncode != 0:
        die(f"gh pr view 失败：{view.stderr.decode('utf-8', 'replace').strip()}", 2)
    meta = json.loads(view.stdout)
    if meta.get("state") != "MERGED":
        die(f"PR #{args.pr} 状态为 {meta.get('state')}，只回灌已合入 master 的 PR")
    oid = (meta.get("mergeCommit") or {}).get("oid")
    if not oid:
        die(f"PR #{args.pr} 取不到 mergeCommit（合入信息缺失），无法定位内容")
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

    # ── 3. 取内容 ──
    ensure_remote()
    fetch = run(["git", "fetch", "--no-tags", REMOTE, oid])
    if fetch.returncode != 0:
        die(f"git fetch {oid[:9]} 失败：{fetch.stderr.decode('utf-8', 'replace').strip()}", 2)

    to_checkout: list[str] = []
    to_rm: list[str] = []
    for p in in_domain:
        (to_checkout if exists_at(oid, p) else to_rm).append(p)

    # ── 4. 禁词闸（与 sync 导出闸同词典；公开内容本就该是干净的）──
    for p in to_checkout:
        if p in sync_public.SKIP_SCRUB_FILES:
            continue
        blob = run(["git", "show", f"{oid}:{p}"])
        text = blob.stdout.decode("utf-8", "replace")
        m = sync_public.BAN.search(text) or sync_public.INFRA.search(text)
        if m:
            die(f"{p} 的公开内容含禁词/基建标识「{m.group(0)}」，先在公开仓侧处理再回灌")

    # ── 5. 干净检查（防覆盖未提交改动）──
    if not args.force and (to_checkout or to_rm):
        st = run(["git", "status", "--porcelain", "--"] + to_checkout + to_rm)
        dirty = [ln[3:] for ln in st.stdout.decode("utf-8", "replace").splitlines() if ln.strip()]
        if dirty:
            die(
                "以下文件在私有仓有未提交改动，回灌会覆盖（先 commit / stash，或 --force）：\n"
                + "\n".join(f"  - {d}" for d in dirty)
            )

    # ── 6. 计划输出（dry-run 到此为止）──
    print(f"PR #{args.pr} {title}")
    print(f"  源: {url}  合入提交: {oid[:9]}")
    for p in to_checkout:
        print(f"  [checkout] {p}")
    for p in to_rm:
        print(f"  [rm]       {p}（PR 已删除）")
    for p in skipped:
        print(f"  [skip]     {p}（公开仓自维护域）")
    if args.dry_run:
        print("[dry-run] 未做任何修改")
        return 0

    # ── 7. 落地 + 提交 ──
    for p in to_checkout:
        run(["git", "checkout", oid, "--", p]).check_returncode()
    for p in to_rm:
        rc = run(["git", "rm", "-f", "--quiet", "--", p]).returncode
        if rc != 0:
            # 公开仓删了、私有仓本来就没有（历史分叉）：不算错
            print(f"  [note] {p} 私有仓已不存在，跳过删除")
    msg = (
        f"backport: {title} ({PUBLIC_REPO}#{args.pr})\n\n"
        f"源: {url}\n"
        f"合入提交: {oid}\n"
        f"经 tools/opensource/backport_pr.py 回灌（细粒度入库流，BRANCHING.md §6）。\n"
    )
    # 显式留痕（l1_owner_guard 2026-12-06 后要求）：回灌是 L1 路径私有提交的唯一合法形态
    import os
    env = dict(os.environ)
    env.setdefault("LOY_ALLOW_PRIVATE_L1", f"backport PR#{args.pr}")
    paths = to_checkout + to_rm
    commit = subprocess.run(
        ["git", "commit", "-m", msg, "--"] + paths,
        cwd=REPO_ROOT, shell=False, env=env,
    )
    if commit.returncode != 0:
        die("git commit 失败（闸失败或无变更？见上方输出）", 2)

    # ── 8. 验证建议（按改动顶层域给；不自动跑）──
    tops = {p.split("/", 1)[0] for p in in_domain}
    hints = []
    if "core" in tops:
        hints.append("cd core && cargo test -p battle-core")
    if "desktop" in tops:
        hints.append("cd desktop && pnpm -r test（或 tsc 相关闸）")
    if "android" in tops:
        hints.append("cd android && ./gradlew test（或 compileDebugKotlin）")
    if not hints:
        hints.append("python -I tools/guards/run_gates.py")
    print(f"[done] 已回灌 {len(paths)} 个文件并提交。建议验证：")
    for h in hints:
        print(f"  - {h}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
