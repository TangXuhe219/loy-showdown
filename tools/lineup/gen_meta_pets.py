#!/usr/bin/env python3
"""环境精灵档案生成器（ADR-368 P5 · MU 姿态/压力源）。

来源 = `assets/seed_data/lineup_playbooks.json` 全部签名精灵 ∪ 下方 META_EXTRA 常见环境精灵；
产出 `core/lineup-analysis/data/meta_pets.json`：
每只 {stats, types, attacks(≤4 按威力降序)}，供引擎对「环境打法」计算静态对位。

用法：
    python tools/lineup/gen_meta_pets.py           # 生成
    python tools/lineup/gen_meta_pets.py --check   # 校验产物未过期
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PLAYBOOKS = ROOT / "assets" / "seed_data" / "lineup_playbooks.json"
PETS = ROOT / "assets" / "seed_data" / "pets.json"
SKILLS = ROOT / "assets" / "seed_data" / "skills.json"
OUT = ROOT / "core" / "lineup-analysis" / "data" / "meta_pets.json"

# 常见环境精灵（S5 天梯视频/时报口径；只进环境画像，不写死数值规则）。
META_EXTRA = [
    "圣剑-Ⅹ", "古卷执政官", "冥古龙", "黑猫巫师", "火羽", "冰钻布鲁斯", "贝古斯",
    "罗隐", "夜枭", "霹雳迪迪", "帕帕斯卡", "水灵", "彩蝶鲨", "卡瓦重", "雪影娃娃",
    "饮雪狂兽", "花魁蜂后", "化蝶", "火神", "绒光优优", "飞飞钥", "荆棘电环",
    "音速犬", "迪莫", "寂灭骨龙", "爵士鹿", "影狸", "翼龙", "圣羽翼王", "巨噬针鼹",
]


def power_value(skill: dict) -> int:
    p = skill.get("power")
    if isinstance(p, dict):
        return int(p.get("value") or 0)
    return int(p or 0)


def cost_value(skill: dict) -> int:
    c = skill.get("cost")
    if isinstance(c, dict):
        return int(c.get("base") or 0)
    return int(c or 0)


def build() -> dict:
    playbooks = json.loads(PLAYBOOKS.read_text(encoding="utf-8"))
    wanted: list[str] = list(META_EXTRA)
    for entry in playbooks.get("playbooks", []):
        for name in entry.get("signature_pets", []):
            if name not in wanted:
                wanted.append(name)

    pets = json.loads(PETS.read_text(encoding="utf-8"))
    skills = json.loads(SKILLS.read_text(encoding="utf-8"))
    skills = skills if isinstance(skills, list) else skills.get("skills", [])
    by_id = {s["id"]: s for s in skills}

    out: dict[str, dict] = {}
    for pet in pets.get("pets", []):
        # 无 default 形态的精灵（化蝶/卡瓦重等只有 variant/leader）：退回首个有属性的首发形态。
        fallback = None
        for form in pet.get("forms", []):
            name = form.get("pet_name") or pet.get("name")
            if name not in wanted or name in out:
                continue
            if not (form.get("base_stats") or {}).get("speed"):
                continue
            if form.get("form_type") == "default":
                fallback = form
                break
            if fallback is None:
                fallback = form
        for form in ([fallback] if fallback else []):
            name = form.get("pet_name") or pet.get("name")
            attacks = []
            for link in form.get("skills", []):
                skill = by_id.get(link.get("skill_id"))
                if not skill:
                    continue
                category = skill.get("category") or ""
                power = power_value(skill)
                if category not in ("physical", "magical") or power <= 0:
                    continue
                attacks.append({
                    "name": skill.get("name"),
                    "type": skill.get("type"),
                    "category": category,
                    "power": power,
                })
            attacks.sort(key=lambda a: (-a["power"], a["name"] or ""))
            types = [t for t in (form.get("primary_type"), form.get("secondary_type")) if t]
            out[name] = {
                "form_uid": form.get("form_uid"),
                "types": types,
                "stats": form.get("base_stats"),
                "attacks": attacks[:4],
            }

    missing = [n for n in wanted if n not in out]
    return {
        "schema": 1,
        "generated_from": "lineup_playbooks.json signature_pets + META_EXTRA 常见环境（pets/skills 图鉴）",
        "missing": missing,
        "pets": dict(sorted(out.items())),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="只校验，不写文件")
    args = parser.parse_args()

    data = build()
    text = json.dumps(data, ensure_ascii=False, indent=1, sort_keys=False) + "\n"
    if args.check:
        current = OUT.read_text(encoding="utf-8") if OUT.exists() else ""
        if current != text:
            print(f"[FAIL] {OUT.name} 与重算不一致，请重跑生成器")
            return 1
        print(f"[ok] {OUT.name} 一致（{len(data['pets'])} 只，缺 {len(data['missing'])}）")
        return 0
    OUT.write_text(text, encoding="utf-8")
    print(f"[gen] {OUT}：{len(data['pets'])} 只，缺 {len(data['missing'])} {data['missing'][:5]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
