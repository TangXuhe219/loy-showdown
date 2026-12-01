#!/usr/bin/env python3
"""ADR-434 全部验证闸的唯一入口（`python -I tools/proofs/run_all.py`）。

## 为什么

`check_candidates` / `count_domain_compare` / `tick_ratio_report` / `heal_check` 此前是
四个独立脚本，靠人记得跑。本入口按「先重生成派生数据 → 再依次过闸」的顺序串起来，
任一 FAIL 即整体非零退出，可直接接 pre-commit / CI。

## 顺序（有依赖，不能打乱）

1. `build_events_full.py` —— 重生成 `events_full.jsonl`（下游 `heal_check` 依赖它）；
2. `extract_observations.py` —— 重生成 `casts.jsonl`（下游对拍/检查器依赖它）；
3. `count_domain_compare.py` —— 引擎段数对拍（写 explore 明细）；
4. `count_domain_baseline.py` —— 基线快照（仅在 3 通过时落盘）；
5. `check_candidates.py` —— 纯协议断言（7 组）；
6. `tick_ratio_report.py --check` —— DOT tick（毒/灼烧 × 克制）；
7. `heal_check.py --check` —— 治疗量。

## 用法

```
python -I tools/proofs/run_all.py            # 全跑
python -I tools/proofs/run_all.py --fast     # 跳过 1/2 重生成（用现有派生数据）
```
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PROOFS = ROOT / "tools" / "proofs"

# (脚本, 参数, 说明)
STEPS = [
    ("build_events_full.py", [], "重生成全量事件流"),
    ("extract_observations.py", [], "重生成观测（含 hp_gain）"),
    ("count_domain_compare.py", [], "引擎段数对拍"),
    ("count_domain_baseline.py", [], "基线快照"),
    ("check_candidates.py", [], "纯协议断言 7 组"),
    ("tick_ratio_report.py", ["--check"], "DOT tick × 属性克制"),
    ("heal_check.py", ["--check"], "治疗量"),
]
REGEN_STEPS = 2


def main() -> int:
    parser = argparse.ArgumentParser(description="ADR-434 全部验证闸")
    parser.add_argument("--fast", action="store_true", help="跳过派生数据重生成")
    parser.add_argument("--only", default=None, help="只跑匹配的步骤（子串）")
    args = parser.parse_args()

    steps = STEPS[REGEN_STEPS:] if args.fast else STEPS
    if args.only:
        steps = [s for s in steps if args.only in s[0]]

    failures = []
    for index, (script, extra, label) in enumerate(steps, 1):
        path = PROOFS / script
        if not path.is_file():
            print(f"[{index}/{len(steps)}] 跳过 {script}（文件不存在）")
            continue
        started = time.time()
        proc = subprocess.run(
            [sys.executable, "-I", "-X", "utf8", str(path), *extra],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            cwd=str(ROOT),
            timeout=1800,
            check=False,
        )
        elapsed = time.time() - started
        status = "PASS" if proc.returncode == 0 else "FAIL"
        print(f"[{index}/{len(steps)}] {status} {script} — {label}（{elapsed:.1f}s, rc={proc.returncode}）")
        tail = [line for line in (proc.stdout or "").splitlines() if line.strip()][-4:]
        for line in tail:
            print(f"      {line}")
        if proc.returncode != 0:
            failures.append(script)
            for line in (proc.stderr or "").splitlines()[-6:]:
                print(f"      ! {line}")

    print()
    if failures:
        print(f"结果：{len(steps) - len(failures)} 通过 / {len(failures)} 失败 → {failures}")
        return 1
    print(f"结果：{len(steps)} 步全部通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
