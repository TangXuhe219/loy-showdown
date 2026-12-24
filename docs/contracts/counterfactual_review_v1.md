# `counterfactual_review/v1` 契约（反事实复盘尺子 · B 轨 B0.5 首批 + 回放事件流谓词第二批）

> 依据：ADR-530（B 轨 B0.5 尺子扩维）、ADR-531（observed 口径：隐藏真值不变 + 公开先验允许）、
> ADR-509（预登记 / semantic dry-run）。实现：`core/battle-ai/src/counterfactual_review.rs`。

## 1. 定位

- **不用标量 regret 说「为什么」**：在标量 regret 之外按可机械桶拆分 regret 向量，并给跨世界
  稳定性（方差 / top1 翻转率 / 臂 pick 的跨世界 regret 方差 = 信息价值）。
- **输入**：同决策点的动作 Q 表（oracle 代理或 observed 信念世界估值；由调用方给出，本模块
  不读隐藏真值、不做 IO）+ 各臂 pick（human / local / llm）+ 可选每世界动作 Q 表。
- **非真值**：动作 Q 来自 oracle 代理（2×500 或 observed 世界期望）；oracle 不是绝对真值；
  人类/模型/LLM 选择都不是金标；LLM 理由不进指标。

## 2. 输出结构（`CounterfactualReviewOut`）

| 字段 | 说明 |
|---|---|
| `schema` | 固定 `"counterfactual_review/v1"` |
| `arm_reviews[arm]` | `pick`、`valid`、`regret = best_q − q(pick)`、`bucket`（见 §3）；pick 缺失/不在动作表 ⇒ `valid=false, regret=null` |
| `by_dimension[dim][bucket]` | `{n, sum_regret, mean_regret}`；跨臂 pooled（单决策点 n ≤ 臂数） |
| `world_stability` | 可选；见 §4（无 worlds 输入时 `null`） |
| `replay_events` | 可选；见 §5b（提供回合事件批时出现，未提供省略 JSON 键） |
| `degradations` | 显式近似/缺口（L1-019）：未提供事件批时含 `event_predicates:damage_source_replay_pending`；提供后替换为 `replay_events:turn_batch_all_sides`（归属歧义另加 `replay_events:side_attribution_by_spec_id_ambiguous`）；恒有 `event_predicates:static_engine_derived`、`energy_next_turn:static_base_cost_approx`、`response_tag:counter_type_tag_proxy`；动作空表/臂 pick 不在 Q 表另有码 |

## 3. 维度与桶（固定闭集；变更即 bump schema）

| 维度 | 桶 | 判定（纯静态，引擎单源 legal_actions / runtime_skills_for_side） |
|---|---|---|
| `decision_kind` | `action_selection` / `forced_switch` | `pending_choice(state)` 命中本侧 ⇒ forced_switch |
| `action_class` | `skill` / `switch` / `resonance_only` / `wait` / `unknown` | 按 `action_id` 前缀/单点词法（`use_skill:` / `switch_pet:` / `resonance_only` / `wait`） |
| `skill_role` | `attack` / `charge` / `defense_status` / `switch` / `resonance` / `wait` / `other` / `unknown` | 技能：`is_charge_skill` ⇒ charge；`category` defense/status ⇒ defense_status；physical/magical ⇒ attack；非技能按动作类别 |
| `response_tag` | `counter_capable` / `none` / `unknown` | `BattleSkillSpec.counter_type` 非空且非 none/无 ⇒ counter_capable（**代理**：尚非「实际应对触发」，另批接事件谓词） |
| `cooldown_tag` | `self_cooldown` / `no_self_cooldown` / `unknown` | `BattleSkillSpec.self_cooldown > 0` |
| `energy_next_turn` | `sufficient` / `shortfall` / `unknown` | 当前能量 − 技能基础能耗 ≥ 当前在场技能最小正能耗（无正能耗技能阈值 1）；**近似**：未用有效能耗（特性/印记/天气）、未计回能/共鸣 |

`in_legal`：动作是否命中当前 `legal_actions`（false ⇒ 仅按 action_id 前缀归类，技能细节 `unknown`）。

## 4. 跨世界稳定性（`WorldStabilityOut`）

- 输入：`worlds: &[BTreeMap<action_id, q>]`、可选 `weights`（缺省等权；非法权重回退等权并可用）。
- 输出：
  - `actions[action_id] = {mean_q, variance_q, min_q, max_q, present_worlds}`（加权 Welford，仅统计该动作出现世界）；
  - `modal_top1` 与 `top1_flip_rate`（各世界 top1 与模态 top1 不一致比例；同分按 action_id 字典序确定性 tie-break）；
  - `arm_regret[arm] = {pick, mean_regret, variance_regret, present_worlds}`：各世界 `best_q_w − q_w(pick)` 的加权均值/方差 ⇒ **方差大 = 该决策点信息价值高**；
  - `effective_worlds = 1 / Σ w_norm²`（权重全 0/空时 null）。

