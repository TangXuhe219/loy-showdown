//! `panel_truth` —— 面板呈现真值（PanelSnapshot v1 2026-11-03 → v2 2026-11-17 · ADR-351 P2）。
//!
//! ## 为什么需要这一层（根因，不是重构洁癖）
//!
//! 面板长期「协议很确定、上屏却千奇百怪」，实测根因是**呈现层自己在推导真相**：
//! 同一份对局事实被 5 个源（协议动作/名单、引擎快照、OCR、种子库、广场配装）在**每个
//! 消费点各合并一遍**，各端各写一套优先级，于是：
//!
//! - 同一字段在不同组件里算法不同（技能面：`f12` 携带面 / 池推断 / 图鉴兜底各一套）；
//! - 产出但被丢弃（Windows `hpConfidence` 有定义没人解析；Android `SkillCell.power`
//!   连契约都没进）；
//! - 没有「不知道」的表达，只好填一个看起来对的值（L1-019 禁止的近似债）。
//!
//! 本模块把这些推导**收敛成一个纯函数**：输入 = 各源已抽出的事实（[`PanelInput`]），
//! 输出 = 面板可直接渲染的 [`PanelSnapshot`]，**每个字段都带 `source` / `reason`**，
//! 三态显式：`exact`（有值+来源）/ `unknown`（无值+原因）。UI 侧只允许渲染，禁止再合并。
//!
//! ## 边界（L1-018 / L1-003）
//!
//! - 纯逻辑：无 IO、无平台依赖、无全局状态（L2-004 可脱离平台单测）；
//! - **不生产事实**：名字从哪来、HP 是否可信，由采集层判定后作为输入给进来；
//!   本模块只做「归属 + 缺口标注」，不猜值；
//! - 与 `battle_truth.rs` 的关系：`BattleTruth` 是**协议域证据仲裁器**（ADR-260 P1）；
//!   本模块是**面板投影**——各端把 `BattleTruth` / 采集状态折算成 [`PanelInput`] 后调用。
//!
//! ## v1 覆盖范围与已登记缺口 → v2 扩展（ADR-351 P2，2026-11-17）
//!
//! v1 覆盖：回合号、双方 6 槽身份/出场位、HP、技能面来源。
//! **v2 新增**（ADR-351 表B B1~B9+B12，含中文显示串〔拍板1〕，成文单点 =
//! [`crate::panel_display`]，占位名单单点 = [`crate::placeholder_skills`]）：
//! 出战位显示回退（B1）、敌方速度区间行（B2）、伤害折算两口径（B3）、敌方配置五槽
//! （B4）、冻结/HP 拼串（B5）、回合动态逐行文案（B6）、占位技能名过滤后的显示面
//! （B7）、军师行（B8）、敌方未揭示阈值（B9）、buff displayStyle 分桶（B12）。
//! **仍未覆盖**（在册，后续批接）：能量、天气、动作归属修正交互。
//!
//! v1 字段行为**逐字不变**（契约 §「旧字段行为不变」：`gaps` 累积逻辑与 v1 完全一致，
//! 新字段不进 gaps）；新输入全部可选带默认（§6.2 向后兼容——旧调用点 JSON 不改也能解析）。
//! v1 缺口纪律延续：缺口必须显式出现在 [`PanelSnapshot::gaps`] 里，不允许静默降级。
//!
//! 合规：✅ 符合 L1-003（推理下沉、UI 只渲染）、L1-016（单一实现）、L1-018（语义真源）、
//! L1-019（未知显式、不猜）、L2-004（可单测）。

use serde::{Deserialize, Serialize};

use crate::panel_display::{
    build_rounds_view, advisor_line_text, damage_range_by_hp_max, damage_range_by_ratio,
    enemy_speed_line, frozen_layers, my_hp_line, enemy_hp_line, config_row,
    AdvisorFact, BeliefConfigFact, BuffBucketsView, BuffFact, BuffRowView, ConfigRowView,
    DamageLineView, DamagePctFact, EnemyConfigFact, RoundsFact, RoundsView, SpeedLineEvidence,
    SpeedRowFact, StaticSpeedFact,
};
use crate::placeholder_skills::is_placeholder_skill_name;

/// 事实来源（渲染层直接显示为徽标/灰显依据；新增来源须同步契约文档）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PanelSource {
    /// 协议帧确证（0x1316/0x131a/0x132c/0x130b/0x1322 等）。
    Protocol,
    /// 引擎会话快照（规则演算/带入配置）。
    Engine,
    /// 视觉识别（OCR）——仅作补充证据，不得覆盖协议。
    Vision,
    /// 种子库/广场配装（推断，非本局真值）。
    Config,
    /// 阵容广场配置（B4 双源仲裁批 · 2026-11-17：`EnemyConfigMatcher` 服务端广场匹配
    /// 产物；与 `Config`（图鉴/使用率推测面）区分——广场是**同物种真实玩家配置**，
    /// 证据级别高于推测面，但低于反解完全收窄）。
    Plaza,
    /// 无任何证据。
    None,
}

/// 单字段三态：`value = Some` ⇒ exact（带 source）；`None` ⇒ unknown（带 reason）。
///
/// `reason` 用机读短码（如 `roster_unavailable` / `active_unconfirmed`），
/// 展示层负责本地化成用户可读文案（`未知 · 敌方名单未到` 之类）。
///
/// **显示串字段例外（v2，拍板1）**：中文显示串（`速 —` / 全 `?` 配置行等）必须由快照
/// 直出、端上零拼装 ⇒ 这类字段 `value` 恒为 `Some`（永远可渲染）；证据态改由
/// `source = None + reason = Some(...)` 标记「这是缺证占位形态，不是实测值」。
/// 数值/结构化真值字段不适用此例外（缺证 = `None`，L1-019）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sourced<T> {
    pub value: Option<T>,
    pub source: PanelSource,
    pub reason: Option<String>,
}

impl<T> Sourced<T> {
    pub fn exact(value: T, source: PanelSource) -> Self {
        Self { value: Some(value), source, reason: None }
    }

    pub fn unknown(reason: &str) -> Self {
        Self { value: None, source: PanelSource::None, reason: Some(reason.to_string()) }
    }

    pub fn is_known(&self) -> bool {
        self.value.is_some()
    }
}

/// 技能面来源（与引擎 `SkillFaceSource` / 桌面 `focusedSkillSet.source` 同语义）。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillFaceKind {
    /// 本局真携带面（协议 `state.f12` 或技能栏实观测）。
    Carried,
    /// 协议技能池（0x131a）反推——本局可用但非逐槽确证。
    Pool,
    /// 引擎当前面（可能来自带入配置）。
    Engine,
    /// 图鉴学习面 / 使用率兜底 = **推测面**，决策层禁止直接使用（ADR-263）。
    Assumed,
    /// 无任何来源。
    #[default]
    None,
}

/// 侧别（机读键；UI 文案由各端资源负责）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PanelSideKey {
    My,
    Enemy,
}

/// 焦点槽（用户钉选某一只看详情）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusTarget {
    pub side: PanelSideKey,
    /// 槽号 1..=6。
    pub slot: u8,
}

/// 面板焦点：**跟随场上**或**钉选某槽**两种语义（不是「已知/未知」）。
///
/// 此前桌面把它放在组件 state（`pinnedEnemySlot`），Android 放在窗口类里，两端各算
/// 「阵亡自动回落」；下沉为契约后回落规则只在这一处实现（L1-016）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PanelFocus {
    /// 跟随当前出战（默认）。
    FollowActive,
    /// 钉选指定槽。
    Pinned { side: PanelSideKey, slot: u8 },
}

impl Default for PanelFocus {
    fn default() -> Self {
        Self::FollowActive
    }
}

/// 出战位呈现三态（UI 直接分支，**不得**再靠 reason 字符串匹配）。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActiveState {
    /// 已判定出战（见 `active_slot`）。
    Confirmed,
    /// 有名单但无在场证据（L1-019：不猜）。
    Unconfirmed,
    /// 在场候选已全部阵亡（死亡终态，不回滚）。
    Fainted,
}

/// 敌方单槽配置信念摘要（引擎推断；`observations == 0` 视为未建立）。
///
/// 只收**整数**与字符串：契约要能整体比较/落 golden，浮点会让相等性失真。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SlotBelief {
    /// 性格候选（按当前解集；空 = 未收窄）。
    pub nature_candidates: Vec<String>,
    /// 个体值解集区间（含端点）。
    pub iv_min: Option<i32>,
    pub iv_max: Option<i32>,
    /// 速度解集区间（含端点；受性格/个体/观测共同约束）。
    pub speed_min: Option<i32>,
    pub speed_max: Option<i32>,
    /// 已入账观测数 / 矛盾拒收数 / 无效拒收数。
    pub observations: u32,
    pub contradictions: u32,
    pub rejected: u32,
    /// 最近一次观测被拒的**机读**原因码（本地化由各端资源负责，L1-007）。
    pub last_reason: Option<String>,
}

impl SlotBelief {
    /// 是否已建立有效信念（有观测或有收窄结果）。
    pub fn has_evidence(&self) -> bool {
        self.observations > 0
            || !self.nature_candidates.is_empty()
            || self.iv_min.is_some()
            || self.speed_min.is_some()
    }
}

/// 单槽输入事实（采集层已抽出；`None` = 该源本帧没给）。
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SlotFact {
    /// 槽号 1..=6（协议槽序）。
    pub slot: u8,
    pub name: Option<String>,
    pub form_uid: Option<String>,
    /// 出场位判定：`Some(true/false)` = 协议 on_field 确证；`None` = 未判定。
    pub on_field: Option<bool>,
    pub hp: Option<i64>,
    pub hp_max: Option<i64>,
    /// 本局技能面（已按 携带面 > 池 > 引擎 > 推测 的优先级由采集层选好）。
    pub skills: Vec<String>,
    pub skills_kind: SkillFaceKind,
    /// 敌方配置信念（我方槽留 `None` = 不适用）。
    pub belief: Option<SlotBelief>,
    // ── v2 扩展（ADR-351 表B；全部可选带默认，P3 由 FFI/Tauri 装配方填充）──
    /// B4·广场源：阵容广场匹配配置（单档完整配置；我方槽 / 无输入留 `None`）。
    /// ivs 值域 = **原始档 {0,7,8,9,10}**——装配方须先把广场 0-60 内部值经
    /// damage-core `raw_iv_from_effective`（stage=5）映射（域外 ⇒ 该维 0 = 未解出）。
    pub plaza_config: Option<EnemyConfigFact>,
    /// B4·反解源：引擎信念解集的配置面投影（性格候选 + 逐维**原始档**区间；
    /// 装配方已完成公式档→原始档映射，见 [`BeliefConfigFact`] 文档）。
    pub belief_config: Option<BeliefConfigFact>,
    /// B5/B12：协议 buff 账（`None` = 采集层没给 ≠ 空账；空账传 `Some(vec![])`）。
    pub buffs: Option<Vec<BuffFact>>,
    /// B1：引擎侧阵亡标记（仅协议 HP 未知时参与「死者不出战」判定；
    /// Android `pet.fainted = liveHp<=0 若已知 else 引擎态` 的引擎半面）。
    pub engine_fainted: Option<bool>,
    /// ADR-452 S2-d：协议死亡终态（`BattleTruth.deaths` 投影；`Some(true)` = 已判死，
    /// 与 HP 无关——死亡原子可能先于 HP 观测）。`None` = 该输入未提供死亡事实。
    pub protocol_dead: Option<bool>,
}

