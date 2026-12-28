use std::collections::{HashMap, HashSet};

use super::battle_event::BattleEvent;
use super::battle_skill_spec::BattleSkillSpec;
use super::battle_team_spec::BattleTeamSpec;
use super::buff::{BuffEntry, BuffKey};
use super::devotion_type::DevotionType;
use super::dice_effect::{self, DiceFieldEffect};
use super::pet_battle_state::PetBattleState;
use super::phase_context::PhaseContext;
use super::status_effect::StatusType;
use super::team_mark::{MarkCategory, MarkType, TeamMark};
use crate::engine::resonance_phase_resolver::resonance_max_uses;

/// 天气类型。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum Weather {
    /// 无天气。
    #[default]
    None,
    /// 雪天：场上精灵每回合获得 2 层冻结。
    Snow,
    /// 沙暴：地系技能能耗减半。
    Sandstorm,
    /// 雨天：水系技能威力 +75%。
    Rain,
    /// 雷鸣：双方每回合结束获得 1 层引电（官方现行 desc_3021，DBT-ENGINE-010）。
    Thunder,
    /// 霞光梦境（S5 爆料，ADR-202 B3）：速度慢的一方先出手（**仅速度层比较**，
    /// 应对必先手/先手+1 等先手度通道不受影响——2026-10-27 用户口径，
    /// DBT-ENGINE-028-⑤）。回合末结算顺序是否受影响未知，默认不动。
    Dreamland,
}

#[test]
fn rain_keeps_mixed_power_channels() {
    let skill = BattleSkillSpec { power: 125, r#type: "water".into(), ..Default::default() };
    for (flat, percent, scale) in [(5, 0.0, 1.0), (0, 0.25, 1.0), (0, 0.0, 2.0)] {
        assert_eq!(
            Weather::Rain.water_power_bonus(&crate::balance::BattleRules::UPSTREAM, &skill, flat, percent, scale),
            (0.75, 0),
        );
    }
}

#[test]
fn versioned_rain_truncates_only_the_standalone_power_bonus() {
    use crate::parameters::{Parameters, SCHEMA};
    let (ints, mut rates) = crate::parameters::tests::inputs();
    rates[225].1 = 0.25;
    let rules = crate::balance::sample("rain", 1, "", 0.0, 0)
        .with_parameters(Parameters::load(SCHEMA, &ints, &rates).unwrap()).unwrap();
    let mut skill = BattleSkillSpec { power: 125, r#type: "water".into(), ..Default::default() };
    assert_eq!(Weather::Rain.water_power_bonus(&rules, &skill, 0, 0.0, 1.0), (0.0, 31));
    for (flat, percent, scale) in [(5, 0.0, 1.0), (0, 0.25, 1.0), (0, 0.0, 2.0)] {
        assert_eq!(Weather::Rain.water_power_bonus(&rules, &skill, flat, percent, scale), (0.25, 0));
    }
    assert_eq!(Weather::Snow.water_power_bonus(&rules, &skill, 0, 0.0, 1.0), (0.0, 0));
    skill.r#type = "fire".into();
    assert_eq!(Weather::Rain.water_power_bonus(&rules, &skill, 0, 0.0, 1.0), (0.0, 0));
}

impl Weather {
    /// 雪天基础冻结层数。实际施加、状态预览和致死预判共用，免疫及替代由各路径判定。
    pub(crate) const SNOW_FREEZE_STACKS: i32 = 2;

    /// #562 雨天是唯一威力加成时，先截尾再算本系、克制与等级。
    /// 返回 (百分比, 固定值)，供正算、威胁估算及反推共用。混合增幅沿用原通道。
    pub(crate) fn water_power_bonus(
        self,
        rules: &crate::balance::BattleRules,
        skill: &BattleSkillSpec,
        fixed: i32,
        percent: f64,
        multiplier: f64,
    ) -> (f64, i32) {
        if self != Self::Rain || skill.r#type != "water" {
            return (0.0, 0);
        }
        let rate = rules.param_f64(225, 0.75);
        let bonus = skill.power as f64 * rate;
        if fixed == 0 && percent == 0.0 && multiplier == 1.0 && bonus.fract() > 0.0 {
            // 整数基础威力下 floor(P + P × rate) = P + floor(P × rate)。
            (0.0, bonus.floor() as i32)
        } else {
            (rate, 0)
        }
    }

    /// 协议天气键（大小写不敏感）→ 枚举。
    ///
    /// ADR-452 D10：未知/未建模键返回 `None`（调用方据此判 `unknown`，不静默落成无天气）。
    /// `none` / 空串 = 明确的「无天气」。
    pub fn from_key(key: &str) -> Option<Self> {
        let k = key.trim().to_ascii_lowercase();
        match k.as_str() {
            "" | "none" => Some(Weather::None),
            "snow" => Some(Weather::Snow),
            "sandstorm" => Some(Weather::Sandstorm),
            "rain" => Some(Weather::Rain),
            "thunder" => Some(Weather::Thunder),
            "dreamland" => Some(Weather::Dreamland),
            _ => None,
        }
    }

    /// ADR-452 D10：天气决定的**确定性**先手规则修正（不依赖引擎会话/速度比较）。
    ///
    /// 返回 `"reversed"`（速度层反转）或 `"normal"`；具体「谁先动」仍需速度/E 层派生。
    pub fn first_move_rule(self) -> &'static str {
        if matches!(self, Weather::Dreamland) {
            "reversed"
        } else {
            "normal"
        }
    }
}

/// 回合阶段标识（暂停-恢复机制用）。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, serde::Serialize, serde::Deserialize)]
pub enum TurnPhase {
    /// 未开始或已完成（无暂停）。
    #[default]
    None,
    /// 1.8 回合前阶段（executePreAction，可能在阵亡换人时暂停）。
    PreTurn,
    /// 2.1 共鸣魔法 + 首领化（不会暂停，仅用于阶段标记）。
    Resonance,
    /// 1.8 回合开始特性（已前移到 executePreAction，保留枚举值用于阶段标记兼容）。
    TurnStart,
    /// 2.3 换人阶段（不会暂停，仅用于阶段标记）。
    SwitchPhase,
    /// 2.4 技能阶段（可能在步骤8/9暂停）。
    Skill,
    /// 2.5 回合末（可能在主场方/客场方脱离时暂停）。
    TurnEnd,
}

impl TurnPhase {
    /// 阶段执行顺序索引（暂停-恢复时按此判断恢复起点）。
    pub fn index(&self) -> u8 {
        match self {
            TurnPhase::None => 0,
            TurnPhase::PreTurn => 1,
            TurnPhase::Resonance => 2,
            TurnPhase::TurnStart => 3,
            TurnPhase::SwitchPhase => 4,
            TurnPhase::Skill => 5,
            TurnPhase::TurnEnd => 6,
        }
    }
}

/// 离场继承的入场buff配置（阶段3.16-26 引入）。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct InheritedSwitchInBuff {
    /// 回复生命比例（0.2 = 20%），0 = 不回复。
    pub heal_ratio: f64,
    /// traitBuffs 的 key（用于不可清除的特性增益）。
    pub buff_key: Option<String>,
    /// traitBuffs 的层数。
    pub buff_stacks: i32,
    /// 可清除常规增益条目列表（写入 buffs）。
    pub default_buff_entries: Option<Vec<(BuffKey, i32)>>,
    /// 免疫的状态类型集合。
    pub immune_statuses: HashSet<StatusType>,
    /// 入场后回复能量值（0 = 不回复）。
    pub energy_recovery: i32,
}

