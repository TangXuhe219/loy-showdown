use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;
use crate::models::skill_choice::SkillChoice;
use super::rule_capability::RuleCapability;

/// 技能效果触发接口。
///
/// 所有方法默认空实现，子类按需覆写。
pub trait SkillEffect: Send + Sync {
    /// Called when installing or replacing a battle-specific rule set.
    fn bind_parameters(&mut self, _rules: &std::sync::Arc<crate::balance::BattleRules>) {}

    /// 出手时按全部可用能量支付。
    fn spends_all_energy(&self) -> bool { false }

    /// 动态费用技能可按本次实际支付值计算威力。
    fn fixed_bonus_after_payment(&self, state: &BattleState, side: usize,
        skill: &BattleSkillSpec, _paid: i32) -> i32 {
        self.get_conditional_fixed_power_bonus(state, side, skill)
    }

    /// 该技能的规则能力描述（配置/对局分析消费；默认无）。
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        Vec::new()
    }

    /// 状态/防御技能释放时的效果。
    fn apply_status_effect(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
    }

    /// 攻击技能造成伤害后的附加效果。
    fn apply_after_damage(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
    }

    /// 技能吸血率。
    fn lifesteal_rate(&self) -> f64 {
        0.0
    }

    // ── 应对状态效果 ──

    /// 应对成功时的威力百分比修正。
    fn get_counter_success_power_percent_delta(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        0.0
    }

    /// 应对成功时的固定威力加成。
    fn get_counter_success_fixed_power_bonus(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        0
    }

    /// 应对成功时的连击次数覆写。
    fn get_counter_success_hit_count(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
        original_hit_count: i32,
    ) -> i32 {
        original_hit_count
    }

    /// 应对成功时、**本次出伤前**生效的即时效果（官方 `skill_result.cast_moment`
    /// 6/7：OnBeforeSkill / OnBeforeAttack 档）。
    ///
    /// 典型：崩拳「应对状态：自己获得物攻+100%」——协议实测 buff 事件先于伤害事件，
    /// +100% 物攻必须参与本次崩拳伤害计算。与 [`Self::apply_on_counter_success`]
    /// （官方 cm11 OnAfterAttack 出伤后档，如裂石/跌落）严格分档，禁止混用。
    fn apply_on_counter_success_pre_damage(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
    }

    /// 应对成功后的后置效果（官方 cm11 及之后档）。
    fn apply_on_counter_success(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
    }

    /// 状态/防御技能行动尾部刷新动态持续效果。
    ///
    /// 调用时机：`on_self_skill_used` 特性广播与骰子「行动后」效果之后、对手伤害结算之前。
    /// 对应官方 cast_moment 6 类动态 buff（如不可接触的 order-40：按实时中毒层数
    /// [状态+毒印] 重算减伤——深层侵蚀「使用技能后」附毒后须重算，协议实测 8→10 层）。
    fn refresh_after_status_skill_used(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _counter_success: bool,
    ) {
    }

    /// 应对成功时是否额外打断被应对技能。
    fn counter_success_interrupts(&self) -> bool {
        false
    }

    /// 本技能是否**允许在蓄力状态下使用**（技能级例外）。
    ///
    /// 官方文本用例：「龙血」——本技能可以在蓄力状态下使用。
    /// 引擎在技能阶段强制锁定蓄力技能时，除特性级例外
    /// （`AbilityHooks::can_use_any_skill_while_charging`，如嫉妒/游弋）外，
    /// 还会查询本钩子：为 true 时允许执行该技能并清空蓄力状态。
    fn can_be_used_while_charging(&self) -> bool {
        false
    }

    /// 应对成功时是否无视敌方系别抵抗。
    fn counter_success_ignores_resistance(&self) -> bool {
        false
    }

    // ── 被动监听钩子 ──

    /// 自己使用任意技能后触发。
    fn on_after_skill_used(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _own_skill: &BattleSkillSpec,
        _used_skill: &BattleSkillSpec,
    ) {
    }

    /// 自己受到伤害后触发。
    fn on_after_taken_damage(
        &self,
        _ctx: &mut dyn EffectContext,
        _defender_idx: usize,
        _own_skill: &BattleSkillSpec,
        _attacker_idx: usize,
        _used_skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
    }

    /// 己方任意应对成功后触发。
    fn on_any_counter_success(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _own_skill: &BattleSkillSpec,
        _counter_skill: &BattleSkillSpec,
        _countered_side: usize,
    ) {
    }

    /// 入场时触发。
    fn on_initial_entry(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _own_skill: &BattleSkillSpec,
        _entry_turn: i32,
    ) {
    }

    /// 精灵下场时触发。
    fn on_switch_out(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _own_skill: &BattleSkillSpec,
    ) {
    }

    /// 回合结束时触发。
    fn on_turn_end(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _own_skill: &BattleSkillSpec,
        _turn: i32,
    ) {
    }

    /// 回合开始时触发。
    fn on_turn_start(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _own_skill: &BattleSkillSpec,
        _turn: i32,
    ) {
    }

    // ── 条件威力修正 ──

    /// 本次使用时的威力百分比修正。
    fn get_conditional_power_percent_delta(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        0.0
    }

    /// 本次使用时的固定威力加成。
    fn get_conditional_fixed_power_bonus(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        0
    }

    /// 本次使用时是否无视敌方系别抵抗。
    ///
    /// `state`/`attacker_idx` 供条件判定（草虫冲击：本回合对手换人过）。
    /// 实现必须从 state 推导条件，禁止进程级全局标记（多线程自对弈下
    /// 全局 AtomicBool 存在跨线程竞窗，审计 P1-确定性）。
    fn conditional_ignores_resistance(&self, _state: &BattleState, _attacker_idx: usize) -> bool {
        false
    }

    // ── 条件连击数修正 ──

    /// 本次使用时的连击数增量。
    fn get_conditional_hit_count_delta(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        0
    }

    // ── 条件能耗修正 ──

    /// 本次使用时的能耗变化（负为减免，正为增加）。
    fn get_conditional_cost_delta(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        0
    }

    // ── 条件优先度修正 ──

    /// 本次使用时的先手修正（正为先手增益，负为先手减损）。
    fn get_conditional_priority_delta(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        0
    }

    // ── 位置锁定钩子 ──

    /// 该技能是否使敌方返场（远程访问；探针据此给「近似晒太阳」当量，
    /// 2026-10-25 用户口径）。
    fn forces_enemy_return(&self) -> bool {
        false
    }

    /// 查询该技能是否锁定当前位置。
    fn is_position_locked(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> bool {
        false
    }

    // ── 动态系别钩子 ──

    /// 本次使用时的动态系别。
    fn get_conditional_type(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Option<String> {
        None
    }

    // ── 传动位置变化钩子 ──

    /// 传动阶段后，本方位置发生变化的技能 ID 集合传入时触发。
    fn on_transmission_changed(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _own_skill: &BattleSkillSpec,
        _changed_skill_ids: &std::collections::HashSet<String>,
    ) {
    }

    // ── 迸发效果钩子 ──

    /// 迸发时的本次固定威力加成。
    fn get_burst_fixed_power_bonus(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        0
    }

    /// 迸发时的本次能耗变化。
    fn get_burst_cost_delta(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        0
    }

    /// 迸发时的持久化/聚合效果。
    fn apply_burst_effect(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
    }

    /// 将本技能的迸发效果复制到目标攻击技能上。
    ///
    /// [PENDING·DBT-ENGINE-008] 预留通道：当前无覆写者（踏雷"迸发复制"落地时启用，
    /// 见数据债台账 DBT-ENGINE-006 ④h），引擎亦未消费——先于消费端实现前覆写无效。
    fn apply_burst_effect_to_target(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _target_skill: &BattleSkillSpec,
    ) {
    }

    /// 迸发触发后是否需要本回合额外释放一次本技能。
    fn triggers_extra_burst_execution(&self) -> bool {
        false
    }

    // ── 击败触发钩子 ──

    /// 击败防守方时触发。
    fn apply_on_defeat_enemy(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
    }

    // ── 能量不足钩子 ──

    /// 能量不足回调：返回 true 表示已用其他代价（如 HP）替代缺口能量。
    ///
    /// 引擎在能量检查（pet.energy < effective_cost）时调用；返回 true 后
    /// 引擎将 effective_cost 调整为当前能量继续释放，并检查阵亡（HP 支付
    /// 致濒死则跳过技能）。仅扣 HP / 其他资源，不得修改能量。
    fn on_energy_shortfall(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _effective_cost: i32,
        _shortfall: i32,
    ) -> bool {
        false
    }

    // ── 额外释放钩子 ──

    /// 主技能释放后需要额外释放的其他技能索引列表。
    fn get_extra_skill_releases(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Vec<i32> {
        vec![]
    }

    /// 本次使用后需要额外释放本技能的次数。
    fn get_extra_use_count(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        0
    }

    // ── 选择系统钩子 ──

    /// 是否为选择技能。
    fn is_choice_skill(&self) -> bool {
        false
    }

    /// 选择技能的可选项列表。
    ///
    /// [PENDING·DBT-ENGINE-008] 预留通道：当前无覆写者；明暗分支的可选性由
    /// `is_choice_skill`（固定 明/暗 两项）承载，仅当未来出现"非明暗二选"的
    /// 技能时才需要覆写本钩子并补引擎枚举调用点。
    fn get_skill_choices(&self) -> Vec<SkillChoice> {
        vec![SkillChoice::Light, SkillChoice::Dark]
    }

    /// 选择技能的明/暗效果描述。
    fn get_choice_description(&self, _choice: SkillChoice) -> Option<String> {
        None
    }

    /// 选择技能的状态/防御技能释放效果（带 choice）。
    fn apply_status_effect_with_choice(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _choice: SkillChoice,
    ) {
    }

    /// 选择技能的攻击后附加效果（带 choice）。
    fn apply_after_damage_with_choice(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
        _choice: SkillChoice,
    ) {
    }

    /// 选择技能的应对成功后置效果（带 choice）。
    fn apply_on_counter_success_with_choice(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
        _choice: SkillChoice,
    ) {
    }

    /// 选择技能的应对成功时是否打断（带 choice）。
    fn counter_success_interrupts_for_choice(&self, _choice: SkillChoice) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::BattleState;
    
    use crate::models::skill_choice::SkillChoice;

    /// 测试用空技能效果（所有方法默认空实现）。
    struct TestSkillEffect;
    impl SkillEffect for TestSkillEffect {}

    /// 测试用覆写技能效果。
    struct TestOverrideSkillEffect;
    impl SkillEffect for TestOverrideSkillEffect {
        fn lifesteal_rate(&self) -> f64 { 0.5 }
        fn get_counter_success_power_percent_delta(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> f64 { 2.0 }
        fn get_counter_success_fixed_power_bonus(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> i32 { 120 }
        fn get_counter_success_hit_count(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec, _original_hit_count: i32) -> i32 { 6 }
        fn counter_success_interrupts(&self) -> bool { true }
        fn counter_success_ignores_resistance(&self) -> bool { true }
        fn get_conditional_power_percent_delta(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> f64 { 0.5 }
        fn get_conditional_fixed_power_bonus(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> i32 { 60 }
        fn conditional_ignores_resistance(&self, _state: &BattleState, _attacker_idx: usize) -> bool { true }
        fn get_conditional_hit_count_delta(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec, _current_hit_count: i32) -> i32 { 3 }
        fn get_conditional_cost_delta(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> i32 { -2 }
        fn get_conditional_priority_delta(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> i32 { 1 }
        fn is_position_locked(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> bool { true }
        fn get_conditional_type(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> Option<String> { Some("ice".to_string()) }
        fn get_burst_fixed_power_bonus(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> i32 { 30 }
        fn get_burst_cost_delta(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> i32 { -1 }
        fn triggers_extra_burst_execution(&self) -> bool { true }
        fn on_energy_shortfall(&self, _ctx: &mut dyn EffectContext, _attacker_idx: usize, _skill: &BattleSkillSpec, _effective_cost: i32, _shortfall: i32) -> bool { true }
        fn get_extra_skill_releases(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> Vec<i32> { vec![1, 2] }
        fn get_extra_use_count(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> i32 { 3 }
        fn is_choice_skill(&self) -> bool { true }
        fn get_choice_description(&self, _choice: SkillChoice) -> Option<String> {
            match _choice {
                SkillChoice::Light => Some("明分支效果".to_string()),
                SkillChoice::Dark => Some("暗分支效果".to_string()),
            }
        }
        fn counter_success_interrupts_for_choice(&self, _choice: SkillChoice) -> bool {
            _choice == SkillChoice::Dark
        }
    }

    #[test]
    fn test_skill_effect_defaults() {
        let e = TestSkillEffect;
        assert_eq!(e.lifesteal_rate(), 0.0);
        assert_eq!(e.get_counter_success_power_percent_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.0);
        assert_eq!(e.get_counter_success_fixed_power_bonus(&BattleState::default(), 0, &BattleSkillSpec::default()), 0);
        assert_eq!(e.get_counter_success_hit_count(&BattleState::default(), 0, &BattleSkillSpec::default(), 3), 3);
        assert!(!e.counter_success_interrupts());
        assert!(!e.counter_success_ignores_resistance());
        assert_eq!(e.get_conditional_power_percent_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.0);
        assert_eq!(e.get_conditional_fixed_power_bonus(&BattleState::default(), 0, &BattleSkillSpec::default()), 0);
        assert!(!e.conditional_ignores_resistance(&BattleState::default(), 0));
        assert_eq!(e.get_conditional_hit_count_delta(&BattleState::default(), 0, &BattleSkillSpec::default(), 2), 0);
        assert_eq!(e.get_conditional_cost_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 0);
        assert_eq!(e.get_conditional_priority_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 0);
        assert!(!e.is_position_locked(&BattleState::default(), 0, &BattleSkillSpec::default()));
        assert!(e.get_conditional_type(&BattleState::default(), 0, &BattleSkillSpec::default()).is_none());
        assert_eq!(e.get_burst_fixed_power_bonus(&BattleState::default(), 0, &BattleSkillSpec::default()), 0);
        assert_eq!(e.get_burst_cost_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 0);
        assert!(!e.triggers_extra_burst_execution());
        assert!(!e.on_energy_shortfall(&mut EngineContext::new(&mut BattleState::default(), 0, 1), 0, &BattleSkillSpec::default(), 5, 2));
        assert!(e.get_extra_skill_releases(&BattleState::default(), 0, &BattleSkillSpec::default()).is_empty());
        assert_eq!(e.get_extra_use_count(&BattleState::default(), 0, &BattleSkillSpec::default()), 0);
        assert!(!e.is_choice_skill());
        assert_eq!(e.get_skill_choices(), vec![SkillChoice::Light, SkillChoice::Dark]);
        assert!(e.get_choice_description(SkillChoice::Light).is_none());
        assert!(!e.counter_success_interrupts_for_choice(SkillChoice::Light));
    }

    #[test]
    fn test_skill_effect_overrides() {
        let e = TestOverrideSkillEffect;
        assert_eq!(e.lifesteal_rate(), 0.5);
        assert_eq!(e.get_counter_success_power_percent_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 2.0);
        assert_eq!(e.get_counter_success_fixed_power_bonus(&BattleState::default(), 0, &BattleSkillSpec::default()), 120);
        assert_eq!(e.get_counter_success_hit_count(&BattleState::default(), 0, &BattleSkillSpec::default(), 3), 6);
        assert!(e.counter_success_interrupts());
        assert!(e.counter_success_ignores_resistance());
        assert_eq!(e.get_conditional_power_percent_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.5);
        assert_eq!(e.get_conditional_fixed_power_bonus(&BattleState::default(), 0, &BattleSkillSpec::default()), 60);
        assert!(e.conditional_ignores_resistance(&BattleState::default(), 0));
        assert_eq!(e.get_conditional_hit_count_delta(&BattleState::default(), 0, &BattleSkillSpec::default(), 2), 3);
        assert_eq!(e.get_conditional_cost_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), -2);
        assert_eq!(e.get_conditional_priority_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 1);
        assert!(e.is_position_locked(&BattleState::default(), 0, &BattleSkillSpec::default()));
        assert_eq!(e.get_conditional_type(&BattleState::default(), 0, &BattleSkillSpec::default()), Some("ice".to_string()));
        assert_eq!(e.get_burst_fixed_power_bonus(&BattleState::default(), 0, &BattleSkillSpec::default()), 30);
        assert_eq!(e.get_burst_cost_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), -1);
        assert!(e.triggers_extra_burst_execution());
        assert!(e.on_energy_shortfall(&mut EngineContext::new(&mut BattleState::default(), 0, 1), 0, &BattleSkillSpec::default(), 5, 2));
        assert_eq!(e.get_extra_skill_releases(&BattleState::default(), 0, &BattleSkillSpec::default()), vec![1, 2]);
        assert_eq!(e.get_extra_use_count(&BattleState::default(), 0, &BattleSkillSpec::default()), 3);
        assert!(e.is_choice_skill());
        assert_eq!(e.get_choice_description(SkillChoice::Light), Some("明分支效果".to_string()));
        assert_eq!(e.get_choice_description(SkillChoice::Dark), Some("暗分支效果".to_string()));
        assert!(!e.counter_success_interrupts_for_choice(SkillChoice::Light));
        assert!(e.counter_success_interrupts_for_choice(SkillChoice::Dark));
    }
}
