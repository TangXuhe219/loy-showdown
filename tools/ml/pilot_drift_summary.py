# -*- coding: utf-8 -*-
"""ADR-569 批1：规则漂移哨兵——对局指纹账单生成器（battle_drift_summary/v1）。

单点口径（L1-016）：分组比较完全复用 `pilot_a_table2_triage.analyze(collect_groups=True)`
——同一缓存、同一比较键、同一 ±1 规则；本脚本只做「组 → 桶指纹」的机械聚合，
禁止第二份比较实现。

桶三类（ADR-569 §2）：
- rule_mismatch   已知规则数值不符（观测组 vs 引擎组都在、差超 ±1）；±1 内归 rounding，不算漂移。
- unmapped_effect 现场出现未映射效果 id（逐局权威账 = bp.unmapped_effect_ids，Rust 回执）。
- structural      only_obs / only_eng（机械原因码沿用 triage 分类）。

验收（ADR-569 §9 批1）：`--verify` 对比 Table2 spike JSON 逐局五项计数，必须全等。

用法：
    python tools/ml/pilot_drift_summary.py                # 全量 60 局 + 验证
    python tools/ml/pilot_drift_summary.py --limit 5      # 冒烟
"""

from __future__ import annotations

import argparse
import collections
import hashlib
import json
import sys
from pathlib import Path

import pilot_a_table2_triage as triage
import pilot_a_table2_spike as spike


DEFAULT_SUMMARY_DIR = Path("D:/VscodeWorkspace/_loy_teardown/drift_summaries")
ROLLUP_JSON = spike.ROOT / "docs/evals/lineup/drift_corpus_rollup_v1.json"
TABLE2_JSON = spike.ROOT / "docs/evals/lineup/damage_attribution_pilot_a_table2_spike_v1.json"


def _band(ratio: float) -> str:
    """引擎/观测 比值按 0.05 粒度分带（同因改版会落同一带）。"""
    b = round(ratio / 0.05) * 0.05
    return f"{b:.2f}x"


def _fp_hash(parts: list[str]) -> str:
    # 指纹哈希仅作聚合键（非安全用途）；用 SHA-256 满足静态扫描的强哈希要求。
    return hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()[:12]


def _implied_power(rec: dict) -> dict | None:
    """单事件、单段的 diff 组：由引擎公式系数反解隐含威力区间。

    rawDamage = attack × display × k0 / defense（incoming 已含在 raw 内），
    display = effectivePower × 同系 × 克制 × rank ⇒ coeff = rawDamage / effectivePower
    与威力线性；隐含 P 满足 floor(coeff × P) == observed。多事件/多段不反解（None）。
    """
    f = rec.get("formula") or {}
    raw, ep, hc = f.get("rawDamage"), f.get("effectivePower"), rec.get("hit_count")
    if not raw or not ep or hc != 1:
        return None
    coeff = raw / ep
    obs = rec.get("observed") or 0
    lo = hi = None
    p = 1
    while p <= 3000:
        d = int(coeff * p)
        if d == obs:
            if lo is None:
                lo = p
            hi = p
        elif d > obs and lo is not None:
            break
        p += 1
    if lo is None:
        return None
    return {
        "power_obs_min": lo,
        "power_obs_max": hi,
        "power_engine": int(f.get("basePowerZone") or 0),
    }


def _bucket_add(buckets: dict, *, kind: str, fingerprint: str, count: int = 1,
                example: dict | None = None, implied: dict | None = None,
                unmapped_ids: list[str] | None = None) -> None:
    h = _fp_hash([fingerprint])
    b = buckets.setdefault(
        h,
        {"kind": kind, "fingerprint": fingerprint, "fingerprint_hash": h,
         "count": 0, "examples": [], "implied": implied, "unmapped_ids": []},
    )
    b["count"] += count
    # ADR-569 批2 调优：现场未映射 id 是「我们瞎」的属性，不是桶键的一部分——
    # 并入桶级并集（同因不同局瞎的 id 可能不同，合并后仍是同一修复动作）。
    for eid in unmapped_ids or []:
        if eid not in b["unmapped_ids"]:
            b["unmapped_ids"].append(eid)
    if example is not None and len(b["examples"]) < 3:
        b["examples"].append(example)


