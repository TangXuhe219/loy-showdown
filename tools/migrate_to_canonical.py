#!/usr/bin/env python3
"""
SavedTeamSpec → TeamCanonical 数据迁移脚本。

将 user_saved_teams 表的 team_build_spec_json（SavedTeamSpec 旧格式）
转换为 canonical_json（TeamCanonical 新格式），同时处理 user_saved_pet_builds 表。

用法：
  python tools/migrate_to_canonical.py --db sqlite:///path/to/battle_server.db
  python tools/migrate_to_canonical.py --db postgresql://user:pass@host/dbname

依赖：pip install sqlalchemy
"""

import argparse
import json
import sys


def saved_team_to_canonical(old_json: str) -> str:
    """将 SavedTeamSpec JSON 转换为 TeamCanonical JSON。"""
    old = json.loads(old_json)

    slots = []
    for pet in old.get("pets", []):
        skills = []
        for skill_name in pet.get("skill_ids", []):
            skills.append({"id": 0, "name": skill_name})

        slot = {
            "form_uid": pet.get("form_id", ""),
            "pet_name": pet.get("pet_name", ""),
            "form_name": pet.get("form_name", ""),
            "primary_type": "",  # 迁移时无法反查，留空
            "secondary_type": None,
            "nature": pet.get("nature_name", "无修正"),
            "bloodline": pet.get("bloodline", ""),
            "skills": skills,
            "iv": {
                "hp": pet.get("iv_hp", 0),
                "attack": pet.get("iv_attack", 0),
                "magic_attack": pet.get("iv_magic_attack", 0),
                "defense": pet.get("iv_defense", 0),
                "magic_defense": pet.get("iv_magic_defense", 0),
                "speed": pet.get("iv_speed", 0),
            },
            "tags": [],
            "description": pet.get("build_name", ""),
        }
        slots.append(slot)

    canonical = {
        "schema_version": 1,
        "team_uid": old.get("team_uid", ""),
        "name": old.get("team_name", ""),
        "resonance_magic": old.get("resonance_magic"),
        "pack": {
            "family_id": old.get("pack_family_id", ""),
            "version": old.get("pack_version", ""),
        },
        "purpose": old.get("purpose", "selfUse"),
        "slots": slots,
    }

    return json.dumps(canonical, ensure_ascii=False)


def saved_pet_build_to_canonical(row) -> str:
    """将 user_saved_pet_builds 行数据转换为 TeamCanonical JSON（单槽位）。"""
    # 解析技能 ID JSON
    skill_ids_json = row.skill_ids_json or '[]'
    try:
        skill_names = json.loads(skill_ids_json)
    except (json.JSONDecodeError, TypeError):
        skill_names = []

    skills = [{"id": 0, "name": name} for name in skill_names]

    slot = {
        "form_uid": row.form_id or "",
        "pet_name": "",  # 单精灵构建不存储 pet_name
        "form_name": "",
        "primary_type": "",
        "secondary_type": None,
        "nature": row.nature_name or "无修正",
        "bloodline": row.bloodline or "",
        "skills": skills,
        "iv": {
            "hp": row.iv_hp or 0,
            "attack": row.iv_attack or 0,
            "magic_attack": row.iv_magic_attack or 0,
            "defense": row.iv_defense or 0,
            "magic_defense": row.iv_magic_defense or 0,
            "speed": row.iv_speed or 0,
        },
        "tags": [],
        "description": row.build_name or "",
    }

    canonical = {
        "schema_version": 1,
        "team_uid": row.pet_build_uid,
        "name": row.build_name or "",
        "resonance_magic": None,
        "pack": {
            "family_id": row.pack_family_id or "",
            "version": row.pack_version or "",
        },
        "purpose": "selfUse",
        "slots": [slot],
    }

    return json.dumps(canonical, ensure_ascii=False)


def ensure_canonical_column(conn, table_name: str, dialect: str):
    """确保目标表存在 canonical_json 列，不存在则添加。"""
    if dialect == "sqlite":
        # SQLite: 查询 PRAGMA table_info 判断列是否存在
        result = conn.execute(
            text(f"PRAGMA table_info({table_name})")
        )
        columns = [row[1] for row in result.fetchall()]
        if "canonical_json" not in columns:
            conn.execute(
                text(f"ALTER TABLE {table_name} ADD COLUMN canonical_json TEXT")
            )
            print(f"  已添加 canonical_json 列到 {table_name}")
    elif dialect == "postgresql":
        # PostgreSQL: 查询 information_schema 判断列是否存在
        result = conn.execute(
            text(f"SELECT column_name FROM information_schema.columns "
                 f"WHERE table_name='{table_name}' AND column_name='canonical_json'")
        )
        if not result.fetchone():
            conn.execute(
                text(f"ALTER TABLE {table_name} ADD COLUMN canonical_json TEXT")
            )
            print(f"  已添加 canonical_json 列到 {table_name}")


