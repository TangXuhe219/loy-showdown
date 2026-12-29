//! 身份锚点（勿以拼音文件名猜特性名）：官方名「超负荷」，种子库 trait_uid=311dc2e26780998e。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 超负荷 — 攻击技能获得迸发：敌方获得全技能能耗 +1（官方文本）。
///
/// 迸发触发时写入敌方 `trait_buffs["costIncrease"]`（引擎全技能能耗消费点），
/// 持续到敌方换人（trait_buffs 换人清除）。
pub struct ChaoFuTrait;

impl ChaoFuTrait {
    pub const COST_INCREASE_KEY: &'static str = "costIncrease";
    pub const COST_INCREASE: i32 = 1;
}

impl Trait for ChaoFuTrait {
    fn grants_burst(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> bool {
        skill.is_attack()
    }

    fn on_burst_triggered(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let enemy_idx = ctx.opponent_index(side_idx);
        let current = ctx.get_trait_buff_stacks(enemy_idx, Self::COST_INCREASE_KEY);
        ctx.add_trait_buff(
            enemy_idx,
            Self::COST_INCREASE_KEY,
            current + ctx.battle_rules().param_i32(478, Self::COST_INCREASE),
        );
        ctx.add_log(format!(
            "    [超负荷] 敌方全技能能耗 +{}",
            ctx.battle_rules().param_i32(478, Self::COST_INCREASE)
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn attack() -> BattleSkillSpec {
        BattleSkillSpec {
            category: "physical".to_string(),
            power: 40,
            ..Default::default()
        }
    }

    #[test]
    fn grants_burst_to_attack_skills() {
        let state = create_test_battle_state();
        assert!(ChaoFuTrait.grants_burst(&state, 0, &attack()));
    }

    #[test]
    fn burst_adds_enemy_cost_increase() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            ChaoFuTrait.on_burst_triggered(&mut ctx, 0, &attack());
        }
        assert_eq!(
            state.sides[1]
                .current_pet()
                .trait_buffs
                .get(ChaoFuTrait::COST_INCREASE_KEY)
                .copied(),
            Some(1)
        );
    }
}
