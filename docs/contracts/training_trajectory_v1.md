# `training_trajectory/v1` 统一轨迹格式契约（2026-12-30 · 批2）

> 状态：v1 草案（实验线；长期价值信号快速分诊基础设施）。
> 实现：`tools/ml/build_trajectory_v1.py`（`--selftest` 必须通过）。
> 关联：`docs/data/teacher_label_schema_v1.md`（决策点标签）、`docs/contracts/decision_trace_v1.md`、
> ADR-117 / ADR-137 / ADR-298（v9 命格）/ ADR-578（v10 3159 维）。
> 红线：L1-018（规则/特征真源在引擎与既有权重管线）、L1-019（缺失显式 null + degradation，禁止伪造）、
> L1-020（视觉零权级）。

## 1. 定位

把不同来源的对局决策数据统一为**每局一行 JSONL**（`training_trajectory/v1`），
供价值头/长期回报实验、切片评估与数据血缘审计消费。轨迹只存**结构与引用**
（指纹 / 源行引用 / 动作 / 结果），不复制大特征向量；大特征向量保留在源文件按
`feature_ref` 回查。大产物（轨迹 JSONL、模型权重）一律落 `.local/`，不进 `docs/`。

- 一行 = 一局（`game_id` 唯一）。
- `decisions[]` 按 `(turn, decision 顺序)` 记录每个决策点；同一局双边视角各成一条决策记录
  （`side` 0/1），不是一行=一个决策点。
- **禁止伪造/近似回填**：源数据缺字段时字段填 `null`，并在该行 `degradations[]` 追加原因码；
  近似/推断口径（例如由候选动作推断 `decision_kind`）同样必须以原因码登记。

## 2. 顶层字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | string | 是 | 固定 `"training_trajectory/v1"` |
| `game_id` | string | 是 | 源对局 id（teacher：`<batch>/game_XXXXXX`；real：`game_uid` 字符串） |
| `source_class` | enum | 是 | `real_interaction` / `synthetic_selfplay`（对应语义：真实双视角语料 / teacher 自对弈标签批） |
| `engine_rule_hash` | string/null | 是 | 引擎规则指纹；缺失 null（不伪造） |
| `rule_anchor` | object | 是 | 版本锚：`engine_rule_hash` / `rule_table_hash` / `engine_git_sha` / `encoder_version` / `feature_dim`，缺失字段各自 null/int |
| `teams` | object | 是 | `{"side0": list|null, "side1": list|null}`；元素为团队标识对象（real 源为 `{conf_id, form_conf}` 列表；缺失 null） |
| `outcome` | object | 是 | 终局结果（见 §3）；teacher 批无终局胜负时全字段 null/unknown + degradation |
| `decisions` | array | 是 | 决策点数组（见 §4）；无决策则空数组 |
| `degradations` | list\<string\> | 是 | 本局缺失/近似/推断原因码（去重、稳定排序）；空表示无登记缺口（不表示全字段有值，仍以字段 null 为准） |

## 3. `outcome`

```json
{
  "winner_side": 0 | 1 | null,
  "result": "win" | "loss" | "timeout" | "unknown",
  "side1_result": "win" | "loss" | "timeout" | "unknown",
  "end_reason": "string|null",
  "total_turns": 12 | null
}
```

- `result` 固定为 **side0（my/a）视角**结果；`side1_result` 为 side1 视角；二者互为胜负/双 unknown 等。
- `winner_side`：0/1；无法判定 null。
- `total_turns`：协议/源记录总回合数；无法获得 null（不猜）。
- 结算码映射（`decision_dual_v2.jsonl`，与 `tools/ml/build_belief_imitation_samples.py` 同源）：
  胜码 `{2,10,18,34,66}` → `win`；负码 `{4,12,68}` → `loss`；
  `result_name` 含 `TIMEOUT`/`TIME_OUT`/`DRAW` → `timeout`；其余 → `unknown`（不猜）。

## 4. `decisions[]` 元素

| 字段 | 类型 | 说明 |
|---|---|---|
| `turn` | int/null | 回合号（源字段口径；teacher=`turn_no`，real=`round`） |
| `side` | 0 \| 1 \| null | 行动方侧别（teacher=`root_side_idx`；real：a→0、b→1） |
| `decision_kind` | enum/null | `action_selection` / `forced_switch` / null（不知不猜） |
| `state_fingerprint` | string/null | 局面指纹（teacher 源有 `state_fingerprint`；real 语料无 → null + degradation） |
| `feature_ref` | object/null | 特征/状态行引用：teacher=`{kind:"teacher_label_row", sample_id, features_field, encoder_version, feature_dim}`；real=`{kind:"source_row", source, line, round}`；无则 null |
| `legal_action_count` | int/null | 源提供的合法/候选动作数（teacher=`len(candidates)`；real 无合法动作全集 → null + degradation） |
| `actual_action_id` | string/null | 实际执行动作稳定 id（real 源：`skill:<skill_id>` / `switch:<to_cluster>`，主动作取首个 `counts_as_turn_action=true`，否则首个；teacher 批不存实际执行动作 → null + degradation） |
| `actual_action_ids` | list\<string\>\|null | 源同决策记录到多个同时动作时的完整 canonical id 列表（real 多动作轮次）；否则 null |
| `behavior_source` | enum/null | `teacher` / `human` / `rule` / null；teacher 标签批=`teacher`，真实双视角语料=`human` |
| `final_return` | float/null | 相对该决策 `side` 的终局 return：`win=1.0`、`loss=0.0`、`timeout=0.5`、`unknown` 或结果缺失=`null`（L1-019 不猜；如 teacher 批无 outcome → null） |

