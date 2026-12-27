//! 技能效果事实探针（ADR-111 §3.1-B / S2a，2026-10-13）。
//!
//! 效果原子的真源 = 对战引擎实际实现（用户拍板，不从效果文本解析）：
//! - **探针式差分**：沙盒 BattleState 标准场景走真实 `SkillPhaseResolver` 技能结算，
//!   与「同字段未注册名」的纯伤害基线差分，隔离出效果贡献（增减益/异常/治疗吸血/
//!   能量收支/效果导致的额外伤害）；新增效果自动被覆盖（自维护）。
//! - **参数查询面**：`SkillEffectRegistry` trait 的无副作用查询方法直取数值原子
//!   （吸血率/应对威力修正/条件威力修正/打断/无视抵抗等）。
//!
//! 近似假设（ADR-111 §3.2，L1-019 登记）：条件触发型效果取三场景（标准/我方低血/
//! 敌方带灼烧）差分极值并集；连击等随机量在固定种子下取单次实现值。
//!
//! 消费方：`data-pipeline` 评分生成器（静态产物 skill_scores.json 的效果原子输入）。
//! ✅ 符合 L1-001（battle-core → damage-core 单向依赖）/ L1-018（效果语义引擎单源）。

use std::collections::HashMap;

use serde::Serialize;

use crate::engine::battle_engine::BattleEngine;
use crate::engine::skill_phase_resolver::SkillPhaseResolver;
use crate::models::battle_action::BattleAction;
use crate::models::battle_pet_spec::BattlePetSpec;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::{BattleSide, BattleState, Weather};
use crate::models::buff::{BuffEntry, BuffKey, BuffPolarity, BuffType};
use crate::models::pet_battle_state::PetBattleState;
use crate::models::skill_choice::SkillChoice;
use crate::models::status_effect::{StatusEffect, StatusType};

/// 单技能效果事实（探针差分 + 查询面原子；序列化供生成器消费）。
#[derive(Debug, Clone, Serialize, Default)]
pub struct SkillEffectFacts {
    pub skill_id: i64,
    pub skill_name: String,
    /// 是否注册于技能效果注册表（false = 引擎默认行为，效果原子恒空）。
    pub registered: bool,
    // ── 探针差分原子（已扣基线；三场景取绝对值极值并集） ──
    /// 我方（施放者）HP 变化（正 = 回复/吸血等）。
    pub attacker_hp_delta: i32,
    /// 敌方 HP 变化（通常为负 = 效果导致的额外伤害/固定伤）。
    pub defender_hp_delta: i32,
    /// 我方能量净变化（效果导致的收支，技能基础能耗已在基线扣除）。
    pub attacker_energy_delta: i32,
    /// 敌方能量净变化（能耗增加类效果为负）。
    pub defender_energy_delta: i32,
    /// 我方增益减益（键 = BuffKey Debug 串，值 = 层数；正=增益负=减益）。
    pub attacker_buffs: HashMap<String, i32>,
    pub defender_buffs: HashMap<String, i32>,
    /// 敌方异常状态（毒/灼烧/冻结… → 层数）。
    pub defender_statuses: HashMap<String, i32>,
    /// 我方获得的奉献层数（队伍级永久；键 = DevotionType Debug 串）。
    pub attacker_devotions: HashMap<String, i32>,
    /// 敌方获得的奉献层数。
    pub defender_devotions: HashMap<String, i32>,
    /// 我方异常状态（自伤型）。
    pub attacker_statuses: HashMap<String, i32>,
    // ── 2026-10-22 第一批补覆盖（校准报告缺口清单①②③族） ──
    /// 我方 HP 变化占最大生命比例（正=回复；评分只认比例口径，绝对值见上）。
    pub attacker_heal_frac: f64,
    /// 敌方 HP 变化占其最大生命比例（负=掉血）。
    pub defender_hp_shift_frac: f64,
    /// 永久威力成长合计（skill_overrides.power_delta + persistent_power_bonuses 求和）。
    pub permanent_power_delta: i32,
    /// 永久连击成长合计（skill_overrides.hit_count_delta 求和）。
    pub permanent_hit_delta: i32,
    /// 永久能耗变化合计（负=变便宜；含 skill_overrides.cost_delta 与全技能减能键）。
    pub permanent_cost_delta: i32,
    /// **敌方**的永久威力成长（敌方变强 = 我方损失；联动装置/冰晶坠类双侧效果）。
    pub defender_permanent_power_delta: i32,
    /// 敌方永久连击成长。
    pub defender_permanent_hit_delta: i32,
    /// 敌方永久能耗变化（正=敌方变贵 = 我方收益）。
    pub defender_permanent_cost_delta: i32,
    // ── 应对成功分支（2026-10-25：用户口径「应对成功/失败的收益完全不同」） ──
    /// 应对成功时的原子（`apply_on_counter_success` 直跑差分；评分侧按触发概率折扣）。
    /// 该分支只有对手出对应类别技能时才兑现，且失败分支无收益、只损失能耗。
    pub counter_attacker_energy_delta: i32,
    pub counter_defender_energy_delta: i32,
    pub counter_attacker_buffs: HashMap<String, i32>,
    pub counter_defender_buffs: HashMap<String, i32>,
    pub counter_attacker_statuses: HashMap<String, i32>,
    pub counter_defender_statuses: HashMap<String, i32>,
    pub counter_attacker_devotions: HashMap<String, i32>,
    pub counter_defender_devotions: HashMap<String, i32>,
    pub counter_permanent_power_delta: i32,
    pub counter_permanent_hit_delta: i32,
    pub counter_permanent_cost_delta: i32,
    // ── 2026-10-25 第二批补覆盖（D5：天气/印记/换人控制/明暗分支标记） ──
    /// 应对成功分支的 HP 比例（回血/换血类应对收益；酶浓度调整 20% 回血）。
    pub counter_attacker_heal_frac: f64,
    pub counter_defender_hp_shift_frac: f64,
    /// 是否固有明暗选择技（生成器据此后补 明/暗 双分）。
    pub is_choice: bool,
    /// 技能改变的天气编码（0=未改变；1=Snow/2=Sandstorm/3=Rain/4=Thunder）。
    pub weather_code: i32,
    /// 天气持续回合变化（正=设置/延长）。
    pub weather_turns_delta: i32,
    /// 我方/敌方队伍印记总层数变化（星陨/暗涌等）。
    pub attacker_marks: i32,
    pub defender_marks: i32,
    /// 强制换人标记（自身脱场 / 使敌方脱场）。
    pub forced_switch_self: bool,
    pub forced_switch_enemy: bool,
    /// 应对成功分支的强制换人（羽刃/吓退等应对成功才脱场）。
    pub counter_forced_switch_self: bool,
    pub counter_forced_switch_enemy: bool,
    /// 技能生效后的减伤比例（1 - 受伤倍率；含号位条件减伤，相位移动）。
    pub damage_reduction: f64,
    /// 下一次技能能耗修正（蓄水 -6；延迟收益，评分侧按下一技能典型能耗折价）。
    pub next_skill_cost_delta: i32,
    /// 使敌方返场（远程访问；引擎只对已离场目标生效，按「近似晒太阳」固定当量）。
    pub forces_enemy_return: bool,
    // ── 参数查询面原子（registry trait 直取，P0 场景状态） ──
    pub lifesteal_rate: f64,
    pub counter_power_percent_delta: f64,
    pub counter_power_bonus: i32,
    pub counter_interrupts: bool,
    pub counter_ignores_resistance: bool,
    pub conditional_power_percent_delta: f64,
    pub conditional_power_bonus: i32,
    pub conditional_hit_count_delta: i32,
    pub conditional_cost_delta: i32,
    pub conditional_priority_delta: i32,
    pub position_locked: bool,
}

