#!/usr/bin/env python3
"""从游戏自身的 `SKILL_CONF.json` 生成**完整技能战斗表**（2026-11-14）。

## 为什么需要它（局14 实机取证）

`assets/seed_data/skills.json`（图鉴导出，613 条）只覆盖**当前版本一半左右**的技能：
局14（ledger_1794656762898）312 个我方携带槽里 **42.5% 的 id 在 skills.json 里没有行**
（羽化加速/遁地/风起/快速移动/三连破/热身运动/加大功率/取念/水1/聚能…）。下游三处
全部按「表里有行」判真，于是同一条数据缺口放大成三种用户可见故障：
1. `sanitizeDynamicSkillIds` 对未收录 id 直接 `continue` ⇒ **技能面少技**（敌方尤甚）；
2. 引擎技能面快照 `power/type` 取不到 ⇒ **伤害不呈现预估**（威力 0 / 属性空）；
3. 名称只能靠 alias 表兜底（研发代号「水1」上屏）。

游戏自己的 `SKILL_CONF.json`（1988 行，`RocoDataRows`，协议 id 空间）带齐
`name / dam_para / skill_dam_type / damage_type / energy_cost / skill_priority / cd_round`，
是**当前版本**的单一真相源（与 `tools/build_skill_names_from_game.py` 同一基线）。

## 产物

`assets/seed_data/skills_game_conf.json`（+ 两个前端 `public/data/` 工作副本）：

```
{"schema":1,"source":"...SKILL_CONF.json","generated_at":"...","count":N,
 "element_by_dam_type":{"2":"normal",...},
 "skills":{"7020850":{"name":"取念","type":"phantom","power":0,"energyCost":1,
                      "category":"status","priority":5,"cd":0,"desc":"..."}}}
```

口径（L1-019）：
- `power` = `dam_para[0]`（实测 342/348 与图鉴 fixed 威力一致；多元素 `dam_para` 的
  后续项是效果参数，不是威力）；
- `category` = `damage_type`（2=物理 / 3=魔法）；非伤害行按 `Skill_Type`（3=防御 / 其余=状态）；
- `type`（属性）= `skill_dam_type` 映射，映射表由**本仓已有 skills.json 交叉投票**得出
  （不手写猜），覆盖不到的 dam_type 输出空串（宁缺勿错）；
- 未收录/脏名行（空名、以句号结尾的长句）跳过；`unresolved` 数量打印，不静默。

用法：
    python tools/build_skills_game_conf.py            # 生成 + 同步前端副本
    python tools/build_skills_game_conf.py --dry-run  # 只统计
"""
from __future__ import annotations

import argparse
import json
import os
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SEED = ROOT / 'assets' / 'seed_data' / 'skills_game_conf.json'
BASE_SKILLS = ROOT / 'assets' / 'seed_data' / 'skills.json'
MIRRORS = (
    ROOT / 'desktop' / 'web' / 'packages' / 'desktop-app' / 'public' / 'data' / 'skills_game_conf.json',
    ROOT / 'desktop' / 'web' / 'packages' / 'web-app' / 'public' / 'data' / 'skills_game_conf.json',
)
DEFAULT_CONF = r'D:\pak_assets\1.112.0.136\config\SKILL_CONF.json'
MAX_NAME_LEN = 14


def load_rows(path: Path) -> dict[str, dict]:
    doc = json.loads(path.read_text(encoding='utf-8'))
    rows = doc.get('RocoDataRows') if isinstance(doc, dict) else None
    if not isinstance(rows, dict):
        raise SystemExit(f'[FAIL] 结构非预期（缺 RocoDataRows）：{path}')
    return {str(k): v for k, v in rows.items() if isinstance(v, dict)}


def usable(name) -> str:
    if not isinstance(name, str):
        return ''
    n = name.strip()
    if not n or n.endswith('。') or len(n) > MAX_NAME_LEN:
        return ''
    return n


def first_num(value) -> int | None:
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, list) and value:
        v = value[0]
        if isinstance(v, (int, float)):
            return int(v)
    return None


