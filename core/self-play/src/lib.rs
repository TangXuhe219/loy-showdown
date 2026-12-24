//! 自对弈训练数据生成器（ADR-058 P0）。
//!
//! 无头自对弈 N 局 → 逐回合双视角 312 维特征（`battle_core::state_encoder::StateEncoder`）
//! → 流式 CSV + run manifest，供 `tools/ml/train_value_net.py` 训练价值网络。
//!
//! ## 形态下限（A 类，对齐 Flutter 参考端 `lib/application/self_play/`）
//! - N 局主循环 + 队伍来源标签（plaza/random/user/ranked，比例 70/20/10/0，池空降级 random）
//! - 逐回合双视角样本（数据增强）+ 标签延迟回填（胜 1.0 / 负 0.0 / 超时 0.5±HP差×0.4）
//! - 流式 CSV（逐局落盘，内存恒定）+ 引擎异常局整局丢弃 + 单局异常隔离
//! - 200 回合截断（`BattleEngine::MAX_TURNS`）+ 来源组合胜率统计
//!
//! ## 高于下限的增强（ADR-058 AD-2）
//! - 线程并行（分片）+ 每局独立确定性 RNG（`mix(seed, game_index)`）
//!   ⇒ 同 seed + 同 threads 整批产物逐字节可复现
//! - run manifest：engine rev / 编码器版本戳 / DB hash（模型过期机器可判）
//!
//! ## 数据契约（ADR-058 AD-3，冻结）
//! CSV 表头：`game_index,turn,side_idx,winner_idx,end_reason,label,chosen_skill,f0..f311`
//! 标签语义：胜 1.0 / 负 0.0 / 超时（max_turns）0.5±HP差×0.4 / 异常局丢弃不入表。

#[cfg(feature = "sqlite")]
pub mod calibration;
/// 对手池基准（RM-AI-007）：池配置 → 无头对局 → 胜率矩阵 / 分档位预算 / 复现性自检。
#[cfg(feature = "sqlite")]
pub mod ai_bench;
/// 军师强度评估基准（ADR-486 Batch A）：冻结决策点集 + 版本化 oracle + L1 基线。
#[cfg(feature = "sqlite")]
pub mod advisor_eval;
/// 信念快照覆盖基线（ADR-487 Batch A · 只读观测）：belief_snapshot/v1 在冻结集上的覆盖报告。
#[cfg(feature = "sqlite")]
pub mod belief_eval;
/// 决策样本信念摘要管线（ADR-487 Batch D · D5）：逐视角语料 enrich + 冻结集自对弈样本导出。
#[cfg(feature = "sqlite")]
pub mod belief_samples;
/// 校准臂（ADR-486 Batch B）：种子态 MCTS + 根节点基线「局势分」记录。
pub mod calib_agent;
/// 格子估值训练标签采样（ADR-175 P2-B）：中局局面 × 双侧动作对 → MC 回报标签。
pub mod cell_harvest;
pub mod convert;
pub mod db;
/// 隐藏信息对抗池（ADR-486 Batch B）：隐藏世界采样 + 单/多 world 矩阵 + 校准报告。
#[cfg(feature = "sqlite")]
pub mod hidden_pool;
/// 人类行为克隆臂 v1（ADR-486 Batch B · 仅内部评测）：频率型行为先验。
pub mod human_clone;
/// 引擎事件 → GamescriptEvent 折叠器（ADR-466 S3 批3 · 预设AI执行器事件源）。
pub mod gamescript_event_adapter;
pub mod intent_bridge;
/// 引擎夹具（ADR-138 P1）：模板执行器 vs 规则 AI 真实引擎对局 → 动作桶批次。
pub mod intent_engine_fixture;
pub mod kill_graph;
/// 整局 LLM harness 代理（A1 P-G2 可行性；Rust ↔ Python JSONL）。
pub mod llm_harness_agent;
pub mod manifest;
pub mod matchup;
/// 纳什保真度探针（ADR-087 度量①：双评估器支付矩阵 vs 长rollout真值）。
pub mod nash_eval;
/// 观测可见性 → `encode_observed` 曝光快照（非 sqlite 门控单点；ADR-505 复用）。
pub mod observed_reveals;
pub mod recorder;
/// 逐帧精确回放闸（RM 线 1a）：生成侧轨迹记录 + 重放 + 帧比对报告。
pub mod replay_gate;
pub mod runner;
pub mod sampler;
/// 风格策略（激进/保守/均衡）消费局面画像分项（ADR-505 下一步实验件）。
pub mod style_policy;
/// 风格 student 纯策略 agent + 同候选均匀 policy 对照（ADR-505 行为闸实验件）。
pub mod student_policy;
#[cfg(feature = "sqlite")]
pub mod stress;
#[cfg(feature = "sqlite")]
pub mod suggest;
/// Teacher 标签管线 P1（ADR-117）：决策点采样 + teacher 求解批跑 → schema v1 标签。
pub mod teacher_label;
/// 隐藏信息对抗池的世界采样（ADR-486 Batch B · 仅评估层）。
#[cfg(feature = "sqlite")]
pub mod world_sampler;
