# `decision_trace/v1` 契约（真实三元决策档案 · B 轨）

> 依据：ADR-530（AI 双轨路线 B 轨）、ADR-531（observed 口径：隐藏真值不变 + 公开先验允许）、
> ADR-353（`realtime_decision_sample/v1`）、ADR-487（`belief_snapshot/v1` / `belief_summary/v1`）、
> ADR-493（同意/上传/导出脱敏）。实现：`tools/ml/decision_trace_schema.py`、
> `tools/ml/build_decision_trace_v1.py`、`tools/ml/verify_decision_trace.py`。

## 1. 定位

- **本地原始档案**：每决策点一行，记录公开观测、合法动作、三方选择（human / local model / LLM）、
  是否展示/采纳、结果与版本/同意锚。**默认本地存储、不上传**；上传另走 ADR-493 opt-in 通道。
- **只增不改**：schema 变更必须 bump 版本；旧行保留可读（缺失字段按 null + 原因解释）。
- **非真值**：人类选择、本地模型、LLM 都不是金标；LLM 理由仅作假设。离线反事实复盘输出另存
  `counterfactual_review/v1`，不写回原始行。

## 2. 顶层字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | string | 是 | 固定 `"decision_trace/v1"` |
| `traceId` | string | 是 | 确定性 id（当前 builder：`sha256(sessionId|turn|stateFingerprint)[:16]`；伪名导出加 salt） |
| `sessionId` | string | 是 | 本地会话 id（非账号 id）；伪名导出为 `psn_<hash>` |
| `gameId` / `battleUid` | string/null | 否 | 对局关联键（可得时）；伪名导出替换/置空 |
| `decisionKind` | enum | 是 | `action_selection` / `forced_switch`（ADR-477 两决策点） |
| `turn` | int/null | 是 | 回合号（与决策点坐标同源） |
| `decisionSeq` | int/null | 否 | 同回合决策序号（可得时） |
| `stateFingerprint` | string/null | 是 | 决策时刻状态指纹（ADR-474 坐标系；与建议/样本对账） |
| `identityFingerprint` | string/null | 否 | 身份层指纹（可得时） |
| `capturedAt` | string | 是 | 采样时刻口径（`prev_tick` / `this_tick` / 其它来源码） |
| `platform` / `appVersion` | string/null | 否 | 来源平台/客户端版本 |
| `engineRuleHash` | string | 是 | 引擎规则指纹（`export_real_decision_batch.engine_rule_hash()` 单源）；离线环境无 self-play 构建时显式记 `"unavailable"`（不伪造 hash） |
| `compiledSource` | string/null | 否 | 编译快照/源码锚（DBT-AI-008 后编译期身份；可得时记录） |
| `rulesHash` / `dbHash` | string/null | 否 | 规则/种子库锚（可得时） |
| `priorRef` / `priorVersion` | string/null | 否 | 公开先验版本锚（ADR-531；若消费先验；如 `prior_bundle/v1@<hash>`） |
| `sourceClass` | enum | 是 | `real_interaction` / `retrospective_counterfactual` / `synthetic_harness`（**严禁混池**） |
| `redactionState` | enum | 是 | `raw_local` / `pseudonymous_export` |
| `consent` | object | 是 | `privacyPolicy: bool\|null`、`traceLocal: bool`、`traceUploadOptin: bool`、`consentVersion: string\|null` |
| `observed` | object | 是 | 见 §3 |
| `human` | object | 是 | 见 §4 |
| `localModel` | object | 是 | 见 §4 |
| `llm` | object | 是 | 见 §4 |
| `adviceExposure` | enum | 是 | `none` / `local` / `llm` / `both` |
| `adviceShown` | bool/null | 是 | 建议是否曾展示（未知 = null，不猜） |
| `adviceSurface` | string/null | 否 | 展示面（`main` / `overlay` / 其它来源码） |
| `adviceFollowed` | bool/null | 是 | 实际动作是否与建议一致（无法比较 = null） |
| `followedWhich` | enum/null | 否 | `local` / `llm` / `neither` / `both` / `unknown` |
| `outcome` | object | 是 | `result: win\|loss\|unknown`、`resultCode: int\|null`、`value: 0\|1\|null`、`totalTurns: int\|null` |
| `teamContext` | object | 是 | `myTeamHash: string\|null`、`myArchetypeTags: string[]`、`opponentArchetypeTags: string[]` |
| `rankTier` | string/int/null | 否 | 段位分层（可得/同意时；缺失 null 不猜） |

`truth_*` 键**不允许出现在 trace 行**（仅评估产物）；隐藏真值键（`hidden_nature` / `hidden_iv` /
`true_nature` 等）任何位置出现即校验失败。

