//! 合集/机制文件：承载多个技能效果注册；官方名以 skill_effect_registry.rs 与 tools/audit_engine_wiring.py F 反查表为准，勿从文件名/结构体名猜技能名。
//! 传动技能效果（组 3，对齐 Dart 冻结参考 `transmission_skill_effects.dart`）。
//!
//! 实现传动技能基于槽位位置的特殊效果。传动机制本身（技能槽位顺序变化）
//! 由引擎 [crate::engine::transmission_calculator::TransmissionCalculator] 处理。
//!
//! 本文件填实的 8 个（啮合传递/相位移动/锁芯/主轴 已有实现，勿动）：
//!
//! A. 条件威力（get_conditional_fixed_power_bonus，按号位）：
//!   - 钢铁洪流：1号位时本次威力 +90
//!   - 械斗：1号位时本次威力 +60
//!   - 磁暴：1或3号位时本次威力 +30
//! B. 动态威力（get_conditional_fixed_power_bonus，按两侧技能威力计算）：
//!   - 钢钻：本次威力 = 两侧技能显示威力和 / 3（替换语义，delta = 结果 - 自身威力）
//!   - 六自由度：本次威力额外 + |两侧技能显示威力差| / 4（附加语义）
//! C. 条件能耗（get_conditional_cost_delta）：
//!   - 齿轮切开：1或3号位时本次能耗 -2（仅本次使用，不持久化）
//! E. 永久威力（apply_status_effect）：
//!   - 减压阀：本技能威力永久+20，两侧技能威力永久+10
//! F. 永久能耗（apply_status_effect）：
//!   - 轴承支撑：本技能能耗永久-1，两侧技能能耗永久-1
//!
//! 槽位号位模型（对齐引擎既有约定，见 effect_context.rs
//! set_extra_transmission / swap_skill_slots_around_skill）：
//! - 号位 = `pet.skill_slot_order`（槽位→spec.skills 下标）中本技能下标所在
//!   位置（0 基：1号位=0，3号位=2）；与 Dart `runtimeSkills.indexOf(skill)` 等价
//! - "两侧技能"环绕语义：1号位左侧是4号位，4号位右侧是1号位
//!   （Dart 硬编码 %4；Rust 按槽位数 n 取模，4 槽时完全一致）
//! - 仅前 4 个技能参与槽位判定（号位 >= 4 不触发，对齐 Dart extraSkills 排除）
//!
//! ⚠️ 状态模型差异 1（显示威力）：Dart 钢钻/六自由度的两侧威力取"显示威力"
//! （经 `PhaseContext.computeDisplayPowerFn` 闭包，含永久修正/临时 buff 等），
//! Rust 引擎无该闭包注入设施，按 Dart 兜底路径取技能原始 `power`
//! （Dart 闭包为 null 时的既定兜底，测试环境语义）。
//!
//! ⚠️ 状态模型差异 2（通知钩子无号位读取）：减压阀/轴承支撑经
//! apply_status_effect 触发，而 EffectContext 通知钩子没有读取
//! `skill_slot_order` 的 API（查询钩子才有 &BattleState）。两侧判定退而
//! 用 `get_carried_skills` 列表顺序做号位近似（== 初始槽位顺序；传动发生
//! 后两侧判定可能偏差）。需要引擎为通知钩子补充号位查询（如
//! `get_skill_slot_position(side, skill)`）后修正。

use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 技能当前槽位号位（0 基；1号位=0）。
///
/// 定位链：spec.skills 中按 id 找下标 → skill_slot_order 中该下标的位置。
/// 技能不在携带列表或不在槽位顺序中（如额外技能）→ None。
pub(crate) fn slot_position(state: &BattleState, attacker_idx: usize, skill: &BattleSkillSpec) -> Option<usize> {
    let pet = state.sides[attacker_idx].current_pet();
    // 本回合变形槽（借用/复写/取念）优先：变形技能可能与追加学习项同 id，
    // 静态 spec.skills 找到的是末尾追加下标，会把 3 号位等条件位算错。
    if let Some((&slot, _)) = pet.skill_morphs.as_ref().and_then(|morphs| {
        morphs
            .iter()
            .find(|(_, s)| s.id == skill.id || s.name == skill.name)
    }) {
        return pet
            .skill_slot_order
            .iter()
            .position(|&v| v == slot)
            .or(Some(slot.max(0) as usize));
    }
    let spec_idx = pet.spec.skills.iter().position(|s| s.id == skill.id)?;
    pet.skill_slot_order.iter().position(|&v| v as usize == spec_idx)
}