impl InheritedSwitchInBuff {
    pub const fn new(
        heal_ratio: f64,
        buff_key: Option<String>,
        buff_stacks: i32,
        default_buff_entries: Option<Vec<(BuffKey, i32)>>,
        immune_statuses: HashSet<StatusType>,
        energy_recovery: i32,
    ) -> Self {
        Self {
            heal_ratio,
            buff_key,
            buff_stacks,
            default_buff_entries,
            immune_statuses,
            energy_recovery,
        }
    }
}

/// 暂停-恢复机制：强制换人暂停请求。
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct PendingSwitchRequest {
    /// ADR-444 D3.2：请求唯一 id（单调；protocol pending >0，其它来源 0 = legacy）。
    pub id: u64,
    /// ADR-444 D3.2：创建时的引擎 turn（skip_to_end 判定依据）。
    pub created_turn: i32,
    /// ADR-444 D3.2：创建阶段（pre-turn/round-end/driver；诊断用）。
    pub created_phase: String,
    /// 需要选择精灵的一方索引。
    pub side_idx: usize,
    /// 可选精灵索引列表（存活且非当前出战）。
    pub alive_indices: Vec<usize>,
    /// 是否紧急脱离。
    pub is_emergency: bool,
    /// 来源标识，用于调试和日志追踪。
    pub source: String,
    /// 是否触发完整入场。
    pub trigger_full_entry: bool,
    /// 是否为阵亡换人。
    pub is_faint: bool,
    /// 新精灵是否跳过本回合剩余阶段。
    pub skip_new_pet_to_end: bool,
    /// 新精灵是否获得眩晕清除资格。
    pub clears_stun_eligibility: bool,
    /// 玩家选择的替换精灵索引（None = 未选择，暂停中）。
    pub choice: Option<usize>,
}

/// ADR-444 D3.2：pending 来源常量（自由字符串沿用既有契约，值集中在此）。
pub const SOURCE_PROTOCOL_TRUTH: &str = "protocol_truth";
/// 2026-12-24：协议观测到「脱离」类技能（风隐等）→ 我方强制换人决策窗口。
/// `source` 形如 `protocol_detach:<技能名>[:both]`（`:both` = 双方均被迫换人）。
pub const SOURCE_PROTOCOL_DETACH: &str = "protocol_detach";
pub const SOURCE_FAINT: &str = "faint";
pub const SOURCE_AUTO_SWITCH: &str = "auto_switch";
pub const SOURCE_FORCE_SWITCH: &str = "force_switch";
pub const SOURCE_LINEUP_UNREVEALED: &str = "lineup_unrevealed";

/// ADR-444 D3.2：第二侧阵亡时的延迟换人请求（全局单槽 pending 的过渡实现）。
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct DeferredSwitch {
    pub side_idx: usize,
    pub dead_slot: usize,
    pub created_turn: i32,
    pub candidates: Vec<usize>,
}

/// 分支进化方向选择暂停请求。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PendingEvolutionDirection {
    /// 需要选择进化方向的一方索引。
    pub side_idx: usize,
    /// 需要选择进化方向的精灵 ID。
    pub pet_id: String,
    /// 可选进化方向名称列表（首领形态展示名，来自 [crate::models::battle_pet_spec::BattlePetSpec::leader_forms]；
    /// 引擎侧无退化链形态名数据时为空，由 UI 端兜底展示）。
    ///
    /// 对齐 Dart `PendingEvolutionDirection`：Dart 端该请求本身不携带方向数据
    /// （sideIdx/petId/choice，方向名由 UI 从 `spec.leaderForms` 读取）。
    /// Rust 端因跨 FFI 无法透传 spec 引用，故将方向名内联到请求中供 UI 直接展示。
    pub directions: Vec<String>,
    /// 玩家选择的进化方向索引（None = 未选择，暂停中）。
    pub choice: Option<usize>,
}

/// 单方战斗状态。
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct BattleSide {
    /// 队伍静态规格。
    pub team_spec: BattleTeamSpec,
    /// 6 只精灵运行时状态。
    pub pets: Vec<PetBattleState>,
    /// 当前出战精灵索引。
    pub current_idx: usize,
    /// 生命格（4 → 0 判负）。
    pub lives: i32,
    /// 共鸣魔法剩余使用次数。
    pub resonance_uses_left: i32,
    /// 共鸣魔法冷却剩余回合。
    pub resonance_cooldown: i32,
    /// 正面印记。
    pub pos_mark: Option<TeamMark>,
    /// 负面印记。
    pub neg_mark: Option<TeamMark>,
    /// 吟游之弦共存正面印记列表。
    pub extra_pos_marks: Vec<TeamMark>,
    /// 吟游之弦共存负面印记列表。
    pub extra_neg_marks: Vec<TeamMark>,
    /// 龙噬印记最近一次被施加/刷新的回合号。
    pub dragon_mark_applied_turn: Option<i32>,
    /// 本回合是否跳过剩余阶段到回合末（阵亡方标记）。
    pub skip_to_end: bool,
    /// 队伍级奉献累积。
    pub devotions: HashMap<DevotionType, i32>,
    /// 队伍级"减伤继承"倍率。
    pub inherited_damage_reduction: Option<f64>,
    /// 队伍级"入场buff继承"配置。
    pub inherited_switch_in_buff: Option<InheritedSwitchInBuff>,
    /// 队伍级"buffs 继承"快照。
    #[serde(default, with="super::buff::json_buffs::optional")]
    pub inherited_stat_buffs: Option<HashMap<BuffKey, BuffEntry>>,
    /// 队伍级"permanentBuffs 继承"快照。
    #[serde(default, with="super::buff::json_buffs::optional")]
    pub inherited_permanent_buffs: Option<HashMap<BuffKey, BuffEntry>>,
    /// 2026-10-19（赤子之心 + 击鼓传花）：全技能永久能耗减免继承层数。
    /// 与 trait_buffs["permanentCostReduction"] 同键；击鼓传花快照后由下个入场精灵消费。
    pub inherited_permanent_cost_reduction: Option<i32>,
    /// 当前待消费的"脱离战场"原因。
    pub pending_switch_out_reason: Option<String>,
}

impl BattleSide {
    /// 玩家 ID（快捷访问）。
    pub fn player_id(&self) -> &str {
        &self.team_spec.player_id
    }

    /// 玩家名（快捷访问）。
    pub fn player_name(&self) -> &str {
        &self.team_spec.player_name
    }

    /// 当前出战精灵。
    pub fn current_pet(&self) -> &PetBattleState {
        &self.pets[self.current_idx]
    }

    /// 当前出战精灵（可变）。
    pub fn current_pet_mut(&mut self) -> &mut PetBattleState {
        &mut self.pets[self.current_idx]
    }

    /// 是否携带共鸣魔法。
    pub fn has_resonance_magic(&self) -> bool {
        self.team_spec.resonance_magic.is_some()
    }

    /// 是否存活（生命格 > 0）。
    pub fn is_alive(&self) -> bool {
        self.lives > 0
    }

    /// 指定语义类型的奉献层数（ADR-389：主类型 + 历史别名合并）。
    ///
    /// `Power` 同时计 `FlyCut`、`Combo` 同时计 `Swarm`——旧对局/旧回放状态没有
    /// 迁移成本；新授予已由 [`DevotionType::canonical`] 统一写规范类型。
    pub fn devotion_stacks(&self, devotion_type: DevotionType) -> i32 {
        let primary = self.devotions.get(&devotion_type).copied().unwrap_or(0);
        let legacy = devotion_type
            .legacy_alias()
            .and_then(|alias| self.devotions.get(&alias).copied())
            .unwrap_or(0);
        primary + legacy
    }

    /// 队伍全部奉献层数合计（含别名）。
    pub fn total_devotion_stacks(&self) -> i32 {
        self.devotions.values().sum()
    }

    /// 规范 5 类奉献（顺序 = 状态编码器维度顺序；含别名合并）。
    pub fn canonical_devotions(&self) -> [(DevotionType, i32); 5] {
        DevotionType::CANONICAL.map(|t| (t, self.devotion_stacks(t)))
    }

