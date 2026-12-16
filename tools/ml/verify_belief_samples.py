#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""决策样本信念摘要闸（ADR-487 D5/D6 Batch D）。

## 当前实际实现效果
校验三类带 `belief_summary` 的决策样本，并落盘机器可读报告：

- `--view-samples`：`battle_decision_cli` 逐视角 `decision_sample/v2` 经
  `belief_samples enrich` 附加 `belief_summary` 后的 JSONL；
- `--dual-samples`：`tools/ml/dual_view_merge.py` 合并后的 `decision_sample_dual/v2`
  （`belief_summary_a` = 观察者 A / `belief_summary_b` = 观察者 B）；
- `--selfplay-samples`：`belief_samples selfplay` 导出的冻结集自对弈样本（student
  `state` + `belief_summary` + 独立 `teacher_truth`）。

校验项（任一项失败 ⇒ 退出码 1）：
1. **schema / 版本**：sample schema、`belief_summary/v1`、`belief_snapshot/v1`、
   `summary_hash` 16 hex、`mask/features/sources` 键集与
   `tools/ml/belief_summary_v1_catalog.json` 完全一致；`mask=false` 不得有特征值，
   `mask=true` 必须有有限数值；`sources` 与 catalog 预期来源一致且无视觉来源；
   `degraded == bool(degradations)`；身份坐标与样本 `round/decision` 对齐。
2. **未知 mask 覆盖统计**：逐特征键 known/unknown/total/known_rate、降级码与未知维度
   计数、唯一摘要哈希数、版本锚非空率。
3. **隐藏泄漏检测**：
   - 逐视角：摘要里标记 `opp.slot.{i}.revealed=1` 的槽必须在本视角公开观测累积里
     （`state.enemy[i].name` 非空或 `on_field=true`）；摘要 `opp.active.hp/max_hp`
     已知时须等于该视角当前出战 `battle_attr[25]/[1]`（可见值）；`opp.active_revealed`
     与 `on_field` 一致；揭示技能数不得超过此前敌方实际施放累积。
   - 双视角：分别用 `state.visible_from_a` / `visible_from_b` 做同样的揭示槽/active HP
     核对（A 的摘要不得反映只从 B 视角才可见的 `state.side_b` 隐藏配置）。
   - 自对弈：student `state` 键集只允许 `{turn, observer_side, own, opponent_observed}`，
     不得含 `teacher_truth`；摘要 JSON 不得出现只存在于 `teacher_truth` 未揭示槽的
     物种/技能名；observer_side 与摘要 identity.side 一致。
4. **训练/评估切分（ADR-479 D2）**：沿用
   `build_human_clone_prior.is_held_out`（`fnv1a64("human_clone_split_v1:"+game_uid)%5<1`
   ⇒ held_out）统计 train/held-out 局数与样本数，并显式报告 uid 重叠（不输出原始 uin）。

用法（仓库根）：
    python -I tools/ml/verify_belief_samples.py \
        --view-samples <enriched_view.jsonl> \
        --dual-samples <enriched_dual.jsonl> \
        --report docs/evals/advisor/belief_samples_verify_report.json
    python -I tools/ml/verify_belief_samples.py --selftest

退出码：0 全过；1 存在违规；2 环境/输入错误。
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import build_human_clone_prior as hcp  # noqa: E402  （切分规则单一真相源）

CATALOG_PATH = HERE / "belief_summary_v1_catalog.json"
REPORT_SCHEMA = "belief_sample_verify/v1"
SUMMARY_SCHEMA = "belief_summary/v1"
SNAPSHOT_SCHEMA = "belief_snapshot/v1"
ALLOWED_DECISIONS = ("action_selection", "forced_switch")
SELFPLAY_STATE_KEYS = {"turn", "observer_side", "own", "opponent_observed"}
MAX_SLOTS = 6


def load_catalog(path: Path = CATALOG_PATH) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("schema_version") != SUMMARY_SCHEMA:
        raise SystemExit(f"catalog schema 非法: {data.get('schema_version')}")
    if data.get("snapshot_schema") != SNAPSHOT_SCHEMA:
        raise SystemExit(f"catalog snapshot_schema 非法: {data.get('snapshot_schema')}")
    features = data.get("features")
    if not isinstance(features, dict) or not features:
        raise SystemExit("catalog features 缺失")
    return data


def _is_hex16(v) -> bool:
    return isinstance(v, str) and len(v) == 16 and all(c in "0123456789abcdef" for c in v.lower())


def _is_finite_number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(float(v))


def _sorted_unique(seq) -> bool:
    return isinstance(seq, list) and all(isinstance(x, str) for x in seq) and all(
        seq[i] < seq[i + 1] for i in range(len(seq) - 1)
    )


_TOP_KEYS = [
    "schema_version", "source_snapshot_schema", "summary_hash", "identity", "anchors",
    "degraded", "degradations", "features", "mask", "sources",
    "unknown_dimensions", "known_dimensions",
]
_IDENT_KEYS = ["revision", "turn", "side", "decision_kind", "engine_rev", "rules_hash", "db_hash"]
_ANCHOR_KEYS = ["prior_version", "calibration_version"]


def _fnv1a64_hex(data: bytes) -> str:
    h = 0xCBF29CE484222325
    for b in data:
        h ^= b
        h = (h * 1099511628211) & 0xFFFFFFFFFFFFFFFF
    return format(h, "016x")