/// 两侧技能的威力（环绕语义，真实号位）。
///
/// 返回 None 表示不参与槽位判定（号位不在槽位顺序中，或号位 >= 4）。
/// Rust 无 Dart computeDisplayPowerFn 显示威力闭包 → 取原始 power
/// （Dart 闭包为 null 时的兜底路径，见文件头差异 1）。
fn neighbor_powers(state: &BattleState, attacker_idx: usize, skill: &BattleSkillSpec) -> Option<(i32, i32)> {
    let pet = state.sides[attacker_idx].current_pet();
    let pos = slot_position(state, attacker_idx, skill)?;
    if pos >= 4 {
        // 仅前 4 个技能参与（对齐 Dart extraSkills 索引 >= 4 不触发）
        return None;
    }
    let n = pet.skill_slot_order.len();
    if n == 0 {
        return None;
    }
    let left_slot = (pos + n - 1) % n;
    let right_slot = (pos + 1) % n;
    let power_of = |slot: usize| -> i32 {
        let idx = pet.skill_slot_order[slot].max(0) as usize;
        pet.spec.skills.get(idx).map(|s| s.power).unwrap_or(0)
    };
    Some((power_of(left_slot), power_of(right_slot)))
}

/// 两侧技能的名称（环绕语义；通知钩子用的号位近似，见文件头差异 2）。
///
/// 经 EffectContext 现有 API 读取当前精灵携带技能列表，以列表顺序近似
/// 槽位顺序（== 初始槽位顺序）；号位 >= 4 或找不到本技能时返回空。
fn neighbor_skill_names(
    ctx: &dyn EffectContext,
    attacker_idx: usize,
    skill: &BattleSkillSpec,
) -> Vec<String> {
    let pet_idx = ctx.get_current_pet_idx(attacker_idx);
    let skills = ctx.get_carried_skills(attacker_idx, pet_idx);
    let Some(pos) = skills.iter().position(|s| s.id == skill.id) else {
        return Vec::new();
    };
    if pos >= 4 || skills.is_empty() {
        return Vec::new();
    }
    let n = skills.len();
    let left = skills[(pos + n - 1) % n].name.clone();
    let right = skills[(pos + 1) % n].name.clone();
    vec![left, right]
}

/// 钢铁洪流 — 本技能位于1号位时，本次威力 +90。
///
/// Dart 语义（transmission_skill_effects.dart `GangTieHongLiuSkillEffect`）：
/// - 钩子：getConditionalFixedPowerBonus，号位 == 0（1号位）时返回 +90
pub struct GangTieHongLiuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub GangTieHongLiuSkillEffect);
impl SkillEffect for GangTieHongLiuSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        if crate::balance::matches_slot(slot_position(state, attacker_idx, skill), self.bound_rules().param_i32(864, 1)) {
            self.bound_rules().param_i32(99, 90)
        } else {
            0
        }
    }
}

/// 械斗 — 本技能位于1号位时，本次威力 +60。
///
/// Dart 语义（transmission_skill_effects.dart `XieDouSkillEffect`）：
/// - 钩子：getConditionalFixedPowerBonus，号位 == 0（1号位）时返回 +60
pub struct XieDouSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub XieDouSkillEffect);
impl SkillEffect for XieDouSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        if crate::balance::matches_slot(slot_position(state, attacker_idx, skill), self.bound_rules().param_i32(865, 1)) {
            self.bound_rules().param_i32(388, 60)
        } else {
            0
        }
    }
}

/// 磁暴 — 本技能位于1号或3号位时，本次威力 +30。
///
/// Dart 语义（transmission_skill_effects.dart `CiBaoSkillEffect`）：
/// - 钩子：getConditionalFixedPowerBonus，号位 == 0 或 2 时返回 +30
pub struct CiBaoSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub CiBaoSkillEffect);
impl SkillEffect for CiBaoSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        if crate::balance::matches_slot(slot_position(state, attacker_idx, skill), self.bound_rules().param_i32(866, 5)) {
            self.bound_rules().param_i32(48, 30)
        } else {
            0
        }
    }
}

