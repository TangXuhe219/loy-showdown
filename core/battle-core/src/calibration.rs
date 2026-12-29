//! 军师校准态（CalibratedBattleState，ADR-497）：协议真值观测与引擎状态的**统一合并与逐字段溯源**。
//!
//! ## 为什么需要这一层
//!
//! 此前「协议真值校准引擎态」靠 `battle_apply_protocol_truth` 原地写 `BattleState`：
//! - 军师本地搜索（MCTS / value_net）读这份被写过的 `BattleState`；
//! - LLM 讲解/深度档的 `advisor_context_request` 也从同一份 `BattleState` 提 C/E 块；
//! - 但状态没有**逐字段来源**：LLM 侧只能拿 `enemy_config_source`（配置来源）去
//!   冒充「敌方动态状态来源」；收束后 `structural` 回灌跳过 `hp/hpMax/energy`，
//!   也分不清某个 HP 是协议已确认还是引擎刚结算的临时值。
//!
//! 本模块把「协议观测」与「引擎态」的关系显式化：
//! 1. [`TruthOverlay`]：记录最近一次协议真值注入观测到的值（**即使 structural
//!    跳过写入也照记**），由 wasm / ffi 的 `apply_protocol_truth` 单点回填；
//! 2. [`build_calibrated_state`]：用纯函数把引擎态 + 观测合成为带逐字段
//!    [`FieldSource`] 的 [`CalibratedBattleState`]——
//!    - 观测值存在且与当前引擎值一致 ⇒ **协议真值**（已校准）；
//!    - 观测值缺失或与当前值不一致（structural 让路 / 引擎刚结算）⇒ **引擎推演**；
//!    - 敌方配置（性格/技能等）按调用方给的 `enemy_config_source` 标 `seed_default` /
//!      `protocol`，与动态状态来源**解耦**。
//! 3. [`StateCalibrationView`]：给 LLM C 块 / 诊断输出用的紧凑投影（只取双方在场宠
//!    的关键字段来源），避免把整份 provenance 塞进提示词。
//!
//! ## 口径纪律
//!
//! - **不重写状态值**：合并结果沿用引擎会话当前值（它已经承接了真值注入与
//!   `structural` 让路策略——引擎刚结算的 HP/能量可能比滞后的协议观测更新）；
//!   本模块负责把「现在这份值是谁的」说清楚，而不是把滞后真值倒灌回去制造 A→B→A
//!   抖动（issue #187）。
//! - **协议优先但不伪造**：只有观测值确实等于当前值才标 `Protocol`；观测缺失/不一致
//!   一律如实标 `Engine`，供 LLM/诊断按不确定口径消费（L1-019）。
//! - 纯逻辑、无 IO、无全局状态（L2-004）。

use serde::{Deserialize, Serialize};

use crate::models::battle_state::BattleState;
use crate::models::buff::BuffType;
use crate::models::snapshot::weather_str;
use crate::protocol_apply::TruthFrame;

/// 校准态 schema 标识（JSON / 诊断输出契约）。
pub const CALIBRATION_SCHEMA: &str = "calibrated_state/v1";

/// 单个字段的当前值来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FieldSource {
    /// 协议真值：最近一次协议观测值存在且与当前状态值一致（已校准）。
    Protocol,
    /// 引擎推演：协议未观测，或当前值来自引擎刚结算/结构性让路（尚待协议确认）。
    Engine,
    /// 种子库默认配置：敌方未观测配置的推测补全（不是本局事实）。
    SeedDefault,
    /// 未知。
    Unknown,
}

impl FieldSource {
    /// 提示词/诊断用中文标签（与 `llm_context::Provenance` 的用词保持可区分：
    /// 动态状态的 Engine 不冒充「引擎真值」）。
    pub fn label(self) -> &'static str {
        match self {
            FieldSource::Protocol => "协议真值",
            FieldSource::Engine => "引擎推演",
            FieldSource::SeedDefault => "推测·默认配置",
            FieldSource::Unknown => "未知",
        }
    }

    /// C 块逐字段来源短标签。
    pub fn short_label(self) -> &'static str {
        match self {
            FieldSource::Protocol => "协议",
            FieldSource::Engine => "引擎",
            FieldSource::SeedDefault => "默认",
            FieldSource::Unknown => "未知",
        }
    }
}

