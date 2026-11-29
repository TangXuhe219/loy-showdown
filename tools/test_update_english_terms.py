#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P4 冒烟测试：构造临时权威库（schema 子集 + 3 行中文种子），调用 update_english_terms 验证写库。"""
import os
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent  # loy_showdown/
SCRIPT = ROOT / "tools" / "update_english_terms.py"
YAML = ROOT / "tools" / "i18n" / "en_terms.yaml"


def make_db(path: Path) -> None:
    conn = sqlite3.connect(str(path))
    conn.executescript(
        """
        CREATE TABLE term_glossaries (
            id INTEGER PRIMARY KEY,
            term TEXT NOT NULL UNIQUE,
            definition TEXT NOT NULL,
            uid TEXT DEFAULT '',
            alias TEXT DEFAULT '',
            term_en TEXT DEFAULT '',
            definition_en TEXT DEFAULT '',
            alias_en TEXT DEFAULT ''
        );
        CREATE TABLE skills (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            name_en TEXT DEFAULT '',
            description_en TEXT DEFAULT ''
        );
        CREATE TABLE resonance_magics (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            name_en TEXT DEFAULT '',
            description_en TEXT DEFAULT ''
        );
        """
    )
    # 种子：3 行中文（uid 对应 YAML 前两条 + 一条不存在的 uid）
    conn.execute(
        "INSERT INTO term_glossaries (id, term, definition, uid) VALUES (1, '中毒', '回合结束损失血量', 'desc_1001')"
    )
    conn.execute(
        "INSERT INTO term_glossaries (id, term, definition, uid) VALUES (2, '灼烧', '回合结束损失血量且物攻降低', 'desc_1002')"
    )
    conn.execute(
        "INSERT INTO skills (id, name, description) VALUES (7000090, '背刺', '魔法伤害')"
    )
    conn.commit()
    conn.close()


def main() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "test_authoritative.sqlite"
        make_db(db)
        # 用 --allow-draft 放行门禁（本测试种子库仅供机制验证）。
        env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
        r = subprocess.run(
            [sys.executable, str(SCRIPT), "--yaml", str(YAML), "--db", str(db), "--allow-draft"],
            capture_output=True, text=True, encoding="utf-8", env=env,
        )
        print(r.stdout)
        if r.returncode != 0:
            print("STDERR:", r.stderr)
            return r.returncode
        # 验证：desc_1001 应更新为 Poison（存在行）、desc_1002 更新 Burn、
        # 技能 7000090 更新 Backstab；其余大量关联键 missing（统计已打印）。
        conn = sqlite3.connect(str(db))
        rows = conn.execute(
            "SELECT uid, term_en FROM term_glossaries WHERE uid IN ('desc_1001','desc_1002') ORDER BY uid"
        ).fetchall()
        print("term_glossaries 写库结果:", rows)
        assert rows == [("desc_1001", "Poison"), ("desc_1002", "Burn")], rows
        sk = conn.execute("SELECT name_en FROM skills WHERE id = 7000090").fetchone()
        print("skills 写库结果:", sk)
        assert sk == ("Backstab",), sk
        conn.close()
        print("P4 smoke test PASSED")
        return 0


if __name__ == "__main__":
    sys.exit(main())