/// 钢钻 — 本次威力 = 两侧技能显示威力和 / 3（替换语义，0 威力技能靠此出伤）。
///
/// Dart 语义（transmission_skill_effects.dart `GangZuanSkillEffect`，
/// 用户确认 2026-07-25 "按显示威力计算"）：
/// - 钩子：getConditionalFixedPowerBonus，无条件（每次使用都按此规则计算）
/// - delta = (左威力 + 右威力) / 3 - 自身威力（整数除法向下取整）
/// - 环绕语义；仅前 4 个技能参与
/// - ⚠️ Rust 无显示威力闭包 → 取原始 power（见文件头差异 1）
pub struct GangZuanSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub GangZuanSkillEffect);
impl SkillEffect for GangZuanSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        let Some((left, right)) = neighbor_powers(state, attacker_idx, skill) else {
            return 0;
        };
        // 替换语义：delta 使本次最终威力 = (左+右)/3
        (left + right) / self.bound_rules().param_i32(100, 3) - skill.power
    }
}

/// 六自由度 — 本次威力额外 + |两侧技能显示威力差| / 4（附加语义）。
///
/// Dart 语义（transmission_skill_effects.dart `LiuZiYouDuSkillEffect`，
/// 用户确认 2026-07-25 "按显示威力计算"）：
/// - 钩子：getConditionalFixedPowerBonus，无条件（每次使用都按此规则计算）
/// - bonus = |左威力 - 右威力| / 4（先取绝对值再整数除法）
/// - 与钢钻的区别：钢钻为替换语义，六自由度为附加语义（叠在自身威力之上）
/// - ⚠️ Rust 无显示威力闭包 → 取原始 power（见文件头差异 1）
pub struct LiuZiYouDuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LiuZiYouDuSkillEffect);
impl SkillEffect for LiuZiYouDuSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        let Some((left, right)) = neighbor_powers(state, attacker_idx, skill) else {
            return 0;
        };
        (left - right).abs() / self.bound_rules().param_i32(184, 4)
    }
}

/// 齿轮切开 — 本技能位于1号或3号位时，本次能耗 -2（仅本次使用，不持久化）。
///
/// Dart 语义（transmission_skill_effects.dart `ChiLunQieKaiSkillEffect`）：
/// - 钩子：getConditionalCostDelta，号位 == 0 或 2 时返回 -2
/// - 与 skillOverrides.costDelta（永久）的区别：仅本次使用的临时修正
pub struct ChiLunQieKaiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChiLunQieKaiSkillEffect);
impl SkillEffect for ChiLunQieKaiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        if crate::balance::matches_slot(slot_position(state, attacker_idx, skill), self.bound_rules().param_i32(867, 5)) {
            -self.bound_rules().param_i32(35, 2)
        } else {
            0
        }
    }
}

/// 减压阀 — 本技能威力永久+20，两侧技能威力永久+10。
///
/// Dart 语义（transmission_skill_effects.dart `JianYaFaSkillEffect`）：
/// - 钩子：applyStatusEffect（状态技能释放时）
/// - 本技能：skillOverrides.powerDelta += 20
/// - 两侧技能：skillOverrides.powerDelta += 10（各自独立累积，可叠加）
/// - 环绕语义；仅前 4 个技能参与
/// - ⚠️ 两侧号位用携带列表顺序近似（见文件头差异 2）
pub struct JianYaFaSkillEffect;
impl SkillEffect for JianYaFaSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        if skill.dynamic_neighbors {
            ctx.increment_skill_use_count(attacker_idx, &skill.name);
            return;
        }

        // 本技能威力永久 +20
        ctx.add_skill_power_delta(attacker_idx, &skill.name, ctx.battle_rules().param_i32(144, 20));

        // 两侧技能威力永久 +10（各自独立累积）
        for name in neighbor_skill_names(ctx, attacker_idx, skill) {
            ctx.add_skill_power_delta(attacker_idx, &name, ctx.battle_rules().param_i32(145, 10));
        }
    }
}

