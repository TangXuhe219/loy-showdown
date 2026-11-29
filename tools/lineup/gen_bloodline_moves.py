#!/usr/bin/env python3
"""血脉技索引生成器（ADR-368 P5 愿力经济学）。

`assets/seed_data/bloodline_index.json`（pet_id = game_base_conf_id，implemented 行为准）
join `assets/seed_data/pets.json`（form_uid → game_base_conf_id），
产出 `core/lineup-analysis/data/bloodline_moves.json`：
`{ "schema": 1, "by_form_uid": { <form_uid>: { "pet": ..., "moves": { <type_en>: {...} } } } }`。

引擎消费口径（resonance_phase_resolver 实现真值）：
- 「愿力强化」共鸣 + 系别血脉 ⇒ 该精灵可用【愿力冲击】威力 80 / 能耗 2 / 属性 = 血脉系别；
- bloodline_moves 是各系血脉解锁的血脉技（是否携带由玩家决定），供「换血脉会失去/得到什么」证据用。

用法：
    python tools/lineup/gen_bloodline_moves.py           # 生成
    python tools/lineup/gen_bloodline_moves.py --check   # 校验产物未过期
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "assets" / "seed_data" / "bloodline_index.json"
PETS = ROOT / "assets" / "seed_data" / "pets.json"
OUT = ROOT / "core" / "lineup-analysis" / "data" / "bloodline_moves.json"

# 血脉表 type_name（英文 Pascal）→ 引擎英文小写属性（契约 §2 口径）。
TYPE_KEY = {
    "Normal": "normal", "Grass": "grass", "Fire": "fire", "Water": "water",
    "Light": "light", "Ground": "ground", "Ice": "ice", "Dragon": "dragon",
    "Electric": "electric", "Poison": "poison", "Bug": "bug", "Fighting": "fighting",
    "Flying": "flying", "Cute": "cute", "Ghost": "ghost", "Dark": "dark",
    "Machine": "machine", "Phantom": "phantom",
}
CATEGORY = {
    "Physical Attack": "physical",
    "Magic Attack": "magical",
    "Status": "status",
    "Defense": "defense",
}


def build() -> dict:
    bloodlines = json.loads(SRC.read_text(encoding="utf-8"))
    pets = json.loads(PETS.read_text(encoding="utf-8"))

    # implemented 行为准；同 pet_id 只留一行。
    by_conf: dict[int, dict] = {}
    for row in bloodlines:
        if not row.get("implemented"):
            continue
        by_conf.setdefault(row["pet_id"], row)

    by_form: dict[str, dict] = {}
    for pet in pets.get("pets", []):
        for form in pet.get("forms", []):
            conf = form.get("game_base_conf_id")
            row = by_conf.get(conf)
            if row is None:
                continue
            moves = {}
            for mv in row.get("bloodline_moves", []):
                key = TYPE_KEY.get(mv.get("type_name") or "")
                if key is None:
                    continue
                moves[key] = {
                    "type_label": mv.get("type_label"),
                    "move_id": mv.get("move_id"),
                    "name": mv.get("move_name"),
                    "category": CATEGORY.get(mv.get("move_category") or "", "status"),
                    "cost": mv.get("energy_cost") or 0,
                    "power": mv.get("power") or 0,
                }
            if not moves:
                continue
            by_form[form["form_uid"]] = {
                "pet": form.get("pet_name") or pet.get("name"),
                "moves": dict(sorted(moves.items())),
            }

    return {
        "schema": 1,
        "generated_from": "assets/seed_data/bloodline_index.json (implemented) + pets.json",
        "engine_truth": "愿力强化共鸣 + 系别血脉 ⇒ 愿力冲击 威力80/能耗2/属性=血脉系别（battle-core resonance_phase_resolver）",
        "by_form_uid": dict(sorted(by_form.items())),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="只校验，不写文件")
    parser.parse_args()

    data = build()
    text = json.dumps(data, ensure_ascii=False, indent=1, sort_keys=False) + "\n"
    if parser.parse_args().check:
        current = OUT.read_text(encoding="utf-8") if OUT.exists() else ""
        if current != text:
            print(f"[FAIL] {OUT.name} 与重算不一致，请重跑生成器")
            return 1
        n = len(data["by_form_uid"])
        print(f"[ok] {OUT.name} 一致（{n} 形态）")
        return 0
    OUT.write_text(text, encoding="utf-8")
    n = len(data["by_form_uid"])
    print(f"[gen] {OUT}：{n} 形态")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
