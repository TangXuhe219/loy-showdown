"""decision_trace/v1 schema 常量与纯校验函数（B 轨 · ADR-530 / ADR-531）。

只做数据结构校验，不读文件、不联网、不依赖平台；builder / verifier / 后续分析脚本共用。

口径（写死，变更即 bump schema）：
- observed 字段只允许公开观测 + 公开先验（ADR-531）：隐藏真值/视觉字段禁止出现；
- 三方臂（human / local_model / llm）各自独立；缺失必须带 null_reason；
- `truth_*` 不属于 trace 行（只允许在评估产物）；本校验拒绝任何 `truth_` 键；
- `redaction_state=pseudonymous_export` 时禁止账号/昵称/玩家 id 键。
"""

from __future__ import annotations

from typing import Any

SCHEMA = "decision_trace/v1"
DEFAULT_CONSENT_VERSION = "local-pilot-v1"

SOURCE_CLASSES = (
    "real_interaction",
    "retrospective_counterfactual",
    "synthetic_harness",
)
DECISION_KINDS = ("action_selection", "forced_switch")
REDACTION_STATES = ("raw_local", "pseudonymous_export")
ADVICE_EXPOSURES = ("none", "local", "llm", "both")
FOLLOWED_WHICH = ("local", "llm", "neither", "both", "unknown")
OUTCOMES = ("win", "loss", "unknown")

REQUIRED_TOP_KEYS = (
    "schema",
    "traceId",
    "sessionId",
    "decisionKind",
    "turn",
    "stateFingerprint",
    "capturedAt",
    "engineRuleHash",
    "sourceClass",
    "redactionState",
    "consent",
    "observed",
    "human",
    "localModel",
    "llm",
    "adviceExposure",
    "adviceShown",
    "adviceFollowed",
    "outcome",
)

# 顶层常见拼写错误/旧口径键（不允许出现；防止未声明字段静默流入）。
FORBIDDEN_TOP_KEYS = (
    "truth",
    "hiddenTruth",
    "hidden",
    "featuresBase64_unused",
    "uid",
    "playerId",
    "myPlayerId",
    "nickname",
    "nickName",
)

# 任何位置出现都拒绝的隐藏真值键名（ADR-140/179 hidden-truth 红线）。
FORBIDDEN_HIDDEN_KEYS = {
    "hidden_nature",
    "hiddenNature",
    "hidden_iv",
    "hiddenIv",
    "hidden_ivs",
    "hiddenIvs",
    "true_nature",
    "trueNature",
    "true_iv",
    "trueIv",
    "true_ivs",
    "trueIvs",
    "hidden_skills",
    "hiddenSkills",
    "hidden_lead",
    "hiddenLead",
    "enemy_hidden_config",
    "enemyHiddenConfig",
    "opponent_hidden_config",
    "opponentHiddenConfig",
    "hidden_truth",
    "hiddenTruth",
}

PII_KEYS = {
    "uid",
    "playerId",
    "myPlayerId",
    "nickname",
    "nickName",
    "accountId",
    "account_id",
    "phone",
    "email",
}


def _is_str(x: Any) -> bool:
    return isinstance(x, str) and x != ""