/// 单只宠的协议观测（字段为 `None` = 本次载荷未观测该字段，**不是 0**）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PetTruthObservation {
    pub name: Option<String>,
    pub trait_name: Option<String>,
    pub hp: Option<i32>,
    pub hp_max: Option<i32>,
    pub energy: Option<i32>,
    pub level: Option<i32>,
    pub fainted: Option<bool>,
    /// 本轮载荷是否带 `effects` 账（协议效果已观测）。
    pub effects_observed: bool,
}

/// 会话级协议观测覆盖层（按引擎 side 下标 / 宠槽存最近观测值）。
///
/// 由 wasm / ffi 的 `apply_protocol_truth_in` 在每次注入时回填；**包括**
/// `structural=true` 的让路回灌——那一路虽然不写 hp/energy，但观测值仍要记录，
/// 校准态才能据此判断「当前引擎值不是协议确认值」。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TruthOverlay {
    /// 观测修订号（每次 `begin_frame` +1；仅诊断/排序用）。
    #[serde(default)]
    pub revision: u64,
    /// 最近一次协议载荷的回合号（payload `turn` 合成键）。
    #[serde(default)]
    pub round: Option<i32>,
    /// 最近一次协议载荷的天气键（`none|rain|snow|...`；未带该键则保持上次）。
    #[serde(default)]
    pub weather_key: Option<String>,
    /// 按引擎 side 下标（0/1）记录的观测。
    #[serde(default)]
    pub sides: [SideTruthOverlay; 2],
}

/// 单侧协议观测。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SideTruthOverlay {
    /// 最近一次观测到的出战宠引擎槽位（0-based）。
    #[serde(default)]
    pub active_slot: Option<usize>,
    /// 最近一次观测到的出战名（协议 activeNames）。
    #[serde(default)]
    pub active_name: Option<String>,
    /// 最近一次观测到的出战实例锚（协议 activeEntities）。
    #[serde(default)]
    pub active_entity: Option<u64>,
    /// 按引擎槽位记录的最近观测（缺位 = 未观测）。
    #[serde(default)]
    pub pets: Vec<PetTruthOverlay>,
}

/// 单只宠的最近协议观测（保留最近一次非空值）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PetTruthOverlay {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub trait_name: Option<String>,
    #[serde(default)]
    pub hp: Option<i32>,
    #[serde(default)]
    pub hp_max: Option<i32>,
    #[serde(default)]
    pub energy: Option<i32>,
    #[serde(default)]
    pub level: Option<i32>,
    #[serde(default)]
    pub fainted: Option<bool>,
    #[serde(default)]
    pub effects_observed: bool,
    /// 该槽最近一次观测的回合号（同载荷 round）。
    #[serde(default)]
    pub observed_round: Option<i32>,
}

/// 单只宠的净能力等级暂存（攻 / 魔攻 / 防 / 魔防 / 速，单位 = 引擎层数）。
///
/// ADR-588（军师敌方能力等级增益注入）：协议真值注入时敌方能力等级**不写**会话引擎态
/// （ADR-170 P1 防双计——belief 反解链路的 `enemy_stages` 还会再乘一次），而是在丢弃点
/// 旁路暂存到 [`EnemyStatStageLedger`]；仅军师搜索前在 state **克隆**上种子
/// （[`crate::protocol_effects::seed_enemy_stat_stages`]）。
///
/// 单位与 [`crate::models::buff::BuffKey::Typed`] 一致（攻/防每层 ±10%，速度每层固定 ±10 点，见
/// `pet_battle_state.rs` 的 `speed_stage_flat`）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatStageStash {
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

impl StatStageStash {
    /// 把一条能力等级净增量计入对应维（非五维能力等级的 buff_type 忽略）。
    pub fn add(&mut self, buff_type: BuffType, delta: i32) {
        match buff_type {
            BuffType::Attack => self.attack += delta,
            BuffType::MagicAttack => self.magic_attack += delta,
            BuffType::Defense => self.defense += delta,
            BuffType::MagicDefense => self.magic_defense += delta,
            BuffType::Speed => self.speed += delta,
            _ => {}
        }
    }

    /// 由回执的 `(BuffType, 净层数)` 明细构造（同维多条累加）。
    pub fn from_entries(entries: &[(BuffType, i32)]) -> Self {
        let mut s = Self::default();
        for &(buff_type, delta) in entries {
            s.add(buff_type, delta);
        }
        s
    }