impl SlotFact {
    pub fn new(slot: u8) -> Self {
        Self { slot, skills_kind: SkillFaceKind::None, ..Default::default() }
    }
}

/// 面板输入（各端适配器填）。
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PanelInput {
    pub epoch: u64,
    /// 协议回合号（0x131a；`None` = 本局还没收到）。
    pub turn: Option<u32>,
    /// 引擎是否活跃（决定「无协议 HP 时能否回落引擎值」）。
    pub engine_active: bool,
    pub my: Vec<SlotFact>,
    pub enemy: Vec<SlotFact>,
    /// 用户钉选的焦点槽（`None` = 跟随场上）。
    pub focus: Option<FocusTarget>,
    // ── v2 扩展（ADR-351 表B B1~B9/B12；全部可选带默认 = §6.2 向后兼容，
    //     现有 Kotlin/TS 调用点不改输入 JSON 也能解析）──
    /// B1：引擎侧当前出战下标（0 基；Android `state.myCurrentIdx` 同义）。
    pub engine_active_my: Option<i32>,
    /// B1：引擎侧敌方出战下标（0 基）。
    pub engine_active_enemy: Option<i32>,
    /// B2：敌方当前出战名（速度行匹配键；`None` ⇒ 回落快照已确证的 activeSlot 名）。
    pub enemy_active_name: Option<String>,
    /// B2：E8 速度页行（`None` = 无该源，按空行集处理——TS `?? []` 同效）。
    pub speed_rows: Option<Vec<SpeedRowFact>>,
    /// B2：`staticInfo.speedLine` 敌方条目（适配方预选 isEnemy 行）。
    pub static_speed_enemy: Option<StaticSpeedFact>,
    /// B3：伤害折算行 · per=most/hpPct 口径（技能池窗）。
    pub damage_ratio_rows: Option<Vec<DamagePctFact>>,
    /// B3：伤害折算行 · 敌方 hpMax 口径（HUD 伤害 chips）。
    pub damage_hp_max_rows: Option<Vec<DamagePctFact>>,
    /// B3：受击方 hpMax（`None`/≤0 ⇒ 退百分比显示带 `%`）。
    pub defender_hp_max: Option<i64>,
    /// B6：回合动态（`protocol_rounds_json` 形状 + 名字表；`None` = 未接入）。
    pub rounds: Option<RoundsFact>,
    /// B8：军师建议（引擎推荐动作 + 胜率）。
    pub advisor: Option<AdvisorFact>,
}

/// 单槽呈现结果。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelSlot {
    pub slot: u8,
    pub name: Sourced<String>,
    pub form_uid: Sourced<String>,
    pub on_field: Sourced<bool>,
    pub hp: Sourced<i64>,
    pub hp_max: Sourced<i64>,
    pub skills: Sourced<Vec<String>>,
    pub skills_kind: SkillFaceKind,
    /// 敌方配置信念：`None` = 该侧不适用（我方）；`Some(unknown)` = 适用但未建立。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub belief: Option<Sourced<SlotBelief>>,
    // ── v2 新增（ADR-351 表B）──
    /// B7：占位过滤后的显示面（引擎默认动作 / pak 代号 / `效果#` 不上屏）；
    /// `skills` 未知 ⇒ 同 reason 的 unknown（v1 `skills` 字段行为不变）。
    pub display_skills: Sourced<Vec<String>>,
    /// B5：HP 全行（我方 `2层冻结/85/333` / 敌方 `4层冻结/15%/100%`；显示串字段恒可渲染，
    /// 证据态见 `Sourced` 文档的显示串例外）。
    pub hp_line: Sourced<String>,
    /// B12：buff/印记 displayStyle 分桶（`stat_level` 拆一层 + 其余状态效果桶；
    /// 输入没给账 ⇒ unknown）。
    pub buff_buckets: Sourced<BuffBucketsView>,
    /// ADR-452 S2-d：协议死亡终态（`Some(true)` = 已判死；false/缺省 = 未提供/未死）。
    /// 与 HP 解耦：死亡原子可能先于 HP 观测到达。
    #[serde(default)]
    pub protocol_dead: bool,
}

/// 单侧呈现结果。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelSide {
    pub slots: Vec<PanelSlot>,
    /// 出场槽（1..6）；未判定 ⇒ unknown + `active_unconfirmed`。
    pub active_slot: Sourced<u8>,
    /// 出战位呈现三态（UI 直接分支，禁止解析 `active_slot.reason` 字符串）。
    pub active_state: ActiveState,
    // ── v2 新增（ADR-351 表B）──
    /// B1：出战位显示下标（0 基；`-1` = 死者占位 ⇒ 待换人空态）。
    /// 协议确证优先；未判定时引擎下标指向死者 ⇒ `-1`（CORR-BATTLE-052）。
    pub display_current: Sourced<i32>,
    /// B2：敌方速度区间全行（`速 a~b?`；仅敌方侧出现）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed_line: Option<Sourced<String>>,
    /// B4：敌方配置推断五槽（仅敌方侧出现；行恒在——未解出补 `?`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config_row: Option<Sourced<ConfigRowView>>,
    /// B9：敌方名单是否已揭示（非空名计数 ≥5；仅敌方侧出现）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revealed: Option<Sourced<bool>>,
}

/// 面板快照（唯一上屏真值）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelSnapshot {
    pub schema: String,
    pub epoch: u64,
    pub turn: Sourced<u32>,
    pub my: PanelSide,
    pub enemy: PanelSide,
    /// 面板焦点（钉选 / 跟随场上）；阵亡回落规则已在此处统一裁决。
    pub focus: PanelFocus,
    /// 本版未覆盖/本局缺证据的字段清单（机读码；UI 必须能显示「未知 + 原因」）。
    pub gaps: Vec<String>,
    // ── v2 新增（ADR-351 表B）──
    /// B3①：伤害折算显示行（per=most/hpPct 口径；`text = null` = 该行不显示）。
    pub damage_ratio_lines: Sourced<Vec<DamageLineView>>,
    /// B3②：伤害折算显示行（敌方 hpMax 口径；hpMax≤0 退百分比带 `%`）。
    pub damage_hp_max_lines: Sourced<Vec<DamageLineView>>,
    /// B6：回合动态卡（逐行显示串；空桶显式留痕「（本回合未采集到动作行）」）。
    pub rounds: Sourced<RoundsView>,
    /// B8：军师行（`建议 X · 胜率 Y%`）。
    pub advisor_line: Sourced<String>,
}

/// v1 schema 标识（契约对拍用；改字段必须升版本 + 同步两端 DTO）。
pub const PANEL_SCHEMA_V1: &str = "panel_snapshot/v1";

/// v2 schema 标识（ADR-351 P2：表B B1~B9/B12 + 中文显示串；v1 字段行为不变）。
pub const PANEL_SCHEMA_V2: &str = "panel_snapshot/v2";

/// 组装单槽呈现（v2：side 决定 B5 HP 拼串口径——我方绝对值 / 敌方百分比）。
fn build_slot(fact: &SlotFact, side: PanelSideKey) -> PanelSlot {
    let name = match fact.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(n) => Sourced::exact(n.to_string(), PanelSource::Protocol),
        None => Sourced::unknown("identity_unavailable"),
    };
    let form_uid = match fact.form_uid.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(f) => Sourced::exact(f.to_string(), PanelSource::Protocol),
        // 形态未知不影响名字展示：这是「已知不足」而非「整槽未知」。
        None => Sourced::unknown("form_unavailable"),
    };
    let on_field = match fact.on_field {
        Some(v) => Sourced::exact(v, PanelSource::Protocol),
        None => Sourced::unknown("active_unconfirmed"),
    };
    let hp = match fact.hp {
        Some(v) => Sourced::exact(v, PanelSource::Protocol),
        None => Sourced::unknown("hp_unavailable"),
    };
    let hp_max = match fact.hp_max {
        Some(v) if v > 0 => Sourced::exact(v, PanelSource::Protocol),
        _ => Sourced::unknown("hp_max_unavailable"),
    };
    let skill_source = if fact.skills.is_empty() {
        PanelSource::None
    } else {
        match fact.skills_kind {
            SkillFaceKind::Carried | SkillFaceKind::Pool => PanelSource::Protocol,
            SkillFaceKind::Engine => PanelSource::Engine,
            SkillFaceKind::Assumed => PanelSource::Config,
            SkillFaceKind::None => PanelSource::None,
        }
    };
    let skills = if fact.skills.is_empty() {
        Sourced::unknown("skill_face_unavailable")
    } else {
        Sourced::exact(fact.skills.clone(), skill_source)
    };
    // B7：占位过滤后的显示面（单表 [`crate::placeholder_skills`]；v1 `skills` 不动）。
    let display_skills = if fact.skills.is_empty() {
        Sourced::unknown("skill_face_unavailable")
    } else {
        let filtered: Vec<String> = fact
            .skills
            .iter()
            .filter(|s| !is_placeholder_skill_name(Some(s.as_str())))
            .cloned()
            .collect();
        Sourced::exact(filtered, skill_source)
    };
    // B5：冻结层数 + HP 拼串（buff 账没给 ⇒ 层数 0，Android 空账同效）。
    let buffs = fact.buffs.as_deref().unwrap_or(&[]);
    let frozen = frozen_layers(buffs);
    let (hp_line_text, hp_line_source) = {
        let text = match side {
            PanelSideKey::My => my_hp_line(fact.hp, fact.hp_max, frozen),
            PanelSideKey::Enemy => enemy_hp_line(fact.hp, fact.hp_max, frozen),
        };
        if fact.hp.is_some() {
            (text, PanelSource::Protocol)
        } else {
            // 显示串例外（见 `Sourced` 文档）：占位形态可渲染，但 source=None 标缺证。
            (text, PanelSource::None)
        }
    };
    let hp_line = Sourced {
        value: Some(hp_line_text),
        source: hp_line_source,
        reason: (fact.hp.is_none()).then(|| "hp_unavailable".to_string()),
    };
    // B12：displayStyle 分桶（判定 = 采集层透传的 ADR-255 `displayable`，本处不重写）。
    let buff_buckets = match &fact.buffs {
        Some(rows) => {
            let visible: Vec<&BuffFact> = rows
                .iter()
                .filter(|b| !b.hidden && !b.name.trim().is_empty() && b.displayable)
                .collect();
            let to_row = |b: &BuffFact| BuffRowView {
                label: b.name.clone(),
                stacks: b.stacks,
                category: b.category.clone(),
                buff_id: b.buff_id,
            };
            Sourced::exact(
                BuffBucketsView {
                    stat_levels: visible
                        .iter()
                        .filter(|b| b.display_style.as_deref() == Some("stat_level"))
                        .map(|b| to_row(b))
                        .collect(),
                    status_effects: visible
                        .iter()
                        .filter(|b| b.display_style.as_deref() != Some("stat_level"))
                        .map(|b| to_row(b))
                        .collect(),
                },
                PanelSource::Protocol,
            )
        }
        None => Sourced::unknown("buff_facts_unavailable"),
    };
    // 信念：只对**适用但未建立**的情况出 unknown；我方槽（`None`）不产生噪声。
    let belief = match &fact.belief {
        None => None,
        Some(b) if b.has_evidence() => Some(Sourced::exact(b.clone(), PanelSource::Engine)),
        Some(_) => Some(Sourced::unknown("belief_no_observation")),
    };
    PanelSlot {
        slot: fact.slot,
        name,
        form_uid,
        on_field,
        hp,
        hp_max,
        skills,
        skills_kind: fact.skills_kind,
        belief,
        display_skills,
        hp_line,
        buff_buckets,
        protocol_dead: fact.protocol_dead == Some(true),
    }
}

