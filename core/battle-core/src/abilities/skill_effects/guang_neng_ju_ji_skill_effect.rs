//! 身份锚点（勿以拼音文件名猜技能名）：官方名「光能聚集」，种子库 skill_uid=6992691a8fc592b7。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 光能聚集（grass）— 使用其他草系技能后，本技能威力永久+60。
///
/// Dart 语义（passive_power_skill_effects.dart `GuangNengJuJiSkillEffect`）：
/// - 钩子：onAfterSkillUsed，触发条件 `usedSkill.name != ownSkill.name`
///   且 `usedSkill.type == 'grass'`（光能聚集自身使用不触发）
/// - 效果：skillOverrides.powerDelta += 60
/// - 存储通道：Rust 经 [EffectContext::add_skill_power_delta] 写入
///   `pet.skill_overrides[技能名].power_delta`（Rust 以技能名为 key，对齐
///   Dart skillOverrides 语义；换人时由 clearTraitBuffs 清除）
/// - 累积：使用 2 次其他草系技能 → +120
pub struct GuangNengJuJiSkillEffect;

impl SkillEffect for GuangNengJuJiSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        // 排除本技能自身触发，仅响应其他草系技能
        if used_skill.name == own_skill.name {
            return;
        }
        if used_skill.r#type != "grass" {
            return;
        }
        ctx.add_skill_power_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(107, 60));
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

    fn power_delta_of(state: &crate::models::battle_state::BattleState, skill_name: &str) -> i32 {
        state.sides[0].pets[0]
            .skill_overrides
            .get(skill_name)
            .map(|o| o.power_delta)
            .unwrap_or(0)
    }

    #[test]
    fn test_guang_neng_ju_ji_accumulates_on_other_grass_skills_only() {
        let own = make_skill("s1", "光能聚集", "grass");
        let grass_other = make_skill("s2", "其他草系技能", "grass");
        let fire_other = make_skill("s3", "火系技能", "fire");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills =
            vec![own.clone(), grass_other.clone(), fire_other.clone()];
        let effect = GuangNengJuJiSkillEffect;

        // 负例：光能聚集自身使用 / 其他非草系技能使用均不触发
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
            effect.on_after_skill_used(&mut ctx, 0, &own, &fire_other);
        }
        assert_eq!(power_delta_of(&state, "光能聚集"), 0);

        // 累积两次：+60 × 2 = +120
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &grass_other);
        }
        assert_eq!(power_delta_of(&state, "光能聚集"), 120);
        // 其他技能不受影响
        assert_eq!(power_delta_of(&state, "其他草系技能"), 0);
    }
}
