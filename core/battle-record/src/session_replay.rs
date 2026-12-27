//! 对局回放包（`battle_session_replay/v1`）——**ADR-434 批 A / 全仓唯一逐回合战斗上下文契约**。
//!
//! 本模块是**纯契约层**（与 `battle-record` 的定位一致：零内部依赖、无 IO、无全局状态），
//! 供 Windows / Android / Web / 服务端共同消费。
//!
//! ## 与既有结构的边界
//!
//! - `protocol_wire::battle_replay`（`battle_replay/v1`）：**原始帧**，上游证据，本包不内嵌；
//! - `battle_core::replay_facts`（`replay_facts/v1`）：展示/上传用的观测契约（≤64KB），
//!   只有回合/在场/HP/阵亡；其 turns 是本包 `observed` 的**严格子集**（D11-6 语义冻结）；
//! - 本模块：面向**引擎重放**的包——静态种子（含来源）、逐回合动作（输入）、逐回合观测
//!   （对照）、以及 `comparable`（本回合差异是否可归因）。**不驱动引擎、不派生伤害**。
//!
//! 引擎驱动器单点在 `battle-core`（D11-3），本 crate 不依赖它（保持零内部依赖）。
//!
//! ## 设计纪律（L1-019）
//!
//! - **输入与观测分开**：`actions` 是喂给引擎的输入；`observed` 是对拍用的协议真值。
//!   把观测回喂引擎就是循环论证，字段层面就禁止混用；
//! - **未知就是未知**：种子字段用 `Option` + `Provenance`，不用默认值冒充；
//! - `comparable.ok` 只在「输入完整 + 测量完整 + 观测完整」三者同时成立时为 true；
//!   任何近似都必须进 `reasons`，不允许让近似值静默流入结论。
//!
//! 本模块是纯数据契约，无 IO、无全局状态（L1-003 / L2-004）。

use serde::{Deserialize, Serialize};

use crate::types::FactSource;

/// schema 标识（改语义必须升版本）。
pub const SCHEMA: &str = "battle_session_replay/v1";

/// 字段来源。`Protocol` = 协议直接下发；`Observed` = 由协议动作/表现观测归纳；
/// `Inferred` = 推断；`Fallback` = 兜底；`Absent` = 缺省/未提供。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Provenance {
    Protocol,
    Observed,
    Inferred,
    Fallback,
    Absent,
}

impl Provenance {
    /// 映射到既有 [`FactSource`]（D11-5：**不扩变体**，避免旧端 serde 遇到未知变体失败）。
    ///
    /// `protocol | observed → Protocol`；`inferred → Engine`；`fallback | absent → Unknown`。
    /// 技能面分类仍由既有 `SkillFaceSource` 承担，不由本枚举派生。
    pub fn to_fact_source(self) -> FactSource {
        match self {
            Provenance::Protocol | Provenance::Observed => FactSource::Protocol,
            Provenance::Inferred => FactSource::Engine,
            Provenance::Fallback | Provenance::Absent => FactSource::Unknown,
        }
    }
}

/// 克制表来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TypeChart {
    /// 无平台注入，按中性 1.0 计算（漂移源，必须登记）。
    Neutral,
    /// 表驱动/平台注入。
    Table,
}

/// 能量初值来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EnergyInit {
    /// 固定 10/10（协议初值不在本层）。
    Default10,
    /// 协议给初值。
    Protocol,
}

/// 一局回放包的元信息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub battle_id: String,
    pub source: String,
    #[serde(default)]
    pub fidelity: Option<String>,
    #[serde(default)]
    pub captured_at: Option<String>,
}

/// 本包在测量上的近似（全局生效，逐回合 `comparable.reasons` 会重复引用）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Measurement {
    pub stats_injected: bool,
    pub type_chart: TypeChart,
    pub energy_init: EnergyInit,
    #[serde(default)]
    pub registered_approximations: Vec<String>,
}

/// 六维（与 `PetStatsSpec` 同序；本模块不依赖引擎模型，保持数据契约独立）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats6 {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 回合开始时的单个精灵战斗面板（外部/协议诊断口径；`Stats6` 为含性格/萌化等
/// 当前有效面板，不是种族值）。回放驱动器按回合注入 `spec.stats`（ADR-560）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetStatsObs {
    pub side: u8,
    pub slot: u8,
    pub stats: Stats6,
}

