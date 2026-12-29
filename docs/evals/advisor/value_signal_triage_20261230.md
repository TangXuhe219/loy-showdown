# 长期价值信号快速分诊报告（2026-12-30 · 批2）

> 定位：快速分诊（定头/定顺序），不是上线闸。结论只作探针级，不下大结论。
> 机器可读：`docs/evals/advisor/value_signal_triage_20261230.json`。

## 1. 数据源与锚点核对

- **主数据集（锚点）**：`D:\VScodeWorkspace\loy_showdown\.local\teacher_v10_g15000_s20261228\teacher_labels.jsonl`
  - 批次 `teacher-s20261228-g15000` · manifest 记 15000 局 / 251226 样本 ·
    encoder `v10-3159-rust` · engine_rule_hash `8df3d3fce66c8e72` · feature_dim 3159。
  - 本实验按局抽样 stride=10（抽样率 0.1）：
    抽到 1507 局 / 25903 决策行
    （其中全批 >30 回合长局检测到 7 局，全部额外纳入并强制 holdout，
    训练集不含长局）。
  - **锚点不符（关键）**：teacher_label/v3 批无终局胜负字段（producer 只写决策点标签，GameOutcome 被丢弃）。
    已显式降级为「末决策 value_target 代理标签」（两侧末次 value_target 较高方获胜），
    并在次数据集真值上验证代理一致率：side-level 0.895623 (n=594)，
    game-level both-sides 0.949495 (n=198)。
- **次数据集（真值验证）**：`D:\VScodeWorkspace\loy_showdown\.local\style_refresh_v2_v10_plaza\teacher_traj_v1\s20261228\balanced\teacher_labels.jsonl`
  - 批次 `style-teacher-traj-balanced-s20261228-g396-n9578` · 396 局 / 9578 行 ·
    encoder `v10-3159-rust` · engine_rule_hash `8df3d3fce66c8e72`。
  - 真实胜负来自 `cross_play_traj_seed20261228.json` 的 `games[].winner_role`（按 game_id 精确 join）。
  - 局限：仅 396 局 / 12 队配对池；一半 rule 配对仅 my 侧标签。
  - 其中 >30 回合长局 19 局全部强制 holdout（训练集不含长局）。

## 2. 切片定义与降级口径

- **A 长局**：game total turns > 30; action_selection decisions in such games。
- **B 低能量聚能**：action_selection & argmax(policy_target) is use_skill 聚能 & energy_norm<0.5 (energy<5 assuming cap=10)。
  - 降级：特征仅编码 `energy/energy_cap`（无 raw energy / cap）；假设 cap=10，`energy_norm<0.5` 代理能量<5。
  - 动作字段缺失：实际执行动作不存，用 `policy_target` argmax 候选 `skill_name=='聚能'` 代理。
  - fallback：`slice_B_gather_fallback` = 仅聚能（不看能量），供对照。
- **C 牺牲代理**：per game-side: within <=3 turns, a pet with hp_ratio>0.60 at the last action_selection state dies (hp_ratio==0); take that last action_selection state。
  - 每 game-side 取首个 qualifying 事件；hp% 来自 3159 特征槽位解析（active + 9 备份槽复合）。
- 所有缺失/近似均在 JSON `degradations` 中登记（L1-019）。

## 3. 方法

- 小价值头：MLP 3159->64->RELU->1, sigmoid, MSE vs binary label, Adam lr=1e-3, batch=256, epochs=20；输入 `features_observed`（3159 维，复用 v10 重训管线口径）。
- 切分：by game 70/30 (val_ratio=0.30, seed=42); metrics on holdout games only；指标只在 holdout 局上计算。
- 指标：AUC（rank-sum，含 ties）、Brier、ECE10；cluster bootstrap by game, n=1000, seed=20261230。
- 基线：① v10 全量价值头 `D:\VScodeWorkspace\loy_showdown\.local\student_v10_g15000_s20261228\student.pt`（state_dict，sigmoid）；② 常数 0.5。
- 判读阈值：{'signal': 'AUC > 0.60', 'marginal': '0.55 < AUC <= 0.60', 'no_signal': 'AUC <= 0.55'}。

## 4. 逐切片读数

### 4.1 主数据集（15k teacher 批 · 代理标签 · holdout）

| 切片 | n_eval | n_games | pos_rate | 小头 AUC (95% CI) | 小头 Brier/ECE | v10基线 AUC/Brier | 随机0.5 Brier |
|---|---:|---:|---:|---|---|---|---|
| slice_A_long_game | 508 | 7 | 0.500 | 0.542811 [0.210041, 0.863029] | 0.352655 / 0.317193 | 0.656519 / 0.232496 | 0.25 |
| slice_B_low_energy_gather | 523 | 179 | 0.543 | 0.676277 [0.575752, 0.76771] | 0.271573 / 0.214258 | 0.784239 / 0.19257 | 0.25 |
| slice_B_gather_fallback | 557 | 193 | 0.539 | 0.674423 [0.57704, 0.770564] | 0.27187 / 0.213298 | 0.783658 / 0.192467 | 0.25 |
| slice_C_sacrifice_proxy | 729 | 454 | 0.396 | 0.687008 [0.643329, 0.732455] | 0.278151 / 0.22368 | 0.768858 / 0.209396 | 0.25 |

主数据切片总样本（抽样内）：{"A": 508, "B": 1576, "B_fallback": 1695, "C": 2418, "C_death_events": 2418}；
holdout 切分：{"slice_A_long_game": {"n_total_sampled": 508, "n_eval_holdout": 508}, "slice_B_low_energy_gather": {"n_total_sampled": 1576, "n_eval_holdout": 523}, "slice_B_gather_fallback": {"n_total_sampled": 1695, "n_eval_holdout": 557}, "slice_C_sacrifice_proxy": {"n_total_sampled": 2418, "n_eval_holdout": 729}}。