/// 组装单侧呈现（含出场槽判定 + B1 显示下标回退）。
fn build_side(
    facts: &[SlotFact],
    side: PanelSideKey,
    engine_active_index: Option<i32>,
) -> PanelSide {
    let slots: Vec<PanelSlot> = facts.iter().map(|fact| build_slot(fact, side)).collect();
    // 出场槽：只认 `on_field == Some(true)`，且**死者不作出战**。
    //
    // 2026-11-04（CORR-BATTLE-052 续，与 `battle_truth::push_active_evidence` 同口径）：
    // 协议死亡同帧 / 滞后帧仍可能带 `on_field=true`；旧实现只认 on_field ⇒ 已死宠被写回
    // 出战位（实机：终局面板仍显示「迷迷箱怪 命0」挂在场上）。死亡是终态（L1-019），
    // 故 `hp` 已知且 `<= 0` 的槽不参与出战判定。
    //
    // **hp 未知时不推断**（`None` ≠ 活着，不发明死亡）；此时保持原口径。
    // 若 on_field 候选**全部**阵亡 ⇒ `active_fainted`（进 gaps，不静默降级为「未判定」）。
    // 多只存活命中仍取协议槽序最小者（与 display 同口径）。
    let mut fainted_on_field = false;
    let active = slots
        .iter()
        .filter(|s| {
            if s.on_field.value != Some(true) {
                return false;
            }
            if is_fainted(s) {
                fainted_on_field = true;
                return false;
            }
            true
        })
        .map(|s| s.slot)
        .min();
    let (active_slot, active_state) = match active {
        Some(slot) => (Sourced::exact(slot, PanelSource::Protocol), ActiveState::Confirmed),
        None if fainted_on_field => {
            (Sourced::unknown("active_fainted"), ActiveState::Fainted)
        }
        None => (
            Sourced::unknown("active_unconfirmed"),
            ActiveState::Unconfirmed,
        ),
    };
    // B1：出战位显示下标（Android `resolveDisplayCurrent` 逐字）：
    // ① 协议确证优先（1 基→0 基，夹在 **6 槽显示域**内——Android 名单恒 padded 到 6，
    //    `coerceIn(0, pets.lastIndex=5)` 对槽 1..6 实际不收紧；这里同口径取固定上界 5，
    //    消费端 `getOrNull` 安全读，指向未到名单的槽 = 空占位渲染）；
    // ② 未判定时引擎下标指向**死者** ⇒ `-1`（待换人空态；死亡判据 = 协议 hp 已知且
    //    ≤0，hp 未知时回落引擎阵亡标记——`liveHp<=0 若已知 else 引擎态` 同口径）；
    // ③ 引擎下标越界（对位名单查无此宠，含 padded 占位未到 ⇒ 不视为死者）⇒ 原样返回。
    let display_current = match active_slot.value {
        Some(slot) => {
            Sourced::exact((slot as i32 - 1).clamp(0, 5), PanelSource::Protocol)
        }
        None => match engine_active_index {
            Some(engine_idx) => {
                let pet = if engine_idx >= 0 {
                    facts.get(engine_idx as usize)
                } else {
                    None
                };
                let fainted = match pet {
                    Some(fact) => match fact.hp {
                        Some(hp) => hp <= 0,
                        None => fact.engine_fainted == Some(true),
                    },
                    None => false,
                };
                if pet.is_some() && fainted {
                    Sourced::exact(-1, PanelSource::Engine)
                } else {
                    Sourced::exact(engine_idx, PanelSource::Engine)
                }
            }
            None => Sourced::unknown("engine_active_index_unavailable"),
        },
    };
    PanelSide {
        slots,
        active_slot,
        active_state,
        display_current,
        // 敌方专属行（B2/B4/B9）在 build() 内按输入补齐；我方侧不出现这些键。
        speed_line: None,
        config_row: None,
        revealed: None,
    }
}

/// 焦点裁决（钉选槽不存在 / 已阵亡 ⇒ 回落跟随场上）。
///
/// 规则只在这里实现一次：桌面 ADR-132 L5「钉选槽阵亡自动回落」与 Android 焦点槽回弹
/// 此前各写一份；下沉后两端只渲染 `PanelFocus`（L1-016）。
fn resolve_focus(input: &PanelInput, my: &PanelSide, enemy: &PanelSide) -> PanelFocus {
    let Some(target) = input.focus else {
        return PanelFocus::FollowActive;
    };
    let side = match target.side {
        PanelSideKey::My => my,
        PanelSideKey::Enemy => enemy,
    };
    let Some(slot) = side.slots.iter().find(|s| s.slot == target.slot) else {
        return PanelFocus::FollowActive;
    };
    // 阵亡是终态：钉选不能停在死者身上（但允许钉选**场下存活**的替补）。
    if is_fainted(slot) {
        return PanelFocus::FollowActive;
    }
    PanelFocus::Pinned { side: target.side, slot: target.slot }
}

/// 死亡终态判定：**只认已知 hp**（`None` 不推断，映射 L1-019）。
///
/// 与 `battle_truth` 的 `dead_keys` 是同一语义的两种证据面：
/// - 桌面有死亡原子（`0x1322` death）⇒ `battle_truth` 直接记死；
/// - 面板契约只有 `hp` 事实 ⇒ 用 `hp <= 0` 作死亡证据。
///
/// 二者都遵守「死亡是终态、不得被滞后在场证据复活」；hp 未知时**不发明死亡**。
fn is_fainted(slot: &PanelSlot) -> bool {
    // ADR-452 S2-d：协议死亡终态优先（死亡原子可能先于 HP 观测）；HP≤0 仍作弱判。
    slot.protocol_dead || matches!(slot.hp.value, Some(hp) if hp <= 0)
}

// ─────────────────────────────────────────────────────────────────────────────
// B4 · 双源仲裁（ADR-351 B4 · 用户 2026-11-17 拍板「广场优先、反解收窄后接管」）
//
// 单点 = 本组函数（L1-016：两端〔Android HUD / Windows 面板〕禁止各自仲裁，
// 只渲染 `configRow` 结果）。**不混排**：一行 = 一个完整配置（反解解 or 广场配），
// 禁止性格取一源、个体取另一源拼行。
//
// 优先级（自上而下）：
// 1. 反解已**完全收窄** ⇒ 反解接管（source=engine，reason=`belief_solved`）：
//    信念性格候选恰 1 个 且 个体六维每维区间已知且 min==max（候选坍缩到单值）；
// 2. 否则广场配置（source=plaza，reason=null）：有广场配置即显示；
// 3. 广场与反解**矛盾** ⇒ 不显示错值（source=none，reason=`belief_contradicts_plaza`，
//    全 `?` 行）：信念性格候选非空且不含广场性格，**或**任一维广场值（>0）落在
//    信念该维已知区间 [min,max] 之外；
// 4. 都没有 ⇒ 全 `?`（source=none，reason=`config_unresolved`）。
//
// **显式不做（后续批，触发条件）**：Windows 端 B4 接入（beliefSummary 包络面维持
// 现状、五槽行消费 + mirror 广场数据通道）——待 Windows 侧 PanelInput 装配方落
// `plazaConfig`/`beliefConfig` 双源字段后切快照渲染；B9（敌方未揭示阈值行消费）同批
// 不做。Android 侧本批落地（HUD 配置行已切 `configRow`）。
// ─────────────────────────────────────────────────────────────────────────────

/// 反解是否已**完全收窄**：性格候选恰 1 个 且 六维每维区间已知且坍缩到单值。
/// 部分收窄（如仅 3 维坍缩、其余维无信息）**不算**——仍走广场（用户拍板口径）。
fn belief_solved(b: &BeliefConfigFact) -> bool {
    b.nature_names.len() == 1
        && b
            .iv_ranges
            .iter()
            .all(|(lo, hi)| matches!((lo, hi), (Some(lo), Some(hi)) if lo == hi))
}