/// 退化链中的一阶形态（萌化/化茧/进化之力回放用；静态种子数据，缺失 = 空链）。
///
/// 字段与引擎 `DevolutionStage` 对齐；`hp..speed` 是**种族值**口径
/// （`recompute_max_hp_from_stats` 会按等级/个体重算战力面板）。
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevolutionStageSeed {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub trait_name: Option<String>,
    #[serde(default)]
    pub hp: i32,
    #[serde(default)]
    pub attack: i32,
    #[serde(default)]
    pub magic_attack: i32,
    #[serde(default)]
    pub defense: i32,
    #[serde(default)]
    pub magic_defense: i32,
    #[serde(default)]
    pub speed: i32,
}

/// 首领形态静态种子（`pets.json` 形态表 `form_type=leader`；旧包缺省 = 无）。
///
/// 与引擎 `LeaderFormInfo` 同口径：`base_stats` 为**种族值**（首领化时用于
/// 按同个体/性格重算面板；回放另由逐回合 `statsBeforeTurn` 注入真实面板）。
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaderFormSeed {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub trait_name: Option<String>,
    #[serde(default)]
    pub types: Vec<String>,
    #[serde(default)]
    pub base_stats: Option<Stats6>,
}

/// 回合开始的协议事实：某侧本回合在 2.1 使用「进化之力（首领化）」（et=29
/// skill=7010070）。`turns[side]` 按回合升序；`forms` 按协议簇号映射形态种子。
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaderTransformPlan {
    /// 下标 0/1 = 我方/敌方；值为触发首领化的回合列表。
    #[serde(default)]
    pub turns: [Vec<i32>; 2],
    /// 协议簇号 → 首领形态（仅实际首领化用到的簇填充即可）。
    #[serde(default)]
    pub forms: std::collections::BTreeMap<u64, LeaderFormSeed>,
}

/// 技能引用（id 可能缺失：兜底聚能没有协议 id）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillSeed {
    pub id: Option<u64>,
    pub name: Option<String>,
}

/// 单侧静态种子（一局开始时的阵容；不是某回合的实时状态）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetSeed {
    pub slot: u8,
    /// 协议簇号（`cluster_id`；效果快照按它归属到精灵。`None` = 未知）。
    #[serde(default)]
    pub cluster: Option<u64>,
    #[serde(default)]
    pub name: Option<String>,
    /// 特性名（协议不给；由 confId → `form_traits` 生成表解析，缺失 = 未知）。
    #[serde(default)]
    pub trait_name: Option<String>,
    #[serde(default)]
    pub trait_uid: Option<String>,
    #[serde(default)]
    pub level: Option<i32>,
    #[serde(default)]
    pub max_hp: Option<i32>,
    #[serde(default)]
    pub skills: Vec<SkillSeed>,
    /// 精灵属性（如 `["grass", "fire"]`；form confId → 种子库形态表）。
    ///
    /// **空 = 未观测**：驱动器回退 `["normal"]`（中性）。协议帧不带属性，此字段由边界层
    /// 用静态游戏数据（`pets.json` 形态表）填充——它决定**属性克制**，直接影响伤害与
    /// 中毒/灼烧 tick（引擎 `type_resolver("poison", types)` 已消费；2026-12-01 实测
    /// 不注入时回放毒 tick 恒按中性算，与协议实测的 1.5×/2× 对不上）。
    #[serde(default)]
    pub types: Vec<String>,
    /// 协议 f47 血脉 id（逐只；`None` = 未观测/旧包）。边界层按 lineup-code 单表派生
    /// `bloodline_type` / `bloodline_element` 后写入下方字段，供引擎混血判定/愿力系别消费。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bloodline_id: Option<u64>,
    /// 血脉类型（`"type"` = 系别血脉；`"leader"` = 首领血脉等），缺失 = 未知（不猜）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bloodline_type: Option<String>,
    /// 系别血脉对应的元素（如 `"light"`；首领/未观测 = None 或 `"leader"`，按表派生）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bloodline_element: Option<String>,
    /// **面板终值**六维（协议 f14 `StatValue.total = calc + bonus`）。
    #[serde(default)]
    pub stats: Option<Stats6>,
    /// **种族值**六维（协议 f14 `StatValue.base`）。与 `stats` 是不同口径——把面板值
    /// 填进这里会与等级/个体缩放叠加，重复放大伤害（2026-12-01 实测 6 倍）。
    #[serde(default)]
    pub base_stats: Option<Stats6>,
    /// 退化链（静态种子：`pets.json` 形态表的进化链；空 = 无链/未注入）。
    /// 供引擎萌化/化茧/进化之力切换形态（ADR-560）；旧包缺省空 = 旧行为。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub devolution_chain: Vec<DevolutionStageSeed>,
    pub stats_provenance: Provenance,
    pub skills_provenance: Provenance,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SideSeed {
    #[serde(default)]
    pub pets: Vec<PetSeed>,
}

