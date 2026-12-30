//! 身份锚点（勿以拼音文件名猜特性名）：官方名「滴眼液」，种子库 trait_uid=acb1adb1f1256c59。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::Weather;

/// 滴眼液 — 天气为雨天时，使用水系攻击技能时吸血 100%（官方文本，1.112.0.179 / 2026.10 公告：50%→100%，DBT-ENGINE-055）。
pub struct DiYanYeTrait;

impl DiYanYeTrait {
    /// 吸血比例。
    pub const LIFE_STEAL_RATIO: f64 = 1.0;
}

impl Trait for DiYanYeTrait {
    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        actual_damage: i32,
    ) {
        if ctx.get_weather() != Weather::Rain || skill.r#type != "water" || !skill.is_attack() {
            return;
        }
        let heal = (actual_damage as f64 * ctx.battle_rules().param_f64(141, Self::LIFE_STEAL_RATIO)).floor() as i32;
        if heal <= 0 {
            return;
        }
        let before = ctx.get_current_hp(attacker_idx);
        ctx.heal(attacker_idx, heal);
        let healed = ctx.get_current_hp(attacker_idx) - before;
        if healed > 0 {
            ctx.add_log(format!("    [滴眼液] 雨天水系吸血 {} HP", healed));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn water_skill() -> BattleSkillSpec {
        BattleSkillSpec {
            name: "水枪".to_string(),
            r#type: "water".to_string(),
            category: "magical".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn heals_full_in_rain() {
        let mut state = create_test_battle_state();
        state.weather = Weather::Rain;
        state.sides[0].current_pet_mut().current_hp = 50;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            DiYanYeTrait.on_after_skill_damage(&mut ctx, 0, 1, &water_skill(), 1.0, 2, false, 30);
        }
        // 2026.10 公告：吸血 50%→100% ⇒ 30 点伤害回复 30
        assert_eq!(state.sides[0].current_pet().current_hp, 80);
    }

    #[test]
    fn no_heal_outside_rain() {
        let mut state = create_test_battle_state();
        state.weather = Weather::None;
        state.sides[0].current_pet_mut().current_hp = 50;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            DiYanYeTrait.on_after_skill_damage(&mut ctx, 0, 1, &water_skill(), 1.0, 2, false, 30);
        }
        assert_eq!(state.sides[0].current_pet().current_hp, 50);
    }
}