/// 广场与反解是否矛盾（两亚型：性格矛盾 / 维度越界，命中任一即矛盾）。
fn belief_contradicts_plaza(b: &BeliefConfigFact, p: &EnemyConfigFact) -> bool {
    // 亚型①性格：信念候选非空 且 广场性格已知 且 候选集不含它。
    if !b.nature_names.is_empty() {
        if let Some(nature) = p.nature_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if !b.nature_names.iter().any(|c| c.trim() == nature) {
                return true;
            }
        }
    }
    // 亚型②维度越界：广场该维有值（>0 = 有主张；0 = 未解出不参与）且信念该维区间
    // 已知，值落在 [min,max] 之外。信念无信息的维（None）不构成矛盾。
    b.iv_ranges.iter().enumerate().any(|(i, (lo, hi))| match (lo, hi) {
        (Some(lo), Some(hi)) => {
            let v = p.ivs.get(i).copied().unwrap_or(0);
            v > 0 && (v < *lo || v > *hi)
        }
        _ => false,
    })
}

/// B4 双源仲裁：返回（选中配置、来源、机读 reason）。
///
/// `Some(cfg)` = 显示该档；`None` = 全 `?` 行（矛盾或双源皆无——由 reason 区分）。
/// 调用方（`build`）拿结果喂 [`config_row`] 成文（结构不变：display/ivSlots/nature±）。
fn arbitrate_config(
    plaza: Option<&EnemyConfigFact>,
    belief: Option<&BeliefConfigFact>,
) -> (Option<EnemyConfigFact>, PanelSource, Option<String>) {
    // ① 反解完全收窄 ⇒ 接管（广场即便存在也不看——收窄解即本局真值）。
    if let Some(b) = belief {
        if belief_solved(b) {
            // solved ⇒ 性格恰 1 个、六维全坍缩（min==max）；理论 unwrap 安全，
            // 但仍按「缺即 0」防御（0 = 该维未解出，不猜）。
            let cfg = EnemyConfigFact {
                nature_name: b.nature_names.first().cloned(),
                ivs: b
                    .iv_ranges
                    .iter()
                    .map(|(lo, _)| lo.unwrap_or(0))
                    .collect(),
            };
            return (Some(cfg), PanelSource::Engine, Some("belief_solved".to_string()));
        }
    }
    // ②/③ 有广场：先查与反解（未收窄的信念）是否矛盾。
    if let Some(p) = plaza {
        if let Some(b) = belief {
            if belief_contradicts_plaza(b, p) {
                // 不显示错值：矛盾 ⇒ 全 ?（哪一源错无法裁决 ⇒ 都不上，L1-019）。
                return (None, PanelSource::None, Some("belief_contradicts_plaza".to_string()));
            }
        }
        return (Some(p.clone()), PanelSource::Plaza, None);
    }
    // ④ 双源皆无（或只有未收窄且无广场的信念）⇒ 全 ?。
    (None, PanelSource::None, Some("config_unresolved".to_string()))
}

