//! DTO 定义（serde 单一真相源）。
//!
//! 全部字段为纯数据，无 IO、无行为；行为入口见 [`crate::validate`] / [`crate::review`]。

use serde::{Deserialize, Serialize};

/// 决策窗口：直接取引擎 `legal_action_window`（CORR-BATTLE-050 ④）。
///
/// **禁止**各端按「有没有 pending」「turn 是否变化」之类的启发式现场推断——
/// 推断出来的窗口会把「回合已提交」误标成「有决策点」，污染整份决策数据。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DecisionWindow {
    /// 常规回合前（含第 0 回合）。
    Normal,
    /// 阵亡 / 脱离后的**回合外强制补位**（不占本回合）。
    ForcedSwitch,
    /// 非决策时刻（回合已提交、终局、观战等）。
    #[serde(rename = "none")]
    Closed,
}

impl DecisionWindow {
    /// 是否处于可决策状态（决定「合法动作集为空」是否属于违约）。
    pub fn is_open(self) -> bool {
        !matches!(self, Self::Closed)
    }
}

/// 对局来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BattleSource {
    /// 实战协议流量采集（Windows Tauri / Android VpnService）。
    Capture,
    /// 手动记录（Web 战斗助手）。
    Manual,
    /// 自建 / 本地 AI 对局。
    Selfplay,
}

/// 技能面来源（ADR-263）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillFaceSource {
    /// 协议携带面已落地（整面写入成功）。
    Carried,
    /// 推测面（图鉴学习面 / PVP 使用率 / 默认配装）——不得进入我方决策（CORR-BATTLE-048）。
    Assumed,
    /// 面未校准：军师**必须停发**并给原因。
    #[serde(rename = "none")]
    Unavailable,
}

/// 单条事实的来源（G2：事实与推演必须分栏）。
///
/// 同一行内若任一字段来自引擎推演，整行按**最低权级**标 `engine`
/// （协议 > 引擎 > 未知；宁可按低权级记，不可把推演冒充真值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FactSource {
    /// 协议帧直读（最高真值，CORR-BATTLE-045）。
    Protocol,
    /// 引擎推演/校准（仅换人/技能/能耗/冷却这类确定规则可用）。
    Engine,
    /// 未定（协议没给、引擎也推不出）。
    Unknown,
}

/// 对局定位。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BattleRef {
    /// 协议结算帧 `battleId`（实战局才有）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battle_id: Option<String>,
    /// 本机账本 id（Windows `battle_ledger`；手动/自建局可空）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ledger_id: Option<String>,
    pub source: BattleSource,
}

/// 在场精灵的事实行（展示与解释用，不做任何推断）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ActivePetFact {
    /// 精灵名（协议已读；未读为 None，**不得**用占位名填充）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hp: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hp_max: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub energy: Option<i32>,
    /// 本行事实的主来源（见 [`FactSource`] 的降级规则）。
    pub source: FactSource,
}

/// 双方在场事实。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ActiveFacts {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub my: Option<ActivePetFact>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enemy: Option<ActivePetFact>,
}

/// 决策时刻的事实层。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FactLayer {
    pub active: ActiveFacts,
    pub skill_face_source: SkillFaceSource,
}

/// 合法动作行（`LegalActionGenerator` 的投影，**不含展示 label**）。
///
/// 唯一真相源 = 引擎 `LegalActionGenerator`（CORR-BATTLE-027）；本结构只是投影，
/// 任何端不得自行枚举第二份。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DecisionAction {
    /// 动作主键（`action_id_for` 编码：`use_skill:0` / `switch_pet:1+resonance` / `wait` …）。
    pub action_id: String,
    pub energy_cost: i32,
    /// 能量是否足够（投影时由边界层补 `affordable`）。
    pub affordable: bool,
    /// 技能面是否已校准（ADR-263；换人/共鸣恒 true）。
    pub skill_face_calibrated: bool,
}

/// 单个动作的评估行（与 [`AdviceSnapshot::action_win_rates`] 同一行）。
///
/// **所有数值为胜率小数**（`0.032` = 3.2pp），非百分点。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ActionValue {
    pub action_id: String,
    /// 该动作的即时胜率（0..1）。
    pub win_rate: f64,
    /// 相对局面基线 `baseline_win_rate` 的优势（>0 = 比基线好）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delta: Option<f64>,
    /// MCTS 访问次数（二值回报下几十次访问的 Δ 标准误约 ±7pp，勿过度读取个位数差异）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visits: Option<u32>,
    /// 混合策略频率（0..1）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mixed_freq: Option<f64>,
}

