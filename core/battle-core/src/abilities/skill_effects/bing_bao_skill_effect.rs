//! 身份锚点（勿以拼音文件名猜技能名）：官方名「冰雹」，种子库 skill_uid=e5b5344366596bfc。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 冰雹 — 应对成功时防守方全技能能耗 +3（层数累加）。
///
/// Dart 语义（counter_special_skill_effects.dart `BingBaoSkillEffect`）：
/// - 钩子：applyOnCounterSuccess（应对成功时触发）
/// - 效果：给防守方写入统一 NegativeBuffKey(NegativeBuffType.costUp) statBuff
///   层数 = 3（既有层数 +3，共用 key 自动累加），使防守方技能能耗 +3
///   （每层 +1 能耗）；换人时由 clearDefaultBuffs 清除
///
/// 模型差异标注：Rust 引擎能耗消费点为防守方 trait_buffs["costIncrease"]
/// （skill_phase_resolver.rs 敌方标记消费段，仅攻击技能生效；Dart costUp 为
/// 全部技能），与冰冻光线/冰晶坠既有移植一致走该通道（剩余层累加语义相同）。
pub struct BingBaoSkillEffect;
impl SkillEffect for BingBaoSkillEffect {
    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let current = ctx.get_trait_buff_stacks(defender_idx, "costIncrease");
        ctx.add_trait_buff(defender_idx, "costIncrease", current + ctx.battle_rules().param_i32(7, 3));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn cost_increase_of(state: &crate::models::battle_state::BattleState, side: usize) -> i32 {
        state.sides[side]
            .current_pet()
            .trait_buffs
            .get("costIncrease")
            .copied()
            .unwrap_or(0)
    }

    #[test]
    fn defender_gains_3_cost_increase_stacks_accumulating() {
        let effect = BingBaoSkillEffect;
        let mut state = create_test_battle_state();

        // 负例基线：触发前无层数
        assert_eq!(cost_increase_of(&state, 1), 0);

        // 第 1 次应对成功 → 3 层
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(cost_increase_of(&state, 1), 3);

        // 第 2 次应对成功 → 累加 6 层（对齐 Dart 共用 key 层数累加）
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(cost_increase_of(&state, 1), 6);

        // 负例：攻击方自己不受影响
        assert_eq!(cost_increase_of(&state, 0), 0);
    }
}