/// 动作种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    Cast,
    Switch,
}

/// 本回合喂给引擎的动作（v1：每侧至多一条；`source` 说明是观测还是兜底）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionRecord {
    pub kind: ActionKind,
    /// 施放者槽位（0..=5；None = 协议未给或换人动作）。
    #[serde(default)]
    pub actor_slot: Option<u8>,
    /// 施放技能 id（`kind = cast`；兜底聚能可能没有协议 id）。
    #[serde(default)]
    pub skill_id: Option<u64>,
    #[serde(default)]
    pub skill_name: Option<String>,
    /// 本次施放是否为**应对变体**（协议下发变体 id = 「这次施放按应对成功结算」的
    /// 协议事实，battle_skill_spec.rs 单点口径；探针归一到基础技能后由此字段保留事实，
    /// 驱动器据此设置引擎的应对成功提示——技能对启发式推不出时协议事实优先）。
    #[serde(default)]
    pub counter_variant: bool,
    /// 换人目标槽（`kind = switch`）。
    #[serde(default)]
    pub to_slot: Option<u8>,
    /// 换人同回合的迅捷施放技能 id（`kind = switch` 协议事实：换人入场后引擎
    /// 自动触发迅捷，观测侧另有 et=1 cast；驱动器据此把该技能排到号位序首位，
    /// 避免默认按技能面下标选错 1 号位技能——ADR-560）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub swift_skill_id: Option<u64>,
    /// 选择技能明/暗分支（协议瞬态效果 21080114 = 暗分支；None = 未观测，按明）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_choice: Option<String>,
    pub source: Provenance,
}

/// HP 观测（当前绝对值；不是伤害增量）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HpObs {
    pub side: u8,
    pub slot: u8,
    pub hp: i32,
}

/// 槽位引用（阵亡等）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotRef {
    pub side: u8,
    pub slot: u8,
}

/// 最大 HP 观测（绝对值；回合帧 creature `battle_attr[1]`，ADR-256 口径，
/// 每回合 1–2 帧取末写、滞后至多一回合；我方仅在场位可见）。
/// 与 [`HpObs`]（回合末当前值，来自执行同步块）**帧源与时刻都不同**，故独立成
/// 结构与字段——本回合 HP 未变化的槽位也可能有 maxHp 变化（萌化退化/回升），
/// 两者不得互相寄生。`Vec` 为空 = 未采集（旧语料），驱动器保持自身推导（不猜）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HpMaxObs {
    pub side: u8,
    pub slot: u8,
    pub hp_max: i32,
}

/// 回合开始前的天气观测（Gate 2 动态态注入；`apply_weather_truth` 的输入口径）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherObs {
    /// 引擎天气键（`none|rain|snow|sandstorm|thunder`）；未建模协议 id 记
    /// `unknown:<weatherId>`，驱动器拒绝写入并计数（不猜）。
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expire_round: Option<i64>,
}

/// 单条技能回合态观测（Gate 1 skillState → Gate 2 注入）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillStateObs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_id: Option<u64>,
    /// 技能名（边界层按技能表解析；缺失 = 未解析，不猜）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// 协议 `SkillState` 原值（1=READY / 2=IN_CD / …）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<i32>,
    /// 协议技能槽位号（`f25 slot`；1..=4 为携带技号位，12/13 等为特性/通用位）。
    /// 引擎据此重锚 `skill_slot_order`（正位宝剑/宝剑王派等号位门禁，ADR-560）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<i32>,
    /// 协议 `cd_round` 原值（引擎当前不消费，只留痕；口径同 `TruthSkillRuntimeSkill`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cd_round: Option<i32>,
}

