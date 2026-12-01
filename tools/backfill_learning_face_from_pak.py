#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按 pak `LEVEL_SKILL_CONF` 回填「精灵学习面」缺失项（只增 + 假 id 迁移，不删合法项）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景（2026-11-20 用户报告）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
「友爱星飞为什么没有筑梦的技能学习面？」——不是随机 bug，是 S5 学习面没回填：

- 游戏真值 = pak `LEVEL_SKILL_CONF.json`，每个 petbase 三段：
  1. `level[]`          → 升级习得（learn_method=level_up，带 level_point）
  2. `machine_skill_group[]` → 技能石（learn_method=skill_stone）
  3. `blood_skill_*`    → 血脉技能（learn_method=bloodline，等级=blood_skill_level_point）
- 交付前 seed 的 `pet_form_skills` 来自 S4 时代导入；S5 pak 新增/改动的学习面
  （例：友爱星飞 3229 的 machine 段含 7021290 蛋壳 / 7160430 筑梦）没有重导。
- 另有一条 bwiki 侧幻影技能 `9000041 筑梦`（S5 图鉴 id，pak 不存在）只挂在
  蛋包蛋/鸡麻麻 两条 level_up 上；真实 id 是 `7160430`。本工具按「当前 id 不在
  pak 或 pak 名字不一致」判定为假 id 并迁移到 pak id（只迁移同名项，不猜）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
判定口径（数据真实性）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- **只增不删**：expected 里有、seed 没有 → 补；seed 多出来的（expected 无同名）
  只报告、不删除（可能是图鉴补充/首领血脉等合法差异，删了会静默丢学习面）。
- **按名对齐 id**：同名技能在 pak 有多个 id（如防御 7020780/7000320）时，若当前
  id 也在 pak 且 pak 名一致 → 保留现状（避免无意义换 id 导致阵容码漂移）；
  仅当当前 id 不在 pak（bwiki 幻影 id）或 pak 名不一致（假 id 撞名）时才迁移。
- pak id 在 seed `skills` 表缺失时：先按名找 seed 唯一同名单技能 id 兜底（报告）；
  找不到或重名 → 跳过并计入 skipped（L1-019 不猜）。
- 只处理 `pet_forms.game_pet_id` 非空且 `LEVEL_SKILL_CONF` 有该 id 的形态；BOSS/
  非名册形态天然跳过。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
同步产物
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- `assets/seed_data/seed_rust.db`：`pet_form_skills`（事务 + 备份）
- `assets/seed_data/pets.json`：同一批变更应用到 forms[].skills（运行时图鉴/识别器
  与 DB 同源，禁止两边分叉）
- `assets/seed_data/skills.json`：把新链接引用但目录缺行的技能从 seed_rust.db 补齐
  （schema 与既有 613 行逐字段对齐；Web/Windows 技能图鉴消费）
- 报告：`tools/_out/learning_face_backfill_<ts>.md`

用法：
    python tools/backfill_learning_face_from_pak.py            # dry-run（默认）
    python tools/backfill_learning_face_from_pak.py --execute  # 应用（含 skills.json 补齐）
    python tools/backfill_learning_face_from_pak.py --execute --no-sync-skills-json

✅ 符合 L1-018（数值来自 pak 真值）/ L1-019（不猜、跳过项显式报告）/ L1-016（DB 与
   pets.json 同一批变更，单次执行）。数据源默认 = parsed_s5c（S5 补丁包数据提取目录）。