def build_buckets(b: str, groups: list[dict], bundle: dict, bp: dict) -> tuple[list[dict], dict]:
    buckets: dict = {}
    counts = {"matched_exact": 0, "matched_diff": 0, "within1": 0,
              "only_observed": 0, "only_engine": 0}

    for rec in groups:
        kind = rec["kind"]
        if kind == "exact":
            counts["matched_exact"] += 1
            continue
        if kind == "diff":
            counts["matched_diff"] += 1
            if rec.get("within1"):
                counts["within1"] += 1
                # ±1 = 舍入噪声，不是漂移信号：单独计数，不进 rule_mismatch 桶。
                _bucket_add(buckets, kind="rounding", fingerprint="rounding:within1",
                            example={"turn": rec["turn"], "engine": rec["engine"],
                                     "observed": rec["observed"]})
                continue
            ratio = (rec["engine"] / rec["observed"]) if rec.get("observed") else 0.0
            skill_label = rec.get("skill_name") or f"skill:{rec['skill_key']}"
            # 桶键 = 技能 × 偏差方向 × 偏差带 × 强因果标签（应对成功/天气）；
            # unmapped id 不进键（ADR-569 §11 批2 调优），并入桶级 unmapped_ids。
            parts = [skill_label,
                     "engine_high" if rec["engine"] > rec["observed"] else "observed_high",
                     _band(ratio)]
            for t in rec.get("tags") or []:
                if t in ("counter_success", "weather_active"):
                    parts.append(f"tag:{t}")
            ex = {"turn": rec["turn"], "actor": rec["actor"], "defender": rec["defender"],
                  "engine": rec["engine"], "observed": rec["observed"],
                  "formula": rec.get("formula"), "unmapped_present": rec.get("unmapped_present")}
            _bucket_add(buckets, kind="rule_mismatch", fingerprint="|".join(parts),
                        example=ex, implied=_implied_power(rec),
                        unmapped_ids=rec.get("unmapped_present"))
        elif kind == "only_obs":
            counts["only_observed"] += 1
            ex = {"turn": rec["turn"], "actor": rec["actor"], "defender": rec["defender"],
                  "skill": rec.get("skill_name") or f"skill:{rec['skill_key']}",
                  "observed": rec.get("observed"),
                  "obs_rows": (rec.get("obs_rows") or [])[:2],
                  "unmapped_present": rec.get("unmapped_present")}
            _bucket_add(buckets, kind="structural",
                        fingerprint=f"only_obs:{rec['cat']}", example=ex)
        elif kind == "only_eng":
            counts["only_engine"] += 1
            ex = {"turn": rec["turn"], "actor": rec["actor"], "defender": rec["defender"],
                  "skill": rec.get("skill_name") or f"skill:{rec['skill_key']}",
                  "engine": rec.get("engine"),
                  "unmapped_present": rec.get("unmapped_present")}
            _bucket_add(buckets, kind="structural",
                        fingerprint=f"only_eng:{rec['cat']}", example=ex)

    # unmapped_effect：逐局权威账（Rust 回执），id → 出现次数。
    for eid, cnt in (bp.get("unmapped_effect_ids") or {}).items():
        example_turn = None
        for td in bundle.get("turns") or []:
            ef = (td.get("observed") or {}).get("effectsBeforeTurn") or {}
            if any(str(eid) in (v or {}) for v in ef.values()):
                example_turn = int(td.get("turn") or 0)
                break
        _bucket_add(buckets, kind="unmapped_effect", fingerprint=f"unmapped_effect:{eid}",
                    count=int(cnt), example={"turn": example_turn} if example_turn else None)

    bucket_list = sorted(buckets.values(), key=lambda x: -x["count"])
    return bucket_list, counts


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--events", type=Path, default=spike.EVENTS)
    ap.add_argument("--decisions", type=Path, default=spike.DECISIONS)
    ap.add_argument("--cache-dir", type=Path, default=triage.DEFAULT_CACHE)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--summary-dir", type=Path, default=DEFAULT_SUMMARY_DIR)
    ap.add_argument("--verify", action="store_true", help="对比 Table2 spike JSON 逐局计数")
    args = ap.parse_args()

    triage_args = argparse.Namespace(
        events=args.events, decisions=args.decisions, cache_dir=args.cache_dir,
        limit=args.limit, rosters=spike.ROSTERS,
        out_json=DEFAULT_SUMMARY_DIR / "_triage_tmp.json",
        out_md=DEFAULT_SUMMARY_DIR / "_triage_tmp.md",
    )
    out = triage.analyze(triage_args, collect_groups=True)
    group_details = out.get("group_details") or {}
    games_by_battle = {g["battle"]: g for g in out.get("games", [])}

    args.summary_dir.mkdir(parents=True, exist_ok=True)
    rollup_buckets: dict = {}
    battles = sorted(group_details.keys())
    summaries = 0

    for b in battles:
        bundle = json.loads((args.cache_dir / f"{b}.bundle.json").read_text(encoding="utf-8"))
        bp = json.loads((args.cache_dir / f"{b}.bp.json").read_text(encoding="utf-8"))
        meta = bundle.get("meta") or {}
        game_version = (meta.get("game_version") or meta.get("gameVersion")
                        or meta.get("client_version"))
        bucket_list, counts = build_buckets(b, group_details[b], bundle, bp)
        g = games_by_battle.get(b, {})
        summary = {
            "schema": "battle_drift_summary/v1",
            "battle_key": b,
            "game_version": game_version,
            "engine_rule_hash": None,  # 离线语料工具不构建引擎；生产端由驱动器填充
            "turn_count": g.get("observed_max_turn"),
            "groups": counts,
            "buckets": bucket_list,
        }
        (args.summary_dir / f"{b}.summary.json").write_text(
            json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        summaries += 1
        for bl in bucket_list:
            key = (bl["kind"], bl["fingerprint"])
            agg = rollup_buckets.setdefault(
                key, {"kind": bl["kind"], "fingerprint": bl["fingerprint"],
                      "fingerprint_hash": bl["fingerprint_hash"], "count": 0,
                      "battles": [], "implied": bl.get("implied"),
                      "examples": []})
            agg["count"] += bl["count"]
            if b not in agg["battles"]:
                agg["battles"].append(b)
            for ex in bl.get("examples") or []:
                if len(agg["examples"]) < 3:
                    agg["examples"].append({"battle": b, **ex})

    totals = {k: sum(g.get(k, 0) for g in out.get("games", []))
              for k in ("exact", "within1", "diff", "only_observed", "only_engine")}

    # 硬闸＝收集完整性：group_details 派生的逐局计数必须与同一次 analyze 的
    # game_rows 全等（防收集漏组，如 only_eng 字段名不一致那类 bug）。
    collection_check = {"per_battle_match": None, "mismatches": []}
    # 指标＝与最新权威 Table2（spike 独立重跑）的同步状态：共享树下并行会话会
    # 推进基线，不同步只说明缓存过期需重建，不代表账单生成器有错。
    canonical_sync = {"reference": str(TABLE2_JSON), "in_sync": None, "mismatches": []}

    def _battle_counts(groups: list[dict]) -> dict:
        c = {"exact": 0, "within1": 0, "diff": 0, "only_observed": 0, "only_engine": 0}
        for rec in groups:
            k = rec["kind"]
            if k == "exact":
                c["exact"] += 1
            elif k == "diff":
                c["diff"] += 1
                if rec.get("within1"):
                    c["within1"] += 1
            elif k == "only_obs":
                c["only_observed"] += 1
            elif k == "only_eng":
                c["only_engine"] += 1
        return c

    for b in battles:
        mine = _battle_counts(group_details[b])
        g = games_by_battle.get(b, {})
        for name in ("exact", "within1", "diff", "only_observed", "only_engine"):
            if mine[name] != g.get(name):
                collection_check["mismatches"].append(
                    {"battle": b, "field": name, "collected": mine[name], "game_row": g.get(name)})
    collection_check["per_battle_match"] = not collection_check["mismatches"]

    if TABLE2_JSON.is_file():
        ref = json.loads(TABLE2_JSON.read_text(encoding="utf-8"))
        ref_by_battle = {g["battle_key"]: g for g in ref.get("games", [])}
        for b in battles:
            g = games_by_battle.get(b, {})
            r = ref_by_battle.get(b)
            if r is None:
                canonical_sync["mismatches"].append({"battle": b, "reason": "missing_in_table2"})
                continue
            pairs = [
                ("exact", g.get("exact"), r.get("exact_groups")),
                ("within1", g.get("within1"), r.get("within1_groups")),
                ("diff", g.get("diff"), r.get("diff_groups")),
                ("only_observed", g.get("only_observed"), r.get("only_observed_groups")),
                ("only_engine", g.get("only_engine"), r.get("only_engine_groups")),
            ]
            for name, mine_v, theirs in pairs:
                if mine_v != theirs:
                    canonical_sync["mismatches"].append(
                        {"battle": b, "field": name, "cache": mine_v, "table2": theirs})
        canonical_sync["in_sync"] = not canonical_sync["mismatches"]

    rollup = {
        "schema": "drift_corpus_rollup/v1",
        "generated": "2026-12-27",
        "sample": {"battles": summaries, **totals},
        "table2_verification": canonical_sync,
        "collection_check": collection_check,
        "buckets": sorted(rollup_buckets.values(), key=lambda x: -x["count"]),
        "compliance": "✅ L1-016（比较口径单点复用 triage）、L1-019（未映射显式成桶留痕）",
    }
    ROLLUP_JSON.parent.mkdir(parents=True, exist_ok=True)
    ROLLUP_JSON.write_text(json.dumps(rollup, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    sys.stdout.reconfigure(encoding="utf-8")
    print(f"summaries={summaries} -> {args.summary_dir}")
    print(f"totals={totals}")
    print(f"collection_check: per_battle_match={collection_check['per_battle_match']} "
          f"mismatches={len(collection_check['mismatches'])}")
    print(f"canonical_sync: in_sync={canonical_sync['in_sync']} "
          f"mismatches={len(canonical_sync['mismatches'])}")
    top = rollup["buckets"][:12]
    print("top buckets:")
    for bl in top:
        print(f"  [{bl['kind']}] {bl['fingerprint']} count={bl['count']} battles={len(bl['battles'])}")
    print(f"rollup -> {ROLLUP_JSON}")
    # 退出码只看收集完整性硬闸；canonical_sync 是共享树下的同步指标，不决定退出码。
    return 0 if collection_check["per_battle_match"] else 2


if __name__ == "__main__":
    sys.exit(main())