### 4.2 次数据集（style teacher 396 局 · 真值 outcome · holdout）

| 切片 | n_eval | n_games | pos_rate | 小头 AUC (95% CI) | 小头 Brier/ECE | v10基线 AUC/Brier | 随机0.5 Brier |
|---|---:|---:|---:|---|---|---|---|
| slice_A_long_game | 1368 | 19 | 0.460 | 0.88504 [0.716249, 0.975202] | 0.174386 / 0.151329 | 0.928355 / 0.115634 | 0.25 |
| slice_B_low_energy_gather | 270 | 59 | 0.474 | 0.949054 [0.782456, 0.988613] | 0.110107 / 0.091653 | 0.975297 / 0.067951 | 0.25 |
| slice_B_gather_fallback | 440 | 97 | 0.420 | 0.891362 [0.746653, 0.953918] | 0.167744 / 0.135633 | 0.947727 / 0.106511 | 0.25 |
| slice_C_sacrifice_proxy | 151 | 125 | 0.225 | 0.819759 [0.734767, 0.890759] | 0.188704 / 0.175351 | 0.817496 / 0.192249 | 0.25 |

次数据切片总样本：{"A": 1368, "B": 419, "B_fallback": 842, "C": 442, "C_death_events": 442}；
holdout 切分：{"slice_A_long_game": {"n_total_sampled": 1368, "n_eval_holdout": 1368}, "slice_B_low_energy_gather": {"n_total_sampled": 419, "n_eval_holdout": 270}, "slice_B_gather_fallback": {"n_total_sampled": 842, "n_eval_holdout": 440}, "slice_C_sacrifice_proxy": {"n_total_sampled": 442, "n_eval_holdout": 151}}。

## 5. 判读（探针级，不下大结论）

- 主数据集：B/C 判读 = **both B/C >0.60: 值得投训练头（继续验证）**。
- 真值验证集：B/C 判读 = **both B/C >0.60: 值得投训练头（继续验证）**。
- 逐切片标签：`{"primary_v10_teacher_15k_proxy": {"slice_A_long_game": "no_signal", "slice_B_low_energy_gather": "signal", "slice_B_gather_fallback": "signal", "slice_C_sacrifice_proxy": "signal"}, "secondary_v10_style_teacher_true_outcome": {"slice_A_long_game": "signal", "slice_B_low_energy_gather": "signal", "slice_B_gather_fallback": "signal", "slice_C_sacrifice_proxy": "signal"}}`。
- 注意：主数据集标签为代理（value_target 末决策比较）；次数据集为真实胜负但样本小/池窄；
  两者一致才支持「长期价值/牺牲估值」线值得投训练头；不一致时登记为未决/负结果而非下结论。
- 切片未控制回合阶段/剩余命格（v9/v10 特征含命格）；B/C 的高 AUC 可能部分反映「终局状态可预测性」，
  不直接等价于长线规划信号；低样本/低局数切片（见 JSON `low_power`）仅作描述。

## 6. 缺口与未验项

- 真实终局胜负在 15k 锚点批上未验证（字段不存在，代理口径已登记）。
- 切片 B 能量绝对阈值 <5 依赖 cap=10 假设，未在源数据验证能量上限分布。
- 切片 C hp%>60 阵亡事件基于 3159 特征槽位解析（无原始 BattleState 复核）；每 game-side 取首个 qualifying 事件。
- 小价值头为单 seed 单次 holdout 小实验（探针级），未做多 seed / 超参敏感性。

## 7. 降级登记

- `teacher_batch_no_final_outcome`：15k v10 teacher_label/v3 无 outcome；用末决策 value_target 两侧比较代理胜负（在 396 局真值集上验证一致率见 proxy_label_validation_on_true_outcome_dataset）。
- `energy_cap_not_encoded`：v10 特征只编码 energy/energy_cap；能量<5 代理为 energy_norm<0.5（假设 cap=10）；同时给 gather-only fallback 读数。
- `actual_action_absent_use_policy_target_argmax`：teacher 批不存实际执行动作；切片 B 的聚能动作 = policy_target argmax 候选 skill_name=='聚能'。
- `decision_kind_inferred_from_candidates`：teacher_label/v3 无 decision_kind；候选全为 switch_pet 推断 forced_switch，否则 action_selection。
- `teacher_total_turns_proxy`：15k 批无 outcome.total_turns：total_turns 代理 = max(captured turn_no)（capture 回合完成态口径，与 probe CSV total_turns 对齐）；切片 A 以 >30 判定。
- `teacher_long_games_rare_oversampled_holdout`：15k 批中 >30 回合长局仅 7 局（0.047%）；本实验按 stride 抽样外额外纳入全部 7 长局并强制划入 holdout（训练集不含长局），切片 A 的 n=7 局 / CI 宽，仅作描述性读数。
- `style_dataset_small_and_narrow_pool`：真值验证集仅 396 局（12 队 meta pool 配对），且一半 rule 配对仅 my 侧标签；结论只作机制验证，不外推大池。
- `style_long_games_forced_holdout`：style 真值集 >30 回合长局全部强制划入 holdout（避免 holdout 随机切分只剩 5 局长局）；训练集不含长局。
- `baseline_leakage_on_primary_slices`：v10 全量价值头训练于同一 15k 批（其 train/val 切分不可在此复现），主数据集切片上其读数可能含同批拟合效应；次数据集为独立局/独立池。