    /// 是否五维全为 0（全 0 = 无需种子 / 清旧即可）。
    pub fn is_zero(&self) -> bool {
        self.attack == 0
            && self.magic_attack == 0
            && self.defense == 0
            && self.magic_defense == 0
            && self.speed == 0
    }

    /// 按引擎 BuffKey 五维展开（顺序固定，便于种子幂等写入）。
    pub fn entries(&self) -> [(BuffType, i32); 5] {
        [
            (BuffType::Attack, self.attack),
            (BuffType::MagicAttack, self.magic_attack),
            (BuffType::Defense, self.defense),
            (BuffType::MagicDefense, self.magic_defense),
            (BuffType::Speed, self.speed),
        ]
    }
}

/// 会话侧敌方能力等级暂存账本（按引擎 side 下标 / 宠槽）。
///
/// ## 为什么不是 `PetTruthOverlay` 字段
///
/// `PetTruthOverlay` 属于逐字段观测来源层（[`TruthOverlay`] 在会话两端的真值注入里
/// 目前并未实例化），而本账本只服务「敌方能力等级 → 军师搜索根克隆」一条链路：
/// 快照重建语义与 `TruthOverlay::observe_pet` 的「None 保留旧值」不同，这里要求
/// **同我方 Typed 能力等级**：每次处理到该宠的协议行先清本宠旧暂存、再写本帧净层数
/// （防叠加、快照缺席即清）。故独立成等价会话字段（`SessionState` 持有）。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnemyStatStageLedger {
    /// `sides[side][slot]`：`None` = 未观测或净层数全 0（清）。
    #[serde(default)]
    pub sides: [Vec<Option<StatStageStash>>; 2],
}

impl EnemyStatStageLedger {
    /// 清本宠旧暂存（本帧该宠快照缺席 / 进入新行重建时调用）。
    pub fn clear_pet(&mut self, side: usize, slot: usize) {
        if let Some(cells) = self.sides.get_mut(side) {
            if let Some(cell) = cells.get_mut(slot) {
                *cell = None;
            }
        }
    }

    /// 快照幂等写：先清本宠旧暂存，再写本帧净层数（全 0 ⇒ 只清不写）。
    pub fn record_pet(&mut self, side: usize, slot: usize, stages: StatStageStash) {
        let Some(cells) = self.sides.get_mut(side) else {
            return;
        };
        if stages.is_zero() {
            if let Some(cell) = cells.get_mut(slot) {
                *cell = None;
            }
            return;
        }
        if cells.len() <= slot {
            cells.resize(slot + 1, None);
        }
        cells[slot] = Some(stages);
    }

    /// 本宠暂存（`None` = 未观测 / 已清）。
    pub fn get(&self, side: usize, slot: usize) -> Option<StatStageStash> {
        self.sides.get(side).and_then(|cells| cells.get(slot)).copied().flatten()
    }
}

impl TruthOverlay {
    /// 开始一帧观测：推进修订号、记录回合号（`None` 保持上次）。
    pub fn begin_frame(&mut self, round: Option<i32>) {
        self.revision = self.revision.saturating_add(1);
        if round.is_some() {
            self.round = round;
        }
    }

    /// 记录天气键（载荷带 `weather.key` 时才调用）。
    pub fn observe_weather_key(&mut self, key: impl Into<String>) {
        self.weather_key = Some(key.into());
    }

    /// 记录出战位观测（`None` 字段保持上次）。
    pub fn observe_active(
        &mut self,
        side: usize,
        slot: Option<usize>,
        name: Option<String>,
        entity: Option<u64>,
    ) {
        let Some(s) = self.sides.get_mut(side) else {
            return;
        };
        if slot.is_some() {
            s.active_slot = slot;
        }
        if name.as_deref().is_some_and(|n| !n.trim().is_empty()) {
            s.active_name = name;
        }
        if entity.is_some() {
            s.active_entity = entity;
        }
    }

