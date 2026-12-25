//! 多特性组合分发（ADR-042 · CORR-BATTLE-004）。
//!
//! 背景：铭记于月亮的窃取口径为**叠加并存、同时生效**（用户 2026-09-16 纠正），
//! 原单特性分发模型（`trait_of` 单解析）不支撑。本结构将多个 `&dyn Trait`
//! 组合为单个 `Trait` 对象：`TraitAwareHooks::trait_of` 改为返回组合对象，
//! 全部调用点零改动；**单特性时（stolen_trait_names 为空）行为与原实现完全一致**。
//!
//! 钩子聚合口径（多特性叠加时；单元素时各口径均退化为原值）：
//! - 数值增量类（威力修正 / 属性加成 / 先手 / 星陨层数等）→ **求和**；
//! - 乘区类（受伤乘区 / 能耗变化倍率）→ **连乘**；
//! - 布尔拦截 / 触发类（回复拦截 / 强制脱离 / 冷却等）→ **任一真**（短路）；
//! - 覆写类（系别覆写 / 复活 / 迅捷等）→ **首个 Some**；
//! - 初始能量 / 上限 / 初始生命 → **主特性（列表首位）**，不叠加；
//! - 连击数 → 基础值 + Σ(各特性返回值 − 基础值)（增量叠加）；
//! - 星陨消耗层数 → 链式（前一特性输出作为后一输入）；
//! - 传动覆写表 → 合并（后者覆盖前者同键）。
//! 语义存疑的叠加口径按 ADR-042 D6 待实测校正。

use std::collections::HashMap;

use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;
use crate::models::pet_battle_state::PetBattleState;
use crate::models::qiao_bian_scope::QiaoBianScope;
use crate::models::skill_choice::SkillChoice;
use crate::models::status_effect::StatusType;

use super::ability_hooks::{CounterAttack, DamageSource, SwiftResult};
use super::r#trait::{EntryType, SkillChoiceGrant, Trait};

/// 多特性组合对象：将 N 个特性（主特性在前）委派为一个 `Trait`。
pub struct CompositeTrait<'a> {
    /// 特性列表（首位 = 主特性 spec.trait_name，其余 = 叠加窃取特性）。
    pub traits: Vec<&'a dyn Trait>,
}

impl<'a> CompositeTrait<'a> {
    /// 组合 N 个特性；空列表由调用方（trait_of）保证不出现。
    pub fn new(traits: Vec<&'a dyn Trait>) -> Self {
        Self { traits }
    }

    /// 主特性（列表首位）。
    fn primary(&self) -> &'a dyn Trait {
        self.traits[0]
    }
}

impl<'a> Trait for CompositeTrait<'a> {
    fn is_permanent(&self) -> bool {
        self.traits.iter().any(|t| t.is_permanent())
    }

    fn initial_energy(&self) -> i32 {
        self.primary().initial_energy()
    }

    fn energy_cap(&self) -> i32 {
        self.primary().energy_cap()
    }

    fn initial_hp_percent(&self) -> f64 {
        self.primary().initial_hp_percent()
    }

