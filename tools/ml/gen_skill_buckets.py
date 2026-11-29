#!/usr/bin/env python3
"""技能→动作桶映射表生成器（ADR-138 P0 gate 前置②）。

契约（规划稿 v1.5 §2.5；2026-10-17 用户拍板聚能单列）：
- 桶 A1~A11；优先级：A2(速攻) > A1(高伤，power≥中位数) > A7(defense 类别)
  > 效果族桶(A3~A8，按描述中最早出现的效果族判定) > A10 兜底；
- **A11 = 聚能**（引擎内建通用特殊技能，不在 skills 表；`UNIVERSAL_SKILLS`
  名称兜底注入 by_name——战略资源动作与战术技能分层）。
- 效果族 v1 来源 = **描述文本确定性解析**（skills.json description 的
  `<desc_id=...>label</>` 标记 + 子句方向词）。**全量引擎效果族注册表尚不存在**
  （skill_effects 仅覆盖 1 技）——本解析登记为 L1-019 近似债，收敛路径 =
  引擎效果族注册表接入；A10 占比与双命中统计随表交付（>15% 触发重估）。

产出：core/battle-ai/src/data/skill_buckets.json（生成物禁手改，入版本控制）
用法：
    python tools/ml/gen_skill_buckets.py            # 生成并写盘 + 打印报告
    python tools/ml/gen_skill_buckets.py --check    # 校验在库产物与重算一致
"""

import argparse
import json
import re
import statistics
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SKILLS = ROOT / "assets" / "seed_data" / "skills.json"
TERM_FAMILIES = ROOT / "tools" / "ml" / "data" / "skill_term_families.json"
OUT = ROOT / "core" / "battle-ai" / "src" / "data" / "skill_buckets.json"

DESC_ID_RE = re.compile(r"<desc_id=(\d+)>")

CLAUSE_SEP = re.compile(r"[。；;]")
DIR_ENEMY = re.compile(r"敌方|对手")
DIR_SELF = re.compile(r"自己|己方|我方")

FAMILY_KEYWORDS = {
    "A8": [r"天气", r"霜天", r"沙暴", r"放晴", r"雨天", r"晴天", r"雪天", r"冰雹", r"日照", r"霜降"],
    "A7": [r"恢复", r"回复", r"治疗", r"护盾", r"减伤", r"抵挡", r"回血", r"生命值"],
    "A6": [r"(?:减少|扣除|封锁|降低|无法).{0,8}(?:能量|能耗|聚能)"],
    "A5": [r"(?:增益|提升|增加|强化|提高|获得).{0,10}(?:攻击|魔攻|物攻|速度|防御|闪避|命中|暴击|暴击率|层)",
           r"全技能减少\d*点?能耗", r"能耗减少", r"恢复\d+点能量"],
    "A4": [r"印记", r"形态", r"变化", r"重排", r"下移", r"上移", r"复制", r"转移", r"换位"],
    "A3": [r"灼烧", r"中毒", r"冻结", r"麻痹", r"睡眠", r"混乱", r"诅咒", r"流血", r"负面", r"削弱"],
}
# 同位置命中的确定性次序（越小越优先）
FAMILY_ORDER = ["A8", "A7", "A6", "A5", "A4", "A3"]


def load_skills():
    data = json.loads(SKILLS.read_text(encoding="utf-8"))
    return data if isinstance(data, list) else data.get("skills", data)


def power_value(skill):
    """skills.json 的 power 为 {type,value,description} 结构；取 value（无则 None）。"""
    p = skill.get("power")
    if isinstance(p, dict):
        return p.get("value")
    return p


def load_term_families():
    """官方术语注册表（desc_id → 效果族；人工对表，见文件 note）。"""
    data = json.loads(TERM_FAMILIES.read_text(encoding="utf-8"))
    return {int(k): v for k, v in data["families"].items()}, data["version"]


def registry_hits(desc: str, families):
    """desc_id 路径：官方术语注册表命中（null=机制不入族，不猜）。"""
    hits = []
    for m in DESC_ID_RE.finditer(desc):
        fam = families.get(int(m.group(1)))
        if fam:
            hits.append((m.start(), fam, "registry"))
    hits.sort(key=lambda h: (h[0], FAMILY_ORDER.index(h[1])))
    return hits


