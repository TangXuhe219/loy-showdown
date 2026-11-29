use crate::abilities::ability_hooks::DamageSource;
use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 偏振 — 受到自己携带技能系别的攻击伤害 -40%（独立乘算减伤）。
///
/// 无状态、const 构造。纯查询型特性，不依赖 traitBuffs 层数存储。
pub struct PolarizationTrait;

impl PolarizationTrait {
    /// 独立减伤倍率：0.6（-40%）。
        const DAMAGE_REDUCE_MODIFIER: f64 = 0.6;
}

impl Trait for PolarizationTrait {
    fn get_incoming_damage_modifier(
        &self,
        state: &BattleState,
        defender_idx: usize,
        attack_type: &str,
        _source: DamageSource,
        _effective_cost: i32,
    ) -> f64 {
        // 查询防御方携带技能的系别集合（含本系技能）
        let defender = state.sides[defender_idx].current_pet();
        let carried_types: std::collections::HashSet<&str> =
            defender.spec.skills.iter().map(|s| s.r#type.as_str()).collect();

        // 攻击系别 ∈ 防御方携带技能系别集合 → 独立 ×0.6 减伤
        if carried_types.contains(attack_type) {
            Self::DAMAGE_REDUCE_MODIFIER
        } else {
            1.0
        }
    }
}