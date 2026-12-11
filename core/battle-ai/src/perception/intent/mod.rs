//! 对手意图信念层（ADR-138 P0 骨架）——POMDP 剧本假设台账 + R 闸开放集判据。
//!
//! 契约真相源：规划稿 v1.5 §1.1（阶段原语）/ §1.3（似然）/ §2.4（R 闸）/ §2.5（分桶）。
//! 本模块为 P0 骨架（纯 Rust、无消费方）：
//! - [bucket]：动作桶 A1~A10 + 内嵌技能映射表（生成物禁手改）；
//! - [primitive]：阶段原语 Φ1~Φ10 + 七类模板默认序列（T2 a/b）；
//! - [belief]：两层信念与批次贝叶斯更新（N-8 更新前权重）；
//! - [ledger]：事件台账 + 从初值重放（撤回天然干净）+ 冻结快照；
//! - [gate]：可插拔统计量（plugin / marginal 除版）+ 双变量 R + `calibrate()` 标定入口。
//!
//! 边界（ADR-138 AD-8）：无 IO / 无全局状态 / 不落盘（随会话丢弃）；LLM 不参与。

pub mod belief;
pub mod bucket;
pub mod calibration;
pub mod executor;
pub mod gate;
pub mod generator;
pub mod ledger;
pub mod primitive;
pub mod shadow;
pub mod skeleton;

pub use belief::{
    grouped_ln_factorial, mask_key, masked_pi, masked_pi_phase, multinomial_log_lik,
    observed_action_log_lik, BeliefState, GamescriptMeta, Hypothesis, HypothesisInstantiation,
    ObservedAction,
};
pub use bucket::{
    action_bucket, observed_distribution, ActionBucket, SkillBucketTable, BUCKET_COUNT,
};
pub use executor::{argmax_bucket, ExecutorParams};
pub use gate::{calibrate_from_samples, logsumexp, marginal_stat, plug_in_stat, RGateParams, StatKind};
pub use generator::{
    executability_factor, generate, generate_with_plans, generate_with_skeletons,
    template_candidates, template_target_weights, GenerationReport, GeneratorConfig, PlanSeed,
    GENERATOR_VERSION,
};
pub use ledger::{BeliefEvent, BeliefLedger, BeliefSnapshot, PruneEvidence};
pub use shadow::{
    compare_shadow, ks_two_sample, run_shadow, summarize, BatchShadow, ConsistencyReport,
    ConsistencyRow, ShadowConfig, ShadowReport,
};
pub use primitive::{
    default_sequences, PhasePrimitive, PhaseSegment, TemplateKind, TemplateVariant, PHASE_COUNT,
    REFILL_BASE, TEMPLATE_COUNT,
};
pub use skeleton::{
    cold_start_seeds, cold_start_seeds_inner, phase_from_code, project_steps, template_from_code,
    AuthoredAction, AuthoredSkeleton, AuthoredStep, GamescriptLibraryTable, LibraryEntry,
    LibraryVariant, MinedLibrary, MinedStep, OpponentSlot, ProjectionError, SkeletonSeed,
    StepAction, StepActionRef, StepMember,
};