/// 轴承支撑 — 本技能能耗永久-1，两侧技能能耗永久-1。
///
/// Dart 语义（transmission_skill_effects.dart `ZhouChengZhiChengSkillEffect`）：
/// - 钩子：applyStatusEffect（状态技能释放时）
/// - 本技能：skillOverrides.costDelta -= 1
/// - 两侧技能：skillOverrides.costDelta -= 1（各自独立累积，可叠加）
/// - 能耗下限 0 由引擎保证
/// - 生效通道：Rust 引擎未实现 Dart 的 totalCostReduction 全局聚合，仿照
///   永久能耗批次（permanent_cost_skill_effects.rs）同时覆写
///   get_conditional_cost_delta 读回存储值（该钩子已在能耗计算中接线）
/// - ⚠️ 两侧号位用携带列表顺序近似（见文件头差异 2）
pub struct ZhouChengZhiChengSkillEffect;
impl SkillEffect for ZhouChengZhiChengSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        if skill.dynamic_neighbors {
            ctx.increment_skill_use_count(attacker_idx, &skill.name);
            return;
        }

        // 本技能能耗永久 -1
        ctx.add_skill_cost_delta(attacker_idx, &skill.name, -ctx.battle_rules().param_i32(447, 1));

        // 两侧技能能耗永久 -1（各自独立累积）
        for name in neighbor_skill_names(ctx, attacker_idx, skill) {
            ctx.add_skill_cost_delta(attacker_idx, &name, -ctx.battle_rules().param_i32(448, 1));
        }
    }

    // 能耗折算由引擎中央聚合（`skill_overrides[技能名].cost_delta`，对齐 Dart
    // totalCostReduction 第 6 通道）——本效果只负责写入，不再逐技能读回。
}

/// 啮合传递 — 速度+30；位于1/3号位时额外物攻+80%。
pub struct NieHeChuanDiSkillEffect;
impl SkillEffect for NieHeChuanDiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        // 速度 +30（+3 层，对齐 Dart applyStatBuff(speed, 3)）
        ctx.apply_buff(attacker_idx, "speed", ctx.battle_rules().param_i32(212, 3));
        // 位于 1/3 号位（槽 0/2）时额外物攻 +80%（+8 层）。
        // 官方文本条件分支此前缺失（审计：175 只携带精灵增益不生效）；
        // 号位判定走 get_skill_slot_position（传感器同模式，受传动重排影响）。
        if crate::balance::matches_slot(ctx.get_skill_slot_position(attacker_idx, &skill.name), ctx.battle_rules().param_i32(868, 5)) {
            ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(213, 8));
            ctx.add_log(format!(
                "  [{}] 命中号位条件，追加物攻增益",
                skill.name
            ));
        }
    }
}
/// 相位移动 — 减伤50%；位于1/3号位时额外减伤40%（合计减伤90%，受伤×0.1）。
///
/// 374887 T10 拟寄生实证：目标巨鼓象用「应对！相位移动」在 1/3 号位 →
/// 49.8 基础伤害 × 0.1 = 4.98 → 4；旧实现按 0.5×0.6=0.3 得 15/直接未命中号位
/// 得 25。减伤比例按官方「减伤50% + 额外减伤40%」加法（1-0.5-0.4）。
pub struct XiangWeiYiDongSkillEffect;
impl SkillEffect for XiangWeiYiDongSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        let reduction: f64 = if crate::balance::matches_slot(ctx.get_skill_slot_position(attacker_idx, &skill.name), ctx.battle_rules().param_i32(869, 5)) {
            ctx.add_log(format!(
                "  [{}] 命中号位条件，应用额外减伤",
                skill.name
            ));
            ctx.battle_rules().param_f64(264, 0.50) + ctx.battle_rules().param_f64(265, 0.40)
        } else {
            ctx.battle_rules().param_f64(264, 0.50)
        };
        let mut multiplier = ((1.0 - reduction).clamp(0.0, 1.0) * 1000.0).round() / 1000.0;
        // 与已有减伤倍率相乘叠加（独立乘算语义；此前 Rust 直接覆盖）
        if let Some(existing) = ctx.get_damage_multiplier(attacker_idx) {
            multiplier *= existing;
        }
        ctx.set_damage_multiplier(attacker_idx, multiplier);
    }
}
/// 「此技能位置不会改变」的技能名（引擎唯一名单：锁芯 / 主轴）。
///
/// 单一真相源：`SuoXinSkillEffect` / `ZhuZhouSkillEffect::is_position_locked`
/// 与「隐藏条款」的换位跳过逻辑共用本函数（L1-018）——新增此类技能只改这里
/// （技能效果仍需在 `skill_effect_registry` 注册）。
pub fn is_position_locked_skill(name: &str) -> bool {
    matches!(name, "锁芯" | "主轴")
}

