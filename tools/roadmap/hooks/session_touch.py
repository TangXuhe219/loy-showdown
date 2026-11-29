#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""兼容 shim：路线图工具已迁至 roadmap-kit（RM-ARCH-005，提交 `008ffc7b8`）。

**为什么这个文件还在**：迁移提交（2026-11-10 06:24）清空了本目录，但**在此之前启动的
会话**内存里仍持有旧钩子命令（`tools/roadmap/hooks/session_touch.py --mode finalize ...`），
于是每次 Stop 都报 `can't open file ... session_touch.py`，把每轮结束都染红。

本文件**只做转发，零逻辑**：把 argv 原样交给
`<ROADMAP_KIT_DIR>/roadmap/hooks/session_touch.py`（默认 `D:/VScodeWorkspace/roadmap-kit`）。
不复制任何采集/归属/落账逻辑——那会变成第二个实现（L1-016）。

**删除条件（写在这里，防它变成永久债）**：所有在 06:24 之前启动的会话重启完毕即可删。
新配置（`~/.zcode/cli/config.json` 的 Stop/PostToolUse）只指向 roadmap-kit。

钩子纪律（与正式实现一致）：**永远退出 0**、stdout 不输出任何东西。
"""

from __future__ import annotations

import os
import runpy
import sys
from pathlib import Path


def _target() -> Path:
    kit = os.environ.get("ROADMAP_KIT_DIR") or "D:/VScodeWorkspace/roadmap-kit"
    return Path(kit) / "roadmap" / "hooks" / "session_touch.py"


def main() -> int:
    target = _target()
    if not target.is_file():
        return 0                    # 迁移目标不在（换机/换路径）⇒ 静默跳过，不阻断对话
    sys.argv = [str(target)] + sys.argv[1:]
    runpy.run_path(str(target), run_name="__main__")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception:
        raise SystemExit(0)
