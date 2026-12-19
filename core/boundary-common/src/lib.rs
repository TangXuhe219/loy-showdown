// json! 大对象字面量（state_json::state_to_json）展开深度大，默认 128 不够（同 ffi lib.rs 头部）
#![recursion_limit = "512"]
// Loy Showdown · FFI/WASM 共享边界层（boundary-common）
//
// 本 crate 是 core/ffi（UniFFI → Kotlin）与 core/wasm（wasm-bindgen → Web React）
// 的**共享 DTO 中间表示 + 共享工具 + 快照组装**单点实现（ADR-047 O-1）。
//
// 解决的结构性债：两边界 crate 手工镜像 DTO（字段与 From 转换逐字重复）、
// 元素/属性名解析工具三处漂移（实勘证据：ffi 侧 parse_element_type 带
// to_lowercase、wasm 侧不带）、核心类型加字段需三处同步。
//
// 设计原则：
// - 纯逻辑层，零平台依赖（不依赖 uniffi / wasm-bindgen，L1-001 / L1-012）
// - 平台绑定类型的**字段单点定义**：本 crate 的宏（dto_macros）生成各平台结构体，
//   宏无法跨 crate 复用 derive（UniFFI / wasm-bindgen 约束），故平台 crate 以自身
//   derive 调用宏实例化（Kotlin 绑定命名空间保持 `ffi` 不变 → 绑定 diff 为零）
// - 共享实现只收敛**两侧行为逐字一致**的部分；已实质分叉的会话序列化 /
//   暂停协议（ffi ParsedAction 协议 vs wasm resolve_* 交互协议）保留在各端，
//   禁止为收敛而改变任一端线上契约（AD-2 / AD-4.1）
//
// ✅ 符合 L1-001~019，L2-001~018（Rust boundary-common / 纯逻辑层）

pub mod agent;
pub mod dto;
pub mod pve_turn_dto;
pub mod dto_macros;
pub mod parse;
/// 协议真值回正 · 胜负态三态判据（wasm/ffi 共用单点，禁止再各写一套）。
/// 修 2026-11-08 实机 `turn=1 finished=true`：占位（未知）曾被当成全灭。
pub mod truth_winner;
/// ADR-320 §6.1：协议段位星 → 段位显示视图（wasm/ffi 共用单点）。
/// 段位名唯一真相源 = `battle-protocol` 的 `PVP_RANK_CONF` 生成表；三端禁止自造映射。
pub mod rank_view;
/// ADR-264 D3：跨语言契约指纹（**生成物，勿手改**；生成器 `tools/gen_contract_hash.py`）。
/// `ffi` / `wasm` 各导出 `contract_hash()` 读这里——单一数值源。
pub mod contract_hash_generated;
/// 伤害预览与威胁分单点（E7/E2 · ADR-206 D6）：wasm/ffi 双边界共用，禁止再各自复制。
pub mod preview;
/// 对位/局面画像（ADR-505）：引擎派生的单宠交换卡、退路/后备、节奏/双换构造与阵容结构摘要。
pub mod matchup_profile;
/// ADR-423 P0.5：薄预估（不依赖引擎会话的只读伤害估算；wasm/ffi 同形 JSON）。
pub mod quick_estimate;
/// 面板内容组装单点（受击威胁表 KO 回合 / 防御候选解析）：两端只渲染，禁止各自排序截断。
pub mod panel_content;
/// 号位与传动面板单点（此前只在 wasm 实现 ⇒ Android 无此块内容）。
pub mod skill_board;
/// 对局验收指标单点（A1~A10）：每指标带 coverage，无覆盖只能是 unknown。
pub mod acceptance;
/// 速度线区间单点（E8 · ADR-206 D3/D8）：理论枚举 + 信念收窄，客户端禁自算。
pub mod speed;
/// 军师侧共享装配（E4 · ADR-206 D4）：敌方动作价值 JSON 口径单点。
pub mod advisor;
pub mod snapshot;
/// 战斗状态视图 JSON（state_to_json 单点，ADR-078 P0：ffi/wasm 双胶水收敛超集双发）。
pub mod state_json;
/// 愿力冲击呈现视图（ADR-313：我方确证通道 + 敌方威胁投影，FFI/WASM 同名同义单点）。
pub mod wish_strike;
/// 传动（技能槽轮换）模拟单点（ADR-335：工具页退役本地实现，两边界只做薄壳）。
pub mod transmission;
/// 回放包装配单点（**ADR-434 §13 T1**）：`battle_session_replay/v1` 的唯一构建实现——
/// 输入 = 已提取的种子/动作/`ReplayFacts`，输出 = 契约包；不解析协议、不驱动引擎。
pub mod replay_bundle;
/// RM-ARCH-007 探针共用 IO（ledger / 语料会话 → 有序帧序列；两个探针单点复用）。
pub mod probe_io;
/// 逐帧回放闸层二（RM 线 1a · ADR-467）：回放包「可严格重放 / 缺哪些字段」分类器。
/// 纯契约消费（只读 `battle_session_replay/v1`），不驱动引擎。
pub mod replay_classify;

// DTO 中间表示在 crate 根重导出：平台绑定宏（$crate::XxxDto）与消费方直用。
pub use dto::{
    BattleContextDto, BeliefExtremesDto, BothDirectionsDamageResultDto, DamageBreakdownDto,
    DamageResultDto, IndividualValuesDto, NatureDirectionDto, NatureModifierDto,
    NatureSolutionDto, NatureVerificationInputDto, NatureVerificationOutputDto,
    PetBaseStatsDto, PetStatsDto, PveInferenceInputDto, PveInferenceOutputDto,
    PveNatureVerdictDto, PveObservationDto, PveObservedSkillDto, RoundingModeDto,
    SkillCategoryDto, SkillDto, SpeedOrderingDto, StatCandidateDto, StatVerificationPlanDto,
    ShellInferenceInputDto, ShellInferenceOutputDto, ShellNatureVerdictDto,
    StarfallMarkBreakdownDto, StarfallMarkResultDto, VerificationCandidateDto,
    VerificationMethodDto, VerificationRecommendationDto, WildStatRangeDto,
};