def _serde_float(v) -> str:
    """按 serde_json(ryu) 口径输出 f64（最短往返 + 指数去 +/前导零）。"""
    f = float(v)
    if not math.isfinite(f):
        raise ValueError("non-finite feature")
    s = repr(f)
    if "e" in s or "E" in s:
        mant, exp = s.lower().split("e")
        sign = "-" if exp.startswith("-") else ""
        exp = exp.lstrip("+-").lstrip("0") or "0"
        s = f"{mant}e{sign}{exp}"
    return s


def _jstr(x) -> str:
    return json.dumps(x, ensure_ascii=False, separators=(",", ":"))


def canonical_summary_json(s: dict) -> str:
    """按 Rust 结构体字段顺序复现规范化 JSON（`summary_hash` 复算用）。"""
    ident = s["identity"]
    anchors = s["anchors"]
    ident_json = (
        '{"revision":%d,"turn":%d,"side":%d,"decision_kind":%s,"engine_rev":%s,'
        '"rules_hash":%s,"db_hash":%s}'
        % (
            int(ident["revision"]),
            int(ident["turn"]),
            int(ident["side"]),
            _jstr(ident["decision_kind"]),
            _jstr(ident["engine_rev"]),
            _jstr(ident["rules_hash"]),
            _jstr(ident["db_hash"]),
        )
    )
    anchors_json = '{"prior_version":%s,"calibration_version":%s}' % (
        _jstr(anchors["prior_version"]),
        _jstr(anchors["calibration_version"]),
    )
    features_json = "{" + ",".join(
        "%s:%s" % (_jstr(k), _serde_float(v)) for k, v in sorted(s["features"].items())
    ) + "}"
    mask_json = "{" + ",".join(
        "%s:%s" % (_jstr(k), "true" if v else "false") for k, v in sorted(s["mask"].items())
    ) + "}"
    sources_json = "{" + ",".join(
        "%s:%s" % (_jstr(k), _jstr(v)) for k, v in sorted(s["sources"].items())
    ) + "}"

    def arr(xs):
        return "[" + ",".join(_jstr(x) for x in xs) + "]"

    return (
        "{"
        + ",".join(
            [
                '"schema_version":' + _jstr(s["schema_version"]),
                '"source_snapshot_schema":' + _jstr(s["source_snapshot_schema"]),
                '"summary_hash":' + _jstr(s["summary_hash"]),
                '"identity":' + ident_json,
                '"anchors":' + anchors_json,
                '"degraded":' + ("true" if s["degraded"] else "false"),
                '"degradations":' + arr(s["degradations"]),
                '"features":' + features_json,
                '"mask":' + mask_json,
                '"sources":' + sources_json,
                '"unknown_dimensions":' + arr(s["unknown_dimensions"]),
                '"known_dimensions":' + arr(s["known_dimensions"]),
            ]
        )
        + "}"
    )


def summary_content_hash(s: dict) -> str:
    clone = dict(s)
    clone["summary_hash"] = ""
    return _fnv1a64_hex(canonical_summary_json(clone).encode("utf-8"))


