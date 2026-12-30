use crate::abilities::ability_hooks::DamageSource;
use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 惊吓 — 攻击方能量为 0 时，其主技能对持此特性的精灵伤害归零。
///
/// 纯查询型特性，不依赖 traitBuffs。仅主技能通道生效。
pub struct JingXiaTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JingXiaTrait);

impl Trait for JingXiaTrait {
    crate::balance::bind_handler!();
    fn get_incoming_damage_modifier(
        &self,
        state: &BattleState,
        defender_idx: usize,
        _attack_type: &str,
        source: DamageSource,
        _effective_cost: i32,
    ) -> f64 {
        // (trait condition)
        if source != DamageSource::MainSkill {
            return 1.0;
        }

        // 查询攻击方能量
        let attacker_idx = state.opponent_index(defender_idx);
        let attacker = state.sides[attacker_idx].current_pet();

        // 攻击方能量为 0 时完全免疫
        if attacker.energy == self.bound_rules().param_i32(518, 0) {
            0.0
        } else {
            1.0
        }
    }
}
