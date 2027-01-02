#![allow(dead_code)]

//! Loy Showdown · 洛奕对战平台 — 战斗引擎核心
//!
//! 实现洛克王国 PVP 回合制战斗主循环，流程如下：
//! 1. 选招阶段：双方选择操作（技能 / 换人 / 共鸣魔法+技能 / 共鸣魔法+换人）
//! 2. 判定阶段：
//!    1.8 回合开始特性判定（双方都按速度排序，已前移到操作选择前）
//!    2.1 共鸣魔法动画优先 + 首领化触发（后续判定用首领化后数据）
//!    2.3 换人阶段（独立阶段，不受先手级影响；双方都换则速度快先换）
//!        → 入场效果特性 → 检查阵亡 → 扣生命格 → 检查胜负
//!    2.4 技能阶段：迅捷判断 → 比较 priority → 比较 speed
//!        → 技能结算（含追加技能：星陨印记引爆 / 小丑特性）
//!        → 扣血 → 检查阵亡 → 扣生命格 → 检查胜负
//!    2.5 回合末（按方逐次结算，主场方先行）：
//!        ① 回合末特性 onTurnEnd → 脱离检查 → 脱离返场
//!        ② 状态效果 tick：光合印记(回能量) → 中毒(印记+状态随机) → 寄生 → 灼烧
//!        ③ 天气效果 tick：天气效果(雪天+2冻结) → 冻毙检查
//!        每个伤害源后检查阵亡 → 扣生命格 → 检查胜负
//!    2.6 回合+1，循环直到一方 4 点生命格扣至 0
//!
//! 设计原则：
//! 1. 纯 Rust，零网络依赖，便于测试与复用
//! 2. 依赖 damage-core 进行伤害计算
//! 3. 特性系统采用 hook 框架，特性表为空（MVP 阶段仅实现触发点）
//! 4. 不可变模型 + 显式状态转移

// ── 模型层 ──
pub mod models;

// ── 特性触发框架 ──
pub mod abilities;
pub mod balance;
pub mod parameters;
pub mod season6;
pub mod rules_snapshot;
pub mod skill_catalog;
pub mod battle_catalog;

// ── 引擎 ──
pub mod engine;

// ── 状态编码器（ADR-027：从 battle-ai 下沉，纯逻辑供服务端裁判在线对局编码特征；无 AI 搜索） ──
pub mod state_encoder;
// ── 观测滤镜（ADR-140：观测口径特征唯一生产者；哨兵口径 MVP + FillPolicy 接口） ──
pub mod observation_filter;

// ── 精灵常见配置（L1-018 数值规则单一真相源：通用模板兜底规则等） ──
pub mod pet_common_build;

// ── 对位截断模拟估算器（实战模式 top-N 关键对位精度升级） ──
pub mod estimator;

// ── 存活/胜负态三态判据（L1-019：占位 ≠ 阵亡；引擎与 FFI/WASM 边界共用单一实现） ──
/// 协议真值应用核心（**ADR-329 阶段 1a**）：A 桶真值（回合/在场/HP/阵亡/技能面）
/// 的单一实现，无全局状态、无 IO。闸 1 引擎比对只依赖本模块，不再复制 ffi/wasm 的摄入逻辑。
pub mod protocol_apply;

/// 军师校准态（ADR-497）：协议真值观测与引擎状态的统一合并 + 逐字段来源（军师/LLM/诊断共用）。
pub mod calibration;

/// ADR-444 D5：伤害预估上下文内容哈希（前端缓存键单点）。
pub mod damage_context;

/// ADR-444 D3：协议阵亡→换人 pending / 协议换入应用（共享单点）。
pub mod protocol_switch;
/// 协议效果真值 → 引擎状态的单点应用（**ADR-429 批 2**：特性层/状态系/能力等级/
/// 能耗族/吸血/湿印记/天气，wasm 与 ffi 共用一份）。
pub mod protocol_effects;
pub mod truth_winner;
/// 对局回放事实快照（**ADR-333 P2**）：`replay_facts/v1` 的单一实现——只序列化协议
/// 观测到的事实，不驱动引擎；三端采集层喂 `TurnFact`，回放端按序重建。
pub mod replay_facts;

// `battle_session_replay/v1` 契约已迁至 `battle-record`（ADR-434 D11-2 / §13 T0）；
// 本 crate 只保留驱动器（D11-3），不再定义该契约。
/// 回放驱动器单点（**ADR-434 §13 T2b**）：bundle → 引擎步进 → HP/在场/阵亡三域对拍。
/// 观测只做锚定与对照，不回喂引擎（防循环论证）。
pub mod session_replay_driver;

// ── 游戏客户端伤害公式 oracle（ADR-423 D5：旁路模块，**不进引擎主链**；只允许测试/离线对账调用） ──
pub mod game_formula;

// ── 引擎规则导出（总纲 §12 方案 E-2 · CORR-BATTLE-005：效果词汇表 + 流程事实，静态权威素材） ──
pub mod rule_export;

// ── 引擎规则源码指纹（ADR-487 审计锚 · DBT-AI-003 ②：构建期嵌入，跨端统一） ──
pub mod rules_hash;

// ── 引擎↔协议回合失同步对账与分级自愈决策（**ADR-306 W2 唯一实现**；纯决策，执行平台化） ──
pub mod desync_guard;

// ── 技能效果事实探针（ADR-111 §3.1-B：效果原子从引擎实际实现差分提取，供评分生成器） ──
pub mod rating_effect_probe;

// ── 敌方配置信念观测正向模型（**ADR-404**：伤害 / 六维 / 先手三通道的单一实现，wasm 与 ffi 共用） ──
pub mod belief_observation;

/// 状态结算预览（**ADR-456 P0**）：只读预览回合末 DoT / 冻结死线 / 雪天 +2 / 免疫来源，
/// 不写回任何状态（ADR-452 E 层）。公式复用 `engine::turn_end_phase_resolver` 单点。
pub mod status_preview;

// ── 技能可观测性策略（**ADR-445 D4**：volatile 名单 + 源码分类覆盖测试，单点） ──
pub mod belief_policy;

// ── 剧本域地基（**ADR-466 D2/D3**：goal 词表谓词解释器 + 宏步转移事件，离线/在线同一实现） ──
pub mod gamescript;

// ── 测试辅助模块（仅测试用） ──
#[cfg(test)]
mod test_helpers;

// ── 公共 re-exports ──
pub use models::{
    BallType, BattleAction, BattlePetSpec, BattleSide, BattleSkillSpec, BattleState,
    BattleTeamSpec, BuffEntry, BuffKey, CounterType, DRAFT3V3_LIVES, DamageResult, DevotionType,
    MarkCategory, MarkType, MatchFormat, PetBattleState, PhaseContext, QiaoBianScope, SkillChoice,
    SkillOverride, StatusEffect, StatusType, TeamMark, Weather,
};
pub use abilities::{
    AbilityHooks, DynamicTraitRegistry, EmptyAbilityHooks, EntryType, SkillEffect,
    SkillEffectHelpers, SkillEffectRegistry, Trait, TraitAwareHooks, TraitPlugin, TraitRegistry,
};
pub use engine::{
    BattleEngine, FaintHandler, LegalActionGenerator, MarkEffectResolver,
    PreTurnPhaseResolver, ResonancePhaseResolver, SkillPhaseResolver, SkillPreviewCalculator,
    SwitchPhaseResolver, TransmissionCalculator, TurnEndPhaseResolver, TypeEffectivenessResolver,
};
