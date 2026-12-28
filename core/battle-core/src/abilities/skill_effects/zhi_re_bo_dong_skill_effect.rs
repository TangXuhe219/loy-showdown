//! 身份锚点（勿以拼音文件名猜技能名）：官方名「炙热波动」，种子库 skill_uid=a06ac503377da8ee。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;
use crate::models::status_effect::StatusType;
/// 炙热波动 — 造成魔伤，敌方获得 4 层灼烧；应对状态：本次技能威力和赋予灼烧翻倍。
///
/// 官方文本（种子库 `skills`）：「造成魔伤，敌方获得4层灼烧，应对状态：本次技能
/// 威力和赋予灼烧翻倍。」（CORR-BATTLE-003 文本为唯一语义真源）
///
/// 钩子归属（2026-11-30 修正）：炙热波动是**攻击技能**（`category = magical`），
/// 引擎只在攻击路径派发 `apply_after_damage` / `apply_on_counter_success`；
/// 旧实现只写 `apply_status_effect`（仅状态/防御技能派发）⇒ 灼烧从不生效。
/// - 基础：`apply_after_damage` 施加 4 层灼烧；
/// - 应对成功：`apply_on_counter_success` 再施加 4 层（本技能赋予的灼烧 4 → 8 = 翻倍），
///   威力翻倍走 `get_counter_success_power_percent_delta`（+100%，与「滚雪球」同口径）。
pub struct ZhiReBoDongSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhiReBoDongSkillEffect);
impl SkillEffect for ZhiReBoDongSkillEffect {
    crate::balance::bind_handler!();
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_status(defender_idx, StatusType::Burn, ctx.battle_rules().param_i32(442, 4));
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 「赋予灼烧翻倍」：基础 4 层之外再施加 4 层（合计 8 层），不翻倍目标原有层数。
        ctx.add_status(defender_idx, StatusType::Burn, ctx.battle_rules().param_i32(443, 4));
    }

    /// 官方文本「本次技能威力…翻倍」：+100% 走引擎 power_percent_delta 通道
    /// （与「滚雪球」同口径，实时结算与 preview 同源）。
    fn get_counter_success_power_percent_delta(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        self.bound_rules().param_f64(189, 1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn burn_of(state: &BattleState, side: usize) -> i32 {
        state.sides[side]
            .current_pet()
            .status_effects
            .iter()
            .find(|s| s.r#type == StatusType::Burn)
            .map(|s| s.stacks)
            .unwrap_or(0)
    }

    #[test]
    fn base_hit_applies_4_burn() {
        let effect = ZhiReBoDongSkillEffect;
        let mut state = create_test_battle_state();
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        effect.apply_after_damage(
            &mut ctx,
            0,
            1,
            &BattleSkillSpec::default(),
            &DamageResult::new(100, 80, 80, 1.0, 1, 100),
        );
        assert_eq!(burn_of(&state, 1), 4, "基础命中施加 4 层灼烧");
    }

    #[test]
    fn counter_success_doubles_granted_burn() {
        let effect = ZhiReBoDongSkillEffect;
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(
                &mut ctx,
                0,
                1,
                &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
            effect.apply_on_counter_success(
                &mut ctx,
                0,
                1,
                &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        assert_eq!(burn_of(&state, 1), 8, "应对成功：本技能赋予的 4 层灼烧翻倍为 8 层");
    }

    #[test]
    fn counter_success_doubles_power() {
        let effect = ZhiReBoDongSkillEffect;
        assert_eq!(
            effect.get_counter_success_power_percent_delta(
                &BattleState::default(),
                0,
                &BattleSkillSpec::default(),
            ),
            1.0,
            "应对成功威力 +100%（翻倍）"
        );
    }
}
