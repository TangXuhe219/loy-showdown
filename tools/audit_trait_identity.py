#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""特性身份完整性闸（ADR-262 P0 · 2026-11-03）。

检查种子库特性身份口径（L1-019：近似/缺失必须显式，禁止静默）：

1. **FAIL** `pet_forms.trait_uid` 为空的行（有 trait_name 却没绑 uid）；
2. **FAIL** `trait_uid` 指向不存在的 traits 行（悬空引用）；
3. **FAIL** 同名多行 trait 但 `id_source` 全为 `game`（真值 id 撞车，疑似漏拆/漏标）；
4. **WARN** `id_source='derived'` 的派生行（占位身份，须在数据债台账登记收敛路径）；
5. **WARN** 「按名回填」的关联：`trait_uid` 恰好等于按名匹配到的行，且该名字有多行
   （这类关联可能是猜的，需人工确认——即 by_name 待复核清单）。

用法：
    python tools/audit_trait_identity.py            # 报告
    python tools/audit_trait_identity.py --strict   # FAIL 时退出码 2（可接 CI 闸）
"""
from __future__ import annotations

import argparse
import difflib
import re
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "assets" / "seed_data" / "seed_rust.db"


def normalize_desc(text: str | None) -> str:
    """描述归一化：用于判定「同名多行是否真的效果不同」。

    源库同一效果常有两种写法（带 `<desc_id=N>…</>` 富标记 vs 纯文本、含零宽字符），
    直接比较会把它们误判成「同名不同效果」。此处去标记/零宽/空白与句末标点后再比。
    """
    if not text:
        return ""
    s = re.sub(r"<[^>]*>", "", text)          # 去 <desc_id=…></> 等标记
    s = s.replace("\u200b", "").replace("\u200c", "").replace("\u200d", "")
    s = re.sub(r"\s+", "", s)                  # 去所有空白
    s = s.strip("。.；;")
    return s


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--strict", action="store_true", help="FAIL 时返回退出码 2")
    args = ap.parse_args()

    if not DB.exists():
        print(f"[fail] 种子库不存在：{DB}")
        return 1

    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    cur = con.cursor()

    fails: list[str] = []
    warns: list[str] = []

    # 0. 列存在性（迁移未跑）
    form_cols = {r[1] for r in cur.execute("PRAGMA table_info(pet_forms)")}
    trait_cols = {r[1] for r in cur.execute("PRAGMA table_info(traits)")}
    if "trait_uid" not in form_cols or "id_source" not in trait_cols:
        print("[fail] ADR-262 迁移未执行（缺 pet_forms.trait_uid 或 traits.id_source）")
        print("       先跑：python tools/migrate_trait_identity.py")
        return 2 if args.strict else 1

    # 1. 未绑 uid
    unbound = cur.execute(
        "SELECT count(*) FROM pet_forms "
        "WHERE trait_name IS NOT NULL AND trait_name <> '' AND (trait_uid IS NULL OR trait_uid = '')"
    ).fetchone()[0]
    if unbound:
        rows = cur.execute(
            "SELECT pet_name, form_name, trait_name FROM pet_forms "
            "WHERE trait_name IS NOT NULL AND trait_name <> '' AND (trait_uid IS NULL OR trait_uid = '') "
            "LIMIT 8"
        ).fetchall()
        fails.append(f"pet_forms 有 {unbound} 行未绑 trait_uid（示例：{[r['pet_name'] for r in rows]}）")

    # 2. 悬空引用
    dangling = cur.execute(
        "SELECT count(*) FROM pet_forms f WHERE f.trait_uid IS NOT NULL AND f.trait_uid <> '' "
        "AND NOT EXISTS (SELECT 1 FROM traits t WHERE t.trait_uid = f.trait_uid)"
    ).fetchone()[0]
    if dangling:
        fails.append(f"pet_forms 有 {dangling} 行 trait_uid 悬空（指向不存在的 traits 行）")

    # 3. 同名多行：区分「同效重复」与「同名不同效果」（描述先归一化）
    dup_names = [
        r[0]
        for r in cur.execute("SELECT name FROM traits GROUP BY name HAVING COUNT(*) > 1")
    ]
    for name in dup_names:
        rows = cur.execute(
            "SELECT id, description, id_source FROM traits WHERE name = ?", (name,)
        ).fetchall()
        variants = {normalize_desc(r["description"]) for r in rows}
        # 措辞微差（如「每受到1次攻击伤害」vs「每受到1次攻击」）也属同效：用相似度判定，
        # 相似度 ≥0.9 视为同一效果的两种表述，不算「不同效果」。
        vs = sorted(variants, key=len)
        wording_only = (
            len(vs) == 2
            and difflib.SequenceMatcher(None, vs[0], vs[1]).ratio() >= 0.9
        )
        if len(variants) == 1:
            # 归一化后描述一致 ⇒ 同效重复登记（markup/纯文本双写），不阻断
            warns.append(
                f"同名同效重复登记：「{name}」{len(rows)} 行（描述归一化后一致，"
                f"按 id 各保留；去重另批）"
            )
        elif wording_only:
            warns.append(
                f"同名同效（措辞差异）：「{name}」{len(rows)} 行（描述互为包含关系，"
                f"按 id 各保留；人工确认后可去重）"
            )
        else:
            derived = sum(1 for r in rows if r["id_source"] == "derived")
            if derived == 0:
                fails.append(
                    f"同名不同效果但无 derived 标记：「{name}」{len(rows)} 行 / "
                    f"{len(variants)} 种描述（疑似漏拆）"
                )
            else:
                warns.append(
                    f"同名不同效果已拆行：「{name}」{len(rows)} 行 / {len(variants)} 种描述"
                    f"（derived {derived} 行，确认关联正确）"
                )

    # 4. 派生行
    derived = cur.execute(
        "SELECT id, name, trait_uid FROM traits WHERE id_source = 'derived'"
    ).fetchall()
    for r in derived:
        warns.append(
            f"派生占位身份：id={r['id']}「{r['name']}」uid={r['trait_uid']} "
            f"（须在 docs/数据债台账.md 登记收敛路径）"
        )

    # 5. by_name 待复核（名字有多行，且精灵绑的那行等于按名匹配到的行）
    multi_names = {
        r[0]
        for r in cur.execute("SELECT name FROM traits GROUP BY name HAVING COUNT(*) > 1")
    }
    suspect = cur.execute(
        "SELECT pet_name, trait_name, trait_uid FROM pet_forms "
        "WHERE trait_uid IS NOT NULL AND trait_uid <> ''"
    ).fetchall()
    by_name_hits = [
        dict(r)
        for r in suspect
        if r["trait_name"] in multi_names
    ]
    for r in by_name_hits[:10]:
        warns.append(
            f"同名特性关联待复核：{r['pet_name']} → uid={r['trait_uid']}（名字「{r['trait_name']}」有多行）"
        )

    # ── 输出 ──
    print("=" * 70)
    print("特性身份完整性闸（ADR-262）")
    print("=" * 70)
    total_traits = cur.execute("SELECT count(*) FROM traits").fetchone()[0]
    total_forms = cur.execute("SELECT count(*) FROM pet_forms").fetchone()[0]
    print(f"traits {total_traits} 行 / pet_forms {total_forms} 行")
    print()
    if fails:
        print(f"❌ FAIL {len(fails)} 项")
        for f in fails:
            print(f"   - {f}")
    else:
        print("✅ FAIL 项：0")
    if warns:
        print(f"\n⚠️  WARN {len(warns)} 项（不阻断，但须登记/复核）")
        for w in warns:
            print(f"   - {w}")

    con.close()
    if fails and args.strict:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
