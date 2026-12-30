use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 淬炼火：入场前己方每使用1次火系技能，攻防+10%、速度+10%（最多10次）。
///
/// 通知型特性：引擎在队友使用技能后调用本钩子，由引擎根据特性名
/// 在 [AbilityHooks] 中执行实际场下累积逻辑。
pub struct CuiLianHuoTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub CuiLianHuoTrait);

impl Trait for CuiLianHuoTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_ally_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        ally_idx: usize,
        my_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
    ) {
        // 仅火系技能触发
        if skill.r#type != "fire" {
            return;
        }

        let current = ctx.get_trait_buff_stacks_by_pet_idx(ally_idx, my_idx, "淬炼火");
        if current >= ctx.battle_rules().param_i32(51, 10) {
            return;
        }

        ctx.set_trait_buff_by_pet_idx(ally_idx, my_idx, "淬炼火", current + ctx.battle_rules().param_i32(585, 1));
    }

    fn get_conditional_stat_bonus_with_state(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        // 仅响应 attack/defense/speed 通道
        if stat != "attack" && stat != "defense" && stat != "speed" {
            return 0.0;
        }
        let stacks = pet.trait_buffs.get("淬炼火").copied().unwrap_or(0);
        if stacks <= 0 {
            return 0.0;
        }
        self.bound_rules().param_f64(26, 0.10) * stacks as f64
    }

    fn get_passive_bonus_label(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
    ) -> Option<String> {
        let stacks = pet.trait_buffs.get("淬炼火").copied().unwrap_or(0);
        if stacks <= 0 {
            return None;
        }
        Some(format!("攻防速+{}%", (((stacks as f64) * self.bound_rules().param_f64(26, 0.10)) * 100.0).round() as i64))
    }
}
