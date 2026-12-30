use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 自由飘 — 每有 1 层萌化，连击数 +2（仅连击技能）。
///
/// 萌化层数来自 [PetBattleState.moeStacks]，该字段换人后不消失（与精灵绑定）。
/// 本特性仅在持有者使用连击技能时触发加成，非连击技能无效果。
pub struct ZiYouPiaoTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZiYouPiaoTrait);

impl ZiYouPiaoTrait {
    /// 每层萌化增加的连击数。
        const EXTRA_HITS_PER_MOE: i32 = 3;
}

impl Trait for ZiYouPiaoTrait {
    crate::balance::bind_handler!();
    fn get_hit_count(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // (trait condition)
        if !skill.is_combo {
            return skill.max_hits.unwrap_or(1).max(1);
        }

        let pet = state.sides[side_idx].current_pet();
        let moe_stacks = pet.moe_stacks;

        if moe_stacks <= 0 {
            return skill.max_hits.unwrap_or(1).max(1);
        }

        skill.max_hits.unwrap_or(1).max(1) + moe_stacks * self.bound_rules().param_i32(843, Self::EXTRA_HITS_PER_MOE)
    }
}
