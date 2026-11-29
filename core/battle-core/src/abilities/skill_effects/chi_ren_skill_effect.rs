//! 身份锚点（勿以拼音文件名猜技能名）：官方名「翅刃」，种子库 skill_uid=181508cf4e16fb4f。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
use crate::models::team_mark::MarkType;

/// 全部印记类型（翅刃偷取/驱散遍历用；对齐 Dart candidateTypes 收集策略——
/// Dart 收集防守方 pos/neg/extra 中实际存在的类型，此处按全类型枚举逐个
/// 检查层数 > 0，语义等价）。
const ALL_MARK_TYPES: [MarkType; 15] = [
    MarkType::Wet,
    MarkType::Dragon,
    MarkType::Charge,
    MarkType::Wind,
    MarkType::Electric,
    MarkType::Photo,
    MarkType::Attack,
    MarkType::Sprout,
    MarkType::Spirit,
    MarkType::Slow,
    MarkType::Meteor,
    MarkType::Poison,
    MarkType::Thorn,
    MarkType::ElectricInduction,
    MarkType::DarkSurge,
];

/// 翅刃（I类印记操作）— 造成物伤后驱散敌方所有印记；应对成功时改为偷取到己方。
///
/// Dart 语义（counter_post_effect_skill_effects.dart `ChiRenSkillEffect`）：
/// - applyAfterDamage：非应对成功时驱散敌方所有印记（正面+负面，主印记+共存印记，
///   即全部层数清零）。应对成功时跳过驱散，由 applyOnCounterSuccess 接管"偷取"
///   （应对状态把"驱散（销毁）"改为"偷取（转移）"）。
///   * Dart 判定：state.phaseContext.counterSuccessSide == attackerIdx；
///   * Rust 等价判定：ctx.get_countered_skill_spec(attacker_idx).is_some()
///     （引擎在应对判定时按应对方索引填充 countered_skill_specs，
///     技能阶段末清空；阶段内与 counter_success_side 同生命周期）。
/// - applyOnCounterSuccess：应对成功时偷取敌方所有印记全部层数到己方：
///   * 先 reduceMark（敌方全部层数扣减）再 addMark（己方施加，走集中化入口，
///     自动兼容吟游之弦共存逻辑；先减后加避免敌方刚减少的印记被加回）
///   * 敌方无任何印记时不操作
pub struct ChiRenSkillEffect;
impl SkillEffect for ChiRenSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 应对成功时跳过驱散，由 apply_on_counter_success 接管偷取逻辑
        if ctx.get_countered_skill_spec(attacker_idx).is_some() {
            return;
        }
        let mark_stacks = ctx.clear_all_marks(defender_idx);
        if mark_stacks == 0 {
            ctx.add_log(format!("    [{}] 敌方无印记可驱散", skill.name));
            return;
        }
        ctx.add_log(format!("    [{}] 驱散敌方所有印记（{mark_stacks} 层）", skill.name));
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 逐类型偷取全部层数：先敌方 reduceMark 再己方 addMark（对齐 Dart 顺序）
        let mut stolen: Vec<String> = Vec::new();
        for mark_type in ALL_MARK_TYPES {
            let stacks = ctx.get_mark_stacks(defender_idx, mark_type);
            if stacks <= 0 {
                continue;
            }
            ctx.reduce_mark(defender_idx, mark_type, stacks);
            ctx.add_mark(attacker_idx, mark_type, stacks);
            stolen.push(format!("{stacks} 层{mark_type:?}"));
        }
        if stolen.is_empty() {
            ctx.add_log("    [应对·翅刃] 敌方无印记可偷取".to_string());
            return;
        }
        ctx.add_log(format!("    [应对·翅刃] 偷取敌方印记：{}", stolen.join("、")));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn add_marks(state: &mut crate::models::battle_state::BattleState, side: usize) {
        state.sides[side].add_mark(MarkType::Meteor, 2);
        state.sides[side].add_mark(MarkType::Wet, 3);
    }

    fn total_marks(state: &crate::models::battle_state::BattleState, side: usize) -> i32 {
        ALL_MARK_TYPES
            .iter()
            .map(|t| state.sides[side].stacks_of(*t))
            .sum()
    }

    #[test]
    fn normal_use_dispels_all_enemy_marks() {
        let effect = ChiRenSkillEffect;
        let mut state = create_test_battle_state();
        add_marks(&mut state, 1); // 敌方：星陨 2 + 湿润 3
        assert_eq!(total_marks(&state, 1), 5);

        // 非应对使用（countered_skill_specs 为空）→ 驱散敌方全部印记
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(total_marks(&state, 1), 0);
        // 负例：己方印记不受影响
        assert_eq!(total_marks(&state, 0), 0);
    }

    #[test]
    fn counter_success_skips_dispel_and_steals_marks() {
        let effect = ChiRenSkillEffect;
        let mut state = create_test_battle_state();
        add_marks(&mut state, 1);
        // 标记本回合攻击方（side 0）应对成功 → apply_after_damage 跳过驱散
        state
            .phase_context
            .countered_skill_specs
            .insert(0, BattleSkillSpec::default());

        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        // 驱散被跳过：敌方印记仍在
        assert_eq!(total_marks(&state, 1), 5);

        // 应对成功（6.6）：偷取全部印记到己方（先减后加）
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(state.sides[0].stacks_of(MarkType::Meteor), 2);
        assert_eq!(state.sides[0].stacks_of(MarkType::Wet), 3);
        assert_eq!(total_marks(&state, 1), 0);
    }

    #[test]
    fn counter_steal_without_marks_is_no_op() {
        let effect = ChiRenSkillEffect;
        // 负例：敌方无印记时应对偷取不操作
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(total_marks(&state, 0), 0);
        assert_eq!(total_marks(&state, 1), 0);
    }
}