/// 一只精灵的回合开始技能回合态（冷却 + 蓄力）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetSkillRuntimeObs {
    pub side: u8,
    pub slot: u8,
    #[serde(default)]
    pub skills: Vec<SkillStateObs>,
    /// `Some(0)` = 已观测未蓄力；`Some(id)` = 蓄力中；`None` = 未观测。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub charging_skill_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub charging_skill_name: Option<String>,
}

/// 本回合的协议观测（对照真值，不是输入）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnObserved {
    #[serde(default)]
    pub my_on_field: Option<u8>,
    #[serde(default)]
    pub enemy_on_field: Option<u8>,
    #[serde(default)]
    pub hp: Vec<HpObs>,
    /// 本回合观测到的最大 HP（协议 hpMax 权威值的载体；ADR-506 §D5 回放链）。
    /// 空表不写出（旧 session_replay JSON 字节不变，缺省读入 = 未采集）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hp_max: Vec<HpMaxObs>,
    /// 本回合新增阵亡（增量；累计由消费方按回合折叠）。
    #[serde(default)]
    pub deaths: Vec<SlotRef>,
    /// 回合开始前各精灵身上的协议效果快照（驱动器注入用；`None` = 该回合未采集）。
    /// 键 = `"{cluster}"`（协议簇号原样），值 = `效果id → 层数`。
    #[serde(default)]
    pub effects_before_turn: Option<std::collections::BTreeMap<String, std::collections::BTreeMap<u64, i32>>>,
    /// 回合开始前各**侧**的队伍级印记（毒印族 20070011/12；2026-12-01 ADR-434）。
    ///
    /// 为什么单独一个字段：协议按簇下发印记，但语义是**队伍级单值**（用户口径：
    /// 不存在多只各带毒印）——各簇上的残值是不同时刻的陈旧快照（s060：401=11 写于
    /// T26 / 403=9 写于 T25 / 405=1 写于 T14，同时存在于同一份按簇快照里）。按簇取
    /// max / last-wins 都是猜；正确口径 = **最新写入**（探针按帧序逐侧跟踪后快照）。
    /// `None` = 旧包无此字段，驱动器回退按簇路径（按侧取 max）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marks_before_turn: Option<std::collections::BTreeMap<u8, std::collections::BTreeMap<u64, i32>>>,
    /// 回合开始前各精灵能量 `{side,slot} → energy`（协议 `energy_after` 终值回看；
    /// 缺 = 未观测，引擎保留自身值）。
    #[serde(default)]
    pub energy_before_turn: Option<std::collections::BTreeMap<u8, Vec<Option<i32>>>>,
    /// 回合开始前天气（Gate 2 动态态；`None` = 旧包/未观测，引擎保留当前天气）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weather_before_turn: Option<WeatherObs>,
    /// 回合开始前各精灵技能回合态（冷却/蓄力；`None` = 旧包/未观测）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_states_before_turn: Option<Vec<PetSkillRuntimeObs>>,
    /// 回合开始时的战斗面板快照（`battle_attr` 含性格/萌化/形态；`None` = 未观测）。
    /// 回放驱动器按回合覆盖 `spec.stats`（ADR-560；Table2 外补丁动态面板）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stats_before_turn: Option<Vec<PetStatsObs>>,
    /// 回合内协议观测到的随机属性增减结果（回放用；仅随机源结果，不做推演）。
    ///
    /// 键 = 协议簇号字符串；值 = 规范属性键（attack/magicAttack/defense/
    /// magicDefense/speed）→ **带符号层数**（正=增益，负=减益）。来源仅限
    /// 协议明确记录的随机源（暗涌印记 20490390 tick / 叠加态 21460290），
    /// 驱动器写入引擎侧 `_obs_roll_*` 覆盖键，随机消费者优先用观测结果、
    /// 缺失才回退伪随机（旧包兼容：None）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub random_stat_rolls: Option<std::collections::BTreeMap<String, std::collections::BTreeMap<String, i32>>>,
    /// 协议观测到的本回合首个施放方（0/1；双方向均施放且有明确协议顺序时写入）。
    /// ADR-571 D32：同速平局由 rng_seed 决定，回放无法从种子复现；仅在双动同速时
    /// 用该协议事实消歧。缺失 = 旧包，沿用 rng_seed。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_side: Option<u8>,
}

