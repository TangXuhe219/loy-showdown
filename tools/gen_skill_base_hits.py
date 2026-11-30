#!/usr/bin/env python3
"""生成技能基础段数表（`skill_base_hits/v1`）——ADR-434 PF-002 的输入补全。

## 为什么

`assets/seed_data/skills.json` 的 `max_hits` 只有 28 条非空；引擎建 `BattleSkillSpec`
时也不带 `max_hits`/`is_combo`，导致连击技能的基础段数丢失（例：7120080 连续毒针
描述「2连击」但 `max_hits=null`），`derive_hit_count` 只能拿默认值。

本工具只做**可信提取**：

- 描述里出现 `N连击` / `连击N次` / `N次连击` ⇒ 取 N；
- `max_hits` 非空 ⇒ 取该值；
- 两者都有且不一致 ⇒ **报冲突并退出 2**（不静默二选一）；
- 两者都没有 ⇒ 不写（未知 ≠ 1）。

## 用法

```bash
python -I tools/gen_skill_base_hits.py            # 写 assets/seed_data/skill_base_hits.json
python -I tools/gen_skill_base_hits.py --check    # 只校验，不写
```

输出按 id 升序、无时间戳（可重复生成、diff 稳定）。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / "assets" / "seed_data" / "skills.json"
OUT = ROOT / "assets" / "seed_data" / "skill_base_hits.json"
SCHEMA = "skill_base_hits/v1"

PATTERNS = (
    re.compile(r"(\d+)\s*连击"),
    re.compile(r"连击\s*(\d+)\s*次"),
    re.compile(r"(\d+)\s*次连击"),
)


def desc_hits(description: str) -> int | None:
    for pattern in PATTERNS:
        match = pattern.search(description)
        if match:
            return int(match.group(1))
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description="生成技能基础段数表")
    parser.add_argument("--skills", default=str(SKILLS))
    parser.add_argument("--out", default=str(OUT))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    skills = json.loads(Path(args.skills).read_text(encoding="utf-8")).get("skills") or []
    entries: list[dict] = []
    conflicts: list[str] = []
    for skill in skills:
        skill_id = skill.get("id")
        name = skill.get("name") or ""
        if skill_id is None:
            continue
        from_desc = desc_hits(skill.get("description") or "")
        from_field = skill.get("max_hits")
        if from_desc is not None and from_field is not None and from_desc != from_field:
            conflicts.append(
                f"{skill_id} {name}: 描述 {from_desc} 连击 vs max_hits {from_field}"
            )
            continue
        base = from_desc if from_desc is not None else from_field
        if base is None:
            continue
        source = "description" if from_desc is not None else "max_hits"
        if from_desc is not None and from_field is not None:
            source = "description+max_hits"
        entries.append(
            {
                "id": int(skill_id),
                "name": name,
                "baseHits": int(base),
                "isCombo": int(base) > 1,
                "source": source,
            }
        )

    if conflicts:
        print("基础段数冲突（不写表，先人工核对）：", file=sys.stderr)
        for item in conflicts:
            print(f"  - {item}", file=sys.stderr)
        return 2

    entries.sort(key=lambda row: row["id"])
    payload = {
        "schema": SCHEMA,
        "source": "assets/seed_data/skills.json（description / max_hits 双源，零冲突）",
        "skills": entries,
    }
    if args.check:
        existing = Path(args.out)
        if not existing.is_file():
            print(f"缺 {existing}", file=sys.stderr)
            return 1
        if json.loads(existing.read_text(encoding="utf-8")) != payload:
            print(f"{existing} 过期（重跑本工具）", file=sys.stderr)
            return 1
        print(f"{existing} 最新（{len(entries)} 条）")
        return 0

    Path(args.out).write_text(
        json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    print(f"写出 {Path(args.out).relative_to(ROOT)}: {len(entries)} 条")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
