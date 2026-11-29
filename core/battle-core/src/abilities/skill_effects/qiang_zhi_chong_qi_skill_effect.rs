//! 身份锚点（勿以拼音文件名猜技能名）：官方名「强制重启」，种子库 skill_uid=92eb6cee58e33415。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 强制重启（J类特殊）— **应对状态：回合结束时使敌方精灵返场**。
///
/// 官方文本（种子库 `skills.description`，唯一语义真源）：
/// 「造成魔伤，应对状态：回合结束时使敌方精灵返场。」
///
/// **语义边界（用户 2026-09-25 裁定,勿扩展）**：「**返场 = 脱离再上场**（往返）」；
/// 单程脱离（如「恶意逃离」的 `set_switch_out` 强制换人）**不属返场,不在本技能
/// 覆盖范围**——故本实现只认 `is_off_field`（踏雷/集中家族的往返机制）。
///
/// 实现（2026-09-25，DBT-ENGINE-012 收敛；原为占位日志「返场效果待实现」，
/// 由 T2′ 左右互搏审查批次实弹捕获后修复）：
/// 应对成功时经 [`EffectContext::force_return_enemy`] 清除**敌方**当前精灵的
/// 脱离状态（`is_off_field` / `pending_return_this_turn`）。
///
/// 时序等价性说明：脱离（如集中/踏雷的自侧返场经 `mark_detached_switch_out_return`）
/// 是回合内瞬态，其「返场」本身发生在回合末；在应对成功时刻取消敌方脱离
/// ⇒ 回合结束时该精灵即在场上，与文本「回合结束时使敌方精灵返场」一致。
/// 敌方未处于脱离状态时无事发生（文本前提不成立，不写噪声日志）。
pub struct QiangZhiChongQiSkillEffect;
impl SkillEffect for QiangZhiChongQiSkillEffect {
    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        if ctx.force_return_enemy(attacker_idx) {
            ctx.add_log("    [强制重启] 应对成功：敌方精灵被强制返场".to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    /// 阳性：敌方处于脱离状态 → 被强制返场（标记清除 + 日志留痕）。
    #[test]
    fn forces_off_field_enemy_back() {
        let effect = QiangZhiChongQiSkillEffect;
        let mut state = create_test_battle_state();
        state.sides[1].current_pet_mut().is_off_field = true;
        state.sides[1].current_pet_mut().pending_return_this_turn = true;
        let log_len_before = state.log.len();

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
        assert!(!state.sides[1].current_pet().is_off_field, "敌方应被强制返场");
        assert!(!state.sides[1].current_pet().pending_return_this_turn);
        assert_eq!(state.log.len(), log_len_before + 1, "返场应留日志");
        // 己方不受影响
        assert!(!state.sides[0].current_pet().is_off_field);
    }

    /// 阴性：敌方未脱离 → 无事发生（文本前提不成立，不写噪声日志）。
    #[test]
    fn noop_when_enemy_on_field() {
        let effect = QiangZhiChongQiSkillEffect;
        let mut state = create_test_battle_state();
        let log_len_before = state.log.len();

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
        assert_eq!(state.log.len(), log_len_before, "未触发不应写日志");
        assert!(!state.sides[0].current_pet().pending_switch_out);
        assert!(!state.sides[1].current_pet().pending_switch_out);
    }
}