/// 可归因性：三者同时成立才允许把本回合差异当「引擎问题」。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparable {
    pub ok: bool,
    pub input_complete: bool,
    pub measurement_complete: bool,
    pub observations_complete: bool,
    /// **计数域**可判（段数 / 层数 / 触发与否 / 顺序）：不依赖六维与克制表，
    /// 只要求输入动作完整 + 状态层已注入 + 观测完整。伤害数值域仍看 `ok`。
    #[serde(default)]
    pub count_domain_ok: bool,
    #[serde(default)]
    pub reasons: Vec<String>,
}

impl Comparable {
    /// `ok` 由三项自动推导（不手填，防自相矛盾）。
    pub fn new(
        input_complete: bool,
        measurement_complete: bool,
        observations_complete: bool,
        reasons: Vec<String>,
    ) -> Self {
        Self {
            ok: input_complete && measurement_complete && observations_complete,
            count_domain_ok: input_complete && observations_complete,
            input_complete,
            measurement_complete,
            observations_complete,
            reasons,
        }
    }
}

/// 单回合：输入动作 + 协议观测 + 可归因性。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRecord {
    pub turn: i32,
    /// 下标 0 = 我方，1 = 敌方；`null` = 本回合未给动作。
    pub actions: [Option<ActionRecord>; 2],
    pub observed: TurnObserved,
    pub comparable: Comparable,
}

/// 局初状态（bundle 没有独立字段时，驱动器只能拿首回合观测凑——会差一个换人）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Initial {
    #[serde(default)]
    pub my_on_field: Option<u8>,
    #[serde(default)]
    pub enemy_on_field: Option<u8>,
}

/// 一局回放包。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionReplay {
    pub schema: String,
    pub meta: Meta,
    #[serde(default)]
    pub notes: Vec<String>,
    /// 局初在场位（协议首帧锚；缺失 = 未知，驱动器回退首回合观测）。
    #[serde(default)]
    pub initial: Initial,
    pub measurement: Measurement,
    /// 下标 0 = 我方，1 = 敌方。
    pub sides: [SideSeed; 2],
    pub turns: Vec<TurnRecord>,
    /// 协议效果显示名（效果 id → 名，如 `20450052 → 咔咔冲刺`）。
    ///
    /// **可空、additive**：旧包没有此字段 ⇒ 注入按无名处理（与此前行为一致）。
    /// 驱动器用它把「有名且命中已注册特性」的效果落到 `trait_buffs[特性名]`
    /// （`apply_effects_to_pet` 既有路径）；缺失 = 这条路径不生效，只留痕。
    /// 为什么放在包里而不是让 battle-core 查表：battle-core 不依赖 protocol-wire
    /// （L1-001），名字由边界层装配时带上——与 wasm/ffi 由协议层传 `name` 同构。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effect_names: Option<std::collections::BTreeMap<u64, String>>,
    /// 协议 et=29 skill=7010070 观测到的「进化之力（首领化）」回合计划与形态种子。
    ///
    /// **可空、additive**：旧包没有此字段 ⇒ 驱动器不触发首领化（旧行为）。
    /// 形态种子留在边界/离线层装配（battle-record 无 IO、不查配置表）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_transform: Option<LeaderTransformPlan>,
}

impl SessionReplay {
    pub fn new(meta: Meta, measurement: Measurement, sides: [SideSeed; 2]) -> Self {
        Self {
            schema: SCHEMA.to_string(),
            meta,
            notes: Vec::new(),
            initial: Initial::default(),
            measurement,
            sides,
            turns: Vec::new(),
            effect_names: None,
            leader_transform: None,
        }
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("SessionReplay 序列化不应失败")
    }

