//! 身份锚点（勿以拼音文件名猜技能名）：官方名「吹火」，种子库 skill_uid=5a1fbf1abbe0ad16。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 吹火（fire）— 本技能使用后，威力永久+20。
///
/// Dart 语义（passive_power_skill_effects.dart `ChuiHuoSkillEffect`）：
/// - 钩子：onAfterSkillUsed，触发条件 `usedSkill.name == ownSkill.name`
///   （仅本技能使用后自触发；用户确认"无条件触发"，即使被应对/未命中/击杀）
/// - 效果：skillOverrides.powerDelta += 20
/// - 存储通道：Rust 经 [EffectContext::add_skill_power_delta] 写入
///   `pet.skill_overrides[技能名].power_delta`（Rust 以技能名为 key，对齐
///   Dart skillOverrides 语义；换人时由 clearTraitBuffs 清除）
/// - 累积：使用 3 次 → +60
pub struct ChuiHuoSkillEffect;

impl SkillEffect for ChuiHuoSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        // 仅本技能使用后触发
        if used_skill.name != own_skill.name {
            return;
        }
        ctx.add_skill_power_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(46, 20));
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
    fn test_chui_huo_accumulates_on_self_use_only() {
        let own = make_skill("s1", "吹火", "fire");
        let other = make_skill("s2", "其他技能", "fire");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone(), other.clone()];
        let effect = ChuiHuoSkillEffect;

        // 负例：使用其他技能不触发
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &other);
        }
        assert_eq!(power_delta_of(&state, "吹火"), 0);

        // 累积两次：+20 × 2 = +40
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
        }
        assert_eq!(power_delta_of(&state, "吹火"), 40);
        // 其他技能不受影响
        assert_eq!(power_delta_of(&state, "其他技能"), 0);
    }
}