/// 探针场景（ADR-111 §3.2 场景表）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Scenario {
    /// P0 标准：双方满血、无异常、满能量。
    Standard,
    /// P1 我方低血（20%）：条件触发型（斩杀/低血加成）覆盖。
    AttackerLowHp,
    /// P2 敌方带灼烧 1 层：应对/连锁型覆盖。
    DefenderStatused,
    /// P3 双方带增益（我方 2 增益 + 1 减益、敌方 2 增益）：驱散/翻倍/交换类
    /// 需要「已有增益可操作」才现身（2026-10-22 补覆盖③族）。
    BothBuffed,
    /// P4 我方危急血（10%，<20% 阈值）：马步明支回血等临界治疗效果。
    AttackerCriticalHp,
    /// P5 敌方带萌化：拆礼物「敌方有萌化则威力+100」。
    DefenderMoed,
    /// P6 沙暴天气：扬尘「沙暴时先手+1」、地系减耗。
    Sandstorm,
    /// P7 上回合双方均使用过水系技能：奇点「星陨印记」条件。
    LastTurnWater,
    /// P8 蓄力期间已累积敌方威力（怨力打击：按敌方威力 1~max 的期望 100 计）。
    ChargedAccumulated,
}

/// 探针场景全集（差分取并集；2026-10-25 第二批补 P4~P8）。
const SCENARIOS: [Scenario; 9] = [
    Scenario::Standard,
    Scenario::AttackerLowHp,
    Scenario::DefenderStatused,
    Scenario::BothBuffed,
    Scenario::AttackerCriticalHp,
    Scenario::DefenderMoed,
    Scenario::Sandstorm,
    Scenario::LastTurnWater,
    Scenario::ChargedAccumulated,
];

/// 蓄力累积的敌方威力期望（用户 2026-10-25 口径：按敌方技能威力 1~max 取期望；
/// 当前 max=200（升龙咆哮），(1+200)/2 ≈ 100）。怨力打击威力 = 累积×3。
const CHARGED_ENEMY_POWER_EXPECTED: i32 = 100;

/// 克制解析（生产同源：damage-core 全量表；探针双方恒 normal → 实际恒 1.0，
/// 保留真实 resolver 保证未来场景变化时不失真）。
fn probe_type_multiplier(attack: &str, defend_types: &[String]) -> f64 {
    let Some(atk) = damage_core::element_type::ElementType::from_name(attack) else {
        return 1.0;
    };
    let def: Vec<_> = defend_types
        .iter()
        .filter_map(|d| damage_core::element_type::ElementType::from_name(d))
        .collect();
    damage_core::type_chart::full_type_chart().multiplier_against(atk, &def)
}

/// 我方/敌方一侧的探针快照（差分面）。
#[derive(Debug, Default, Clone)]
struct PetSnapshot {
    hp: i32,
    max_hp: i32,
    energy: i32,
    buffs: HashMap<String, i32>,
    statuses: HashMap<String, i32>,
    /// 队伍级奉献（BattleSide.devotions；换人不消失、永久生效）。
    devotions: HashMap<String, i32>,
    /// 队伍印记总层数（正/负主印记 + 额外印记；星陨/暗涌等）。
    marks: i32,
    /// 天气编码（0=None/1=Snow/2=Sandstorm/3=Rain/4=Thunder）与剩余回合。
    weather_code: i32,
    weather_turns: i32,
    /// 强制换人标记（应对成功脱场等）。
    pending_switch_out: bool,
    /// 本次技能生效后的减伤比例（1 - incoming_damage_multiplier；防护/相位移动号位等）。
    damage_reduction: f64,
    /// 下一次技能能耗修正（蓄水 -6 等；延迟收益）。
    next_skill_cost_delta: i32,
    /// 永久成长面（Δ 用；take 时直接读三源合计）。
    power_growth: i32,
    hit_growth: i32,
    cost_growth: i32,
}