def family_hits(desc: str):
    """返回 [(位置, 桶, 子句方向)]，方向取子句级（敌方 / self / neutral）。"""
    hits = []
    offset = 0
    for clause in CLAUSE_SEP.split(desc):
        if clause:
            if DIR_ENEMY.search(clause):
                direction = "enemy"
            elif DIR_SELF.search(clause):
                direction = "self"
            else:
                direction = "neutral"
            for bucket, patterns in FAMILY_KEYWORDS.items():
                for pat in patterns:
                    m = re.search(pat, clause)
                    if not m:
                        continue
                    # 方向约束（印记/负面族须敌方或中性；增益族须自己或中性）
                    if bucket == "A3" and direction == "self":
                        continue
                    if bucket == "A6" and direction != "enemy":
                        continue
                    if bucket == "A5" and direction == "enemy":
                        continue
                    if bucket == "A4" and direction == "enemy":
                        continue
                    hits.append((offset + m.start(), bucket, direction))
        offset += len(clause) + 1
    hits.sort(key=lambda h: (h[0], FAMILY_ORDER.index(h[1])))
    return hits


def classify(skill, power_median, term_families):
    cat = skill.get("category") or ""
    power = power_value(skill)
    desc = skill.get("description") or ""
    # C 路径：官方术语注册表优先（desc_id → 效果族）；未命中再退文本解析
    hits = registry_hits(desc, term_families)
    if not hits:
        hits = [(p, b, "text") for p, b, _ in family_hits(desc)]
    families = {h[1] for h in hits}

    # ① 形态优先：速攻
    if cat in ("physical", "magical") and (skill.get("is_swift") or (skill.get("priority") or 0) > 0):
        return "A2", "swift/priority", hits
    # ② 形态优先：高伤
    if cat in ("physical", "magical") and power is not None and power >= power_median:
        return "A1", f"power>={power_median}", hits
    # ③ 类别优先：defense
    if cat == "defense":
        return "A7", "category=defense", hits
    # ④ 效果族（最早出现者；source ∈ registry/text）
    if hits:
        return hits[0][1], f"{hits[0][2]}-family@{hits[0][0]}", hits
    # ⑤ 兜底（细分原因，供 A10 交付门分解）
    if cat in ("physical", "magical"):
        return "A10", "a10_low_power_damage", hits
    if cat == "status":
        return "A10", "a10_status_unparsed", hits
    return "A10", "a10_other", hits


