#!/usr/bin/env python3
"""计数域对拍基线快照（ADR-434 · 2026-12-01）。

## 这是什么

`count_domain_compare.py` 的结果快照，供引擎改动前后对比。**不是**发版证据，
是「引擎段数在现有语料上与协议一致的比例」的一个有资格基线（每个回合都过了
`count_domain_ok` 闸）。

## 口径

- 范围：107 局 / 1678 回合，只对 `count_domain_ok == true` 的回合；
- 引擎侧：`explain_hit_count.total`（段数逐通道分解的合计），按 (turn, side, skill_name)
  精确匹配协议施放；
- 协议侧：`casts.jsonl` 的 `targets[].hit_count`；
- 侧别单源：bundle 里 `PetSeed.cluster`（禁用簇号数值推断，ADR-409）；
- 锚定：`anchor=each_turn`——HP / 在场 / 阵亡是输入，逐回合按协议观测锚定
  （`start` 模式下 HP 漂移会让「按自身 HP 判定」的段数出假不一致）；
- 一致 = 引擎段数 == 协议段数。不比伤害值。
- 「有资格但协议侧无对应施放」单列，不计分母。

## 重跑

```
python -I tools/proofs/count_domain_compare.py   # 打印 + 写 observations/count_domain_compare.jsonl
```
对比时以本文件为「改动前」，新跑结果为「改动后」；不一致清单按 (session, turn, side, skill) diff。
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BASELINE = ROOT / "docs" / "proofs" / "observations" / "count_domain_baseline.json"
CURRENT = ROOT / "docs" / "proofs" / "observations" / "count_domain_compare.jsonl"


def main() -> int:
    rows = [json.loads(line) for line in CURRENT.read_text(encoding="utf-8").splitlines() if line.strip()]
    total = len(rows)
    match = sum(1 for r in rows if r["ok"])
    miss = [r for r in rows if not r["ok"]]
    by_skill: dict[str, dict] = {}
    for r in rows:
        entry = by_skill.setdefault(str(r["skill"]), {"match": 0, "miss": 0})
        entry["match" if r["ok"] else "miss"] += 1
    snapshot = {
        "schema": "count_domain_baseline/v1",
        "captured_at": "2026-12-01",
        "schema_note": "v1(97.0%) 因 join 侧别错误作废；v2(94.1%) 过渡值；v3 = 按技能精确匹配 + PF-008；v4 = PF-009~011 修复后 756/756；本版 v5 = 应对变体归一（+160 可比回合）+ 毒印最新写入（marks_before_turn）+ 应对成功协议事实提示。样本内一致率，用途是后续语料的回归基线。",
        "corpus": "docs/collab/damage_dataset_20261130 (107 局)",
        "gate": "count_domain_ok == true",
        "eligible_compared": total,
        "match": match,
        "miss": len(miss),
        "rate_pct": round(match / total * 100, 1) if total else None,
        "miss_rows": miss,
        "by_skill": by_skill,
        "note": "有资格基线。作废链：653/673=97.0%（join 侧别「簇号<400=我方」，ADR-409 作废）→ 528/561=94.1% → 744/756=98.4%（explain 按技能匹配）→ 747/756=98.8%（PF-008 大爆炸）→ 749/756=99.1%（effect_names+嫁祸）→ 751/756=99.3%（PF-010 数据同步）→ 754/756=99.7%（奉献覆盖）→ 755/756=99.9%（anchor=each_turn）→ 756/756（PF-011 虫鸣）→ 920/922=99.8%（应对变体归一 +160 可比回合、毒印最新写入、应对事实提示；追打×3/连续爪击归零）→ 917/919=99.8%（冰点守卫：基线名非变体 ⇒ 不猜，3 回合诚实失去资格）。剩 2 条已归因：撕咬 s019 T29（+2 来源未归因，候选 20630190 冰钻特性层，开放）；趁火打劫 s067（引擎规则在=击败永久+2 走 skillOverride 通道，回放伤害≈1 永不击杀 ⇒ 不触发——伤害域输入缺口，非段数规则错）。样本内数字，见 ADR-434 §5.8。",
    }
    BASELINE.write_text(json.dumps(snapshot, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"基线已写 {BASELINE.relative_to(ROOT)}: {match}/{total} = {snapshot['rate_pct']}% | 不一致 {len(miss)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