    /// 记录某侧某槽的协议观测。
    ///
    /// 合并口径：同帧内 `Some` 覆盖旧值；`None` 保留旧值（部分载荷只带 HP/阵亡时
    /// 不清掉之前观测到的特性/等级）；`effects_observed` 只增不归零（清空效果账
    /// 由引擎应用路径处理，观测层只负责标「曾由协议观测到效果」）。
    pub fn observe_pet(
        &mut self,
        side: usize,
        slot: usize,
        obs: PetTruthObservation,
        round: Option<i32>,
    ) {
        let Some(s) = self.sides.get_mut(side) else {
            return;
        };
        if slot >= s.pets.len() {
            s.pets.resize(slot + 1, PetTruthOverlay::default());
        }
        let rec = &mut s.pets[slot];
        if let Some(v) = obs.name {
            rec.name = Some(v);
        }
        if let Some(v) = obs.trait_name {
            rec.trait_name = Some(v);
        }
        if let Some(v) = obs.hp {
            if v >= 0 {
                rec.hp = Some(v);
            }
        }
        if let Some(v) = obs.hp_max {
            if v > 0 {
                rec.hp_max = Some(v);
            }
        }
        if let Some(v) = obs.energy {
            if v >= 0 {
                rec.energy = Some(v);
            }
        }
        if let Some(v) = obs.level {
            if v > 0 {
                rec.level = Some(v);
            }
        }
        if let Some(v) = obs.fainted {
            rec.fainted = Some(v);
        }
        rec.effects_observed |= obs.effects_observed;
        rec.observed_round = round.or(rec.observed_round);
    }
}

/// 从协议真值线形帧（1-based slot / `activeSlots` 口径）记录观测。
///
/// 供 FFI（`apply_truth_frame` 的 wire 口径）使用；wasm 有自己的实体/名字/槽位
/// 三级解析，需在解析后按真实引擎槽位调用 [`TruthOverlay::observe_pet`]。
///
/// **定位口径必须与 [`crate::protocol_apply::apply_truth_frame`] 的写入解析一致**
/// （`resolve_row`：`index` 优先、`slot` 兜底；占位槽跳过），否则同一行的观测会记到
/// 另一只宠上（被写宠标 Engine 只是保守，错记槽位却可能把值巧合相等的宠误标 Protocol）。
pub fn observe_truth_frame(
    overlay: &mut TruthOverlay,
    state: &BattleState,
    frame: &TruthFrame,
) {
    let my_idx = frame.my_index.min(1);
    overlay.begin_frame(frame.turn);
    if let Some((key, _)) = &frame.weather {
        overlay.observe_weather_key(key.clone());
    }
    let sides: [(&Vec<crate::protocol_apply::TruthRow>, usize, Option<usize>); 2] = [
        (&frame.my, my_idx, frame.my_active),
        (&frame.enemy, 1 - my_idx, frame.enemy_active),
    ];
    for (rows, side_idx, active) in sides {
        let side_pets = state
            .sides
            .get(side_idx)
            .map(|s| s.pets.as_slice())
            .unwrap_or(&[]);
        // 与 `apply_active_slot` 同步：越界/占位/阵亡槽不记（写入侧不会生效）。
        if let Some(slot) = active.filter(|&s| s > 0) {
            let idx = slot - 1;
            if side_pets
                .get(idx)
                .is_some_and(|p| !p.is_placeholder && !p.fainted)
            {
                overlay.observe_active(side_idx, Some(idx), None, None);
            }
        }
        for row in rows {
            // 复刻 `apply_truth_frame` 的定位次序（锚表/别名表为空、name=None）：
            // 行下标 `index` 合法优先，其次 1-based `slot`；都对不上 ⇒ 跳过（写入侧也不写）。
            let slot = row
                .index
                .filter(|&i| i < side_pets.len())
                .or_else(|| {
                    row.slot
                        .filter(|&s| s >= 1 && s <= side_pets.len())
                        .map(|s| s - 1)
                });
            let Some(slot) = slot else {
                continue;
            };
            // 占位槽写入侧跳过 ⇒ 观测侧同样不记（避免占位槽吃到真值来源）。
            if side_pets
                .get(slot)
                .map_or(true, |p| p.is_placeholder)
            {
                continue;
            }
            let obs = PetTruthObservation {
                name: row.name.clone(),
                trait_name: row.trait_name.clone(),
                hp: row.hp.filter(|&v| v >= 0),
                hp_max: row.hp_max.filter(|&v| v > 0),
                energy: row.energy.filter(|&v| v >= 0),
                level: row.level.filter(|&v| v > 0),
                fainted: row.fainted,
                effects_observed: !row.effects.is_empty(),
            };
            overlay.observe_pet(side_idx, slot, obs, frame.turn);
        }
    }
}

