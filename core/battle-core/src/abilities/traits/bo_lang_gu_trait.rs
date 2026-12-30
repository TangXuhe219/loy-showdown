use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 拨浪鼓 — 己方精灵每使用1次状态技能，自己入场时毒系和萌系技能威力+10。
/// 场下累积计数器（永久），入场后毒系/萌系技能威力 +10/层。
pub struct BoLangGuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BoLangGuTrait);

impl Trait for BoLangGuTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool { true }

    fn on_self_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        // 自己使用状态技能同样计数（270818 T13：卡洛儿 T11 聚能后协议 20230790
        // 从 6→7，月光合奏固定威力需 +70 而非 +60）。其他友方由
        // on_ally_after_skill_damage 派发，两者互斥（派发点排除 current_idx）。
        if !skill.is_status() {
            return;
        }
        let idx = ctx.get_current_pet_idx(side_idx);
        let current = ctx.get_trait_buff_stacks_by_pet_idx(side_idx, idx, "拨浪鼓");
        ctx.set_trait_buff_by_pet_idx(side_idx, idx, "拨浪鼓", current + ctx.battle_rules().param_i32(573, 1));
    }

    fn on_ally_after_skill_damage(&self, ctx: &mut dyn EffectContext, _side_idx: usize, my_idx: usize, _defender_idx: usize, skill: &BattleSkillSpec, _type_modifier: f64) {
        if !skill.is_status() { return; }
        let current = ctx.get_trait_buff_stacks_by_pet_idx(_side_idx, my_idx, "拨浪鼓");
        ctx.set_trait_buff_by_pet_idx(_side_idx, my_idx, "拨浪鼓", current + ctx.battle_rules().param_i32(573, 1));
    }

    fn get_fixed_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        if skill.r#type != "poison" && skill.r#type != "cute" {
            return 0;
        }
        let stacks = state.sides[side_idx]
            .current_pet()
            .trait_buffs
            .get("拨浪鼓")
            .copied()
            .unwrap_or(0);
        stacks.max(0) * self.bound_rules().param_i32(572, 10)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn bo_lang_gu_uses_fixed_power_for_poison_and_cute() {
        let mut state = create_test_battle_state();
        state.sides[0]
            .current_pet_mut()
            .trait_buffs
            .insert("拨浪鼓".to_string(), 20);

        for (element, expected) in [("poison", 200), ("cute", 200), ("fire", 0)] {
            let skill = BattleSkillSpec {
                r#type: element.to_string(),
                power: 30,
                category: "physical".to_string(),
                ..Default::default()
            };
            assert_eq!(
                BoLangGuTrait.get_fixed_power_modifier(&state, 0, &skill),
                expected
            );
            assert_eq!(
                BoLangGuTrait.get_power_percent_delta(&state, 0, &skill),
                0.0
            );
        }
    }
}
