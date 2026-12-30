//! 身份锚点（勿以拼音文件名猜技能名）：官方名「过曝」，种子库 skill_uid=1138621d3dc266ff。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 过曝（light）— 使用其他系别技能后，本技能威力永久+30。
///
/// Dart 语义（passive_power_skill_effects.dart `GuoBaoSkillEffect`）：
/// - 钩子：onAfterSkillUsed，触发条件 `usedSkill.name != ownSkill.name`
///   （不限系别，任意其他技能；过曝自身使用不触发）
/// - 效果：skillOverrides.powerDelta += 30
/// - 存储通道：Rust 经 [EffectContext::add_skill_power_delta] 写入
///   `pet.skill_overrides[技能名].power_delta`（Rust 以技能名为 key，对齐
///   Dart skillOverrides 语义；换人时由 clearTraitBuffs 清除）
/// - 与光能聚集（仅草系）/山火（仅火系、翻倍通道）的区别：
///   过曝不限系别，响应任意其他技能，走线性 +N 通道
pub struct GuoBaoSkillEffect;

impl SkillEffect for GuoBaoSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        // 排除本技能自身触发，响应任意其他系别技能
        if used_skill.name == own_skill.name {
            return;
        }
        ctx.add_skill_power_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(110, 30));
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
    fn test_guo_bao_accumulates_on_any_other_skill() {
        let own = make_skill("s1", "过曝", "light");
        let fire_other = make_skill("s2", "火系技能", "fire");
        let grass_other = make_skill("s3", "草系技能", "grass");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills =
            vec![own.clone(), fire_other.clone(), grass_other.clone()];
        let effect = GuoBaoSkillEffect;

        // 负例：过曝自身使用不触发
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
        }
        assert_eq!(power_delta_of(&state, "过曝"), 0);

        // 累积两次（不限系别，任意其他技能各一次）：+30 × 2 = +60
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &fire_other);
            effect.on_after_skill_used(&mut ctx, 0, &own, &grass_other);
        }
        assert_eq!(power_delta_of(&state, "过曝"), 60);
        // 其他技能不受影响
        assert_eq!(power_delta_of(&state, "火系技能"), 0);
        assert_eq!(power_delta_of(&state, "草系技能"), 0);
    }
}
