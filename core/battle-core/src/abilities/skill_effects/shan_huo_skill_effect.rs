//! 身份锚点（勿以拼音文件名猜技能名）：官方名「山火」，种子库 skill_uid=7fc4ede7e3c3a782。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 山火（fire）— 使用其他火系技能后，本技能威力永久翻倍。
///
/// Dart 语义（passive_power_skill_effects.dart `ShanHuoSkillEffect`）：
/// - 钩子：onAfterSkillUsed，触发条件 `usedSkill.name != ownSkill.name`
///   且 `usedSkill.type == 'fire'`（山火自身使用不触发）
/// - 效果：skillOverrides.powerMultiplier \*= 2（指数累积）
/// - 存储通道：Rust 经 [EffectContext::double_skill_power_multiplier] 写入
///   `pet.skill_overrides[技能名].power_multiplier`（Rust 以技能名为 key；
///   区别于 powerDelta 线性 +N 通道，本通道走 basePower × multiplier，
///   引擎消费点见 skill_phase_resolver 的 calculate_damage）
/// - 累积：翻倍 2 次 = ×4，3 次 = ×8（基础威力 15 → 30/60/120）
pub struct ShanHuoSkillEffect;

impl SkillEffect for ShanHuoSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        // 排除本技能自身触发，仅响应其他火系技能
        if used_skill.name == own_skill.name {
            return;
        }
        if used_skill.r#type != "fire" {
            return;
        }
        ctx.double_skill_power_multiplier(side_idx, &own_skill.name);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn make_skill(id: &str, name: &str, skill_type: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            id: id.to_string(),
            name: name.to_string(),
            power: 40,
            r#type: skill_type.to_string(),
            category: "physical".to_string(),
            energy_cost: 5,
            ..Default::default()
        }
    }

    fn power_multiplier_of(
        state: &crate::models::battle_state::BattleState,
        skill_name: &str,
    ) -> f64 {
        state.sides[0].pets[0]
            .skill_overrides
            .get(skill_name)
            .map(|o| o.power_multiplier)
            .unwrap_or(1.0)
    }

    fn power_delta_of(state: &crate::models::battle_state::BattleState, skill_name: &str) -> i32 {
        state.sides[0].pets[0]
            .skill_overrides
            .get(skill_name)
            .map(|o| o.power_delta)
            .unwrap_or(0)
    }

    #[test]
    fn test_shan_huo_doubles_on_other_fire_skills_only() {
        let own = make_skill("s1", "山火", "fire");
        let fire_other = make_skill("s2", "其他火系技能", "fire");
        let grass_other = make_skill("s3", "草系技能", "grass");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills =
            vec![own.clone(), fire_other.clone(), grass_other.clone()];
        let effect = ShanHuoSkillEffect;

        // 负例：山火自身使用 / 其他非火系技能使用均不触发
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
            effect.on_after_skill_used(&mut ctx, 0, &own, &grass_other);
        }
        assert_eq!(power_multiplier_of(&state, "山火"), 1.0);

        // 累积两次翻倍：×2 ×2 = ×4
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &fire_other);
        }
        assert_eq!(power_multiplier_of(&state, "山火"), 4.0);
        // powerDelta 通道不受影响（山火专用 powerMultiplier 通道）
        assert_eq!(power_delta_of(&state, "山火"), 0);
    }
}