def validate_summary(summary, where: str, catalog_features: dict) -> list[str]:
    """校验单个 `belief_summary/v1`；返回违规列表（空 = 通过）。"""
    errs: list[str] = []
    if not isinstance(summary, dict):
        return [f"{where}: belief_summary 不是对象"]
    missing_top = sorted(set(_TOP_KEYS) - set(summary))
    extra_top = sorted(set(summary) - set(_TOP_KEYS))
    if missing_top:
        errs.append(f"{where}: belief_summary 缺顶层键 {missing_top}")
    if extra_top:
        errs.append(f"{where}: belief_summary 含未定义顶层键 {extra_top}")
    if summary.get("schema_version") != SUMMARY_SCHEMA:
        errs.append(f"{where}: schema_version 非法 `{summary.get('schema_version')}`")
    if summary.get("source_snapshot_schema") != SNAPSHOT_SCHEMA:
        errs.append(
            f"{where}: source_snapshot_schema 非法 `{summary.get('source_snapshot_schema')}`"
        )
    if not _is_hex16(summary.get("summary_hash")):
        errs.append(f"{where}: summary_hash 非 16 位十六进制")
    ident = summary.get("identity")
    if not isinstance(ident, dict):
        errs.append(f"{where}: identity 缺失/非对象")
    else:
        extra_ident = sorted(set(ident) - set(_IDENT_KEYS))
        missing_ident = sorted(set(_IDENT_KEYS) - set(ident))
        if extra_ident:
            errs.append(
                f"{where}: identity 含未定义/禁用键 {extra_ident}（不得含全知状态指纹 epoch/state_fingerprint）"
            )
        if missing_ident:
            errs.append(f"{where}: identity 缺键 {missing_ident}")
        if not isinstance(ident.get("revision"), int) or isinstance(ident.get("revision"), bool):
            errs.append(f"{where}: identity.revision 非法")
        if not isinstance(ident.get("turn"), int) or isinstance(ident.get("turn"), bool):
            errs.append(f"{where}: identity.turn 非法")
        if not isinstance(ident.get("side"), int) or isinstance(ident.get("side"), bool):
            errs.append(f"{where}: identity.side 非法")
        if ident.get("decision_kind") not in ALLOWED_DECISIONS:
            errs.append(f"{where}: identity.decision_kind 非法 `{ident.get('decision_kind')}`")
        for k in ("engine_rev", "rules_hash", "db_hash"):
            if not isinstance(ident.get(k), str):
                errs.append(f"{where}: identity.{k} 非字符串")
    anchors = summary.get("anchors")
    if not isinstance(anchors, dict):
        errs.append(f"{where}: anchors 缺失/非对象")
    else:
        extra_anchor = sorted(set(anchors) - set(_ANCHOR_KEYS))
        missing_anchor = sorted(set(_ANCHOR_KEYS) - set(anchors))
        if extra_anchor:
            errs.append(f"{where}: anchors 含未定义键 {extra_anchor}")
        if missing_anchor:
            errs.append(f"{where}: anchors 缺键 {missing_anchor}")
        for k in ("prior_version", "calibration_version"):
            v = anchors.get(k)
            if v is not None and not isinstance(v, str):
                errs.append(f"{where}: anchors.{k} 须为字符串或 null")
    degradations = summary.get("degradations")
    degraded = summary.get("degraded")
    if not isinstance(degraded, bool):
        errs.append(f"{where}: degraded 非 bool")
    elif not isinstance(degradations, list) or degraded != bool(degradations):
        errs.append(f"{where}: degraded 与 degradations 非空不一致")
    if not _sorted_unique(degradations or []):
        errs.append(f"{where}: degradations 须升序去重")
    for dim_key in ("unknown_dimensions", "known_dimensions"):
        if not _sorted_unique(summary.get(dim_key) or []):
            errs.append(f"{where}: {dim_key} 须升序去重")

    mask = summary.get("mask")
    features = summary.get("features")
    sources = summary.get("sources")
    if not isinstance(mask, dict):
        errs.append(f"{where}: mask 缺失/非对象")
        mask = {}
    if not isinstance(features, dict):
        errs.append(f"{where}: features 缺失/非对象")
        features = {}
    if not isinstance(sources, dict):
        errs.append(f"{where}: sources 缺失/非对象")
        sources = {}

    catalog_keys = set(catalog_features)
    if set(mask) != catalog_keys:
        missing = sorted(catalog_keys - set(mask))[:5]
        extra = sorted(set(mask) - catalog_keys)[:5]
        errs.append(f"{where}: mask 键集与 catalog 不一致（缺 {missing} 多 {extra}）")
    if set(sources) != catalog_keys:
        errs.append(f"{where}: sources 键集与 catalog 不一致")
    if any(not isinstance(v, bool) for v in mask.values()):
        errs.append(f"{where}: mask 值须为 bool")
    for key, expected_src in catalog_features.items():
        if sources.get(key) != expected_src:
            errs.append(f"{where}: sources[{key}]={sources.get(key)!r} 预期 {expected_src!r}")
            break
        known = mask.get(key)
        if known is True:
            if key not in features or not _is_finite_number(features.get(key)):
                errs.append(f"{where}: mask[{key}]=true 但 features 缺值/非有限数")
                break
        elif known is False:
            if key in features:
                errs.append(f"{where}: mask[{key}]=false 但 features 填了点值（L1-019）")
                break
    for key in features:
        if key not in catalog_keys:
            errs.append(f"{where}: features 含 catalog 外键 `{key}`")
            break
    if any(v == "vision" for v in sources.values()):
        errs.append(f"{where}: sources 出现视觉来源（L1-020 禁止）")
    # 内容哈希复算（Rust serde_json 字段顺序；落盘后篡改内容留旧哈希即判失败）。
    try:
        expected = summary_content_hash(summary)
    except Exception as exc:  # noqa: BLE001
        errs.append(f"{where}: summary_hash 复算失败（结构非法）: {exc}")
    else:
        if summary.get("summary_hash") != expected:
            errs.append(
                f"{where}: summary_hash 与内容不一致（文件 {summary.get('summary_hash')!r} / 复算 {expected}）"
            )
    return errs


