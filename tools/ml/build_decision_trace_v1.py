#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""实时决策样本 → decision_trace/v1 构建器（B 轨 · ADR-530 / ADR-531）。

实际实现效果
------------
输入（本地、离线、零网络）：

- `%APPDATA%/com.loyshowdown.desktop/decision_samples.jsonl`（`realtime_decision_sample/v1`：
  `type:"sample"` 行 + `type:"settle"` 行）；
- 可选 `--overlay <decision_traces.jsonl>`：未来的异步三元采集行（`decision_trace/v1` 部分行），
  按 `(sessionId, turn, stateFingerprint)` 合并（覆盖 LLM 真实延迟/成本/展示/先验/平台等字段）。

输出（写入 `--out`）：

- `decision_trace_v1.jsonl`：每决策点一行 `decision_trace/v1`（本地原始；不含 featuresBase64，
  除非显式 `--include-features`；不含任何隐藏真值/视觉字段）；
- `decision_trace_manifest.json`：schema/引擎版本/来源/同意版本/脱敏状态/计数；
- `decision_trace_summary.json`：臂覆盖、采纳率、决策类型、丢弃原因等摘要。

口径与已知边界（L1-019，全部显式）
----------------------------------
- observed = 样本的实时状态特征引用（sha256 摘要）+ 合法动作 + 可选信念摘要；隐藏真值/视觉禁止；
- 现有 `realtime_decision_sample/v1` 的 `model` 快照只保存一条「最终建议」（`source` 可为
  `engine` 或 `llm`）：source=engine ⇒ 填 `localModel`，`llm` 记
  `llm_not_captured_in_realtime_sample`；source=llm ⇒ 填 `llm`，若 `engineBestActionId` 存在则
  同时填 `localModel`；更完整的双源/延迟/成本/展示/先验信息由 overlay（后续桌面异步 trace）补齐；
- `adviceShown` / `adviceSurface` 在样本行不可知 ⇒ 默认 `null`（不猜）；overlay 可填；
- 人类 choice = 样本 `chosen`（合法集外保留并标 `inLegal=false`，不判优）；`chosen` 的
  `matchedBy` / `kind` 原样保留；`adviceFollowed` 由动作 id（去 `+resonance`）或规范化标签比较得出，
  无法比较时 `null`；
- 结算结果按 `sessionId` join `settle` 行（`value=1/0/null` → win/loss/unknown）；未结算记 unknown；
- `decisionKind`：合法候选全部 `isForcedSwitch=true` ⇒ `forced_switch`，否则 `action_selection`；
  overlay 可覆盖；
- 隐私：默认 `redaction_state=raw_local`（本地原始）；`--mode pseudonymous_export --salt <salt>`
  把 sessionId/gameId/battleUid 伪名化并去掉原值（导出/共享才用）；不写账号/昵称/密钥。

用法
----
    python tools/ml/build_decision_trace_v1.py --selftest
    python tools/ml/build_decision_trace_v1.py --input <jsonl> --out <dir>
    python tools/ml/build_decision_trace_v1.py --input <jsonl> --out <dir> \
        --mode pseudonymous_export --salt <salt>

退出码：0 成功；2 环境/参数错误；3 无可用样本（如实报告，不伪造空批次）。
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import sys
import tempfile
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from decision_trace_schema import (  # noqa: E402
    SCHEMA,
    DEFAULT_CONSENT_VERSION,
    REDACTION_STATES,
    SOURCE_CLASSES,
    validate_trace_row,
)
from export_real_decision_batch import engine_rule_hash  # noqa: E402

BUILDER_VERSION = "build_decision_trace_v1/v2"
SAMPLE_SCHEMA = "realtime_decision_sample/v1"
OVERLAY_SCHEMA = "decision_trace_overlay/v1"

_LABEL_SUFFIXES = ("＋共鸣", "（明）", "（暗）")


def default_input() -> str:
    import os

    appdata = os.environ.get("APPDATA", "")
    if not appdata:
        return ""
    return str(Path(appdata) / "com.loyshowdown.desktop" / "decision_samples.jsonl")


def base_action_id(action_id: str | None) -> str:
    return (action_id or "").removesuffix("+resonance")


def normalize_label(label: str | None) -> str:
    s = (label or "").strip()
    for suffix in _LABEL_SUFFIXES:
        s = s.removesuffix(suffix)
    return s.strip()


def _sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _trace_id(session_id: str, turn: Any, state_fingerprint: Any, salt: str | None = None) -> str:
    seed = f"{session_id}|{turn}|{state_fingerprint}"
    if salt:
        seed = f"{salt}|{seed}"
    return _sha256_text(seed)[:16]


def _pseudonym_id(value: str, salt: str) -> str:
    return "psn_" + _sha256_text(f"{salt}:{value}")[:16]


