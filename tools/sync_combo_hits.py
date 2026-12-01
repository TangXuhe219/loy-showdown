#!/usr/bin/env python3
"""按描述文本同步连击技能的 `max_hits` / `is_combo`（`skills.json` 真相源侧）。

## 为什么

段数的**唯一来源是描述文本**（ADR-434 C15 / 用户口径 2026-12-01）：描述含「N连击」⇒ N 段、
是连击技；描述无「连击」⇒ 单段、不是连击技。此前 `skills.json` 两列都没有按这条口径落：

- 32 个技能描述写了「N连击」但 `max_hits` 为空（连续毒针 / 三连破 / 龙之爪牙 …）——产品端
  Web `teamToWasm.ts` 与 Android `OnlineTeamSpecBuilder` 直接读这两列喂引擎，于是这些技能
  在产品引擎里只算 **1 段**（PF-002 登记的输入缺口，此前只在探针 overlay 里补）；
- 「1连击」技能（音波弹 / 落石 / 虫群 …）`is_combo` 为 false ⇒ 吃不到连击数加成——协议
  实测它们能吃到（s076 T20 音波弹 +2 → 3 段；s081 T9 +2 → 3 段；s073 T11 落石 +2 → 3 段）；
- 打雪仗 / 月影交错 `max_hits=2` 但 `is_combo=false`，两列自相矛盾。

## 规则（与 `gen_skill_base_hits.py` 同口径）

- 描述匹配 `N连击` / `连击N次` / `N次连击` ⇒ `max_hits = N`、`is_combo = true`；
- 描述不匹配但 `max_hits` 非空，或 `is_combo = true` ⇒ **冲突，退出 2**（数据录错，先人工核对）；
- 其余不动。写回保持原文件字节格式（缩进 / 行尾 / 无尾换行），diff 只含被改的行。

协议校验（2026-12-01，`casts.jsonl` 3487 次施放）：58 个 N连击 技能中 24 个有样本，无一反例
（段数恒 = N，或带加成时最小值 ≥ N）。

## 用法

```bash
python -I tools/sync_combo_hits.py            # 同步写回 skills.json
python -I tools/sync_combo_hits.py --check    # 只校验：不一致退出 1
```
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / "assets" / "seed_data" / "skills.json"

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


def dump_like(text: str, data: dict) -> str:
    """按原文件字节约定序列化：行尾随原文件（CRLF / LF），无尾换行（与现文件一致）。"""
    out = json.dumps(data, ensure_ascii=False, indent=2)
    if "\r\n" in text:
        out = out.replace("\n", "\r\n")
    if text.endswith("\n"):
        out += "\n" if "\r\n" not in text else "\r\n"
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="同步连击技能 max_hits / is_combo")
    parser.add_argument("--skills", default=str(SKILLS))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    text = Path(args.skills).read_bytes().decode("utf-8")
    data = json.loads(text)
    skills = data.get("skills") or []
    conflicts: list[str] = []
    changes: list[str] = []
    for skill in skills:
        skill_id = skill.get("id")
        name = skill.get("name") or ""
        if skill_id is None:
            continue
        from_desc = desc_hits(skill.get("description") or "")
        field_hits = skill.get("max_hits")
        field_combo = bool(skill.get("is_combo"))
        if from_desc is None:
            if field_hits is not None or field_combo:
                conflicts.append(
                    f"{skill_id} {name}: 描述无「N连击」却填了 max_hits={field_hits} / is_combo={field_combo}"
                )
            continue
        want = (from_desc, True)
        have = (field_hits, field_combo)
        if want != have:
            changes.append(f"{skill_id} {name}: max_hits {field_hits}→{from_desc}, is_combo {field_combo}→True")
            skill["max_hits"] = from_desc
            skill["is_combo"] = True

    if conflicts:
        print("连击列冲突（不写回，先人工核对）：", file=sys.stderr)
        for item in conflicts:
            print(f"  - {item}", file=sys.stderr)
        return 2

    out = dump_like(text, data)
    if out == text:
        print(f"{Path(args.skills).relative_to(ROOT) if Path(args.skills).is_relative_to(ROOT) else args.skills} 已是同步态（{len(skills)} 条）")
        return 0
    if args.check:
        print(f"{args.skills} 落后于描述口径（{len(changes)} 条待同步，重跑本工具）：", file=sys.stderr)
        for item in changes:
            print(f"  - {item}", file=sys.stderr)
        return 1
    Path(args.skills).write_bytes(out.encode("utf-8"))
    print(f"已同步 {len(changes)} 条 → {args.skills}")
    for item in changes:
        print(f"  - {item}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