/// 面板真值入口（纯函数；v2 = ADR-351 表B B1~B9/B12 + 中文显示串）。
///
/// v1 字段（含 `gaps` 累积逻辑）行为逐字不变；新输入全部可选 ⇒ 旧调用点零改动。
pub fn build(input: &PanelInput) -> PanelSnapshot {
    let turn = match input.turn {
        Some(t) => Sourced::exact(t, PanelSource::Protocol),
        None => Sourced::unknown("turn_unavailable"),
    };
    let my = build_side(&input.my, PanelSideKey::My, input.engine_active_my);
    let mut enemy = build_side(&input.enemy, PanelSideKey::Enemy, input.engine_active_enemy);

    // ── B2：敌方速度区间行（仅敌方侧）──
    // 匹配键：输入显式出战名 > 快照已确证 activeSlot 的名（TS `enemy.activeName ?? ''`）。
    let active_name = input
        .enemy_active_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            enemy
                .active_slot
                .value
                .and_then(|slot| {
                    enemy
                        .slots
                        .iter()
                        .find(|s| s.slot == slot)
                        .and_then(|s| s.name.value.clone())
                })
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty())
        })
        .unwrap_or_default();
    let speed = enemy_speed_line(
        &active_name,
        input.speed_rows.as_deref().unwrap_or(&[]),
        input.static_speed_enemy.as_ref(),
    );
    enemy.speed_line = Some(match speed.evidence {
        SpeedLineEvidence::Rows => Sourced::exact(speed.text, PanelSource::Engine),
        SpeedLineEvidence::Static => Sourced::exact(speed.text, PanelSource::Protocol),
        SpeedLineEvidence::None => Sourced {
            value: Some(speed.text),
            source: PanelSource::None,
            reason: Some("speed_no_evidence".to_string()),
        },
    });

    // ── B4：敌方配置五槽 · 双源仲裁（仅敌方侧；行恒在——未解出补 `?`，2026-11-11
    //    固定槽位制）。对位口径 = Android：仅**已确证**出战槽取配置；仲裁单点 =
    //    `arbitrate_config`（广场优先、反解收窄后接管、矛盾不出错值；见其模块注释）。──
    let active_fact = enemy
        .active_slot
        .value
        .and_then(|slot| input.enemy.iter().find(|f| f.slot == slot));
    let (chosen, source, reason) = arbitrate_config(
        active_fact.and_then(|f| f.plaza_config.as_ref()),
        active_fact.and_then(|f| f.belief_config.as_ref()),
    );
    let cfg_row = config_row(chosen.as_ref());
    enemy.config_row = Some(Sourced { value: Some(cfg_row), source, reason });

    // ── B9：敌方未揭示阈值（名单非空名计数 <5 ⇒ 未揭示；Android
    //    `enemyHiddenByProtocol` 逐字——空名单也按未揭示计，不猜「名单未到」）──
    let named = input
        .enemy
        .iter()
        .filter(|f| f.name.as_deref().map(str::trim).is_some_and(|n| !n.is_empty()))
        .count();
    enemy.revealed = Some(Sourced::exact(named >= 5, PanelSource::Protocol));

    let mut gaps = Vec::new();
    if !turn.is_known() {
        gaps.push("turn_unavailable".to_string());
    }
    for (side_name, side) in [("my", &my), ("enemy", &enemy)] {
        if !side.active_slot.is_known() {
            // 缺口码跟随实际原因：`active_unconfirmed`（没证据）/ `active_fainted`
            // （有在场证据但该宠已阵亡，终态不回滚）。硬编码成 unconfirmed 会让
            // 「死者占位」看起来像「名单未到」，用户无法区分（CORR-BATTLE-052 续）。
            let reason = side
                .active_slot
                .reason
                .as_deref()
                .unwrap_or("active_unconfirmed");
            gaps.push(format!("{side_name}:{reason}"));
        }
        for slot in &side.slots {
            if !slot.name.is_known() {
                gaps.push(format!("{side_name}:{}:identity_unavailable", slot.slot));
            }
            if !slot.skills.is_known() {
                gaps.push(format!("{side_name}:{}:skill_face_unavailable", slot.slot));
            }
            // 信念「适用但未建立」才记缺口（我方槽根本没有信念，不算缺口）。
            if matches!(&slot.belief, Some(b) if !b.is_known()) {
                gaps.push(format!("{side_name}:{}:belief_no_observation", slot.slot));
            }
        }
    }
    let focus = resolve_focus(input, &my, &enemy);

    // ── B3：伤害折算两口径（`text = None` = 该行不显示——调用方跳过）──
    let damage_ratio_lines = match &input.damage_ratio_rows {
        Some(rows) => Sourced::exact(
            rows.iter()
                .map(|r| DamageLineView { name: r.name.clone(), text: damage_range_by_ratio(r) })
                .collect::<Vec<_>>(),
            PanelSource::Engine,
        ),
        None => Sourced::unknown("damage_rows_unavailable"),
    };
    let defender_hp_max = input.defender_hp_max.unwrap_or(0);
    let damage_hp_max_lines = match &input.damage_hp_max_rows {
        Some(rows) => Sourced::exact(
            rows.iter()
                .map(|r| DamageLineView {
                    name: r.name.clone(),
                    text: damage_range_by_hp_max(r, defender_hp_max),
                })
                .collect::<Vec<_>>(),
            PanelSource::Engine,
        ),
        None => Sourced::unknown("damage_rows_unavailable"),
    };

    // ── B6：回合动态逐行文案（输入缺 ⇒ unknown，不造空回合）──
    let rounds = match &input.rounds {
        Some(fact) => Sourced::exact(build_rounds_view(fact), PanelSource::Protocol),
        None => Sourced::unknown("rounds_unavailable"),
    };

    // ── B8：军师行（动作空白 = 无建议行；胜率缺 ⇒ `—`）──
    let advisor_line = match &input.advisor {
        Some(a) => match advisor_line_text(a) {
            Some(text) => Sourced::exact(text, PanelSource::Engine),
            None => Sourced::unknown("advisor_no_action"),
        },
        None => Sourced::unknown("advisor_unavailable"),
    };

    PanelSnapshot {
        schema: PANEL_SCHEMA_V2.to_string(),
        epoch: input.epoch,
        turn,
        my,
        enemy,
        focus,
        gaps,
        damage_ratio_lines,
        damage_hp_max_lines,
        rounds,
        advisor_line,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slot(name: &str, on_field: Option<bool>, hp: Option<i64>) -> SlotFact {
        SlotFact {
            slot: 1,
            name: Some(name.to_string()),
            form_uid: Some("f-1".to_string()),
            on_field,
            hp,
            hp_max: hp.map(|_| 400),
            skills: vec!["撞击".to_string()],
            skills_kind: SkillFaceKind::Carried,
            belief: None,
            plaza_config: None,
            belief_config: None,
            buffs: None,
            engine_fainted: None,
            protocol_dead: None,
        }
    }

    #[test]
    fn exact_fields_carry_protocol_source() {
        let input = PanelInput {
            epoch: 1,
            turn: Some(3),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), Some(320))],
            // 双方各有一只在场：完整快照（`Some(false)` 只表示该槽不在场，
            // 敌方若整侧没有在场证据会如实进 gaps，那是另一条用例）。
            enemy: vec![slot("花衣蝶", Some(true), Some(210))],
            ..Default::default()
        };
        let snap = build(&input);
        // v2（ADR-351 P2）：schema 升版；v1 字段行为不变（本用例其余断言即 v1 行为锁）。
        assert_eq!(snap.schema, PANEL_SCHEMA_V2);
        assert_eq!(snap.turn.value, Some(3));
        assert_eq!(snap.turn.source, PanelSource::Protocol);
        assert_eq!(snap.my.active_slot.value, Some(1));
        assert_eq!(snap.my.slots[0].hp.value, Some(320));
        assert_eq!(snap.my.slots[0].skills.source, PanelSource::Protocol);
        assert!(snap.gaps.is_empty(), "全部已知时不应有缺口: {:?}", snap.gaps);
    }

    #[test]
    fn unknown_fields_carry_reason_not_guess() {
        // 敌方名单未到 + 出场未判定：必须显式 unknown，且**不得**回落槽 1。
        let input = PanelInput {
            epoch: 1,
            turn: None,
            engine_active: true,
            my: vec![slot("迪莫", None, None)],
            enemy: vec![SlotFact::new(1)],
            ..Default::default()
        };
        let snap = build(&input);
        assert_eq!(snap.turn.value, None);
        assert_eq!(snap.turn.reason.as_deref(), Some("turn_unavailable"));
        assert_eq!(snap.enemy.active_slot.value, None);
        assert_eq!(snap.enemy.active_slot.reason.as_deref(), Some("active_unconfirmed"));
        assert_eq!(snap.enemy.slots[0].name.reason.as_deref(), Some("identity_unavailable"));
        assert!(snap.gaps.contains(&"turn_unavailable".to_string()));
        assert!(snap.gaps.contains(&"enemy:1:identity_unavailable".to_string()));
    }

    #[test]
    fn assumed_skill_face_is_config_source_not_protocol() {
        // ADR-263：推测面必须标 Config（UI 可显示「推测」），不得冒充协议真值。
        let mut fact = slot("迪莫", Some(true), Some(100));
        fact.skills_kind = SkillFaceKind::Assumed;
        let snap = build(&PanelInput { epoch: 1, turn: Some(1), engine_active: true, my: vec![fact], enemy: vec![], ..Default::default() });
        assert_eq!(snap.my.slots[0].skills.source, PanelSource::Config);
        assert_eq!(snap.my.slots[0].skills_kind, SkillFaceKind::Assumed);
    }

    #[test]
    fn multiple_on_field_takes_lowest_slot() {
        let mut a = slot("A", Some(false), Some(1));
        a.slot = 1;
        let mut b = slot("B", Some(true), Some(2));
        b.slot = 3;
        let mut c = slot("C", Some(true), Some(3));
        c.slot = 5;
        let snap = build(&PanelInput { epoch: 1, turn: Some(2), engine_active: true, my: vec![a, b, c], enemy: vec![], ..Default::default() });
        assert_eq!(snap.my.active_slot.value, Some(3), "多只 on_field 时取槽序最小，不取帧序");
    }

    /// 2026-11-04（CORR-BATTLE-052 续）：**死者不得占出战位**。
    ///
    /// 实机形态：死亡原子把 HP 打到 0，但同帧/滞后一帧的 wrapper 仍带 `on_field=true`
    /// ⇒ 旧实现把死者写回 activeSlot，终局面板仍显「迷迷箱怪 命0」挂场上。
    #[test]
    fn fainted_pet_cannot_claim_active_slot() {
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(22),
            engine_active: true,
            my: vec![slot("迷迷箱怪", Some(true), Some(0))],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(snap.my.active_slot.value, None, "hp=0 的在场证据不成立");
        assert_eq!(
            snap.my.active_slot.reason.as_deref(),
            Some("active_fainted"),
            "原因必须是阵亡，不能混成「未判定」"
        );
        assert!(
            snap.gaps.contains(&"my:active_fainted".to_string()),
            "缺口条要能区分「死者占位」与「名单未到」: {:?}",
            snap.gaps
        );
    }

    /// 阵亡候选不得遮蔽存活候选：两槽都报 on_field 时取**存活**那只。
    #[test]
    fn fainted_slot_does_not_shadow_living_candidate() {
        let mut dead = slot("死者", Some(true), Some(0));
        dead.slot = 1;
        let mut alive = slot("存活", Some(true), Some(210));
        alive.slot = 4;
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(9),
            engine_active: true,
            my: vec![dead, alive],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(snap.my.active_slot.value, Some(4));
        assert!(
            !snap.gaps.contains(&"my:active_fainted".to_string()),
            "存在存活候选时不应报阵亡缺口: {:?}",
            snap.gaps
        );
    }

    /// hp 未知**不得**推断死亡（L1-019：不知道 ≠ 活着，也不等于死了）。
    #[test]
    fn unknown_hp_is_not_inferred_as_fainted() {
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), None)],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(snap.my.active_slot.value, Some(1), "hp 未知时保持原 on_field 口径");
        assert_eq!(snap.my.active_slot.reason, None);
    }

    /// 契约形状锁定（P3.1 雏形；v2 升版 2026-11-17）：同一输入 ⇒ 同一 JSON 结构。
    ///
    /// 为什么对拍 JSON 片段而不是只断言字段值：面板消费的是**键名与嵌套结构**，
    /// 任何一次改名/改嵌套都必须显式改这条 golden（= 强制走契约升版流程）。
    #[test]
    fn snapshot_json_shape_is_stable() {
        let mut enemy = SlotFact::new(1);
        enemy.name = Some("花衣蝶".into());
        enemy.on_field = Some(false);
        let input = PanelInput {
            epoch: 1,
            turn: Some(2),
            engine_active: false,
            my: vec![slot("迪莫", Some(true), Some(300))],
            enemy: vec![enemy],
            ..Default::default()
        };
        let json = serde_json::to_string(&build(&input)).unwrap();
        assert!(json.starts_with("{\"schema\":\"panel_snapshot/v2\""), "{json}");
        // 焦点与出战态是 2026-11-07 新增的机读语义：UI 禁止再解析 reason 字符串，
        // 故键名/取值必须锁进 golden（改名 = 强制走契约升版）。
        assert!(json.contains("\"focus\":{\"kind\":\"followActive\"}"), "{json}");
        assert!(json.contains("\"activeState\":\"confirmed\""), "{json}");
        assert!(
            json.contains("\"activeSlot\":{\"value\":1,\"source\":\"protocol\",\"reason\":null}"),
            "{json}"
        );
        assert!(json.contains("\"gaps\":["), "{json}");
        // 未判定侧必须是 null + 原因码，不得出现「槽 1 兜底」
        assert!(
            json.contains(
                "\"activeSlot\":{\"value\":null,\"source\":\"none\",\"reason\":\"active_unconfirmed\"}"
            ),
            "{json}"
        );
    }

    #[test]
    fn empty_skills_marks_gap() {
        let mut fact = SlotFact::new(2);
        fact.name = Some("X".into());
        fact.on_field = Some(false);
        let snap = build(&PanelInput { epoch: 1, turn: Some(1), engine_active: false, my: vec![fact], enemy: vec![], ..Default::default() });
        assert_eq!(snap.my.slots[0].skills.value, None);
        assert!(snap.gaps.contains(&"my:2:skill_face_unavailable".to_string()));
    }

    // ── 焦点（L0.7）──

    fn enemy_slot(slot: u8, hp: Option<i64>) -> SlotFact {
        let mut fact = SlotFact::new(slot);
        fact.name = Some(format!("敌{slot}"));
        fact.on_field = Some(false);
        fact.hp = hp;
        fact.hp_max = hp.map(|_| 400);
        fact
    }

    #[test]
    fn focus_defaults_to_follow_active() {
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), Some(300))],
            enemy: vec![enemy_slot(2, Some(200))],
            ..Default::default()
        });
        assert_eq!(snap.focus, PanelFocus::FollowActive);
    }

    #[test]
    fn pinned_focus_on_bench_slot_is_kept() {
        // 钉选替补（不在场、但活着）是合法用法：Windows 允许查任意敌方槽。
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), Some(300))],
            enemy: vec![enemy_slot(2, Some(200))],
            focus: Some(FocusTarget { side: PanelSideKey::Enemy, slot: 2 }),
            ..Default::default()
        });
        assert_eq!(
            snap.focus,
            PanelFocus::Pinned { side: PanelSideKey::Enemy, slot: 2 }
        );
    }

    #[test]
    fn pinned_focus_falls_back_when_target_fainted() {
        // ADR-132 L5：钉选槽阵亡 ⇒ 自动回落跟随场上（规则只在 Rust 一处实现）。
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), Some(300))],
            enemy: vec![enemy_slot(2, Some(0))],
            focus: Some(FocusTarget { side: PanelSideKey::Enemy, slot: 2 }),
            ..Default::default()
        });
        assert_eq!(snap.focus, PanelFocus::FollowActive);
    }

    #[test]
    fn pinned_focus_falls_back_when_slot_absent() {
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), Some(300))],
            enemy: vec![enemy_slot(2, Some(200))],
            focus: Some(FocusTarget { side: PanelSideKey::Enemy, slot: 5 }),
            ..Default::default()
        });
        assert_eq!(snap.focus, PanelFocus::FollowActive, "槽不在名单 ⇒ 回落，不悬空钉选");
    }

    // ── 信念（L0.4）──

    #[test]
    fn belief_with_evidence_is_engine_sourced() {
        let mut enemy = enemy_slot(2, Some(200));
        enemy.belief = Some(SlotBelief {
            nature_candidates: vec!["固执".into()],
            iv_min: Some(12),
            iv_max: Some(20),
            speed_min: Some(88),
            speed_max: Some(104),
            observations: 2,
            contradictions: 1,
            rejected: 0,
            last_reason: None,
        });
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(3),
            engine_active: true,
            my: vec![],
            enemy: vec![enemy],
            ..Default::default()
        });
        let belief = snap.enemy.slots[0].belief.as_ref().expect("敌方槽应带信念");
        assert_eq!(belief.source, PanelSource::Engine);
        assert_eq!(belief.value.as_ref().unwrap().speed_max, Some(104));
        assert!(
            !snap.gaps.iter().any(|g| g.ends_with("belief_no_observation")),
            "有观测时不应报信念缺口: {:?}",
            snap.gaps
        );
    }

    #[test]
    fn belief_without_evidence_is_unknown_and_gapped() {
        let mut enemy = enemy_slot(2, Some(200));
        enemy.belief = Some(SlotBelief::default());
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(3),
            engine_active: true,
            my: vec![],
            enemy: vec![enemy],
            ..Default::default()
        });
        let belief = snap.enemy.slots[0].belief.as_ref().expect("适用即出现");
        assert_eq!(belief.value, None);
        assert_eq!(belief.reason.as_deref(), Some("belief_no_observation"));
        assert!(snap.gaps.contains(&"enemy:2:belief_no_observation".to_string()));
    }

    #[test]
    fn my_side_never_reports_belief_gap() {
        // 我方配置是已知的，不存在「信念」这回事 ⇒ 不出现字段、不出现缺口。
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), Some(300))],
            enemy: vec![enemy_slot(2, Some(200))],
            ..Default::default()
        });
        assert!(snap.my.slots[0].belief.is_none());
        assert!(!snap.gaps.iter().any(|g| g.starts_with("my:") && g.contains("belief")));
    }

    // ── 出战态（L0.5）──

    #[test]
    fn active_state_distinguishes_fainted_from_unconfirmed() {
        let confirmed = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), Some(100))],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(confirmed.my.active_state, ActiveState::Confirmed);

        let unconfirmed = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", None, Some(100))],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(unconfirmed.my.active_state, ActiveState::Unconfirmed);

        let fainted = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), Some(0))],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(fainted.my.active_state, ActiveState::Fainted);
    }

    // ══ v2（ADR-351 P2 · 2026-11-17）：表B B1~B9/B12 快照级 golden ══

    fn buff(name: &str, stacks: i32, style: Option<&str>, visible: bool) -> crate::panel_display::BuffFact {
        crate::panel_display::BuffFact {
            name: name.into(),
            stacks,
            display_style: style.map(str::to_string),
            hidden: !visible,
            displayable: visible,
            ..Default::default()
        }
    }

    /// B1：协议确证优先，1 基槽号 → 0 基下标（含名单范围夹取）。
    #[test]
    fn v2_display_current_protocol_confirmed_wins() {
        let mut a1 = slot("替补一", Some(false), Some(300));
        a1.slot = 1;
        let mut a2 = slot("替补二", Some(false), Some(300));
        a2.slot = 2;
        let mut a3 = slot("迪莫", Some(true), Some(300));
        a3.slot = 3;
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(2),
            engine_active: true,
            my: vec![a1, a2, a3],
            enemy: vec![],
            engine_active_my: Some(0),
            ..Default::default()
        });
        let dc = &snap.my.display_current;
        assert_eq!(dc.value, Some(2), "协议槽 3 ⇒ 显示下标 2（引擎下标 0 不参与）");
        assert_eq!(dc.source, PanelSource::Protocol);
        // 越界夹取：协议槽 6 但名单只有 3 只 ⇒ 夹到最后一只（Kotlin coerceIn 同口径）
        let mut b1 = slot("A", Some(false), Some(1));
        b1.slot = 1;
        let mut b2 = slot("B", Some(true), Some(1));
        b2.slot = 4;
        let mut b3 = slot("C", Some(false), Some(1));
        b3.slot = 6;
        let mut b3b = b3.clone();
        b3b.slot = 6;
        let snap2 = build(&PanelInput {
            epoch: 1,
            turn: Some(2),
            engine_active: true,
            my: vec![b1, b2, b3b],
            enemy: vec![],
            ..Default::default()
        });
        // 槽4 ⇒ (4-1)=3；显示域固定 6 槽（Android padded 名单）⇒ 不按实到 3 只收紧
        assert_eq!(snap2.my.display_current.value, Some(3));
    }

    /// B1：协议未判定 + 引擎下标指向死者 ⇒ `-1`（CORR-BATTLE-052 续）。
    #[test]
    fn v2_display_current_engine_fainted_gives_minus_one() {
        let dead = slot("迷迷箱怪", None, Some(0)); // 无 on_field 证据 + hp=0
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(9),
            engine_active: true,
            my: vec![dead],
            enemy: vec![],
            engine_active_my: Some(0),
            ..Default::default()
        });
        assert_eq!(snap.my.active_slot.value, None);
        assert_eq!(snap.my.display_current.value, Some(-1), "引擎下标指向死者 ⇒ 待换人空态");
        assert_eq!(snap.my.display_current.source, PanelSource::Engine);
    }

    /// B1：hp 未知时回落引擎阵亡标记（`liveHp<=0 若已知 else 引擎态`）；两档极性。
    #[test]
    fn v2_display_current_engine_fainted_flag_both_polarities() {
        let mut alive = slot("迪莫", None, None);
        alive.engine_fainted = Some(false);
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![alive],
            enemy: vec![],
            engine_active_my: Some(0),
            ..Default::default()
        });
        assert_eq!(snap.my.display_current.value, Some(0), "hp 未知 + 引擎未标阵亡 ⇒ 引擎下标原样");

        let mut flagged = slot("迷迷箱怪", None, None);
        flagged.engine_fainted = Some(true);
        let snap2 = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![flagged],
            enemy: vec![],
            engine_active_my: Some(0),
            ..Default::default()
        });
        assert_eq!(snap2.my.display_current.value, Some(-1), "hp 未知 + 引擎标阵亡 ⇒ -1");
    }

    /// B1：引擎下标缺席 ⇒ unknown（适配层未接，不猜）；协议缺席 + 引擎下标越界 ⇒ 原样。
    #[test]
    fn v2_display_current_unknown_and_out_of_range_passthrough() {
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", None, Some(100))],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(snap.my.display_current.value, None);
        assert_eq!(
            snap.my.display_current.reason.as_deref(),
            Some("engine_active_index_unavailable")
        );

        let snap2 = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", None, Some(100))],
            enemy: vec![],
            engine_active_my: Some(9),
            ..Default::default()
        });
        assert_eq!(snap2.my.display_current.value, Some(9), "引擎下标越界 ⇒ 原样透传（消费端 getOrNull 安全）");
    }

    /// B7：display_skills 过滤占位名（单表消费）；v1 `skills` 原样保留。
    #[test]
    fn v2_display_skills_filter_keeps_v1_skills_intact() {
        let mut fact = slot("迪莫", Some(true), Some(100));
        fact.skills = vec!["撞击".into(), "水1".into(), "火焰喷发".into(), "效果#12".into()];
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![fact],
            enemy: vec![],
            ..Default::default()
        });
        let slot0 = &snap.my.slots[0];
        // v1 字段：一行不改
        assert_eq!(slot0.skills.value.as_ref().unwrap().len(), 4);
        // v2 显示面：占位过滤
        assert_eq!(
            slot0.display_skills.value.as_ref().unwrap(),
            &vec!["火焰喷发".to_string()]
        );
        assert_eq!(slot0.display_skills.source, PanelSource::Protocol);
        // 空技能面 ⇒ 与 v1 同 reason 的 unknown
        let mut empty = SlotFact::new(2);
        empty.on_field = Some(false);
        let snap2 = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![empty],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(snap2.my.slots[0].display_skills.reason.as_deref(), Some("skill_face_unavailable"));
    }

    /// B9：敌方未揭示阈值（非空名计数 <5 ⇒ 未揭示；空名单也按未揭示计）。
    #[test]
    fn v2_enemy_revealed_threshold_at_five() {
        let five: Vec<SlotFact> = (1..=5)
            .map(|i| {
                let mut f = SlotFact::new(i);
                f.name = Some(format!("敌{i}"));
                f
            })
            .collect();
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![],
            enemy: five.clone(),
            ..Default::default()
        });
        assert_eq!(snap.enemy.revealed.as_ref().unwrap().value, Some(true), "5 非空名 ⇒ 已揭示");

        let mut four = five.clone();
        four.truncate(4);
        four.push(SlotFact::new(5)); // 空名槽不计
        let snap2 = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![],
            enemy: four,
            ..Default::default()
        });
        assert_eq!(snap2.enemy.revealed.as_ref().unwrap().value, Some(false), "4 非空名 <5 ⇒ 未揭示");

        let snap3 = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(snap3.enemy.revealed.as_ref().unwrap().value, Some(false), "空名单 ⇒ 未揭示（协议口径，不猜「名单未到」）");
        // 我方侧不出现该键
        assert!(snap3.my.revealed.is_none());
    }

    /// B12：displayStyle 分桶（stat_level 拆一层；hidden/不可显示/空名过滤；缺账 unknown）。
    #[test]
    fn v2_buff_buckets_split_and_filter() {
        let mut fact = slot("迪莫", Some(true), Some(100));
        fact.buffs = Some(vec![
            buff("萌化", -2, Some("stat_level"), true),
            buff("冻结", 2, Some("status"), true),
            buff("毒丝印记", 3, None, true),
            buff("隐藏效果", 1, None, false),          // hidden/不可显示
            buff("", 1, None, true),                    // 空名
        ]);
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![fact],
            enemy: vec![],
            ..Default::default()
        });
        let buckets = snap.my.slots[0].buff_buckets.value.as_ref().unwrap();
        assert_eq!(buckets.stat_levels.len(), 1);
        assert_eq!(buckets.stat_levels[0].label, "萌化");
        assert_eq!(buckets.stat_levels[0].stacks, -2);
        assert_eq!(buckets.status_effects.len(), 2, "冻结 + 毒丝印记；隐藏/空名被滤");
        assert_eq!(snap.my.slots[0].buff_buckets.source, PanelSource::Protocol);

        // 缺账（None ≠ 空账）⇒ unknown，不猜
        let plain = slot("花衣蝶", Some(true), Some(100));
        let snap2 = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![plain],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(snap2.my.slots[0].buff_buckets.reason.as_deref(), Some("buff_facts_unavailable"));
    }

    /// B5：快照级 HP 拼串（buff 账进 PanelInput ⇒ 冻结前缀）。
    #[test]
    fn v2_hp_line_with_freeze_prefix() {
        let mut my = slot("迪莫", Some(true), Some(85));
        my.hp_max = Some(333);
        my.buffs = Some(vec![buff("冻结", 2, None, true)]);
        let mut enemy = SlotFact::new(1);
        enemy.name = Some("乌拉塔".into());
        enemy.on_field = Some(true);
        enemy.hp = Some(50);
        enemy.hp_max = Some(333);
        enemy.buffs = Some(vec![buff("冰冻", 4, None, true)]);
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![my],
            enemy: vec![enemy],
            ..Default::default()
        });
        assert_eq!(snap.my.slots[0].hp_line.value.as_deref(), Some("2层冻结/85/333"));
        assert_eq!(snap.my.slots[0].hp_line.source, PanelSource::Protocol);
        assert_eq!(snap.enemy.slots[0].hp_line.value.as_deref(), Some("4层冻结/15%/100%"));
        // hp 缺 ⇒ 显示串占位 + source=None（显示串例外）
        let unknown_hp = SlotFact::new(2);
        let snap2 = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![unknown_hp],
            enemy: vec![],
            ..Default::default()
        });
        let hp_line = &snap2.my.slots[0].hp_line;
        assert_eq!(hp_line.value.as_deref(), Some("—"));
        assert_eq!(hp_line.source, PanelSource::None);
        assert_eq!(hp_line.reason.as_deref(), Some("hp_unavailable"));
    }

    /// B2：快照级速度行（证据档 → source；全缺 → `速 —` + reason）。
    #[test]
    fn v2_speed_line_sources_and_dash() {
        let mut enemy = SlotFact::new(1);
        enemy.name = Some("乌拉塔".into());
        enemy.on_field = Some(true);
        enemy.hp = Some(100);
        enemy.hp_max = Some(400);
        let input = PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![],
            enemy: vec![enemy],
            speed_rows: Some(vec![crate::panel_display::SpeedRowFact {
                enemy_name: Some("乌拉塔".into()),
                enemy_obs_min: Some(88.2),
                enemy_obs_max: Some(104.4),
                ..Default::default()
            }]),
            ..Default::default()
        };
        let snap = build(&input);
        let line = snap.enemy.speed_line.as_ref().unwrap();
        assert_eq!(line.value.as_deref(), Some("速 88~104"));
        assert_eq!(line.source, PanelSource::Engine);
        // activeName 匹配键回落：无 enemy_active_name 时用已确证 activeSlot 名
        let dash = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![],
            enemy: vec![],
            ..Default::default()
        });
        let dl = dash.enemy.speed_line.as_ref().unwrap();
        assert_eq!(dl.value.as_deref(), Some("速 —"));
        assert_eq!(dl.source, PanelSource::None);
        assert_eq!(dl.reason.as_deref(), Some("speed_no_evidence"));
        // 我方侧不出现该键
        assert!(dash.my.speed_line.is_none());
    }

    /// B4：双源仲裁测试组（ADR-351 B4 · 2026-11-17 用户拍板「广场优先、反解收窄后接管」）。
    /// 四分支各至少 1 例 + 矛盾两亚型 + 部分收窄仍走广场；值域恒原始档 {0,7,8,9,10}。
    mod b4_arbitration {
        use super::*;
        use crate::panel_display::{BeliefConfigFact, EnemyConfigFact};

        fn plaza(nature: Option<&str>, ivs: &[i32]) -> EnemyConfigFact {
            EnemyConfigFact {
                nature_name: nature.map(str::to_string),
                ivs: ivs.to_vec(),
            }
        }

        /// 六维区间速构（全维已知；None 维用例直接改 `iv_ranges[i]`）。
        fn belief(natures: &[&str], ranges: [(i32, i32); 6]) -> BeliefConfigFact {
            BeliefConfigFact {
                nature_names: natures.iter().map(|s| s.to_string()).collect(),
                iv_ranges: ranges.map(|(lo, hi)| (Some(lo), Some(hi))),
            }
        }

        fn enemy_slot_with(plaza: Option<EnemyConfigFact>, belief: Option<BeliefConfigFact>) -> SlotFact {
            let mut e = SlotFact::new(1);
            e.name = Some("乌拉塔".into());
            e.on_field = Some(true);
            e.hp = Some(100);
            e.hp_max = Some(400);
            e.plaza_config = plaza;
            e.belief_config = belief;
            e
        }

        fn build_row(plaza: Option<EnemyConfigFact>, belief: Option<BeliefConfigFact>) -> (String, PanelSource, Option<String>, String) {
            let snap = build(&PanelInput {
                epoch: 1,
                turn: Some(1),
                engine_active: true,
                my: vec![slot("迪莫", Some(true), Some(300))],
                enemy: vec![enemy_slot_with(plaza, belief)],
                ..Default::default()
            });
            let row = snap.enemy.config_row.as_ref().unwrap();
            (
                row.value.as_ref().unwrap().display.clone(),
                row.source,
                row.reason.clone(),
                serde_json::to_string(row).unwrap(),
            )
        }

        /// 分支②：只有广场（无信念）⇒ plaza 直显（source=plaza、reason=null）。
        #[test]
        fn branch2_plaza_only_shows_plaza() {
            let (display, source, reason, _) =
                build_row(Some(plaza(Some("固执"), &[8, 7, 9, 0, 0, 0])), None);
            assert_eq!(display, "物攻+/魔攻-｜生命8 物攻7 魔攻9");
            assert_eq!(source, PanelSource::Plaza);
            assert_eq!(reason, None);
        }

        /// 分支②（信念在场但不矛盾、未收窄）⇒ 仍广场（含区间覆盖广场值的相容形）。
        #[test]
        fn branch2_plaza_shows_even_with_compatible_belief() {
            // 信念区间 [7,9] 覆盖广场生命 8 ⇒ 相容；性格候选含广场性格 ⇒ 相容。
            let b = BeliefConfigFact {
                nature_names: vec!["固执".into(), "胆小".into()],
                iv_ranges: [(Some(7), Some(9)); 6],
            };
            let (display, source, reason, _) =
                build_row(Some(plaza(Some("固执"), &[8, 0, 0, 0, 0, 0])), Some(b));
            assert_eq!(display, "物攻+/魔攻-｜生命8 ? ?");
            assert_eq!(source, PanelSource::Plaza);
            assert_eq!(reason, None);
        }

        /// 分支①：反解完全收窄 ⇒ 接管（source=engine、reason=belief_solved），
        /// 广场存在且不同也照样接管（收窄解即本局真值）。
        #[test]
        fn branch1_solved_belief_takes_over_even_with_plaza() {
            let solved = belief(&["固执"], [(8, 8), (7, 7), (9, 9), (0, 0), (0, 0), (0, 0)]);
            let (display, source, reason, _) = build_row(
                Some(plaza(Some("胆小"), &[0, 0, 0, 0, 0, 10])),
                Some(solved),
            );
            assert_eq!(display, "物攻+/魔攻-｜生命8 物攻7 魔攻9");
            assert_eq!(source, PanelSource::Engine);
            assert_eq!(reason.as_deref(), Some("belief_solved"));
        }

        /// 分支①（值域）：收窄解维值 0 = 合法原始档位（未加该维），显示层按
        /// 「该维未解出」不占槽（EnemyConfigFact.ivs 0 语义），不造 `?` 之外的值。
        #[test]
        fn branch1_solved_zero_dims_render_no_slot() {
            let solved = belief(&["固执"], [(8, 8), (7, 7), (0, 0), (0, 0), (0, 0), (0, 0)]);
            let (display, source, _, _) = build_row(None, Some(solved));
            // ivs [8,7,0,0,0,0]：两维解出 + 第三槽 ?（0 维不占槽，2026-11-11 固定槽位制）。
            assert_eq!(display, "物攻+/魔攻-｜生命8 物攻7 ?");
            assert_eq!(source, PanelSource::Engine);
        }

        /// 分支③亚型①：性格矛盾（信念候选非空且不含广场性格）⇒ 全 ? 不显错值。
        #[test]
        fn branch3_nature_contradiction_suppresses_plaza() {
            let b = belief(&["胆小"], [(7, 10); 6]); // 全维宽松（区间均覆盖广场值）
            let (display, source, reason, _) =
                build_row(Some(plaza(Some("固执"), &[8, 0, 0, 0, 0, 0])), Some(b));
            assert_eq!(display, "?/?｜? ? ?");
            assert_eq!(source, PanelSource::None);
            assert_eq!(reason.as_deref(), Some("belief_contradicts_plaza"));
        }

        /// 分支③亚型②：维度越界（广场值落在信念该维已知区间外）⇒ 全 ?。
        #[test]
        fn branch3_dim_out_of_range_contradiction() {
            // 信念速度区间 [7,8]，广场速度 = 10 ⇒ 越界矛盾。
            let mut b = belief(&["固执", "胆小"], [(0, 10); 6]);
            b.iv_ranges[5] = (Some(7), Some(8));
            let (display, source, reason, _) =
                build_row(Some(plaza(Some("固执"), &[0, 0, 0, 0, 0, 10])), Some(b.clone()));
            assert_eq!(display, "?/?｜? ? ?");
            assert_eq!(source, PanelSource::None);
            assert_eq!(reason.as_deref(), Some("belief_contradicts_plaza"));
            // 边界值：广场值 == 区间端点 7 ⇒ 含端点不越界 ⇒ 广场直显。
            let (display2, source2, _, _) =
                build_row(Some(plaza(Some("固执"), &[0, 0, 0, 0, 0, 7])), Some(b));
            assert_eq!(display2, "物攻+/魔攻-｜速度7 ? ?");
            assert_eq!(source2, PanelSource::Plaza);
        }

        /// 分支③不触发：广场无主张面（性格空 + 该维 0）不构成矛盾——矛盾只看
        /// **双方都有主张**且互斥的维度；广场全无主张 ⇒ 仍按广场显示（内容全 ?）。
        #[test]
        fn branch3_plaza_zero_dim_makes_no_claim() {
            let b = belief(&["胆小"], [(7, 8); 6]);
            let (display, source, reason, _) =
                build_row(Some(plaza(None, &[0, 0, 0, 0, 0, 0])), Some(b));
            assert_eq!(display, "?/?｜? ? ?");
            assert_eq!(source, PanelSource::Plaza);
            assert_eq!(reason, None);
        }

        /// 部分收窄（3 维坍缩、其余维无信息）**不算**完全收窄 ⇒ 仍走广场。
        #[test]
        fn partially_narrowed_belief_still_shows_plaza() {
            let mut b = BeliefConfigFact {
                nature_names: vec!["固执".into(), "胆小".into()],
                iv_ranges: [(None, None); 6],
            };
            b.iv_ranges[0] = (Some(8), Some(8));
            b.iv_ranges[1] = (Some(7), Some(7));
            b.iv_ranges[2] = (Some(9), Some(9));
            let (display, source, reason, _) =
                build_row(Some(plaza(Some("固执"), &[0, 0, 0, 0, 0, 9])), Some(b));
            assert_eq!(display, "物攻+/魔攻-｜速度9 ? ?");
            assert_eq!(source, PanelSource::Plaza);
            assert_eq!(reason, None);
        }

        /// 分支④：双源皆无 ⇒ 全 ? + config_unresolved（含「只有未收窄信念、无广场」形）。
        #[test]
        fn branch4_no_sources_all_question_marks() {
            let (display, source, reason, _) = build_row(None, None);
            assert_eq!(display, "?/?｜? ? ?");
            assert_eq!(source, PanelSource::None);
            assert_eq!(reason.as_deref(), Some("config_unresolved"));
            // 只有未收窄信念（natures 2 个）⇒ 也全 ?（信念无完整配置可显）。
            let b = BeliefConfigFact {
                nature_names: vec!["固执".into(), "胆小".into()],
                iv_ranges: [(Some(7), Some(10)); 6],
            };
            let (display2, _, reason2, _) = build_row(None, Some(b));
            assert_eq!(display2, "?/?｜? ? ?");
            assert_eq!(reason2.as_deref(), Some("config_unresolved"));
        }

        /// 契约形状：source 枚举新值 `plaza` 序列化小写；分支①的 exact 也带
        /// reason（belief_solved 注记）；我方侧不出现 configRow 键。
        #[test]
        fn contract_source_plaza_serializes_and_my_side_has_no_row() {
            let (_, _, _, row_json) = build_row(Some(plaza(Some("固执"), &[8, 0, 0, 0, 0, 0])), None);
            assert!(row_json.contains("\"source\":\"plaza\""), "plaza 变体必须小写序列化: {row_json}");
            let snap = build(&PanelInput {
                epoch: 1,
                turn: Some(1),
                engine_active: true,
                my: vec![slot("迪莫", Some(true), Some(300))],
                enemy: vec![enemy_slot_with(Some(plaza(Some("固执"), &[8, 0, 0, 0, 0, 0])), None)],
                ..Default::default()
            });
            assert!(snap.my.config_row.is_none(), "我方侧不出现配置行键");
        }

        /// 出战未确证 ⇒ 无对位配置 ⇒ 全 ?（分支④，与旧单源口径一致）。
        #[test]
        fn unconfirmed_active_slot_falls_to_unresolved() {
            let mut blind = SlotFact::new(1);
            blind.name = Some("乌拉塔".into());
            blind.plaza_config = Some(plaza(Some("固执"), &[8, 0, 0, 0, 0, 0]));
            let snap = build(&PanelInput {
                epoch: 1,
                turn: Some(1),
                engine_active: true,
                my: vec![],
                enemy: vec![blind],
                ..Default::default()
            });
            let row = snap.enemy.config_row.as_ref().unwrap();
            assert_eq!(row.value.as_ref().unwrap().display, "?/?｜? ? ?");
            assert_eq!(row.source, PanelSource::None);
            assert_eq!(row.reason.as_deref(), Some("config_unresolved"));
        }

        /// 输入 JSON 键名锁（装配方 ↔ Rust 契约）：plazaConfig / beliefConfig camelCase，
        /// ivRanges 定长 6 元素二元数组（null 维 = 无信息）。
        #[test]
        fn input_json_keys_parse_camel_case_and_range_arrays() {
            let json = r#"{
                "slot": 1, "name": "乌拉塔", "onField": true,
                "plazaConfig": {"natureName": "固执", "ivs": [8, 0, 0, 0, 0, 0]},
                "beliefConfig": {"natureNames": ["固执"],
                                  "ivRanges": [[8,8],[7,7],[9,9],[null,null],[null,null],[null,null]]}
            }"#;
            let fact: SlotFact = serde_json::from_str(json).expect("双源键名必须可解析");
            assert_eq!(fact.plaza_config.as_ref().unwrap().nature_name.as_deref(), Some("固执"));
            assert_eq!(fact.belief_config.as_ref().unwrap().iv_ranges[3], (None, None));
            assert_eq!(fact.belief_config.as_ref().unwrap().iv_ranges[0], (Some(8), Some(8)));
            // 该信念 3 维坍缩 ⇒ 非完全收窄 ⇒ 仲裁仍走广场（与 partially_narrowed 同口径）。
            let (display, source, _, _) = build_row(fact.plaza_config.clone(), fact.belief_config.clone());
            assert_eq!(display, "物攻+/魔攻-｜生命8 ? ?");
            assert_eq!(source, PanelSource::Plaza);
        }
    }

    /// B3：快照级伤害折算两口径（缺输入 ⇒ unknown；行级 null = 不显示）。
    #[test]
    fn v2_damage_lines_two_kinds() {
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), Some(300))],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(snap.damage_ratio_lines.reason.as_deref(), Some("damage_rows_unavailable"));
        assert_eq!(snap.damage_hp_max_lines.reason.as_deref(), Some("damage_rows_unavailable"));

        let sk = crate::panel_display::DamagePctFact {
            name: Some("烈焰冲锋".into()),
            min: Some(12.0),
            max: Some(25.0),
            most_likely: Some(200.0),
            hp_pct: Some(25.0),
            ..Default::default()
        };
        let chip = crate::panel_display::DamagePctFact {
            name: Some("敌方大招".into()),
            min: Some(18.0),
            max: Some(26.0),
            ..Default::default()
        };
        let snap2 = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![],
            enemy: vec![],
            damage_ratio_rows: Some(vec![sk]),
            damage_hp_max_rows: Some(vec![chip]),
            defender_hp_max: Some(400),
            ..Default::default()
        });
        let ratio = snap2.damage_ratio_lines.value.as_ref().unwrap();
        assert_eq!(ratio[0].text.as_deref(), Some("96~200?"));
        let hpmax = snap2.damage_hp_max_lines.value.as_ref().unwrap();
        assert_eq!(hpmax[0].text.as_deref(), Some("72~104?"));
        // defender hpMax 缺 ⇒ 退百分比
        let snap3 = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![],
            enemy: vec![],
            damage_hp_max_rows: Some(vec![crate::panel_display::DamagePctFact {
                min: Some(18.0),
                max: Some(26.0),
                ..Default::default()
            }]),
            ..Default::default()
        });
        assert_eq!(
            snap3.damage_hp_max_lines.value.as_ref().unwrap()[0].text.as_deref(),
            Some("18~26%?")
        );
    }

    /// B6：快照级回合动态（缺输入 ⇒ unknown 不造空卡）。
    #[test]
    fn v2_rounds_unknown_when_input_absent() {
        let snap = build(&PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), Some(300))],
            enemy: vec![],
            ..Default::default()
        });
        assert_eq!(snap.rounds.value, None);
        assert_eq!(snap.rounds.reason.as_deref(), Some("rounds_unavailable"));
    }

    /// B8：快照级军师行三态（缺输入 / 动作空白 / 正常）。
    #[test]
    fn v2_advisor_line_three_states() {
        let base = PanelInput {
            epoch: 1,
            turn: Some(1),
            engine_active: true,
            my: vec![slot("迪莫", Some(true), Some(300))],
            enemy: vec![],
            ..Default::default()
        };
        let snap = build(&base);
        assert_eq!(snap.advisor_line.reason.as_deref(), Some("advisor_unavailable"));

        let blank = PanelInput {
            advisor: Some(crate::panel_display::AdvisorFact {
                best_action: " ".into(),
                win_rate: Some(0.5),
            }),
            ..base.clone()
        };
        assert_eq!(build(&blank).advisor_line.reason.as_deref(), Some("advisor_no_action"));

        let good = PanelInput {
            advisor: Some(crate::panel_display::AdvisorFact {
                best_action: "换上罗隐".into(),
                win_rate: Some(0.665),
            }),
            ..base
        };
        let line = build(&good).advisor_line;
        assert_eq!(line.value.as_deref(), Some("建议 换上罗隐 · 胜率 67%"));
        assert_eq!(line.source, PanelSource::Engine);
    }

    /// v2 契约形状锁定：新键存在、v1 键不变；v2 unknown 不泄漏进 v1 的 gaps。
    #[test]
    fn v2_json_shape_locks_new_keys_and_keeps_v1_gaps() {
        let mut enemy = SlotFact::new(1);
        enemy.name = Some("花衣蝶".into());
        enemy.on_field = Some(false);
        let input = PanelInput {
            epoch: 1,
            turn: Some(2),
            engine_active: false,
            my: vec![slot("迪莫", Some(true), Some(300))],
            enemy: vec![enemy],
            ..Default::default()
        };
        let snap = build(&input);
        let json = serde_json::to_string(&snap).unwrap();
        // 新键存在（键名锁 = 改名强制走契约升版）
        for key in [
            "\"displayCurrent\"",
            "\"speedLine\"",
            "\"configRow\"",
            "\"revealed\"",
            "\"displaySkills\"",
            "\"hpLine\"",
            "\"buffBuckets\"",
            "\"damageRatioLines\"",
            "\"damageHpMaxLines\"",
            "\"rounds\"",
            "\"advisorLine\"",
        ] {
            assert!(json.contains(key), "缺新键 {key}: {json}");
        }
        // v1 gaps 逐字不变：v2 缺证不进 gaps（由各字段自身 reason 表达）。
        // 本输入的 v1 缺口 = 敌方出战未判定 + 敌方槽1技能面缺（与 v1 行为一致）。
        assert_eq!(snap.gaps, vec!["enemy:active_unconfirmed".to_string(), "enemy:1:skill_face_unavailable".to_string()]);
        // 结构化导航：敌方侧带速度/配置/揭示键，我方侧没有
        let root: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert!(root["enemy"]["speedLine"].is_object());
        assert!(root["enemy"]["configRow"].is_object());
        assert!(root["enemy"]["revealed"].is_object());
        assert!(root["my"]["speedLine"].is_null());
        assert!(root["my"]["configRow"].is_null());
        assert!(root["my"]["revealed"].is_null());
        assert!(root["my"]["displayCurrent"].is_object());
        // v1 键原样
        assert!(root["my"]["slots"][0]["skills"].is_object());
        assert_eq!(root["schema"], "panel_snapshot/v2");
    }

    /// 旧输入 JSON（v1 形态、无任何 v2 字段）必须原样可解析 ⇒ 向后兼容（§6.2）。
    #[test]
    fn v2_parses_v1_shaped_input_json() {
        let v1_json = r#"{
            "epoch": 7,
            "turn": 3,
            "engineActive": true,
            "my": [
                {"slot": 1, "name": "迪莫", "onField": true, "hp": 300, "hpMax": 400,
                 "skills": ["撞击"], "skillsKind": "carried"}
            ],
            "enemy": [
                {"slot": 1, "name": "花衣蝶", "onField": true, "hp": 200, "hpMax": 400,
                 "skills": ["撞击"], "skillsKind": "carried"}
            ]
        }"#;
        let input: PanelInput = serde_json::from_str(v1_json).expect("v1 形态输入必须可解析");
        assert_eq!(input.engine_active_my, None);
        assert_eq!(input.rounds, None);
        let snap = build(&input);
        assert_eq!(snap.my.slots[0].hp.value, Some(300));
        assert_eq!(snap.rounds.reason.as_deref(), Some("rounds_unavailable"));
    }
}