    /// 反序列化 + 严格校验（消费端不猜）。
    pub fn from_json(raw: &str) -> Result<Self, String> {
        let replay: Self = serde_json::from_str(raw).map_err(|error| format!("非法 JSON: {error}"))?;
        replay.validate()?;
        Ok(replay)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.schema != SCHEMA {
            return Err(format!("schema 不匹配: {}", self.schema));
        }
        if self.meta.battle_id.trim().is_empty() {
            return Err("battleId 为空".into());
        }
        for (side, seed) in self.sides.iter().enumerate() {
            if seed.pets.len() > 6 {
                return Err(format!("side{side} 槽数超限: {}", seed.pets.len()));
            }
            let mut slots = [false; 6];
            for pet in &seed.pets {
                if pet.slot > 5 {
                    return Err(format!("side{side} 槽位越界: {}", pet.slot));
                }
                if slots[pet.slot as usize] {
                    return Err(format!("side{side} 槽位重复: {}", pet.slot));
                }
                slots[pet.slot as usize] = true;
            }
        }
        for (label, slot) in [
            ("initial.myOnField", self.initial.my_on_field),
            ("initial.enemyOnField", self.initial.enemy_on_field),
        ] {
            if slot.map(|slot| slot > 5).unwrap_or(false) {
                return Err(format!("{label} 越界: {slot:?}"));
            }
        }
        let mut previous = 0i32;
        for turn in &self.turns {
            if turn.turn <= 0 || turn.turn <= previous {
                return Err(format!("回合号非递增: {previous} -> {}", turn.turn));
            }
            previous = turn.turn;
            for action in turn.actions.iter().flatten() {
                if let Some(slot) = action.actor_slot {
                    if slot > 5 {
                        return Err(format!("T{} 施放者槽位越界: {slot}", turn.turn));
                    }
                }
                if let Some(slot) = action.to_slot {
                    if slot > 5 {
                        return Err(format!("T{} 换人槽位越界: {slot}", turn.turn));
                    }
                }
                match action.kind {
                    ActionKind::Cast if action.to_slot.is_some() => {
                        return Err(format!("T{} cast 不应带 toSlot", turn.turn));
                    }
                    ActionKind::Switch
                        if action.to_slot.is_none()
                            || action.skill_id.is_some()
                            || action.skill_name.is_some() =>
                    {
                        return Err(format!("T{} switch 字段不一致", turn.turn));
                    }
                    _ => {}
                }
            }
            for hp in &turn.observed.hp {
                if hp.side > 1 || hp.slot > 5 {
                    return Err(format!("T{} HP 越界: {}:{}", turn.turn, hp.side, hp.slot));
                }
            }
            for hp_max in &turn.observed.hp_max {
                if hp_max.side > 1 || hp_max.slot > 5 {
                    return Err(format!("T{} hpMax 越界: {}:{}", turn.turn, hp_max.side, hp_max.slot));
                }
            }
            for death in &turn.observed.deaths {
                if death.side > 1 || death.slot > 5 {
                    return Err(format!("T{} 阵亡越界: {}:{}", turn.turn, death.side, death.slot));
                }
            }
            if let Some(slot) = turn.observed.my_on_field {
                if slot > 5 {
                    return Err(format!("T{} 我方在场越界: {slot}", turn.turn));
                }
            }
            if let Some(slot) = turn.observed.enemy_on_field {
                if slot > 5 {
                    return Err(format!("T{} 敌方在场越界: {slot}", turn.turn));
                }
            }
            let expected = turn.comparable.input_complete
                && turn.comparable.measurement_complete
                && turn.comparable.observations_complete;
            if turn.comparable.ok != expected {
                return Err(format!("T{} comparable.ok 与三项不一致", turn.turn));
            }
            let expected_count = turn.comparable.input_complete && turn.comparable.observations_complete;
            if turn.comparable.count_domain_ok != expected_count {
                return Err(format!("T{} comparable.count_domain_ok 与输入/观测不一致", turn.turn));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> SessionReplay {
        let pet = PetSeed {
            slot: 0,
            cluster: None,
            name: Some("迪莫".into()),
            trait_name: None,
            trait_uid: None,
            level: Some(60),
            max_hp: Some(374),
            skills: vec![SkillSeed {
                id: Some(7000030),
                name: Some("聚能".into()),
            }],
            types: Vec::new(),
            bloodline_id: None,
            bloodline_type: None,
            bloodline_element: None,
            stats: None,
            base_stats: None,
            devolution_chain: Vec::new(),
            stats_provenance: Provenance::Absent,
            skills_provenance: Provenance::Protocol,
        };
        let measurement = Measurement {
            stats_injected: false,
            type_chart: TypeChart::Neutral,
            energy_init: EnergyInit::Default10,
            registered_approximations: vec!["stats_not_injected".into()],
        };
        let mut replay = SessionReplay::new(
            Meta {
                battle_id: "123".into(),
                source: "real_match".into(),
                fidelity: Some("A".into()),
                captured_at: None,
            },
            measurement,
            [SideSeed { pets: vec![pet] }, SideSeed { pets: Vec::new() }],
        );
        replay.turns.push(TurnRecord {
            turn: 1,
            actions: [
                Some(ActionRecord {
                    kind: ActionKind::Cast,
                    actor_slot: None,
                    skill_id: Some(7000030),
                    skill_name: Some("聚能".into()),
                    counter_variant: false,
                    to_slot: None,
                    swift_skill_id: None,
                    skill_choice: None,
                    source: Provenance::Observed,
                }),
                None,
            ],
            observed: TurnObserved {
                my_on_field: Some(0),
                enemy_on_field: None,
                hp: vec![HpObs { side: 0, slot: 0, hp: 300 }],
                hp_max: vec![HpMaxObs { side: 0, slot: 0, hp_max: 350 }],
                deaths: Vec::new(),
                effects_before_turn: None,
                marks_before_turn: None,
                energy_before_turn: None,
                weather_before_turn: None,
                skill_states_before_turn: None,
                stats_before_turn: None,
                random_stat_rolls: None,
                first_side: None,
            },
            comparable: Comparable::new(
                true,
                false,
                true,
                vec!["stats_not_injected".into()],
            ),
        });
        replay
    }

    #[test]
    fn roundtrip_and_schema() {
        let replay = sample();
        let json = replay.to_json();
        assert!(json.contains("\"schema\":\"battle_session_replay/v1\""));
        assert!(json.contains("\"statsProvenance\":\"absent\""));
        assert!(json.contains("\"hpMax\":[{\"side\":0,\"slot\":0,\"hpMax\":350}]"));
        let parsed = SessionReplay::from_json(&json).unwrap();
        assert_eq!(parsed, replay);
        // 旧包（无 hpMax 字段）反序列化 = 空表，不报错（加法字段向后兼容）。
        // 结构化剥键（不依赖序列化键序/逗号位置）。
        let mut legacy_value: serde_json::Value = serde_json::from_str(&json).unwrap();
        if let Some(turns_arr) = legacy_value.get_mut("turns").and_then(serde_json::Value::as_array_mut) {
            for turn_obj in turns_arr {
                if let Some(observed) = turn_obj.get_mut("observed") {
                    if let Some(map) = observed.as_object_mut() {
                        map.remove("hpMax");
                    }
                }
            }
        }
        let parsed_legacy = SessionReplay::from_json(&legacy_value.to_string()).unwrap();
        assert!(parsed_legacy.turns[0].observed.hp_max.is_empty());
    }

    #[test]
    fn validate_rejects_bad_slot_and_turn() {
        let mut replay = sample();
        replay.turns[0].observed.hp[0].slot = 6;
        assert!(replay.validate().is_err());
        let mut replay = sample();
        replay.turns.push(replay.turns[0].clone()); // 同回合重复
        assert!(replay.validate().is_err());
        let mut replay = sample();
        replay.turns[0].actions[0].as_mut().unwrap().to_slot = Some(1);
        assert!(replay.validate().is_err());
    }

    #[test]
    fn comparable_ok_requires_three_flags() {
        assert!(!Comparable::new(true, false, true, Vec::new()).ok);
        assert!(!Comparable::new(true, true, false, Vec::new()).ok);
        assert!(Comparable::new(true, true, true, Vec::new()).ok);
    }

    /// D11-5：来源映射单点，不扩 `FactSource` 变体。
    #[test]
    fn provenance_maps_to_fact_source() {
        for (provenance, expected) in [
            (Provenance::Protocol, FactSource::Protocol),
            (Provenance::Observed, FactSource::Protocol),
            (Provenance::Inferred, FactSource::Engine),
            (Provenance::Fallback, FactSource::Unknown),
            (Provenance::Absent, FactSource::Unknown),
        ] {
            assert_eq!(provenance.to_fact_source(), expected);
        }
    }
}