def build_element_map(rows: dict[str, dict], base: dict[int, dict]) -> tuple[dict[int, str], dict]:
    """`skill_dam_type` → 属性英文名：用图鉴已有 type 交叉投票（多数票 + 一致率留痕）。"""
    votes: dict[int, Counter] = defaultdict(Counter)
    for sid, s in base.items():
        row = rows.get(str(sid))
        if not row:
            continue
        dt = row.get('skill_dam_type')
        t = s.get('type')
        if isinstance(dt, int) and isinstance(t, str) and t:
            votes[dt][t] += 1
    mapping: dict[int, str] = {}
    report: dict[str, dict] = {}
    for dt, counter in votes.items():
        name, hits = counter.most_common(1)[0]
        total = sum(counter.values())
        mapping[dt] = name
        report[str(dt)] = {'type': name, 'agree': hits, 'total': total}
    return mapping, report


def main() -> int:
    ap = argparse.ArgumentParser(description='由 SKILL_CONF.json 生成完整技能战斗表')
    ap.add_argument('--conf', default=os.environ.get('LOY_SKILL_CONF', DEFAULT_CONF))
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    conf_path = Path(args.conf)
    if not conf_path.is_file():
        print(f'[FAIL] 缺少当前版本 SKILL_CONF：{conf_path}')
        print('       设 LOY_SKILL_CONF=<path>/config/SKILL_CONF.json 后重跑。')
        return 2

    rows = load_rows(conf_path)
    base_doc = json.loads(BASE_SKILLS.read_text(encoding='utf-8'))
    base_list = base_doc.get('skills') if isinstance(base_doc, dict) else base_doc
    base = {int(s['id']): s for s in base_list if isinstance(s, dict) and s.get('id')}
    element_map, element_report = build_element_map(rows, base)

    skills: dict[str, dict] = {}
    skipped = 0
    for sid, row in rows.items():
        name = usable(row.get('name'))
        if not name or not sid.isdigit():
            skipped += 1
            continue
        dt = row.get('skill_dam_type')
        dtype = row.get('damage_type')
        stype = row.get('Skill_Type')
        if dtype == 2:
            category = 'physical'
        elif dtype == 3:
            category = 'magical'
        elif stype == 3:
            category = 'defense'
        else:
            category = 'status'
        skills[sid] = {
            'name': name,
            'type': element_map.get(dt, '') if isinstance(dt, int) else '',
            'power': first_num(row.get('dam_para')) or 0,
            'energyCost': first_num(row.get('energy_cost')) or 0,
            'category': category,
            'priority': first_num(row.get('skill_priority')) or 0,
            'cd': first_num(row.get('cd_round')) or 0,
            'desc': row.get('desc') if isinstance(row.get('desc'), str) else '',
        }

    covered = sum(1 for sid in skills if int(sid) in base)
    with_power = sum(1 for s in skills.values() if s['power'] > 0)
    with_type = sum(1 for s in skills.values() if s['type'])
    print(f'[skills-game-conf] rows={len(rows)} 收录={len(skills)} 跳过={skipped} '
          f'图鉴已有={covered} 图鉴缺={len(skills) - covered} 有威力={with_power} 有属性={with_type}')
    low_agree = {k: v for k, v in element_report.items() if v['total'] >= 5 and v['agree'] / v['total'] < 0.9}
    if low_agree:
        print(f'[warn] 属性映射一致率偏低（保留多数票，人工可复核）：{low_agree}')
    if args.dry_run:
        print('[dry-run] 未写入')
        return 0

    doc = {
        'schema': 1,
        'source': str(conf_path),
        'generated_at': datetime.now(timezone.utc).astimezone().isoformat(timespec='seconds'),
        'count': len(skills),
        'element_by_dam_type': {str(k): v for k, v in sorted(element_map.items())},
        'skills': dict(sorted(skills.items(), key=lambda kv: int(kv[0]))),
    }
    text = json.dumps(doc, ensure_ascii=False, separators=(',', ':')) + '\n'
    for path in (SEED, *MIRRORS):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf-8', newline='')
        print(f'[write] {path} ({len(text)} bytes)')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