/// 单只宠的逐字段来源。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PetFieldProvenance {
    pub name: FieldSource,
    pub trait_name: FieldSource,
    pub hp: FieldSource,
    pub hp_max: FieldSource,
    pub energy: FieldSource,
    pub level: FieldSource,
    pub fainted: FieldSource,
    pub effects: FieldSource,
}

impl PetFieldProvenance {
    fn default_engine() -> Self {
        Self {
            name: FieldSource::Engine,
            trait_name: FieldSource::Engine,
            hp: FieldSource::Engine,
            hp_max: FieldSource::Engine,
            energy: FieldSource::Engine,
            level: FieldSource::Engine,
            fainted: FieldSource::Engine,
            effects: FieldSource::Engine,
        }
    }
}

/// 单侧校准来源。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SideCalibrationProvenance {
    /// 出战位来源（协议 activeSlots/activeNames/activeEntities 是否与 current_idx 一致）。
    pub active: FieldSource,
    /// 该侧配置（性格/个体/技能等静态配置）来源；动态状态来源看 `pets`。
    pub config: FieldSource,
    /// 命格来源（有协议阵亡观测时视为协议已介入；否则引擎）。
    pub lives: FieldSource,
    /// 逐宠字段来源（顺序 = `BattleSide.pets` 下标）。
    pub pets: Vec<PetFieldProvenance>,
}

/// 整局校准来源（随 `CalibratedBattleState` 冻结在决策点）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CalibrationProvenance {
    pub schema: String,
    /// 最近一次协议观测回合（overlay.round）。
    pub truth_round: Option<i32>,
    /// 协议观测修订号（overlay.revision）。
    pub truth_revision: u64,
    /// 引擎当前回合（用于判断观测是否滞后）。
    pub engine_turn: i32,
    /// 全局回合号来源。
    pub turn: FieldSource,
    /// 天气来源。
    pub weather: FieldSource,
    /// 我方（side 0）来源。
    pub my: SideCalibrationProvenance,
    /// 敌方（side 1）来源。
    pub enemy: SideCalibrationProvenance,
}

impl CalibrationProvenance {
    /// 生成给 LLM C 块/诊断用的紧凑投影（双方**在场宠**的来源）。
    pub fn view(&self, my_active_slot: usize, enemy_active_slot: usize) -> StateCalibrationView {
        let pick = |side: &SideCalibrationProvenance, slot: usize| -> ActivePetCalibration {
            let pet = side
                .pets
                .get(slot)
                .cloned()
                .unwrap_or_else(PetFieldProvenance::default_engine);
            ActivePetCalibration {
                slot,
                active: side.active,
                name: pet.name,
                hp: pet.hp,
                hp_max: pet.hp_max,
                energy: pet.energy,
                fainted: pet.fainted,
                trait_name: pet.trait_name,
                effects: pet.effects,
            }
        };
        StateCalibrationView {
            schema: self.schema.clone(),
            truth_round: self.truth_round,
            truth_revision: self.truth_revision,
            engine_turn: self.engine_turn,
            turn: self.turn,
            weather: self.weather,
            my_active: pick(&self.my, my_active_slot),
            enemy_active: pick(&self.enemy, enemy_active_slot),
            my_config: self.my.config,
            enemy_config: self.enemy.config,
        }
    }
}

/// 单只在场宠的紧凑来源投影（C 块渲染 / 诊断）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActivePetCalibration {
    pub slot: usize,
    pub active: FieldSource,
    pub name: FieldSource,
    pub hp: FieldSource,
    pub hp_max: FieldSource,
    pub energy: FieldSource,
    pub fainted: FieldSource,
    pub trait_name: FieldSource,
    pub effects: FieldSource,
}

/// LLM 上下文 / 诊断用的校准视图（只含双方在场宠，避免提示词膨胀）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StateCalibrationView {
    pub schema: String,
    pub truth_round: Option<i32>,
    pub truth_revision: u64,
    pub engine_turn: i32,
    pub turn: FieldSource,
    pub weather: FieldSource,
    pub my_active: ActivePetCalibration,
    pub enemy_active: ActivePetCalibration,
    pub my_config: FieldSource,
    pub enemy_config: FieldSource,
}