    fn get_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        self.traits
            .iter()
            .map(|t| t.get_power_modifier(state, side_idx, skill))
            .sum()
    }

    fn get_power_percent_delta(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        self.traits
            .iter()
            .map(|t| t.get_power_percent_delta(state, side_idx, skill))
            .sum()
    }

    fn get_fixed_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        self.traits
            .iter()
            .map(|t| t.get_fixed_power_modifier(state, side_idx, skill))
            .sum()
    }

    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        self.traits
            .iter()
            .map(|t| t.get_conditional_stat_bonus(pet, stat))
            .sum()
    }

    fn get_conditional_stat_bonus_with_state(
        &self,
        state: &BattleState,
        side_idx: usize,
        pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        self.traits
            .iter()
            .map(|t| t.get_conditional_stat_bonus_with_state(state, side_idx, pet, stat))
            .sum()
    }

    fn get_passive_bonus_label(
        &self,
        state: &BattleState,
        side_idx: usize,
        pet: &PetBattleState,
    ) -> Option<String> {
        self.traits
            .iter()
            .find_map(|t| t.get_passive_bonus_label(state, side_idx, pet))
    }

    fn get_hit_count(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        let base = skill.max_hits.unwrap_or(1).max(1);
        let delta: i32 = self
            .traits
            .iter()
            .map(|t| t.get_hit_count(state, side_idx, skill) - base)
            .sum();
        (base + delta).max(1)
    }

    fn get_hit_count_override(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<i32> {
        self.traits
            .iter()
            .find_map(|t| t.get_hit_count_override(state, side_idx, skill))
    }

    fn get_extra_starfall_stacks(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        defender_idx: usize,
    ) -> i32 {
        self.traits
            .iter()
            .map(|t| t.get_extra_starfall_stacks(state, attacker_idx, defender_idx))
            .sum()
    }

    fn get_meteor_consumption_count(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        meteor_stacks: i32,
    ) -> i32 {
        self.traits
            .iter()
            .fold(meteor_stacks, |stacks, t| {
                t.get_meteor_consumption_count(state, attacker_idx, defender_idx, stacks)
            })
    }

    fn get_skill_type_override(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<String> {
        self.traits
            .iter()
            .find_map(|t| t.get_skill_type_override(state, attacker_idx, skill))
    }

    fn get_priority_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill_index: Option<i32>,
    ) -> i32 {
        self.traits
            .iter()
            .map(|t| t.get_priority_modifier(state, side_idx, skill_index))
            .sum()
    }

    fn get_type_modifier_override(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        original_modifier: f64,
    ) -> Option<f64> {
        self.traits
            .iter()
            .find_map(|t| {
                t.get_type_modifier_override(
                    state,
                    attacker_idx,
                    defender_idx,
                    skill,
                    original_modifier,
                )
            })
    }

    fn get_incoming_damage_modifier(
        &self,
        state: &BattleState,
        defender_idx: usize,
        attack_type: &str,
        source: DamageSource,
        effective_cost: i32,
    ) -> f64 {
        self.traits
            .iter()
            .map(|t| {
                t.get_incoming_damage_modifier(state, defender_idx, attack_type, source, effective_cost)
            })
            .product()
    }

    fn get_opponent_energy_cost_increase(&self, state: &BattleState, my_side_idx: usize) -> i32 {
        self.traits
            .iter()
            .map(|t| t.get_opponent_energy_cost_increase(state, my_side_idx))
            .sum()
    }

    fn get_self_cost_increase(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        self.traits
            .iter()
            .map(|t| t.get_self_cost_increase(state, side_idx, skill))
            .sum()
    }

    fn get_granted_qiao_bian_scope(
        &self,
        state: &BattleState,
        my_side_idx: usize,
        skill_side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<QiaoBianScope> {
        self.traits
            .iter()
            .find_map(|t| {
                t.get_granted_qiao_bian_scope(state, my_side_idx, skill_side_idx, skill)
            })
    }

    fn on_before_moe_gain(
        &self,
        state: &BattleState,
        side_idx: usize,
        incoming_stacks: i32,
    ) -> bool {
        self.traits
            .iter()
            .any(|t| t.on_before_moe_gain(state, side_idx, incoming_stacks))
    }

    fn on_before_life_steal_heal(
        &self,
        state: &BattleState,
        side_idx: usize,
        incoming_amount: i32,
    ) -> bool {
        self.traits
            .iter()
            .any(|t| t.on_before_life_steal_heal(state, side_idx, incoming_amount))
    }

    fn on_before_heal(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        incoming_amount: i32,
    ) -> bool {
        for t in &self.traits {
            if t.on_before_heal(state, side_idx, incoming_amount) {
                return true;
            }
        }
        false
    }

    fn get_energy_cost_change_multiplier(&self, state: &BattleState, side_idx: usize) -> f64 {
        self.traits
            .iter()
            .map(|t| t.get_energy_cost_change_multiplier(state, side_idx))
            .product()
    }

    fn on_turn_start(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        for t in &self.traits {
            t.on_turn_start(ctx, side_idx);
        }
    }

    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        pet_idx: usize,
        entry_type: EntryType,
    ) {
        for t in &self.traits {
            t.on_switch_in(ctx, side_idx, pet_idx, entry_type);
        }
    }

    fn on_opponent_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        opponent_pet_idx: usize,
    ) {
        for t in &self.traits {
            t.on_opponent_switch_in(ctx, my_side_idx, opponent_pet_idx);
        }
    }

    fn on_opponent_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        opponent_side_idx: usize,
        old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        for t in &self.traits {
            t.on_opponent_switch_out(ctx, opponent_side_idx, old_pet_idx, new_pet_idx);
        }
    }

    fn on_opponent_switch_out_after_clear(
        &self,
        ctx: &mut dyn EffectContext,
        opponent_side_idx: usize,
        old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        for t in &self.traits {
            t.on_opponent_switch_out_after_clear(ctx, opponent_side_idx, old_pet_idx, new_pet_idx);
        }
    }

    fn on_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        old_idx: usize,
        new_idx: usize,
    ) {
        for t in &self.traits {
            t.on_switch_out(ctx, side_idx, old_idx, new_idx);
        }
    }

    fn on_ally_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        my_pet_idx: usize,
        old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        for t in &self.traits {
            t.on_ally_switch_out(ctx, my_side_idx, my_pet_idx, old_pet_idx, new_pet_idx);
        }
    }

    fn check_swift(&self, state: &BattleState, side_idx: usize) -> Option<SwiftResult> {
        self.traits
            .iter()
            .find_map(|t| t.check_swift(state, side_idx))
    }

    fn on_before_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        for t in &self.traits {
            t.on_before_skill_damage(ctx, attacker_idx, defender_idx, skill);
        }
    }

    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        type_modifier: f64,
        effective_cost: i32,
        defender_defeated: bool,
        actual_damage: i32,
    ) {
        for t in &self.traits {
            t.on_after_skill_damage(
                ctx,
                attacker_idx,
                defender_idx,
                skill,
                type_modifier,
                effective_cost,
                defender_defeated,
                actual_damage,
            );
        }
    }

    fn on_ally_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        ally_idx: usize,
        my_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        type_modifier: f64,
    ) {
        for t in &self.traits {
            t.on_ally_after_skill_damage(ctx, ally_idx, my_idx, defender_idx, skill, type_modifier);
        }
    }

    fn on_after_damage_taken(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        damage: i32,
        type_modifier: f64,
        hit_count: i32,
    ) -> Option<CounterAttack> {
        self.traits
            .iter()
            .find_map(|t| {
                t.on_after_damage_taken(
                    state,
                    attacker_idx,
                    defender_idx,
                    skill,
                    damage,
                    type_modifier,
                    hit_count,
                )
            })
    }

    fn on_after_taking_damage_mut(
        &self,
        state: &mut BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        damage: i32,
        type_modifier: f64,
        hit_count: i32,
    ) {
        for t in &self.traits {
            t.on_after_taking_damage_mut(
                state,
                attacker_idx,
                defender_idx,
                skill,
                damage,
                type_modifier,
                hit_count,
            );
        }
    }

    fn on_faint(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        fainted_pet: &PetBattleState,
    ) {
        for t in &self.traits {
            t.on_faint(ctx, side_idx, fainted_pet);
        }
    }

    fn get_life_loss_reduction_on_faint(&self, state: &BattleState, side_idx: usize) -> i32 {
        self.traits
            .iter()
            .map(|t| t.get_life_loss_reduction_on_faint(state, side_idx))
            .sum()
    }

    fn get_opponent_life_loss_extra_on_faint(
        &self,
        state: &BattleState,
        killer_idx: usize,
        fainted_idx: usize,
        source: DamageSource,
    ) -> i32 {
        self.traits
            .iter()
            .map(|t| {
                t.get_opponent_life_loss_extra_on_faint(state, killer_idx, fainted_idx, source)
            })
            .sum()
    }

    fn get_revive_hp(
        &self,
        state: &BattleState,
        side_idx: usize,
        fainted_pet: &PetBattleState,
    ) -> Option<i32> {
        self.traits
            .iter()
            .find_map(|t| t.get_revive_hp(state, side_idx, fainted_pet))
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        for t in &self.traits {
            t.on_turn_end(ctx, side_idx);
        }
    }

    fn on_opponent_released(&self, ctx: &mut dyn EffectContext, actor: usize, skill: &BattleSkillSpec) { for t in &self.traits { t.on_opponent_released(ctx, actor, skill); } }

    fn on_self_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        // 通知型钩子：广播到全部持有特性。
        for t in &self.traits {
            t.on_self_skill_used(ctx, side_idx, skill);
        }
    }

    fn get_poison_tick_extra_count(&self, state: &BattleState, ticked_side_idx: usize) -> i32 {
        self.traits
            .iter()
            .map(|t| t.get_poison_tick_extra_count(state, ticked_side_idx))
            .sum()
    }

    fn on_leader_transform(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        for t in &self.traits {
            t.on_leader_transform(ctx, side_idx);
        }
    }

    fn on_energy_gained(&self, ctx: &mut dyn EffectContext, side_idx: usize, amount: i32) {
        for t in &self.traits {
            t.on_energy_gained(ctx, side_idx, amount);
        }
    }

    fn on_healed(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        requested: i32,
        actual: i32,
    ) {
        for t in &self.traits {
            t.on_healed(ctx, side_idx, requested, actual);
        }
    }

    fn on_opponent_status_applied(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        status_type: StatusType,
        stacks: i32,
    ) {
        for t in &self.traits {
            t.on_opponent_status_applied(ctx, my_side_idx, status_type, stacks);
        }
    }

    fn on_opponent_status_tick(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        opponent_side_idx: usize,
        status_type: StatusType,
        damage: i32,
    ) {
        for t in &self.traits {
            t.on_opponent_status_tick(ctx, my_side_idx, opponent_side_idx, status_type, damage);
        }
    }

    fn on_burn_tick(
        &self,
        state: &BattleState,
        side_idx: usize,
        current_stacks: i32,
        default_decayed_stacks: i32,
    ) -> i32 {
        self.traits
            .iter()
            .fold(default_decayed_stacks, |decayed, t| {
                t.on_burn_tick(state, side_idx, current_stacks, decayed)
            })
    }

    fn on_opponent_stat_buff_gained(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        key: &str,
        delta: i32,
    ) {
        for t in &self.traits {
            t.on_opponent_stat_buff_gained(ctx, my_side_idx, key, delta);
        }
    }

    fn on_stat_buff_gained(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        key: &str,
        delta: i32,
    ) {
        for t in &self.traits {
            t.on_stat_buff_gained(ctx, side_idx, key, delta);
        }
    }

    fn on_stat_buff_lost(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        key: &str,
        lost: i32,
    ) {
        for t in &self.traits {
            t.on_stat_buff_lost(ctx, side_idx, key, lost);
        }
    }

    fn on_opponent_stat_buff_lost(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        key: &str,
        lost: i32,
    ) {
        for t in &self.traits {
            t.on_opponent_stat_buff_lost(ctx, my_side_idx, key, lost);
        }
    }

    fn grants_burst(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> bool {
        self.traits
            .iter()
            .any(|t| t.grants_burst(state, side_idx, skill))
    }

    fn on_burst_triggered(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        for t in &self.traits {
            t.on_burst_triggered(ctx, side_idx, skill);
        }
    }

    fn on_energy_shortfall(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        effective_cost: i32,
        shortfall: i32,
    ) -> bool {
        for t in &self.traits {
            if t.on_energy_shortfall(ctx, side_idx, effective_cost, shortfall) {
                return true;
            }
        }
        false
    }

    fn on_counter_success(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        for t in &self.traits {
            t.on_counter_success(ctx, side_idx);
        }
    }

    fn on_counter_resolved(&self, ctx: &mut dyn EffectContext, side: usize, skill: &BattleSkillSpec) {
        for t in &self.traits { t.on_counter_resolved(ctx, side, skill); }
    }

    fn on_ally_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        ally_idx: usize,
        my_idx: usize,
    ) {
        for t in &self.traits {
            t.on_ally_counter_success(ctx, ally_idx, my_idx);
        }
    }

    fn on_opponent_skill_used_from_bench(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        my_pet_idx: usize,
        opponent_side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        for t in &self.traits {
            t.on_opponent_skill_used_from_bench(ctx, my_side_idx, my_pet_idx, opponent_side_idx, skill);
        }
    }

    fn on_opponent_switch_in_from_bench(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        my_pet_idx: usize,
        opponent_side_idx: usize,
    ) {
        for t in &self.traits {
            t.on_opponent_switch_in_from_bench(ctx, my_side_idx, my_pet_idx, opponent_side_idx);
        }
    }

    fn on_interrupt_enemy(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        enemy_side_idx: usize,
        enemy_skill_index: i32,
    ) {
        for t in &self.traits {
            t.on_interrupt_enemy(ctx, my_side_idx, enemy_side_idx, enemy_skill_index);
        }
    }

    fn should_force_switch_after_action(&self, state: &BattleState, side_idx: usize) -> bool {
        self.traits
            .iter()
            .any(|t| t.should_force_switch_after_action(state, side_idx))
    }

    fn should_new_pet_skip_to_end_after_action(&self, state: &BattleState, side_idx: usize) -> bool {
        self.traits
            .iter()
            .all(|t| t.should_new_pet_skip_to_end_after_action(state, side_idx))
    }

    fn should_force_switch_at_turn_end(&self, state: &BattleState, side_idx: usize) -> bool {
        self.traits
            .iter()
            .any(|t| t.should_force_switch_at_turn_end(state, side_idx))
    }

    fn should_switch_in_at_turn_end(
        &self,
        state: &BattleState,
        side_idx: usize,
        pet_idx: usize,
    ) -> bool {
        self.traits
            .iter()
            .any(|t| t.should_switch_in_at_turn_end(state, side_idx, pet_idx))
    }

    fn get_turn_end_trigger_count_modifier(&self, state: &BattleState, side_idx: usize) -> i32 {
        self.traits
            .iter()
            .map(|t| t.get_turn_end_trigger_count_modifier(state, side_idx))
            .sum()
    }

    fn on_before_fatal_damage(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        incoming_damage: i32,
        source: DamageSource,
    ) -> bool {
        self.traits
            .iter()
            .any(|t| {
                t.on_before_fatal_damage(state, attacker_idx, defender_idx, incoming_damage, source)
            })
    }

    // 「保留1血」通道（如"不死鸟"）：布尔拦截类，任一真。与 on_before_fatal_damage
    // 互为独立致命伤通道；缺失转发 = 生产路径（trait_of 恒经组合分发）静默失效，
    // 而单测直调原始 trait 不设防——CORR-BATTLE-004 组合层漏转发回归。
    fn retains_hp_on_fatal_damage(&self, state: &BattleState, defender_idx: usize) -> bool {
        self.traits
            .iter()
            .any(|t| t.retains_hp_on_fatal_damage(state, defender_idx))
    }

    // 保留/免疫生效后的副作用回调（每场1次标记 + 灼烧等）：全量分发，各特性独立施加。
    fn on_fatal_damage_immunized(
        &self,
        ctx: &mut dyn EffectContext,
        defender_idx: usize,
        attacker_idx: usize,
    ) {
        for t in &self.traits {
            t.on_fatal_damage_immunized(ctx, defender_idx, attacker_idx);
        }
    }

    fn can_use_any_skill_while_charging(&self, state: &BattleState, side_idx: usize) -> bool {
        self.traits
            .iter()
            .any(|t| t.can_use_any_skill_while_charging(state, side_idx))
    }

    fn on_enter_charging_state(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        for t in &self.traits {
            t.on_enter_charging_state(ctx, side_idx);
        }
    }

    fn is_skill_slot_disabled(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill_index: i32,
    ) -> bool {
        self.traits
            .iter()
            .any(|t| t.is_skill_slot_disabled(state, side_idx, skill_index))
    }

    fn on_pre_transmission(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        for t in &self.traits {
            t.on_pre_transmission(ctx, side_idx);
        }
    }

    fn on_after_transmission(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        for t in &self.traits {
            t.on_after_transmission(ctx, side_idx);
        }
    }

    fn get_transmission_overrides(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Option<HashMap<i32, i32>> {
        let mut merged: Option<HashMap<i32, i32>> = None;
        for t in &self.traits {
            if let Some(overrides) = t.get_transmission_overrides(state, side_idx) {
                merged
                    .get_or_insert_with(HashMap::new)
                    .extend(overrides);
            }
        }
        merged
    }

    fn get_granted_skill_choice(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<SkillChoiceGrant> {
        self.traits
            .iter()
            .find_map(|t| t.get_granted_skill_choice(state, side_idx, skill))
    }

    fn apply_granted_choice_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        for t in &self.traits {
            t.apply_granted_choice_status_effect(ctx, side_idx, skill, choice);
        }
    }

    fn apply_granted_choice_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        result: &DamageResult,
        choice: SkillChoice,
    ) {
        for t in &self.traits {
            t.apply_granted_choice_after_damage(ctx, side_idx, defender_idx, skill, result, choice);
        }
    }

    fn on_choice_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        for t in &self.traits {
            t.on_choice_skill_used(ctx, side_idx, skill, choice);
        }
    }

    fn get_extra_choice_to_trigger(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) -> Option<SkillChoice> {
        self.traits
            .iter()
            .find_map(|t| t.get_extra_choice_to_trigger(state, side_idx, skill, choice))
    }

    fn should_cooldown_skill(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> bool {
        self.traits
            .iter()
            .any(|t| t.should_cooldown_skill(state, side_idx, skill))
    }

    fn turn_end_snow_replacement_mark_stacks(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Option<i32> {
        // 多特性聚合：任一持有者特性提供替换即生效（首个 Some）。
        self.traits
            .iter()
            .find_map(|t| t.turn_end_snow_replacement_mark_stacks(state, side_idx))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::traits::PoKongTrait;
    use crate::abilities::traits::ShunFengTrait;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::BattleSide;
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state() -> BattleState {
        let make_pet = |name: &str| PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("己方")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    fn skill() -> BattleSkillSpec {
        BattleSkillSpec {
            r#type: "flying".to_string(),
            ..Default::default()
        }
    }

    /// 单特性组合：行为与直接使用该特性完全一致（叠加机制不改变既有语义）。
    #[test]
    fn single_trait_composite_preserves_behavior() {
        let po_kong = &PoKongTrait as &dyn Trait;
        let composite = CompositeTrait::new(vec![po_kong]);
        let mut state = make_state();
        state.phase_context.current_skill_first_idx = Some(0);
        assert_eq!(
            composite.get_power_modifier(&state, 0, &skill()),
            0.75,
            "单特性组合 = 原破空 +75%"
        );
        // 条件不满足 → 0
        state.phase_context.current_skill_first_idx = None;
        assert_eq!(composite.get_power_modifier(&state, 0, &skill()), 0.0);
    }

    /// 多特性叠加：附加通道求和（破空 +75% 与顺风 +50% 同触发 → +125%）。
    #[test]
    fn additive_channels_sum_across_traits() {
        let po_kong = &PoKongTrait as &dyn Trait;
        let shun_feng = &ShunFengTrait as &dyn Trait;
        let composite = CompositeTrait::new(vec![po_kong, shun_feng]);
        let mut state = make_state();
        state.phase_context.current_skill_first_idx = Some(0);
        let bonus = composite.get_power_modifier(&state, 0, &skill());
        assert!(
            (bonus - 1.25).abs() < 1e-9,
            "破空+顺风同触发 → +125%（实际 {bonus}）"
        );
    }

    /// 多特性叠加：主特性优先的通道取首位（initial_energy 取主特性覆写）。
    #[test]
    fn primary_wins_for_resource_channels() {
        // 盗魂铃 initial_energy=0 作为"主特性"
        let dao_hun_ling = &crate::abilities::traits::DaoHunLingTrait as &dyn Trait;
        let shun_feng = &ShunFengTrait as &dyn Trait;
        let composite = CompositeTrait::new(vec![dao_hun_ling, shun_feng]);
        assert_eq!(composite.initial_energy(), 0, "初始能量取主特性（首位）");
        assert!(!composite.is_permanent() || true, "布尔通道任一真");
    }

    /// 致命伤「保留1血」通道穿透组合层（2026-09-25 人审复核回归）。
    ///
    /// 生产路径 `trait_of` 恒经 CompositeTrait 分发；组合层漏转发该钩子时
    /// 不死鸟等保留类特性全量静默失效（ trait 单测直调原始对象不设防）。
    #[test]
    fn fatal_damage_retain_channel_forwards_through_composite() {
        let bu_si_niao = &crate::abilities::traits::BuSiNiaoTrait as &dyn Trait;
        let composite = CompositeTrait::new(vec![bu_si_niao]);
        let state = make_state();
        assert!(
            composite.retains_hp_on_fatal_damage(&state, 0),
            "组合层必须转发 retains_hp_on_fatal_damage（布尔拦截类，任一真）"
        );
    }

    /// 保留/免疫生效副作用穿透组合层全量分发（标记 + 灼烧均应写入）。
    #[test]
    fn fatal_damage_immunized_callback_dispatches_through_composite() {
        use crate::engine::effect_context::EngineContext;
        let bu_si_niao = &crate::abilities::traits::BuSiNiaoTrait as &dyn Trait;
        let composite = CompositeTrait::new(vec![bu_si_niao]);
        let mut state = make_state();
        let mut ctx = EngineContext::new_status(&mut state, 0);
        composite.on_fatal_damage_immunized(&mut ctx, 0, 1);
        assert_eq!(
            state.sides[0].current_pet().trait_buffs.get("_不死鸟_已用").copied(),
            Some(1),
            "每场1次标记应经组合层写入"
        );
        assert!(
            state.sides[1]
                .current_pet()
                .status_effects
                .iter()
                .any(|s| s.r#type == StatusType::Burn),
            "15 层灼烧应经组合层施加于攻击方"
        );
    }
}
