# `decision_trace_analysis/v1` 契约（B 轨 · 批量聚合分析器）

> 实现：`tools/ml/analyze_decision_trace.py`；输入 `decision_trace/v1`（+ 可选 `counterfactual_review/v1`）。
> 依据：ADR-530（B1 pilot 分歧簇/假设候选）、ADR-509（预登记）、L1-019（近似登记）。
> **只生成候选假设，不验证维度、不宣称因果/收益**。

## 1. 用法

```bash
python tools/ml/analyze_decision_trace.py --selftest
python tools/ml/analyze_decision_trace.py \
  --input <decision_trace_v1.jsonl> [--input ...] \
  [--reviews <counterfactual_review_v1.jsonl> ...] \
  --out-dir <dir> [--min-clusters 30] [--min-hypothesis-n 5]
```

输出 `decision_trace_analysis.json`（`schema=decision_trace_analysis/v1`）与 `decision_trace_analysis.md`。
退出码：0 成功；2 参数/路径错误；3 无有效 trace 行（不伪造空批次）。

## 2. 输入 join 规则

- `decision_trace/v1` 行按 `decision_trace_schema.validate_trace_row` 校验；非法行计入 `invalidTraceRows` 并跳过。
- 复盘行（`counterfactual_review/v1`）优先按 `traceId` 精确 join；其次 `(sessionId,turn,stateFingerprint)`；
  再其次唯一 `(turn,stateFingerprint)`；重复键不猜，记 `unmatched_ambiguous_*`；也接受
  `{"traceId": ..., "review": {...}}` 包装。
- `sourceClass` **严格分桶**（`bySourceClass`），S1 `real_interaction` 与 S2
  `retrospective_counterfactual` 不混池；不同 `engineRuleHash` 只报 `mixedEngineRuleHash` 提示，不跨版本宣称可比。

## 3. 分歧与簇口径

- 分歧臂比较仅用 present 且有动作键的臂；动作键 = 原样 `actionId`，缺 `actionId` 时回退
  `label:<规范化标签>`（去 `＋共鸣`/`（明）`/`（暗）` 后缀）；`armKeyKinds` 报 `action_id`/`label_fallback`/`none`。
- 分类：≥2 个可比臂时，全部相同 = `D0_all_agree`；3 臂且三者全不同 = `D2_all_differ`；其余 = `D1_partial_disagree`；
  <2 个可比臂 = `insufficient_arms`。LLM 未采集单列 `llmAbsent`，不算分歧。
- 簇键 = `sourceClass × decisionKind × adviceExposure × teamTag × action_class × skill_role × response_tag × cooldown_tag × energy_next_turn`
  （bucket 维度取自复盘行优先臂；无复盘行时 action_class 由动作键前缀粗分，其余 `unknown`）。
- 高分歧簇 = 簇内 `nDisagree > 0`；不足 `--min-clusters`（默认 30）标 `insufficient_disagreement=true`（不硬凑）。
- 加权口径：trace 可带可选 `samplingWeight`（缺省 1.0）；同时报 `divergenceRate.unweighted` 与 `.weighted`。

## 4. 指标与候选假设

- `regretByArm`：各臂 join 到复盘行的 regret 均值/SD/min/max；`regretByBucket`：按臂 × 维度桶；
- `predicateAssociations`：静态 `EventPredicates` 为 true 的臂 regret 均值相对该臂总体均值差值（描述性，非因果）；
  回放 `replay_events` 标记（`counter_successes`/`status_tick_damage_on_ours` 等 >0）同样关联，注明回合级；
- `worldStability`：top1 翻转率 / effective_worlds / 各臂 regret 方差均值；
- `hypothesisCandidates`（≤10 条）：仅来自 `predicate_regret_association`（`nTrue >= --min-hypothesis-n`）与
  `divergence_cluster`（`n >= --min-hypothesis-n` 且有分歧）；每条带操作化定义、证据计数/差值、
  `approxNPerGroup80Pct`（两独立组 α=0.05/80% power 粗算，仅数量级参考），
  `status` 约定为 `candidate_hypothesis_only_not_validated`；不足 3 条标 `insufficient_hypotheses=true`。

## 5. 隐私与确定性

- 输出只含聚合统计与簇键，不写 `sessionId` / `traceId` / 玩家标识；不写回输入文件；
- 输入 `consent.traceUploadOptin=true` 行数只计数，不做上传；
- 同输入双跑 JSON 逐字节一致（`sort_keys` + selftest 覆盖）。

✅ L1-003 / L1-016 / L1-019 / L1-020；L2-004；ADR-530 / ADR-531 / ADR-509；F12。
