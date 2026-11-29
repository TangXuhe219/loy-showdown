#!/usr/bin/env python3
"""
ADR-012 战斗横幅解析器 · 离线回归验证工具（G8）

用途
----
对 OfflineAnalyzer 产物 JSON（`analysis_rec_*.json`）跑 ADR-012 §五 定义的全部指标，
作为解析器改动的回归基线：任何后续改动都应重跑本脚本并对比。

实现说明
--------
本脚本是 Kotlin `BattleBannerParser` 的**算法等价移植**（纯逻辑，无依赖）。
Kotlin 侧为真相源；本脚本仅用于离线量化，改动解析器后必须同步本文件的解析逻辑。

用法
----
    python tools/verify_banner_parser.py                      # 扫描默认目录全部产物
    python tools/verify_banner_parser.py <file.json> [...]    # 指定文件

指标（ADR-012 §五）
------------------
1. 有效事件误杀数（必须 = 0）
2. Unknown 占比 / 真实漏解析条数
3. `isCounter` 命中数（应对类技能）
4. `skillName` 污染率（含「应对!」前缀或星标残留）
5. `★N` 提取成功率（口径：带星标标记的文本中）
6. G6 精灵名变体压缩率（unique 前缀 → 模糊匹配归并后）
7. `confidence` 字段落盘情况（Q3，仅记录）

已知限制（ADR-012 §1）：
- 离线路径传空阵容列表 → `detail.pet` 恒为 null，**G6 端到端匹配率无法离线验证**，
  只能用指标 6 的变体压缩率做代理，真实效果须实时悬浮窗确认。

✅ 符合 L2-012（docs 为真相源）、L2-014（限制显式标注）
"""

from __future__ import annotations

import glob
import json
import os
import re
import sys
from collections import Counter

# ── 与 Kotlin BattleBannerParser 保持一致的常量 ───────────────────────────────
SKILL_MARKER = "使出了"
SUMMON_MARKER = "召唤了"
COUNTER_MARKER = "应对"
BANNER_MARKERS = [SKILL_MARKER, SUMMON_MARKER, "特性", "力竭", "逃跑", "投降"]
STAR_PREFIX = re.compile(r"^\s*[★食☆*冷會ォ]\s*(\d+)")
STAR_ANY = re.compile(r"^\s*[★食☆*冷會ォ]")
DEFAULT_DIR = os.path.join("temp_references", "docs")


def normalize(text: str) -> str:
    t = re.sub(r"[\s\u00A0]+", " ", text).strip().replace("！", "!")
    t = t.replace("使便出了", SKILL_MARKER).replace("便出了", SKILL_MARKER)
    return t.replace("召喚了", SUMMON_MARKER)


def split_lines(raw: str) -> list[str]:
    return [s.strip() for s in re.split(r"[\n\r]+", raw) if s.strip()]


def levenshtein_at_most_1(a: str, b: str) -> bool:
    if a == b:
        return True
    short, long_ = (a, b) if len(a) <= len(b) else (b, a)
    if len(long_) - len(short) > 1:
        return False
    if len(long_) == len(short):
        diff = 0
        for i in range(len(short)):
            if short[i] != long_[i]:
                diff += 1
                if diff > 1:
                    return False
        return True
    i = j = skip = 0
    while i < len(short) and j < len(long_):
        if short[i] == long_[j]:
            i += 1
            j += 1
        else:
            skip += 1
            j += 1
            if skip > 1:
                return False
    return True


def match_score(name_text: str, candidate: str) -> int | None:
    if not candidate or len(name_text) < len(candidate):
        return None
    if name_text.endswith(candidate):
        return 2
    if len(candidate) < 2:
        return None
    return 1 if levenshtein_at_most_1(name_text[len(name_text) - len(candidate):], candidate) else None


def resolve_among(name_text: str, pets: list[list[str]]) -> str | None:
    best = None
    for names in pets:
        for name in names:
            s = match_score(name_text, name)
            if s is None:
                continue
            key = (s, len(name))
            if best is None or key > best[0]:
                best = (key, name)
    return best[1] if best else None


def parse_line(raw: str, my_pets: list[list[str]], enemy_pets: list[list[str]]):
    """返回 (event, dropped, detail)。"""
    text = normalize(raw)
    if not text:
        return ("Unknown", True, None)
    if not any(m in text for m in BANNER_MARKERS):
        return ("Unknown", True, None)
    if "对手" in text and ("逃跑" in text or "投降" in text):
        return ("Surrendered", False, {})
    m = re.match(r"^特性[:：]\s*(.+)$", text)
    if m:
        return ("TraitEffect", False, {"trait": m.group(1).strip() or None})
    idx = text.find(SKILL_MARKER)
    if idx >= 0:
        before = text[:idx].strip()
        after = text[idx + len(SKILL_MARKER):]
        mm = STAR_PREFIX.match(after)
        star, rest = (int(mm.group(1)), after[mm.end():]) if mm else (None, after)
        segs = [s.strip().rstrip("。.") for s in rest.split("!")]
        segs = [s for s in segs if s]
        is_counter = bool(segs) and segs[0] == COUNTER_MARKER
        skill = next((s for s in reversed(segs) if s != COUNTER_MARKER), None)
        pet = resolve_among(before, my_pets) or resolve_among(before, enemy_pets)
        return ("UseSkill", False, {"pet": pet, "star": star, "skill": skill, "isCounter": is_counter})
    j = text.find(SUMMON_MARKER)
    if j >= 0:
        pet_text = text[j + len(SUMMON_MARKER):].rstrip("!。.")
        return ("Switch", False, {"player": text[:j].strip() or None,
                                  "pet": resolve_among(pet_text, my_pets) or resolve_among(pet_text, enemy_pets)})
    return ("Unknown", False, None)