class Report:
    def __init__(self, catalog: dict):
        self.catalog_features: dict = catalog["features"]
        self.samples: Counter = Counter()
        self.errors: list[str] = []
        self.error_counts: Counter = Counter()
        self.degraded: Counter = Counter()
        self.summaries: Counter = Counter()
        self.degradation_counts: Counter = Counter()
        self.unknown_dims: Counter = Counter()
        self.mask_coverage: dict[str, Counter] = {k: Counter() for k in self.catalog_features}
        self.unique_summaries: dict[str, set] = {}
        self.anchors = Counter()
        self.split = {
            "rule": "human_clone_split_v1: fnv1a64('human_clone_split_v1:'+game_uid)%5<1 => held_out (ADR-479 D2)",
            "games": {"train": set(), "held_out": set()},
            "samples": Counter(),
            "uids": {"train": set(), "held_out": set()},
        }
        self.leak_checks = Counter()

    def error(self, kind: str, msg: str):
        self.error_counts[kind] += 1
        if len(self.errors) < 40:
            self.errors.append(msg)

    def observe_summary(self, kind: str, summary: dict, where: str, catalog_features: dict):
        self.summaries[kind] += 1
        errs = validate_summary(summary, where, catalog_features)
        for e in errs:
            self.error("schema", e)
        ident = summary.get("identity") if isinstance(summary, dict) else None
        if isinstance(ident, dict):
            for k in ("engine_rev", "rules_hash", "db_hash"):
                if isinstance(ident.get(k), str) and ident[k]:
                    self.anchors[f"{k}_nonempty"] += 1
        if isinstance(summary, dict):
            if summary.get("degraded") is True:
                self.degraded[kind] += 1
            for d in summary.get("degradations") or []:
                self.degradation_counts[d] += 1
            for d in summary.get("unknown_dimensions") or []:
                self.unknown_dims[d] += 1
            mask = summary.get("mask") if isinstance(summary.get("mask"), dict) else {}
            for key in self.catalog_features:
                row = self.mask_coverage[key]
                known = mask.get(key)
                row["total"] += 1
                if known is True:
                    row["known"] += 1
                elif known is False:
                    row["unknown"] += 1
            digest = summary.get("summary_hash")
            if isinstance(digest, str) and digest:
                self.unique_summaries.setdefault(kind, set()).add(digest)
        return errs

    def observe_split(self, kind: str, sample: dict, uins: list):
        gid = str(sample.get("game_uid") or "")
        if not gid:
            return
        key = "held_out" if hcp.is_held_out(gid) else "train"
        self.split["games"][key].add(gid)
        self.split["samples"][f"{kind}:{key}"] += 1
        for u in uins:
            if u is not None:
                self.split["uids"][key].add(str(u))

    def to_json(self) -> dict:
        cov = {}
        for key, row in self.mask_coverage.items():
            total = row.get("total", 0)
            known = row.get("known", 0)
            cov[key] = {
                "known": known,
                "unknown": row.get("unknown", 0),
                "total": total,
                "known_rate": round(known / total, 6) if total else None,
            }
        total_errors = sum(self.error_counts.values())
        overlap = self.split["uids"]["train"] & self.split["uids"]["held_out"]
        return {
            "schema": REPORT_SCHEMA,
            "ok": total_errors == 0,
            "samples": dict(self.samples),
            "validation_errors": total_errors,
            "error_counts": dict(self.error_counts),
            "error_examples": self.errors,
            "leak_checks": dict(self.leak_checks),
            "summary_counts": dict(self.summaries),
            "degraded_summaries": dict(self.degraded),
            "degradation_counts": dict(sorted(self.degradation_counts.items())),
            "unknown_dimension_counts": dict(sorted(self.unknown_dims.items())),
            "mask_coverage": cov,
            "unique_summary_hashes": {k: len(v) for k, v in self.unique_summaries.items()},
            "anchors_nonempty": dict(self.anchors),
            "split": {
                "rule": self.split["rule"],
                "train_games": len(self.split["games"]["train"]),
                "held_out_games": len(self.split["games"]["held_out"]),
                "samples": dict(self.split["samples"]),
                "train_uids": len(self.split["uids"]["train"]),
                "held_out_uids": len(self.split["uids"]["held_out"]),
                "uid_overlap": len(overlap),
                "uid_overlap_note": "切分为 game_uid 粒度（ADR-479 D2 落地口径）；uid 重叠如实报告，不静默",
            },
        }


def _revealed_slots_from_enemy(enemy) -> set[int]:
    out = set()
    if not isinstance(enemy, list):
        return out
    for i, c in enumerate(enemy):
        if not isinstance(c, dict):
            continue
        if c.get("on_field") is True:
            out.add(i)
        name = c.get("name")
        if isinstance(name, str) and name:
            out.add(i)
        cid = c.get("conf_id")
        if isinstance(cid, int) and not isinstance(cid, bool) and cid > 0:
            out.add(i)
    return out


def _battle_attr_get(c: dict, idx: int):
    ba = c.get("battle_attr")
    if isinstance(ba, list) and len(ba) > idx:
        v = ba[idx]
        if isinstance(v, int) and not isinstance(v, bool):
            return v
    return None


def _enemy_cast_slot(enemy, actor_slot):
    """敌方施放 actor_slot → enemy 数组槽位（cluster 精确匹配；否则仅认 401..406 段）。"""
    if not isinstance(actor_slot, int) or isinstance(actor_slot, bool):
        return None
    if isinstance(enemy, list):
        for si, c in enumerate(enemy):
            if isinstance(c, dict) and c.get("cluster") == actor_slot:
                return si
    if 401 <= actor_slot <= 406:
        return actor_slot - 401
    return None


def _check_revealed_against_visible(
    summary: dict,
    revealed_visible: set[int],
    where: str,
    rep: Report,
    label: str,
):
    rep.leak_checks[f"{label}_samples"] += 1
    features = summary.get("features") if isinstance(summary, dict) else {}
    if not isinstance(features, dict):
        return
    for i in range(MAX_SLOTS):
        if features.get(f"opp.slot.{i}.revealed") == 1.0 and i not in revealed_visible:
            rep.error(
                "hidden_leak",
                f"{where}: 摘要标记槽 {i} 已揭示，但该视角可见槽集合={sorted(revealed_visible)}（泄漏）",
            )
    count = features.get("opp.revealed_slot_count")
    if isinstance(count, (int, float)) and count > len(revealed_visible):
        rep.error(
            "hidden_leak",
            f"{where}: opp.revealed_slot_count={count} > 可见槽数 {len(revealed_visible)}",
        )