def migrate_user_saved_teams(conn, dialect: str) -> dict:
    """迁移 user_saved_teams 表。"""
    ensure_canonical_column(conn, "user_saved_teams", dialect)

    result = conn.execute(
        text("SELECT id, team_build_spec_json FROM user_saved_teams")
    )
    rows = result.fetchall()
    total = len(rows)
    success = 0
    failed = 0

    for row in rows:
        try:
            canonical = saved_team_to_canonical(row[1])
            conn.execute(
                text("UPDATE user_saved_teams SET canonical_json = :json WHERE id = :id"),
                {"json": canonical, "id": row[0]},
            )
            success += 1
        except Exception as e:
            print(f"  ERROR: user_saved_teams row {row[0]}: {e}", file=sys.stderr)
            failed += 1

    return {"total": total, "success": success, "failed": failed}


def migrate_user_saved_pet_builds(conn, dialect: str) -> dict:
    """迁移 user_saved_pet_builds 表。"""
    ensure_canonical_column(conn, "user_saved_pet_builds", dialect)

    # 使用命名列查询以便通过属性访问
    result = conn.execute(
        text("SELECT id, pet_build_uid, build_name, form_id, "
             "skill_ids_json, nature_name, bloodline, "
             "iv_hp, iv_attack, iv_magic_attack, iv_defense, "
             "iv_magic_defense, iv_speed, "
             "pack_family_id, pack_version "
             "FROM user_saved_pet_builds")
    )
    rows = result.fetchall()
    total = len(rows)
    success = 0
    failed = 0

    for row in rows:
        try:
            canonical = saved_pet_build_to_canonical(row)
            conn.execute(
                text("UPDATE user_saved_pet_builds SET canonical_json = :json WHERE id = :id"),
                {"json": canonical, "id": row[0]},
            )
            success += 1
        except Exception as e:
            print(f"  ERROR: user_saved_pet_builds row {row[0]}: {e}", file=sys.stderr)
            failed += 1

    return {"total": total, "success": success, "failed": failed}


def main():
    parser = argparse.ArgumentParser(
        description="迁移 SavedTeamSpec → TeamCanonical"
    )
    parser.add_argument(
        "--db", required=True,
        help="数据库连接字符串（sqlite:///path 或 postgresql://user:pass@host/dbname）"
    )
    parser.add_argument(
        "--dry-run", action="store_true",
        help="仅预览不实际写入（统计行数，不执行 UPDATE）"
    )
    args = parser.parse_args()

    from sqlalchemy import create_engine, text

    engine = create_engine(args.db)
    dialect = "sqlite" if "sqlite" in args.db else "postgresql"

    with engine.connect() as conn:
        if args.dry_run:
            # 仅统计行数
            teams_count = conn.execute(
                text("SELECT COUNT(*) FROM user_saved_teams")
            ).scalar()
            builds_count = conn.execute(
                text("SELECT COUNT(*) FROM user_saved_pet_builds")
            ).scalar()
            print(f"[DRY RUN] user_saved_teams: {teams_count} 行")
            print(f"[DRY RUN] user_saved_pet_builds: {builds_count} 行")
            return

        print("=" * 50)
        print("迁移 user_saved_teams...")
        teams_stats = migrate_user_saved_teams(conn, dialect)
        print(
            f"  user_saved_teams: 总计 {teams_stats['total']}, "
            f"成功 {teams_stats['success']}, 失败 {teams_stats['failed']}"
        )

        print("迁移 user_saved_pet_builds...")
        builds_stats = migrate_user_saved_pet_builds(conn, dialect)
        print(
            f"  user_saved_pet_builds: 总计 {builds_stats['total']}, "
            f"成功 {builds_stats['success']}, 失败 {builds_stats['failed']}"
        )

        conn.commit()

    total_all = teams_stats['total'] + builds_stats['total']
    success_all = teams_stats['success'] + builds_stats['success']
    failed_all = teams_stats['failed'] + builds_stats['failed']
    print("=" * 50)
    print(f"迁移完成：总计 {total_all}，成功 {success_all}，失败 {failed_all}")


if __name__ == "__main__":
    main()