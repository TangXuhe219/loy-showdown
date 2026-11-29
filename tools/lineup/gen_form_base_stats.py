#!/usr/bin/env python3
"""形态基础数据生成器（ADR-368 批 1）。

输入：`assets/seed_data/pets.json`（662 形态）
输出：`core/lineup-analysis/data/form_base_stats.json`

用途：给引擎提供「环境速度分位 / 形态键校验」所需的紧凑形态表。
只做字段抽取，不做任何公式换算；最终属性/速度由 Rust `damage-core` 在运行期计算
（避免在 Python 里复制引擎公式，L1-016/L1-018）。

用法：
    python tools/lineup/gen_form_base_stats.py
    python tools/lineup/gen_form_base_stats.py --check
"""
from __future__ import annotations

import argparse
import datetime
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PETS = ROOT / "assets" / "seed_data" / "pets.json"
OUT = ROOT / "core" / "lineup-analysis" / "data" / "form_base_stats.json"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="只比对数据面，不写文件")
    args = parser.parse_args()

    pets = json.loads(PETS.read_text(encoding="utf-8")).get("pets", [])
    forms: dict[str, dict] = {}
    for pet in pets:
        for form in pet.get("forms", []):
            uid = form.get("form_uid")
            if not uid:
                continue
            stats = form.get("base_stats") or {}
            forms[uid] = {
                "pet_name": form.get("pet_name") or pet.get("name") or "",
                "form_name": form.get("form_name") or "",
                "types": [t for t in (form.get("primary_type"), form.get("secondary_type")) if t],
                "base_stats": {
                    "hp": int(stats.get("hp") or 0),
                    "attack": int(stats.get("attack") or 0),
                    "magic_attack": int(stats.get("magic_attack") or 0),
                    "defense": int(stats.get("defense") or 0),
                    "magic_defense": int(stats.get("magic_defense") or 0),
                    "speed": int(stats.get("speed") or 0),
                },
            }

    payload = {
        "schema": 1,
        "generated_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "assets/seed_data/pets.json",
        "forms": dict(sorted(forms.items())),
    }
    data_text = json.dumps(payload, ensure_ascii=False, indent=1) + "\n"

    if args.check:
        if not OUT.exists():
            print(f"[FAIL] 缺少产物：{OUT}")
            return 2
        old = json.loads(OUT.read_text(encoding="utf-8"))
        old.pop("generated_at", None)
        new = dict(payload)
        new.pop("generated_at", None)
        if old != new:
            print("[FAIL] form_base_stats.json 与重算不一致，请重跑生成器")
            return 2
        print(f"[ok] form_base_stats 一致（{len(forms)} 形态）")
        return 0

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(data_text, encoding="utf-8")
    print(f"[gen] {OUT}：{len(forms)} 形态")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