def _check_active_basics(summary: dict, active_c: dict | None, where: str, rep: Report):
    features = summary.get("features") if isinstance(summary, dict) else {}
    mask = summary.get("mask") if isinstance(summary, dict) else {}
    if not isinstance(features, dict) or not isinstance(mask, dict):
        return
    active_revealed = features.get("opp.active_revealed")
    if active_c is None:
        if active_revealed == 1.0:
            rep.error("hidden_leak", f"{where}: 摘要称 active 已揭示但本视角无 on_field 对手")
        return
    name = active_c.get("name")
    cid = active_c.get("conf_id")
    has_identity = (isinstance(name, str) and bool(name)) or (
        isinstance(cid, int) and not isinstance(cid, bool) and cid > 0
    )
    if active_revealed != 1.0 and has_identity:
        rep.error("visible_mismatch", f"{where}: 本视角有 active 对手但摘要 active_revealed!=1")
    if active_revealed == 1.0 and not has_identity:
        rep.error(
            "hidden_leak",
            f"{where}: 摘要称 active 已揭示但本视角 active 无物种身份（name/conf_id）",
        )
    if mask.get("opp.active.hp") and active_c is not None:
        hp = features.get("opp.active.hp")
        ba_hp = _battle_attr_get(active_c, 25)
        if ba_hp is not None and hp != float(ba_hp):
            rep.error(
                "hidden_leak",
                f"{where}: 摘要 opp.active.hp={hp} 与本视角可见 battle_attr[25]={ba_hp} 不一致",
            )
    if mask.get("opp.active.max_hp") and active_c is not None:
        max_hp = features.get("opp.active.max_hp")
        ba_max = _battle_attr_get(active_c, 1)
        if ba_max is not None and max_hp != float(ba_max):
            rep.error(
                "hidden_leak",
                f"{where}: 摘要 opp.active.max_hp={max_hp} 与本视角可见 battle_attr[1]={ba_max} 不一致",
            )


def verify_view_rows(rows, rep: Report):
    """逐视角 enriched JSONL 校验（流式；按 (game_uid, view) 累积公开观测）。"""
    obs = {}  # (game, view) -> {"revealed": set, "cast_tokens": set}
    for idx, sample in enumerate(rows):
        rep.samples["view"] += 1
        where = f"view[{idx}] {sample.get('game_uid')}/{sample.get('view')}/r{sample.get('round')}/{sample.get('decision')}"
        if sample.get("schema") != "decision_sample/v2":
            rep.error("schema", f"{where}: sample schema 非法 `{sample.get('schema')}`")
            continue
        state = sample.get("state") if isinstance(sample.get("state"), dict) else {}
        players = state.get("players") if isinstance(state.get("players"), dict) else {}
        rep.observe_split("view", sample, [players.get("my_uin"), players.get("enemy_uin")])
        summary = sample.get("belief_summary")
        if summary is None:
            rep.error("schema", f"{where}: 缺 belief_summary")
            continue
        rep.observe_summary("view", summary, where, rep.catalog_features)
        ident = summary.get("identity") if isinstance(summary, dict) else {}
        if isinstance(ident, dict):
            if ident.get("turn") != sample.get("round"):
                rep.error("identity_mismatch", f"{where}: identity.turn={ident.get('turn')} != round")
            if ident.get("decision_kind") != sample.get("decision"):
                rep.error(
                    "identity_mismatch",
                    f"{where}: identity.decision_kind={ident.get('decision_kind')} != decision",
                )
            if ident.get("side") != 0:
                rep.error("identity_mismatch", f"{where}: 逐视角摘要 identity.side 应为 0（观察者归一）")

        key = (str(sample.get("game_uid") or ""), str(sample.get("view") or ""))
        track = obs.setdefault(
            key, {"revealed": set(), "cast_tokens": set(), "round_casts": {}}
        )
        enemy = state.get("enemy")
        revealed_now = _revealed_slots_from_enemy(enemy)
        track["revealed"] |= revealed_now
        active_c = None
        if isinstance(enemy, list):
            for c in enemy:
                if isinstance(c, dict) and c.get("on_field") is True:
                    active_c = c
                    break
        _check_revealed_against_visible(summary, track["revealed"], where, rep, "view")
        _check_active_basics(summary, active_c, where, rep)

        # 揭示技能数不得超过「该回合决策前」的敌方实际施放累积（forced_switch 用阵亡回合
        # 决策前观测，对应 enrich 的保守口径）。
        round_no = sample.get("round")
        decision = sample.get("decision", "action_selection")
        if decision == "action_selection":
            track["round_casts"].setdefault(round_no, len(track["cast_tokens"]))
            allowed = track["round_casts"][round_no]
        else:
            allowed = track["round_casts"].get(round_no, len(track["cast_tokens"]))
        feats = summary.get("features") if isinstance(summary.get("features"), dict) else {}
        skill_count = feats.get("opp.revealed_skill_count_total")
        if isinstance(skill_count, (int, float)) and skill_count > allowed:
            rep.error(
                "hidden_leak",
                f"{where}: 摘要揭示技能数 {skill_count} > 该回合决策前敌方施放累积 {allowed}",
            )
        if decision == "action_selection":
            actions = sample.get("actions")
            if isinstance(actions, list):
                for a in actions:
                    if not isinstance(a, dict):
                        continue
                    if a.get("side") != "enemy" or a.get("kind") != "skill":
                        continue
                    if a.get("trait_proc") is True:
                        continue
                    if not isinstance(a.get("skill_id"), int):
                        continue
                    slot = _enemy_cast_slot(enemy, a.get("actor_slot"))
                    if slot is None:
                        continue
                    track["cast_tokens"].add((slot, a["skill_id"]))


