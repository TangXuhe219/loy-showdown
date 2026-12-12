#!/usr/bin/env python3
"""灼烧 tick 判别样本提取器（ADR-470 批3 · 灼烧公式判别的前置工具）。

一句话：扫 battle_ledger 全部账本，提取 skillId=200700（灼烧 tick）的伤害链，
并从同库 creature_snapshot 取受害宠（我方）maxHp/types，输出「公式判别表」——
两候选公式逐链验算：
  A（现引擎）：base=floor(maxHp×2%×层数)；damage=round(base×克制×减免)
  B（判别假设）：damage=floor(maxHp×2%×层数×克制×减免)（不在中间步取整）
层数 S 未知时用「衰减半序」枚举（S_i+1 = floor(S_i/2)，可被重施打断）。

用法：python -I tools/verify/burn_tick_samples.py [--ledger <账本目录>]
（默认扫 %APPDATA%/com.loyshowdown.desktop/battle_ledger 全部账本）

判读：A 全错 / B 全对的链 = 判别链；B 需 ≥3 条独立判别链才可改引擎公式
（CORR 纪律：机制修正只认协议判别样本）。
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import sys
from pathlib import Path

BURN_SKILL_ID = 200700


def load_snapshot_facts(nd: str) -> dict[str, dict]:
    """我方受害宠 maxHp/types（敌方六维未知，本工具只判我方受害链）。"""
    facts: dict[str, dict] = {}
    for line in open(nd, encoding="utf-8"):
        try:
            o = json.loads(line)
        except Exception:
            continue
        if o.get("event_kind") != "creature_snapshot":
            continue
        cre = (o.get("payload") or {}).get("creatures")
        if not cre:
            continue
        try:
            cre = json.loads(cre)
        except Exception:
            continue
        for pet in cre.get("my", []):
            st = pet.get("stats") or []
            hp = st[0].get("total") if st else None
            if pet.get("name") and hp:
                facts[pet["name"]] = {"maxHp": hp, "types": pet.get("types") or []}
    return facts


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ledger", default=None, help="账本根目录（默认 %APPDATA% battle_ledger）")
    args = ap.parse_args()
    base = args.ledger or os.path.expandvars(
        r"%APPDATA%\com.loyshowdown.desktop\battle_ledger"
    )
    chains: dict[tuple[str, str], list] = {}
    for nd in sorted(glob.glob(base + r"\ledger_*\ledger_*.ndjson")):
        facts = load_snapshot_facts(nd)
        for line in open(nd, encoding="utf-8"):
            try:
                o = json.loads(line)
            except Exception:
                continue
            if o.get("event_kind") != "damage":
                continue
            led = (o.get("payload") or {}).get("ledger")
            try:
                led = json.loads(led)
            except Exception:
                continue
            for d in led.get("latest", []):
                if d.get("skillId") != BURN_SKILL_ID:
                    continue
                name = d.get("targetName")
                fact = facts.get(name)
                if not fact:
                    continue  # 敌方受害链：maxHp 未知，不进判别
                chains.setdefault((nd.split(os.sep)[-2], name), []).append(
                    (d.get("round"), d.get("damage"), fact["maxHp"], fact["types"])
                )
    print(f"灼烧 tick 链（我方受害，maxHp 已知）：{len(chains)} 条")
    disc = 0
    for (ledger, name), rows in sorted(chains.items()):
        # 同回合重复行去重（连击/多段重复观测，取首个）
        seen: set[int] = set()
        uniq = []
        for r in rows:
            if r[0] not in seen:
                seen.add(r[0])
                uniq.append(r)
        if len(uniq) < 2:
            continue
        d1, d2 = uniq[0][1], uniq[1][1]
        max_hp, types = uniq[0][2], uniq[0][3]
        # 半序衰减候选：S → floor(S/2)；枚举 S=1..30 找同时解释 D1/D2 的层数
        fit_a = fit_b = 0
        for s in range(1, 31):
            a1 = round(int(max_hp * 0.02 * s) * 1.0)  # 克制未知 ⇒ 先按 1.0/2.0 双试
            a2 = round(int(max_hp * 0.02 * (s // 2)) * 1.0)
            b1 = int(max_hp * 0.02 * s)
            b2 = int(max_hp * 0.02 * (s // 2))
            for tm in (1.0, 2.0, 0.5):
                if round(a1 * tm) == d1 and round(a2 * tm) == d2:
                    fit_a += 1
                if int(b1 * tm) == d1 and int(b2 * tm) == d2:
                    fit_b += 1
        tag = "判别(B-only)" if fit_b > 0 and fit_a == 0 else ("A" if fit_a else "?")
        if tag == "判别(B-only)":
            disc += 1
        print(f"  {ledger[:24]} {name} maxHp={max_hp} types={types} 链={uniq[:4]} → {tag}")
    print(f"\n判别链（仅 B 吻合）：{disc} 条 —— ≥3 条独立判别链方可改引擎公式（CORR 纪律）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