impl PetSnapshot {
    fn take(state: &BattleState, side_idx: usize) -> Self {
        let pet = state.sides[side_idx].current_pet();
        let mut buffs = HashMap::new();
        for (k, v) in &pet.buffs {
            buffs.insert(format!("{k:?}"), v.stacks);
        }
        for (k, v) in pet.permanent_buffs.iter().chain(pet.permanent_debuffs.iter()) {
            *buffs.entry(format!("{k:?}")).or_insert(0) += v.stacks;
        }
        let statuses = pet
            .status_effects
            .iter()
            .map(|s| (format!("{:?}", s.r#type), s.stacks))
            .collect();
        // 永久成长三源：per-skill 覆写（威力/连击/能耗）+ 全局威力加成 + 全技能减能键。
        let power_growth = pet.skill_overrides.values().map(|m| m.power_delta).sum::<i32>()
            + pet.persistent_power_bonuses.values().sum::<i32>();
        let hit_growth = pet.skill_overrides.values().map(|m| m.hit_count_delta).sum::<i32>();
        // 能耗成长四键（2026-10-25 补）：赤子之心 `permanentCostReduction`（换人保留）+
        // 防御/水系等 `costReduction`（换人清除但本局内持续）+ 敌方 `costIncrease`（全技能）
        // / `attackCostIncrease`（仅攻击技，按全技能近似——偏保守地高估其收益）。
        let tb = |k: &str| pet.trait_buffs.get(k).copied().unwrap_or(0);
        let cost_growth = pet.skill_overrides.values().map(|m| m.cost_delta).sum::<i32>()
            - tb("permanentCostReduction")
            - tb("costReduction")
            + tb("costIncrease")
            + tb("attackCostIncrease");
        let side = &state.sides[side_idx];
        let marks = side.pos_mark.as_ref().map(|m| m.stacks).unwrap_or(0)
            + side.neg_mark.as_ref().map(|m| m.stacks).unwrap_or(0)
            + side.extra_pos_marks.iter().map(|m| m.stacks).sum::<i32>()
            + side.extra_neg_marks.iter().map(|m| m.stacks).sum::<i32>();
        let weather_code = match state.weather {
            Weather::None => 0,
            Weather::Snow => 1,
            Weather::Sandstorm => 2,
            Weather::Rain => 3,
            Weather::Thunder => 4,
            Weather::Dreamland => 5,
        };
        Self {
            hp: pet.current_hp,
            max_hp: pet.max_hp,
            energy: pet.energy,
            buffs,
            statuses,
            devotions: side
                .devotions
                .iter()
                .map(|(k, v)| (format!("{k:?}"), *v))
                .collect(),
            marks,
            weather_code,
            weather_turns: state.weather_turns,
            pending_switch_out: pet.pending_switch_out,
            damage_reduction: pet
                .incoming_damage_multiplier_this_turn
                .map(|m| (1.0 - m).clamp(0.0, 1.0))
                .unwrap_or(0.0),
            next_skill_cost_delta: pet
                .trait_buffs
                .get("nextSkillCostDelta")
                .copied()
                .unwrap_or(0),
            power_growth,
            hit_growth,
            cost_growth,
        }
    }

    /// 中性量级（**仅供明暗分支择优**，不参与评分定价）：hp/能量绝对值 + 层数
    /// 绝对值 + 成长绝对值求和；同一量级下先到者胜（明分支优先，与引擎默认一致）。
    fn magnitude(&self) -> i64 {
        let layers: i32 = self.buffs.values().chain(self.statuses.values())
            .chain(self.devotions.values()).map(|v| v.abs()).sum();
        self.hp.abs() as i64
            + self.energy.abs() as i64 * 3
            + layers as i64 * 30
            + (self.power_growth.abs() + self.hit_growth.abs() + self.cost_growth.abs()) as i64 * 10
    }

    /// 快照差（self - before）：数值相减、映射按栈数差。
    fn diff(&self, before: &Self) -> Self {
        let mut buffs = HashMap::new();
        for k in self.buffs.keys().chain(before.buffs.keys()) {
            let a = self.buffs.get(k).copied().unwrap_or(0);
            let b = before.buffs.get(k).copied().unwrap_or(0);
            if a != b {
                buffs.insert(k.clone(), a - b);
            }
        }
        let mut statuses = HashMap::new();
        for k in self.statuses.keys().chain(before.statuses.keys()) {
            let a = self.statuses.get(k).copied().unwrap_or(0);
            let b = before.statuses.get(k).copied().unwrap_or(0);
            if a != b {
                statuses.insert(k.clone(), a - b);
            }
        }
        let mut devotions = HashMap::new();
        for k in self.devotions.keys().chain(before.devotions.keys()) {
            let a = self.devotions.get(k).copied().unwrap_or(0);
            let b = before.devotions.get(k).copied().unwrap_or(0);
            if a != b {
                devotions.insert(k.clone(), a - b);
            }
        }
        Self {
            hp: self.hp - before.hp,
            max_hp: self.max_hp.max(before.max_hp),
            energy: self.energy - before.energy,
            buffs,
            statuses,
            devotions,
            marks: self.marks - before.marks,
            weather_code: if self.weather_code != before.weather_code { self.weather_code } else { 0 },
            weather_turns: self.weather_turns - before.weather_turns,
            pending_switch_out: self.pending_switch_out && !before.pending_switch_out,
            damage_reduction: self.damage_reduction - before.damage_reduction,
            next_skill_cost_delta: self.next_skill_cost_delta - before.next_skill_cost_delta,
            power_growth: self.power_growth - before.power_growth,
            hit_growth: self.hit_growth - before.hit_growth,
            cost_growth: self.cost_growth - before.cost_growth,
        }
    }

    /// 四场景合并：数值与映射取绝对值更大者（条件触发在特定场景才现身）。
    fn merge_max_abs(&mut self, other: &Self) {
        self.hp = if other.hp.abs() > self.hp.abs() { other.hp } else { self.hp };
        self.max_hp = self.max_hp.max(other.max_hp);
        self.energy =
            if other.energy.abs() > self.energy.abs() { other.energy } else { self.energy };
        self.power_growth = if other.power_growth.abs() > self.power_growth.abs() {
            other.power_growth
        } else {
            self.power_growth
        };
        self.hit_growth = if other.hit_growth.abs() > self.hit_growth.abs() {
            other.hit_growth
        } else {
            self.hit_growth
        };
        self.cost_growth = if other.cost_growth.abs() > self.cost_growth.abs() {
            other.cost_growth
        } else {
            self.cost_growth
        };
        self.marks = if other.marks.abs() > self.marks.abs() { other.marks } else { self.marks };
        self.weather_code = if other.weather_code != 0 { other.weather_code } else { self.weather_code };
        self.weather_turns = if other.weather_turns.abs() > self.weather_turns.abs() {
            other.weather_turns
        } else {
            self.weather_turns
        };
        self.pending_switch_out |= other.pending_switch_out;
        self.damage_reduction = if other.damage_reduction.abs() > self.damage_reduction.abs() {
            other.damage_reduction
        } else {
            self.damage_reduction
        };
        self.next_skill_cost_delta = if other.next_skill_cost_delta.abs() > self.next_skill_cost_delta.abs() {
            other.next_skill_cost_delta
        } else {
            self.next_skill_cost_delta
        };
        for (k, v) in &other.buffs {
            let cur = self.buffs.get(k).copied().unwrap_or(0);
            if v.abs() > cur.abs() {
                self.buffs.insert(k.clone(), *v);
            }
        }
        for (k, v) in &other.statuses {
            let cur = self.statuses.get(k).copied().unwrap_or(0);
            if v.abs() > cur.abs() {
                self.statuses.insert(k.clone(), *v);
            }
        }
        for (k, v) in &other.devotions {
            let cur = self.devotions.get(k).copied().unwrap_or(0);
            if v.abs() > cur.abs() {
                self.devotions.insert(k.clone(), *v);
            }
        }
    }

    /// 逐字段累加（号位平均用）。
    fn accumulate(&mut self, other: &Self) {
        self.hp += other.hp;
        self.max_hp = self.max_hp.max(other.max_hp);
        self.energy += other.energy;
        self.power_growth += other.power_growth;
        self.hit_growth += other.hit_growth;
        self.cost_growth += other.cost_growth;
        self.marks += other.marks;
        self.weather_turns += other.weather_turns;
        self.pending_switch_out |= other.pending_switch_out;
        self.damage_reduction += other.damage_reduction;
        self.next_skill_cost_delta += other.next_skill_cost_delta;
        if other.weather_code != 0 {
            self.weather_code = other.weather_code;
        }
        for (k, v) in &other.buffs {
            *self.buffs.entry(k.clone()).or_insert(0) += *v;
        }
        for (k, v) in &other.statuses {
            *self.statuses.entry(k.clone()).or_insert(0) += *v;
        }
        for (k, v) in &other.devotions {
            *self.devotions.entry(k.clone()).or_insert(0) += *v;
        }
    }

    /// 按 1/n 缩放（四舍五入；映射里 0 值键剔除）。
    fn scale_mean(&mut self, n: i32) {
        if n <= 1 {
            return;
        }
        let nf = n as f64;
        self.hp = (self.hp as f64 / nf).round() as i32;
        self.energy = (self.energy as f64 / nf).round() as i32;
        self.power_growth = (self.power_growth as f64 / nf).round() as i32;
        self.hit_growth = (self.hit_growth as f64 / nf).round() as i32;
        self.cost_growth = (self.cost_growth as f64 / nf).round() as i32;
        self.marks = (self.marks as f64 / nf).round() as i32;
        self.weather_turns = (self.weather_turns as f64 / nf).round() as i32;
        self.damage_reduction /= nf;
        self.next_skill_cost_delta = (self.next_skill_cost_delta as f64 / nf).round() as i32;
        self.buffs.retain(|_, v| {
            *v = (*v as f64 / nf).round() as i32;
            *v != 0
        });
        self.statuses.retain(|_, v| {
            *v = (*v as f64 / nf).round() as i32;
            *v != 0
        });
        self.devotions.retain(|_, v| {
            *v = (*v as f64 / nf).round() as i32;
            *v != 0
        });
    }
}

/// 探针基线名（保证不与任何注册效果撞名 → 走引擎默认纯结算路径）。
const BASELINE_NAME: &str = "探针基线技ADR111";

fn probe_filler_skill(slot: usize) -> BattleSkillSpec {
    BattleSkillSpec {
        id: format!("probe-filler-{slot}"),
        name: "探针填充技".to_string(),
        power: 1,
        r#type: "normal".to_string(),
        category: "physical".to_string(),
        priority: -5,
        energy_cost: 0,
        max_hits: None,
        has_additional_effects: false,
        dynamic_neighbors: false, legendary_exclusive: false,
        transmission: 0,
        has_burst: false,
        counter_power_preapplied: false,
        counter_type: "none".to_string(),
        is_combo: false,
        is_interrupt: false,
        is_charge_skill: false,
        is_swift: false,
        is_common: false,
        qiao_bian_scope: None,
        self_cooldown: 0,
    }
}

/// 构建探针对局：攻击者携带待测技 + 填充技补满 **4 槽**（引擎部分效果实现
/// 构造号位顺序：让待测技（spec 索引 0）落在 `pos` 号位上，其余填充技顺序补位。
///
/// 号位条件效果（械斗 1 号位+60、传感器 1/3 号位+1 连击、齿轮切开 1/3 号位-2 能耗）
/// 只在 `skill_slot_order` 有值时才被 `slot_position` 解析到；探针必须显式给号位。
fn slot_order_with_skill_at(pos: usize) -> Vec<i32> {
    let mut rest = vec![1, 2, 3];
    (0..4)
        .map(|i| if i == pos { 0 } else { rest.remove(0) })
        .collect()
}

/// 对手填充技的类别选择（2026-10-25）：主探针必须**避免触发应对成功**，否则
/// 「应对成功收益」会混进基础原子、无法拆出「应对失败」分支。按被测技的应对类型
/// 反选一个它打不到的类别（对应关系见引擎 `can_counter`）：
/// - 无应对 / 防御技自动应对 / 应对攻击 → 对手用**状态**技（不被应对）
/// - 应对防御 / 应对状态 → 对手用**攻击**技（不被应对）
fn counter_avoiding_filler_category(skill: &BattleSkillSpec) -> &'static str {
    match skill.counter_type.trim() {
        "counter_defense" | "counterDefense" | "counter_status" | "counterStatus" => "attack",
        _ => "status",
    }
}

fn probe_filler_skill_cat(slot: usize, category: &str) -> BattleSkillSpec {
    let mut s = probe_filler_skill(slot);
    s.category = category.to_string();
    if category != "physical" && category != "magical" {
        s.power = 0;
    }
    s
}

/// 构建探针对局：攻击者携带待测技 + 填充技补满 **4 槽**（引擎部分效果实现
/// 构造号位顺序：让待测技（spec 索引 0）落在 `pos` 号位上，其余填充技顺序补位。
///
/// 号位条件效果（械斗 1 号位+60、传感器 1/3 号位+1 连击、齿轮切开 1/3 号位-2 能耗）
/// 只在 `skill_slot_order` 有值时才被 `slot_position` 解析到；探针必须显式给号位。

/// 假定携带位恒 4，如「过山车」环形移位取 [3]），敌方仅填充技。
///
/// 高血量/高能量防御者保证技能永远结算完成（不因阵亡/缺能中断效果链）。
fn build_state(skill: &BattleSkillSpec, scenario: Scenario, slot_pos: usize) -> BattleState {
    let filler_category = counter_avoiding_filler_category(skill);
    let filler_main = probe_filler_skill_cat(0, filler_category);
    let attacker_spec = BattlePetSpec {
        id: "probe-attacker".to_string(),
        name: "探针攻击者".to_string(),
        types: vec!["normal".to_string()],
        skills: vec![
            skill.clone(),
            probe_filler_skill(1),
            probe_filler_skill(2),
            probe_filler_skill(3),
        ],
        stats: crate::models::battle_pet_spec::PetStatsSpec {
            hp: 1000,
            attack: 150,
            magic_attack: 150,
            defense: 120,
            magic_defense: 120,
            speed: 100,
        },
        ..Default::default()
    };
    let defender_spec = BattlePetSpec {
        id: "probe-defender".to_string(),
        name: "探针防守者".to_string(),
        types: vec!["normal".to_string()],
        skills: vec![filler_main],
        stats: crate::models::battle_pet_spec::PetStatsSpec {
            hp: 5000,
            attack: 100,
            magic_attack: 100,
            defense: 120,
            magic_defense: 120,
            speed: 50,
        },
        ..Default::default()
    };
    let mut attacker = PetBattleState {
        spec: attacker_spec,
        instance_id: 0,
        max_hp: 1000,
        current_hp: 1000,
        energy: 30,
        energy_cap: 30,
        skill_slot_order: slot_order_with_skill_at(slot_pos),
        ..Default::default()
    };
    if scenario == Scenario::AttackerLowHp {
        attacker.current_hp = 200;
    }
    let mut defender = PetBattleState {
        spec: defender_spec,
        instance_id: 1,
        max_hp: 5000,
        current_hp: 5000,
        energy: 30,
        energy_cap: 30,
        ..Default::default()
    };
    if scenario == Scenario::DefenderStatused {
        defender.status_effects.push(StatusEffect {
            r#type: StatusType::Burn,
            stacks: 1,
            parasited_by: None,
        });
    }
    if scenario == Scenario::BothBuffed {
        // 预置增益面：驱散/翻倍/交换类效果只有「已有增益/减益可操作」时差分才非零。
        let typed = |t: BuffType| BuffKey::Typed {
            buff_type: t,
            halved: false,
            source: None,
            from_trait: false,
        };
        let entry = |stacks: i32| BuffEntry {
            stacks,
            polarity: if stacks >= 0 { BuffPolarity::Positive } else { BuffPolarity::Negative },
            parasite_source: None,
            duration: None,
        };
        attacker.buffs.insert(typed(BuffType::Attack), entry(2));
        attacker.buffs.insert(typed(BuffType::Speed), entry(1));
        attacker.buffs.insert(typed(BuffType::MagicAttack), entry(-1)); // 我方一条减益
        defender.buffs.insert(typed(BuffType::Defense), entry(2));
        defender.buffs.insert(typed(BuffType::MagicAttack), entry(1));
    }
    if scenario == Scenario::AttackerCriticalHp {
        attacker.current_hp = 100; // 10%（<20% 阈值，马步明支回血）
    }
    if scenario == Scenario::DefenderMoed {
        defender.moe_stacks = 1; // 拆礼物：敌方有萌化则威力+100
    }
    if scenario == Scenario::ChargedAccumulated {
        attacker.charged_enemy_power_accumulated = Some(CHARGED_ENEMY_POWER_EXPECTED);
    }
    let (weather, weather_turns) = match scenario {
        Scenario::Sandstorm => (Weather::Sandstorm, 8),
        _ => (Weather::None, 0),
    };
    let mut last_turn_used_skill_types = std::collections::HashSet::new();
    if scenario == Scenario::LastTurnWater {
        last_turn_used_skill_types.insert("water".to_string()); // 奇点：上回合双方用水系技
    }
    BattleState {
        sides: vec![
            BattleSide { pets: vec![attacker], current_idx: 0, lives: 4, ..Default::default() },
            BattleSide { pets: vec![defender], current_idx: 0, lives: 4, ..Default::default() },
        ],
        turn: 1,
        weather,
        weather_turns,
        last_turn_used_skill_types,
        ..Default::default()
    }
}

/// 跑一局技能阶段，返回 (攻方差分, 守方差分)。
fn run_once(
    skill: &BattleSkillSpec,
    scenario: Scenario,
    slot_pos: usize,
    choice: Option<SkillChoice>,
) -> (PetSnapshot, PetSnapshot) {
    let mut state = build_state(skill, scenario, slot_pos);
    let before = (PetSnapshot::take(&state, 0), PetSnapshot::take(&state, 1));
    let engine = BattleEngine::new(None, None, probe_type_multiplier);
    let actions = [
        BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: choice },
        BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
    ];
    let _decided = SkillPhaseResolver::resolve(&mut state, &engine, &actions);
    (
        PetSnapshot::take(&state, 0).diff(&before.0),
        PetSnapshot::take(&state, 1).diff(&before.1),
    )
}

/// 探针单个技能的效果事实（全场景 + 查询面）。
pub fn probe_skill(skill: &BattleSkillSpec) -> SkillEffectFacts {
    probe_skill_inner(skill, None)
}

/// 明暗选择技指定分支的事实（生成器算「明/暗双分」用；非选择技返回空效果）。
pub fn probe_skill_choice(skill: &BattleSkillSpec, choice: SkillChoice) -> SkillEffectFacts {
    probe_skill_inner(skill, Some(choice))
}

fn probe_skill_inner(skill: &BattleSkillSpec, forced_choice: Option<SkillChoice>) -> SkillEffectFacts {
    let engine = BattleEngine::new(None, None, probe_type_multiplier);
    let registered = engine.skill_effect_registry.resolve(&skill.name).is_some();

    // 基线 = 全字段同、名不同（未注册 → 纯伤害路径），差分即效果贡献。
    let mut baseline = skill.clone();
    baseline.name = BASELINE_NAME.to_string();

    // 明暗选择技（振翅/沙石阵/蒸汽进行曲）→ 明/暗两分支各自成峰。
    let is_choice = engine
        .skill_effect_registry
        .resolve(&skill.name)
        .map(|e| e.is_choice_skill())
        .unwrap_or(false);
    // 号位期望口径（2026-10-22，社区模板算法）：传动技每回合移动号位，号位条件
    // 加成应按 4 个号位的**期望**计入（械斗 45×4+60=240 → 每回合 60；传感器
    // 2+3+2+3=10 连击/4 回合）。非传动技号位固定，直接取 1 号位。
    let transmission = skill.transmission.max(0);
    let slot_positions: Vec<usize> = if transmission > 0 { (0..4).collect() } else { vec![0] };
    // 明暗选择技：**按分支整体择优**（不是按字段并集——沙石阵明=物防+9 / 暗=魔防+9，
    // 并集会虚增成双防+18）。分支优劣用中性量级比较（hp/能量/层数绝对值求和），
    // 评分定价仍只由 damage-core 决定（本处不引入价格常数）。
    let branch = |choice: Option<SkillChoice>| {
        let mut a = PetSnapshot::default();
        let mut d = PetSnapshot::default();
        for scenario in SCENARIOS {
            let mut sa = PetSnapshot::default();
            let mut sd = PetSnapshot::default();
            for &pos in &slot_positions {
                let (pa, pd) = run_once(skill, scenario, pos, choice);
                let (ba, bd) = run_once(&baseline, scenario, pos, choice);
                sa.accumulate(&pa.diff(&ba));
                sd.accumulate(&pd.diff(&bd));
            }
            sa.scale_mean(slot_positions.len() as i32);
            sd.scale_mean(slot_positions.len() as i32);
            a.merge_max_abs(&sa);
            d.merge_max_abs(&sd);
        }
        (a, d)
    };
    let mut atk = PetSnapshot::default();
    let mut def = PetSnapshot::default();
    if let Some(choice) = forced_choice {
        // 指定分支（明/暗双分）：不做择优，原样返回该分支事实。
        let (a, d) = branch(Some(choice));
        atk = a;
        def = d;
    } else if is_choice {
        // 选择权价值 = 玩家能选更好的一支。明/暗**没有额外能耗差异**（仅效果不同，
        // 用户 2026-10-25 确认）——两支的能耗成本相同，直接按效果量级择优。
        for choice in [SkillChoice::Light, SkillChoice::Dark] {
            let (a, d) = branch(Some(choice));
            let mag = a.magnitude() + d.magnitude();
            let cur = atk.magnitude() + def.magnitude();
            if mag > cur {
                atk = a;
                def = d;
            }
        }
    } else {
        let (a, d) = branch(None);
        atk = a;
        def = d;
    }
    // 防御技在主循环里已天然触发应对成功（敌方填充技是攻击，防御技自动应对），
    // 应对收益原子已并入主分支；其余类别（应对攻击/防御/状态的攻击/状态技）
    // 主循环不触发，需直调补齐。
    // HP 比例口径（评分只认这个）：差分 HP ÷ 该侧最大生命。max_hp 取四场景最大者
    // （P0/P1 攻方恒 1000，P3 亦同；合并时其余场景的 diff 不携带 max_hp 语义）。
    // 攻方按自身池归一（% 治疗效果与池大小无关）；**守方双分支归一**——
    // ① 固定/额外伤害（|delta| ≤ 200 ≈ 单次固定伤害上限）按 REF_DEFENDER_HP
    //    （≈ 实战 60 级典型血池 500）归一 → 1:1 伤害当量（30 点 = 30 当量）；
    // ② % 换血类（|delta| > 200，探针 5000 池下的绝对值远超固定伤害）按守方
    //    自身血池归一 → 80% 换血 = 0.8 条满血。单条效果 clamp ±1（最多一条满血）。
    const REF_DEFENDER_HP: f64 = 500.0;
    let attacker_heal_frac = if atk.max_hp > 0 { atk.hp as f64 / atk.max_hp as f64 } else { 0.0 };
    let defender_hp_shift_frac = if def.hp.abs() > 200 && def.max_hp > 0 {
        (def.hp as f64 / def.max_hp as f64).clamp(-1.0, 1.0)
    } else {
        (def.hp as f64 / REF_DEFENDER_HP).clamp(-1.0, 1.0)
    };
    // 基础连击数兜底（2026-10-22）：种子库 29 个技能描述含「N连击」但 max_hits 空
    //（权威库 max_hits 列亦全空），生成器读不到基础连击 → 单发计价漏连击。
    // 由生成器侧经 `base_hit_count` 字段传入（见 data-pipeline `parse_base_hits`）。

    // 应对成功分支（2026-10-25）：引擎在「对手出对应类别技能且本技能应对成功」时
    // 调 `apply_on_counter_success`（水环全技能减能 / 裂石物防−80% / 溶解驱散 /
    // 盐水浴减能 / 吓退脱场 / 羽刃紧急脱离…）。主探针的对手填充技已按被测技的应对
    // 类型反选为「打不到的类别」（`counter_avoiding_filler_category`），因此主分支
    // **恒为应对失败分支**；成功分支一律直调采集，两者互不污染（双分口径）。
    // 直调法同单元测试：构造等价 DamageResult 调 `apply_on_counter_success`，
    // 评分侧按触发概率折扣（此处不定价）。全场景 × 号位扫描取极值——回血类
    // （酶浓度调整 20%）在满血场景会被上限吃掉，必须靠低血/危急血场景才现身。
    // catch_unwind 防单个实现 panic 带崩全量。
    let mut counter_atk = PetSnapshot::default();
    let mut counter_def = PetSnapshot::default();
    if let Some(e) = engine.skill_effect_registry.resolve(&skill.name) {
        let result = crate::models::damage_result::DamageResult::new(100, 80, 80, 1.0, 1, 100);
        for scenario in SCENARIOS {
            for &pos in &slot_positions {
                let mut state = build_state(skill, scenario, pos);
                let before = (PetSnapshot::take(&state, 0), PetSnapshot::take(&state, 1));
                let run = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let mut ctx =
                        crate::engine::effect_context::EngineContext::new(&mut state, 0, 1);
                    if e.is_choice_skill() {
                        // 选择技的应对收益可能分明明暗（龙守望暗支=打断+眩晕）。
                        e.apply_on_counter_success_with_choice(
                            &mut ctx,
                            0,
                            1,
                            skill,
                            &result,
                            forced_choice.unwrap_or(SkillChoice::Light),
                        );
                    } else {
                        e.apply_on_counter_success(&mut ctx, 0, 1, skill, &result);
                    }
                    // 应对成功·出伤前档（官方 cast_moment 6/7，如崩拳 +100% 物攻）：
                    // 直调法同样补齐，避免前置 buff 在评分侧漏计价。
                    e.apply_on_counter_success_pre_damage(&mut ctx, 0, 1, skill);
                }));
                if run.is_err() {
                    state.add_log(format!(
                        "    [探针] {} 的 apply_on_counter_success 直调 panic，应对分支按空计",
                        skill.name
                    ));
                    continue;
                }
                counter_atk.merge_max_abs(&PetSnapshot::take(&state, 0).diff(&before.0));
                counter_def.merge_max_abs(&PetSnapshot::take(&state, 1).diff(&before.1));
            }
        }
    }

    let counter_attacker_heal_frac =
        if counter_atk.max_hp > 0 { counter_atk.hp as f64 / counter_atk.max_hp as f64 } else { 0.0 };
    let counter_defender_hp_shift_frac = if counter_def.hp.abs() > 200 && counter_def.max_hp > 0 {
        (counter_def.hp as f64 / counter_def.max_hp as f64).clamp(-1.0, 1.0)
    } else {
        (counter_def.hp as f64 / REF_DEFENDER_HP).clamp(-1.0, 1.0)
    };

    // 潜在钩子（2026-10-25 补 DBT-RATING-012）：回合末 / 受击钩子不在技能阶段派发，
    // 此前「绵里藏针（上回合未攻击 → 威力永久+20）」「岩土暴击（每被攻击 1 次 →
    // 本技能能耗永久−1）」恒为空。这里直调一次并**只取永久成长原子**（不取增益/
    // 异常，避免把「被攻击时」的通用反应计入技能分）。回合末调用前清空本方攻击历史。
    let mut latent = PetSnapshot::default();
    if let Some(e) = engine.skill_effect_registry.resolve(&skill.name) {
        let result = crate::models::damage_result::DamageResult::new(100, 80, 80, 1.0, 1, 100);
        let mut state = build_state(skill, Scenario::Standard, 0);
        state.used_attack_skill_this_turn.clear();
        let before = (PetSnapshot::take(&state, 0), PetSnapshot::take(&state, 1));
        let run = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut ctx = crate::engine::effect_context::EngineContext::new(&mut state, 0, 1);
            e.on_turn_end(&mut ctx, 0, skill, 1);
        }));
        if run.is_ok() {
            latent.merge_max_abs(&PetSnapshot::take(&state, 0).diff(&before.0));
        }
        let mut state = build_state(skill, Scenario::Standard, 0);
        let before = (PetSnapshot::take(&state, 0), PetSnapshot::take(&state, 1));
        let enemy_attack = probe_filler_skill_cat(0, "physical");
        let run = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut ctx = crate::engine::effect_context::EngineContext::new(&mut state, 0, 1);
            e.on_after_taken_damage(&mut ctx, 0, skill, 1, &enemy_attack, &result);
        }));
        if run.is_ok() {
            latent.merge_max_abs(&PetSnapshot::take(&state, 0).diff(&before.0));
        }
    }
    atk.power_growth += latent.power_growth;
    atk.hit_growth += latent.hit_growth;
    atk.cost_growth += latent.cost_growth;

    // 查询面原子（2026-10-25 第二批）：**场景间取绝对值最大、场景内按号位平均**——
    // 条件值（拆礼物需敌萌化 / 扬尘需沙暴 / 奇点需上回合水系）只在特定场景现身，
    // 固定 Standard 会漏采；但号位条件（械斗 1 号位+60 / 齿轮切开 1/3 号位-2 能耗）
    // 是传动技的**期望**（社区模板口径 240/4=60），不能取单号位极值。
    let mut ls = 0.0f64;
    let mut cp_pct = 0.0f64;
    let mut cp_fix = 0i32;
    let mut ci = false;
    let mut cir = false;
    let mut cond_pct = 0.0f64;
    let mut cond_fix = 0i32;
    let mut cond_hits = 0i32;
    let mut cond_cost = 0i32;
    let mut cond_prio = 0i32;
    let mut lock = false;
    for scenario in SCENARIOS {
        let mut s_ls = 0.0f64;
        let mut s_cp_pct = 0.0f64;
        let mut s_cp_fix = 0i32;
        let mut s_cond_pct = 0.0f64;
        let mut s_cond_fix = 0i32;
        let mut s_cond_hits = 0i32;
        let mut s_cond_cost = 0i32;
        let mut s_cond_prio = 0i32;
        for &pos in &slot_positions {
            let mut state = build_state(skill, scenario, pos);
            if let Some(choice) = forced_choice {
                // 明暗查询钩子（龙守望明支能耗-1 等）读 phase_context 分支。
                state.phase_context.current_skill_choice = Some(choice.to_string());
            }
            let (
                v_ls, v_cp_pct, v_cp_fix, v_ci, v_cir, v_cond_pct, v_cond_fix,
                v_cond_hits, v_cond_cost, v_cond_prio, v_lock,
            ) = match engine.skill_effect_registry.resolve(&skill.name) {
                Some(e) => (
                    e.lifesteal_rate(),
                    e.get_counter_success_power_percent_delta(&state, 0, skill),
                    e.get_counter_success_fixed_power_bonus(&state, 0, skill),
                    e.counter_success_interrupts(),
                    e.counter_success_ignores_resistance(),
                    e.get_conditional_power_percent_delta(&state, 0, skill),
                    e.get_conditional_fixed_power_bonus(&state, 0, skill),
                    e.get_conditional_hit_count_delta(&state, 0, skill, 1),
                    e.get_conditional_cost_delta(&state, 0, skill),
                    e.get_conditional_priority_delta(&state, 0, skill),
                    e.is_position_locked(&state, 0, skill),
                ),
                None => default_set(),
            };
            s_ls += v_ls;
            s_cp_pct += v_cp_pct;
            s_cp_fix += v_cp_fix;
            s_cond_pct += v_cond_pct;
            s_cond_fix += v_cond_fix;
            s_cond_hits += v_cond_hits;
            s_cond_cost += v_cond_cost;
            s_cond_prio += v_cond_prio;
            ci |= v_ci;
            cir |= v_cir;
            lock |= v_lock;
        }
        let n = slot_positions.len() as f64;
        let (s_ls, s_cp_pct) = (s_ls / n, s_cp_pct / n);
        let s_cp_fix = (s_cp_fix as f64 / n).round() as i32;
        let (s_cond_pct) = s_cond_pct / n;
        let s_cond_fix = (s_cond_fix as f64 / n).round() as i32;
        let s_cond_hits = (s_cond_hits as f64 / n).round() as i32;
        let s_cond_cost = (s_cond_cost as f64 / n).round() as i32;
        let s_cond_prio = (s_cond_prio as f64 / n).round() as i32;
        if s_ls.abs() > ls.abs() { ls = s_ls; }
        if s_cp_pct.abs() > cp_pct.abs() { cp_pct = s_cp_pct; }
        if s_cp_fix.abs() > cp_fix.abs() { cp_fix = s_cp_fix; }
        if s_cond_pct.abs() > cond_pct.abs() { cond_pct = s_cond_pct; }
        if s_cond_fix.abs() > cond_fix.abs() { cond_fix = s_cond_fix; }
        if s_cond_hits.abs() > cond_hits.abs() { cond_hits = s_cond_hits; }
        if s_cond_cost.abs() > cond_cost.abs() { cond_cost = s_cond_cost; }
        if s_cond_prio.abs() > cond_prio.abs() { cond_prio = s_cond_prio; }
    }

    SkillEffectFacts {
        skill_id: skill.id.parse().unwrap_or(0),
        skill_name: skill.name.clone(),
        registered,
        attacker_hp_delta: atk.hp,
        defender_hp_delta: def.hp,
        attacker_energy_delta: atk.energy,
        defender_energy_delta: def.energy,
        attacker_buffs: atk.buffs,
        defender_buffs: def.buffs,
        defender_statuses: def.statuses,
        attacker_statuses: atk.statuses,
        attacker_devotions: atk.devotions,
        defender_devotions: def.devotions,
        attacker_heal_frac,
        defender_hp_shift_frac,
        permanent_power_delta: atk.power_growth,
        permanent_hit_delta: atk.hit_growth,
        permanent_cost_delta: atk.cost_growth,
        defender_permanent_power_delta: def.power_growth,
        defender_permanent_hit_delta: def.hit_growth,
        defender_permanent_cost_delta: def.cost_growth,
        counter_attacker_energy_delta: counter_atk.energy,
        counter_defender_energy_delta: counter_def.energy,
        counter_attacker_buffs: counter_atk.buffs,
        counter_defender_buffs: counter_def.buffs,
        counter_attacker_statuses: counter_atk.statuses,
        counter_defender_statuses: counter_def.statuses,
        counter_attacker_devotions: counter_atk.devotions,
        counter_defender_devotions: counter_def.devotions,
        counter_permanent_power_delta: counter_atk.power_growth,
        counter_permanent_hit_delta: counter_atk.hit_growth,
        counter_permanent_cost_delta: counter_atk.cost_growth,
        is_choice,
        weather_code: atk.weather_code,
        weather_turns_delta: atk.weather_turns,
        attacker_marks: atk.marks,
        defender_marks: def.marks,
        forced_switch_self: atk.pending_switch_out,
        forced_switch_enemy: def.pending_switch_out,
        counter_forced_switch_self: counter_atk.pending_switch_out,
        counter_forced_switch_enemy: counter_def.pending_switch_out,
        damage_reduction: atk.damage_reduction,
        next_skill_cost_delta: atk.next_skill_cost_delta,
        forces_enemy_return: engine
            .skill_effect_registry
            .resolve(&skill.name)
            .map(|e| e.forces_enemy_return())
            .unwrap_or(false),
        counter_attacker_heal_frac,
        counter_defender_hp_shift_frac,
        lifesteal_rate: ls,
        counter_power_percent_delta: cp_pct,
        counter_power_bonus: cp_fix,
        counter_interrupts: ci,
        counter_ignores_resistance: cir,
        conditional_power_percent_delta: cond_pct,
        conditional_power_bonus: cond_fix,
        conditional_hit_count_delta: cond_hits,
        conditional_cost_delta: cond_cost,
        conditional_priority_delta: cond_prio,
        position_locked: lock,
    }
}

