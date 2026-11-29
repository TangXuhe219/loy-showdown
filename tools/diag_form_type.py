"""[已弃用] 检查 form_type 和 learn_method 分布，以及首领形态识别问题。

⚠️ DEPRECATED (2026-07-21): 本脚本的功能已由 data_validator.py 的字段完整度面板覆盖。
   请使用: python tools/data_validator.py

运行：python tools/diag_form_type.py
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

DB_PATH = Path(r"D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite")


def main() -> None:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    print("=== form_type 取值分布 ===")
    cur.execute(
        "SELECT form_type, COUNT(*) AS n FROM pet_forms GROUP BY form_type ORDER BY n DESC"
    )
    for r in cur.fetchall():
        print(f"  {r['form_type']!r}: {r['n']}")

    print()
    print("=== form_name 含 '首领' 的形态，按 form_type 分组 ===")
    cur.execute(
        """
        SELECT form_type, form_name, COUNT(*) AS n
        FROM pet_forms
        WHERE form_name LIKE '%首领%'
        GROUP BY form_type, form_name
        ORDER BY n DESC
        """
    )
    for r in cur.fetchall():
        print(f"  form_type={r['form_type']!r}, form_name={r['form_name']!r}: {r['n']}")

    print()
    print("=== form_type=variant 且 种族值=0 的形态 ===")
    cur.execute(
        """
        SELECT pokedex_no, pet_name, form_name, form_type, hp, attack, speed
        FROM pet_forms
        WHERE form_type='variant' AND hp=0
        ORDER BY pokedex_no
        """
    )
    for r in cur.fetchall():
        print(f"  {dict(r)}")

    print()
    print("=== pet_form_skills.learn_method 完整取值分布 ===")
    cur.execute(
        "SELECT learn_method, COUNT(*) AS n FROM pet_form_skills GROUP BY learn_method ORDER BY n DESC"
    )
    for r in cur.fetchall():
        print(f"  {r['learn_method']!r}: {r['n']}")

    print()
    print("=== 检查 seed_data 中的 pets.json 和 skills.json ===")
    seed_dir = Path(r"D:\VScodeWorkspace\loy_showdown\assets\seed_data")
    if seed_dir.exists():
        for f in seed_dir.iterdir():
            print(f"  {f.name}: {f.stat().st_size} bytes")

    conn.close()


if __name__ == "__main__":
    main()