    /// 可换入的存活精灵索引列表（排除当前出战、已阵亡、未确定占位槽）。
    ///
    /// **单一实现**（RM-OVL-006 / ADR-298 D4-4 前置，2026-11-10 上收）：此前只有
    /// `FaintHandler::alive_pet_indices` 一处（`pub(crate)`，引擎内部专用）；协议注入刷新
    /// `pending_switch.alive_indices`（D4-4）与 wasm/ffi 边界也需要同一口径，故上收到
    /// `BattleSide`。`FaintHandler` 的同名函数保留为**委托壳**（battle_engine 等内部调用
    /// 点零改动）。
    ///
    /// 占位槽（[PetBattleState::is_placeholder]）语义上尚未确定精灵，不可作为换人目标
    /// （否则「真全灭」会被占位槽撑过）。但**空列表 ≠ 全灭**——占位存在时语义是
    /// 「阵容未揭示」，必须走三态判据（见 `crate::truth_winner`，2026-11-10 报错 61）。
    pub fn alive_pet_indices(&self) -> Vec<usize> {
        let mut result = Vec::new();
        for i in 0..self.pets.len() {
            if i != self.current_idx && self.pets[i].is_active_combatant() {
                result.push(i);
            }
        }
        result
    }

    /// **换入候选（规则A 单一实现，2026-11-20 用户裁定）**：在
    /// [alive_pet_indices](Self::alive_pet_indices) 之上叠加「狂欢开始」随机精灵限制。
    ///
    /// 规则（用户拍板 + DB 特性原文「背包变化出随机精灵（**只能与本精灵互换**）」，
    /// CORR-BATTLE-007）：随机精灵**只与持有者（方舟）互换**——
    /// ① 随机宠在场 ⇒ 只能换回持有者；
    /// ② 普通队友在场 ⇒ 随机宠不可换入（只有持有者为当前出战才允许换入）；
    /// ③ 持有者阵亡 ⇒ 随机宠**永久锁死**（规则A：方舟阵亡后无法换上随机 3 只）。
    ///
    /// 为什么上收（L1-016 单一真相源）：此前同一规则在 legal_action_generator 与
    /// switch_phase_resolver 各写一份（且 refresh_pending_switch_alive_indices 与技能
    /// 「脱离」路径**完全没有**），四处口径必然漂移——本函数成为合法动作/执行拦截/
    /// 阵亡补位/暂停刷新/脱离路径的唯一判据。
    ///
    /// 判定细节：`random_pet_source_idx` 缺失（旧桩/异常）⇒ 锁死不猜（L1-019）；
    /// 持有者须为当前出战且存活可战（占位/阵亡均锁死）。
    pub fn switch_in_candidates(&self) -> Vec<usize> {
        self.switch_in_candidates_excluding(self.current_idx)
    }

    /// 锚定排除位变体（2026-12-25 阵亡 keepalive 修复路径）：排除 `anchor_idx` 而非
    /// `current_idx`。协议「阵亡等换人」keepalive 场景中 current 可能已被 ADR-442 兜底
    /// 顶到活宠，按 current 排除会把合法候选（被顶位那只）漏掉；随机宠规则同样以
    /// 锚位宠为准。规则主体与 [Self::switch_in_candidates] 同源（L1-016 单点）。
    pub fn switch_in_candidates_excluding(&self, anchor_idx: usize) -> Vec<usize> {
        let cur = self.pets.get(anchor_idx);
        // 方向①：锚位在场宠是随机精灵 ⇒ **唯一**合法换入 = 持有者（用户原话：
        // 「有效动作的交换只有方舟，不可以交换其他的任何一只精灵」——普通队友也不行）。
        // 持有者阵亡 ⇒ 无任何候选（该随机宠留场打到底，口径②「在场遗留」）。
        let (cur_random, cur_owner) = cur
            .map(|p| (p.is_random_pet, p.random_pet_source_idx))
            .unwrap_or((false, None));
        let mut out = Vec::new();
        for i in 0..self.pets.len() {
            if i == anchor_idx {
                continue;
            }
            if !self.pets[i].is_active_combatant() {
                continue;
            }
            if cur_random && cur_owner != Some(i) {
                continue;
            }
            // 方向②③：目标本身是随机精灵 ⇒ 只有「持有者为当前出战」才允许换入
            //（普通队友在场不可换入随机宠；持有者阵亡 ⇒ 永久锁死，规则A）。
            if self.pets[i].is_random_pet {
                let owner_ok = match self.pets[i].random_pet_source_idx {
                    Some(src) => {
                        src == self.current_idx
                            && self.pets.get(src).map(|o| o.is_active_combatant()).unwrap_or(false)
                    }
                    None => false,
                };
                if !owner_ok {
                    continue;
                }
            }
            out.push(i);
        }
        out
    }

    /// **阵亡补位候选**：在 [switch_in_candidates](Self::switch_in_candidates) 之上叠加
    /// 「随机精灵阵亡 ⇒ 替补只能是持有者」（既有行为，faint_handler 阶段E-4 对齐 Dart）。
    ///
    /// 阵亡暂停期 `current_idx` 仍指向阵亡者，故可直接据其 `is_random_pet` 判分支；
    /// 阵亡者是持有者（方舟）时随机宠已被 [switch_in_candidates](Self::switch_in_candidates)
    /// 以「持有者阵亡」排除（规则A），无需另判。
    pub fn faint_switch_candidates(&self) -> Vec<usize> {
        self.faint_switch_candidates_excluding(self.current_idx)
    }

    /// 锚定变体：随机宠分支以锚位宠为准（语义同 [Self::faint_switch_candidates]，
    /// 排除锚位而非 current_idx；keepalive 修复路径专用，见
    /// `protocol_switch::ensure_protocol_death_switch`）。
    pub fn faint_switch_candidates_excluding(&self, anchor_idx: usize) -> Vec<usize> {
        let mut out = self.switch_in_candidates_excluding(anchor_idx);
        let cur = self.pets.get(anchor_idx);
        if cur.is_some_and(|p| p.is_random_pet) {
            match cur.and_then(|p| p.random_pet_source_idx) {
                Some(src) => out.retain(|&i| i == src),
                None => out.clear(),
            }
        }
        out
    }

    /// 应用继承的减伤倍率。
    ///
    /// 将 `inherited_damage_reduction` 应用到当前出战精灵的 `incoming_damage_multiplier_this_turn`。
    ///
    /// 一次性消费：应用后清槽（CORR-BATTLE-018 批次修复）——此前不清槽，
    /// 队列会向之后每次换入重复送达，违反「一次性消费」契约。
    pub fn apply_inherited_damage_reduction(&mut self) {
        if let Some(reduction) = self.inherited_damage_reduction.take() {
            self.current_pet_mut().incoming_damage_multiplier_this_turn =
                Some(self.current_pet().incoming_damage_multiplier_this_turn.unwrap_or(1.0) * reduction);
        }
    }