/// 锁芯 — 此技能位置不会改变。
pub struct SuoXinSkillEffect;
impl SkillEffect for SuoXinSkillEffect {
    fn is_position_locked(
        &self,
        _state: &crate::models::battle_state::BattleState,
        _side_idx: usize,
        skill: &crate::models::battle_skill_spec::BattleSkillSpec,
    ) -> bool {
        is_position_locked_skill(&skill.name)
    }
}
/// 主轴 — 此技能位置不会改变。
pub struct ZhuZhouSkillEffect;
impl SkillEffect for ZhuZhouSkillEffect {
    fn is_position_locked(
        &self,
        _state: &crate::models::battle_state::BattleState,
        _side_idx: usize,
        skill: &crate::models::battle_skill_spec::BattleSkillSpec,
    ) -> bool {
        is_position_locked_skill(&skill.name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::battle_engine::BattleEngine;
    use crate::engine::skill_phase_resolver::SkillPhaseResolver;
    use crate::models::battle_action::BattleAction;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_state::{BattleSide, BattleState, Weather};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_skill(id: &str, name: &str, power: i32, category: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            id: id.to_string(),
            name: name.to_string(),
            power,
            r#type: "machine".to_string(),
            category: category.to_string(),
            energy_cost: 2,
            ..Default::default()
        }
    }

    /// 构造 4 技能精灵的最小 BattleState（双方属性齐全，走 damage-core 公式）。
    fn make_state(attacker_skills: Vec<BattleSkillSpec>) -> BattleState {
        let mut sides = Vec::with_capacity(2);
        for side_idx in 0..2 {
            let skills = if side_idx == 0 {
                attacker_skills.clone()
            } else {
                vec![make_skill("d0", "敌方技能", 40, "physical")]
            };
            let spec = BattlePetSpec {
                id: format!("pet_{}", side_idx),
                name: format!("测试精灵{}", side_idx),
                types: vec!["machine".to_string()],
                level: 60,
                skills,
                stats: PetStatsSpec {
                    hp: 100,
                    attack: 100,
                    magic_attack: 100,
                    defense: 100,
                    magic_defense: 100,
                    speed: 100,
                },
                ..Default::default()
            };
            let pet = PetBattleState {
                spec,
                instance_id: side_idx as i32,
                max_hp: 100,
                current_hp: 100,
                energy: 10,
                energy_cap: 10,
                skill_slot_order: vec![0, 1, 2, 3],
                ..Default::default()
            };
            sides.push(BattleSide {
                pets: vec![pet],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            });
        }
        BattleState {
            sides,
            turn: 1,
            weather: Weather::None,
            ..Default::default()
        }
    }

    #[test]
    fn test_gang_tie_hong_liu_first_slot_only() {
        let s0 = make_skill("s0", "钢铁洪流", 0, "physical");
        let fillers = vec![
            make_skill("s1", "填充1", 40, "physical"),
            make_skill("s2", "填充2", 40, "physical"),
            make_skill("s3", "填充3", 40, "physical"),
        ];
        let mut state = make_state(vec![s0.clone(), fillers[0].clone(), fillers[1].clone(), fillers[2].clone()]);
        state.sides[0].pets[0].skill_slot_order = vec![0, 1, 2, 3];

        // 1号位：+90
        assert_eq!(GangTieHongLiuSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &s0), 90);

        // 负例：传动到2号位后不再加成
        state.sides[0].pets[0].skill_slot_order = vec![1, 0, 2, 3];
        assert_eq!(GangTieHongLiuSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &s0), 0);
    }

    #[test]
    fn test_xie_dou_first_slot_only() {
        let s0 = make_skill("s0", "械斗", 0, "physical");
        let mut state = make_state(vec![
            s0.clone(),
            make_skill("s1", "填充1", 40, "physical"),
            make_skill("s2", "填充2", 40, "physical"),
            make_skill("s3", "填充3", 40, "physical"),
        ]);
        state.sides[0].pets[0].skill_slot_order = vec![0, 1, 2, 3];

        // 1号位：+60
        assert_eq!(XieDouSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &s0), 60);

        // 负例：传动到3号位后不再加成
        state.sides[0].pets[0].skill_slot_order = vec![1, 2, 0, 3];
        assert_eq!(XieDouSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &s0), 0);
    }

    #[test]
    fn test_ci_bao_first_or_third_slot() {
        let s0 = make_skill("s0", "磁暴", 0, "physical");
        let mut state = make_state(vec![
            s0.clone(),
            make_skill("s1", "填充1", 40, "physical"),
            make_skill("s2", "填充2", 40, "physical"),
            make_skill("s3", "填充3", 40, "physical"),
        ]);

        // 1号位：+30
        state.sides[0].pets[0].skill_slot_order = vec![0, 1, 2, 3];
        assert_eq!(CiBaoSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &s0), 30);

        // 3号位：+30
        state.sides[0].pets[0].skill_slot_order = vec![1, 2, 0, 3];
        assert_eq!(CiBaoSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &s0), 30);

        // 负例：2号位不加成
        state.sides[0].pets[0].skill_slot_order = vec![1, 0, 2, 3];
        assert_eq!(CiBaoSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &s0), 0);
    }

    #[test]
    fn test_gang_zuan_replacement_power_from_neighbors() {
        let gang = make_skill("s0", "钢钻", 0, "physical");
        let mut state = make_state(vec![
            gang.clone(),
            make_skill("s1", "右侧技能", 90, "physical"),
            make_skill("s2", "对角技能", 40, "physical"),
            make_skill("s3", "左侧技能", 60, "physical"),
        ]);
        state.sides[0].pets[0].skill_slot_order = vec![0, 1, 2, 3];

        // 钢钻在1号位：左侧=4号位（60），右侧=2号位（90）→ (60+90)/3=50，delta=50-0=50
        assert_eq!(GangZuanSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &gang), 50);

        // 替换语义：自身威力 50 时两侧和/3=50 → delta=0（不加成也不减损）
        let mut gang50 = gang.clone();
        gang50.power = 50;
        state.sides[0].pets[0].spec.skills[0] = gang50.clone();
        assert_eq!(GangZuanSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &gang50), 0);

        // 负例：技能不在槽位顺序中（如额外技能）→ 不触发
        let extra = make_skill("s9", "额外技能", 40, "physical");
        state.sides[0].pets[0].spec.skills.push(extra.clone());
        assert_eq!(GangZuanSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &extra), 0);
    }

    /// P0-6 管线回归：0 威力钢钻经 fixed_power_bonus 通道真实出伤；
    /// 两侧威力为 0 时（加成 0）不出伤（负例）。
    #[test]
    fn test_gang_zuan_zero_power_deals_damage_e2e() {
        // 正例：两侧威力 90/90 → (90+90)/3=60 → 等价 60 威力技能出伤
        let mut state = make_state(vec![
            make_skill("s0", "钢钻", 0, "magical"),
            make_skill("s1", "邻1", 90, "physical"),
            make_skill("s2", "邻2", 90, "physical"),
            make_skill("s3", "邻3", 40, "physical"),
        ]);
        let engine = BattleEngine::new(None, None, |_, _| 1.0);
        let actions = [
            BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
            BattleAction::ResonanceOnly,
        ];
        SkillPhaseResolver::resolve(&mut state, &engine, &actions);
        assert!(
            state.sides[1].current_pet().current_hp < 100,
            "0 威力钢钻应经两侧威力加成出伤，实际 HP={}",
            state.sides[1].current_pet().current_hp
        );

        // 负例：两侧威力全 0 → 加成 0 → 不出伤
        let mut state = make_state(vec![
            make_skill("s0", "钢钻", 0, "magical"),
            make_skill("s1", "邻1", 0, "physical"),
            make_skill("s2", "邻2", 0, "physical"),
            make_skill("s3", "邻3", 0, "physical"),
        ]);
        let engine = BattleEngine::new(None, None, |_, _| 1.0);
        SkillPhaseResolver::resolve(&mut state, &engine, &actions);
        assert_eq!(
            state.sides[1].current_pet().current_hp,
            100,
            "两侧威力为 0 时钢钻不应出伤"
        );
    }

    #[test]
    fn test_liu_zi_you_du_additive_power_from_neighbor_diff() {
        let liu = make_skill("s0", "六自由度", 0, "physical");
        let mut state = make_state(vec![
            liu.clone(),
            make_skill("s1", "右邻技能", 90, "physical"),
            make_skill("s2", "中间技能", 40, "physical"),
            make_skill("s3", "左邻技能", 50, "physical"),
        ]);
        state.sides[0].pets[0].skill_slot_order = vec![0, 1, 2, 3];

        // 六自由度在1号位：左=4号位（50），右=2号位（90）→ |50-90|/4=10
        assert_eq!(LiuZiYouDuSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &liu), 10);

        // 负例：两侧威力相等 → 差为 0 → 不加成
        state.sides[0].pets[0].spec.skills[3].power = 90;
        assert_eq!(LiuZiYouDuSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &liu), 0);

        // 负例：技能不在槽位顺序中（如额外技能）→ 不触发
        let extra = make_skill("s9", "额外技能", 40, "physical");
        state.sides[0].pets[0].spec.skills.push(extra.clone());
        assert_eq!(LiuZiYouDuSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &extra), 0);
    }

    /// P0-6 管线回归：0 威力六自由度经两侧威力差加成真实出伤；
    /// 两侧威力相等（差 0）时不出伤（负例）。
    #[test]
    fn test_liu_zi_you_du_zero_power_deals_damage_e2e() {
        // 正例：两侧 90/50 → 差 40/4=10 → 等价 10 威力技能出伤
        let mut state = make_state(vec![
            make_skill("s0", "六自由度", 0, "magical"),
            make_skill("s1", "邻1", 90, "physical"),
            make_skill("s2", "邻2", 40, "physical"),
            make_skill("s3", "邻3", 50, "physical"),
        ]);
        let engine = BattleEngine::new(None, None, |_, _| 1.0);
        let actions = [
            BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
            BattleAction::ResonanceOnly,
        ];
        SkillPhaseResolver::resolve(&mut state, &engine, &actions);
        assert!(
            state.sides[1].current_pet().current_hp < 100,
            "0 威力六自由度应经两侧威力差加成出伤，实际 HP={}",
            state.sides[1].current_pet().current_hp
        );

        // 负例：两侧威力相等 → 差 0 → 不出伤
        let mut state = make_state(vec![
            make_skill("s0", "六自由度", 0, "magical"),
            make_skill("s1", "邻1", 90, "physical"),
            make_skill("s2", "邻2", 40, "physical"),
            make_skill("s3", "邻3", 90, "physical"),
        ]);
        let engine = BattleEngine::new(None, None, |_, _| 1.0);
        SkillPhaseResolver::resolve(&mut state, &engine, &actions);
        assert_eq!(
            state.sides[1].current_pet().current_hp,
            100,
            "两侧威力差为 0 时六自由度不应出伤"
        );
    }

    #[test]
    fn test_chi_lun_qie_kai_cost_first_or_third_slot() {
        let s0 = make_skill("s0", "齿轮切开", 40, "physical");
        let mut state = make_state(vec![
            s0.clone(),
            make_skill("s1", "填充1", 40, "physical"),
            make_skill("s2", "填充2", 40, "physical"),
            make_skill("s3", "填充3", 40, "physical"),
        ]);

        // 1号位：本次能耗-2
        state.sides[0].pets[0].skill_slot_order = vec![0, 1, 2, 3];
        assert_eq!(ChiLunQieKaiSkillEffect.get_conditional_cost_delta(&state, 0, &s0), -2);

        // 3号位：本次能耗-2
        state.sides[0].pets[0].skill_slot_order = vec![1, 2, 0, 3];
        assert_eq!(ChiLunQieKaiSkillEffect.get_conditional_cost_delta(&state, 0, &s0), -2);

        // 负例：2号位不减免；且不持久化（skill_overrides 无写入）
        state.sides[0].pets[0].skill_slot_order = vec![1, 0, 2, 3];
        assert_eq!(ChiLunQieKaiSkillEffect.get_conditional_cost_delta(&state, 0, &s0), 0);
        assert!(state.sides[0].pets[0].skill_overrides.get("齿轮切开").is_none());
    }

    #[test]
    fn test_jian_ya_fa_permanent_power_self_and_neighbors() {
        let jian = make_skill("s0", "减压阀", 0, "status");
        let mut state = make_state(vec![
            jian.clone(),
            make_skill("s1", "右邻技能", 40, "physical"),
            make_skill("s2", "对角技能", 40, "physical"),
            make_skill("s3", "左邻技能", 40, "physical"),
        ]);
        state.sides[0].pets[0].skill_slot_order = vec![0, 1, 2, 3];

        {
            let mut ctx = crate::engine::effect_context::EngineContext::new_status(&mut state, 0);
            JianYaFaSkillEffect.apply_status_effect(&mut ctx, 0, &jian);
        }

        let power_delta_of = |state: &BattleState, name: &str| -> i32 {
            state.sides[0].pets[0]
                .skill_overrides
                .get(name)
                .map(|o| o.power_delta)
                .unwrap_or(0)
        };
        // 本技能 +20；两侧（2号位/4号位）各 +10；对角（3号位）不加成（负例）
        assert_eq!(power_delta_of(&state, "减压阀"), 20);
        assert_eq!(power_delta_of(&state, "右邻技能"), 10);
        assert_eq!(power_delta_of(&state, "左邻技能"), 10);
        assert_eq!(power_delta_of(&state, "对角技能"), 0);

        // 累积：再次使用 → +40 / 两侧 +20
        {
            let mut ctx = crate::engine::effect_context::EngineContext::new_status(&mut state, 0);
            JianYaFaSkillEffect.apply_status_effect(&mut ctx, 0, &jian);
        }
        assert_eq!(power_delta_of(&state, "减压阀"), 40);
        assert_eq!(power_delta_of(&state, "右邻技能"), 20);
    }

    #[test]
    fn test_zhou_cheng_zhi_cheng_permanent_cost_self_and_neighbors() {
        let zhou = make_skill("s0", "轴承支撑", 0, "status");
        let mut state = make_state(vec![
            zhou.clone(),
            make_skill("s1", "右邻技能", 40, "physical"),
            make_skill("s2", "对角技能", 40, "physical"),
            make_skill("s3", "左邻技能", 40, "physical"),
        ]);
        state.sides[0].pets[0].skill_slot_order = vec![0, 1, 2, 3];

        {
            let mut ctx = crate::engine::effect_context::EngineContext::new_status(&mut state, 0);
            ZhouChengZhiChengSkillEffect.apply_status_effect(&mut ctx, 0, &zhou);
        }

        let cost_delta_of = |state: &BattleState, name: &str| -> i32 {
            state.sides[0].pets[0]
                .skill_overrides
                .get(name)
                .map(|o| o.cost_delta)
                .unwrap_or(0)
        };
        // 本技能 -1；两侧各 -1；对角不减（负例）
        assert_eq!(cost_delta_of(&state, "轴承支撑"), -1);
        assert_eq!(cost_delta_of(&state, "右邻技能"), -1);
        assert_eq!(cost_delta_of(&state, "左邻技能"), -1);
        assert_eq!(cost_delta_of(&state, "对角技能"), 0);

        // 生效路径（2026-09-21 起）：存储值由引擎中央聚合（对齐 Dart
        // totalCostReduction 第 6 通道）计入能耗，见
        // tests/skill_cost_override.rs（全链路扣除断言）。
        // 累积：再次使用 → -2
        {
            let mut ctx = crate::engine::effect_context::EngineContext::new_status(&mut state, 0);
            ZhouChengZhiChengSkillEffect.apply_status_effect(&mut ctx, 0, &zhou);
        }
        assert_eq!(cost_delta_of(&state, "轴承支撑"), -2);
    }
}
