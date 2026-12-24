#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""decision_trace/v1 + counterfactual_review/v1 批量分析与分歧簇聚合器（B 轨 · ADR-530）。

实际实现效果
------------
输入（本地离线、零网络、只读）：

- `--input <decision_trace_v1.jsonl>`（可多次给）：`decision_trace/v1` 行；
- `--reviews <counterfactual_review_v1.jsonl>`（可选、可多次给）：反事实复盘行
  （顶层 `schema=counterfactual_review/v1`，可带 `traceId` 或 `sessionId/turn/stateFingerprint`
  用于 join；也接受 `{"traceId":...,"review":{...}}` 包装）。

输出（`--out-dir`，默认 `tools/ml/training_data/decision_trace_analysis`）：

- `decision_trace_analysis.json`：schema=`decision_trace_analysis/v1`，按 `sourceClass` **严格分桶**
  （S1 real_interaction 与 S2 retrospective_counterfactual 不混池）统计：
  - 基数/臂覆盖/三方一致性分类（D0 全一致 / D1 部分分歧 / D2 三方全不同 / insufficient_arms）；
  - 分歧簇（按 sourceClass × decisionKind × adviceExposure × teamTag × 动作桶维度聚类；
    高分歧簇 = 簇内 D1/D2 决策数 >0；不足 `--min-clusters` 如实标 `insufficient_disagreement`）；
  - 复盘行 join 命中/未命中；各臂 regret 汇总、按桶维度、事件谓词关联（静态+回放）；
  - 跨世界稳定性（top1 翻转率 / 各臂 regret 方差 / effective_worlds）；
  - 候选维度假设（仅描述性候选，`status=candidate_hypothesis_only_not_validated`；含 80% power
    粗算所需样本量）；不足如实标 `insufficient_hypotheses`；
- `decision_trace_analysis.md`：人类可读摘要（聚合口径，不输出 sessionId/traceId/uid）。

口径与边界（L1-019，全部显式）
------------------------------
- **只生成假设、不验证维度**；不宣称因果/总体收益；单局胜负不入单步标签；
- 分歧定义：臂动作键精确比较（有 `actionId` 用原值；缺 actionId 用 `label:<规范化标签>` 回退并
  在 `actionKeyKind` 说明）；仅对 present 且有动作键的臂比较；LLM 未采集单列 `llm_absent`，
  不计作分歧；少于 2 个可比臂记 `insufficient_arms`；
- review join：`traceId` 精确优先，其次 `(sessionId,turn,stateFingerprint)`，再其次唯一
  `(turn,stateFingerprint)`；重复键不猜（记 `unmatched_ambiguous`）；
- 加权口径：trace 可带可选 `samplingWeight`（未带按 1.0），同时报未加权与加权分歧率；
- 隐私：输出只含聚合统计与簇键（不含 sessionId/traceId/玩家标识）；不写回输入文件；
- 确定性：所有 map 排序输出、同输入双跑 JSON 逐字节一致（selftest 覆盖）。

用法
----
    python tools/ml/analyze_decision_trace.py --selftest
    python tools/ml/analyze_decision_trace.py --input <trace.jsonl> --out-dir <dir>
    python tools/ml/analyze_decision_trace.py --input <trace.jsonl> --reviews <review.jsonl> --out-dir <dir>

退出码：0 成功；2 参数/环境错误；3 无有效 trace 行（如实报告，不伪造空批次）。
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from decision_trace_schema import SCHEMA as TRACE_SCHEMA, validate_trace_row  # noqa: E402

ANALYZER_VERSION = "analyze_decision_trace/v1"
OUT_SCHEMA = "decision_trace_analysis/v1"
REVIEW_SCHEMA = "counterfactual_review/v1"
DEFAULT_MIN_CLUSTERS = 30
DEFAULT_MIN_HYPOTHESIS_N = 5
_LABEL_SUFFIXES = ("＋共鸣", "（明）", "（暗）")
STATIC_PREDICATE_KEYS = (
    "energy_sufficient_next_turn",
    "switch_in_disadvantage",
    "ko_available_now",
    "ko_window_missed",
    "low_progress_stall_risk",
)
REPLAY_MARKER_KEYS = (
    "counter_successes",
    "status_tick_damage_on_ours",
    "status_tick_damage_on_opponent",
    "weather_changed",
    "mark_applied",
    "mark_consumed",
    "trait_triggers",
    "faints",
    "switches",
)


def normalize_label(label: Any) -> str:
    s = str(label or "").strip()
    for suffix in _LABEL_SUFFIXES:
        s = s.removesuffix(suffix)
    return s.strip()


def action_key(kind: str, arm: dict[str, Any] | None) -> str | None:
    """取臂动作键（精确 actionId 优先；缺 actionId 回退 label）；无动作返回 None。"""
    if not isinstance(arm, dict):
        return None
    if kind == "human":
        chosen = arm.get("chosen")
        if not isinstance(chosen, dict):
            return None
        aid = chosen.get("actionId")
        if isinstance(aid, str) and aid:
            return aid
        label = normalize_label(chosen.get("label"))
        return f"label:{label}" if label else None
    if kind == "local":
        aid = arm.get("bestActionId")
        if isinstance(aid, str) and aid:
            return aid
        label = normalize_label(arm.get("bestActionLabel"))
        return f"label:{label}" if label else None
    if kind == "llm":
        aid = arm.get("recommendedActionId")
        if isinstance(aid, str) and aid:
            return aid
        label = normalize_label(arm.get("recommendedLabel") or arm.get("recommendedLabel"))
        return f"label:{label}" if label else None
    return None


def key_kind(key: str | None) -> str:
    if not key:
        return "none"
    if key.startswith("label:"):
        return "label_fallback"
    return "action_id"