def verify_dual_rows(rows, rep: Report):
    """双视角 enriched 合并样本校验（A/B 分别对照 visible_from_a/b 累积可见事实）。"""
    dual_obs: dict = {}
    for idx, sample in enumerate(rows):
        rep.samples["dual"] += 1
        where = f"dual[{idx}] {sample.get('game_uid')}/r{sample.get('round')}/{sample.get('decision')}"
        if sample.get("schema") != "decision_sample_dual/v2":
            rep.error("schema", f"{where}: sample schema 非法 `{sample.get('schema')}`")
            continue
        state = sample.get("state") if isinstance(sample.get("state"), dict) else {}
        players = state.get("players") if isinstance(state.get("players"), dict) else {}
        rep.observe_split("dual", sample, [players.get("a_uin"), players.get("b_uin")])
        decision = sample.get("decision")
        for side_key, visible_key, label in (("a", "visible_from_a", "dual_a"), ("b", "visible_from_b", "dual_b")):
            summary = sample.get(f"belief_summary_{side_key}")
            if summary is None:
                rep.error("schema", f"{where}: 缺 belief_summary_{side_key}")
                continue
            rep.observe_summary("dual", summary, f"{where}/{label}", rep.catalog_features)
            ident = summary.get("identity") if isinstance(summary, dict) else {}
            if isinstance(ident, dict):
                if ident.get("turn") != sample.get("round"):
                    rep.error("identity_mismatch", f"{where}/{label}: identity.turn != round")
                if ident.get("decision_kind") != decision:
                    rep.error("identity_mismatch", f"{where}/{label}: decision_kind != decision")
                if ident.get("side") != 0:
                    rep.error("identity_mismatch", f"{where}/{label}: identity.side 应为 0（观察者归一）")
            if decision != "action_selection" or not isinstance(state.get(visible_key), list):
                rep.leak_checks[f"{label}_no_state_skip"] += 1
                continue
            visible = state[visible_key]
            revealed_visible = _revealed_slots_from_enemy(visible)
            track = dual_obs.setdefault((str(sample.get("game_uid") or ""), side_key), set())
            track |= revealed_visible
            active_c = None
            for c in visible:
                if isinstance(c, dict) and c.get("on_field") is True:
                    active_c = c
                    break
            _check_revealed_against_visible(summary, track, f"{where}/{label}", rep, label)
            _check_active_basics(summary, active_c, f"{where}/{label}", rep)


