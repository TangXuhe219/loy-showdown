#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""只读检查 3728「悲鸣的样子」假形态是否已清除（R-20261030-005）。

检查两处：
  1. assets/seed_data/seed.db / seed_rust.db 的 pet_forms.game_pet_id=3728；
  2. core/battle-server/src/data/conf_form_map.json 是否仍含 "3728" 键。

退出码：0 已清除 / 1 仍存在 / 2 输入缺失或查询失败。
"""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DBS = ["assets/seed_data/seed.db", "assets/seed_data/seed_rust.db"]
CONF = ROOT / "core" / "battle-server" / "src" / "data" / "conf_form_map.json"


def main() -> int:
    found: list[str] = []

    for rel in DBS:
        path = ROOT / rel
        if not path.exists():
            print(f"MISSING {rel}")
            return 2
        try:
            con = sqlite3.connect(path)
            try:
                rows = con.execute(
                    "SELECT COUNT(*) FROM pet_forms WHERE game_pet_id=3728"
                ).fetchone()[0]
            finally:
                con.close()
        except sqlite3.Error as exc:
            print(f"ERROR {rel}: {exc}")
            return 2
        print(f"{rel}: game_pet_id=3728 rows={rows}")
        if rows:
            found.append(rel)

    if not CONF.exists():
        print(f"MISSING {CONF.relative_to(ROOT)}")
        return 2
    text = CONF.read_text(encoding="utf-8")
    has_key = '"3728"' in text
    print(f"{CONF.relative_to(ROOT)}: contains \"3728\"={has_key}")
    if has_key:
        found.append(str(CONF.relative_to(ROOT)))

    if found:
        print("FAIL: 3728 仍存在于 " + ", ".join(found))
        return 1
    print("OK: 3728 已从种子库与内嵌映射清除")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