### 决策点覆盖约定

- **teacher_label/v3 源**：每行一条决策记录。`decision_kind` 契约字段源中不存在，转换器按候选动作集推断：
  全部 `candidates[].kind == "switch_pet"` → `forced_switch`，否则 `action_selection`，并登记
  `decision_kind_inferred_from_candidates`。标准 teacher 批（`--teacher-label` capture-at-turn-completion）
  仅捕获回合完成态 action_selection 决策点，forced_switch 不入批（见 §6 缺口）。
- **真实双视角语料源**：每轮（round）对 a/b 两侧各产出一条 `action_selection` 决策记录；
  若该轮 `forced_a/forced_b` 非空，另追加 `forced_switch` 决策记录（同 `turn`/`side`）。
  `swift_a/swift_b` 为自动触发动作，不是 `action_selection`/`forced_switch` 决策点，不写入 `decisions[]`。

## 5. 源映射与缺口登记（L1-019）

### 5.1 teacher 源（`--source teacher`）

| 源字段/事实 | 轨迹字段 | 缺口/近似码 |
|---|---|---|
| `game_id`, `turn_no`, `root_side_idx`, `state_fingerprint`, `candidates`, `features_observed`/`features` | 对应字段 | — |
| 无 `decision_kind` | 推断 `action_selection`/`forced_switch` | `decision_kind_inferred_from_candidates` |
| 无 team 标识 | `teams.side0/side1 = null` | `team_identifiers_absent_in_teacher_labels` |
| 无终局胜负/return（producer 丢弃 `GameOutcome`；`value_target` 是 teacher 根值估计，不是终局胜负） | `outcome` unknown/null，`final_return=null` | `final_outcome_absent_in_teacher_labels` |
| 无实际执行动作（只有 teacher `policy_target`/`top_k`） | `actual_action_id=null` | `actual_executed_action_absent_in_teacher_labels` |

标准 teacher 批（`capture_stride` 采回合完成态）另有：`forced_switch` 决策点未入批
（非字段缺失，属采集管线口径；需要 forced_switch 时用 decision_trace/真实语料或另采）。

### 5.2 real 源（`--source real`，`decision_dual_v2.jsonl`）

| 源字段/事实 | 轨迹字段 | 缺口/近似码 |
|---|---|---|
| `game_uid`, `round`, `labels_a/b`, `forced_a/b`, `outcome_a/b`, `state.side_a/b.team` | 对应字段 | — |
| 无引擎版本锚 | `engine_rule_hash=null`、rule_anchor 各 null | `engine_rule_hash_absent_in_real_corpus` |
| 无 `state_fingerprint` | null，仅 `feature_ref` 指源行 | `state_fingerprint_absent_in_real_corpus` |
| 无合法动作全集 | `legal_action_count=null` | `legal_actions_absent_in_real_corpus` |
| 无 3159 特征向量（只有结构/312 特征另行派生） | 不存向量；`feature_ref=source_row` | `feature_vector_absent_in_real_corpus` |
| 一轮多动作（`labels_a/b` >1） | 主动作取首个 `counts_as_turn_action=true`，全列表入 `actual_action_ids` | `multiple_actions_per_round_primary_taken` |
| 某侧无动作标签 | `actual_action_id=null` | `action_label_absent_for_side` |
| 结算码无明确胜负/平局 | `outcome.result=unknown`、`final_return=null`（`winner_side_unresolved` 若无法定胜负） | `outcome_result_unknown_for_at_least_one_side` / `winner_side_unresolved` |
| 某一侧 team 列表缺失 | `teams.sideN=null` | `team_side0_absent` / `team_side1_absent` |

## 6. 验证

- 转换器自测（强制）：`python -I tools/ml/build_trajectory_v1.py --selftest`
  - 覆盖 teacher 源（含 forced_switch 推断、缺失 outcome/team/action 的 null + degradation）
    与 real 源（胜/负结算映射、forced_switch 独立记录、多动作列表、版本锚缺失）。
  - 纯标准库、无 numpy、无 subprocess；`-I` 隔离可跑。
- 实批转换输出（`.local/trajectory_v1/`，不进库）：
  - `teacher_v10_g15000.jsonl`（15,000 局；见交付说明统计）
  - `real_dual_v2.jsonl`（744 局；41,770 决策条：29,992 action_selection + 11,778 forced_switch）

## 7. 版本与兼容

- `schema` 字段为版本键；任何破坏性字段语义变更必须升至 `training_trajectory/v2`。
- 新增源类型沿用 v1 字段，缺字段 null + degradation 码登记（码表在转换器常量中可审计）。
- 消费侧必须按 `source_class` 分池，禁止 real/synthetic 混池训练（映射 `feature_catalog/v1` §1.4）。

---

**合规声明**：✅ 符合 L1-016 / L1-018 / L1-019 / L1-020，L2-010（跨源同名同义契约）；目标层 = 数据/脚本契约。