/// 校准后的状态 + 逐字段来源（决策点/上下文冻结使用）。
#[derive(Debug, Clone)]
pub struct CalibratedBattleState {
    /// 合并后的状态（当前 = 会话引擎态；协议真值已由注入链接入）。
    pub state: BattleState,
    /// 逐字段来源。
    pub provenance: CalibrationProvenance,
}

/// 单个字段的来源判定：观测值存在且等于当前值 ⇒ `Protocol`，否则 `Engine`。
fn field_source<T: PartialEq>(observed: Option<&T>, actual: &T) -> FieldSource {
    match observed {
        Some(v) if v == actual => FieldSource::Protocol,
        _ => FieldSource::Engine,
    }
}

/// 构造校准态（纯函数）：不修改状态值，只计算逐字段来源。
///
/// `enemy_config_source` 只作用于敌方**静态配置**来源（性格/技能等）；敌方动态状态
/// （HP/能量/阵亡/出战等）的来源由 [`TruthOverlay`] 逐字段判定，**不再拿配置来源冒充**。
pub fn build_calibrated_state(
    state: &BattleState,
    overlay: &TruthOverlay,
    enemy_config_source: FieldSource,
) -> CalibratedBattleState {
    let build_side = |side_idx: usize, config: FieldSource| -> SideCalibrationProvenance {
        let empty = SideTruthOverlay::default();
        let ov = overlay.sides.get(side_idx).unwrap_or(&empty);
        let Some(side) = state.sides.get(side_idx) else {
            return SideCalibrationProvenance {
                active: FieldSource::Unknown,
                config,
                lives: FieldSource::Unknown,
                pets: Vec::new(),
            };
        };
        let active_pet = side.pets.get(side.current_idx);
        let active_by_slot = ov.active_slot == Some(side.current_idx);
        let active_by_name = ov
            .active_name
            .as_deref()
            .is_some_and(|n| !n.trim().is_empty() && active_pet.is_some_and(|p| p.spec.name == n));
        let active = if active_by_slot || active_by_name {
            FieldSource::Protocol
        } else {
            FieldSource::Engine
        };
        let lives = if ov.pets.iter().any(|p| p.fainted.is_some()) {
            FieldSource::Protocol
        } else {
            FieldSource::Engine
        };
        let pets = side
            .pets
            .iter()
            .enumerate()
            .map(|(idx, pet)| {
                let o = ov.pets.get(idx);
                let name = field_source(o.and_then(|o| o.name.as_ref()), &pet.spec.name);
                let trait_name = match o.and_then(|o| o.trait_name.as_deref()) {
                    Some(v) if pet.spec.trait_name.as_deref() == Some(v) => FieldSource::Protocol,
                    _ => FieldSource::Engine,
                };
                let hp = field_source(o.and_then(|o| o.hp.as_ref()), &pet.current_hp);
                let hp_max = field_source(o.and_then(|o| o.hp_max.as_ref()), &pet.max_hp);
                let energy = field_source(o.and_then(|o| o.energy.as_ref()), &pet.energy);
                let level = field_source(o.and_then(|o| o.level.as_ref()), &pet.spec.level);
                let fainted = field_source(o.and_then(|o| o.fainted.as_ref()), &pet.fainted);
                let effects = if o.is_some_and(|o| o.effects_observed) {
                    FieldSource::Protocol
                } else {
                    FieldSource::Engine
                };
                PetFieldProvenance {
                    name,
                    trait_name,
                    hp,
                    hp_max,
                    energy,
                    level,
                    fainted,
                    effects,
                }
            })
            .collect();
        SideCalibrationProvenance {
            active,
            config,
            lives,
            pets,
        }
    };

    let turn = if overlay.round == Some(state.turn) {
        FieldSource::Protocol
    } else {
        FieldSource::Engine
    };
    let weather = match overlay.weather_key.as_deref() {
        Some(k) if k == weather_str(state.weather) => FieldSource::Protocol,
        _ => FieldSource::Engine,
    };
    let my = build_side(0, FieldSource::Engine);
    let enemy = build_side(
        1,
        match enemy_config_source {
            FieldSource::Protocol => FieldSource::Protocol,
            _ => FieldSource::SeedDefault,
        },
    );
    CalibratedBattleState {
        state: state.clone(),
        provenance: CalibrationProvenance {
            schema: CALIBRATION_SCHEMA.to_string(),
            truth_round: overlay.round,
            truth_revision: overlay.revision,
            engine_turn: state.turn,
            turn,
            weather,
            my,
            enemy,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_state::Weather;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn overlay_with_my_obs() -> TruthOverlay {
        let mut ov = TruthOverlay::default();
        ov.begin_frame(Some(3));
        ov.observe_weather_key("rain");
        ov.observe_active(0, Some(0), None, None);
        ov.observe_pet(
            0,
            0,
            PetTruthObservation {
                name: Some("测试精灵0".to_string()),
                trait_name: Some("测试特性".to_string()),
                hp: Some(73),
                hp_max: Some(100),
                energy: Some(4),
                level: Some(60),
                fainted: Some(false),
                effects_observed: true,
            },
            Some(3),
        );
        ov
    }

    #[test]
    fn calibrated_provenance_marks_observed_values_protocol() {
        let mut state = create_test_battle_state();
        state.turn = 3;
        state.weather = Weather::Rain;
        {
            let my = &mut state.sides[0];
            my.current_idx = 0;
            my.pets[0].current_hp = 73;
            my.pets[0].energy = 4;
            my.pets[0].spec.level = 60;
            my.pets[0].spec.trait_name = Some("测试特性".to_string());
        }
        let ov = overlay_with_my_obs();
        let cal = build_calibrated_state(&state, &ov, FieldSource::SeedDefault);
        let my = &cal.provenance.my;
        assert_eq!(my.active, FieldSource::Protocol);
        assert_eq!(my.lives, FieldSource::Protocol);
        assert_eq!(my.config, FieldSource::Engine);
        let p = &my.pets[0];
        assert_eq!(p.name, FieldSource::Protocol);
        assert_eq!(p.trait_name, FieldSource::Protocol);
        assert_eq!(p.hp, FieldSource::Protocol);
        assert_eq!(p.hp_max, FieldSource::Protocol);
        assert_eq!(p.energy, FieldSource::Protocol);
        assert_eq!(p.level, FieldSource::Protocol);
        assert_eq!(p.fainted, FieldSource::Protocol);
        assert_eq!(p.effects, FieldSource::Protocol);
        // 敌方未观测：动态字段全部引擎，配置来源 = 调用方给的 SeedDefault，不得混为动态来源。
        let enemy = &cal.provenance.enemy;
        assert_eq!(enemy.config, FieldSource::SeedDefault);
        assert_eq!(enemy.active, FieldSource::Engine);
        assert_eq!(enemy.pets[0].hp, FieldSource::Engine);
        assert_eq!(enemy.pets[0].energy, FieldSource::Engine);
        // 全局字段
        assert_eq!(cal.provenance.turn, FieldSource::Protocol);
        assert_eq!(cal.provenance.weather, FieldSource::Protocol);
        assert_eq!(cal.provenance.truth_round, Some(3));
        assert_eq!(cal.provenance.engine_turn, 3);
        assert_eq!(cal.provenance.truth_revision, 1);
    }

    #[test]
    fn structural_pending_hp_is_marked_engine_not_protocol() {
        let mut state = create_test_battle_state();
        state.turn = 4;
        // 引擎刚结算：HP 177；协议观测是滞后值 150（structural 让路未写入）⇒ 当前值来源是引擎。
        state.sides[0].pets[0].current_hp = 177;
        let mut ov = TruthOverlay::default();
        ov.begin_frame(Some(3));
        ov.observe_pet(
            0,
            0,
            PetTruthObservation {
                hp: Some(150),
                hp_max: Some(100), // 与引擎 max_hp=100 一致 ⇒ 该字段 Confirmed
                ..Default::default()
            },
            Some(3),
        );
        let cal = build_calibrated_state(&state, &ov, FieldSource::SeedDefault);
        assert_eq!(cal.provenance.my.pets[0].hp, FieldSource::Engine);
        assert_eq!(cal.provenance.my.pets[0].hp_max, FieldSource::Protocol);
        // 校准态本身不把滞后真值倒灌回引擎值。
        assert_eq!(cal.state.sides[0].pets[0].current_hp, 177);
    }

    #[test]
    fn enemy_config_source_only_labels_static_config() {
        let state = create_test_battle_state();
        let mut ov = TruthOverlay::default();
        ov.begin_frame(Some(2));
        ov.observe_active(1, Some(0), None, None);
        ov.observe_pet(
            1,
            0,
            PetTruthObservation {
                hp: Some(55),
                energy: Some(0),
                fainted: Some(false),
                ..Default::default()
            },
            Some(2),
        );
        let cal = build_calibrated_state(&state, &ov, FieldSource::SeedDefault);
        assert_eq!(cal.provenance.enemy.config, FieldSource::SeedDefault);
        assert_eq!(cal.provenance.enemy.active, FieldSource::Protocol);
        // 观测值与 state 默认值不一致（state 仍是 100/10）⇒ Engine，不能冒充协议；
        assert_eq!(cal.provenance.enemy.pets[0].hp, FieldSource::Engine);
        assert_eq!(cal.provenance.enemy.pets[0].energy, FieldSource::Engine);
        // 与 state 一致的字段（fainted=false）⇒ Protocol
        assert_eq!(cal.provenance.enemy.pets[0].fainted, FieldSource::Protocol);

        let view = cal.provenance.view(0, 0);
        assert_eq!(view.enemy_config, FieldSource::SeedDefault);
        assert_eq!(view.enemy_active.active, FieldSource::Protocol);
        assert_eq!(view.enemy_active.hp, FieldSource::Engine);
        assert_eq!(view.my_active.hp, FieldSource::Engine);
    }

    #[test]
    fn observe_truth_frame_maps_slots_and_fields() {
        let state = create_test_battle_state();
        let frame = TruthFrame {
            my_index: 0,
            turn: Some(5),
            my: vec![crate::protocol_apply::TruthRow {
                slot: Some(1),
                name: Some("测试精灵0".to_string()),
                trait_name: Some("测试特性".to_string()),
                hp: Some(42),
                hp_max: Some(100),
                energy: Some(3),
                level: Some(60),
                fainted: Some(false),
                effects: vec![crate::protocol_effects::ProtocolEffect {
                    id: 20070011,
                    stacks: 2,
                    name: Some("中毒".to_string()),
                }],
                ..Default::default()
            }],
            enemy: vec![],
            my_active: Some(1),
            enemy_active: None,
            weather: Some(("rain".to_string(), Some(8))),
        };
        let mut ov = TruthOverlay::default();
        observe_truth_frame(&mut ov, &state, &frame);
        assert_eq!(ov.round, Some(5));
        assert_eq!(ov.weather_key.as_deref(), Some("rain"));
        assert_eq!(ov.sides[0].active_slot, Some(0));
        let p = &ov.sides[0].pets[0];
        assert_eq!(p.hp, Some(42));
        assert_eq!(p.energy, Some(3));
        assert_eq!(p.trait_name.as_deref(), Some("测试特性"));
        assert!(p.effects_observed);
        assert_eq!(p.observed_round, Some(5));
        // 负值 / 0 级视为未观测，不写入。
        let frame2 = TruthFrame {
            my_index: 0,
            turn: None,
            my: vec![crate::protocol_apply::TruthRow {
                slot: Some(1),
                hp: Some(-1),
                hp_max: Some(0),
                level: Some(0),
                ..Default::default()
            }],
            ..Default::default()
        };
        observe_truth_frame(&mut ov, &state, &frame2);
        assert_eq!(ov.sides[0].pets[0].hp, Some(42), "无观测不应覆盖旧观测");
        assert_eq!(ov.sides[0].pets[0].level, Some(60));

        // 定位优先级与 apply_truth_frame 一致：`index` 合法优先于 `slot`（同时给出冲突值）。
        let mut two_pets = create_test_battle_state();
        let extra_pet = two_pets.sides[0].pets[0].clone();
        two_pets.sides[0].pets.push(extra_pet);
        let priority = TruthFrame {
            my_index: 0,
            turn: Some(6),
            my: vec![crate::protocol_apply::TruthRow {
                slot: Some(1),
                index: Some(1),
                hp: Some(33),
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut ov2 = TruthOverlay::default();
        observe_truth_frame(&mut ov2, &two_pets, &priority);
        assert_eq!(ov2.sides[0].pets[1].hp, Some(33), "index 优先，与写入解析同口径");
        assert_eq!(
            ov2.sides[0].pets.get(0).and_then(|p| p.hp),
            None,
            "slot=1 不得抢在 index 之前记录"
        );
    }
}
