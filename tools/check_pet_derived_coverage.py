#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""新增/变更精灵的六维/评分产物覆盖闸（ADR-249 D3 / ADR-111 SOP 机械化）。

背景（2026-12-12 用户反馈「新的精灵为什么没有六维数据？每次都要我提一遍」）：
种子 `pets.json` / `skills.json` 更新后，必须重跑
`cargo run -p data-pipeline --bin pet_rating_gen`（全量重算，ADR-249 D3）。
此前只靠人记得，新增 6 个形态时 `pet_dimension_scores.json` 仍停在 693 行，
图鉴显示「暂无评级数据」。

本脚本把这条 SOP 变成机械闸：
- 种子里的每个 `form_uid` 必须能在 `pet_dimension_scores.json` 与
  `evaluation_engine_ranking.json` 找到行；
- 种子里的每个技能 id 必须能在 `skill_scores.json` 找到行；
- `--staged` 读 **git index**（不是工作区），保证「种子与产物同一提交」，
  防止只暂存种子、产物留在工作区。

用法：
  python tools/check_pet_derived_coverage.py            # 查工作区（人工/CI）
  python tools/check_pet_derived_coverage.py --staged   # 提交闸（索引内容）
  python tools/check_pet_derived_coverage.py --json     # 机器可读
退出码 0=覆盖完整；1=缺行（阻断）；2=读取/结构错误。
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
SEED_DIR = ROOT / "assets" / "seed_data"
PETS = SEED_DIR / "pets.json"
SKILLS = SEED_DIR / "skills.json"
PET_DIMS = SEED_DIR / "pet_dimension_scores.json"
PET_RANK = SEED_DIR / "evaluation_engine_ranking.json"
SKILL_SCORES = SEED_DIR / "skill_scores.json"

FIX_CMD = "python tools/update_pet_derived.py"


def _rel(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def _read_json(path: Path, staged: bool) -> dict[str, Any]:
    """读工作区或 git index 的 JSON；index 缺失时回退 HEAD（未暂存=旧版本）."""
    if not staged:
        return json.loads(path.read_text(encoding="utf-8"))
    rel = _rel(path)
    for spec in (f":{rel}", f"HEAD:{rel}"):
        # 不启用 text=True：Windows 默认 GBK 解码会把中文 JSON 读崩（实测
        # UnicodeDecodeError → 闸误报 exit 2）。git show 的输出恒 UTF-8。
        proc = subprocess.run(
            ["git", "show", spec],
            cwd=ROOT,
            capture_output=True,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout:
            return json.loads(proc.stdout.decode("utf-8"))
    raise FileNotFoundError(f"git 索引/HEAD 均读不到 {rel}")


def _seed_forms(pets: dict[str, Any]) -> dict[str, str]:
    out: dict[str, str] = {}
    for family in pets.get("pets") or []:
        for form in family.get("forms") or []:
            uid = str(form.get("form_uid") or "").strip()
            if uid:
                out[uid] = f"{family.get('name') or form.get('pet_name') or '?'} / {form.get('form_name') or '默认'}"
    return out


def _seed_skills(skills: dict[str, Any]) -> dict[int, str]:
    out: dict[int, str] = {}
    for skill in skills.get("skills") or []:
        try:
            out[int(skill.get("id"))] = str(skill.get("name") or "?")
        except (TypeError, ValueError):
            continue
    return out


def _form_uids(rows: list[dict[str, Any]]) -> set[str]:
    return {str(r.get("form_uid") or "").strip() for r in rows if r.get("form_uid")}


def check(staged: bool) -> dict[str, Any]:
    pets = _read_json(PETS, staged)
    skills = _read_json(SKILLS, staged)
    dims = _read_json(PET_DIMS, staged)
    rank = _read_json(PET_RANK, staged)
    scores = _read_json(SKILL_SCORES, staged)

    seed_forms = _seed_forms(pets)
    seed_skills = _seed_skills(skills)
    dim_uids = _form_uids(dims.get("forms") or [])
    rank_uids = _form_uids(rank.get("entries") or [])
    score_ids = {
        int(s.get("id"))
        for s in (scores.get("skills") or [])
        if isinstance(s, dict) and isinstance(s.get("id"), int)
    }

    missing_dims = sorted(set(seed_forms) - dim_uids)
    missing_rank = sorted(set(seed_forms) - rank_uids)
    missing_skills = sorted(set(seed_skills) - score_ids)

    return {
        "staged": staged,
        "seed_forms": len(seed_forms),
        "dim_rows": len(dim_uids),
        "rank_rows": len(rank_uids),
        "seed_skills": len(seed_skills),
        "skill_score_rows": len(score_ids),
        "missing_pet_dimension_scores": [
            {"form_uid": u, "label": seed_forms[u]} for u in missing_dims
        ],
        "missing_evaluation_engine_ranking": [
            {"form_uid": u, "label": seed_forms[u]} for u in missing_rank
        ],
        "missing_skill_scores": [
            {"id": i, "name": seed_skills[i]} for i in missing_skills
        ],
        "ok": not (missing_dims or missing_rank or missing_skills),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--staged", action="store_true", help="读 git index（提交闸）")
    ap.add_argument("--json", action="store_true", help="机器可读输出")
    args = ap.parse_args()

    try:
        result = check(args.staged)
    except Exception as exc:  # noqa: BLE001 — 闸读取失败要显式非零
        print(f"[pet-derived] 读取失败：{exc}", file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        src = "index" if args.staged else "worktree"
        print(
            f"[pet-derived] {src}: 种子形态 {result['seed_forms']} / 六维 {result['dim_rows']} / "
            f"排行 {result['rank_rows']}；种子技能 {result['seed_skills']} / 技能分 {result['skill_score_rows']}"
        )
        if result["ok"]:
            print("[pet-derived] OK：六维/排行/技能分覆盖完整")
        else:
            for item in result["missing_pet_dimension_scores"]:
                print(f"[MISS] pet_dimension_scores: {item['form_uid']} {item['label']}")
            for item in result["missing_evaluation_engine_ranking"]:
                print(f"[MISS] evaluation_engine_ranking: {item['form_uid']} {item['label']}")
            for item in result["missing_skill_scores"]:
                print(f"[MISS] skill_scores: {item['id']} {item['name']}")
            print(f"[FAIL] 先跑 `{FIX_CMD}`，再把 assets/seed_data/{{pet_dimension_scores,skill_scores,evaluation_engine_ranking,type_combo_scores}}.json 一并暂存")

    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
