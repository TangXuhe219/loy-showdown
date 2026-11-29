//! 身份锚点（勿以拼音文件名猜技能名）：官方名「龙息环爆」，种子库 skill_uid=1d596ef47c5f00b8。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 龙息环爆（J类特殊）— 应对成功时无需蓄力（Dart 端待实现，占位日志）。
///
/// Dart 语义（counter_special_skill_effects.dart `LongXiHuanBaoSkillEffect`）：
/// - applyOnCounterSuccess：占位日志（Dart 端"无需蓄力"亦未实现：
///   需要引擎在蓄力判定时检查应对状态，若该技能应对成功则跳过蓄力阶段
///   直接释放；TODO 保留，按 Dart 现状对齐）
pub struct LongXiHuanBaoSkillEffect;
impl SkillEffect for LongXiHuanBaoSkillEffect {
    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 对齐 Dart 现状（待实现占位）：引擎蓄力判定需支持"应对成功跳过蓄力"后接入
        ctx.add_log("    [应对·龙息环爆] 无需蓄力效果待实现".to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn apply_only_logs_no_charge_state_change() {
        let effect = LongXiHuanBaoSkillEffect;
        let mut state = create_test_battle_state();
        let log_len_before = state.log.len();

        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(state.log.len(), log_len_before + 1);
        // 负例：不改变任何蓄力/免蓄力状态（Dart 端亦未实现）
        assert!(state.sides[0].current_pet().charging_skill_index.is_none());
        assert!(!state.sides[0].current_pet().next_skill_no_charge);
    }
}
