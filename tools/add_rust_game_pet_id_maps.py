#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
为 seed_rust.db 补 game_pet_id_maps 表（2026-08-27）。

背景（系统级映射缺失根因）：
- Flutter 参考端阵容码导入/导出一律经 `game_pet_id_maps` 表
  （game_base_conf_id ↔ local_pet_form_uid）做映射；同一形态可能挂多个
  游戏别名 ID（NPC 版 / 玩家版，is_player_version 区分），玩家版数值更大。
- 而 Android/Rust 此前直查 `pet_forms.game_pet_id` 列，该列值为 pak
  baseConfId（部分形态），与阵容码 baseConfId 不同命名空间 → 真实游戏
  阵容码导入时精灵全部判为「未知映射」（用户实测 6/6 缺失）。

本脚本：
1. 将 `pet_forms.game_pet_id` 还原为权威源 seed.db 的 pet_forms.gamePetId
   （撤销此前一次错误的列覆盖尝试，见 git 无历史、二进制资产不可回滚）。
2. 从 seed.db 复制 game_pet_id_maps 全表（592 行）到 seed_rust.db。
   Rust `query_pet_by_game_id` / `query_game_base_conf_id_by_local`
   将改为经此表映射（对齐 Flutter findLocalPetFormUidByGameId /
   findGameBaseConfIdByLocal）。

单事务执行，异常回滚。用法：python tools/add_rust_game_pet_id_maps.py [--dry-run]
"""
import os
import sqlite3
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SEED_DB = os.path.join(ROOT, "assets", "seed_data", "seed.db")        # 权威源
RUST_DB = os.path.join(ROOT, "assets", "seed_data", "seed_rust.db")   # 目标库

DDL = """
CREATE TABLE IF NOT EXISTS game_pet_id_maps (
    game_base_conf_id INTEGER NOT NULL,
    local_pet_form_uid TEXT NOT NULL,
    is_player_version INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_game_pet_id_maps_game ON game_pet_id_maps(game_base_conf_id);
CREATE INDEX IF NOT EXISTS idx_game_pet_id_maps_form ON game_pet_id_maps(local_pet_form_uid);
"""


def main() -> bool:
    dry_run = "--dry-run" in sys.argv
    for p in (SEED_DB, RUST_DB):
        if not os.path.exists(p):
            print(f"缺失库文件: {p}"); return False
    t0 = time.time()

    src = sqlite3.connect(SEED_DB)
    # 1. 权威映射行
    maps = src.execute(
        "SELECT game_base_conf_id, local_pet_form_uid, is_player_version "
        "FROM game_pet_id_maps"
    ).fetchall()
    # 2. 权威 pet_forms.gamePetId（还原列用）
    src_forms = src.execute("SELECT form_uid, game_pet_id FROM pet_forms").fetchall()
    src.close()
    print(f"权威映射 {len(maps)} 行，pet_forms {len(src_forms)} 行")

    rust = sqlite3.connect(RUST_DB)
    rust.execute("PRAGMA journal_mode=WAL")
    has_table = rust.execute(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='game_pet_id_maps'"
    ).fetchone()[0] > 0
    print(f"seed_rust.db 已有 game_pet_id_maps 表: {has_table}")

    # 还原 pet_forms.game_pet_id（对齐权威源 pet_forms.gamePetId）
    cur = rust.execute("SELECT form_uid FROM pet_forms")
    rust_forms = {r[0] for r in cur.fetchall()}
    restore = [(gpid, fuid) for fuid, gpid in src_forms if fuid in rust_forms]

    if dry_run:
        print(f"[dry-run] 将还原 {len(restore)} 行 game_pet_id，写入映射表 {len(maps)} 行")
        rust.close()
        return True

    try:
        with rust:
            rust.execute("DROP TABLE IF EXISTS game_pet_id_maps")
            rust.executescript(DDL)
            rust.executemany(
                "INSERT INTO game_pet_id_maps (game_base_conf_id, local_pet_form_uid, is_player_version) "
                "VALUES (?,?,?)",
                maps,
            )
            # 还原列：seed_rust 中存在的 form_uid 一律对齐权威源 pet_forms.gamePetId，
            # 撤销此前一次错误的列覆盖尝试（别名多对一冲突）。
            rust.executemany(
                "UPDATE pet_forms SET game_pet_id=? WHERE form_uid=?", restore
            )
        print(f"已写入映射表 {len(maps)} 行，还原列 {len(restore)} 行")
    except Exception as e:
        print(f"失败（已回滚）: {e}")
        rust.close()
        return False
    rust.close()

    # 复核
    rust = sqlite3.connect(RUST_DB)
    n = rust.execute("SELECT COUNT(*) FROM game_pet_id_maps").fetchone()[0]
    rust.close()
    print(f"复核：game_pet_id_maps 行数 {n}（耗时 {time.time()-t0:.1f}s）")
    return n == len(maps)


if __name__ == "__main__":
    sys.exit(0 if main() else 1)