## 3. `observed`（公开观测 + 公开先验）

| 字段 | 类型 | 说明 |
|---|---|---|
| `featuresRef` / `featuresSha256` | string/null | 观测特征摘要引用（不默认存原始特征；`featuresSha256` 为特征 base64 的 sha256） |
| `featuresDim` / `encoderVersion` | int/string/null | 特征维度/编码器版本 |
| `legalActions[]` | array | 非空；`actionId`、`slot: int\|null`、`label`、`energyCost: int\|null`、`affordable: bool\|null`、`isForcedSwitch: bool`（全量合法集，不裁剪） |
| `beliefSummary` | object/null | 可选 `belief_summary/v1`（可含公开先验分布/来源/降级码；ADR-531） |
| `visibleHistoryDigest` | string/null | 可见历史摘要（可选） |
| `featuresBase64` | string | 可选；仅显式 `--include-features` 时出现（默认不进 trace） |

规则：
- 只允许公开观测 + 公开先验 `prior(o)`（ADR-531）；禁止当前局隐藏真值、同局未来、视觉（L1-020）；
- 先验只能是分布/权重/软特征，不是点断言；先验来源须来自决策时刻之前/之外的公开数据；
  先验版本写入 `priorRef`/`priorVersion`；缺省显式回退（`legal_uniform`/哨兵），不静默近似；
- 观测永远收窄先验，先验不得覆盖观测。

## 4. 三方臂

### 4.1 `human`

```json
{
  "chosen": {"actionId": "use_skill:0", "slot": 0, "label": "技能名", "kind": "skill",
             "matchedBy": "candidate_label", "skillId": 1001, "special": null, "changeInPetId": null},
  "inLegal": true,
  "decisionLatencyMs": null
}
```

- `inLegal=false`（合法集外）保留并单列，**不判优、不丢弃**；`matchedBy`/`kind` 原样保留；
- `decisionLatencyMs` 未知为 null。

### 4.2 `localModel` / `llm`（缺失必须带 `nullReason`）

```json
// localModel
{"present": true, "source": "engine", "bestActionId": "use_skill:0", "bestActionLabel": "技能名",
 "alternatives": [{"name": "技能1", "winRate": 0.45}], "confidence": null, "modelHash": null,
 "latencyMs": null, "nullReason": null}
// localModel 或 llm 缺失
{"present": false, "nullReason": "no_advice_at_decision"}

// llm
{"present": true, "state": "ok", "recommendedActionId": "use_skill:1", "recommendedLabel": "技能名",
 "alternatives": [], "profileId": null, "model": "mimo-v2", "promptVersion": "advisor-deep-v3",
 "thinkingLevel": "off", "latencyMs": 1200, "inputTokens": 3200, "outputTokens": 180,
 "estCost": null, "fallbackReason": null, "decisionFingerprint": "fp"}
```

- `llm.state ∈ {ok, unavailable, null}`；`llm.present=false` 时必须有 `nullReason`（如
  `not_requested` / `mode_local` / `llm_not_captured_in_realtime_sample` / `no_advice_at_decision`）；
- 非 LLM 档也必须写出 `llm` 对象（`present=false` + 原因），不得省略；
- LLM 理由文本可另存 `llmReasonExcerpt`（仅假设语料，不入指标/标签）。

## 5. 已知边界（MVP，L1-019 显式）

- 当前 `build_decision_trace_v1.py` 主要复用 `realtime_decision_sample/v1`：该样本的 `model` 只保存
  **一条最终建议**（source=engine 或 llm），因此：
  - source=engine → 填 `localModel`，`llm.nullReason="llm_not_captured_in_realtime_sample"`；
  - source=llm → 填 `llm`，若 `engineBestActionId` 存在则同时填 `localModel`；否则 local 缺失留原因；
  - 真实 LLM 臂的 model / thinkingLevel / 耗时 / ran|skipped|failed 由桌面管线侧车
    `decision_trace_overlay/v1`（§8）异步落盘；builder `--overlay` 按 `(turn, stateFingerprint)`
    + 最近时间戳（或同 session 精确）合并，覆盖/补齐 `llm` 臂与 `adviceShown` 等字段；
  - `promptVersion` / `inputTokens` / `outputTokens` / `estCost` 当前管线未提供 ⇒ overlay 记 null
    （不伪造）；展示面 / 决策延迟 / 队伍标签仍待后续批；
- `adviceShown` 在实时样本行不可知 ⇒ 默认 null，不把「有建议」冒充「已展示」；
- 采集范围：桌面本地 `decision_samples.jsonl` / 未来 `decision_traces.jsonl`；Android 采集登记
  B87（未做前显式平台例外）；
