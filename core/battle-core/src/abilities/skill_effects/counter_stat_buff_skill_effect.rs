//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 3 个技能效果官方名：
//! - 官方名「崩拳」，种子库 skill_uid=212b20d7b03221f0。
//! - 官方名「裂石」，种子库 skill_uid=58ea37071089d338。
//! - 官方名「跌落」，种子库 skill_uid=4a300fdd3903141a。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 应对属性变化（G类）— 应对成功时给自己或敌方增减能力等级（每层 ±10%）。
///
/// Dart 语义（counter_post_effect_skill_effects.dart `CounterStatBuffSkillEffect`，
/// 参数化结构体覆盖 3 个注册）：
/// - 钩子：applyOnCounterSuccess（应对成功时触发，无条件）
/// - 效果：applyStatBuff(state, target 侧当前精灵, key, delta)
/// - 注册参数（对齐 Dart skill_effect_registry.dart）：
///   * 崩拳 = { target: 0(attacker), stat: "attack", delta: +10 }（自己物攻 +100%）
///   * 裂石 = { target: 1(defender), stat: "defense", delta: -8 }（敌方物防 -80%）
///   * 跌落 = { target: 0(attacker), stat: "attack", delta: +5 }（自己物攻 +50%）
///
/// 模型差异标注：Dart applyStatBuff 在 delta > 0 时会叠加"萌芽印记"额外层数
/// （sproutBonus，见 skill_effect_helpers.dart L37-41）；Rust
/// [EffectContext::apply_buff] 无萌芽印记加成通道，此处不对齐该附加项
/// （与既有 StatBuffAttackSkillEffect 同样处理）。
pub struct CounterStatBuffSkillEffect {
    pub target: i32, // 0=attacker, 1=defender
    pub stat: &'static str,
    pub delta: i32,
    /// 官方 cast_moment 6/7（出伤前）语义：true 时在伤害计算前生效（崩拳 +100% 物攻
    /// 须参与本次崩拳伤害）；false = 官方 cm11（出伤后，裂石/跌落）。
    pub pre_damage: bool,
    /// 非应对成功时的基础修正（官方 cm11 基础效果，如跌落「自己获得物攻-50%」）。
    /// 应对成功时「改为」delta（不再施加基础修正）。
    pub base_delta_when_not_counter: Option<i32>,
}
impl SkillEffect for CounterStatBuffSkillEffect {
    fn apply_on_counter_success_pre_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        if self.pre_damage {
            let target_idx = if self.target == 0 { attacker_idx } else { defender_idx };
            ctx.apply_buff(target_idx, self.stat, self.delta);
        }
    }

    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 基础效果（非应对成功）：官方 cm11；应对成功走「改为」语义，不叠加基础修正。
        if let Some(base_delta) = self.base_delta_when_not_counter {
            if !ctx.is_counter_success_side(attacker_idx) {
                let target_idx = if self.target == 0 { attacker_idx } else { defender_idx };
                ctx.apply_buff(target_idx, self.stat, base_delta);
            }
        }
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        if !self.pre_damage {
            let target_idx = if self.target == 0 { attacker_idx } else { defender_idx };
            ctx.apply_buff(target_idx, self.stat, self.delta);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::buff::BuffPolarity;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    /// 统计指定 side 当前精灵某极性 buff 的总层数。
    fn stacks_of_polarity(
        state: &crate::models::battle_state::BattleState,
        side: usize,
        polarity: BuffPolarity,
    ) -> i32 {
        state.sides[side]
            .current_pet()
            .buffs
            .values()
            .filter(|e| e.polarity == polarity)
            .map(|e| e.stacks)
            .sum()
    }

    #[test]
    fn beng_quan_self_attack_up_on_counter_success() {
        // 对齐注册表：崩拳 = { target: 0, stat: "attack", delta: 10 }
        let effect = CounterStatBuffSkillEffect {
            target: 0,
            stat: "attack",
            delta: 10,
            pre_damage: true,
            base_delta_when_not_counter: None,
        };
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success_pre_damage(&mut ctx, 0, 1, &BattleSkillSpec::default());
        }
        assert_eq!(stacks_of_polarity(&state, 0, BuffPolarity::Positive), 10);
        // 负例：敌方不受影响
        assert_eq!(stacks_of_polarity(&state, 1, BuffPolarity::Positive), 0);
        assert_eq!(stacks_of_polarity(&state, 1, BuffPolarity::Negative), 0);
    }

    #[test]
    fn lie_shi_enemy_defense_down_on_counter_success() {
        // 对齐注册表：裂石 = { target: 1, stat: "defense", delta: -8 }
        let effect = CounterStatBuffSkillEffect {
            target: 1,
            stat: "defense",
            delta: -8,
            pre_damage: false,
            base_delta_when_not_counter: None,
        };
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(stacks_of_polarity(&state, 1, BuffPolarity::Negative), -8);
        // 负例：自己不受影响
        assert_eq!(stacks_of_polarity(&state, 0, BuffPolarity::Negative), 0);
        assert_eq!(stacks_of_polarity(&state, 0, BuffPolarity::Positive), 0);
    }

    #[test]
    fn die_luo_self_attack_up_5_on_counter_success_and_down_5_on_base() {
        // 对齐注册表：跌落 = { target: 0, stat: "attack", delta: +5, base_delta_when_not_counter: Some(-5) }
        // 官方文本：自己获得物攻-50%，应对状态：改为获得物攻+50%。
        let effect = CounterStatBuffSkillEffect {
            target: 0,
            stat: "attack",
            delta: 5,
            pre_damage: false,
            base_delta_when_not_counter: Some(-5),
        };
        // 应对成功：apply_after_damage 不施加基础 -5（「改为」语义），应对钩子施加 +5。
        let mut state = create_test_battle_state();
        state.phase_context.counter_success_side = Some(0);
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
            effect.apply_on_counter_success(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(stacks_of_polarity(&state, 0, BuffPolarity::Positive), 5);
        assert_eq!(stacks_of_polarity(&state, 0, BuffPolarity::Negative), 0);

        // 非应对成功：只施加基础 -5。
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(&mut ctx, 0, 1, &BattleSkillSpec::default(), &DamageResult::new(100, 80, 80, 1.0, 1, 100));
        }
        assert_eq!(stacks_of_polarity(&state, 0, BuffPolarity::Negative), -5);
        assert_eq!(stacks_of_polarity(&state, 0, BuffPolarity::Positive), 0);
    }
}