def action_class_of_key(key: str | None) -> str:
    if not key:
        return "none"
    if key.startswith("label:"):
        return "label_only"
    if key.startswith("use_skill:"):
        return "skill"
    if key.startswith("switch_pet:"):
        return "switch"
    if key == "resonance_only":
        return "resonance_only"
    if key == "wait":
        return "wait"
    return "unknown"


def trace_arms(row: dict[str, Any]) -> dict[str, str | None]:
    """返回 arm → 动作键（present 且可解析才有键；human 恒按 chosen 解析）。"""
    human = row.get("human") if isinstance(row.get("human"), dict) else {}
    local = row.get("localModel") if isinstance(row.get("localModel"), dict) else {}
    llm = row.get("llm") if isinstance(row.get("llm"), dict) else {}
    out: dict[str, str | None] = {"human": action_key("human", human)}
    if local.get("present") is True:
        out["local"] = action_key("local", local)
    else:
        out["local"] = None
    if llm.get("present") is True:
        out["llm"] = action_key("llm", llm)
    else:
        out["llm"] = None
    return out


def divergence_class(arms: dict[str, str | None]) -> str:
    keys = [k for k in arms.values() if isinstance(k, str) and k]
    if len(keys) < 2:
        return "insufficient_arms"
    distinct = set(keys)
    if len(distinct) == 1:
        return "D0_all_agree"
    if len(keys) >= 3 and len(distinct) == len(keys):
        return "D2_all_differ"
    return "D1_partial_disagree"


def _trace_id(row: dict[str, Any]) -> str | None:
    v = row.get("traceId")
    return v if isinstance(v, str) and v else None


def _join_keys(row: dict[str, Any]) -> list[tuple[tuple[Any, ...], str]]:
    keys: list[tuple[tuple[Any, ...], str]] = []
    tid = _trace_id(row)
    if tid:
        keys.append((("traceId", tid), "traceId"))
    sid = row.get("sessionId")
    turn = row.get("turn")
    fp = row.get("stateFingerprint")
    if isinstance(sid, str) and sid and isinstance(turn, int) and isinstance(fp, str) and fp:
        keys.append(((sid, turn, fp), "session_turn_fp"))
    if isinstance(turn, int) and isinstance(fp, str) and fp:
        keys.append(((turn, fp), "turn_fp"))
    return keys