    /// 应用继承的入场 buff。
    ///
    /// 将 `inherited_switch_in_buff` 中的 buff 条目写入当前出战精灵的 `buffs`。
    ///
    /// 一次性消费：应用后清槽（CORR-BATTLE-018 批次修复），同
    /// [Self::apply_inherited_damage_reduction]。
    pub fn apply_inherited_switch_in_buff(&mut self) {
        if let Some(inherited) = self.inherited_switch_in_buff.take() {
            // 回复生命
            if inherited.heal_ratio > 0.0 {
                let heal_amount = (self.current_pet().max_hp as f64 * inherited.heal_ratio) as i32;
                self.current_pet_mut().current_hp =
                    (self.current_pet().current_hp + heal_amount).min(self.current_pet().max_hp);
            }
            // 写入 traitBuffs
            if let Some(ref key) = inherited.buff_key {
                self.current_pet_mut().trait_buffs.insert(key.clone(), inherited.buff_stacks);
            }
            // 写入常规 buffs
            if let Some(ref entries) = inherited.default_buff_entries {
                for (key, stacks) in entries {
                    self.current_pet_mut().buffs.insert(key.clone(), crate::models::buff_entry::BuffEntry::positive(*stacks));
                }
            }
            // 写入免疫状态
            for status in &inherited.immune_statuses {
                self.current_pet_mut().immune_statuses.insert(*status);
            }
            // 回复能量
            if inherited.energy_recovery > 0 {
                let new_energy = (self.current_pet().energy + inherited.energy_recovery)
                    .min(self.current_pet().energy_cap);
                self.current_pet_mut().energy = new_energy;
            }
        }
    }

    /// 清除所有印记，返回清除的印记总层数。
    pub fn clear_all_marks(&mut self) -> i32 {
        let mut total = 0;
        if let Some(ref mark) = self.pos_mark {
            total += mark.stacks;
        }
        if let Some(ref mark) = self.neg_mark {
            total += mark.stacks;
        }
        for mark in &self.extra_pos_marks {
            total += mark.stacks;
        }
        for mark in &self.extra_neg_marks {
            total += mark.stacks;
        }
        self.pos_mark = None;
        self.neg_mark = None;
        self.extra_pos_marks.clear();
        self.extra_neg_marks.clear();
        total
    }

    /// 添加印记（常规模式，对齐 Dart `_replaceOrStackMark`）。
    ///
    /// 同类型印记叠加层数，异类型**替换**主印记；
    /// 共存行为（异类型不替换）仅由「吟游之弦」触发，走
    /// [`BattleState::apply_mark`] → [`Self::add_coexisting_mark`]。
    pub fn add_mark(&mut self, mark_type: MarkType, stacks: i32) {
        if mark_type == MarkType::ElectricInduction {
            // Migrate legacy snapshots that used a team mark slot.
            let n = self.stacks_of(mark_type);
            self.clear_mark(mark_type);
            self.current_pet_mut().induction_stacks = n.saturating_add(stacks.max(0));
            return;
        }
        if stacks <= 0 {
            return;
        }
        let is_positive = mark_type.category() == MarkCategory::Positive;
        let primary = if is_positive { &self.pos_mark } else { &self.neg_mark };
        let new_stacks = match primary {
            Some(m) if m.r#type == mark_type => m.stacks + stacks,
            _ => stacks,
        };
        let mark = TeamMark {
            r#type: mark_type,
            stacks: new_stacks,
        };
        if is_positive {
            self.pos_mark = Some(mark);
        } else {
            self.neg_mark = Some(mark);
        }
    }

    /// 添加印记（吟游之弦共存模式，对齐 Dart `_addCoexistingMark`）。
    ///
    /// 同类型叠加层数（主印记或 extras 均可），异类型追加到
    /// `extra_pos_marks`/`extra_neg_marks` 共存，**不替换**主印记。
    pub fn add_coexisting_mark(&mut self, mark_type: MarkType, stacks: i32) {
        if mark_type == MarkType::ElectricInduction {
            // Migrate legacy snapshots that used a team mark slot.
            let n = self.stacks_of(mark_type);
            self.clear_mark(mark_type);
            self.current_pet_mut().induction_stacks = n.saturating_add(stacks.max(0));
            return;
        }
        if stacks <= 0 {
            return;
        }
        let is_positive = mark_type.category() == MarkCategory::Positive;
        {
            let primary = if is_positive { &self.pos_mark } else { &self.neg_mark };
            if let Some(m) = primary {
                if m.r#type == mark_type {
                    let merged = TeamMark {
                        r#type: mark_type,
                        stacks: m.stacks + stacks,
                    };
                    if is_positive {
                        self.pos_mark = Some(merged);
                    } else {
                        self.neg_mark = Some(merged);
                    }
                    return;
                }
            }
        }
        let extras = if is_positive {
            &mut self.extra_pos_marks
        } else {
            &mut self.extra_neg_marks
        };
        if let Some(m) = extras.iter_mut().find(|m| m.r#type == mark_type) {
            m.stacks += stacks;
        } else {
            extras.push(TeamMark {
                r#type: mark_type,
                stacks,
            });
        }
    }

    /// 查询指定类型印记的层数（合并主印记 + 额外印记）。
    pub fn stacks_of(&self, mark_type: MarkType) -> i32 {
        let mut total = 0;
        let mut collect = |m: &Option<TeamMark>, extra: &[TeamMark]| {
            if let Some(ref mark) = m {
                if mark.r#type == mark_type {
                    total += mark.stacks;
                }
            }
            for mark in extra {
                if mark.r#type == mark_type {
                    total += mark.stacks;
                }
            }
        };
        collect(&self.pos_mark, &self.extra_pos_marks);
        collect(&self.neg_mark, &self.extra_neg_marks);
        if mark_type == MarkType::ElectricInduction { total += self.current_pet().induction_stacks; }
        total
    }

    /// 清除指定类型印记（主印记 + 额外印记）。
    pub fn clear_mark(&mut self, mark_type: MarkType) {
        if mark_type == MarkType::ElectricInduction { self.current_pet_mut().induction_stacks = 0; }
        if self.pos_mark.as_ref().map(|m| m.r#type) == Some(mark_type) {
            self.pos_mark = None;
        }
        if self.neg_mark.as_ref().map(|m| m.r#type) == Some(mark_type) {
            self.neg_mark = None;
        }
        self.extra_pos_marks.retain(|m| m.r#type != mark_type);
        self.extra_neg_marks.retain(|m| m.r#type != mark_type);
    }

    /// 减少指定类型印记层数（先减额外印记，再减主印记）。
    pub fn reduce_mark(&mut self, mark_type: MarkType, amount: i32) {
        if mark_type == MarkType::ElectricInduction { let n = self.stacks_of(mark_type);
            self.clear_mark(mark_type);
            self.current_pet_mut().induction_stacks = (n-amount.max(0)).max(0);
            return; }
        let mut remaining = amount;
        // 先减额外印记
        for mark in self
            .extra_pos_marks
            .iter_mut()
            .chain(self.extra_neg_marks.iter_mut())
        {
            if mark.r#type == mark_type && remaining > 0 {
                let deduct = mark.stacks.min(remaining);
                mark.stacks -= deduct;
                remaining -= deduct;
            }
        }
        // 再减主印记
        for m in [&mut self.pos_mark, &mut self.neg_mark].into_iter().flatten() {
            if m.r#type == mark_type && remaining > 0 {
                let deduct = m.stacks.min(remaining);
                m.stacks -= deduct;
                remaining -= deduct;
            }
        }
        // 清理零层印记
        if self.pos_mark.as_ref().map(|m| m.stacks) == Some(0) {
            self.pos_mark = None;
        }
        if self.neg_mark.as_ref().map(|m| m.stacks) == Some(0) {
            self.neg_mark = None;
        }
        self.extra_pos_marks.retain(|m| m.stacks > 0);
        self.extra_neg_marks.retain(|m| m.stacks > 0);
    }

    /// 应用继承的 stat buffs。
    ///
    /// 将 `inherited_stat_buffs` 中的 buff 条目写入当前出战精灵的 `buffs`。
    ///
    /// 一次性消费：应用后清槽（CORR-BATTLE-018 批次修复），同
    /// [Self::apply_inherited_damage_reduction]。
    pub fn apply_inherited_stat_buffs(&mut self) {
        if let Some(buffs) = self.inherited_stat_buffs.take() {
            for (key, entry) in buffs {
                self.current_pet_mut().buffs.insert(key.clone(), entry.clone());
            }
        }
        if let Some(permanent_buffs) = self.inherited_permanent_buffs.take() {
            for (key, entry) in permanent_buffs {
                self.current_pet_mut().permanent_buffs.insert(key.clone(), entry.clone());
            }
        }
        // 2026-10-19：赤子之心永久减耗随击鼓传花继承（一次性，入场消费）。
        if let Some(reduction) = self.inherited_permanent_cost_reduction.take() {
            if reduction > 0 {
                let pet = self.current_pet_mut();
                let cur = pet.trait_buffs.get("permanentCostReduction").copied().unwrap_or(0);
                pet.trait_buffs
                    .insert("permanentCostReduction".to_string(), cur + reduction);
            }
        }
    }

    /// 快照当前精灵的永久能耗减免到继承队列（击鼓传花）。
    ///
    /// 赤子之心把「全技能能耗-2」写在 `trait_buffs["permanentCostReduction"]`，
    /// 不属于 `buffs` / `permanent_buffs`，必须单独快照，否则脱离后即丢失。
    pub fn snapshot_permanent_cost_reduction_to_inherited(&mut self) {
        self.inherited_permanent_cost_reduction = self
            .current_pet()
            .trait_buffs
            .get("permanentCostReduction")
            .copied()
            .filter(|v| *v > 0);
    }

    /// 丢弃未消费的继承队列（阵亡换入 / 技能脱离失效时调用）。
    ///
    /// 口径（CORR-BATTLE-018①「死切不送增益」，2026-10-15 用户裁定）：
    /// - **阵亡换入不送达继承**：未消费的队列随死者一起作废，禁止经死切把增益
    ///   送给接位宠（特性通道 `on_switch_out` 本就阵亡不触发；技能通道补齐此闸）；
    /// - **技能脱离失效一并作废**：击鼓传花「自己脱离，下个入场精灵继承自己增益」
    ///   的继承与「脱离」绑定，脱离被阻止（禁足 / 刚上场 / 无替补）则效果落空；
    ///   掩护「紧急脱离……下个入场精灵获得减伤」同理。
    pub fn drop_inherited_queue(&mut self) {
        self.inherited_damage_reduction = None;
        self.inherited_switch_in_buff = None;
        self.inherited_stat_buffs = None;
        self.inherited_permanent_buffs = None;
        self.inherited_permanent_cost_reduction = None;
    }
}