/// 批量探针（生成器入口；技能清单来自种子库）。
pub fn probe_all(skills: &[BattleSkillSpec]) -> Vec<SkillEffectFacts> {
    skills.iter().map(probe_skill).collect()
}

/// 未注册时的查询面零值元组。
fn default_set() -> (f64, f64, i32, bool, bool, f64, i32, i32, i32, i32, bool) {
    (0.0, 0.0, 0, false, false, 0.0, 0, 0, 0, 0, false)
}

// ───────────────────────── 单测 ─────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(name: &str, category: &str, power: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            id: "1".to_string(),
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: category.to_string(),
            priority: 0,
            energy_cost: 2,
            max_hits: None,
            has_additional_effects: false, dynamic_neighbors: false, legendary_exclusive: false,
            transmission: 0,
            has_burst: false,
            counter_power_preapplied: false,
            counter_type: "none".to_string(),
            is_combo: false,
            is_interrupt: false,
            is_charge_skill: false,
            is_swift: false,
            is_common: false,
            qiao_bian_scope: None,
            self_cooldown: 0,
        }
    }

    /// 未注册技：效果原子恒空（registered=false，差分与基线互消）。
    #[test]
    fn unregistered_skill_yields_empty_atoms() {
        let facts = probe_skill(&spec("探针不存在技能", "physical", 90));
        assert!(!facts.registered);
        assert_eq!(facts.attacker_hp_delta, 0);
        assert_eq!(facts.defender_hp_delta, 0);
        assert!(facts.defender_statuses.is_empty());
        assert_eq!(facts.lifesteal_rate, 0.0);
    }

    /// 注册效果技能（魔法增效 = 魔攻增益）→ 探针差分捕到增益层。
    #[test]
    fn registered_buff_skill_produces_atoms() {
        let facts = probe_skill(&spec("魔法增效", "status", 0));
        assert!(facts.registered, "魔法增效在默认注册表");
        assert!(
            !facts.attacker_buffs.is_empty() || !facts.defender_buffs.is_empty(),
            "增益类技能必须产出 buff 原子：{facts:?}"
        );
    }

    /// 异常施加技（易燃物质 = 灼烧 4 层）→ defender_statuses 捕到灼烧。
    #[test]
    fn burn_skill_inflicts_status_atom() {
        let facts = probe_skill(&spec("易燃物质", "magical", 0));
        assert!(facts.registered);
        let burn = facts
            .defender_statuses
            .iter()
            .any(|(k, v)| k.contains("Burn") && *v > 0);
        assert!(burn, "灼烧施加技应产出敌方灼烧原子：{facts:?}");
    }

    /// 第一批补覆盖：永久减能技（赤子之心 = 全技能能耗永久-2）→ 成本成长原子。
    #[test]
    fn permanent_cost_reduction_skill_produces_cost_growth() {
        let facts = probe_skill(&spec("赤子之心", "status", 0));
        assert!(facts.registered, "赤子之心在默认注册表");
        assert!(
            facts.permanent_cost_delta < 0,
            "全技能减能技应产出负成本成长原子：{facts:?}"
        );
    }

    /// 第一批补覆盖：永久成长技（试飞 = 威力永久+10 / 连击永久+1 二选）→ 至少一类非零。
    #[test]
    fn permanent_growth_skill_produces_growth_atom() {
        let facts = probe_skill(&spec("试飞", "physical", 45));
        assert!(facts.registered, "试飞在默认注册表");
        assert!(
            facts.permanent_power_delta > 0 || facts.permanent_hit_delta > 0,
            "永久成长技应产出威力或连击成长原子：{facts:?}"
        );
    }

    /// 第一批补覆盖：带增益场景下驱散/翻倍类（生日蛋糕）→ 我方增益差分非空。
    #[test]
    fn buff_manipulation_skill_visible_in_buffed_scenario() {
        let facts = probe_skill(&spec("生日蛋糕", "status", 0));
        assert!(facts.registered, "生日蛋糕在默认注册表");
        assert!(
            !facts.attacker_buffs.is_empty() || !facts.defender_buffs.is_empty(),
            "带增益场景下翻倍/驱散必须产出增益栈差：{facts:?}"
        );
    }

    /// 第一批补覆盖：HP 比例口径（酶浓度调整 应对攻击：回复 20% 生命）→ frac≈0.2。
    #[test]
    /// 应对成功分支：酶浓度调整 = 回血 20%（满血场景被上限吃掉，靠低血场景露出）。
    #[test]
    fn percent_heal_emits_fraction_atom() {
        let facts = probe_skill(&spec("酶浓度调整", "defense", 0));
        assert!(facts.registered, "酶浓度调整在默认注册表");
        assert!(
            (facts.counter_attacker_heal_frac - 0.2).abs() < 1e-6,
            "应对成功回复 20% 生命应产出 0.2 比例原子：{facts:?}"
        );
    }

    /// 明暗选择技（振翅）：只计**更优单支**——明（连击奉献）/暗（威力奉献）不能叠加。
    #[test]
    fn choice_skill_emits_single_best_branch_devotion() {
        let facts = probe_skill(&spec("振翅", "status", 0));
        assert!(facts.registered, "振翅在默认注册表");
        assert!(
            facts.attacker_devotions.contains_key("Combo")
                || facts.attacker_devotions.contains_key("Power"),
            "选择技应产出奉献原子：{facts:?}"
        );
        assert!(
            !(facts.attacker_devotions.contains_key("Combo")
                && facts.attacker_devotions.contains_key("Power")),
            "明/暗只能择一，不得按字段并集双计：{facts:?}"
        );
    }

    /// 明暗选择技（蒸汽进行曲）：暗支（物攻+9）强于明支（速度+6）时取暗支。
    #[test]
    fn choice_skill_picks_stronger_branch() {        let facts = probe_skill(&spec("蒸汽进行曲", "status", 0));
        let atk: i32 = facts
            .attacker_buffs
            .iter()
            .filter(|(k, _)| k.contains("Attack"))
            .map(|(_, v)| *v)
            .sum();
        let speed: i32 = facts
            .attacker_buffs
            .iter()
            .filter(|(k, _)| k.contains("Speed"))
            .map(|(_, v)| *v)
            .sum();
        assert!(
            atk > 0 && speed == 0,
            "应只保留更强的暗支物攻增益（不含明支速度）：{facts:?}"
        );
    }

    /// 快照差分/合并语义单测。
    #[test]
    fn snapshot_diff_and_merge() {
        let a = PetSnapshot {
            hp: 90,
            energy: 8,
            buffs: HashMap::from([("Typed{buff_type: Attack}".into(), 2)]),
            ..Default::default()
        };
        let b = PetSnapshot {
            hp: 100,
            energy: 10,
            statuses: HashMap::from([("Poison".into(), 1)]),
            ..Default::default()
        };
        let d = a.diff(&b);
        assert_eq!(d.hp, -10);
        assert_eq!(d.energy, -2);
        assert_eq!(d.buffs["Typed{buff_type: Attack}"], 2);
        assert_eq!(d.statuses["Poison"], -1);
        let mut m = d.clone();
        m.merge_max_abs(&PetSnapshot {
            hp: 25,
            buffs: HashMap::from([("Typed{buff_type: Attack}".into(), -3)]),
            ..Default::default()
        });
        assert_eq!(m.hp, 25, "绝对值更大者胜");
        assert_eq!(m.buffs["Typed{buff_type: Attack}"], -3);
    }

    /// 应对成功分支（裂石 = 应对状态成功后敌方物防−80%）→ counter 原子非空。
    /// 沙盒技能阶段不发生对手攻击，此分支此前 100% 漏采（用户 2026-10-22 口径）。
    #[test]
    fn counter_success_branch_produces_atoms() {
        let facts = probe_skill(&spec("裂石", "physical", 95));
        let defense_debuff: i32 = facts
            .counter_defender_buffs
            .iter()
            .filter(|(k, _)| k.contains("Defense"))
            .map(|(_, v)| *v)
            .sum();
        assert!(
            defense_debuff < 0,
            "裂石应对成功应产出敌方物防减益原子：{facts:?}"
        );
    }

    /// 敌方永久成长（冰晶坠 = 敌方全技能能耗+1）→ defender 永久原子为正。
    #[test]
    fn enemy_permanent_growth_is_exposed() {
        let facts = probe_skill(&spec("冰晶坠", "physical", 90));
        assert!(
            facts.defender_permanent_cost_delta > 0,
            "敌方全技能变贵应产出正的敌方永久能耗原子：{facts:?}"
        );
    }

    /// D5 第二批：天气设置（惊雷 → 雷鸣 8 回合）。
    #[test]
    fn weather_set_emits_atom() {
        let facts = probe_skill(&spec("惊雷", "status", 0));
        assert_eq!(facts.weather_code, 4, "雷鸣编码应为 4：{facts:?}");
        assert_eq!(facts.weather_turns_delta, 8, "持续 8 回合：{facts:?}");
    }

    /// D5 第二批：沙暴场景下扬尘先手+1。
    #[test]
    fn sandstorm_scenario_enables_priority_condition() {
        let facts = probe_skill(&spec("扬尘", "magical", 80));
        assert_eq!(facts.conditional_priority_delta, 1, "沙暴下先手+1：{facts:?}");
    }

    /// D5 第二批：敌方萌化场景下拆礼物威力+100。
    #[test]
    fn defender_moe_scenario_enables_gift_condition() {
        let facts = probe_skill(&spec("拆礼物", "physical", 50));
        assert_eq!(facts.conditional_power_bonus, 100, "敌方萌化→威力+100：{facts:?}");
    }

    /// D5 第二批：上回合双方水系场景下奇点施加星陨印记。
    #[test]
    fn last_turn_water_scenario_emits_enemy_marks() {
        let facts = probe_skill(&spec("奇点", "magical", 60));
        assert!(facts.defender_marks > 0, "敌方应获得星陨印记：{facts:?}");
    }

    /// D5 第二批：明暗技的应对收益按分支采集（龙守望暗支=打断+眩晕）。
    #[test]
    fn choice_counter_rewards_follow_branch() {
        let dark = probe_skill_choice(&spec("龙守望", "status", 0), SkillChoice::Dark);
        assert!(
            !dark.counter_defender_statuses.is_empty(),
            "暗支应对成功应施加敌方眩晕：{dark:?}"
        );
    }

    /// DBT-RATING-012 补齐：绵里藏针回合末永久威力成长（需清空本方攻击历史）。
    #[test]
    fn turn_end_hook_emits_power_growth() {
        let facts = probe_skill(&spec("绵里藏针", "magical", 60));
        assert!(
            facts.permanent_power_delta > 0,
            "回合末未攻击应产出永久威力成长：{facts:?}"
        );
    }

    /// DBT-RATING-012 补齐：岩土暴击受击一次永久减能。
    #[test]
    fn damage_taken_hook_emits_cost_growth() {
        let facts = probe_skill(&spec("岩土暴击", "physical", 140));
        assert!(
            facts.permanent_cost_delta < 0,
            "受击一次应产出永久减能：{facts:?}"
        );
    }
}