def _unwrap_review(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    if raw.get("schema") == REVIEW_SCHEMA:
        return raw
    inner = raw.get("review")
    if isinstance(inner, dict) and inner.get("schema") == REVIEW_SCHEMA:
        return inner
    return None


class ReviewIndex:
    """复盘行索引：精确键优先；重复键标歧义不猜。"""

    def __init__(self) -> None:
        self.by_key: dict[tuple[Any, ...], dict[str, Any]] = {}
        self.ambiguous: set[tuple[Any, ...]] = set()
        self.rows_read = 0
        self.invalid = 0

    def add(self, raw: Any) -> None:
        self.rows_read += 1
        review = _unwrap_review(raw)
        if review is None:
            self.invalid += 1
            return
        # 把包装层/顶层 join 键合并进 review 供查找（不修改原 review 内容）。
        join_row = dict(review)
        if isinstance(raw, dict):
            for k in ("traceId", "sessionId", "turn", "stateFingerprint"):
                if k in raw and k not in join_row:
                    join_row[k] = raw[k]
        for key, _ in _join_keys(join_row):
            if key in self.ambiguous:
                continue
            if key in self.by_key:
                # 同键重复：若内容完全一致（同一 review 多文件重复读入）则保留；否则标歧义。
                if self.by_key[key] != review:
                    self.ambiguous.add(key)
                    self.by_key.pop(key, None)
            else:
                self.by_key[key] = review

    def resolve(self, trace: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
        for key, kind in _join_keys(trace):
            if key in self.ambiguous:
                return None, f"unmatched_ambiguous_{kind}"
            if key in self.by_key:
                return self.by_key[key], f"matched_{kind}"
        return None, "unmatched"


def _bucket_for_bucket_key(b: dict[str, Any] | None) -> dict[str, str]:
    names = (
        "action_class",
        "skill_role",
        "response_tag",
        "cooldown_tag",
        "energy_next_turn",
    )
    if not isinstance(b, dict):
        return {n: "unknown" for n in names}
    out: dict[str, str] = {}
    for n in names:
        v = b.get(n)
        out[n] = v if isinstance(v, str) and v else "unknown"
    return out


def _pick_bucket(review: dict[str, Any] | None, arms: dict[str, str | None]) -> dict[str, str]:
    if isinstance(review, dict):
        arm_reviews = review.get("arm_reviews")
        if isinstance(arm_reviews, dict):
            for arm in ("human", "local", "llm"):
                ar = arm_reviews.get(arm)
                if isinstance(ar, dict) and isinstance(ar.get("bucket"), dict):
                    return _bucket_for_bucket_key(ar["bucket"])
    # 无复盘行：按动作键前缀粗分（其余维度 unknown）。
    primary = next((arms[a] for a in ("human", "local", "llm") if arms.get(a)), None)
    return {
        "action_class": action_class_of_key(primary),
        "skill_role": "unknown",
        "response_tag": "unknown",
        "cooldown_tag": "unknown",
        "energy_next_turn": "unknown",
    }


def _team_tag(row: dict[str, Any]) -> str:
    tc = row.get("teamContext")
    if isinstance(tc, dict):
        tags = tc.get("myArchetypeTags")
        if isinstance(tags, list):
            clean = sorted({str(t) for t in tags if isinstance(t, str) and t})
            if clean:
                return ",".join(clean)
    return "unknown"


def _mean(xs: list[float]) -> float | None:
    vals = [x for x in xs if isinstance(x, (int, float)) and math.isfinite(x)]
    if not vals:
        return None
    return sum(vals) / len(vals)


def _sd(xs: list[float]) -> float | None:
    vals = [x for x in xs if isinstance(x, (int, float)) and math.isfinite(x)]
    if len(vals) < 2:
        return None
    m = sum(vals) / len(vals)
    return math.sqrt(sum((x - m) ** 2 for x in vals) / (len(vals) - 1))


def _round(x: float | None, nd: int = 6) -> float | None:
    if x is None or not math.isfinite(x):
        return None
    return round(x, nd)


def _n_for_delta_80(sd: float | None, delta: float | None) -> int | None:
    """两独立组均值差 80% power / α=0.05 双侧粗算（仅数量级参考，不作功效承诺）。"""
    if sd is None or delta is None or sd <= 0 or delta <= 0:
        return None
    z = 1.959963984540054 + 0.8416212335729143
    n = 2.0 * (z * z) * (sd * sd) / (delta * delta)
    if not math.isfinite(n) or n <= 0:
        return None
    return int(math.ceil(n))


def _new_cluster(key: tuple[str, ...]) -> dict[str, Any]:
    return {
        "clusterKey": list(key),
        "n": 0,
        "d0": 0,
        "d1": 0,
        "d2": 0,
        "insufficient_arms": 0,
        "n_disagree": 0,
        "n_weighted": 0.0,
        "n_disagree_weighted": 0.0,
        "arm_pick_counts": {"human": {}, "local": {}, "llm": {}},
        "reviewed": 0,
        "regret_by_arm": defaultdict(list),
    }


def analyze_rows(
    trace_rows: list[dict[str, Any]],
    reviews: ReviewIndex,
    invalid_trace_rows: int,
    min_clusters: int = DEFAULT_MIN_CLUSTERS,
    min_hypothesis_n: int = DEFAULT_MIN_HYPOTHESIS_N,
) -> dict[str, Any]:
    """纯函数核心：输入 trace 行 + 复盘索引 → 分析结果 dict。"""
    by_source: dict[str, dict[str, Any]] = {}
    clusters_by_source: dict[str, dict[tuple[str, ...], dict[str, Any]]] = {}
    join_stats = Counter()
    arm_regrets: dict[str, dict[str, list[float]]] = defaultdict(lambda: {"human": [], "local": [], "llm": []})
    predicate_samples: dict[str, dict[str, dict[str, list[float]]]] = defaultdict(
        lambda: {
            arm: {p: [] for p in list(STATIC_PREDICATE_KEYS) + list(REPLAY_MARKER_KEYS)}
            for arm in ("human", "local", "llm")
        }
    )
    bucket_regrets: dict[str, dict[str, dict[str, dict[str, list[float]]]]] = defaultdict(
        lambda: {arm: defaultdict(lambda: defaultdict(list)) for arm in ("human", "local", "llm")}
    )
    world_stats: dict[str, list[dict[str, Any]]] = defaultdict(list)
    review_versions: Counter = Counter()
    engine_hashes: Counter = Counter()
    consent_upload_optin_true = 0
    weighted_present = 0

    for row in trace_rows:
        if not isinstance(row, dict) or row.get("schema") != TRACE_SCHEMA:
            continue
        src = row.get("sourceClass") if isinstance(row.get("sourceClass"), str) else "unknown"
        st = by_source.setdefault(
            src,
            {
                "rows": 0,
                "weightedRows": 0.0,
                "weightedMissingCount": 0,
                "agreement": Counter(),
                "agreementWeighted": defaultdict(float),
                "decisionKind": Counter(),
                "adviceExposure": Counter(),
                "followedWhich": Counter(),
                "outcome": Counter(),
                "armKeyKinds": defaultdict(Counter),
                "llmAbsent": 0,
                "reviewJoin": Counter(),
                "reviewed": 0,
                "reviewDegradations": Counter(),
                "replayEventsRows": 0,
                "worldRows": 0,
                "hypothesisCandidates": [],
            },
        )
        st["rows"] += 1
        uid = _trace_id(row) or ""
        if uid:
            engine_hashes[str(row.get("engineRuleHash") or "unknown")] += 1
        consent = row.get("consent") if isinstance(row.get("consent"), dict) else {}
        if consent.get("traceUploadOptin") is True:
            consent_upload_optin_true += 1

        w = row.get("samplingWeight")
        if isinstance(w, (int, float)) and math.isfinite(w) and w > 0:
            weight = float(w)
            weighted_present += 1
        else:
            weight = 1.0
            st["weightedMissingCount"] += 1
        st["weightedRows"] += weight

        arms = trace_arms(row)
        div = divergence_class(arms)
        st["agreement"][div] += 1
        st["agreementWeighted"][div] += weight
        llm_obj = row.get("llm") if isinstance(row.get("llm"), dict) else {}
        if llm_obj.get("present") is not True:
            st["llmAbsent"] += 1
        for arm, key in arms.items():
            st["armKeyKinds"][arm][key_kind(key)] += 1
        st["decisionKind"][str(row.get("decisionKind") or "unknown")] += 1
        st["adviceExposure"][str(row.get("adviceExposure") or "unknown")] += 1
        st["followedWhich"][str(row.get("followedWhich") or "none")] += 1
        outcome = row.get("outcome") if isinstance(row.get("outcome"), dict) else {}
        st["outcome"][str(outcome.get("result") or "unknown")] += 1

        review, join_kind = reviews.resolve(row)
        join_stats[join_kind] += 1
        st["reviewJoin"][join_kind] += 1
        if review is not None:
            st["reviewed"] += 1
            degs = review.get("degradations")
            if isinstance(degs, list):
                for d in degs:
                    if isinstance(d, str):
                        st["reviewDegradations"][d] += 1
            if isinstance(review.get("replay_events"), dict):
                st["replayEventsRows"] += 1
            ws = review.get("world_stability")
            if isinstance(ws, dict):
                st["worldRows"] += 1
                world_stats[src].append(ws)
            arm_reviews = review.get("arm_reviews")
            if isinstance(arm_reviews, dict):
                for arm in ("human", "local", "llm"):
                    ar = arm_reviews.get(arm)
                    if not isinstance(ar, dict) or not isinstance(ar.get("regret"), (int, float)):
                        continue
                    regret = float(ar["regret"])
                    if not math.isfinite(regret):
                        continue
                    arm_regrets[src][arm].append(regret)
                    b = _bucket_for_bucket_key(ar.get("bucket") if isinstance(ar.get("bucket"), dict) else None)
                    for dim, tag in b.items():
                        bucket_regrets[src][arm][dim][tag].append(regret)
                    preds = ar.get("predicates") if isinstance(ar.get("predicates"), dict) else {}
                    for p in STATIC_PREDICATE_KEYS:
                        v = preds.get(p)
                        if v is True:
                            predicate_samples[src][arm][p].append(regret)
            replay = review.get("replay_events")
            if isinstance(replay, dict):
                # 回放事件为回合级摘要：关联到各臂 pick 的 regret（描述性，非因果）。
                arm_reviews = review.get("arm_reviews") if isinstance(review.get("arm_reviews"), dict) else {}
                for arm in ("human", "local", "llm"):
                    ar = arm_reviews.get(arm)
                    regret = ar.get("regret") if isinstance(ar, dict) else None
                    if not isinstance(regret, (int, float)) or not math.isfinite(regret):
                        continue
                    for m in REPLAY_MARKER_KEYS:
                        val = replay.get(m)
                        if isinstance(val, (int, float)) and val > 0:
                            predicate_samples[src][arm][m].append(float(regret))

        bucket = _pick_bucket(review, arms)
        cluster_key = (
            src,
            str(row.get("decisionKind") or "unknown"),
            str(row.get("adviceExposure") or "unknown"),
            _team_tag(row),
            bucket["action_class"],
            bucket["skill_role"],
            bucket["response_tag"],
            bucket["cooldown_tag"],
            bucket["energy_next_turn"],
        )
        cl = clusters_by_source.setdefault(src, {}).get(cluster_key)
        if cl is None:
            cl = _new_cluster(cluster_key)
            clusters_by_source[src][cluster_key] = cl
        cl["n"] += 1
        cl["n_weighted"] += weight
        if div == "D0_all_agree":
            cl["d0"] += 1
        elif div == "D1_partial_disagree":
            cl["d1"] += 1
            cl["n_disagree"] += 1
            cl["n_disagree_weighted"] += weight
        elif div == "D2_all_differ":
            cl["d2"] += 1
            cl["n_disagree"] += 1
            cl["n_disagree_weighted"] += weight
        else:
            cl["insufficient_arms"] += 1
        for arm, key in arms.items():
            if isinstance(key, str) and key:
                cl["arm_pick_counts"][arm][key] = cl["arm_pick_counts"][arm].get(key, 0) + 1
        if review is not None:
            cl["reviewed"] += 1
            arm_reviews = review.get("arm_reviews")
            if isinstance(arm_reviews, dict):
                for arm in ("human", "local", "llm"):
                    ar = arm_reviews.get(arm)
                    regret = ar.get("regret") if isinstance(ar, dict) else None
                    if isinstance(regret, (int, float)) and math.isfinite(regret):
                        cl["regret_by_arm"][arm].append(float(regret))

    # 汇总每 sourceClass 的簇/假设/regret
    for src, st in by_source.items():
        clusters = clusters_by_source.get(src, {})
        high = [(key, cl) for key, cl in clusters.items() if cl["n_disagree"] > 0]
        high.sort(key=lambda kv: (-kv[1]["n_disagree"], kv[0]))
        st["clustersTotal"] = len(clusters)
        st["highDivergenceClusters"] = len(high)
        st["highDivergenceDecisions"] = sum(cl["n_disagree"] for _, cl in high)
        st["insufficient_disagreement"] = len(high) < min_clusters
        st["minClustersRequired"] = min_clusters
        st["clusters"] = [
            {
                "clusterKey": list(key),
                "n": cl["n"],
                "d0": cl["d0"],
                "d1": cl["d1"],
                "d2": cl["d2"],
                "insufficientArms": cl["insufficient_arms"],
                "nDisagree": cl["n_disagree"],
                "nWeighted": _round(cl["n_weighted"], 4),
                "nDisagreeWeighted": _round(cl["n_disagree_weighted"], 4),
                "reviewed": cl["reviewed"],
                "armPickCounts": {
                    arm: dict(sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:5])
                    for arm, counts in cl["arm_pick_counts"].items()
                },
                "regretByArm": {
                    arm: {"n": len(vals), "mean": _round(_mean(vals))}
                    for arm, vals in cl["regret_by_arm"].items()
                    if vals
                },
            }
            for key, cl in high[:200]
        ]

        # 未加权 / 加权分歧率
        total = st["rows"]
        disagree_n = st["agreement"].get("D1_partial_disagree", 0) + st["agreement"].get("D2_all_differ", 0)
        w_total = sum(st["agreementWeighted"].values())
        w_dis = st["agreementWeighted"].get("D1_partial_disagree", 0.0) + st["agreementWeighted"].get("D2_all_differ", 0.0)
        st["divergenceRate"] = {
            "unweighted": _round(disagree_n / total) if total else None,
            "weighted": _round(w_dis / w_total) if w_total > 0 else None,
            "disagree": disagree_n,
            "rows": total,
            "samplingWeightProvided": st["weightedMissingCount"] < total,
        }
        st["agreement"] = dict(sorted(st["agreement"].items()))
        st["agreementWeighted"] = {k: _round(v, 4) for k, v in sorted(st["agreementWeighted"].items())}
        st["decisionKind"] = dict(sorted(st["decisionKind"].items()))
        st["adviceExposure"] = dict(sorted(st["adviceExposure"].items()))
        st["followedWhich"] = dict(sorted(st["followedWhich"].items()))
        st["outcome"] = dict(sorted(st["outcome"].items()))
        st["armKeyKinds"] = {arm: dict(sorted(c.items())) for arm, c in sorted(st["armKeyKinds"].items())}
        st["reviewJoin"] = dict(sorted(st["reviewJoin"].items()))
        st["reviewDegradations"] = dict(sorted(st["reviewDegradations"].items()))

        # regret 汇总
        regret_out: dict[str, Any] = {}
        for arm in ("human", "local", "llm"):
            vals = arm_regrets[src][arm]
            regret_out[arm] = {
                "n": len(vals),
                "mean": _round(_mean(vals)),
                "sd": _round(_sd(vals)),
                "min": _round(min(vals)) if vals else None,
                "max": _round(max(vals)) if vals else None,
            }
        st["regretByArm"] = regret_out
        st["regretByBucket"] = {
            arm: {
                dim: {
                    tag: {"n": len(vals), "mean": _round(_mean(vals))}
                    for tag, vals in sorted(tags.items())
                }
                for dim, tags in sorted(dims.items())
            }
            for arm, dims in bucket_regrets[src].items()
        }

        # 谓词关联（每个 sourceClass 内各臂；与全部已 join regret 对比）
        pred_out: dict[str, Any] = {}
        candidates: list[dict[str, Any]] = []
        for arm in ("human", "local", "llm"):
            overall = arm_regrets[src][arm]
            if not overall:
                continue
            overall_mean = _mean(overall)
            arm_pred: dict[str, Any] = {}
            for p, vals in predicate_samples[src][arm].items():
                if not vals:
                    continue
                mean_true = _mean(vals)
                delta = None if mean_true is None or overall_mean is None else mean_true - overall_mean
                arm_pred[p] = {
                    "nTrue": len(vals),
                    "meanRegretTrue": _round(mean_true),
                    "overallMeanRegret": _round(overall_mean),
                    "deltaVsOverall": _round(delta),
                    "sdTrue": _round(_sd(vals)),
                    "insufficientN": len(vals) < min_hypothesis_n,
                }
                if len(vals) >= min_hypothesis_n and delta is not None and abs(delta) > 1e-9:
                    candidates.append(
                        {
                            "kind": "predicate_regret_association",
                            "arm": arm,
                            "predicate": p,
                            "nTrue": len(vals),
                            "meanRegretTrue": _round(mean_true),
                            "overallMeanRegret": _round(overall_mean),
                            "deltaVsOverall": _round(delta),
                            "approxNPerGroup80Pct": _n_for_delta_80(_sd(vals), abs(delta)),
                            "definition": (
                                f"arm={arm} 且 predicate={p}==true 的决策，regret 相对该臂总体均值"
                                f"差 {delta:+.6f}（{len(vals)} 条；仅描述性候选，未验证）"
                            ),
                            "status": "candidate_hypothesis_only_not_validated",
                        }
                    )
            pred_out[arm] = arm_pred
        st["predicateAssociations"] = pred_out

        # 世界稳定性汇总
        worlds = world_stats.get(src, [])
        if worlds:
            flips = [w.get("top1_flip_rate") for w in worlds if isinstance(w.get("top1_flip_rate"), (int, float))]
            eff = [w.get("effective_worlds") for w in worlds if isinstance(w.get("effective_worlds"), (int, float))]
            var_by_arm: dict[str, list[float]] = defaultdict(list)
            for w in worlds:
                ar = w.get("arm_regret")
                if isinstance(ar, dict):
                    for arm, v in ar.items():
                        if isinstance(v, dict) and isinstance(v.get("variance_regret"), (int, float)):
                            var_by_arm[arm].append(float(v["variance_regret"]))
            st["worldStability"] = {
                "rows": len(worlds),
                "meanTop1FlipRate": _round(_mean(flips)),
                "meanEffectiveWorlds": _round(_mean(eff)),
                "meanArmRegretVariance": {
                    arm: {"n": len(v), "mean": _round(_mean(v))} for arm, v in sorted(var_by_arm.items())
                },
            }
        else:
            st["worldStability"] = {"rows": 0}

        # 候选假设：谓词关联 + 高分歧簇（含 D1/D2 且 nDisagree >= min n? 簇级按最小 1 但也要求 n>=min_hypothesis_n）
        for key, cl in high:
            if cl["n"] >= min_hypothesis_n and cl["n_disagree"] > 0:
                candidates.append(
                    {
                        "kind": "divergence_cluster",
                        "clusterKey": list(key),
                        "n": cl["n"],
                        "nDisagree": cl["n_disagree"],
                        "d1": cl["d1"],
                        "d2": cl["d2"],
                        "definition": (
                            f"分歧簇 {'/'.join(key)}：n={cl['n']}，D1={cl['d1']} D2={cl['d2']}（仅描述性候选，未验证）"
                        ),
                        "status": "candidate_hypothesis_only_not_validated",
                    }
                )
        candidates.sort(key=lambda h: (h.get("kind", ""), h.get("arm", ""), h.get("predicate", ""), json.dumps(h, sort_keys=True, ensure_ascii=False)))
        st["hypothesisCandidates"] = candidates[:10]
        st["hypothesisCount"] = len(st["hypothesisCandidates"])
        st["insufficient_hypotheses"] = len(st["hypothesisCandidates"]) < 3
        st["hypothesisNote"] = (
            "候选假设仅由描述统计生成（regret/分歧簇），未在代表池留出集验证；人类选择/LLM 理由非金标；"
            "样本量 n 不足或来源有限时不得据此宣称维度有效。"
        )

    result: dict[str, Any] = {
        "schema": OUT_SCHEMA,
        "analyzerVersion": ANALYZER_VERSION,
        "rowsRead": len(trace_rows) + invalid_trace_rows,
        "validTraceRows": len(trace_rows),
        "invalidTraceRows": invalid_trace_rows,
        "bySourceClass": {k: by_source[k] for k in sorted(by_source)},
        "reviewJoin": dict(sorted(join_stats.items())),
        "reviewsRead": reviews.rows_read,
        "reviewsInvalid": reviews.invalid,
        "engineRuleHashes": dict(sorted(engine_hashes.items())),
        "mixedEngineRuleHash": len(engine_hashes) > 1,
        "consent": {"uploadOptinTrueRows": consent_upload_optin_true},
        "samplingWeights": {
            "rowsWithWeight": weighted_present,
            "note": "未提供 samplingWeight 时按 1.0；同时报加权/未加权分歧率。",
        },
        "degradations": [
            "strict_source_class_separation:no_pooling_across_source_classes",
            "hypothesis_only:not_validated_no_causal_claim",
            "disagreement:exact_action_key_or_label_fallback",
            "review_join:ambiguous_keys_not_guessed",
        ],
        "notes": [
            "Pilot 只生成候选假设，不判定维度有效性；验证须代表池留出 + 自对弈灌量 + 三闸（另立预登记）。",
            "人类选择/模型选择/LLM 输出均非金标；单局胜负不进入单步标签。",
        ],
    }
    return result


def load_jsonl(paths: list[str]) -> tuple[list[dict[str, Any]], int, int]:
    """读 JSONL；返回 (合法 trace 行, 非法/跳过行数, 其他 schema 行数)。"""
    rows: list[dict[str, Any]] = []
    invalid = 0
    other_schema = 0
    for p in paths:
        fp = Path(p)
        if not fp.is_file():
            print(f"[error] 输入文件不存在：{p}", file=sys.stderr)
            raise SystemExit(2)
        for line in fp.read_text(encoding="utf-8", errors="replace").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except Exception:
                invalid += 1
                continue
            if not isinstance(obj, dict):
                invalid += 1
                continue
            if obj.get("schema") != TRACE_SCHEMA:
                other_schema += 1
                continue
            mode = obj.get("redactionState") if obj.get("redactionState") in ("raw_local", "pseudonymous_export") else "raw_local"
            errs = validate_trace_row(obj, mode)
            if errs:
                invalid += 1
                continue
            rows.append(obj)
    return rows, invalid, other_schema


def load_reviews(paths: list[str]) -> tuple[ReviewIndex, int]:
    index = ReviewIndex()
    other = 0
    for p in paths:
        fp = Path(p)
        if not fp.is_file():
            print(f"[error] 复盘文件不存在：{p}", file=sys.stderr)
            raise SystemExit(2)
        for line in fp.read_text(encoding="utf-8", errors="replace").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except Exception:
                index.rows_read += 1
                index.invalid += 1
                continue
            if _unwrap_review(obj) is None:
                other += 1
                continue
            index.add(obj)
    return index, other


def render_markdown(result: dict[str, Any]) -> str:
    lines: list[str] = []
    lines.append("# decision_trace 分析摘要（`decision_trace_analysis/v1`）")
    lines.append("")
    lines.append(
        f"- 有效 trace 行：{result['validTraceRows']}（非法 {result['invalidTraceRows']}）；"
        f"复盘行读取 {result['reviewsRead']}（无效 {result['reviewsInvalid']}）；"
        f"engineRuleHash={result['engineRuleHashes']}（mixed={result['mixedEngineRuleHash']}）"
    )
    lines.append(f"- consent.traceUploadOptin=true 行数：{result['consent']['uploadOptinTrueRows']}")
    lines.append("- 口径：仅聚合；按 sourceClass 严格分桶；候选假设未验证、非因果；人类/LLM 非金标。")
    lines.append("")
    for src, st in result["bySourceClass"].items():
        lines.append(f"## sourceClass = {src}")
        lines.append("")
        lines.append(
            f"- rows={st['rows']}；agreement={st['agreement']}；divergenceRate={st['divergenceRate']}；"
            f"llmAbsent={st['llmAbsent']}"
        )
        lines.append(
            f"- 分歧簇：total={st['clustersTotal']} highDivergence={st['highDivergenceClusters']} "
            f"decisions={st['highDivergenceDecisions']} "
            f"insufficient_disagreement={st['insufficient_disagreement']}（要求 ≥{st['minClustersRequired']}）"
        )
        lines.append(f"- 复盘 join：{st['reviewJoin']}；reviewed={st['reviewed']} replayEventsRows={st['replayEventsRows']}")
        lines.append(f"- regretByArm：{json.dumps(st['regretByArm'], ensure_ascii=False)}")
        if st["worldStability"].get("rows"):
            lines.append(f"- 跨世界稳定性：{json.dumps(st['worldStability'], ensure_ascii=False)}")
        if st["hypothesisCandidates"]:
            lines.append(f"- 候选假设（{len(st['hypothesisCandidates'])} 条；insufficient={st['insufficient_hypotheses']}）：")
            for h in st["hypothesisCandidates"]:
                lines.append(f"  - [{h.get('kind')}] {h.get('definition')}")
        else:
            lines.append(f"- 候选假设：无（insufficient_hypotheses={st['insufficient_hypotheses']}）")
        lines.append("")
    return "\n".join(lines) + "\n"


def write_outputs(result: dict[str, Any], out_dir: Path) -> tuple[Path, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    jp = out_dir / "decision_trace_analysis.json"
    mp = out_dir / "decision_trace_analysis.md"
    jp.write_text(json.dumps(result, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    mp.write_text(render_markdown(result), encoding="utf-8")
    return jp, mp


def _selftest_trace(trace_id: str, session_id: str, turn: int, fp: str, *, source: str = "real_interaction",
                    human: str | None = "use_skill:0", local: str | None = "use_skill:0",
                    llm_present: bool = True, llm: str | None = "use_skill:1",
                    exposure: str = "llm", result: str = "win", weight: float | None = None) -> dict[str, Any]:
    row: dict[str, Any] = {
        "schema": TRACE_SCHEMA,
        "traceId": trace_id,
        "sessionId": session_id,
        "decisionKind": "action_selection",
        "turn": turn,
        "stateFingerprint": fp,
        "capturedAt": "prev_tick",
        "engineRuleHash": "eng-test",
        "sourceClass": source,
        "redactionState": "raw_local",
        "consent": {"privacyPolicy": True, "traceLocal": True, "traceUploadOptin": False, "consentVersion": "test"},
        "observed": {
            "legalActions": [
                {"actionId": "use_skill:0", "slot": 0, "label": "技能A", "isForcedSwitch": False},
                {"actionId": "use_skill:1", "slot": 1, "label": "技能B", "isForcedSwitch": False},
            ],
            "beliefSummary": None,
        },
        "human": {
            "chosen": {"actionId": human, "label": "技能A" if human == "use_skill:0" else "技能B", "kind": "use_skill"},
            "inLegal": human in ("use_skill:0", "use_skill:1"),
            "decisionLatencyMs": None,
        },
        "localModel": {
            "present": local is not None,
            "source": "engine",
            "bestActionId": local,
            "bestActionLabel": "技能A" if local == "use_skill:0" else None,
            "alternatives": [],
            "nullReason": None if local is not None else "not_run",
        },
        "llm": (
            {
                "present": True,
                "state": "ok",
                "recommendedActionId": llm,
                "recommendedLabel": None,
                "alternatives": [],
                "nullReason": None,
            }
            if llm_present
            else {"present": False, "nullReason": "mode_local"}
        ),
        "adviceExposure": exposure,
        "adviceShown": True if llm_present else None,
        "adviceFollowed": None,
        "followedWhich": "neither",
        "outcome": {"result": result},
        "teamContext": {"myArchetypeTags": ["test_team"], "opponentArchetypeTags": []},
    }
    if weight is not None:
        row["samplingWeight"] = weight
    return row


def _selftest_review(trace_id: str, *, regret_human: float, regret_local: float, regret_llm: float,
                     ko_missed_human: bool = True) -> dict[str, Any]:
    def ar(arm: str, pick: str, regret: float, predicates: dict[str, Any] | None = None) -> dict[str, Any]:
        return {
            "arm": arm,
            "pick": pick,
            "valid": True,
            "regret": regret,
            "bucket": {
                "decision_kind": "action_selection",
                "action_class": "skill",
                "skill_role": "attack",
                "response_tag": "none",
                "cooldown_tag": "no_self_cooldown",
                "energy_next_turn": "sufficient",
                "in_legal": True,
            },
            "predicates": predicates
            or {
                "energy_after_action": 5,
                "energy_sufficient_next_turn": True,
                "switch_in_disadvantage": None,
                "ko_available_now": True,
                "ko_window_missed": False,
                "low_progress_stall_risk": False,
            },
        }

    return {
        "schema": REVIEW_SCHEMA,
        "traceId": trace_id,
        "arm_reviews": {
            "human": ar("human", "use_skill:0", regret_human, {
                "energy_after_action": 5,
                "energy_sufficient_next_turn": True,
                "switch_in_disadvantage": None,
                "ko_available_now": True,
                "ko_window_missed": ko_missed_human,
                "low_progress_stall_risk": False,
            }),
            "local": ar("local", "use_skill:0", regret_local),
            "llm": ar("llm", "use_skill:1", regret_llm),
        },
        "by_dimension": {},
        "world_stability": {
            "world_count": 2,
            "actions": {},
            "modal_top1": "use_skill:0",
            "top1_flip_rate": 0.5,
            "arm_regret": {
                "human": {"pick": "use_skill:0", "mean_regret": 0.1, "variance_regret": 0.01, "present_worlds": 2},
                "llm": {"pick": "use_skill:1", "mean_regret": 0.4, "variance_regret": 0.04, "present_worlds": 2},
            },
            "effective_worlds": 2.0,
        },
        "replay_events": {"counter_successes": 1, "status_tick_damage_on_ours": 0},
        "degradations": ["event_predicates:static_engine_derived", "replay_events:turn_batch_all_sides"],
    }


def selftest() -> None:
    rows = [
        _selftest_trace("t1", "s1", 1, "fp1", human="use_skill:0", local="use_skill:0", llm="use_skill:0"),
        _selftest_trace("t2", "s1", 2, "fp2", human=None, local="use_skill:0", llm="use_skill:1", exposure="llm"),
        _selftest_trace("t3", "s1", 3, "fp3", human="use_skill:1", local="use_skill:0", llm="use_skill:0"),
        _selftest_trace("t4", "s2", 1, "fp4", human="use_skill:0", local="use_skill:0", llm_present=False, exposure="local"),
        _selftest_trace("t5", "s2", 2, "fp5", source="retrospective_counterfactual", human="use_skill:1", local="use_skill:0", llm="use_skill:0"),
        _selftest_trace("t6", "s2", 3, "fp6", source="retrospective_counterfactual", human="use_skill:0", local="use_skill:0", llm_present=False, exposure="local", weight=2.0),
    ]
    for r in rows:
        errs = validate_trace_row(r, "raw_local")
        assert not errs, errs
    revs = [
        _selftest_review("t1", regret_human=0.0, regret_local=0.0, regret_llm=0.0, ko_missed_human=False),
        _selftest_review("t2", regret_human=0.5, regret_local=0.2, regret_llm=0.1),
        _selftest_review("t3", regret_human=0.4, regret_local=0.0, regret_llm=0.0, ko_missed_human=True),
    ]
    # 重复键歧义用例：同一 (turn,fp) 两条不同 review（无 traceId）应不 join
    rev_amb_a = _selftest_review("", regret_human=0.1, regret_local=0.1, regret_llm=0.1, ko_missed_human=False)
    rev_amb_b = _selftest_review("", regret_human=0.2, regret_local=0.2, regret_llm=0.2, ko_missed_human=False)
    for r in (rev_amb_a, rev_amb_b):
        r.pop("traceId", None)
        r["sessionId"] = "s_amb"
        r["turn"] = 1
        r["stateFingerprint"] = "fp_amb"
    idx = ReviewIndex()
    for r in revs + [rev_amb_a, rev_amb_b]:
        idx.add(r)

    res = analyze_rows(rows, idx, 0, min_clusters=3, min_hypothesis_n=2)
    assert res["schema"] == OUT_SCHEMA
    assert res["validTraceRows"] == 6
    assert set(res["bySourceClass"]) == {"real_interaction", "retrospective_counterfactual"}
    s1 = res["bySourceClass"]["real_interaction"]
    s2 = res["bySourceClass"]["retrospective_counterfactual"]
    assert s1["rows"] == 4 and s2["rows"] == 2, (s1["rows"], s2["rows"])
    assert s1["agreement"]["D0_all_agree"] == 2
    assert s1["agreement"]["D1_partial_disagree"] == 1
    assert s1["agreement"]["D2_all_differ"] == 1
    assert s1["agreement"].get("insufficient_arms", 0) == 0, s1["agreement"]
    assert s2["agreement"]["D0_all_agree"] == 1
    assert s2["agreement"]["D1_partial_disagree"] == 1
    assert s2["agreement"].get("insufficient_arms", 0) == 0
    assert s1["llmAbsent"] == 1 and s2["llmAbsent"] == 1
    assert s1["reviewed"] == 3
    assert s1["reviewJoin"].get("matched_traceId") == 3
    # t2 human outside legal -> label fallback key；cluster 中应有 label_only 桶
    assert s1["armKeyKinds"]["human"].get("label_fallback") == 1
    # 加权口径：s2 有一条 weight=2.0
    assert s2["divergenceRate"]["samplingWeightProvided"] is True
    assert s2["weightedRows"] == 3.0, s2["weightedRows"]
    # 同物种（不同 source class）不混池
    assert s1["regretByArm"]["human"]["n"] == 3
    assert s2["regretByArm"]["human"]["n"] == 0
    assert s1["worldStability"]["rows"] == 3
    assert s1["worldStability"]["meanTop1FlipRate"] == 0.5
    # 候选假设：谓词关联 + 分歧簇（min_n=2）
    assert s1["hypothesisCount"] >= 1
    assert any(h["kind"] == "predicate_regret_association" for h in s1["hypothesisCandidates"])
    # 不输出原始 traceId / sessionId
    blob = json.dumps(res, ensure_ascii=False)
    for raw in ("t1", "s1", "s_amb", "fp1"):
        assert f'"{raw}"' not in blob, f"raw id leaked: {raw}"
    # 双跑确定性
    res2 = analyze_rows(rows, idx, 0, min_clusters=3, min_hypothesis_n=2)
    assert json.dumps(res, ensure_ascii=False, sort_keys=True) == json.dumps(res2, ensure_ascii=False, sort_keys=True)

    with tempfile.TemporaryDirectory(prefix="trace_analysis_selftest_") as td:
        td_path = Path(td)
        tp = td_path / "trace.jsonl"
        rp = td_path / "review.jsonl"
        tp.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8")
        rp.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in revs) + "\n", encoding="utf-8")
        loaded, invalid, other = load_jsonl([str(tp)])
        assert len(loaded) == 6 and invalid == 0 and other == 0
        ridx, rother = load_reviews([str(rp)])
        assert ridx.rows_read == 3 and ridx.invalid == 0 and rother == 0
        out = analyze_rows(loaded, ridx, invalid, min_clusters=3, min_hypothesis_n=2)
        jp1, mp1 = write_outputs(out, td_path / "o1")
        jp2, _ = write_outputs(out, td_path / "o2")
        assert jp1.read_bytes() == jp2.read_bytes()
        assert mp1.read_text(encoding="utf-8").startswith("# decision_trace")
        assert "t1" not in jp1.read_text(encoding="utf-8")
    print("analyze_decision_trace selftest PASS")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="decision_trace/v1 + counterfactual_review/v1 批量聚合分析")
    ap.add_argument("--input", action="append", default=[], help="trace JSONL（可多次）")
    ap.add_argument("--reviews", action="append", default=[], help="counterfactual_review JSONL（可多次，可选）")
    ap.add_argument("--out-dir", default=str(REPO / "tools" / "ml" / "training_data" / "decision_trace_analysis"))
    ap.add_argument("--min-clusters", type=int, default=DEFAULT_MIN_CLUSTERS)
    ap.add_argument("--min-hypothesis-n", type=int, default=DEFAULT_MIN_HYPOTHESIS_N)
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args(argv)
    if args.selftest:
        selftest()
        return 0
    if not args.input:
        print("[error] 缺少 --input", file=sys.stderr)
        return 2
    rows, invalid, other = load_jsonl(args.input)
    if other:
        print(f"[warn] 跳过非 {TRACE_SCHEMA} 行 {other} 条")
    if not rows:
        print("[error] 无有效 trace 行（不伪造空批次）", file=sys.stderr)
        return 3
    index, review_other = load_reviews(args.reviews)
    if review_other:
        print(f"[warn] 跳过非 {REVIEW_SCHEMA} 复盘行 {review_other} 条")
    result = analyze_rows(
        rows,
        index,
        invalid,
        min_clusters=max(1, args.min_clusters),
        min_hypothesis_n=max(1, args.min_hypothesis_n),
    )
    jp, mp = write_outputs(result, Path(args.out_dir))
    print(
        f"[analyze] rows={result['validTraceRows']} invalid={result['invalidTraceRows']} "
        f"reviews={result['reviewsRead']} join={result['reviewJoin']} -> {jp} ; {mp}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