def parse(raw: str, my_pets, enemy_pets):
    for line in split_lines(raw):
        ev, dropped, det = parse_line(line, my_pets, enemy_pets)
        if not (ev == "Unknown" and dropped):
            return (ev, dropped, det)
    return ("Unknown", True, None)


def collapse_variants(names: list[str]) -> list[str]:
    """G6 代理指标：把互为编辑距离 ≤1 的精灵名前缀归并为代表名。"""
    reps: list[str] = []
    for n in sorted(set(names), key=len, reverse=True):
        if any(match_score(n, r) is not None for r in reps):
            continue
        reps.append(n)
    return reps


def report(path: str) -> dict:
    data = json.load(open(path, encoding="utf-8"))
    bs = data["bannerSequence"]
    base_valid = sum(1 for b in bs if b["event"] != "Unknown")
    base_unk = len(bs) - base_valid

    dropped = new_unknown = 0
    kinds: Counter = Counter()
    counter_hits = polluted = 0
    star_ok = star_tagged = 0
    pet_prefix: list[str] = []
    conf_present = conf_null = 0
    samples_new: list[str] = []
    samples_polluted: list[str] = []

    for b in bs:
        raw = b["raw"]
        # G5 污染检测（基于原始产物的 skillName，衡量「改动前的基线」）
        if b["event"] == "UseSkill":
            sk = b["detail"].get("skillName")
            sk = sk if isinstance(sk, str) else None
            if sk and (COUNTER_MARKER in sk or re.match(r"^\s*[★食]?\s*\d", sk)):
                polluted += 1
                if len(samples_polluted) < 5:
                    samples_polluted.append(sk)
            after = raw.split(SKILL_MARKER, 1)[1] if SKILL_MARKER in raw else ""
            if STAR_ANY.match(after):
                star_tagged += 1
                if STAR_PREFIX.match(after):
                    star_ok += 1
        if isinstance(b.get("confidence"), (int, float)):
            conf_present += 1
        else:
            conf_null += 1

        ev, is_dropped, det = parse(raw, [], [])
        if ev == "Unknown" and is_dropped:
            dropped += 1
            continue
        if ev == "Unknown":
            new_unknown += 1
            if len(samples_new) < 8:
                samples_new.append(raw)
        else:
            kinds[ev] += 1
            if ev == "UseSkill":
                if det["isCounter"]:
                    counter_hits += 1
                if det["pet"] is None and raw.find(SKILL_MARKER) > 0:
                    pet_prefix.append(normalize(raw)[: raw.find(SKILL_MARKER)].strip())

    valid_now = sum(kinds.values())
    reps = collapse_variants([p for p in pet_prefix if p])
    total = len(bs)
    return {
        "file": os.path.basename(path),
        "total": total,
        "base_valid": base_valid,
        "base_unknown_pct": round(base_unk / total * 100, 1),
        "dropped": dropped,
        "new_unknown": new_unknown,
        "unknown_pct_after": round(new_unknown / total * 100, 1),
        "valid_now": valid_now,
        "killed": base_valid - valid_now,
        "kinds": dict(kinds),
        "counter_hits": counter_hits,
        "polluted_base": polluted,
        "polluted_pct": round(polluted / max(base_valid, 1) * 100, 1),
        "star_tagged": star_tagged,
        "star_ok": star_ok,
        "star_rate": round(star_ok / star_tagged * 100, 1) if star_tagged else None,
        "pet_variants": len(set(p for p in pet_prefix if p)),
        "pet_after_g6": len(reps),
        "conf_present": conf_present,
        "conf_null": conf_null,
        "samples_new": samples_new,
        "samples_polluted": samples_polluted,
    }


def main(argv: list[str]) -> int:
    paths = argv[1:] or sorted(glob.glob(os.path.join(DEFAULT_DIR, "analysis_rec_*.json")))
    if not paths:
        print(f"未找到产物 JSON：{DEFAULT_DIR}/analysis_rec_*.json")
        return 1
    rows = [report(p) for p in paths]
    for r in rows:
        print(f"\n=== {r['file']}")
        print(f"  基线             : 总 {r['total']} / 有效 {r['base_valid']} / Unknown {r['base_unknown_pct']}%")
        print(f"  治理后           : 噪声丢弃 {r['dropped']} / 真实漏解析 {r['new_unknown']}"
              f" ({r['unknown_pct_after']}%)")
        print(f"  有效事件         : {r['valid_now']} / {r['base_valid']}  "
              f"{'✅ 零误杀' if r['killed'] <= 0 else f'❌ 误杀 {r['killed']}'}"
              f"{f'（净 +{-r['killed']}）' if r['killed'] < 0 else ''}")
        print(f"  事件构成         : {r['kinds']}")
        print(f"  G5 应对技能      : {r['counter_hits']} 条")
        print(f"  G5 基线污染      : {r['polluted_base']} 条 ({r['polluted_pct']}%) {r['samples_polluted']}")
        print(f"  ★N 提取成功率    : {r['star_rate']}%  ({r['star_ok']}/{r['star_tagged']} 带标记文本)")
        print(f"  G6 精灵名变体    : {r['pet_variants']} → {r['pet_after_g6']}（归并代理指标）")
        print(f"  Q3 confidence    : 有值 {r['conf_present']} / null {r['conf_null']}")
        if r["samples_new"]:
            print(f"  疑似新句式样本   : {r['samples_new']}")
    print("\n注：离线路径传空阵容列表，`detail.pet` 恒 null；G6 端到端须实时悬浮窗确认（ADR-012 §一）。")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
