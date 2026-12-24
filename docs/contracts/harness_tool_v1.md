# `harness_tools/v1` 契约（observed 工具层 · A/B 轨共用）

> 依据：ADR-530（AI 双轨路线 A 轨离线 LLM harness 教师 / B 轨反事实复盘）、ADR-531（observed 口径：
> 隐藏真值不变 + 公开先验允许 / 双验收）。实现：`core/battle-ai/src/observed_tool_layer.rs`。

## 1. 定位

- **单一实现**：A 轨离线教师与 B 轨离线反事实复盘共用同一套 observed 只读工具，禁止各端自建
  第二套模拟/信念/规则查询（L1-016 / L1-018）。
- **observed-consistent（ADR-531）**：
  - 对当前局隐藏真值不敏感（同公开观测、不同隐藏配置 ⇒ 工具输出逐值一致）；
  - 允许并消费公开先验 `prior(o)`（阵容构成 / 常见培养 / 配招 / 剧本先验；只作分布/摘要，
    不点断言；观测收窄先验；先验版本锚 `prior_version`）。
- **oracle 隔离**：本工具层不提供全知 oracle Q / 隐藏配置 / 2×500 oracle；评估侧 oracle 只由
  独立评估器使用，不进教师工具输出。
- **纯逻辑**：无 IO / 网络 / 平台依赖（L2-004 / F12）；同输入同 seed 逐值一致。

## 2. 工具清单（`harness_tools/v1`）

| 工具 | 实现函数 | 输出 schema | 说明 |
|---|---|---|---|
| `state_projection` | `build_state_projection(state, side, snapshot, prior)` | `observed_state_projection/v1` | observed 状态投影：己方公开态（`OwnSideView`）+ 脱敏信念快照 + 合法动作 + 公开先验摘要（`PriorSummary`）；不含敌方隐藏字段/视觉 |
| `legal_actions` | `build_legal_actions(state, side)` | `LegalAction[]`（`deep_advisor::legal_actions`） | 引擎 `LegalActionGenerator` 全量合法集（不裁剪）；只对己方 |
| `belief_worlds` | `belief_worlds_out(snapshot, seed, domain, prior, k)` | `harness_belief_worlds/v1` | K 个 observed-consistent 世界摘要：权重 / 假设 / 槽位物种·技能·性格·特性·面板·来源 / `effective_worlds` / `fallback_reason` / `prior_version` / `lineup_hypotheses` |
| `engine_simulate` / `evaluation` | `evaluate_actions_out(state, side, snapshot, seed, domain, prior, iterations, rollout_turns, k)` / `evaluate_actions_out_with_resume(..., resume_actions)` | `harness_action_eval/v1` | 复用 `run_belief_worlds_search` 的信念世界内根层动作估值（Q / visits / 世界间方差 / 世界数 / 降级码）；`forced_switch` 决策点由桥传 `resume_actions` 以对齐 `advisor_eval` 口径；**不是**全知 oracle；预算由调用参数显式指定 |
| `rule_codex` | `rule_codex_facts()` / `rule_codex_lookup(kind, name)` | JSON | 引擎单源 `rule_export` 事实 + materials 技能/特性/名词文本；未命中返回 None（不猜）；LLM 不自行做战斗算术 |

## 3. 脱敏与隐藏不变性（关键实现）

- **快照脱敏 `observed_consistent_snapshot`**：引擎态 `belief_snapshot/v1` 的
  `identity.epoch` / `identity.state_fingerprint` 来自完整 `BattleState`（含未揭示敌方的物种等
  隐藏字段），直接暴露会破坏隐藏真值不变性。工具层所有输入快照先经该函数：
  清空引擎态指纹 → 以 observed 内容重算身份 hash 与 `snapshot_hash`（`hash_is_valid()` 保持 true）；
  可见字段（HP/能量/已揭示）变化仍会改变 hash。
- **先验**：`PriorSummary` 只输出公开统计（`schema_version` / `segment` / `source` / 模板 top20 /
  共鸣分布 / 样本量）；`belief_worlds` / `evaluate_actions` 通过 `prior` 消费（`prior_version` 可见）；
  无 prior 时显式 `prior_missing` 注释与 `legal_uniform`/哨兵回退码。
- **测试（`observed_tool_layer` 单测）**：
  - `tool_layer_is_hidden_truth_invariant`：同 observed、不同敌方隐藏物种/技能 ⇒
    `state_projection` / `belief_worlds` / `evaluate_actions` 序列化逐字节一致；
  - `tool_layer_is_prior_sensitive`：同 observed、不同公开先验 ⇒ 世界采样/先验摘要改变；
  - `tool_layer_legal_actions_non_empty_and_rule_codex_works`：合法集非空、无先验显式标注、
    未知查询返回 None。

## 4. 已知边界（L1-019）

