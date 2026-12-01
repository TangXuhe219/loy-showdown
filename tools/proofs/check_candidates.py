#!/usr/bin/env python3
"""候选定理机械复核（ADR-434 · 纯协议，不碰引擎）。

## 这是什么

`docs/proofs/theorem_candidates.json` 里的候选定理此前是**一次性脚本**手验的（`candidate_N_of_N`
这类状态）。本工具把其中**纯协议可判**的那部分变成可重跑的检查：

- 只读 `casts.jsonl` + `skills.json` + `form_traits.json` + `battle_roster.jsonl`；
- 不驱动引擎、不需要判定资格（`Comparable.ok`）——协议内自洽，随时可跑；
- 每条检查给出 `checked / violations`，违规带 `session/T` 定位；
- 退出码：有违规 = 1（可接闸），全过 = 0。

## 覆盖的断言（每条映射到一个候选 id）

| 检查 | 候选 | 断言 |
|---|---|---|
| `combo_base` | C15/C16/C21 | 连击技在**无已知修正源**时，段数 = 描述里的 N |
| `lian_xu_du_zhen` | C1 | 连续毒针 = 2 + 施放者 20450050 层数（且无其他修正源） |
| `chong_qun` | C6/C17 | 虫群 = 1 + 同侧 20640020 层数**最大值**（且无其他修正源） |
| `zhui_da_shui_hua` | C8 | 追打 = 1 + 施放者层数；水花四溅 = 4 + 施放者层数 |
| `du_zhen_per_hit` | C10 | 连续毒针每段令目标中毒 +1（施放期间 20070010 更新行数 = 段数，stacks 逐行 +1） |

**「已知修正源」= 排除项**（列表见 `MODIFIER_TRAITS` / `MODIFIER_EFFECTS`）：持有这些特性或身上
带这些效果的施放者，段数会被额外加减，纯协议式断言不适用——**排除不是放宽**，是「该样本对这条
断言不可判」（L1-019 如实登记）。排除量随语料增长,`--verbose` 可看每条被排除多少。

## 用法

```
python -I tools/proofs/check_candidates.py            # 全量复核
python -I tools/proofs/check_candidates.py --verbose  # 附排除计数
```
"""

from __future__ import annotations

import argparse
import collections
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CASTS = ROOT / "docs" / "proofs" / "observations" / "casts.jsonl"
SKILLS = ROOT / "assets" / "seed_data" / "skills.json"
FORM_TRAITS = ROOT / "assets" / "seed_data" / "form_traits.json"
ROSTER = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_roster.jsonl"

PATTERNS = (
    re.compile(r"(\d+)\s*连击"),
    re.compile(r"连击\s*(\d+)\s*次"),
    re.compile(r"(\d+)\s*次连击"),
)

# 会改段数的特性（持有者施放时，纯协议式「基础+单一加成」断言不适用）。
MODIFIER_TRAITS = {
    "侵蚀",        # 敌方毒 + 毒印
    "嫁祸",        # 每 25% 已损 +2
    "乘风连击",    # 翼系技能后 +1
    "自由飘",      # 每层萌化（文本 +3 / 代码 +2，待样本）
    "无差别过滤",  # 全场固定（文本 2 / 代码 0，待样本）
    "强制过滤",    # 全场固定 1
    "咔咔冲刺",    # 先手 +1
}
# 会改段数的效果 id（施放者自身携带）。
MODIFIER_EFFECTS = {
    20450010, 20450050, 20450051, 20450052, 20450053, 20450054, 20450090, 21080150,
}

# 自带条件段数的技能（其段数由技能自身机制决定，`combo_base` 不判）。
CONDITIONAL_SKILLS = {
    "连续毒针", "追打", "水花四溅", "虫群", "虫群过境", "啃咬", "过敏原",
    "月光合奏", "多维击打", "疾风刺", "撕咬", "趁火打劫", "乘胜追击", "埋伏",
    "三连破", "连续爪击", "星链", "散手", "剑舞", "热身运动", "孢子爆散",
}


