//! 身份锚点（勿以拼音文件名猜技能名）：官方名「毒囊」，种子库 skill_uid=84ec62ab8d8ab9dc。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
use crate::models::status_effect::StatusType;
/// 毒囊 — 造成物伤，敌方获得 2 层中毒；应对状态：改为获得 6 层。
///
/// 官方文本（种子库 `skills` 7120090）为唯一语义真源（CORR-BATTLE-003）：
/// 「造成物伤，敌方获得2层中毒，应对状态：改为获得6层。」
///
/// 钩子归属（2026-11-30 修正）：
/// - 毒囊是**攻击技能**（`category = physical`），引擎只在攻击路径派发
///   `apply_after_damage` / `apply_on_counter_success`；`apply_status_effect`
///   仅对状态 / 防御技能派发（`skill_phase_resolver.rs` 状态/防御分支）。
///   旧实现只写了 `apply_status_effect` ⇒ 两个钩子都不命中 ⇒ 毒囊**从不施加中毒**
///   （已复现：基础命中 0 层、应对成功 0 层），连带特性「蚀刻」拿不到中毒印记。
/// - 应对成功：文本是「**改为** 6 层」（非额外），故按「翅刃」同款改写模式——
///   `apply_after_damage` 用 `get_countered_skill_spec` 判定应对成功后跳过基础 2 层，
///   由 `apply_on_counter_success` 单次施加 6 层（避免 2+6=8）。
pub struct DuNangSkillEffect;
impl SkillEffect for DuNangSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 应对成功时「改为 6 层」，由 apply_on_counter_success 接管，此处跳过基础 2 层。
        if ctx.get_countered_skill_spec(attacker_idx).is_some() {
            return;
        }
        ctx.add_status(defender_idx, StatusType::Poison, ctx.battle_rules().param_i32(67, 2));
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_status(defender_idx, StatusType::Poison, ctx.battle_rules().param_i32(68, 6));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_state::BattleState;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn poison_of(state: &BattleState, side: usize) -> i32 {
        state.sides[side]
            .current_pet()
            .status_effects
            .iter()
            .find(|s| s.r#type == StatusType::Poison)
            .map(|s| s.stacks)
            .unwrap_or(0)
    }

    #[test]
    fn base_hit_applies_2_poison() {
        let effect = DuNangSkillEffect;
        let mut state = create_test_battle_state();
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        effect.apply_after_damage(
            &mut ctx,
            0,
            1,
            &BattleSkillSpec::default(),
            &DamageResult::new(100, 80, 80, 1.0, 1, 100),
        );
        assert_eq!(poison_of(&state, 1), 2, "基础命中施加 2 层中毒");
    }

    #[test]
    fn counter_success_applies_6_poison_once() {
        let effect = DuNangSkillEffect;
        let mut state = create_test_battle_state();
        // 引擎应对判定时会填充 countered_skill_specs（应对方索引）。
        state.phase_context.countered_skill_specs.insert(
            0,
            BattleSkillSpec { name: "聚能".into(), category: "status".into(), ..Default::default() },
        );
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(
                &mut ctx,
                0,
                1,
                &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        assert_eq!(poison_of(&state, 1), 0, "应对成功时基础 2 层被跳过（改为语义）");
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(
                &mut ctx,
                0,
                1,
                &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        assert_eq!(poison_of(&state, 1), 6, "应对成功改为 6 层（不叠加基础 2 层）");
    }
}