def _walk_keys(obj: Any):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield k
            yield from _walk_keys(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _walk_keys(v)


def _validate_arm_presence(arm: Any, name: str, errs: list[str]) -> None:
    if not isinstance(arm, dict):
        errs.append(f"{name}: must be object")
        return
    present = arm.get("present")
    if not isinstance(present, bool):
        errs.append(f"{name}.present: must be bool")
        return
    if not present:
        reason = arm.get("nullReason")
        if not _is_str(reason):
            errs.append(f"{name}.nullReason: required when present=false")
        return
    # present=true 时按臂类型检查最小字段
    if name == "localModel":
        if not _is_str(arm.get("source")):
            errs.append("localModel.source: required when present=true")
        if arm.get("bestActionId") is not None and not isinstance(arm.get("bestActionId"), str):
            errs.append("localModel.bestActionId: must be string or null")
        if not isinstance(arm.get("alternatives", []), list):
            errs.append("localModel.alternatives: must be list")
    elif name == "llm":
        if arm.get("state") not in ("ok", "unavailable", None):
            errs.append("llm.state: must be ok|unavailable|null")
        if arm.get("recommendedActionId") is not None and not isinstance(
            arm.get("recommendedActionId"), str
        ):
            errs.append("llm.recommendedActionId: must be string or null")
        if not isinstance(arm.get("alternatives", []), list):
            errs.append("llm.alternatives: must be list")


def validate_trace_row(row: Any, mode: str = "raw_local") -> list[str]:
    """返回错误列表（空 = 通过）。纯函数。"""
    errs: list[str] = []
    if mode not in REDACTION_STATES:
        return [f"unknown validation mode: {mode}"]
    if not isinstance(row, dict):
        return ["row: must be object"]

    if row.get("schema") != SCHEMA:
        errs.append(f"schema: expected {SCHEMA!r}, got {row.get('schema')!r}")

    for k in REQUIRED_TOP_KEYS:
        if k not in row:
            errs.append(f"missing required key: {k}")

    for k in FORBIDDEN_TOP_KEYS:
        if k in row:
            errs.append(f"forbidden key present: {k}")

    for k in _walk_keys(row):
        if isinstance(k, str) and k.startswith("truth_"):
            errs.append(f"forbidden truth_* key present: {k}")
        elif k in FORBIDDEN_HIDDEN_KEYS:
            errs.append(f"forbidden hidden-truth key present: {k}")

    # 身份/版本
    for k in ("traceId", "sessionId", "stateFingerprint", "capturedAt", "engineRuleHash"):
        if k in row and not _is_str(row.get(k)):
            errs.append(f"{k}: must be non-empty string")
    if row.get("traceId") is not None and not isinstance(row.get("traceId"), str):
        errs.append("traceId: must be string")
    if row.get("sessionId") is not None and not isinstance(row.get("sessionId"), str):
        errs.append("sessionId: must be string")
    if row.get("turn") is not None and not isinstance(row.get("turn"), int):
        errs.append("turn: must be int or null")
    if row.get("decisionKind") not in DECISION_KINDS:
        errs.append(f"decisionKind: must be one of {DECISION_KINDS}")
    if row.get("sourceClass") not in SOURCE_CLASSES:
        errs.append(f"sourceClass: must be one of {SOURCE_CLASSES}")
    if row.get("redactionState") not in REDACTION_STATES:
        errs.append(f"redactionState: must be one of {REDACTION_STATES}")
    if row.get("redactionState") != mode:
        errs.append(f"redactionState mismatch: row={row.get('redactionState')!r} mode={mode!r}")

    # consent
    consent = row.get("consent")
    if not isinstance(consent, dict):
        errs.append("consent: must be object")
    else:
        for k in ("privacyPolicy", "traceLocal", "traceUploadOptin"):
            if k not in consent:
                errs.append(f"consent.{k}: missing")
        if not isinstance(consent.get("traceLocal"), bool):
            errs.append("consent.traceLocal: must be bool")
        if not isinstance(consent.get("traceUploadOptin"), bool):
            errs.append("consent.traceUploadOptin: must be bool")
        if consent.get("privacyPolicy") not in (True, False, None):
            errs.append("consent.privacyPolicy: must be bool or null")
        if consent.get("consentVersion") is not None and not isinstance(
            consent.get("consentVersion"), str
        ):
            errs.append("consent.consentVersion: must be string or null")

    # observed
    obs = row.get("observed")
    if not isinstance(obs, dict):
        errs.append("observed: must be object")
    else:
        la = obs.get("legalActions")
        if not isinstance(la, list) or len(la) == 0:
            errs.append("observed.legalActions: non-empty list required")
        else:
            for i, a in enumerate(la):
                if not isinstance(a, dict):
                    errs.append(f"observed.legalActions[{i}]: must be object")
                    continue
                if not _is_str(a.get("actionId")):
                    errs.append(f"observed.legalActions[{i}].actionId: non-empty string required")
                if a.get("slot") is not None and not isinstance(a.get("slot"), int):
                    errs.append(f"observed.legalActions[{i}].slot: int or null")
                if not isinstance(a.get("isForcedSwitch"), bool):
                    errs.append(f"observed.legalActions[{i}].isForcedSwitch: bool required")
        if obs.get("beliefSummary") is not None and not isinstance(obs.get("beliefSummary"), dict):
            errs.append("observed.beliefSummary: object or null")

    # human
    human = row.get("human")
    if not isinstance(human, dict):
        errs.append("human: must be object")
    else:
        chosen = human.get("chosen")
        if not isinstance(chosen, dict):
            errs.append("human.chosen: must be object")
        if not isinstance(human.get("inLegal"), bool):
            errs.append("human.inLegal: bool required")
        if human.get("decisionLatencyMs") is not None and not isinstance(
            human.get("decisionLatencyMs"), (int, float)
        ):
            errs.append("human.decisionLatencyMs: number or null")

    # arms
    _validate_arm_presence(row.get("localModel"), "localModel", errs)
    _validate_arm_presence(row.get("llm"), "llm", errs)

    # exposure / follow
    if row.get("adviceExposure") not in ADVICE_EXPOSURES:
        errs.append(f"adviceExposure: must be one of {ADVICE_EXPOSURES}")
    if row.get("adviceShown") not in (True, False, None):
        errs.append("adviceShown: bool or null")
    if row.get("adviceFollowed") not in (True, False, None):
        errs.append("adviceFollowed: bool or null")
    if row.get("followedWhich") is not None and row.get("followedWhich") not in FOLLOWED_WHICH:
        errs.append(f"followedWhich: must be one of {FOLLOWED_WHICH} or null")

    # outcome
    outcome = row.get("outcome")
    if not isinstance(outcome, dict):
        errs.append("outcome: must be object")
    else:
        if outcome.get("result") not in OUTCOMES:
            errs.append(f"outcome.result: must be one of {OUTCOMES}")

    # 隐私：伪名导出模式禁止 PII 键与原始 player 路径
    if mode == "pseudonymous_export":
        for k in _walk_keys(row):
            if isinstance(k, str) and k in PII_KEYS:
                errs.append(f"forbidden PII key in pseudonymous_export: {k}")

    return errs