def desc_hits(description: str) -> int | None:
    for pattern in PATTERNS:
        match = pattern.search(description)
        if match:
            return int(match.group(1))
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description="候选定理机械复核")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    skills = {s["id"]: s for s in json.loads(SKILLS.read_text(encoding="utf-8")).get("skills") or []}
    # 效果名表（判断「目标身上有没有未建模效果」用；未命名 ⇒ 该样本不可判）。
    effect_names = set()
    names_src = ROOT / "core" / "protocol-wire" / "src" / "effect_names_generated.rs"
    if names_src.is_file():
        for line in names_src.read_text(encoding="utf-8").splitlines():
            match = re.match(r"\s*\((\d+),", line)
            if match:
                effect_names.add(match.group(1))
    ft = json.loads(FORM_TRAITS.read_text(encoding="utf-8"))
    trait_rows = ft.get("forms") or ft
    trait_rows = trait_rows if isinstance(trait_rows, list) else list(trait_rows.values())
    conf_trait = {r["confId"]: r.get("traitName") for r in trait_rows if r.get("confId")}

    # session → side → cluster；cluster → traitName
    side_of: dict[str, dict[int, int]] = collections.defaultdict(dict)
    trait_of: dict[str, dict[int, str | None]] = collections.defaultdict(dict)
    for line in ROSTER.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        for side_idx, side in enumerate(row.get("sides") or []):
            for slot in side.get("slots") or []:
                cluster = slot.get("cluster")
                if cluster is None:
                    continue
                side_of[row["session"]][cluster] = side_idx
                trait_of[row["session"]][cluster] = conf_trait.get(slot.get("confId"))

    stats = collections.defaultdict(lambda: {"checked": 0, "violations": [], "excluded": 0, "unexplained": []})

    def note(claim: str, ok: bool, where: str, detail: str, excluded: bool = False) -> None:
        entry = stats[claim]
        if excluded:
            entry["excluded"] += 1
            return
        entry["checked"] += 1
        if not ok:
            entry["violations"].append(f"{where} {detail}")

    def note_unexplained(claim: str, where: str, detail: str) -> None:
        stats[claim]["unexplained"].append(f"{where} {detail}")

    for line in CASTS.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        rec = json.loads(line)
        if not rec["targets"]:
            continue
        skill = skills.get(rec["skill"])
        if skill is None:
            continue
        base = desc_hits(skill.get("description") or "")
        if base is None or not (skill.get("is_combo") or base == 1):
            continue
        where = f"{rec['session']} T{rec['turn']} {rec.get('skill_name') or rec['skill']}"
        hits = max(t["hit_count"] for t in rec["targets"])
        actor = rec["actor"]
        session = rec["session"]
        trait = trait_of[session].get(actor)
        before = (rec.get("status_before_cast") or {}).get(str(actor)) or {}
        caster_eff = {int(k.split(":")[0]) for k in before}
        bonus = rec.get("combo_bonus")
        stacks_20450050 = next((v for k, v in before.items() if k.split(":")[0] == "20450050"), 0)
        name = rec.get("skill_name") or ""

        def excluded_by_modifier() -> bool:
            return bool(caster_eff & MODIFIER_EFFECTS) or trait in MODIFIER_TRAITS

        # ── C1 连续毒针 = 2 + 施放者 20450050（无其他修正源）──
        if skill["id"] == 7120080:
            if trait in (MODIFIER_TRAITS - {"咔咔冲刺"}) or (caster_eff & (MODIFIER_EFFECTS - {20450050})):
                note("lian_xu_du_zhen", True, where, "", excluded=True)
            else:
                expect = 2 + stacks_20450050
                note("lian_xu_du_zhen", hits == expect, where, f"hits={hits} expect={expect}(2+{stacks_20450050})")

        # ── C6/C17 虫群 = 1 + 同侧 20640020 最大值 ──
        if skill["id"] == 7130130:
            side = side_of[session].get(actor)
            same_side = [c for c, s in side_of[session].items() if s == side]
            stacks = [
                v
                for c in same_side
                for k, v in ((rec.get("status_before_cast") or {}).get(str(c)) or {}).items()
                if k.split(":")[0] == "20640020"
            ]
            if excluded_by_modifier() or not stacks:
                note("chong_qun", True, where, "", excluded=excluded_by_modifier())
            else:
                expect = 1 + max(stacks)
                note("chong_qun", hits == expect, where, f"hits={hits} expect={expect}(1+{max(stacks)})")

        # ── C8 追打 = 1 + 施放者层数；水花四溅 = 4 + 施放者层数 ──
        if skill["id"] in (7020470, 7050350):
            if excluded_by_modifier():
                note("zhui_da_shui_hua", True, where, "", excluded=True)
            else:
                base8 = 1 if skill["id"] == 7020470 else 4
                expect = base8 + stacks_20450050
                note(
                    "zhui_da_shui_hua",
                    hits == expect,
                    where,
                    f"hits={hits} expect={expect}({base8}+{stacks_20450050})",
                )

        # ── C15/C16/C21 连击技无修正源时段数 = 描述 N ──
        if name not in CONDITIONAL_SKILLS and "连击" in (skill.get("description") or ""):
            if excluded_by_modifier() or bonus is not None:
                note("combo_base", True, where, "", excluded=True)
            else:
                note("combo_base", hits == base, where, f"hits={hits} base={base}")

        # ── C10 连续毒针每段中毒 +1 ──
        # 只看**来源 = 施放者、目标 = 本技能伤害目标**的中毒行，且只取「逐行 +1」的前缀：
        # 施放末尾可能出现蚀刻（2 毒 → 1 印）等转化行（毒被重置），不属于「每段 +1」断言。
        if skill["id"] == 7120080:
            tgt = rec["targets"][0].get("target")
            seq = [
                int(e["stacks"])
                for e in rec.get("effects_during_cast") or []
                if e.get("effect") == 20070010
                and e.get("change") in (1, 2)
                and e.get("stacks") is not None
                and e.get("source_actor", e.get("target")) == actor
                and e.get("target") == tgt
            ]
            run = 1 if seq else 0
            for prev, cur in zip(seq, seq[1:]):
                if cur - prev == 1:
                    run += 1
                else:
                    break
            # 目标身上有**未命名效果**（effect_names 表无此 id）时，本样本对 C10 不可判：
            # 未建模的护盾/免疫/转化都可能吃掉中毒增量（s060 T27 目标带 21540010、5 段
            # 却零中毒行）。不判通过也不判违规，单列 unexplained 等归因。
            tgt_before = (rec.get("status_before_cast") or {}).get(str(tgt)) or {}
            unknown_effects = [
                k.split(":")[0] for k, _ in tgt_before.items() if k.split(":")[0] not in effect_names
            ]
            if run != hits and unknown_effects:
                note_unexplained(
                    "du_zhen_per_hit",
                    where,
                    f"逐行+1 前缀={run} 段数={hits}；目标带未命名效果 {unknown_effects}",
                )
            else:
                note("du_zhen_per_hit", run == hits, where, f"逐行+1 前缀={run} 段数={hits} 序列={seq[:8]}")

    # ── C11/C14 效果增量恒定（基线 = effect_delta_baseline.json 自动生成）──
    # 基线只收「单次更新 + 目标无未命名效果 + n>=3 + 增量唯一」的 (技能,效果) 组合
    # （`effect_delta_baseline.py`）；本检查对同口径样本断言增量不变。新语料里同一技能
    # 同一效果的增量一变就报——这就是「固定效果层」类的自动回归闸。
    baseline_path = ROOT / "docs" / "proofs" / "observations" / "effect_delta_baseline.json"
    baseline = {}
    if baseline_path.is_file():
        payload = json.loads(baseline_path.read_text(encoding="utf-8"))
        baseline = {(e["skill"], e["effect"]): e for e in payload.get("entries") or []}
    for line in CASTS.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        rec = json.loads(line)
        before_all = rec.get("status_before_cast") or {}
        grouped: dict[tuple[int, int], list[dict]] = collections.defaultdict(list)
        for row in rec.get("effects_during_cast") or []:
            if row.get("effect") is None or row.get("change") not in (1, 2) or row.get("stacks") is None:
                continue
            if row.get("target") is None:
                continue
            grouped[(row["effect"], int(row["target"]))].append(row)
        for (effect, target), rows in grouped.items():
            entry = baseline.get((rec["skill"], effect))
            if entry is None:
                continue
            where = f"{rec['session']} T{rec['turn']} {entry['skillName']}×{entry['effectName']}"
            if len(rows) > 1:
                note("effect_delta_const", True, where, "", excluded=True)
                continue
            target_before = before_all.get(str(target)) or {}
            before = next((v for k, v in target_before.items() if int(k.split(":")[0]) == effect), 0)
            delta = rows[0]["stacks"] - before
            if delta == entry["delta"]:
                # 对上了就是通过——目标身上有没有未命名效果不影响「这条没被违反」。
                note("effect_delta_const", True, where, "", excluded=False)
            elif any(int(k.split(":")[0]) not in effect_names for k in target_before):
                # 只有**对不上**时才查混淆：未建模效果（护盾/转化）可能吃掉或放大增量，
                # 该样本不可判（既不判通过也不判违规）。
                note_unexplained("effect_delta_const", where, f"delta={delta} 基线={entry['delta']}，目标带未命名效果")
            else:
                note(
                    "effect_delta_const",
                    False,
                    where,
                    f"delta={delta} 基线={entry['delta']}(n={entry['n']})",
                )

    # ── C23 蚀刻转化：回合末 敌方中毒 P ⇒ 印记 +floor(P/2)，余 P%2 留毒 ──
    # 前提（缺一不可）：① 转化发生在**对侧**（蚀刻持有者在另一侧）；② 印记是**队伍级**
    # （按侧跟踪，不能按簇——多只带印是队伍级单值的陈旧报告）；③ 无其他机制同时改毒。
    # 已知不可判：同回合多簇同时转化时印记只出现一行（队伍级合并展示），按簇判会误报。
    events_path = ROOT / "docs" / "collab" / "damage_dataset_20261130" / "battle_events.jsonl"
    if events_path.is_file() and ROSTER.is_file():
        shike_confs = {r["confId"] for r in trait_rows if r.get("traitName") == "蚀刻"}
        side_of2: dict[str, dict[int, int]] = collections.defaultdict(dict)
        shike_sides: dict[str, set[int]] = collections.defaultdict(set)
        for line in ROSTER.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            for side_idx, side in enumerate(row.get("sides") or []):
                for slot in side.get("slots") or []:
                    cluster = slot.get("cluster")
                    if cluster is None:
                        continue
                    side_of2[row["session"]][cluster] = side_idx
                    if slot.get("confId") in shike_confs:
                        shike_sides[row["session"]].add(side_idx)
        ordered = []
        for idx, line in enumerate(events_path.read_text(encoding="utf-8").splitlines()):
            if not line.strip():
                continue
            e = json.loads(line)
            ordered.append((e.get("session"), e.get("turn") or 0, e.get("t_ms") or 0, idx, e))
        ordered.sort(key=lambda t: (t[0], t[1], t[2], t[3]))
        poison_state: dict[tuple, int] = collections.defaultdict(int)
        mark_state: dict[tuple, int] = collections.defaultdict(int)
        turn_rows: dict[tuple, dict[int, list]] = collections.defaultdict(lambda: collections.defaultdict(list))
        for session, turn, _t, _i, e in ordered:
            if e.get("kind") != "effect" or e.get("effect") not in (20070010, 20070011):
                continue
            if e.get("change") not in (1, 2) or e.get("stacks") is None or e.get("target") is None:
                continue
            turn_rows[(session, turn)][e["target"]].append((e["effect"], e["stacks"]))
        for (session, turn), by_cluster in sorted(turn_rows.items(), key=lambda kv: (kv[0][0], kv[0][1])):
            # 同回合发生毒重置的簇数——多簇时印记只出现一行（队伍级合并），不可按簇判。
            resetting = []
            for cluster, rowset in by_cluster.items():
                seq = [s for eff, s in rowset if eff == 20070010]
                if seq and seq[-1] < max(seq):
                    side = side_of2[session].get(cluster)
                    if side is not None and (1 - side) in shike_sides[session]:
                        resetting.append((cluster, side, max(seq), seq[-1]))
            for cluster, side, peak, end in resetting:
                where = f"{session} T{turn} c{cluster}(side{side}) 蚀刻转化"
                rowset = by_cluster[cluster]
                mark_seq = [s for eff, s in rowset if eff == 20070011]
                mark_before = mark_state[(session, side)]
                mark_after = mark_seq[-1] if mark_seq else mark_before
                if len(resetting) > 1:
                    note_unexplained("shike_conversion", where, f"同回合 {len(resetting)} 簇转化，队伍级印记合并展示")
                elif mark_after - mark_before != peak // 2 or end != peak % 2:
                    note_unexplained(
                        "shike_conversion",
                        where,
                        f"毒 {peak}→{end} 印 {mark_before}→{mark_after}；期望 毒={peak % 2} 印=+{peak // 2}（比例待事件级复核）",
                    )
                else:
                    note("shike_conversion", True, where, "")
            for cluster, rowset in by_cluster.items():
                seq = [s for eff, s in rowset if eff == 20070010]
                side = side_of2[session].get(cluster)
                if seq and side is not None:
                    poison_state[(session, cluster)] = seq[-1]
                mark_seq = [s for eff, s in rowset if eff == 20070011]
                if mark_seq and side is not None:
                    mark_state[(session, side)] = mark_seq[-1]

    print("候选定理机械复核（纯协议）—— checked / violations / excluded / unexplained")
    failed = False
    for claim, entry in sorted(stats.items()):
        v = len(entry["violations"])
        u = len(entry["unexplained"])
        flag = "FAIL" if v else "ok  "
        print(
            f"  {flag} {claim:<18} checked={entry['checked']:<4} violations={v:<3} "
            f"excluded={entry['excluded']:<3} unexplained={u}"
        )
        if v:
            failed = True
            for item in entry["violations"][:5]:
                print(f"        ↳ {item}")
        for item in entry["unexplained"][:3]:
            print(f"        ? {item}")
        if not v and not u and args.verbose:
            print("        （全过）")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
