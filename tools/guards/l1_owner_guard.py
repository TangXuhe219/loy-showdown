#!/usr/bin/env python3
"""L1 路径归属闸：阻止在私有仓继续新增客户端/引擎开发（阶段 3 迁移）。

为什么需要它：`docs/OWNERSHIP.md` 规定 L1 路径（android/desktop/packages/tools/scripts
+ core/ 开放层，排除项见 governance.json l1_paths_exclude）的真相源是公开仓；
但「规定」只能靠人记。本闸在 `git commit` 时按**暂存文件**判定，
在错误发生的那一刻提示正确做法（细粒度入库流见 docs/BRANCHING.md §6）。

行为（读 `tools/guards/governance.json`，改配置即改规则）：
- 暂存文件不在 l1_paths（或命中 l1_paths_exclude）⇒ 直接通过；
- 今天 < enforce_from ⇒ 只告警（迁移期，不阻断）；
- 今天 >= enforce_from ⇒ 阻断（exit 1），除非显式 `LOY_ALLOW_PRIVATE_L1="<理由>"`；
  放行会写入 `tools/guards/bypass_log.jsonl`（缺理由按驳回处理）。
  唯一日常豁免形态 = 回灌提交（`tools/opensource/backport_pr.py` 自动置
  `LOY_ALLOW_PRIVATE_L1="backport PR#N"` 留痕）。

用法：作为 `.githooks/pre-commit` 的一步，或手动
    python -I tools/guards/l1_owner_guard.py
"""

from __future__ import annotations

import datetime as dt
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
CONFIG = ROOT / "tools" / "guards" / "governance.json"
LOG = ROOT / "tools" / "guards" / "bypass_log.jsonl"


def staged_files() -> list[str]:
    out = subprocess.run(
        ["git", "diff", "--cached", "--name-only", "--diff-filter=ACMR"],
        cwd=str(ROOT),
        capture_output=True,
        shell=False,
    ).stdout.decode("utf-8", "replace")
    return [line.strip() for line in out.splitlines() if line.strip()]


def main() -> int:
    cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
    paths = tuple(cfg.get("l1_paths", ()))
    excludes = tuple(cfg.get("l1_paths_exclude", ()))
    hits = [
        p for p in staged_files()
        if p.startswith(paths) and not (excludes and p.startswith(excludes))
    ]
    if not hits:
        return 0

    enforce_from = dt.date.fromisoformat(str(cfg.get("enforce_from")))
    today = dt.date.today()
    shown = "\n".join(f"  - {p}" for p in hits[:10])
    more = "" if len(hits) <= 10 else f"\n  … 另 {len(hits) - 10} 个"

    if today < enforce_from:
        print(
            f"[l1-owner] 告警：本次改动触及 L1 路径（真相源=公开仓 {cfg.get('public_repo')}）\n"
            f"{shown}{more}\n"
            f"[l1-owner] 迁移期（{enforce_from} 前）不阻断；请优先把同类改动提到公开仓。",
            file=sys.stderr,
        )
        return 0

    reason = (os.environ.get(cfg.get("override_env", "LOY_ALLOW_PRIVATE_L1")) or "").strip()
    if reason:
        with LOG.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps({
                "ts": dt.datetime.now().isoformat(timespec="seconds"),
                "gate": "l1_owner_guard",
                "reason": reason,
                "files": hits,
            }, ensure_ascii=False) + "\n")
        print(f"[l1-owner] 已按显式理由放行（已留痕）：{reason}", file=sys.stderr)
        return 0

    print(
        f"[l1-owner] 阻断：L1 路径的真相源是公开仓 {cfg.get('public_repo')}。\n"
        f"{shown}{more}\n"
        f"[l1-owner] 正确做法（细粒度入库流，BRANCHING.md §6）：在公开仓开 PR → 合并 →\n"
        f"           回到本仓跑 python -I tools/opensource/backport_pr.py --pr <N>\n"
        f"[l1-owner] 确需在本仓临时改动（发布编排/紧急修）：\n"
        f"           {cfg.get('override_env', 'LOY_ALLOW_PRIVATE_L1')}=\"<理由>\" git commit ...",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