/// 完整战斗状态。
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct BattleState {
    /// 双方状态（长度 2）。
    pub sides: Vec<BattleSide>,
    /// 本场战斗累计消耗的能量。
    pub total_energy_spent: i32,
    /// 「狂欢开始」随机精灵池（DBT-ENGINE-008 专项：Web 构建后注入）。
    ///
    /// 快照 `random_pet_pool` 经 build_state 预构建为 PetBattleState（中性性格、
    /// 满个体、满血满能量）。狂欢开始触发时由 EffectContext 取用并标记
    /// is_random_pet / random_pet_source_idx 后并入队伍。空 = 无池（安全降级）。
    pub random_pet_pool: Vec<PetBattleState>,
    /// 当前行动回合数（从 1 开始）。
    pub turn: i32,
    /// 开局回合前传动已执行（2026-11-11 用户口径：第 1 回合**选技能前**就应有传动阶段）。
    ///
    /// `battle_session::start`（wasm/FFI）开局调 `apply_opening_transmission` 后置位；
    /// 第 1 次 `execute_pre_action` 检测到即**跳过两段传动并复位**（只跳一次），
    /// 防止开局 + 回合前双传。直接构造状态的路径（测试/self-play）不受影响。
    /// （serde 派生 = ADR-460 P2 无损二进制快照通道，Worker 收发用；手写 `state_to_json`
    /// 仍是**展示视图**的单点导出，两者用途不同。）
    pub opening_transmission_applied: bool,
    /// 当前自然回合数（从 1 开始）。
    pub natural_round: i32,
    // Explicit replay inputs, independent of the machine clock.
    #[serde(default)]
    pub kingdom_weekend: bool,
    #[serde(default)]
    pub kingdom_night: bool,
    /// 当前天气。
    pub weather: Weather,
    /// 天气剩余自然回合数。
    pub weather_turns: i32,
    /// 胜者索引（0/1），None = 未分胜负。
    pub winner: Option<usize>,
    /// 主场方索引（0/1），None = 未分配。
    pub home_side_idx: Option<usize>,
    /// 阶段作用域上下文。
    pub phase_context: PhaseContext,
    /// 技能池数据（petId → 该精灵所有可学习技能列表）。
    pub skill_pools: HashMap<String, Vec<BattleSkillSpec>>,
    /// 全局技能池（skill.name → BattleSkillSpec）。
    pub global_skill_pool: HashMap<String, BattleSkillSpec>,
    /// 战斗日志。
    pub log: Vec<String>,
    /// 战斗事件。
    pub events: Vec<BattleEvent>,
    /// 事件阶段信息。
    pub event_phases: Vec<String>,
    /// 当前解析阶段编号。
    pub current_phase: String,
    /// 暂停-恢复：当前回合阶段。
    pub current_turn_phase: TurnPhase,
    /// 暂停-恢复：阶段内恢复步骤。
    pub turn_resume_step: i32,
    /// 暂停-恢复：2.5 回合末触发次数循环的当前迭代索引。
    pub turn_end_loop_iteration: i32,
    /// 暂停-恢复：2.5 回合末触发次数循环的总次数。
    pub turn_end_trigger_count: i32,
    /// 暂停-恢复：2.5 回合末双方结算顺序（速度高者先，同速伪随机；
    /// 官方 2026-09 更新公告第 4 条）。本阶段首次进入时结算并缓存，
    /// 暂停恢复复用缓存（避免恢复时重掷随机导致顺序漂移）。
    pub turn_end_side_order: [usize; 2],
    /// 暂停-恢复：强制换人暂停请求。
    pub pending_switch: Option<PendingSwitchRequest>,
    /// ADR-444 D3.2：第二侧阵亡的延迟换人请求（pending 被另一侧占用时）。
    pub deferred_switch: Vec<DeferredSwitch>,
    /// 暂停-恢复：首领化后技能重选暂停标志。
    pub needs_skill_reselection: bool,
    /// 暂停-恢复：共鸣魔法后暂停标志。
    pub pause_after_resonance: bool,
    /// 暂停-恢复：分支进化方向选择暂停请求。
    pub pending_evolution_direction: Option<PendingEvolutionDirection>,
    /// 本回合发生过主动换人的方索引集合。
    pub switched_in_this_turn: HashSet<usize>,
    /// 本回合触发过特性的精灵 instanceId 集合。
    pub pets_triggered_trait_this_turn: HashSet<i32>,
    /// 本回合使用过攻击技能的方索引集合。
    pub used_attack_skill_this_turn: HashSet<usize>,
    /// 本回合使用过攻击技能的精灵槽集合 `(side, pet_idx)`。
    ///
    /// 与 side 级集合并列：`绵里藏针` 的条件是「**自己**上回合/本回合未使用攻击技能」，
    /// 不能把同侧另一只精灵（或换入后由旧宠发动攻击）的施放算到当前宠头上。
    pub used_attack_skill_pets_this_turn: HashSet<(usize, usize)>,
    /// 本回合使用过状态技能的方索引集合。
    pub used_status_skill_this_turn: HashSet<usize>,
    /// 本回合双方使用过的技能系别集合（含 status/defense/attack 全类别）。
    ///
    /// ADR-042 基建：供「上回合双方有精灵使用 X 系技能」类条件查询
    /// （热成像=火系 / 冷光源=翼系），回合末快照轮转到 last_turn_used_skill_types。
    pub used_skill_types_this_turn: HashSet<String>,
    /// 每侧技能系别累计使用次数（side 索引 → 系别 → 次数），全类别累计。
    ///
    /// ADR-042 基建：供「己方精灵每使用过 1 次/个 X 系技能」类累计查询
    /// （结晶水=冰系次数 / 旧玩具=不同系别数 / 蒸汽革命=火系次数）。
    pub skill_type_use_counts: [HashMap<String, i32>; 2],
    /// 本回合双方使用的技能基础能耗总和（ADR-042 基建，基因编辑用）。
    pub used_skill_energy_cost_sum_this_turn: i32,
    /// 上回合双方使用的技能基础能耗总和（回合末快照，基因编辑查询源）。
    pub last_turn_used_skill_energy_cost_sum: i32,
    /// 每侧最近一次使用过的技能（ADR-042 基建，翻垃圾桶用；跨回合持久，覆盖全类别）。
    pub last_used_skill_by_side: [Option<BattleSkillSpec>; 2],
    /// 每侧待施加的登场状态名（ADR-042 基建，观测者效应「月陨星状态登场」用）：
    /// 技能置入 → 下次换人入场时写入入场精灵 traitBuffs（具名标记，同木桶戏法模式）。
    pub pending_entry_state_by_side: [Option<String>; 2],
    /// 上一回合「触发过特性」的精灵 instance_id 集合（回合末由本回合集合转存，ADR-434）。
    /// 为什么需要：`pets_triggered_trait_this_turn` 在回合末被清空，回合外看不到；
    /// 回放对拍要拿它和协议的 `et=9` 特性触发链路比，故按既有 `last_turn_*` 模式留一份。
    pub last_turn_triggered_traits: HashSet<i32>,
    /// 本回合应对成功方索引。
    pub counter_success_side_this_turn: Option<usize>,
    /// 回放专用（ADR-434，2026-12-01）：协议观测的应对成功提示——**生产恒 None**。
    ///
    /// 协议下发变体施放（id 配对族「应对！X」）= 「这次施放按应对成功结算」的
    /// 协议事实（battle_skill_spec.rs 单点口径）。引擎自己的 `check_counter_success`
    /// 是技能对启发式（防御克攻击等），推不出攻击型应对（追打/连续爪击的应对翻倍）；
    /// 回放路径观察到变体施放时由驱动器/探针设置本字段，`check_counter_success`
    /// 优先消费——协议事实高于启发式。回合末与其他本回合字段一并复位。
    pub protocol_counter_success_hint: Option<usize>,
    /// 本回合技能阶段先手方索引。
    pub skill_first_idx_this_turn: Option<usize>,
    /// 本回合先手是否由 priority/应对决定。
    pub had_priority_decision_this_turn: bool,
    /// 本回合参与速度判定的双方精灵 spec.id。
    pub speed_duel_pet_ids_this_turn: Option<Vec<String>>,
    /// 本回合参与速度判定的双方精灵速度。
    pub speed_duel_speeds_this_turn: Option<Vec<i32>>,
    /// 上回合应对成功方索引。
    pub last_turn_counter_success_side: Option<usize>,
    /// 上回合使用过攻击技能的方索引集合。
    pub last_turn_used_attack_skill: HashSet<usize>,
    /// 上回合使用过状态技能的方索引集合。
    pub last_turn_used_status_skill: HashSet<usize>,
    /// 上回合双方使用过的技能系别集合（回合末快照，见 used_skill_types_this_turn）。
    pub last_turn_used_skill_types: HashSet<String>,
    /// 上回合技能阶段先手方索引。
    pub last_turn_skill_first_idx: Option<usize>,
    /// 上回合先手是否由 priority/应对决定。
    pub last_turn_had_priority_decision: bool,
    /// 上回合参与速度判定的双方精灵 spec.id。
    pub last_turn_speed_duel_pet_ids: Option<Vec<String>>,
    /// 上回合参与速度判定的双方精灵速度。
    pub last_turn_speed_duel_speeds: Option<Vec<i32>>,
    /// 回复/能量拦截激活方（由 [crate::abilities::ability_hooks::AbilityHooks::with_energy_and_heal_callback]
    /// 临时设置，None = 未激活）。
    ///
    /// 对齐 Dart `TraitAwareHooks.withEnergyAndHealCallback`：仅在包裹期间对指定方
    /// 的 heal / gainEnergy 生效，包裹结束恢复原值。引擎回复助手
    /// （`BattleEngine::heal_with_interception` / `gain_energy_with_interception`）
    /// 据此决定是否执行拦截链（戏耍的 on_before_heal / 吸血拦截 / on_healed /
    /// on_energy_gained 通知）。
    pub heal_hook_side: Option<usize>,
    /// 对局随机种子（2026-10-05 用户裁定：同速随机 = 真实随机，对齐游戏客户端）。
    ///
    /// 局内一切随机抽取（同速先后手 / 13 个 pseudo_random 站点）的唯一保密熵源——
    /// 旧熵源「回合号+实例ID」是局内可知量，先后手**完全可推算**，不是随机
    /// （CORR-BATTLE-001 修订；根因 = 盲参考 Dart 时引入的「测试确定性」私改）。
    ///
    /// 播种规则：**绑定层负责**（battle-core 纯逻辑不碰平台熵，L1-001）——
    /// 实战局（wasm/ffi/server 的 battle_start 组装）注入真实随机种子（不可预测）；
    /// 测试 / 自对弈 / 黄金回放注入固定种子（同种子重放逐位一致，保 ADR-058 数据链）。
    /// 缺省 0 = 兼容旧快照（确定性，等价固定种子）。快照 `rng_seed` 字段可携带。
    pub rng_seed: u64,
    /// 骰子效果账本（「游戏的本质」S5，ADR-303）：holder 入场掷骰写入，
    /// 对手切人清空、holder 离场不清除。空 = 无骰子效果（旧快照兼容）。
    pub dice_effects: Vec<DiceFieldEffect>,
    /// 骰子回合末效果本回合已应用标记（回合末全局步骤的幂等闸，跨暂停-恢复
    /// 重入防重复结算；按回合号判等，无需逐回合重置）。
    pub dice_turn_end_applied_turn: Option<i32>,
    /// 每侧「能耗为 3 的技能」累计使用次数（圣龙的心愿 ADR-304）：技能阶段两条
    /// 执行路径尾部统一计数；携带者入场时一次性消费转等级（+2/次）并清零。
    pub cost3_skill_use_count: [i32; 2],
}