def _collect_names(obj, out: set):
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in ("species", "trait_name", "nature_name") and isinstance(v, str) and v:
                out.add(v)
            elif k in ("skills", "revealed_skills", "revealed_skill_slots") and isinstance(v, (list, dict)):
                vals = v.values() if isinstance(v, dict) else v
                for x in vals:
                    if isinstance(x, str) and x:
                        out.add(x)
            else:
                _collect_names(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _collect_names(v, out)


def verify_selfplay_rows(rows, rep: Report):
    """冻结集自对弈样本校验：student 投影 + belief_summary 与 teacher_truth 隔离。"""
    for idx, sample in enumerate(rows):
        rep.samples["selfplay"] += 1
        where = f"selfplay[{idx}] {sample.get('game_uid')}/r{sample.get('round')}/{sample.get('decision')}"
        if sample.get("schema") != "decision_sample/v2":
            rep.error("schema", f"{where}: sample schema 非法 `{sample.get('schema')}`")
            continue
        if sample.get("source") != "selfplay_frozen":
            rep.error("schema", f"{where}: source 应为 selfplay_frozen")
        rep.observe_split("selfplay", sample, [])
        state = sample.get("state")
        if not isinstance(state, dict):
            rep.error("schema", f"{where}: 缺 state")
            continue
        extra_state_keys = sorted(set(state) - SELFPLAY_STATE_KEYS)
        if extra_state_keys:
            rep.error("hidden_leak", f"{where}: student state 含非观测键 {extra_state_keys}")
        if "teacher_truth" in state or "belief_summary" in state:
            rep.error("hidden_leak", f"{where}: student state 混入 teacher/belief 块")
        summary = sample.get("belief_summary")
        if summary is None:
            rep.error("schema", f"{where}: 缺 belief_summary")
            continue
        rep.observe_summary("selfplay", summary, where, rep.catalog_features)
        truth = sample.get("teacher_truth")
        if not isinstance(truth, dict):
            rep.error("schema", f"{where}: 自对弈样本缺 teacher_truth")
            continue
        ident = summary.get("identity") if isinstance(summary, dict) else {}
        if isinstance(ident, dict):
            if ident.get("turn") != sample.get("round"):
                rep.error("identity_mismatch", f"{where}: identity.turn != round")
            if ident.get("decision_kind") != sample.get("decision"):
                rep.error("identity_mismatch", f"{where}: decision_kind != decision")
            if ident.get("side") != state.get("observer_side"):
                rep.error("identity_mismatch", f"{where}: identity.side != state.observer_side")
        rep.leak_checks["selfplay_samples"] += 1
        # teacher 隐藏名（对手侧未揭示的物种/技能/特性）不得出现在 student state / 摘要。
        observer_side = state.get("observer_side")
        shown = state.get("opponent_observed") if isinstance(state.get("opponent_observed"), list) else []
        shown_names = set()
        _collect_names({"opponent_observed": shown}, shown_names)
        truth_names: set = set()
        if observer_side in (0, 1) and isinstance(truth.get("sides"), list):
            opp_side = 1 - observer_side
            for side_obj in truth["sides"]:
                if not isinstance(side_obj, dict) or side_obj.get("side") != opp_side:
                    continue
                for pet in side_obj.get("pets") or []:
                    if isinstance(pet, dict):
                        _collect_names(pet, truth_names)
        hidden_names = truth_names - shown_names
        # 只扫描「对手观测投影 + 摘要」：student 己方 user_config 里合法存在的同名技能
        # 不算泄漏（例如双方都携带同名技能/状态）。
        student_blob = json.dumps(
            {"opponent_observed": shown, "belief_summary": summary}, ensure_ascii=False
        )
        leaked = sorted(n for n in hidden_names if n and n in student_blob)
        if leaked:
            rep.error("hidden_leak", f"{where}: student/摘要出现仅 teacher 隐藏名 {leaked[:3]}")
        feats = summary.get("features") if isinstance(summary.get("features"), dict) else {}
        count = feats.get("opp.revealed_slot_count")
        if isinstance(count, (int, float)) and count > len(shown):
            rep.error(
                "hidden_leak",
                f"{where}: opp.revealed_slot_count={count} > 观测投影槽数 {len(shown)}",
            )
        active_c = None
        for c in shown:
            if isinstance(c, dict) and c.get("active") is True:
                active_c = c
                break
        mask = summary.get("mask") if isinstance(summary.get("mask"), dict) else {}
        if isinstance(active_c, dict):
            for field_key, feature_key in (
                ("hp", "opp.active.hp"),
                ("max_hp", "opp.active.max_hp"),
                ("energy", "opp.active.energy"),
            ):
                if not mask.get(feature_key):
                    continue
                raw = active_c.get(field_key)
                expected = (
                    float(raw)
                    if isinstance(raw, (int, float)) and not isinstance(raw, bool)
                    else None
                )
                if feats.get(feature_key) != expected:
                    rep.error(
                        "hidden_leak",
                        f"{where}: {feature_key} 与 student active 投影不一致",
                    )
        if observer_side not in (0, 1):
            rep.error("schema", f"{where}: observer_side 非法 {observer_side!r}")


def _row_stream(path: Path):
    with path.open(encoding="utf-8") as f:
        for i, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except Exception as exc:  # noqa: BLE001
                raise SystemExit(f"{path}:{i} 不是合法 JSON: {exc}")


# ────────────────────────────── 自测 ──────────────────────────────

def _valid_summary(catalog: dict, turn=1, side=0, decision="action_selection", **features) -> dict:
    mask = {k: False for k in catalog["features"]}
    feats = {}
    for k in ("opp.revealed_slot_count", "opp.slot.0.present", "opp.slot.1.present",
              "opp.active_revealed", "degradation.count", "snapshot.hash_valid"):
        mask[k] = True
        feats[k] = 0.0
    for k, v in features.items():
        mask[k] = True
        feats[k] = float(v)
    summary = {
        "schema_version": SUMMARY_SCHEMA,
        "source_snapshot_schema": SNAPSHOT_SCHEMA,
        "summary_hash": "",
        "identity": {"revision": 0, "turn": turn, "side": side, "decision_kind": decision,
                     "engine_rev": "rev", "rules_hash": "", "db_hash": ""},
        "anchors": {"prior_version": None, "calibration_version": None},
        "degraded": True,
        "degradations": ["team_belief:absent"],
        "features": feats,
        "mask": mask,
        "sources": dict(catalog["features"]),
        "unknown_dimensions": [],
        "known_dimensions": [],
    }
    summary["summary_hash"] = summary_content_hash(summary)
    return summary


def selftest(catalog: dict):
    feats = catalog["features"]
    rep = Report(catalog)
    # 合法逐视角样本。
    view_row = {
        "schema": "decision_sample/v2",
        "game_uid": "g1",
        "view": "g1_v0",
        "round": 1,
        "decision": "action_selection",
        "state": {
            "players": {"my_uin": 1, "enemy_uin": 2},
            "enemy": [{"cluster": 401, "name": "甲", "on_field": True,
                       "battle_attr": [0] * 26}],
        },
        "actions": [],
        "belief_summary": _valid_summary(catalog, turn=1, **{
            "opp.revealed_slot_count": 1,
            "opp.slot.0.revealed": 1,
            "opp.active_revealed": 1,
        }),
    }
    view_row["state"]["enemy"][0]["battle_attr"][25] = 0
    verify_view_rows([view_row], rep)
    assert rep.error_counts.get("schema", 0) == 0, rep.errors
    assert rep.error_counts.get("hidden_leak", 0) == 0, rep.errors

    # 泄漏：摘要称槽 1 已揭示但该视角不可见。
    leak = json.loads(json.dumps(view_row))
    leak["belief_summary"] = _valid_summary(catalog, turn=1, **{
        "opp.revealed_slot_count": 1,
        "opp.slot.1.revealed": 1,
        "opp.active_revealed": 1,
    })
    rep2 = Report(catalog)
    verify_view_rows([leak], rep2)
    assert rep2.error_counts.get("hidden_leak", 0) >= 1, rep2.errors

    # mask=false 但填点值。
    bad = json.loads(json.dumps(view_row))
    bad["belief_summary"]["features"]["opp.slot.1.stat.hp.min"] = 12.0
    rep3 = Report(catalog)
    verify_view_rows([bad], rep3)
    assert rep3.error_counts.get("schema", 0) >= 1

    # 内容篡改但保留旧哈希：必须被 summary_hash 复算拒绝（且无其他结构性问题也应拒绝）。
    tampered = json.loads(json.dumps(view_row))
    tampered["belief_summary"]["features"]["opp.active_revealed"] = 0.0
    assert tampered["belief_summary"]["summary_hash"] == view_row["belief_summary"]["summary_hash"]
    rep_t = Report(catalog)
    verify_view_rows([tampered], rep_t)
    assert rep_t.error_counts.get("schema", 0) >= 1, "篡改内容留旧哈希应被复算拒绝"
    assert any("summary_hash" in e for e in rep_t.errors), rep_t.errors

    # 双视角：A 摘要透露只从 B 视角可见的槽（visible_from_a 只有槽 0）。
    dual_row = {
        "schema": "decision_sample_dual/v2",
        "game_uid": "g2",
        "round": 1,
        "decision": "action_selection",
        "state": {
            "players": {"a_uin": 1, "b_uin": 2},
            "visible_from_a": [{"cluster": 401, "name": "甲", "on_field": True,
                                "battle_attr": [0] * 26}],
            "visible_from_b": [{"cluster": 1, "name": "乙", "on_field": True,
                                "battle_attr": [0] * 26},
                               {"cluster": 2, "name": "", "on_field": False}],
        },
        "belief_summary_a": _valid_summary(catalog, turn=1, **{
            "opp.revealed_slot_count": 1, "opp.slot.0.revealed": 1, "opp.active_revealed": 1,
        }),
        "belief_summary_b": _valid_summary(catalog, turn=1, **{
            "opp.revealed_slot_count": 1, "opp.slot.0.revealed": 1, "opp.active_revealed": 1,
        }),
    }
    rep4 = Report(catalog)
    verify_dual_rows([dual_row], rep4)
    assert rep4.error_counts.get("hidden_leak", 0) == 0, rep4.errors
    dual_leak = json.loads(json.dumps(dual_row))
    dual_leak["state"]["visible_from_a"].append({"cluster": 402, "name": "", "on_field": False})
    dual_leak["belief_summary_a"] = _valid_summary(catalog, turn=1, **{
        "opp.revealed_slot_count": 2, "opp.slot.0.revealed": 1, "opp.slot.1.revealed": 1,
        "opp.active_revealed": 1,
    })
    rep5 = Report(catalog)
    verify_dual_rows([dual_leak], rep5)
    assert rep5.error_counts.get("hidden_leak", 0) >= 1, rep5.errors

    # 自对弈：student state 混入 teacher_truth / 摘要含隐藏物种名。
    sp_row = {
        "schema": "decision_sample/v2",
        "source": "selfplay_frozen",
        "game_uid": "g3",
        "round": 2,
        "decision": "action_selection",
        "state": {
            "turn": 2,
            "observer_side": 0,
            "own": {"pets": [{"species": "己方甲"}]},
            "opponent_observed": [{"slot": 0, "species": "甲", "active": True, "hp": 10,
                                   "revealed_skills": ["技能甲"]}],
        },
        "actions": [],
        "belief_summary": _valid_summary(catalog, turn=2, side=0, **{
            "opp.revealed_slot_count": 1, "opp.slot.0.revealed": 1,
            "opp.active_revealed": 1, "opp.active.hp": 10,
        }),
        "teacher_truth": {
            "observer_side": 0,
            "sides": [
                {"side": 0, "pets": [{"species": "己方甲", "skills": ["技能甲"]}]},
                {"side": 1, "pets": [
                    {"species": "甲", "skills": ["技能甲"]},
                    {"species": "隐藏乙", "skills": ["隐藏技能乙"]},
                ]},
            ],
        },
    }
    rep6 = Report(catalog)
    verify_selfplay_rows([sp_row], rep6)
    assert rep6.error_counts.get("hidden_leak", 0) == 0, rep6.errors
    sp_bad = json.loads(json.dumps(sp_row))
    sp_bad["state"]["teacher_truth"] = {"x": 1}
    rep7 = Report(catalog)
    verify_selfplay_rows([sp_bad], rep7)
    assert rep7.error_counts.get("hidden_leak", 0) >= 1, rep7.errors
    print("selftest OK")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--view-samples")
    ap.add_argument("--dual-samples")
    ap.add_argument("--selfplay-samples")
    ap.add_argument("--report")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()

    catalog = load_catalog()
    if args.selftest:
        selftest(catalog)
        return 0
    if not any((args.view_samples, args.dual_samples, args.selfplay_samples)):
        print("至少给一个输入：--view-samples / --dual-samples / --selfplay-samples", file=sys.stderr)
        return 2
    rep = Report(catalog)
    if args.view_samples:
        path = Path(args.view_samples)
        if not path.is_file():
            print(f"输入不存在: {path}", file=sys.stderr)
            return 2
        verify_view_rows(_row_stream(path), rep)
    if args.dual_samples:
        path = Path(args.dual_samples)
        if not path.is_file():
            print(f"输入不存在: {path}", file=sys.stderr)
            return 2
        verify_dual_rows(_row_stream(path), rep)
    if args.selfplay_samples:
        path = Path(args.selfplay_samples)
        if not path.is_file():
            print(f"输入不存在: {path}", file=sys.stderr)
            return 2
        verify_selfplay_rows(_row_stream(path), rep)
    report = rep.to_json()
    if sum(report["samples"].values()) == 0:
        report["ok"] = False
        report["validation_errors"] = report.get("validation_errors", 0) + 1
        report["error_counts"]["empty_input"] = 1
        report["error_examples"].append("没有任何样本通过输入校验（空输入/路径错）")
    if args.report:
        out = Path(args.report)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    summary = {k: report[k] for k in ("schema", "ok", "samples", "validation_errors", "error_counts", "leak_checks")}
    print(json.dumps(summary, ensure_ascii=False))
    if not report["ok"]:
        for e in report["error_examples"][:10]:
            print(f"  - {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