def build():
    skills = load_skills()
    powers = [power_value(s) for s in skills
              if s.get("category") in ("physical", "magical") and power_value(s) is not None]
    power_median = int(statistics.median(powers)) if powers else 0

    term_families, term_version = load_term_families()
    by_uid, by_name, by_game_id = {}, {}, {}
    counts, reasons, name_dups = Counter(), defaultdict(int), []
    a1_effect, a7_a5, a1_a7, multi_family = [], [], [], []
    sources = Counter()
    name_seen = {}

    for s in skills:
        uid = s.get("skill_uid") or ""
        name = s.get("name") or ""
        gid = s.get("game_skill_id")
        bucket, reason, hits = classify(s, power_median, term_families)
        src = "registry" if any(h[2] == "registry" for h in hits) else ("text" if hits else "none")
        sources[src] += 1
        counts[bucket] += 1
        reasons[reason.split("@")[0]] += 1
        if uid:
            by_uid[uid] = bucket
        if gid is not None:
            by_game_id[str(gid)] = bucket
        if name:
            if name in name_seen:
                name_dups.append(name)
            else:
                name_seen[name] = bucket
                by_name[name] = bucket
        families = {h[1] for h in hits}
        if bucket == "A1" and families:
            a1_effect.append(name)
        if bucket == "A1" and "A7" in families:
            a1_a7.append(name)
        if s.get("category") == "defense" and "A5" in families:
            a7_a5.append(name)
        if len(families) >= 2:
            multi_family.append({"name": name, "families": sorted(families), "picked": bucket})

    total = len(skills)
    # 通用特殊技能（引擎内建 runtime skill，不在 skills 表）：名称/游戏 id 兜底注入。
    universal_skills = {"聚能": "A11"}
    universal_game_skill_ids = {"7000010": "A11"}  # 聚能通用动作 id（protocol-wire turn.rs 槽 13）
    for name, bucket in universal_skills.items():
        by_name[name] = bucket
    for gid, bucket in universal_game_skill_ids.items():
        by_game_id[gid] = bucket
    # A10 交付门分解（>15% 触发重议时的可决策依据）
    a10_breakdown = {
        "low_power_damage": reasons.get("a10_low_power_damage", 0),
        "status_unparsed": reasons.get("a10_status_unparsed", 0),
        "other": reasons.get("a10_other", 0),
    }
    # power_med 敏感度（A1/A10 此消彼长；供 P1 校准参考）
    sensitivity = []
    for med in (0, 40, 75, 100):
        a1 = sum(1 for s in skills
                 if s.get("category") in ("physical", "magical")
                 and not (s.get("is_swift") or (s.get("priority") or 0) > 0)
                 and power_value(s) is not None and power_value(s) >= med)
        sensitivity.append({"power_med": med, "a1": a1, "a10_est": counts.get("A10", 0) - (a1 - counts.get("A1", 0))})
    report = {
        "total_skills": total,
        "power_median": power_median,
        "bucket_counts": dict(sorted(counts.items())),
        "a10_ratio": round(counts.get("A10", 0) / total, 4) if total else 0.0,
        "a10_breakdown": a10_breakdown,
        "a10_gate": {
            "threshold": 0.15,
            "fired": counts.get("A10", 0) / total > 0.15 if total else False,
            "action": "触发效果族注册表补全或桶表重议（L1-019 登记）",
            "power_med_sensitivity": sensitivity,
        },
        "source_counts": dict(sorted(sources.items())),
        "universal_skills": universal_skills,
        "universal_game_skill_ids": universal_game_skill_ids,
        "term_registry_version": term_version,
        "reason_counts": dict(sorted(reasons.items())),
        "double_hit": {
            "a1_with_effect_family": len(a1_effect),
            "a1_with_effect_samples": a1_effect[:12],
            "a7_defense_with_buff_family": len(a7_a5),
            "a1_with_heal_family": len(a1_a7),
            "a1_with_heal_samples": a1_a7[:12],
            "multi_family": len(multi_family),
            "multi_family_samples": multi_family[:12],
        },
        "name_duplicates": sorted(set(name_dups)),
        "parser": "desc-id-registry-v1 + text-fallback（C 路径：官方术语注册表优先；引擎导出为长期收敛，L1-019）",
    }
    return {
        "version": 3,
        "source": "assets/seed_data/skills.json",
        "generator": "tools/ml/gen_skill_buckets.py",
        "params": {"power_median": power_median, "parser": "desc-id-registry-v1", "term_registry_version": term_version},
        "by_uid": dict(sorted(by_uid.items())),
        "by_name": dict(sorted(by_name.items())),
        "by_game_skill_id": dict(sorted(by_game_id.items())),
        "report": report,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="校验在库产物与重算一致（CI/保鲜）")
    args = ap.parse_args()
    built = build()
    text = json.dumps(built, ensure_ascii=False, indent=1) + "\n"
    if args.check:
        if not OUT.exists():
            raise SystemExit(f"[check] 产物缺失：{OUT}")
        if OUT.read_text(encoding="utf-8") != text:
            raise SystemExit("[check] 产物过期——重跑 gen_skill_buckets.py 并提交")
        print("[check] OK：产物与重算一致")
        return
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(text, encoding="utf-8")
    r = built["report"]
    print(f"[gen] 写出 {OUT.relative_to(ROOT)}（{r['total_skills']} 技，power_median={r['power_median']}）")
    print(f"[gen] 桶分布: {r['bucket_counts']}")
    print(f"[gen] A10 占比 = {r['a10_ratio']:.2%}（>15% 触发效果族注册表补全/桶表重议）")
    print(f"[gen] 双命中: A1×效果族={r['double_hit']['a1_with_effect_family']} "
          f"A7×增益={r['double_hit']['a7_defense_with_buff_family']} "
          f"A1×治疗={r['double_hit']['a1_with_heal_family']} "
          f"多效果族={r['double_hit']['multi_family']}")
    print(f"[gen] 重名技能（by_name 仅首见）: {r['name_duplicates']}")


if __name__ == "__main__":
    main()