def _candidate_actions(raw_candidates: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    if not isinstance(raw_candidates, list):
        return out
    for c in raw_candidates:
        if not isinstance(c, dict):
            continue
        # 实时样本原样保存 wasm LegalActionView（snake_case：action_id/energy_cost/is_forced_switch）；
        # 合成/旧样例可能用 camelCase——两套都接，输出统一 camelCase 契约。
        aid = c.get("actionId") if isinstance(c.get("actionId"), str) else c.get("action_id")
        if not isinstance(aid, str) or not aid or aid in seen:
            continue
        seen.add(aid)
        raw_cost = c.get("energyCost") if isinstance(c.get("energyCost"), int) else c.get("energy_cost")
        forced = c.get("isForcedSwitch") if isinstance(c.get("isForcedSwitch"), bool) else c.get("is_forced_switch")
        out.append(
            {
                "actionId": aid,
                "slot": c.get("slot") if isinstance(c.get("slot"), int) else None,
                "label": c.get("label") if isinstance(c.get("label"), str) else "",
                "energyCost": raw_cost if isinstance(raw_cost, int) else None,
                "affordable": c.get("affordable") if isinstance(c.get("affordable"), bool) else None,
                "isForcedSwitch": bool(forced),
            }
        )
    return out


def _norm_alternatives(raw: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if not isinstance(raw, list):
        return out
    for a in raw:
        if not isinstance(a, dict):
            continue
        out.append(
            {
                "name": a.get("name") if isinstance(a.get("name"), str) else "",
                "winRate": a.get("winRate") if isinstance(a.get("winRate"), (int, float)) else None,
            }
        )
    return out


def _arms_from_sample_model(
    model: dict[str, Any] | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """realtime_decision_sample/v1 的单一 model 快照 → 分离的 localModel / llm 两臂。"""
    if not isinstance(model, dict):
        return (
            {"present": False, "nullReason": "no_advice_at_decision"},
            {"present": False, "nullReason": "not_requested_or_no_advice"},
        )
    source = model.get("source")
    best_id = model.get("bestActionId")
    best_label = model.get("bestActionLabel") or model.get("bestAction") or None
    alts = _norm_alternatives(model.get("alternatives"))
    engine_best = model.get("engineBestActionId")
    if source == "llm":
        llm = {
            "present": True,
            "state": model.get("state"),
            "recommendedActionId": best_id if isinstance(best_id, str) else None,
            "recommendedLabel": best_label if isinstance(best_label, str) else None,
            "alternatives": alts,
            "profileId": None,
            "model": None,
            "promptVersion": None,
            "thinkingLevel": None,
            "latencyMs": None,
            "inputTokens": None,
            "outputTokens": None,
            "estCost": None,
            "fallbackReason": None,
            "decisionFingerprint": model.get("decisionFingerprint"),
        }
        if isinstance(engine_best, str) and engine_best:
            local = {
                "present": True,
                "source": "engine",
                "bestActionId": engine_best,
                "bestActionLabel": None,
                "alternatives": [],
                "confidence": None,
                "modelHash": None,
                "latencyMs": None,
                "nullReason": None,
            }
        else:
            local = {"present": False, "nullReason": "engine_pick_missing"}
        return local, llm
    if source == "engine":
        local = {
            "present": True,
            "source": "engine",
            "bestActionId": best_id if isinstance(best_id, str) else None,
            "bestActionLabel": best_label if isinstance(best_label, str) else None,
            "alternatives": alts,
            "confidence": None,
            "modelHash": None,
            "latencyMs": None,
            "nullReason": None,
        }
        llm = {"present": False, "nullReason": "llm_not_captured_in_realtime_sample"}
        return local, llm
    return (
        {"present": False, "nullReason": "unknown_model_source"},
        {"present": False, "nullReason": "unknown_model_source"},
    )


def _pick_matches(chosen: dict[str, Any], pick_id: Any, pick_label: Any) -> bool | None:
    chosen_id = chosen.get("actionId")
    if isinstance(pick_id, str) and pick_id and isinstance(chosen_id, str) and chosen_id:
        return base_action_id(pick_id) == base_action_id(chosen_id)
    chosen_label = chosen.get("label") or chosen.get("actionId")
    if isinstance(pick_label, str) and pick_label and isinstance(chosen_label, str) and chosen_label:
        return normalize_label(pick_label) == normalize_label(chosen_label)
    return None


def _follow_status(
    local_model: dict[str, Any],
    llm: dict[str, Any],
    chosen: dict[str, Any],
) -> tuple[bool | None, str | None]:
    """按分离后的两臂分别比对人类选择；任一臂命中即 followed=true。"""
    local_match = (
        _pick_matches(chosen, local_model.get("bestActionId"), local_model.get("bestActionLabel"))
        if local_model.get("present")
        else None
    )
    llm_match = (
        _pick_matches(chosen, llm.get("recommendedActionId"), llm.get("recommendedLabel"))
        if llm.get("present")
        else None
    )
    if local_match is None and llm_match is None:
        return None, None
    followed = bool(local_match) or bool(llm_match)
    if not followed:
        return False, "neither"
    if local_match and llm_match:
        return True, "both"
    if llm_match:
        return True, "llm"
    if local_match:
        return True, "local"
    return True, "unknown"


def parse_samples(path: Path) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]], int]:
    samples: list[dict[str, Any]] = []
    settles: dict[str, dict[str, Any]] = {}
    bad_lines = 0
    with path.open(encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                r = json.loads(line)
            except Exception:
                bad_lines += 1
                continue
            if not isinstance(r, dict) or r.get("schema") != SAMPLE_SCHEMA:
                bad_lines += 1
                continue
            if r.get("type") == "settle":
                settles[str(r.get("sessionId") or "?")] = r
            elif r.get("type") == "sample":
                samples.append(r)
            else:
                bad_lines += 1
    return samples, settles, bad_lines


def load_overlay(path: Path) -> tuple[list[dict[str, Any]], int]:
    """读 overlay 侧车（`decision_trace_overlay/v1` 或旧 `decision_trace/v1` 部分行）。

    返回行列表（由 `_pick_overlay` 按 session 或 (turn,stateFingerprint)+最近时间戳匹配）。
    """
    out: list[dict[str, Any]] = []
    bad = 0
    with path.open(encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                r = json.loads(line)
            except Exception:
                bad += 1
                continue
            if not isinstance(r, dict) or r.get("schema") not in (SCHEMA, OVERLAY_SCHEMA):
                bad += 1
                continue
            out.append(r)
    return out, bad


def _norm_overlay_arm(arm: Any, kind: str) -> dict[str, Any] | None:
    """把 overlay 的 llm/localModel 补成契约最小形态（缺失字段填 null，不猜）。"""
    if not isinstance(arm, dict):
        return None
    out = dict(arm)
    present = out.get("present")
    if not isinstance(present, bool):
        present = False
        out["present"] = False
    out.setdefault("alternatives", [])
    if not isinstance(out.get("alternatives"), list):
        out["alternatives"] = []
    if present:
        if kind == "llm":
            out.setdefault("state", None)
            out.setdefault("recommendedActionId", None)
            out.setdefault("recommendedLabel", None)
            out.setdefault("profileId", None)
            out.setdefault("model", None)
            out.setdefault("promptVersion", None)
            out.setdefault("thinkingLevel", None)
            out.setdefault("latencyMs", None)
            out.setdefault("inputTokens", None)
            out.setdefault("outputTokens", None)
            out.setdefault("estCost", None)
            out.setdefault("fallbackReason", None)
            out.setdefault("decisionFingerprint", None)
            out["nullReason"] = None
        else:
            out.setdefault("source", "engine")
            out.setdefault("bestActionId", None)
            out.setdefault("bestActionLabel", None)
            out.setdefault("confidence", None)
            out.setdefault("modelHash", None)
            out.setdefault("latencyMs", None)
            out["nullReason"] = None
    else:
        if not isinstance(out.get("nullReason"), str) or not out.get("nullReason"):
            out["nullReason"] = "overlay_absent_no_reason"
    return out


def _pick_overlay(
    overlay: list[dict[str, Any]],
    session_id: str,
    turn: Any,
    state_fp: Any,
    t_wall_us: Any,
) -> dict[str, Any] | None:
    # 1) 同 session + 同 (turn, fp) 直接命中（旧 overlay / 测试）；
    # 2) 不同 session（管线 display-* vs 采样 sess_*）按 (turn, fp) 候选 + 最近时间戳匹配。
    exact = [
        r
        for r in overlay
        if r.get("sessionId") == session_id
        and r.get("turn") == turn
        and r.get("stateFingerprint") == state_fp
    ]
    if exact:
        return exact[0]
    cands = [
        r
        for r in overlay
        if r.get("turn") == turn and r.get("stateFingerprint") == state_fp
    ]
    if not cands:
        return None
    if len(cands) == 1:
        return cands[0]
    if isinstance(t_wall_us, (int, float)) and t_wall_us > 0:
        def _dist(r: dict[str, Any]) -> float:
            ts = r.get("ts")
            if isinstance(ts, (int, float)):
                return abs(float(ts) * 1000.0 - float(t_wall_us))
            return float("inf")

        cands_with_ts = [r for r in cands if isinstance(r.get("ts"), (int, float))]
        if cands_with_ts:
            return min(cands_with_ts, key=_dist)
    return cands[0]


def _merge_dict(base: dict[str, Any], extra: Any) -> dict[str, Any]:
    if not isinstance(extra, dict):
        return base
    merged = dict(base)
    for k, v in extra.items():
        if v is not None:
            merged[k] = v
    return merged


def build_rows(
    samples: list[dict[str, Any]],
    settles: dict[str, dict[str, Any]],
    overlay: list[dict[str, Any]] | None = None,
    *,
    consent_version: str = DEFAULT_CONSENT_VERSION,
    mode: str = "raw_local",
    salt: str | None = None,
    include_features: bool = False,
    engine_hash: str | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any], list[tuple[str, list[str]]]]:
    if mode not in REDACTION_STATES:
        raise ValueError(f"invalid mode: {mode}")
    if mode == "pseudonymous_export" and not salt:
        raise ValueError("pseudonymous_export requires --salt")
    overlay = overlay or []
    raw_hash = engine_hash if engine_hash is not None else engine_rule_hash()
    # 公开/离线环境无 self-play 二进制时 engine_rule_hash() 返回空串：显式记 unavailable，不伪造 hash。
    rules_hash = raw_hash if isinstance(raw_hash, str) and raw_hash else "unavailable"
    rows: list[dict[str, Any]] = []
    invalid: list[tuple[str, list[str]]] = []
    counts: dict[str, Any] = {
        "samples_read": len(samples),
        "settles_read": len(settles),
        "kept": 0,
        "drop_dup": 0,
        "drop_no_legal_actions": 0,
        "invalid_rows": 0,
        "overlay_hits": 0,
        "arm_presence": {"local": 0, "llm": 0, "none": 0, "both": 0},
        "decision_kind": {},
        "followed": {"true": 0, "false": 0, "null": 0},
        "outcome": {},
        "chosen_outside_legal": 0,
    }
    seen: set[tuple[str, Any, Any]] = set()

    for r in samples:
        sid_raw = str(r.get("sessionId") or "unknown")
        turn = r.get("turn")
        fp = r.get("stateFingerprint")
        key = (sid_raw, turn, fp)
        if key in seen:
            counts["drop_dup"] += 1
            continue
        seen.add(key)

        legal = _candidate_actions(r.get("candidates"))
        if not legal:
            counts["drop_no_legal_actions"] += 1
            continue

        chosen_raw = r.get("chosen") if isinstance(r.get("chosen"), dict) else {}
        chosen_id = chosen_raw.get("actionId")
        chosen = {
            "actionId": chosen_id if isinstance(chosen_id, str) else None,
            "slot": chosen_raw.get("slot") if isinstance(chosen_raw.get("slot"), int) else None,
            "label": chosen_raw.get("label") if isinstance(chosen_raw.get("label"), str) else None,
            "kind": chosen_raw.get("kind") if isinstance(chosen_raw.get("kind"), str) else None,
            "matchedBy": chosen_raw.get("matchedBy")
            if isinstance(chosen_raw.get("matchedBy"), str)
            else None,
            "skillId": chosen_raw.get("skillId"),
            "special": chosen_raw.get("special"),
            "changeInPetId": chosen_raw.get("changeInPetId"),
        }
        legal_ids = {a["actionId"] for a in legal}
        in_legal = bool(r.get("chosenInLegal")) and isinstance(chosen_id, str) and chosen_id in legal_ids
        if not in_legal:
            counts["chosen_outside_legal"] += 1

        ov = _pick_overlay(overlay, sid_raw, turn, fp, r.get("tWallUs"))
        if ov is not None:
            counts["overlay_hits"] += 1

        # arms
        model = r.get("model") if isinstance(r.get("model"), dict) else None
        local_model, llm = _arms_from_sample_model(model)
        if ov is not None:
            ov_local = _norm_overlay_arm(ov.get("localModel"), "local")
            if ov_local is not None:
                local_model = ov_local
            ov_llm = _norm_overlay_arm(ov.get("llm"), "llm")
            if ov_llm is not None:
                llm = ov_llm

        exposure = (
            "llm"
            if llm.get("present") and not local_model.get("present")
            else "local"
            if local_model.get("present") and not llm.get("present")
            else "both"
            if llm.get("present") and local_model.get("present")
            else "none"
        )
        if ov is not None and ov.get("adviceExposure") in ("none", "local", "llm", "both"):
            exposure = ov["adviceExposure"]
        counts["arm_presence"][
            "both"
            if local_model.get("present") and llm.get("present")
            else "llm"
            if llm.get("present")
            else "local"
            if local_model.get("present")
            else "none"
        ] += 1

        followed, followed_which = _follow_status(local_model, llm, chosen)
        advice_shown: bool | None = None
        advice_surface: str | None = None
        if ov is not None:
            if isinstance(ov.get("adviceShown"), bool):
                advice_shown = ov["adviceShown"]
            if isinstance(ov.get("adviceSurface"), str):
                advice_surface = ov["adviceSurface"]
            if isinstance(ov.get("adviceFollowed"), bool):
                followed = ov["adviceFollowed"]
            if isinstance(ov.get("followedWhich"), str):
                followed_which = ov["followedWhich"]
        counts["followed"][
            "true" if followed is True else "false" if followed is False else "null"
        ] += 1

        decision_kind = (
            "forced_switch"
            if all(a["isForcedSwitch"] for a in legal)
            else "action_selection"
        )
        if ov is not None and ov.get("decisionKind") in ("action_selection", "forced_switch"):
            decision_kind = ov["decisionKind"]
        counts["decision_kind"][decision_kind] = counts["decision_kind"].get(decision_kind, 0) + 1

        settle = settles.get(sid_raw)
        value = settle.get("value") if isinstance(settle, dict) else None
        result = "win" if value == 1 else "loss" if value == 0 else "unknown"
        counts["outcome"][result] = counts["outcome"].get(result, 0) + 1

        b64 = r.get("featuresBase64") if isinstance(r.get("featuresBase64"), str) else ""
        features_sha = _sha256_text(b64) if b64 else None
        features_dim = r.get("featuresDim") if isinstance(r.get("featuresDim"), int) else None
        encoder_version = r.get("encoderVersion") if isinstance(r.get("encoderVersion"), str) else None

        observed = {
            "featuresRef": f"sha256:{features_sha}" if features_sha else None,
            "featuresSha256": features_sha,
            "featuresDim": features_dim,
            "encoderVersion": encoder_version,
            "legalActions": legal,
            "beliefSummary": ov.get("observed", {}).get("beliefSummary")
            if isinstance(ov, dict) and isinstance(ov.get("observed"), dict)
            else None,
            "visibleHistoryDigest": ov.get("observed", {}).get("visibleHistoryDigest")
            if isinstance(ov, dict) and isinstance(ov.get("observed"), dict)
            else None,
        }
        if include_features and b64:
            observed["featuresBase64"] = b64

        sid = sid_raw if mode == "raw_local" else _pseudonym_id(sid_raw, salt or "")
        game_id = ov.get("gameId") if ov is not None else None
        battle_uid = ov.get("battleUid") if ov is not None else None
        if mode == "pseudonymous_export":
            game_id = _pseudonym_id(str(game_id), salt or "") if isinstance(game_id, str) and game_id else None
            battle_uid = (
                _pseudonym_id(str(battle_uid), salt or "")
                if isinstance(battle_uid, str) and battle_uid
                else None
            )

        consent = {
            "privacyPolicy": None,
            "traceLocal": True,
            "traceUploadOptin": False,
            "consentVersion": consent_version,
        }
        if ov is not None and isinstance(ov.get("consent"), dict):
            consent = _merge_dict(consent, ov["consent"])

        row = {
            "schema": SCHEMA,
            "traceId": _trace_id(sid, turn, fp, salt if mode == "pseudonymous_export" else None),
            "sessionId": sid,
            "gameId": game_id if isinstance(game_id, str) else None,
            "battleUid": battle_uid if isinstance(battle_uid, str) else None,
            "decisionKind": decision_kind,
            "turn": turn if isinstance(turn, int) else None,
            "decisionSeq": ov.get("decisionSeq") if ov is not None else None,
            "stateFingerprint": fp if isinstance(fp, str) else None,
            "identityFingerprint": ov.get("identityFingerprint") if ov is not None else None,
            "capturedAt": r.get("capturedAt") if isinstance(r.get("capturedAt"), str) else "unknown",
            "platform": ov.get("platform") if ov is not None else None,
            "appVersion": ov.get("appVersion") if ov is not None else None,
            "engineRuleHash": rules_hash,
            "compiledSource": ov.get("compiledSource") if ov is not None else None,
            "rulesHash": ov.get("rulesHash") if ov is not None else None,
            "dbHash": ov.get("dbHash") if ov is not None else None,
            "priorRef": ov.get("priorRef") if ov is not None else None,
            "priorVersion": ov.get("priorVersion") if ov is not None else None,
            "sourceClass": (
                ov.get("sourceClass")
                if ov is not None and ov.get("sourceClass") in SOURCE_CLASSES
                else "real_interaction"
            ),
            "redactionState": mode,
            "consent": consent,
            "observed": observed,
            "human": {
                "chosen": chosen,
                "inLegal": in_legal,
                "decisionLatencyMs": None,
            },
            "localModel": local_model,
            "llm": llm,
            "adviceExposure": exposure,
            "adviceShown": advice_shown,
            "adviceSurface": advice_surface,
            "adviceFollowed": followed,
            "followedWhich": followed_which,
            "outcome": {
                "result": result,
                "resultCode": settle.get("resultCode") if isinstance(settle, dict) else None,
                "value": value if value in (0, 1) else None,
                "totalTurns": None,
            },
            "teamContext": {
                "myTeamHash": None,
                "myArchetypeTags": [],
                "opponentArchetypeTags": [],
            },
            "rankTier": ov.get("rankTier") if ov is not None else None,
        }
        if ov is not None:
            if isinstance(ov.get("human"), dict):
                row["human"] = _merge_dict(row["human"], ov["human"])
            if isinstance(ov.get("outcome"), dict):
                row["outcome"] = _merge_dict(row["outcome"], ov["outcome"])
            if isinstance(ov.get("teamContext"), dict):
                row["teamContext"] = _merge_dict(row["teamContext"], ov["teamContext"])

        errs = validate_trace_row(row, mode=mode)
        if errs:
            counts["invalid_rows"] += 1
            invalid.append((str(row.get("traceId")), errs[:8]))
            continue
        rows.append(row)
        counts["kept"] += 1

    return rows, counts, invalid


def write_outputs(
    out_dir: Path,
    rows: list[dict[str, Any]],
    counts: dict[str, Any],
    *,
    mode: str,
    consent_version: str,
    engine_hash: str,
    source_name: str | None = None,
) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    payload = "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows)
    (out_dir / "decision_trace_v1.jsonl").write_text(payload, encoding="utf-8")
    manifest = {
        "schema": SCHEMA,
        "builder": BUILDER_VERSION,
        "sourceSchema": SAMPLE_SCHEMA,
        "redactionState": mode,
        "sourceClass": "real_interaction",
        "consentVersion": consent_version,
        "engineRuleHash": engine_hash,
        "sourceName": source_name,
        "rowCount": len(rows),
        "counts": counts,
    }
    (out_dir / "decision_trace_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    (out_dir / "decision_trace_summary.json").write_text(
        json.dumps({"schema": SCHEMA, "counts": counts}, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )


def build_from_files(
    input_path: Path,
    out_dir: Path,
    *,
    overlay_path: Path | None = None,
    mode: str = "raw_local",
    salt: str | None = None,
    consent_version: str = DEFAULT_CONSENT_VERSION,
    include_features: bool = False,
    engine_hash: str | None = None,
) -> tuple[int, dict[str, Any], list[tuple[str, list[str]]]]:
    samples, settles, bad_lines = parse_samples(input_path)
    overlay: list[dict[str, Any]] = []
    overlay_bad = 0
    if overlay_path is not None:
        overlay, overlay_bad = load_overlay(overlay_path)
    ehash = engine_hash or engine_rule_hash()
    rows, counts, invalid = build_rows(
        samples,
        settles,
        overlay,
        consent_version=consent_version,
        mode=mode,
        salt=salt,
        include_features=include_features,
        engine_hash=ehash,
    )
    counts["bad_lines"] = bad_lines
    counts["overlay_bad_lines"] = overlay_bad
    if rows:
        write_outputs(
            out_dir,
            rows,
            counts,
            mode=mode,
            consent_version=consent_version,
            engine_hash=ehash,
            source_name=input_path.name,
        )
    return (0 if rows else 3), counts, invalid


def selftest() -> int:
    sample_rows = [
        {
            "schema": SAMPLE_SCHEMA,
            "type": "sample",
            "sessionId": "sess-a",
            "turn": 3,
            "stateFingerprint": "fp-a3",
            "capturedAt": "prev_tick",
            "encoderVersion": "v5-312-rust",
            "featuresDim": 312,
            "featuresBase64": base64.b64encode(b"\x00" * (312 * 8)).decode("ascii"),
            "candidates": [
                {"actionId": "use_skill:0", "slot": 0, "label": "技能0", "energyCost": 1, "affordable": True, "is_forced_switch": False},
                {"actionId": "use_skill:1", "slot": 1, "label": "技能1", "energyCost": 2, "affordable": True, "is_forced_switch": False},
            ],
            "chosen": {"actionId": "use_skill:0", "slot": 0, "kind": "skill", "matchedBy": "candidate_label", "label": "技能0"},
            "chosenInLegal": True,
            "model": {
                "source": "engine",
                "state": "ok",
                "bestActionId": "use_skill:0",
                "bestAction": "技能0",
                "bestActionLabel": "技能0",
                "engineBestActionId": "use_skill:0",
                "alternatives": [{"name": "技能1", "winRate": 0.45}],
                "decisionFingerprint": "fp-a3",
            },
            "myPlayerId": 123,
        },
        {
            "schema": SAMPLE_SCHEMA,
            "type": "sample",
            "sessionId": "sess-b",
            "turn": 5,
            "stateFingerprint": "fp-b5",
            "capturedAt": "this_tick",
            "encoderVersion": "v5-312-rust",
            "featuresDim": 312,
            "featuresBase64": base64.b64encode(b"\x01" * (312 * 8)).decode("ascii"),
            "candidates": [
                {"actionId": "use_skill:2", "slot": 2, "label": "技能2", "energyCost": 0, "affordable": True, "is_forced_switch": False},
                {"actionId": "switch_pet:1", "slot": 3, "label": "换上·甲", "energyCost": 0, "affordable": True, "is_forced_switch": False},
            ],
            "chosen": {"actionId": "switch_pet:1", "slot": 3, "kind": "switch", "matchedBy": "candidate_label", "label": "换上·甲"},
            "chosenInLegal": True,
            "model": {
                "source": "llm",
                "state": "ok",
                "bestActionId": "use_skill:2",
                "bestAction": "技能2",
                "bestActionLabel": "技能2",
                "engineBestActionId": "use_skill:2",
                "alternatives": [],
                "decisionFingerprint": "fp-b5",
            },
            "myPlayerId": 123,
        },
        # 强制换人（全部候选 is_forced_switch）
        {
            "schema": SAMPLE_SCHEMA,
            "type": "sample",
            "sessionId": "sess-d",
            "turn": 9,
            "stateFingerprint": "fp-d9",
            "capturedAt": "prev_tick",
            "encoderVersion": "v5-312-rust",
            "featuresDim": 312,
            "featuresBase64": base64.b64encode(b"\x02" * (312 * 8)).decode("ascii"),
            # 真实样本原样保存 wasm LegalActionView（snake_case）；sess-d 用 snake_case 验证两套都接。
            "candidates": [
                {"action_id": "switch_pet:1", "slot": 3, "label": "换上·甲", "energy_cost": 0, "affordable": True, "is_forced_switch": True},
                {"action_id": "switch_pet:2", "slot": 4, "label": "换上·乙", "energy_cost": 0, "affordable": True, "is_forced_switch": True},
            ],
            "chosen": {"actionId": "switch_pet:1", "slot": 3, "kind": "switch", "matchedBy": "candidate_label", "label": "换上·甲"},
            "chosenInLegal": True,
            "model": None,
            "myPlayerId": 123,
        },
        # 重复行（应去重）
        {
            "schema": SAMPLE_SCHEMA,
            "type": "sample",
            "sessionId": "sess-a",
            "turn": 3,
            "stateFingerprint": "fp-a3",
            "capturedAt": "prev_tick",
            "encoderVersion": "v5-312-rust",
            "featuresDim": 312,
            "featuresBase64": "",
            "candidates": [{"actionId": "use_skill:0", "slot": 0, "label": "技能0", "energyCost": 1, "affordable": True, "is_forced_switch": False}],
            "chosen": {"actionId": "use_skill:0", "slot": 0, "kind": "skill", "matchedBy": "candidate_label"},
            "chosenInLegal": True,
            "model": None,
            "myPlayerId": 123,
        },
        {"schema": SAMPLE_SCHEMA, "type": "settle", "sessionId": "sess-a", "resultCode": 1, "value": 1},
        {"schema": SAMPLE_SCHEMA, "type": "settle", "sessionId": "sess-b", "resultCode": 2, "value": 0},
    ]
    with tempfile.TemporaryDirectory(prefix="decision_trace_selftest_") as td:
        td_path = Path(td)
        inp = td_path / "samples.jsonl"
        inp.write_text(
            "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in sample_rows),
            encoding="utf-8",
        )
        out1 = td_path / "out1"
        rc, counts, invalid = build_from_files(inp, out1)
        if rc != 0:
            print("selftest: build rc != 0", counts, invalid, file=sys.stderr)
            return 1
        rows = [json.loads(x) for x in (out1 / "decision_trace_v1.jsonl").read_text(encoding="utf-8").splitlines() if x.strip()]
        if len(rows) != 3:
            print(f"selftest: expected 3 rows, got {len(rows)}", file=sys.stderr)
            return 1
        if counts.get("drop_dup") != 1 or counts.get("invalid_rows") != 0:
            print("selftest: unexpected counts", counts, invalid, file=sys.stderr)
            return 1
        by_sid = {r["sessionId"]: r for r in rows}
        if by_sid["sess-a"]["localModel"]["present"] is not True:
            print("selftest: sess-a localModel should be present", file=sys.stderr)
            return 1
        if by_sid["sess-a"]["llm"]["present"] is not False:
            print("selftest: sess-a llm should be absent", file=sys.stderr)
            return 1
        if by_sid["sess-a"]["adviceFollowed"] is not True or by_sid["sess-a"]["followedWhich"] != "local":
            print("selftest: sess-a followed mismatch", file=sys.stderr)
            return 1
        if by_sid["sess-b"]["llm"]["present"] is not True or by_sid["sess-b"]["adviceFollowed"] is not False:
            print("selftest: sess-b llm/followed mismatch", file=sys.stderr)
            return 1
        if by_sid["sess-b"]["outcome"]["result"] != "loss":
            print("selftest: sess-b outcome mismatch", file=sys.stderr)
            return 1
        if by_sid["sess-d"]["decisionKind"] != "forced_switch":
            print("selftest: sess-d decisionKind mismatch", file=sys.stderr)
            return 1
        if by_sid["sess-d"]["adviceExposure"] != "none":
            print("selftest: sess-d exposure mismatch", file=sys.stderr)
            return 1
        # 去掉 PII 键（样本 myPlayerId 不进 trace；仅查键名，不查可能撞哈希的数字串）
        payload = (out1 / "decision_trace_v1.jsonl").read_text(encoding="utf-8")
        if "myPlayerId" in payload or "playerId" in payload or "nickname" in payload:
            print("selftest: PII leaked into trace", file=sys.stderr)
            return 1
        # 双跑逐字节一致
        out2 = td_path / "out2"
        build_from_files(inp, out2)
        if (out1 / "decision_trace_v1.jsonl").read_bytes() != (out2 / "decision_trace_v1.jsonl").read_bytes():
            print("selftest: non-deterministic output", file=sys.stderr)
            return 1
        # 伪名导出：原 sessionId 不得出现
        out3 = td_path / "out3"
        rc3, _, _ = build_from_files(inp, out3, mode="pseudonymous_export", salt="unit-test-salt")
        if rc3 != 0:
            print("selftest: pseudonymous export failed", file=sys.stderr)
            return 1
        payload3 = (out3 / "decision_trace_v1.jsonl").read_text(encoding="utf-8")
        if "sess-a" in payload3 or "sess-b" in payload3 or "myPlayerId" in payload3:
            print("selftest: pseudonymous export leaked raw id", file=sys.stderr)
            return 1
        # 校验器能抓隐藏真值/缺失 nullReason
        bad = dict(rows[0])
        bad["observed"] = dict(bad["observed"], hiddenNature="adamant")
        errs = validate_trace_row(bad, mode="raw_local")
        if not any("hiddenNature" in e for e in errs):
            print("selftest: validator missed hiddenNature", file=sys.stderr)
            return 1
        bad2 = dict(rows[0])
        bad2["llm"] = {"present": False}
        errs2 = validate_trace_row(bad2, mode="raw_local")
        if not any("nullReason" in e for e in errs2):
            print("selftest: validator missed missing nullReason", file=sys.stderr)
            return 1
        # overlay 侧车：decision_trace_overlay/v1（管线真实 LLM 臂）按 (turn,fp)+时间合并
        overlay_path = td_path / "overlays.jsonl"
        overlay_rows = [
            {
                "schema": OVERLAY_SCHEMA,
                "overlayId": "ov-b",
                "ts": 1000,
                "sessionId": "display-epoch-1",
                "turn": 5,
                "stateFingerprint": "fp-b5",
                "identityFingerprint": "id-b5",
                "decisionSeq": 7,
                "llm": {
                    "present": True,
                    "state": "ok",
                    "recommendedActionId": "use_skill:2",
                    "recommendedLabel": "技能2",
                    "alternatives": [],
                    "profileId": "p1",
                    "model": "mimo-v2",
                    "promptVersion": None,
                    "thinkingLevel": "off",
                    "latencyMs": 1500,
                    "inputTokens": None,
                    "outputTokens": None,
                    "estCost": None,
                    "fallbackReason": None,
                    "decisionFingerprint": "fp-b5",
                    "nullReason": None,
                },
                "meta": {"outcome": "ran", "reason": None, "trigger": "auto", "mode": "deep"},
            },
            {
                "schema": OVERLAY_SCHEMA,
                "overlayId": "ov-d",
                "ts": 2000,
                "sessionId": "display-epoch-1",
                "turn": 9,
                "stateFingerprint": "fp-d9",
                "llm": {
                    "present": False,
                    "state": None,
                    "nullReason": "mode_local",
                },
                "adviceShown": True,
            },
        ]
        overlay_path.write_text(
            "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in overlay_rows),
            encoding="utf-8",
        )
        out4 = td_path / "out4"
        rc4, counts4, _invalid4 = build_from_files(inp, out4, overlay_path=overlay_path)
        if rc4 != 0 or counts4.get("overlay_hits") != 2:
            print("selftest: overlay build failed", rc4, counts4, file=sys.stderr)
            return 1
        orows = {
            r["turn"]: r
            for r in (
                json.loads(x)
                for x in (out4 / "decision_trace_v1.jsonl").read_text(encoding="utf-8").splitlines()
                if x.strip()
            )
        }
        b = orows[5]
        if b["llm"].get("model") != "mimo-v2" or b["llm"].get("latencyMs") != 1500:
            print("selftest: overlay llm meta not merged", b["llm"], file=sys.stderr)
            return 1
        if b["llm"].get("thinkingLevel") != "off" or b["adviceExposure"] != "both":
            print("selftest: overlay thinking/exposure mismatch", b["llm"], b["adviceExposure"], file=sys.stderr)
            return 1
        d = orows[9]
        if d["llm"].get("present") is not False or d["llm"].get("nullReason") != "mode_local":
            print("selftest: overlay skipped llm not merged", d["llm"], file=sys.stderr)
            return 1
        if d["adviceShown"] is not True:
            print("selftest: overlay adviceShown not merged", d["adviceShown"], file=sys.stderr)
            return 1
    print("build_decision_trace_v1 selftest PASS")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default="")
    ap.add_argument("--out", default=str(REPO / "tools" / "ml" / "training_data" / "decision_trace_v1"))
    ap.add_argument("--overlay", default="")
    ap.add_argument("--mode", choices=list(REDACTION_STATES), default="raw_local")
    ap.add_argument("--salt", default="")
    ap.add_argument("--consent-version", default=DEFAULT_CONSENT_VERSION)
    ap.add_argument("--include-features", action="store_true")
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()

    if args.selftest:
        return selftest()

    input_path = Path(args.input) if args.input else Path(default_input())
    if not str(input_path) or not input_path.is_file():
        print(f"输入不存在：{input_path}（先装机打一局实时采样）", file=sys.stderr)
        return 2
    if args.mode == "pseudonymous_export" and not args.salt:
        print("--mode pseudonymous_export 需要 --salt", file=sys.stderr)
        return 2
    overlay_path = Path(args.overlay) if args.overlay else None
    if overlay_path is not None and not overlay_path.is_file():
        print(f"overlay 不存在：{overlay_path}", file=sys.stderr)
        return 2

    rc, counts, invalid = build_from_files(
        input_path,
        Path(args.out),
        overlay_path=overlay_path,
        mode=args.mode,
        salt=args.salt or None,
        consent_version=args.consent_version,
        include_features=args.include_features,
    )
    print(json.dumps({"rc": rc, "counts": counts, "invalid_sample": invalid[:3]}, ensure_ascii=False, indent=1))
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