- `evaluate_actions_out` / `evaluate_actions_out_with_resume` 复用既有 `run_belief_worlds_search`
  （其 materialize/观测口径由 `world_sampler`/`world_search` 单点负责；工具层负责快照脱敏与先验传入）；
  `llm_harness_bridge` 对 `forced_switch` 决策点传入重放 `resume_actions`，普通决策 `None`；
  回退单世界显式返回 `fallback_reason`；迭代/rollout 预算由调用方显式给出，不内置「最优」预算；
- `belief_worlds_out` 返回采样世界的假设配置（来自公开先验+观测采样），**不是**隐藏真值；
  基于其上的模拟/评估均只读、不写回状态；
- `rule_codex_facts` 为静态规则材料；数值计算仍须引擎/评估器完成，不允许 LLM 自算；
- 离线 runner / JSONL 工具桥 / 轨迹导出：A0 第二批接入 `core/self-play/src/bin/llm_harness_bridge.rs`
  + `tools/llm_harness/runner.py`（`harness_trajectory/v1`；`--mock` 可离线验证链路，真实 LLM
  调用走显式 BYOK 端点）；本文件 `harness_tools/v1` 库契约不变。

## 5. 版本与合规

- schema 变更即 bump `harness_tools/v1`；向后兼容优先（新增字段可选）；破坏性变更走 ADR；
- ✅ L1-003 / L1-016 / L1-018 / L1-019 / L1-020；L2-004；ADR-530 / ADR-531；F8 / F12。

## 6. JSONL 工具桥协议（`llm_harness_bridge`，A0 第二批）

- 启动：`llm_harness_bridge --bundle <advisor_frozen/v1.json> --db <seed.sqlite> [--prior <prior_bundle.json>]`。
  桥重放源对局只为请求的 `decision_id` 还原公开观测（`ObservedVisibility` / `EnemyModel`），
  不把 `source_games` / 隐藏配置打印到输出；不读取 oracle（bundle 不含 oracle）。
- stdin 一行一个请求 → stdout 一行一个响应（逐行 flush）：
  - `{"id":1,"tool":"ping"}` → schema / 工具白名单 / `prior_version` / `engine_source_hash`；
  - `{"id":2,"tool":"state_projection","decision_id":"d0001"}`；
  - `{"id":3,"tool":"legal_actions","decision_id":"d0001"}`；
  - `{"id":4,"tool":"belief_worlds","decision_id":"d0001","k":3,"seed":42}`；
  - `{"id":5,"tool":"evaluate_actions","decision_id":"d0001","iterations":100,"rollout_turns":20,"k":1,"seed":42}`
    （`engine_simulate` / `evaluation` 为同义别名，均返回 `harness_action_eval/v1`）；
  - `{"id":6,"tool":"rule_codex","kind":"skill","name":"..."}`（无 `name` 返回全量 facts）；
  - `{"id":7,"tool":"shutdown"}`。
- 响应：`{"id":...,"ok":true,"tool":"...","result":...}` 或
  `{"id":...,"ok":false,"tool":"...","error":"..."}`；未知工具显式报错（白名单外不存在）。
- 轨迹 `harness_trajectory/v1`（`runner.py` 输出 JSONL）：decision_id / state_projection 哈希 /
  legal_actions / tool_calls（name/args/result 哈希/延迟）/ prior_version / model / prompt_version /
  temperature / thinking / raw_responses / parsed / tokens / cost / latency / errors / mock。

## 7. 整局 live 协议（`llm_harness_game` + `game_worker.py`，A1 P-G2）

- Rust 宿主 `llm_harness_game` 按 `PoolConfig` 的 `teams`/`bench_teams` 轮转队伍，
  `--arm llm_harness|mcts_100` 两臂共用同队伍对/派生 seed/阵亡暂停引擎；harness 侧 0
  每个决策（action_selection / forced_switch，含技能脱离补位）走 `SelfPlayAgent::Harness`。
- 每局一个 `llm_harness_agent` 拉起一个 `game_worker.py`（heredoc-free JSONL stdio）：
  - Rust → worker：`{"type":"decision","decision_id":...,"decision_kind":...,"turn":...,"side":...,
    "base_seed":...,"legal_actions":[...],"has_resume":bool}`；
  - worker → Rust：`{"type":"tool","id":N,"tool":"state_projection|legal_actions|belief_worlds|
    evaluate_actions|rule_codex","args":{...}}`；Rust 回 `{"type":"tool_result","id":N,"ok":true,
    "result":...}`（与 §6 同一请求语义，但作用于**当前 live 状态**）；
  - worker → Rust：`{"type":"choose","action_id":"..."}`；Rust 只接受引擎合法动作，否则报错
    （runner 隔离为 `engine_error`，不得静默换首选）。
- 观测口径仍为 `harness_tools/v1`：快照由 `BeliefObservationTracker(ProtocolRoster)` 公开观测
  构建，只有 `state_projection` 白名单字段；不暴露隐藏配置/oracle。BYOK key 仅从环境变量读，
  不落日志/轨迹；每局轨迹为 `harness_trajectory/v1` 兼容 JSONL。
