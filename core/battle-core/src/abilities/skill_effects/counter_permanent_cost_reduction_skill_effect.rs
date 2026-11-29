//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 2 个技能效果官方名：
//! - 官方名「天洪」，种子库 skill_uid=d4c0bc365eae6813。
//! - 官方名「水刃」，种子库 skill_uid=7f4b751fede3b75b。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 应对永久能耗减免（C类）— 应对成功后本技能能耗永久降低。
///
/// Dart 语义（counter_cost_override_skill_effects.dart
/// `CounterPermanentCostReductionSkillEffect`，参数化结构体覆盖 2 个注册）：
/// - 钩子：applyOnCounterSuccess（应对成功时触发）
/// - 效果：skillOverrides[skill.id].costDelta = -costReduction（天洪 -6 / 水刃 -3）
/// - Dart 为 min 幂等写入：仅在未设置或新减免更深时写入，"避免重复应对叠加"
///   （counter_cost_override_skill_effects.dart L41-49）
/// - 换人语义：Dart 由 clearTraitBuffs 清除；**Rust 自 2026-10-13 起 `cost_delta`
///   属永久字段、换人存续**（CORR-BATTLE-003 双查裁决），与 Dart 有意分歧
///
/// 模型差异标注：Rust [EffectContext] 仅有累加通道
/// [EffectContext::add_skill_cost_delta]（无读取/最小值覆写 API，引擎文件本批次
/// 不可改），故实现为累加 `cost_delta += -costReduction`——同一技能多次应对成功时
/// Rust 会叠加（-6 → -12），Dart 保持 -6。单次应对行为等价；换人后 Rust 保留减免、
/// Dart 清空——该差异随「永久」口径统一（G1）一并裁决。
pub struct CounterPermanentCostReductionSkillEffect(pub i32);
impl SkillEffect for CounterPermanentCostReductionSkillEffect {
    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 写入 skill_overrides[技能中文名].cost_delta（Rust 以技能名为 key）
        ctx.add_skill_cost_delta(attacker_idx, &skill.name, -self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn make_skill(name: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            ..Default::default()
        }
    }

    fn cost_delta_of(state: &crate::models::battle_state::BattleState, skill_name: &str) -> i32 {
        state.sides[0].pets[0]
            .skill_overrides
            .get(skill_name)
            .map(|o| o.cost_delta)
            .unwrap_or(0)
    }

    #[test]
    fn tian_hong_cost_permanent_minus_6_on_counter_success() {
        let skill = make_skill("天洪");
        let effect = CounterPermanentCostReductionSkillEffect(6);
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![skill.clone()];

        // 负例基线：触发前无覆写
        assert_eq!(cost_delta_of(&state, "天洪"), 0);

        // 应对成功 → costDelta = -6
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &skill, &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(cost_delta_of(&state, "天洪"), -6);
    }

    #[test]
    fn shui_ren_cost_permanent_minus_3_and_targeted() {
        let skill = make_skill("水刃");
        let other = make_skill("其他技能");
        let effect = CounterPermanentCostReductionSkillEffect(3);
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![skill.clone(), other.clone()];

        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &skill, &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(cost_delta_of(&state, "水刃"), -3);
        // 负例：其他技能不受影响；防守方也不受影响
        assert_eq!(cost_delta_of(&state, "其他技能"), 0);
        assert_eq!(
            state.sides[1].pets[0]
                .skill_overrides
                .get("水刃")
                .map(|o| o.cost_delta)
                .unwrap_or(0),
            0
        );
    }
}
