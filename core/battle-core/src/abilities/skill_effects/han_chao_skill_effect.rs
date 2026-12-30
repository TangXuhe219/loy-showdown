//! 身份锚点（勿以拼音文件名猜技能名）：官方名「寒潮」，种子库 skill_uid=0f635b42fd46694e。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
use crate::models::status_effect::StatusType;
/// 寒潮 — 造成魔伤，敌方获得 1 层冻结；应对状态：额外获得 4 层冻结。
///
/// 官方文本（种子库 `skills`）：「造成魔伤，敌方获得1层冻结，应对状态：额外获得
/// 4层冻结，巧变：冻结相关技能。」（CORR-BATTLE-003 文本为唯一语义真源）
///
/// 钩子归属（2026-11-30 修正）：寒潮是**攻击技能**（`category = magical`），
/// 引擎只在攻击路径派发 `apply_after_damage` / `apply_on_counter_success`；
/// 旧实现只写 `apply_status_effect`（仅状态/防御技能派发）⇒ 冻结从不生效。
/// - 基础：`apply_after_damage` 施加 1 层冻结；
/// - 应对成功：`apply_on_counter_success` **额外** 4 层（合计 5 层，文本为「额外」非「改为」）。
pub struct HanChaoSkillEffect;
impl SkillEffect for HanChaoSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_status(defender_idx, StatusType::Freeze, ctx.battle_rules().param_i32(114, 1));
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_status(defender_idx, StatusType::Freeze, ctx.battle_rules().param_i32(115, 4));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_state::BattleState;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn freeze_of(state: &BattleState, side: usize) -> i32 {
        state.sides[side]
            .current_pet()
            .status_effects
            .iter()
            .find(|s| s.r#type == StatusType::Freeze)
            .map(|s| s.stacks)
            .unwrap_or(0)
    }

    #[test]
    fn base_hit_applies_1_freeze() {
        let effect = HanChaoSkillEffect;
        let mut state = create_test_battle_state();
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        effect.apply_after_damage(
            &mut ctx,
            0,
            1,
            &BattleSkillSpec::default(),
            &DamageResult::new(100, 80, 80, 1.0, 1, 100),
        );
        assert_eq!(freeze_of(&state, 1), 1, "基础命中施加 1 层冻结");
    }

    #[test]
    fn counter_success_adds_4_extra_freeze() {
        let effect = HanChaoSkillEffect;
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
        assert_eq!(freeze_of(&state, 1), 5, "应对成功额外 4 层（合计 5 层）");
    }
}
