#!/usr/bin/env python3
"""ADR-345 · 面板真值回放门禁编排器（Rust 回放 + TS 六类不变量）。

## 为什么存在

面板消费链缺陷（局11 敌我串侧 / 局12 名单串档/号位错序/占位名）此前只能靠
用户开真实对局暴露（30 天 fix:verify = 501:30）。本工具把两层回放串成一跑：

1. **Rust 层**（`desktop/src-tauri/src/assistant_protocol_capture/panel_replay.rs`）：
   本机 battle_ledger 全量账本 → 同一语义分发 → tick 流 + 事实表（`_tmp_panel_replay/`）；
2. **TS 层**（`tests/panelTruthReplay.test.ts`，全量模式）：tick 流 → 真实
   `protocolTruthFeed` → 六类不变量棘轮（`tolerance.json` 基线，新增违例即红）。

## 用法

```
python tools/truth/replay_panel_truth.py          # 全量跑 + 汇总
python tools/truth/replay_panel_truth.py --check  # 同上（闸口径：结果必须 PASS）
```

退出码（三态，与 tools/replay_corpus.py 同约定）：
- `0` PASS（Rust 回放成功 + TS 六项均在基线内）
- `1` FAIL（回放报错 / 编译断点 / 六项任一超基线）
- `3` **UNVERIFIED**（本机无账本数据 / 工具不可用——**禁止**当 PASS）

## 安全边界

两处子进程的 argv 均为**字面量常量**（不接收任何拼接输入，`shell` 恒 False）；
仓库/包路径一律经 `cwd` 定位。
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "_tmp_panel_replay"
EXIT_PASS, EXIT_FAIL, EXIT_UNVERIFIED = 0, 1, 3


def main() -> int:
    parser = argparse.ArgumentParser(description="ADR-345 面板真值回放门禁（Rust 回放 + TS 六类不变量）")
    parser.add_argument("--check", action="store_true", help="闸口径：非 PASS 即退出 1/3")
    args = parser.parse_args()

    ledger_root = Path(os.environ.get("APPDATA", "")) / "com.loyshowdown.desktop" / "battle_ledger"
    if not ledger_root.is_dir():
        games = 0
    else:
        games = sum(1 for p in ledger_root.iterdir() if p.is_dir() and any(p.glob("*.ndjson")))
    if games == 0:
        print(f"[panel-replay] UNVERIFIED：本机无 battle_ledger 账本（{ledger_root}）")
        return EXIT_UNVERIFIED

    # Windows 的 pnpm 是 .cmd 垫片，CreateProcess 找不到裸名——which 解析后仍是常量路径。
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        print("[panel-replay] UNVERIFIED：pnpm 不在 PATH（先装依赖）")
        return EXIT_UNVERIFIED

    # ── ① Rust 回放（账本 → tick 流；编译断点也在此暴露——cargo check 不编译 cfg(test)） ──
    print(f"[panel-replay] ① Rust 回放 {games} 局 …")
    step1 = subprocess.run(
        ["cargo", "test", "-p", "loy-showdown-desktop", "--lib", "panel_replay", "--", "--ignored", "--nocapture"],
        cwd=str(ROOT / "desktop" / "src-tauri"),
        env={**os.environ},
    )
    if step1.returncode != 0:
        print(f"[panel-replay] FAIL：Rust 回放退出码 {step1.returncode}")
        return EXIT_FAIL

    rust_report = OUT_DIR / "report.json"
    if not rust_report.exists():
        print("[panel-replay] UNVERIFIED：Rust 报告缺失（输出目录异常）")
        return EXIT_UNVERIFIED
    rust = json.loads(rust_report.read_text(encoding="utf-8"))

    # ── ② TS 六类不变量（真实 protocolTruthFeed） ──
    print("[panel-replay] ② TS 消费链六类不变量 …")
    pkg = ROOT / "desktop" / "web" / "packages" / "desktop-app"
    if not (pkg / "node_modules").exists():
        print("[panel-replay] UNVERIFIED：desktop-app 依赖未装（pnpm install 后重跑）")
        return EXIT_UNVERIFIED
    step2 = subprocess.run(
        [pnpm, "run", "test:panel-replay"],
        cwd=str(pkg),
        env={**os.environ, "LOY_PANEL_REPLAY_FULL": "1"},
    )
    if step2.returncode != 0:
        print(f"[panel-replay] FAIL：TS 断言退出码 {step2.returncode}（六项之一超基线或运行异常）")
        return EXIT_FAIL

    ts_report = OUT_DIR / "ts_report.json"
    ts_summary: dict = {}
    if ts_report.exists():
        ts_summary = json.loads(ts_report.read_text(encoding="utf-8")).get("summary", {})

    # ── 汇总 ──
    print(
        "[panel-replay] PASS "
        f"局={rust.get('games')} 帧={rust.get('totalFrames')} "
        f"0x1316局={rust.get('gamesWithEnterLineup')} 0x132c局={rust.get('gamesWithRoster')} | "
        + " ".join(f"{k}={v}" for k, v in ts_summary.items())
    )
    return EXIT_PASS


if __name__ == "__main__":
    sys.exit(main())