"""
from __future__ import annotations

import argparse
import json
import shutil
import sqlite3
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# 2026-11-24：默认 pak 目录指向当前数据批次所用的 S5 最新数据提取（s5d，pak 1.112.0.150）。
# 此前默认写死 s5c（旧数据提取）⇒ 数据已是 s5d 时再跑会把「S5 新形态」误判 forms_no_conf。
DEFAULT_PAK_DIR = Path(
    r"D:/pak_unpack_test/parsed_s5d/NRC/Content/ScriptC/Data/Bin/BinDataCompressed"
)
DEFAULT_DB = ROOT / "assets" / "seed_data" / "seed_rust.db"
DEFAULT_PETS = ROOT / "assets" / "seed_data" / "pets.json"
DEFAULT_SKILLS = ROOT / "assets" / "seed_data" / "skills.json"
BACKUP_DIR = ROOT / "tools" / "backups"
REPORT_DIR = ROOT / "tools" / "_out"

METHODS = ("level_up", "skill_stone", "bloodline")
BLOOD_PREFIX = "blood_skill_"
BLOOD_LEVEL_KEY = "blood_skill_level_point"


def load_roco_rows(path: Path) -> dict:
    """读 pak 表；兼容 `RocoDataRows` 包装与裸 dict。"""
    data = json.loads(path.read_text(encoding="utf-8"))
    rows = data.get("RocoDataRows", data) if isinstance(data, dict) else data
    if not isinstance(rows, dict):
        raise SystemExit(f"[FAIL] 非预期 pak 表结构: {path}")
    return rows


def build_expected(conf_row: dict, pak_skill_names: dict[int, str]) -> dict[str, list[dict]]:
    """LEVEL_SKILL_CONF 单行 → {method: [{id, name, level}]}。"""
    out: dict[str, list[dict]] = {m: [] for m in METHODS}

    for entry in conf_row.get("level") or []:
        sid = entry.get("param")
        if isinstance(sid, int) and sid > 0:
            out["level_up"].append(
                {"id": sid, "name": pak_skill_names.get(sid), "level": entry.get("level_point")}
            )

    for entry in conf_row.get("machine_skill_group") or []:
        sid = entry.get("machine_skill_id")
        if isinstance(sid, int) and sid > 0:
            out["skill_stone"].append(
                {"id": sid, "name": pak_skill_names.get(sid), "level": None}
            )

    blood_level = conf_row.get(BLOOD_LEVEL_KEY)
    for key, sid in conf_row.items():
        if not key.startswith(BLOOD_PREFIX) or key == BLOOD_LEVEL_KEY:
            continue
        if isinstance(sid, int) and sid > 0:
            out["bloodline"].append(
                {"id": sid, "name": pak_skill_names.get(sid), "level": blood_level}
            )

    for method in METHODS:
        out[method] = [e for e in out[method] if e["name"]]
    return out


def build_plan(
    db: sqlite3.Connection,
    level_skill_conf: dict,
    pak_skill_names: dict[int, str],
    petbase_conf: dict | None = None,
) -> tuple[list[dict], dict]:
    """对比 seed 学习面与 pak 真值，产出变更计划（不改库）。

    2026-11-24 修复（S5 新形态学习面缺失根因之一）：form 的 `game_pet_id` **不等于**
    `LEVEL_SKILL_CONF` 的键——多数 petbase 恰好同号，但 S5 新增换皮行（如 3891 喵喵）
    的 `level_skill_conf_id` 指向其 S5 基底的 conf（3001）。旧实现直接拿 game_pet_id
    当 conf 键 ⇒ 这 49 个形态被整批判为 forms_no_conf 跳过（学习面为空）。
    修法：经 `PETBASE_CONF[game_pet_id].level_skill_conf_id` 间接取 conf 行。
    """
    cur = db.cursor()
    db_skill_names = dict(cur.execute("SELECT id, name FROM skills"))
    forms = cur.execute(
        "SELECT id, game_pet_id, pet_name, form_name FROM pet_forms WHERE game_pet_id IS NOT NULL"
    ).fetchall()
    links: dict[int, dict[str, list[tuple[int, int | None]]]] = defaultdict(lambda: defaultdict(list))
    for form_id, skill_id, method, level in cur.execute(
        "SELECT form_id, skill_id, learn_method, learn_level FROM pet_form_skills"
    ):
        links[form_id][method].append((skill_id, level))

    # 同名兜底表：name → [seed skill id]（仅用于 pak id 缺行时）
    ids_by_name: dict[str, list[int]] = defaultdict(list)
    for sid, name in db_skill_names.items():
        ids_by_name[name].append(sid)

    changes: list[dict] = []
    stats = Counter()
    per_skill: Counter = Counter()
    skipped: list[dict] = []
    extras: list[dict] = []

    for form_id, game_pet_id, pet_name, form_name in forms:
        # 2026-11-24：conf 键经 PETBASE_CONF.level_skill_conf_id 间接取（见函数 docstring）
        conf_id = None
        if petbase_conf is not None:
            pb_row = petbase_conf.get(int(game_pet_id))
            if pb_row:
                conf_id = pb_row.get("level_skill_conf_id")
        else:
            conf_id = game_pet_id  # 旧行为（无 PETBASE_CONF 时按同号兜底）
        conf_row = level_skill_conf.get(str(conf_id)) if conf_id is not None else None
        if not conf_row:
            stats["forms_no_conf"] += 1
            continue
        stats["forms_scanned"] += 1
        expected = build_expected(conf_row, pak_skill_names)
        current = links.get(form_id, {})

        for method in METHODS:
            cur_entries = current.get(method, [])
            used_ids = {sid for sid, _ in cur_entries}
            # 当前项按名称索引（DB 名；同名多 id 时按出现顺序逐个消耗）
            cur_by_name: dict[str, list[tuple[int, int | None]]] = defaultdict(list)
            for sid, level in cur_entries:
                cur_by_name[db_skill_names.get(sid, f"#{sid}")].append((sid, level))

            for exp in expected[method]:
                name, pak_id, level = exp["name"], exp["id"], exp["level"]
                same = cur_by_name.get(name, [])
                if same:
                    cur_id, _ = same[0]
                    if cur_id == pak_id:
                        continue
                    pak_cur_name = pak_skill_names.get(cur_id)
                    is_phantom = cur_id not in pak_skill_names
                    is_misnamed = pak_cur_name is not None and pak_cur_name != name
                    if (is_phantom or is_misnamed) and pak_id in db_skill_names:
                        changes.append(
                            {
                                "action": "migrate",
                                "form_id": form_id,
                                "pet_name": pet_name,
                                "form_name": form_name,
                                "method": method,
                                "old_id": cur_id,
                                "new_id": pak_id,
                                "skill_name": name,
                                "level": level,
                                "reason": "phantom_id" if is_phantom else f"pak_name={pak_cur_name}",
                            }
                        )
                        stats["migrate_" + method] += 1
                        per_skill[name] += 1
                        used_ids.discard(cur_id)
                        used_ids.add(pak_id)
                    else:
                        # 同名不同 id 但两个 id 都在 pak 且名字一致 → 保留现状
                        stats["kept_duplicate_id_" + method] += 1
                    continue

                # 当前没有同名项 → 补
                if pak_id in db_skill_names:
                    target_id = pak_id
                else:
                    candidates = [sid for sid in ids_by_name.get(name, []) if sid not in used_ids]
                    if len(candidates) == 1:
                        target_id = candidates[0]
                        stats["add_name_fallback_" + method] += 1
                    else:
                        skipped.append(
                            {
                                "form_id": form_id,
                                "pet_name": pet_name,
                                "form_name": form_name,
                                "method": method,
                                "skill_name": name,
                                "pak_id": pak_id,
                                "reason": "pak_id_missing_in_seed"
                                if not candidates
                                else f"ambiguous_seed_ids={candidates}",
                            }
                        )
                        stats["skipped_no_skill_row"] += 1
                        continue
                if target_id in used_ids:
                    continue
                changes.append(
                    {
                        "action": "add",
                        "form_id": form_id,
                        "pet_name": pet_name,
                        "form_name": form_name,
                        "method": method,
                        "old_id": None,
                        "new_id": target_id,
                        "skill_name": name,
                        "level": level,
                        "reason": "missing",
                    }
                )
                stats["add_" + method] += 1
                per_skill[name] += 1
                used_ids.add(target_id)

            # seed 多出来、pak expected 无同名 → 只报告
            exp_names = {e["name"] for e in expected[method]}
            for sid, _ in cur_entries:
                nm = db_skill_names.get(sid, f"#{sid}")
                if nm not in exp_names:
                    extras.append(
                        {
                            "form_id": form_id,
                            "pet_name": pet_name,
                            "form_name": form_name,
                            "method": method,
                            "skill_id": sid,
                            "skill_name": nm,
                        }
                    )
                    stats["extra_" + method] += 1

    summary = {
        "stats": dict(stats),
        "changes": len(changes),
        "per_skill": per_skill.most_common(),
        "skipped": skipped,
        "extras": extras,
        "forms_with_changes": len({c["form_id"] for c in changes}),
    }
    return changes, summary


def apply_db(db_path: Path, changes: list[dict]) -> Path:
    """事务应用变更（先备份）。返回备份路径。"""
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d_%H%M%S")
    backup = BACKUP_DIR / f"seed_rust_learning_face_{stamp}.db"
    shutil.copy2(db_path, backup)

    conn = sqlite3.connect(db_path)
    try:
        with conn:
            for ch in changes:
                if ch["action"] == "migrate":
                    conn.execute(
                        "DELETE FROM pet_form_skills WHERE form_id=? AND skill_id=? AND learn_method=?",
                        (ch["form_id"], ch["old_id"], ch["method"]),
                    )
                # 幂等：同 (form, skill, method) 已存在则不再插
                exists = conn.execute(
                    "SELECT 1 FROM pet_form_skills WHERE form_id=? AND skill_id=? AND learn_method=?",
                    (ch["form_id"], ch["new_id"], ch["method"]),
                ).fetchone()
                if exists:
                    continue
                conn.execute(
                    "INSERT INTO pet_form_skills (form_id, skill_id, learn_method, learn_level) VALUES (?,?,?,?)",
                    (ch["form_id"], ch["new_id"], ch["method"], ch["level"] or (1 if ch["method"] == "skill_stone" else None)),
                )
    finally:
        conn.close()
    return backup


def _dedupe_form_skills(skills: list[dict]) -> int:
    """按 skill_id 唯一化（保留首见；ADR-441/A 数据层收口）。返回移除条数。"""
    seen: set = set()
    kept: list[dict] = []
    for s in skills:
        sid = s.get("skill_id")
        if sid is None or sid not in seen:
            kept.append(s)
            if sid is not None:
                seen.add(sid)
    removed = len(skills) - len(kept)
    skills[:] = kept
    return removed


def apply_pets_json(pets_path: Path, changes: list[dict]) -> int:
    """把同一批变更应用到 pets.json 的 forms[].skills（单文件 compact 写回）。"""
    data = json.loads(pets_path.read_text(encoding="utf-8"))
    by_form: dict[int, list[dict]] = defaultdict(list)
    for ch in changes:
        by_form[ch["form_id"]].append(ch)

    touched = 0
    removed = 0
    for pet in data.get("pets", []):
        for form in pet.get("forms", []):
            fid = form.get("id")
            if fid not in by_form:
                continue
            skills = form.setdefault("skills", [])
            for ch in by_form[fid]:
                method = ch["method"]
                if ch["action"] == "migrate":
                    skills[:] = [
                        s
                        for s in skills
                        if not (s.get("skill_id") == ch["old_id"] and s.get("learn_method") == method)
                    ]
                if any(
                    s.get("skill_id") == ch["new_id"] and s.get("learn_method") == method
                    for s in skills
                ):
                    continue
                skills.append(
                    {
                        "skill_id": ch["new_id"],
                        "learn_method": method,
                        "learn_level": ch["level"],
                    }
                )
            # ★ ADR-441 / A：回填只增改链接，历史重复（同 id 多 method）仍在 ⇒ 写回前按
            # skill_id 唯一化，防「回填一次 = 重复回来一次」（消费端/图鉴都按集合消费）。
            removed += _dedupe_form_skills(skills)
            touched += 1
    if removed > 0:
        print(f"[pets.json] 学习面按 skill_id 唯一化：移除 {removed} 条重复链接（ADR-441/A）")
    pets_path.write_text(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    return touched


def _skill_json_entry(row: sqlite3.Row | tuple, cols: list[str]) -> dict:
    """seed_rust.skills 行 → skills.json 条目（schema 与既有 613 行逐字段对齐）。"""
    d = dict(zip(cols, row))
    category = d.get("category") or "status"
    power = d.get("power") or 0
    power_obj = (
        {"type": "fixed", "value": int(power), "description": d.get("power_description") or None}
        if category in ("physical", "magical") and power > 0
        else None
    )
    entry = {
        "id": d["id"],
        "game_skill_id": d["id"],
        "skill_uid": d["skill_uid"],
        "name": d["name"],
        "type": d["type"],
        "category": category,
        "usage": d.get("usage") or "active",
        "cost": {"base": int(d.get("cost") or 0), "turn_reduction": int(d.get("cost_turn_reduction") or 0)},
        "power": power_obj,
        "priority": int(d.get("priority") or 0),
        "description": d.get("description") or "",
        "max_hits": d.get("max_hits") or None,
        "counter_type": d.get("counter_type") or "none",
        "counter_damage_multiplier": float(d.get("counter_damage_multiplier") or 1.0),
        "counter_power_bonus": int(d.get("counter_power_bonus") or 0),
        "counter_hit_multiplier": float(d.get("counter_hit_multiplier") or 1.0),
        "counter_hit_override": d.get("counter_hit_override"),
        "defense_damage_reduction": float(d.get("defense_damage_reduction") or 0.0),
        "has_additional_effects": bool(d.get("has_additional_effects")),
        "transmission": int(d.get("transmission") or 0),
        "has_burst": bool(d.get("has_burst")),
        "is_combo": bool(d.get("is_combo")),
        "is_interrupt": bool(d.get("is_interrupt")),
        "is_charge_skill": bool(d.get("is_charge_skill")),
        "is_swift": bool(d.get("is_swift")),
        "is_common": bool(d.get("is_common")),
        "self_cooldown": int(d.get("self_cooldown") or 0),
    }
    scope = (d.get("qiao_bian_scope") or "").strip()
    if scope:
        try:
            entry["qiao_bian_scope"] = json.loads(scope)
        except json.JSONDecodeError:
            entry["qiao_bian_scope"] = scope
    return entry


def sync_skills_json(db_path: Path, pets_path: Path, skills_path: Path) -> tuple[int, list[int]]:
    """把 pets.json 已引用、但 skills.json 缺行的技能从 seed_rust.db 补齐。"""
    skills_data = json.loads(skills_path.read_text(encoding="utf-8"))
    entries = skills_data.get("skills", skills_data)
    have = {e["id"] for e in entries}

    pets_data = json.loads(pets_path.read_text(encoding="utf-8"))
    used: set[int] = set()
    for pet in pets_data.get("pets", []):
        for form in pet.get("forms", []):
            for link in form.get("skills", []):
                sid = link.get("skill_id")
                if isinstance(sid, int) and sid > 0:
                    used.add(sid)
    missing = sorted(used - have)
    if not missing:
        return 0, []

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cols = [r[1] for r in conn.execute("PRAGMA table_info(skills)")]
    placeholders = ",".join("?" for _ in missing)
    rows = conn.execute(f"SELECT * FROM skills WHERE id IN ({placeholders})", missing).fetchall()
    conn.close()
    found = {r["id"] for r in rows}
    added = [_skill_json_entry(r, cols) for r in rows]
    if added:
        entries.extend(added)
        entries.sort(key=lambda e: e["id"])
        out = {"skills": entries} if isinstance(skills_data, dict) and "skills" in skills_data else entries
        skills_path.write_text(
            json.dumps(out, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
    return len(added), sorted(set(missing) - found)


def write_report(
    summary: dict,
    changes: list[dict],
    added_skills: int,
    still_missing: list[int],
    deferred_migrations: list[dict] | None = None,
) -> Path:
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    path = REPORT_DIR / f"learning_face_backfill_{time.strftime('%Y%m%d_%H%M%S')}.md"
    lines: list[str] = []
    lines.append("# 学习面回填报告（pak LEVEL_SKILL_CONF）\n")
    lines.append(f"- 变更总数：{summary['changes']}（{summary['forms_with_changes']} 个形态）")
    for k, v in sorted(summary["stats"].items()):
        lines.append(f"- {k}: {v}")
    lines.append(f"- skills.json 补齐：{added_skills} 行；仍缺：{len(still_missing)}")
    if still_missing:
        lines.append(f"  - 仍缺 id：{still_missing}")
    if deferred_migrations:
        agg: Counter = Counter()
        for c in deferred_migrations:
            agg[(c["skill_name"], c["old_id"], c["new_id"], c["reason"])] += 1
        lines.append(f"\n## 本次未应用的假 id 迁移候选（{len(deferred_migrations)} 条，DBT-DATA-021/DBT-ENGINE-008 收敛批处理）\n")
        for (name, old, new, reason), cnt in agg.most_common():
            lines.append(f"- {name}: {old} → {new}（{reason}）×{cnt}")
    lines.append("\n## 按技能聚合（变更次数）\n")
    for name, cnt in summary["per_skill"][:120]:
        lines.append(f"- {name}: {cnt}")
    lines.append("\n## 迁移明细（假 id → pak id）\n")
    mig = [c for c in changes if c["action"] == "migrate"]
    for c in mig[:300]:
        lines.append(
            f"- {c['pet_name']}{('/' + c['form_name']) if c['form_name'] else ''} · {c['method']} · "
            f"{c['skill_name']} · {c['old_id']} → {c['new_id']}（{c['reason']}）"
        )
    if len(mig) > 300:
        lines.append(f"- …其余 {len(mig) - 300} 条略")
    lines.append("\n## 新增明细（前 500 条）\n")
    adds = [c for c in changes if c["action"] == "add"]
    for c in adds[:500]:
        lines.append(
            f"- {c['pet_name']}{('/' + c['form_name']) if c['form_name'] else ''} · {c['method']} · "
            f"{c['skill_name']}（id={c['new_id']}，level={c['level']}）"
        )
    if len(adds) > 500:
        lines.append(f"- …其余 {len(adds) - 500} 条略")
    lines.append("\n## 跳过（pak id 在 seed 缺行且无唯一同名兜底）\n")
    for s in summary["skipped"][:200]:
        lines.append(
            f"- {s['pet_name']} · {s['method']} · {s['skill_name']}（pak={s['pak_id']}）：{s['reason']}"
        )
    lines.append("\n## seed 多出项（只报告，未删除）\n")
    for e in summary["extras"][:200]:
        lines.append(
            f"- {e['pet_name']} · {e['method']} · {e['skill_name']}（id={e['skill_id']}）"
        )
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--pak-dir", type=Path, default=DEFAULT_PAK_DIR)
    ap.add_argument("--db", type=Path, default=DEFAULT_DB)
    ap.add_argument("--pets-json", type=Path, default=DEFAULT_PETS)
    ap.add_argument("--skills-json", type=Path, default=DEFAULT_SKILLS)
    ap.add_argument("--execute", action="store_true", help="应用变更（默认 dry-run）")
    ap.add_argument("--no-sync-skills-json", action="store_true", help="不补齐 skills.json 缺行")
    ap.add_argument(
        "--migrations",
        choices=("none", "names", "all"),
        default="none",
        help="假 id 迁移范围：none=只补缺失（默认，安全）；names=仅 --migrate-names 指定技能；all=全部（DBT-DATA-021 收敛批专用）",
    )
    ap.add_argument(
        "--migrate-names",
        default="",
        help="--migrations names 时的技能名白名单（逗号分隔，如「筑梦」）",
    )
    args = ap.parse_args()

    for p in (args.db, args.pets_json, args.skills_json):
        if not p.exists():
            print(f"[FAIL] 缺少文件: {p}")
            return 2
    lsk_path = args.pak_dir / "LEVEL_SKILL_CONF.json"
    skill_path = args.pak_dir / "SKILL_CONF.json"
    petbase_path = args.pak_dir / "PETBASE_CONF.json"
    if not lsk_path.exists() or not skill_path.exists() or not petbase_path.exists():
        print(f"[FAIL] pak 表缺失: {lsk_path} / {skill_path} / {petbase_path}")
        return 2

    level_skill_conf = load_roco_rows(lsk_path)
    pak_conf = load_roco_rows(skill_path)
    pak_skill_names = {
        int(k): v.get("name")
        for k, v in pak_conf.items()
        if str(k).isdigit() and isinstance(v, dict) and v.get("name")
    }
    # 2026-11-24：petbase → level_skill_conf_id 间接映射（S5 换皮行的 conf 不同号）
    petbase_conf = {
        int(k): v
        for k, v in load_roco_rows(petbase_path).items()
        if str(k).isdigit() and isinstance(v, dict)
    }
    print(f"[pak] LEVEL_SKILL_CONF={len(level_skill_conf)} 行，SKILL_CONF={len(pak_skill_names)} 行，PETBASE_CONF={len(petbase_conf)} 行")

    conn = sqlite3.connect(args.db)
    try:
        all_changes, summary = build_plan(conn, level_skill_conf, pak_skill_names, petbase_conf)
    finally:
        conn.close()

    # 迁移裁剪：默认只补缺失（安全）；假 id 迁移是独立数据债（DBT-DATA-021），
    # 需整批迁移 + skill_scores 重生成时用 --migrations all。
    if args.migrations == "none":
        changes = [c for c in all_changes if c["action"] == "add"]
    elif args.migrations == "names":
        allow = {n.strip() for n in args.migrate_names.split(",") if n.strip()}
        changes = [
            c
            for c in all_changes
            if c["action"] == "add" or (c["action"] == "migrate" and c["skill_name"] in allow)
        ]
    else:
        changes = all_changes
    deferred = [c for c in all_changes if c["action"] == "migrate" and c not in changes]
    summary["changes"] = len(changes)
    summary["forms_with_changes"] = len({c["form_id"] for c in changes})
    # stats 重算（只统计实际应用项；扫描/保留/跳过/多出项等统计保留）
    applied = Counter(f"{c['action']}_{c['method']}" for c in changes)
    for key in [k for k in summary["stats"] if k.startswith(("add_", "migrate_"))]:
        del summary["stats"][key]
    summary["stats"].update(applied)
    summary["stats"]["deferred_migrations"] = len(deferred)

    print(f"[plan] 变更 {len(changes)} 条 / {summary['forms_with_changes']} 个形态"
          f"（另 {len(deferred)} 条假 id 迁移候选未应用）")
    for k, v in sorted(summary["stats"].items()):
        print(f"  - {k}: {v}")

    if not args.execute:
        report = write_report(summary, changes, 0, [], deferred)
        print(f"[dry-run] 报告: {report}")
        print("[dry-run] 未写库/未改 JSON；确认后加 --execute")
        return 0

    backup = apply_db(args.db, changes)
    touched = apply_pets_json(args.pets_json, changes)
    print(f"[db] 已应用（备份 {backup.name}）；pets.json 更新 {touched} 个形态")

    added_skills, still_missing = (0, [])
    if not args.no_sync_skills_json:
        added_skills, still_missing = sync_skills_json(args.db, args.pets_json, args.skills_json)
        print(f"[skills.json] 补齐 {added_skills} 行；仍缺 {len(still_missing)} → {still_missing}")

    report = write_report(summary, changes, added_skills, still_missing, deferred)
    print(f"[done] 报告: {report}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
