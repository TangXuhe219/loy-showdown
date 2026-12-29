use crate::abilities::ability_hooks::DamageSource;
use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 逐魂鸟 — 能耗 <= 1 的攻击技能对持此特性的精灵伤害归零。
///
/// 纯查询型特性，不依赖 traitBuffs。仅主技能通道生效。
pub struct ZhuHunNiaoTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhuHunNiaoTrait);

impl Trait for ZhuHunNiaoTrait {
    crate::balance::bind_handler!();
    fn get_incoming_damage_modifier(
        &self,
        _state: &BattleState,
        _defender_idx: usize,
        _attack_type: &str,
        source: DamageSource,
        effective_cost: i32,
    ) -> f64 {
        // (trait condition)
        if source != DamageSource::MainSkill {
            return 1.0;
        }

        // 攻击技能有效能耗 <= 1 时完全免疫
        if effective_cost <= self.bound_rules().param_i32(811, 1) {
            0.0
        } else {
            1.0
        }
    }
}
