//! 身份锚点（勿以拼音文件名猜技能名）：官方名「滚雪球」，种子库 skill_uid=e5dfc68a80bb1829。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;
use crate::models::status_effect::StatusType;
/// 滚雪球 — 造成物伤，敌方获得 2 层冻结；应对状态：额外获得 2 层，本次技能威力翻倍。
///
/// 官方文本（种子库 `skills`）：「造成物伤，敌方获得2层冻结，应对状态：额外获得
/// 2层，本次技能威力翻倍。」（CORR-BATTLE-003 文本为唯一语义真源）
///
/// 钩子归属（2026-11-30 修正）：滚雪球是**攻击技能**（`category = physical`），
/// 引擎只在攻击路径派发 `apply_after_damage` / `apply_on_counter_success`；
/// 旧实现只写 `apply_status_effect`（仅状态/防御技能派发）⇒ 冻结从不生效
/// （2026-10-19 补的威力翻倍本身是有效的，但层数一直没落地）。
/// - 基础：`apply_after_damage` 施加 2 层冻结；
/// - 应对成功：`apply_on_counter_success` **额外** 2 层（合计 4 层，文本为「额外」）。
pub struct GunXueQiuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub GunXueQiuSkillEffect);
impl SkillEffect for GunXueQiuSkillEffect {
    crate::balance::bind_handler!();
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_status(defender_idx, StatusType::Freeze, ctx.battle_rules().param_i32(108, 2));
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_status(defender_idx, StatusType::Freeze, ctx.battle_rules().param_i32(109, 2));
    }

    /// 官方文本（种子库 description）：「应对状态：额外获得2层，本次技能威力翻倍。」
    /// 2026-10-19 实机修正：此前只实现冻结层数、未实现威力翻倍 ⇒ 引擎 preview 的
    /// `counter_damage` 与正常伤害相同，面板无法呈现「应对成功翻倍」。按引擎既有
    /// `CounterPowerPercentSkillEffect` 口径返回 **1.0 = +100%**（`calculate_skill_damage`
    /// 的 power_percent_delta 通道），实时结算与 WASM preview 同源生效（L1-018）。
    fn get_counter_success_power_percent_delta(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        self.bound_rules().param_f64(174, 1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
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
    fn base_hit_applies_2_freeze() {
        let effect = GunXueQiuSkillEffect;
        let mut state = create_test_battle_state();
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        effect.apply_after_damage(
            &mut ctx,
            0,
            1,
            &BattleSkillSpec::default(),
            &DamageResult::new(100, 80, 80, 1.0, 1, 100),
        );
        assert_eq!(freeze_of(&state, 1), 2, "基础命中施加 2 层冻结");
    }

    #[test]
    fn counter_success_adds_2_extra_freeze() {
        let effect = GunXueQiuSkillEffect;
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
        assert_eq!(freeze_of(&state, 1), 4, "应对成功额外 2 层（合计 4 层）");
    }

    #[test]
    fn counter_success_doubles_power() {
        let effect = GunXueQiuSkillEffect;
        let delta = effect.get_counter_success_power_percent_delta(
            &BattleState::default(),
            0,
            &BattleSkillSpec::default(),
        );
        assert_eq!(delta, 1.0, "滚雪球应对成功威力 +100%（翻倍）");
    }
}
