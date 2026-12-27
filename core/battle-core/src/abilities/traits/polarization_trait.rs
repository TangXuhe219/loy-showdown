use crate::abilities::ability_hooks::{CounterAttack, DamageSource};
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
        source: DamageSource,
        _effective_cost: i32,
    ) -> f64 {
        let defender = state.sides[defender_idx].current_pet();
        // 刺肤是当前唯一的无属性反击。仅在偏振匹配时按普通系查当前技能面，
        // 不改变反击的本系、克制或其他受击特性。镜像反射会整场替换原技能。
        if source == DamageSource::CounterAttack && attack_type == CounterAttack::TYPELESS_TYPE {
            let has_normal = (0..)
                .map_while(|slot| defender.action_skill_ref(slot).map(|skill| (slot, skill)))
                .any(|(slot, skill)| !defender.vacant_morph(slot) && skill.r#type == "normal");
            return if has_normal { Self::DAMAGE_REDUCE_MODIFIER } else { 1.0 };
        }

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
