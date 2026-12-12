#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""精灵数据更新后的派生评分重算入口（ADR-249 D3 / ADR-111 SOP）。

一条命令跑完：
  1. `cargo run -p data-pipeline --bin pet_rating_gen`（全量重算 699 形态 / 634 技能；
     写 skill_scores / pet_dimension_scores / evaluation_engine_ranking / type_combo_scores）；
  2. `python tools/check_pet_derived_coverage.py` 复核覆盖完整（种子每个 form_uid /
     技能 id 都有产物行）。

用途（固定步骤）：任何新增精灵/形态/技能、或改种族值/技能效果/克制表之后，
先跑本脚本，再把 `assets/seed_data/` 的四个产物与种子一并提交；pre-commit 闸
`pet_derived_coverage` 会拦住「只提交种子、没提交重算产物」。

后续（本脚本不代跑）：
- Web：`pnpm --filter @loyshowdown/web-app build`（prebuild 会 sync public/data）；
- Windows：复用 Web 源，重打安装器；
- Android：重打 APK（assets/seed_data 为打包期快照）。

用法：
  python tools/update_pet_derived.py            # 重算 + 覆盖检查
  python tools/update_pet_derived.py --check    # 只检查（不重算）
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CORE = ROOT / "core"
CHECK = ROOT / "tools" / "check_pet_derived_coverage.py"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="只跑覆盖检查，不重算")
    args = ap.parse_args()

    if not args.check:
        print("[pet-derived] $ cargo run -p data-pipeline --bin pet_rating_gen")
        rc = subprocess.run(
            ["cargo", "run", "-p", "data-pipeline", "--bin", "pet_rating_gen"],
            cwd=CORE,
            check=False,
        ).returncode
        if rc != 0:
            print(f"[pet-derived] 重算失败（exit={rc}）", file=sys.stderr)
            return rc

    print("[pet-derived] $ python tools/check_pet_derived_coverage.py")
    rc = subprocess.run(
        [sys.executable, "-I", str(CHECK)],
        cwd=ROOT,
        check=False,
    ).returncode
    if rc != 0:
        return rc

    print(
        "[pet-derived] 完成。下一步：\n"
        "  - 把 assets/seed_data/{pet_dimension_scores,skill_scores,evaluation_engine_ranking,type_combo_scores}.json\n"
        "    与 seed 变更一并暂存/提交（pre-commit 闸 pet_derived_coverage 会复核）；\n"
        "  - Web: pnpm --filter @loyshowdown/web-app build；Windows: 重打安装器；Android: 重打 APK。"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
