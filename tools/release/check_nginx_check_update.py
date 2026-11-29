#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""只读检查：nginx 配置保留 /check-update.json 静态 location（R-20261030-008 防回归）。

背景：该 location 曾经从配置里消失，请求落入 location / 反代 8787 → 401。
本检查只读仓库配置，不访问生产；生产是否已 reload 由 verify.py 的 data.check_update 负责。

退出码：0 存在 / 1 缺失 / 2 文件不存在或读取失败。
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONF = ROOT / "deploy" / "nginx" / "loyshowdown.com.conf"
NEEDLE = "location = /check-update.json"


def main() -> int:
    if not CONF.is_file():
        print(f"MISSING {CONF.relative_to(ROOT)}")
        return 2
    try:
        text = CONF.read_text(encoding="utf-8")
    except OSError as exc:
        print(f"ERROR {exc}")
        return 2
    if NEEDLE not in text:
        print(f"FAIL: {CONF.relative_to(ROOT)} 缺少 `{NEEDLE}`")
        return 1
    print(f"OK: {CONF.relative_to(ROOT)} 含 `{NEEDLE}`")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