## 5. 事件谓词 `EventPredicates`（引擎静态可判首批）

`event_predicates(state, side, action_id) -> Option<EventPredicates>`（非法动作/缺侧返回 `None`，不猜）；
`review_decision` 将其挂到每个合法臂 pick 的 `arm_reviews[arm].predicates`。

| 字段 | 判定（引擎单源） |
|---|---|
| `energy_after_action` | 当前能量 − 技能基础能耗（非技能 0）；**近似**：未用有效能耗 |
| `energy_sufficient_next_turn` | `energy_after_action ≥` 在场技能最小正能耗（无正能耗技能阈值 1） |
| `switch_in_disadvantage` | 仅换人动作：目标属性对对方在场技能属性的最大克制倍率 > 1.0（`damage_core` 全量克制表）；无法解析/非换人 = `null` |
| `ko_available_now` | 当前能量下存在可立即击杀对方在场精灵的技能（伤害 = `StateEncoder::kill_race_snapshot` 的伤害比 × 2 × 对方 max_hp，与 K 段/击杀启发式同源；只算前 4 个运行时技能） |
| `ko_window_missed` | `ko_available_now && 所选动作伤害 < 对方当前 HP`（非攻击动作伤害按 0） |
| `low_progress_stall_risk` | 非攻击动作 且 无立即击杀机会 且 对方存在正伤害威胁（`enemy_per_skill_damage_ratio` 有 >0）——**操作化启发式** |

已知边界：以上为决策时刻的静态/引擎推算，**不包含**动作结算后事件（伤害来源归因：直接/印记/强化/天气、
实际应对触发、回合后冷却/能量变化等）——需回放事件流另批补齐（`degradations` 显式标
`event_predicates:damage_source_replay_pending`）；`kill_race_snapshot` 使用完整引擎态计算（离线评估器
侧，允许；不进入 observed 学生/教师输入）。

## 5b. 回放事件流谓词 `ReplayEventPredicates`（B0.5 第二批）

`replay_event_predicates(state, side, events: &[BattleEvent]) -> ReplayEventPredicates`；`review_decision_with_replay(...)`
可传入决策点对应回合的引擎事件批，结果挂 `CounterfactualReviewOut.replay_events`（`review_decision` 不带事件批时省略）。

- **输入与边界**：事件批为**回合级**（回放/引擎结算 `BattleEvent`，包含双方动作）；不是单臂因果归因，不声称
  「某臂动作单独导致」。侧归属按 `BattleState` 两侧宠物 `spec.id` 集合近似；同一 id 同时出现在两侧或不在任一侧
  ⇒ 不计入 dealt/taken（总量仍记），并置 `attribution_ambiguous=true`、`degradations` 加
  `replay_events:side_attribution_by_spec_id_ambiguous`；提供事件批时 `degradations` 不再含
  `event_predicates:damage_source_replay_pending`，改含 `replay_events:turn_batch_all_sides`。
- **字段**：
  - 伤害来源：`direct_skill_damage`（`Damage.skill_id != "counter"`）、`direct_skill_damage_dealt/taken`（按攻击方侧归属）、
    `counter_damage`（`Damage.skill_id == "counter"`）、`status_tick_damage` 及 `_on_ours/_on_opponent`（`StatusTick`）；
    `damage_source_counts` = `{direct_skill, counter, status_tick}` 计数。
  - 实际应对：`counter_successes`（`Damage/SkillUsed.is_counter_success` 次数）、`countered_skill_categories`（被应对技能类别计数）。
  - 回合内状态/事件标记：`status_applied`、`status_cleared`、`weather_changed`、`mark_applied`、`mark_consumed`、
    `stat_stage_changes`、`trait_triggers`、`resonance_triggers`、`switches`、`faints`、`revives`、`skill_uses`、`events_total`。
- **不伪造**：印记/天气/特性/应对等无数值伤害的事件只记次数；不把事件标记折算成伤害量。

## 6. 本批不包含（显式登记，下一批）

- 批量聚合器 / CLI / trace 读取（`counterfactual_review` bin）在后续批接入 `decision_trace/v1`；
- 单臂因果事件流归因（当前 `replay_events` 是回合级摘要；若后续需要按臂拆分需回放驱动按动作时间片/施放者归属）。

## 7. 版本与合规

- 纯函数、无 IO、无网络、确定性；同输入逐字节一致（单测覆盖）；
- ✅ L1-003 / L1-016 / L1-018 / L1-019 / L1-020；L2-004；ADR-530 / ADR-531；F12。
