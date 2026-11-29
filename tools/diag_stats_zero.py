"""[已弃用] 检查种族值异常：<= 0 的形态会导致 calculatePetStats 抛 ArgumentError。

⚠️ DEPRECATED (2026-07-21): 本脚本的功能已由 data_validator.py 的交叉比对覆盖。
   新脚本对比 pak vs DB 种族值，可同时发现零值和差异。
   请使用: python tools/data_validator.py

运行：python tools/diag_stats_zero.py
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

DB_PATH = Path(r"D:\VScodeWorkspace\loy_showdown\.dev_data\loy_showdown.sqlite")


def main() -> None:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    print("=== 种族值 <= 0 的形态 ===")
    cur.execute(
        """
        SELECT pokedex_no, pet_name, form_name, form_type,
               hp, attack, magic_attack, defense, magic_defense, speed
        FROM pet_forms
        WHERE hp <= 0 OR attack <= 0 OR magic_attack <= 0
           OR defense <= 0 OR magic_defense <= 0 OR speed <= 0
        ORDER BY pokedex_no
        """
    )
    rows = cur.fetchall()
    print(f"共 {len(rows)} 个形态种族值 <= 0")
    for r in rows[:30]:
        print(f"  {dict(r)}")

    print()
    print("=== 种族值最小/最大值统计 ===")
    for col in [
        "hp", "attack", "magic_attack", "defense", "magic_defense", "speed",
    ]:
        cur.execute(f"SELECT MIN({col}) AS m, MAX({col}) AS mx FROM pet_forms")
        r = cur.fetchone()
        print(f"  {col}: min={r['m']}, max={r['mx']}")

    print()
    print("=== hp=0 的形态 ===")
    cur.execute(
        "SELECT pokedex_no, pet_name, form_type, hp FROM pet_forms WHERE hp = 0"
    )
    for r in cur.fetchall():
        print(f"  {dict(r)}")

    print()
    print("=== attack=0 的形态 ===")
    cur.execute(
        "SELECT pokedex_no, pet_name, form_type, attack FROM pet_forms WHERE attack = 0"
    )
    for r in cur.fetchall():
        print(f"  {dict(r)}")

    print()
    print("=== speed=0 的形态 ===")
    cur.execute(
        "SELECT pokedex_no, pet_name, form_type, speed FROM pet_forms WHERE speed = 0"
    )
    for r in cur.fetchall():
        print(f"  {dict(r)}")

    print()
    print("=== defense=0 的形态 ===")
    cur.execute(
        "SELECT pokedex_no, pet_name, form_type, defense FROM pet_forms WHERE defense = 0"
    )
    for r in cur.fetchall():
        print(f"  {dict(r)}")

    print()
    print("=== magic_defense=0 的形态 ===")
    cur.execute(
        "SELECT pokedex_no, pet_name, form_type, magic_defense FROM pet_forms WHERE magic_defense = 0"
    )
    for r in cur.fetchall():
        print(f"  {dict(r)}")

    print()
    print("=== 诊断完成 ===")
    conn.close()


if __name__ == "__main__":
    main()
