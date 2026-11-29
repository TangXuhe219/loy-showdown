#!/usr/bin/env python3
"""生成悬浮助手「可能防御技能」候选表（L1-018 / L1-019 数据口径登记）。

为什么需要：
    悬浮窗悬停我方/敌方攻击技能时，要按**对侧可能使用的防御技能**给出伤害区间。
    我方技能池已知；敌方技能池在 0x131a 下发前未知，只能用「该形态 PVP 携带率」
    作为先验（与 ADR-093 同源，第三方聚合样本，非官方统计）。

数据源（全部为仓库内种子数据，不在前端复制规则）：
    assets/seed_data/pets.json               形态学习面
    assets/seed_data/skills.json             技能类别 / 官方描述
    assets/seed_data/training_reference.json BWIKI PVP 携带计数（每形态 10000 样本池）

输出：
    assets/seed_data/overlay_defense_candidates.json（随种子数据同步到各端 public/data）

减伤口径：
    skills.defense_damage_reduction 优先；为 0 时从官方描述「减伤X%」解析兜底
    （S4 两条 引力偏转/无风 数据列为 0，但引擎实现为 80%/50%，官方描述一致）。
    这是对数据列缺口的**显式**收敛，不静默：解析值与数据列不一致时打印告警。

反击口径（听桥/硬门）：
    仅两条防御技能在官方描述中声明应对成功造成独立伤害：
    - 「威力与被应对技能相等」→ counter.kind = same_power（听桥）
    - 「造成N威力物伤」        → counter.kind = fixed / power = N（硬门）

运行：
    python tools/gen_overlay_defense_candidates.py
    python tools/gen_overlay_defense_candidates.py --check   # 校验产物是否最新
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SEED = ROOT / "assets" / "seed_data"
OUT = SEED / "overlay_defense_candidates.json"

REDUCTION_RE = re.compile(r"减伤\s*(\d+)%")
FIXED_COUNTER_RE = re.compile(r"造成\s*(\d+)\s*威力物伤")


def load_json(path: Path) -> dict:
    with path.open(encoding="utf-8") as f:
        return json.load(f)


def parse_reduction(skill: dict) -> tuple[float, str]:
    """返回 (减伤率 0~1, 来源)。数据列优先，0 时按官方描述兜底。"""
    raw = skill.get("defense_damage_reduction")
    data_value = float(raw) if isinstance(raw, (int, float)) else 0.0
    desc = str(skill.get("description") or "")
    match = REDUCTION_RE.search(desc)
    text_value = int(match.group(1)) / 100.0 if match else 0.0
    if data_value > 0:
        if text_value > 0 and abs(data_value - text_value) > 1e-6:
            print(
                f"[warn] {skill.get('name')}: 数据列减伤 {data_value} != 描述 {text_value}，取数据列",
                file=sys.stderr,
            )
        return data_value, "data"
    if text_value > 0:
        print(
            f"[info] {skill.get('name')}: 数据列减伤为 0，按官方描述取 {text_value}",
            file=sys.stderr,
        )
        return text_value, "description"
    return 0.0, "none"


def parse_counter(skill: dict) -> dict | None:
    desc = str(skill.get("description") or "")
    if "威力与被应对技能相等" in desc:
        return {"kind": "same_power"}
    match = FIXED_COUNTER_RE.search(desc)
    if match:
        return {"kind": "fixed", "power": int(match.group(1))}
    return None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="只校验产物是否最新")
    args = parser.parse_args()

    pets = load_json(SEED / "pets.json").get("pets", [])
    skills_list = load_json(SEED / "skills.json").get("skills", [])
    training = load_json(SEED / "training_reference.json")

    skills_by_id = {s.get("id"): s for s in skills_list}
    defense_skills: dict[str, dict] = {}
    for s in skills_list:
        if s.get("category") != "defense":
            continue
        name = s.get("name")
        if not name:
            continue
        reduction, _source = parse_reduction(s)
        # 同名重复（相位移动两个 id）取较大减伤，保证确定性。
        prev = defense_skills.get(name)
        if prev and prev["reduction"] >= reduction:
            continue
        entry = {"type": s.get("type") or "normal", "reduction": round(reduction, 3)}
        counter = parse_counter(s)
        if counter:
            entry["counter"] = counter
        defense_skills[name] = entry

    forms: dict[str, dict] = {}
    by_name_union: dict[str, dict[str, dict]] = {}

    for family in pets:
        pet_name = str(family.get("name") or "")
        if not pet_name:
            continue
        for form in family.get("forms", []):
            form_name = str(form.get("form_name") or "")
            key = f"{pet_name}|{form_name}"
            # 训练参考：game_base_conf_id → form_uid → pet_name 三级兜底
            # （与 web-app trainingReference.getFormTrainingRef 同口径）。
            gid = form.get("game_base_conf_id")
            ref_key = None
            if gid is not None and str(gid) in training.get("forms", {}):
                ref_key = str(gid)
            else:
                uid = form.get("form_uid")
                if uid and uid in training.get("by_form_uid", {}):
                    ref_key = training["by_form_uid"][uid]
                else:
                    ref_key = training.get("by_pet_name", {}).get(pet_name)
            ref = training.get("forms", {}).get(ref_key) if ref_key else None
            counts = {
                int(item.get("id", 0)): int(item.get("count", 0))
                for item in (
                    ((ref or {}).get("scenes") or {}).get("pvp") or {}
                ).get("skills", [])
            }

            candidates: dict[str, dict] = {}
            for link in form.get("skills", []):
                sid = link.get("skill_id")
                skill = skills_by_id.get(sid)
                if not skill or skill.get("category") != "defense":
                    continue
                name = skill.get("name")
                meta = defense_skills.get(name)
                if not name or not meta:
                    continue
                count = counts.get(int(sid), 0)
                current = candidates.get(name)
                if current and current["count"] >= count:
                    continue
                candidates[name] = {
                    "name": name,
                    "type": meta["type"],
                    "reduction": meta["reduction"],
                    **({"counter": meta["counter"]} if "counter" in meta else {}),
                    "count": count,
                    "share": round(count / 10000.0, 4),
                }
            ranked = sorted(
                candidates.values(),
                key=lambda c: (-c["count"], -c["reduction"], c["name"]),
            )[:8]
            # 同 key 碰撞（数据中同名形态重复行 / 空形态名多行）：并集去重，不覆盖丢失。
            existing = forms.get(key)
            if existing:
                merged = {c["name"]: c for c in existing["skills"]}
                for c in ranked:
                    prev = merged.get(c["name"])
                    if prev and prev["count"] >= c["count"]:
                        continue
                    merged[c["name"]] = c
                ranked = sorted(
                    merged.values(),
                    key=lambda c: (-c["count"], -c["reduction"], c["name"]),
                )[:8]
            forms[key] = {"petName": pet_name, "formName": form_name, "skills": ranked}

            # 同名形态兜底：所有形态并集（按最大计数/减伤去重），未知形态时用。
            union = by_name_union.setdefault(pet_name, {})
            for c in ranked:
                prev = union.get(c["name"])
                if prev and prev["count"] >= c["count"]:
                    continue
                union[c["name"]] = c

    by_name = {
        name: {
            "petName": name,
            "formName": "",
            "skills": sorted(
                items.values(),
                key=lambda c: (-c["count"], -c["reduction"], c["name"]),
            )[:8],
        }
        for name, items in by_name_union.items()
    }

    payload = {
        "schema_version": 1,
        "generated_by": "tools/gen_overlay_defense_candidates.py",
        "source": {
            "pets": "assets/seed_data/pets.json",
            "skills": "assets/seed_data/skills.json",
            "training_reference": "assets/seed_data/training_reference.json",
            "known_bias": (
                "携带率 = BWIKI PVP 每形态 10000 样本池计数（第三方聚合，"
                "段位/版本混合，无局数元数据，仅作对手假设参考）；"
                "减伤优先取 skills.defense_damage_reduction，为 0 时按官方描述解析兜底"
            ),
        },
        "defense_skills": defense_skills,
        "forms": forms,
        "by_name": by_name,
    }
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))

    if args.check:
        if not OUT.exists():
            print(f"[check] 产物不存在：{OUT}", file=sys.stderr)
            return 1
        current = OUT.read_text(encoding="utf-8")
        if current != text:
            print(f"[check] 产物已过期：{OUT}", file=sys.stderr)
            return 1
        print(f"[check] OK（{len(forms)} 形态 / {len(by_name)} 精灵 / {len(defense_skills)} 防御技）")
        return 0

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(text, encoding="utf-8")
    print(
        f"[gen] {OUT.relative_to(ROOT)}  {len(text) / 1024:.1f} KB  "
        f"（{len(forms)} 形态 / {len(by_name)} 精灵 / {len(defense_skills)} 防御技）"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