impl BattleState {
    /// 获取对方索引。
    pub fn opponent_index(&self, side_idx: usize) -> usize {
        if side_idx == 0 { 1 } else { 0 }
    }

    /// 检查"吟游之弦"特性是否在场（双方任一当前精灵持有即生效）。
    ///
    /// 对齐 Dart `BattleState.hasMinstrelString`。
    pub fn has_minstrel_string(&self) -> bool {
        self.sides
            .iter()
            .any(|s| s.current_pet().spec.trait_name.as_deref() == Some("吟游之弦"))
    }

    /// 集中化印记施加入口（对齐 Dart `BattleState.applyMark`）。
    ///
    /// 当"吟游之弦"在场时：
    /// - 印记不替换已有印记，而是追加到 `extra_pos_marks`/`extra_neg_marks` 共存
    /// - **只施加给目标方**（2026-10-17 用户裁定：不镜像给对手方——「施加给
    ///   某一方就是施加给某一方」；此前 Dart 对齐的「双方同加」系误读「同时生效」，
    ///   已废）
    ///
    /// 当"吟游之弦"不在场时：
    /// - 同类型印记叠加层数，异类型印记替换主印记（常规行为），仅施加给 side_idx
    ///
    /// 龙噬印记同回合抑制：仅"首次施加"（当前无层数）时记录回合号，
    /// "刷新"（已有层数）时不更新——供 `apply_dragon_mark_buff` 的
    /// 「applied_turn != 当前回合」增益判定。
    ///
    /// 所有施加印记的特性/技能应经本入口（`EffectContext::add_mark`），
    /// 以确保吟游之弦的共存逻辑统一生效。
    pub fn apply_mark(&mut self, side_idx: usize, mark_type: MarkType, stacks: i32) {
        if stacks <= 0 {
            return;
        }
        let had_dragon =
            |st: &Self, idx: usize| mark_type == MarkType::Dragon && st.sides[idx].stacks_of(MarkType::Dragon) > 0;
        if self.has_minstrel_string() {
            // 吟游之弦共存模式：不替换、追加 extras；**只施加给目标方**
            //（2026-10-17 用户裁定，不镜像给对手方）。
            let side_had = had_dragon(self, side_idx);
            self.sides[side_idx].add_coexisting_mark(mark_type, stacks);
            if mark_type == MarkType::Dragon && !side_had {
                self.sides[side_idx].dragon_mark_applied_turn = Some(self.turn);
            }
        } else {
            let side_had = had_dragon(self, side_idx);
            self.sides[side_idx].add_mark(mark_type, stacks);
            if mark_type == MarkType::Dragon && !side_had {
                self.sides[side_idx].dragon_mark_applied_turn = Some(self.turn);
            }
        }
    }

