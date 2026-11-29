#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""清理 game_pet_id 重复（2026-11-22 图鉴补齐后的 26 组冲突）。

**背景**：`import_bindata_v37.py --dex-only` 补进 73 个图鉴形态后，`backfill_fk_v37.py`
按 (pokedex_no, pet_name, form_name) 回填 `game_pet_id`，出现 26 个 gid 被两行占用；
`export_server_conf_map.py` 直接 abort（seed 面脏数据）。

两类的正确处置（判据 = pak `PETBASE_CONF` 该 gid 的 `form` 字段，唯一真值）：

1. **同类重复（pak form 非空，DB 既有行 form='' + 新行 form=该值）**
   两者是同一形态的两种写法（官方把默认形态具名了，如 3070 护主犬＝「本来的样子」）。
   → 保留既有行（`form_uid` 被 pets.json / 阵容码引用），把它的 `form_name`
   校正为 pak 值；删除新导入的重复行。form_uid 不变、gid 保留。

2. **历史错填（pak form 为空，DB 有 pak form='' 的新行 + 既有变体行）**
   pak 里不存在该变体的 base（如「钻石蜗 西瓜碧玺的样子」无 base）→ 既有变体行
   `game_pet_id` 置 NULL（登记 DBT-DATA-*：待 bwiki/pak 再确认），gid 归 pak 真实行。

幂等：处理完再无重复 gid 即空跑；只动上述两类，其余重复形态直接报错不猜。

用法：
    python tools/fix_dup_game_pet_id.py --dry-run
    python tools/fix_dup_game_pet_id.py
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / "assets" / "seed_data" / "seed_rust.db"
DEFAULT_BINDATA = Path(r"D:/pak_unpack_test/parsed_s5d/NRC/Content/ScriptC/Data/Bin/BinDataCompressed")


def load_petbase(bindata: Path) -> dict:
    path = bindata / "PETBASE_CONF.json"
    doc = json.loads(path.read_text(encoding="utf-8"))
    rows = doc.get("RocoDataRows") if isinstance(doc, dict) else None
    if not isinstance(rows, dict):
        raise SystemExit(f"结构非预期：{path}")
    return rows


def main() -> int:
    ap = argparse.ArgumentParser(description="清理 game_pet_id 重复（两类：同类重复合并 / 历史错填置空）")
    ap.add_argument("--db", default=str(DEFAULT_DB), help=f"SQLite 路径（默认 {DEFAULT_DB}）")
    ap.add_argument("--bindata", default=str(DEFAULT_BINDATA), help="BinData 目录")
    ap.add_argument("--dry-run", action="store_true", help="只预览不写入")
    args = ap.parse_args()

    petbase = load_petbase(Path(args.bindata))
    conn = sqlite3.connect(args.db)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    dups = cur.execute(
        "SELECT game_pet_id, COUNT(*) AS n FROM pet_forms WHERE game_pet_id IS NOT NULL"
        " GROUP BY game_pet_id HAVING n > 1"
    ).fetchall()

    merges: list[tuple[str, str, str]] = []   # (keep_uid, new_form_name, drop_uid)
    nulls: list[tuple[str, int]] = []          # (uid, gid)
    manual: list[str] = []
    ROMAN_FULL = set(range(0x2160, 0x2180))    # Ⅰ..Ⅻ 等全角罗马数字

    def _has_full_roman(s: str) -> bool:
        return any(ord(ch) in ROMAN_FULL for ch in s)

    for d in dups:
        gid = int(d["game_pet_id"])
        pak = petbase.get(str(gid)) or {}
        pak_form = pak.get("form") or ""
        rows = cur.execute(
            "SELECT form_uid, pet_name, form_name FROM pet_forms WHERE game_pet_id = ?", (gid,)
        ).fetchall()
        blanks = [r for r in rows if not r["form_name"]]
        filled = [r for r in rows if r["form_name"]]
        # 3. 全角/半角罗马数字重复（3411 权杖-Ⅴ vs 权杖-V / 3546 圣剑-Ⅹ vs 圣剑-X）：
        #    用户 2026-09-13 裁定「统一为全角（与 form_name 一致）」⇒ 保留全角行、
        #    删半角重复行；gid 归全角行（pak 名为半角，展示口径仍按用户裁定）。
        if (not pak_form and len(blanks) == 2
                and _has_full_roman(blanks[0]["pet_name"]) != _has_full_roman(blanks[1]["pet_name"])):
            full = [r for r in blanks if _has_full_roman(r["pet_name"])][0]
            half = [r for r in blanks if not _has_full_roman(r["pet_name"])][0]
            merges.append((full["form_uid"], full["pet_name"], half["form_uid"]))
            continue
        if pak_form and len(blanks) == 1 and len(filled) == 1 and filled[0]["form_name"] == pak_form:
            merges.append((blanks[0]["form_uid"], pak_form, filled[0]["form_uid"]))
        elif not pak_form and len(blanks) == 1 and filled:
            for r in filled:
                nulls.append((r["form_uid"], gid))
        else:
            manual.append(f"gid={gid} pak_form={pak_form!r} rows={[dict(r) for r in rows]}")

    print(f"重复 gid {len(dups)} 组：合并 {len(merges)}，置空 {len(nulls)}，需人工 {len(manual)}")
    for keep, name, drop in merges:
        print(f"  [合并] gid 行 → 保留 {keep}（form_name→{name!r}），删 {drop}")
    for uid, gid in nulls:
        print(f"  [置空] {uid} 的 game_pet_id={gid}（pak 无该变体 base）")
    for m in manual:
        print(f"  [人工] {m}")

    if manual:
        print("存在需人工判定的组，本次不写入（先解决 [人工] 行）", file=sys.stderr)
        return 2
    if args.dry_run:
        print("[dry-run] 未写入")
        return 0

    try:
        conn.execute("BEGIN")
        for keep_uid, name, drop_uid in merges:
            # 顺序很重要：先删重复行，再改保留行的 form_name，否则会撞
            # UNIQUE(pokedex_no, pet_name, form_name)（重复行已占用目标 form_name）。
            cur.execute("DELETE FROM pet_forms WHERE form_uid = ?", (drop_uid,))
            cur.execute("UPDATE pet_forms SET form_name = ? WHERE form_uid = ?", (name, keep_uid))
        for uid, _gid in nulls:
            cur.execute("UPDATE pet_forms SET game_pet_id = NULL WHERE form_uid = ?", (uid,))
        conn.commit()
    except Exception as exc:  # noqa: BLE001
        conn.execute("ROLLBACK")
        print(f"写入失败，已回滚: {exc}", file=sys.stderr)
        return 1
    finally:
        conn.close()
    print(f"完成：合并 {len(merges)} 组、置空 {len(nulls)} 行")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