- 历史语料反事实（S2）必须标 `sourceClass=retrospective_counterfactual`，不与 `real_interaction`
  混池；合成教师轨迹标 `synthetic_harness`，不进入本契约的实时档案统计。

## 6. 隐私 / 同意 / 导出

- 默认 `raw_local`：仅本机；`consent.traceUploadOptin=false` 不触发任何上传；
- 导出/共享必须走 `--mode pseudonymous_export --salt <salt>`：`sessionId`/`gameId`/`battleUid`
  伪名化（`psn_<sha256>`），不写账号/昵称/密钥；校验器在 `pseudonymous_export` 模式扫描 PII 键；
- 上传若启用，复用 ADR-493 D6/D7（隐私政策同意 + 专项 opt-in 开关；上传原样；训练/评估导出才
  脱敏为伪名主体键；删除/撤回联动）。

## 7. 版本与校验

- 校验：`python tools/ml/verify_decision_trace.py --input <jsonl> --mode raw_local`；
- 构建：`python tools/ml/build_decision_trace_v1.py --input <jsonl> --out <dir>`；
- 自测：两个脚本均带 `--selftest`（合成 fixture，无网络、无业务文件写入）；
- 变更纪律：新增字段可向后兼容（缺省 null/原因）；破坏性变更必须 bump `decision_trace/v2` 并
  走 ADR/预登记（ADR-509）。

## 8. 侧车 `decision_trace_overlay/v1`（本地 staging，桌面桌面管线异步采集）

用于把 `realtime_decision_sample/v1` 装不下的真实 LLM 臂信息落到本机
`app_data_dir()/decision_trace_overlays.jsonl`（append-only，本地-only，不上传），再由 builder
合并成正行 `decision_trace/v1`；**不是**最终档案行，校验器只校验最终 `decision_trace/v1`。

```json
{
  "schema": "decision_trace_overlay/v1",
  "overlayId": "llm_<turn>_<stateFingerprint>_<seq>_<ts>",
  "ts": 1766540000000,
  "sessionId": "display-epoch-1",
  "turn": 5,
  "stateFingerprint": "fp-b5",
  "identityFingerprint": "id-b5",
  "decisionSeq": 7,
  "source": "advisor_llm_pipeline",
  "sourceClass": "real_interaction",
  "llm": {
    "present": true, "state": "ok", "recommendedActionId": "use_skill:2",
    "recommendedLabel": null, "alternatives": [],
    "profileId": "p1", "model": "mimo-v2", "promptVersion": null, "thinkingLevel": "off",
    "latencyMs": 1500, "inputTokens": null, "outputTokens": null, "estCost": null,
    "fallbackReason": null, "decisionFingerprint": "fp-b5", "nullReason": null
  },
  "meta": {
    "outcome": "ran", "reason": null, "trigger": "auto", "mode": "deep",
    "sufficiency": "sufficient", "fetchMs": 80, "docMs": 2, "ttftMs": 1100, "totalMs": 1500,
    "detail": null, "pointNo": 3
  }
}
```

- **何时写**：`advisorLlmPipeline` 每决策点结论确定时（`[llm-audit] kind=decision` 同一时机）经
  可选依赖 `emitDecisionTrace` → `decisionTraceOverlay.noteLlmTraceEvent` → Tauri
  `decision_trace_append`（异步 fire-and-forget，失败只计数、不阻断主链、不改变建议/延迟）。
- **语义**：`llm.present = outcome==='ran'`（LLM 请求跑完；即使校验拒绝 `recommendedActionId=null`
  也保留 present=true + `fallbackReason="llm_pick_rejected_or_unparseable"`）；`skipped`/`failed`
  ⇒ `present=false` + `nullReason=<reason|outcome>`（如 `mode_local` / `no_profile` / `card_hidden` /
  `state_not_ok` / `decision_superseded` / `stream_error`）。非 LLM 档因此也显式入档。
- **归属/join**：`sessionId` 来自管线显示会话（`display-*`）≠ 实时采样 `sessionId`（`sess_*`），
  合并键以 `(turn, stateFingerprint)` 为主，多候选时取与样本 `tWallUs` 最近 `ts`；`stateFingerprint`
  取 `point.stateFp ?? point.identity.fingerprint`（与样本 `state_fingerprint` 同源）。
- **Tauri 闸**：`decision_trace_append` 校验 JSON 对象 + schema + 整数 `turn` + 非空
  `stateFingerprint` + 行 ≤256KB；失败拒收返回错误（TS 侧吞并计数）。
- **隐私**：本地-only，不写账号/昵称/密钥；导出/上传仍走 §6 脱敏与 ADR-493 opt-in 通道。