    /// 添加日志。
    pub fn add_log(&mut self, msg: String) {
        if !self.phase_context.suppress_logs {
            self.log.push(msg);
        }
    }

    /// 添加结构化事件。
    pub fn add_event(&mut self, event: BattleEvent) {
        self.events.push(event);
        self.event_phases.push(self.current_phase.clone());
    }

    /// 设置当前解析阶段并产出 [BattleEvent::PhaseStart]（对齐 Dart `setPhase`）。
    ///
    /// 由各 PhaseResolver 在阶段开始时调用：
    /// - 设置 [current_phase] 为 [code]（如 "2.5"、"2.4.6"）
    /// - 保留 add_log("═══ <label> ═══") 文本（与替换前的文本完全一致，兼容既有解析/着色）
    /// - 产出 PhaseStart 事件（phase_code + phase_label）供前端分组展示结构化事件流
    ///
    /// 与 Dart 一致：每次调用都产出事件与日志（暂停-恢复重跑阶段时会重复，
    /// 供前端按回合截取增量——对齐 Dart setPhase 无守卫语义）。
    pub fn set_phase(&mut self, code: &str, label: &str) {
        self.current_phase = code.to_string();
        self.add_log(format!("═══ {label} ═══"));
        self.add_event(BattleEvent::PhaseStart {
            phase_code: code.to_string(),
            phase_label: label.to_string(),
        });
    }

    // ══════════════════════════════════════════════
    // 骰子效果账本（「游戏的本质」S5，ADR-303）
    // ══════════════════════════════════════════════

    /// upsert 一条骰子效果（holder 入场掷骰时调用；同 holder 旧条目被替换）。
    pub fn upsert_dice_effect(&mut self, effect: DiceFieldEffect) {
        self.dice_effects
            .retain(|e| !(e.holder_side == effect.holder_side && e.holder_pet_idx == effect.holder_pet_idx));
        self.dice_effects.push(effect);
    }

    /// 对手切人清空：**保留 switching_side 自身持有**的条目，清除其余
    /// （规则：holder 的效果在 holder 的对手切人时消失；镜像对局各清对方）。
    ///
    /// 返回被清除的条目数（0 = 无变化，调用方不发事件）。
    pub fn clear_dice_effects_on_opponent_switch(&mut self, switching_side: usize) -> usize {
        let before = self.dice_effects.len();
        self.dice_effects.retain(|e| e.holder_side == switching_side);
        before - self.dice_effects.len()
    }

    /// 骰子对 `side_idx` 当前精灵的面板百分比加成（条件被动通道）。
    ///
    /// 归属模型：面板/技能修正类 = 双方在场精灵 ⇒ 对每个在场条目求和
    /// （镜像对局两条目叠加）。状态类点数不产生面板加成。
    pub fn dice_stat_bonus(&self, side_idx: usize, stat: &str) -> f64 {
        self.dice_effects
            .iter()
            .map(|e| dice_effect::stat_bonus_with_rules(self.rules_for_side(side_idx), e.stage, e.roll, stat))
            .sum()
    }

    /// 骰子对 `side_idx` 当前精灵的速度固定值增量（+50）。
    pub fn dice_speed_flat(&self, side_idx: usize) -> i64 {
        self.dice_effects
            .iter()
            .map(|e| dice_effect::speed_flat_with_rules(self.rules_for_side(side_idx), e.stage, e.roll))
            .sum()
    }

    /// 骰子对 `side_idx` 当前精灵的技能固定威力增量（+20）。
    pub fn dice_power_flat(&self, side_idx: usize) -> i32 {
        self.dice_effects
            .iter()
            .map(|e| dice_effect::power_flat_with_rules(self.rules_for_side(side_idx), e.stage, e.roll))
            .sum()
    }

    /// 骰子对 `side_idx` 当前精灵的技能能耗增量（-1）。
    pub fn dice_cost_delta(&self, side_idx: usize) -> i32 {
        self.dice_effects
            .iter()
            .map(|e| dice_effect::cost_delta_with_rules(self.rules_for_side(side_idx), e.stage, e.roll))
            .sum()
    }

    /// 骰子对 `side_idx` 当前精灵的连击段数增量（±2，仅连击技能消费）。
    pub fn dice_hit_delta(&self, side_idx: usize) -> i32 {
        self.dice_effects
            .iter()
            .map(|e| dice_effect::hit_delta_with_rules(self.rules_for_side(side_idx), e.stage, e.roll))
            .sum()
    }

    /// 骰子对 `side_idx` 当前精灵的吸血率增量（+0.5）。
    pub fn dice_life_steal(&self, side_idx: usize) -> f64 {
        self.dice_effects
            .iter()
            .map(|e| dice_effect::life_steal_with_rules(self.rules_for_side(side_idx), e.stage, e.roll))
            .sum()
    }
}

impl BattleState {
    /// **ADR-298 D4-4（RM-OVL-006）**：协议注入后刷新 `pending_switch.alive_indices`。
    ///
    /// 为什么需要：`pending_switch` 是阵亡/强制换人时算出的**快照**；协议真值可能在快照
    /// 之后改写「某只已阵亡」（视觉后到/跨帧死亡宣告），快照里的候选就会指向已阵亡槽
    /// ⇒ 补位推荐（面板换人建议 / 军师合法动作）推荐死宠。wasm/ffi 的协议注入函数在
    /// 应用真值后调用本方法，把候选重算为「当前真值下的存活可换入」。
    ///
    /// 当前实际实现效果：
    /// - 只在有 `pending_switch` 时重算（无暂停 ⇒ 无操作）；
    /// - 候选 = [BattleSide::alive_pet_indices]（单一实现：排除当前出战、已阵亡、占位槽）；
    /// - **不改动暂停语义的其它字段**（is_emergency / source / trigger_full_entry 等
    ///   保留创建时的口径）；
    /// - 返回 `Some(new_indices)`（发生了重算）便于边界层留痕；返回 `None` = 本局无暂停。
    pub fn refresh_pending_switch_alive_indices(&mut self) -> Option<Vec<usize>> {
        let ps = self.pending_switch.as_ref()?;
        let side_idx = ps.side_idx;
        // ★ 2026-11-20（规则A 批）：改用 faint_switch_candidates——旧实现直接重算
        // alive_pet_indices，**丢失** faint_handler 的「随机精灵阵亡⇒只留持有者」retain
        // 与新增的「持有者阵亡⇒随机宠锁死」过滤 ⇒ 协议注入刷新时补位候选被扩回全量
        //（面板/军师会推荐规则上不可换入的随机宠）。暂停期当前出战仍指向阵亡者，口径同源。
        let new_indices = self.sides[side_idx].faint_switch_candidates();
        let changed = self
            .pending_switch
            .as_mut()
            .map(|ps| std::mem::replace(&mut ps.alive_indices, new_indices.clone()))
            .map(|old| old != new_indices);
        if changed == Some(true) {
            self.log.push(format!(
                "D4-4 协议注入刷新补位候选：side={} 候选更新为 {:?}（快照已过期，含已阵亡/占位槽剔除）",
                side_idx, new_indices
            ));
        }
        Some(new_indices)
    }