/// 军师建议快照。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AdviceSnapshot {
    /// 当回合是否发出了建议。`false` 时**必须**给 `reason`（G3）。
    pub issued: bool,
    /// 停发原因（`skill_face_stale` / `engine_degraded` / …；issued=true 时为空）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// 引擎首选动作主键。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub best_action_id: Option<String>,
    /// 局面基线胜率 V_root（ADR-083 优势口径）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baseline_win_rate: Option<f64>,
    /// 逐动作评估（top-K，非合法全集；覆盖率见 `legal_action_total`）。
    #[serde(default)]
    pub action_win_rates: Vec<ActionValue>,
    /// AI 等级（`Free` / `Standard` / `Elite`，决定搜索预算）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_grade: Option<String>,
}

/// LLM 档位。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LlmMode {
    /// 纯本地（不调 LLM）。
    Local,
    /// 讲解档。
    Explain,
    /// 深度参与档（LLM 可改选，非法/解析失败回落引擎）。
    Deep,
}

/// LLM 决策结果状态（对齐 `DecisionStatus`，增加「未运行」）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LlmStatus {
    /// LLM 选择合法，已采纳。
    Accepted,
    /// 回落引擎首选（解析失败 / 非法动作 / LLM 未提供）。
    Fallback,
    /// 本回合未运行 LLM。
    #[serde(rename = "none")]
    NotRun,
}

/// LLM 侧决策记录（**反哺 LLM 的前置**：缺这块无法归因「喂错事实」还是「措辞不对」）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LlmDecision {
    pub mode: LlmMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_pick: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub llm_pick: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub final_action: Option<String>,
    pub status: LlmStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub materials_rev: Option<String>,
}

/// 玩家（或引擎代打）实际动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChosenSource {
    /// 人做的选择。
    Human,
    /// 引擎/自动流程做的选择（AI 对战、自动推进）。
    Engine,
    /// 未采集到（**不得**猜测成 human）。
    Unknown,
}

/// 实际动作。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChosenAction {
    /// 实际动作主键；未采集到为 None（此时对拍判 `unrated`，不猜）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_id: Option<String>,
    pub source: ChosenSource,
    /// 决策耗时（毫秒；人做选择时才有意义）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u32>,
}

/// 版本戳（G5：`parser_rev` / `app_version` / `data_version` 缺失即拒收，
/// **不得**由客户端自律补默认值）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotStamp {
    /// 引擎构建标识（可选）。
    ///
    /// **注意这是代理量**：当前唯一可得的运行时指纹是 FFI 导出的 `contract_hash()`
    /// （ADR-264 D3：FFI/WASM 导出面合并哈希），而伤害公式这类**纯内部**改动不会
    /// 改变导出面，所以它抓不到全部规则漂移。引擎侧真指纹（self-play
    /// `engine_source_hash()` 的 battle-core + damage-core 源码指纹口径）尚未导出，
    /// 收敛路径见 ADR-297 §7。
    ///
    /// 跨时间比较的**真实锚点是 `app_version`**（引擎随客户端发布，同一版本必然
    /// 同一引擎），本字段只作交叉校验与后续换真指纹的预留位。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_rev: Option<String>,
    /// 数据包版本（DBT-DATA-055：公告改数值不改规则指纹，故必须单独记）。
    ///
    /// **类型是字符串**：客户端 `getDataVersionInfo()` 返回的就是字符串，且热更后的
    /// 活跃数据包标识可能是 `2.0.62-20261030` 这类构建串。版本标识的用途是**分组比较**
    /// （同版本才可比），不是数值运算——用整数会把非纯数字的值直接卡死（每条快照被拒）。
    pub data_version: String,
    /// 协议解析器版本。
    pub parser_rev: String,
    /// 客户端版本号。
    pub app_version: String,
}

/// 一个决策点的完整快照（`decision_snapshot/v1`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DecisionSnapshot {
    /// 契约版本，恒为 [`crate::DECISION_SNAPSHOT_SCHEMA`]。
    pub schema: String,
    pub battle: BattleRef,
    /// 协议回合号（`0x131a.turn` 真值）。
    pub turn: u32,
    /// 同回合内的决策点序号（0 = 常规回合前；≥1 = 该回合内的补位等额外决策点）。
    #[serde(default)]
    pub round_seq: u32,
    pub window: DecisionWindow,
    /// 采集时刻（Unix 微秒）。
    pub ts_usec: u64,
    pub fact: FactLayer,
    /// 合法动作全集（`LegalActionGenerator` 投影）。
    pub legal_actions: Vec<DecisionAction>,
    /// 合法动作**总数**（= `legal_actions.len()`；G4 一致性校验用）。
    pub legal_action_total: u32,
    pub advice: AdviceSnapshot,
    /// LLM 侧记录；纯本地档可为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub llm: Option<LlmDecision>,
    pub chosen: ChosenAction,
    pub stamp: SnapshotStamp,
}
