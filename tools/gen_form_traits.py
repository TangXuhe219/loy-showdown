#!/usr/bin/env python3
"""生成 confId → 特性映射（`form_traits/v1`）——ADR-434 PF-002 的 trait 注入输入。

## 为什么

协议 roster 只给 `confId`（game_base_conf_id），不给特性名；引擎的
`QinShiTrait`（侵蚀）等连击类特性必须靠 `BattlePetSpec.trait_name` 激活。
`seed.db` 里有完整链路：

```
game_pet_id_maps.game_base_conf_id
  → local_pet_form_uid → pet_forms.form_uid
  → trait_pets.pet_uid → traits.trait_uid / trait_name
```

本工具把这条链固化成可复用资产，避免每次手查。

## 用法

```bash
python -I tools/gen_form_traits.py           # 写 assets/seed_data/form_traits.json
python -I tools/gen_form_traits.py --check   # 校验是否过期
```

口径：只取 `is_player_version=1` 的映射；一个 confId 多条时取**第一条**并计数，不静默
（输出 `duplicates` 列表）；查不到特性的 confId 不写入（未知 ≠ 无特性）。
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "assets" / "seed_data" / "seed.db"
OUT = ROOT / "assets" / "seed_data" / "form_traits.json"
SCHEMA = "form_traits/v1"

SQL = """
select m.game_base_conf_id, f.form_uid, f.pet_name, t.trait_id, t.trait_name, t.trait_uid
from game_pet_id_maps m
join pet_forms f on f.form_uid = m.local_pet_form_uid
join trait_pets tp on tp.pet_uid = f.form_uid
join traits t on t.trait_uid = tp.trait_uid
where m.is_player_version = 1
order by m.game_base_conf_id, f.form_uid
"""


def main() -> int:
    parser = argparse.ArgumentParser(description="生成 confId → 特性映射")
    parser.add_argument("--db", default=str(DB))
    parser.add_argument("--out", default=str(OUT))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    if not Path(args.db).is_file():
        print(f"缺数据库: {args.db}", file=sys.stderr)
        return 2
    con = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    rows = list(con.execute(SQL))
    con.close()

    forms: dict[int, dict] = {}
    duplicates: list[str] = []
    for conf_id, form_uid, pet_name, trait_id, trait_name, trait_uid in rows:
        conf_id = int(conf_id)
        if conf_id in forms:
            duplicates.append(
                f"{conf_id}: 已有 {forms[conf_id]['formUid']}，忽略 {form_uid}"
            )
            continue
        forms[conf_id] = {
            "confId": conf_id,
            "formUid": form_uid,
            "petName": pet_name,
            "traitId": int(trait_id) if trait_id is not None else None,
            "traitName": trait_name,
            "traitUid": trait_uid,
        }

    payload = {
        "schema": SCHEMA,
        "source": "assets/seed_data/seed.db（game_pet_id_maps→pet_forms→trait_pets→traits）",
        "forms": [forms[key] for key in sorted(forms)],
        "duplicates": duplicates,
    }
    if args.check:
        existing = Path(args.out)
        if not existing.is_file():
            print(f"缺 {existing}", file=sys.stderr)
            return 1
        if json.loads(existing.read_text(encoding="utf-8")) != payload:
            print(f"{existing} 过期（重跑本工具）", file=sys.stderr)
            return 1
        print(f"{existing} 最新（{len(forms)} 条，重复 {len(duplicates)}）")
        return 0

    Path(args.out).write_text(
        json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    print(f"写出 {Path(args.out).relative_to(ROOT)}: {len(forms)} 条，重复 {len(duplicates)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