    /// 由双方 [BattleSide] 构造一局全新战斗状态（裁判初始化用）。
    ///
    /// 所有回合/日志/胜负字段均置为初始值，与引擎测试中的空状态一致。
    pub fn new(sides: Vec<BattleSide>) -> Self {
        let mut state = Self {
            sides,
            total_energy_spent: 0,
            random_pet_pool: Vec::new(),
            turn: 1,
            opening_transmission_applied: false,
            natural_round: 1,
            kingdom_weekend: false,
            kingdom_night: false,
            weather: Weather::None,
            weather_turns: 0,
            winner: None,
            home_side_idx: None,
            phase_context: PhaseContext::default(),
            skill_pools: HashMap::new(),
            global_skill_pool: HashMap::new(),
            log: Vec::new(),
            events: Vec::new(),
            event_phases: Vec::new(),
            current_phase: String::new(),
            current_turn_phase: TurnPhase::None,
            turn_resume_step: 0,
            turn_end_loop_iteration: 0,
            turn_end_trigger_count: 0,
            turn_end_side_order: [0, 1],
            pending_switch: None,
            deferred_switch: Vec::new(),
            needs_skill_reselection: false,
            pause_after_resonance: false,
            pending_evolution_direction: None,
            switched_in_this_turn: HashSet::new(),
            pets_triggered_trait_this_turn: HashSet::new(),
            used_attack_skill_this_turn: HashSet::new(),
            used_attack_skill_pets_this_turn: HashSet::new(),
            used_status_skill_this_turn: HashSet::new(),
            used_skill_types_this_turn: HashSet::new(),
            skill_type_use_counts: [HashMap::new(), HashMap::new()],
            used_skill_energy_cost_sum_this_turn: 0,
            last_turn_used_skill_energy_cost_sum: 0,
            last_used_skill_by_side: [None, None],
            pending_entry_state_by_side: [None, None],
            last_turn_triggered_traits: HashSet::new(),
            counter_success_side_this_turn: None,
            protocol_counter_success_hint: None,
            skill_first_idx_this_turn: None,
            had_priority_decision_this_turn: false,
            speed_duel_pet_ids_this_turn: None,
            speed_duel_speeds_this_turn: None,
            last_turn_counter_success_side: None,
            last_turn_used_attack_skill: HashSet::new(),
            last_turn_used_status_skill: HashSet::new(),
            last_turn_used_skill_types: HashSet::new(),
            last_turn_skill_first_idx: None,
            last_turn_had_priority_decision: false,
            last_turn_speed_duel_pet_ids: None,
            last_turn_speed_duel_speeds: None,
            heal_hook_side: None,
            rng_seed: 0,
            dice_effects: Vec::new(),
            dice_turn_end_applied_turn: None,
            cost3_skill_use_count: [0, 0],
        };
        // 队伍组成填充（对齐 Dart `n`：battle_state_mapper 初始化时一次性填充，
        // 每只精灵的 teammate_types = 同侧**其他**精灵的属性并集，不含自己）。
        // 此前全库无写入点 ⇒ 虫群突袭/壮胆等队伍协作特性恒不生效（审计 P1）。
        // 占位槽（is_placeholder）属性为空集，天然不影响结果。
        for side in state.sides.iter_mut() {
            for i in 0..side.pets.len() {
                let teammate: HashSet<String> = side
                    .pets
                    .iter()
                    .enumerate()
                    .filter(|(j, _)| *j != i)
                    .flat_map(|(_, p)| p.spec.types.iter().cloned())
                    .collect();
                side.pets[i].teammate_types = teammate;
            }
        }
        // 技能池单点灌入（ADR-294 AD-6）：`spec.skill_pool` 非空 → 用它（复写/取念/
        // 借用的候选来源 + 夺目授予候选）；为空 → 回退携带面（旧快照/旧客户端语义，
        // 候选自然是空，变形技不生效但不 panic）。此前联机服务端从未灌过池 ⇒
        // 联机复写候选恒空（「抽不到技能」原因之一）。
        for side in state.sides.iter() {
            for pet in side.pets.iter() {
                let pool = if pet.spec.skill_pool.is_empty() {
                    pet.spec.skills.clone()
                } else {
                    pet.spec.skill_pool.clone()
                };
                state.skill_pools.insert(pet.spec.id.clone(), pool);
            }
        }
        state
    }
}

impl BattleSide {
    /// 洛克王国 PVP 初始生命格（命格）——规则数值唯一真源（L1-018）：
    /// 本常量与 `rule_export::initial_lives()`（FFI/WASM 规则查询）同源，目标端禁止另行硬编码。
    pub const INITIAL_LIVES: i32 = 4;

    /// 由队伍规格与参战精灵构造一方（裁判初始化用）。
    ///
    /// `lives` 取 [`INITIAL_LIVES`]（默认 4，洛克王国 PVP 生命格），首发精灵为 `pets[0]`。
    pub fn new(team_spec: BattleTeamSpec, pets: Vec<PetBattleState>) -> Self {
        Self::new_with_lives(team_spec, pets, Self::INITIAL_LIVES)
    }

    /// 由队伍规格与参战精灵构造一方，**显式指定初始命格**（2026-10-15 格式规则参数化）。
    ///
    /// 当前实际实现效果：`lives` 直接写入本侧命格；调用方（服务端裁判）应传
    /// [`crate::models::match_format::MatchFormat::initial_lives`] 的格式单点值
    /// （3v3=2 / 6v6=4，L1-018 禁止调用方自行推导）。客户端快照路径的
    /// `SnapSide.lives` 覆写机制不变（boundary-common 同口径）。
    pub fn new_with_lives(team_spec: BattleTeamSpec, pets: Vec<PetBattleState>, lives: i32) -> Self {
        // 共鸣魔法使用次数按队伍配置类型初始化（对齐 Flutter
        // battle_state_initializer：resonanceUsesLeft = resonanceMagic?.maxUses）。
        // 无共鸣魔法 / 未知类型 → 0（禁用）。
        let resonance_uses_left = resonance_max_uses(team_spec.resonance_magic.as_deref());
        Self {
            team_spec,
            pets,
            current_idx: 0,
            lives,
            resonance_uses_left,
            resonance_cooldown: 0,
            pos_mark: None,
            neg_mark: None,
            extra_pos_marks: Vec::new(),
            extra_neg_marks: Vec::new(),
            dragon_mark_applied_turn: None,
            skip_to_end: false,
            devotions: HashMap::new(),
            inherited_damage_reduction: None,
            inherited_switch_in_buff: None,
            inherited_stat_buffs: None,
            inherited_permanent_buffs: None,
            inherited_permanent_cost_reduction: None,
            pending_switch_out_reason: None,
        }
    }
}

impl BattleState {
    pub(crate) fn rules_for_side(&self, side: usize) -> &crate::balance::BattleRules {
        static ORIGINAL: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM;
        self.sides.get(side).and_then(|s| s.pets.get(s.current_idx))
            .map(|p| p.parameter_rules()).unwrap_or(&ORIGINAL)
    }
}
