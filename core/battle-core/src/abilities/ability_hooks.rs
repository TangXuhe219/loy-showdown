use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;
use crate::models::pet_battle_state::PetBattleState;
use crate::models::qiao_bian_scope::QiaoBianScope;
use crate::models::skill_choice::SkillChoice;
use crate::models::status_effect::StatusType;

use super::r#trait::EntryType;

/// 迅捷触发结果。
pub struct SwiftResult {
    /// 要执行的迅捷技能在精灵技能列表中的索引。
    pub skill_index: i32,
}

/// 反击配置。
pub struct CounterAttack {
    /// 反击威力（作为 basePower 参与伤害公式）。
    pub power: i32,
    /// 反击属性（ElementType.name，'none' 表示无属性）。
    pub r#type: String,
    /// 物攻 / 魔攻。
    pub category: String,
    /// 是否每段连击独立触发。
    pub repeat_per_hit: bool,
}

impl CounterAttack {
    /// 无属性标识。
    pub const TYPELESS_TYPE: &'static str = "none";
}

/// 伤害来源标识。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DamageSource {
    /// 主技能伤害。
    MainSkill,
    /// 反击伤害。
    CounterAttack,
    /// 星陨印记引爆。
    StarfallExplosion,
    /// 状态 tick。
    StatusTick,
}

/// 特性触发 hook 接口。
///
/// 所有方法默认空实现，子类按需覆写。
pub trait AbilityHooks: Send + Sync {
    /// Called once when attaching the hook to a versioned battle.
    fn bind_battle_rules(&mut self, _rules: std::sync::Arc<crate::balance::BattleRules>) {}

    /// 回合开始特性（2.2）。
    fn on_turn_start(&self, _state: &mut BattleState, _side_idx: usize) {}

    /// 自定义旧钩子保持原行为。需要参数的实现应使用当前引擎传入的规则。
    fn on_turn_start_with_rules(
        &self, state: &mut BattleState, side_idx: usize, _rules: &crate::balance::BattleRules,
    ) {
        self.on_turn_start(state, side_idx);
    }

    /// 入场效果特性（2.3）。
    fn on_switch_in(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
    }

    /// 换出特性（2.3）。
    fn on_switch_out(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        _old_pet_idx: usize,
        _new_pet_idx: usize,
    ) {
    }

    /// 对手换出时触发。
    fn on_opponent_switch_out(
        &self,
        _state: &mut BattleState,
        _opponent_side_idx: usize,
        _old_pet_idx: usize,
        _new_pet_idx: usize,
    ) {
    }

    /// 对手换出后、状态清除后触发。
    fn on_opponent_switch_out_after_clear(
        &self,
        _state: &mut BattleState,
        _opponent_side_idx: usize,
        _old_pet_idx: usize,
        _new_pet_idx: usize,
    ) {
    }

    /// 同侧其他精灵换出时触发。
    fn on_ally_switch_out(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        _old_pet_idx: usize,
        _new_pet_idx: usize,
    ) {
    }

    /// 迅捷特性/技能检查（2.4）。
    fn check_swift(&self, _state: &BattleState, _side_idx: usize) -> Option<SwiftResult> {
        None
    }

    /// 攻击技能伤害计算前触发（2.4）。
    fn on_before_skill_damage(
        &self,
        _state: &mut BattleState,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
    }

    /// 技能伤害结算后触发（2.4）。
    fn on_after_skill_damage(
        &self,
        _state: &mut BattleState,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
    }

    /// 自己使用技能后触发（ADR-202 B1 新增广播，全类别，对齐
    /// SkillEffect::invoke_after_skill_used 时序；由 TraitAwareHooks 委派
    /// 当前出战精灵特性）。
    fn on_opponent_released(&self, _state: &mut BattleState, _actor: usize, _skill: &BattleSkillSpec) {}

    fn on_self_skill_used(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
    }

    /// 主技能伤害应用后触发（2.4，防守方视角）。
    fn on_after_damage_taken(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _damage: i32,
        _type_modifier: f64,
        _hit_count: i32,
    ) -> Option<CounterAttack> {
        None
    }

    /// 主技能伤害应用后触发（防守方视角，**可变更状态**变体，ADR-042）。
    ///
    /// 与 [AbilityHooks::on_after_damage_taken] 同时机同粒度，但提供 `&mut BattleState`
    /// 供受击反应类特性直接变更状态（乌龟塔理论叠加星陨印记等）。追加式扩展点：
    /// 默认空实现，在引擎主伤害应用后、反击配置查询之后调用。
    fn on_after_taking_damage_mut(
        &self,
        _state: &mut BattleState,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _damage: i32,
        _type_modifier: f64,
        _hit_count: i32,
    ) {
    }

    /// 精灵阵亡时触发。
    fn on_faint(&self, _state: &mut BattleState, _side_idx: usize, _fainted_pet: &PetBattleState) {}

    /// 查询特性对自身阵亡时扣减生命格的减免量。
    fn get_life_loss_reduction_on_faint(&self, _state: &BattleState, _side_idx: usize) -> i32 {
        0
    }

    /// 查询击杀方特性对敌方阵亡时扣减生命格的额外损失量。
    fn get_opponent_life_loss_extra_on_faint(
        &self,
        _state: &BattleState,
        _killer_idx: usize,
        _fainted_idx: usize,
        _source: DamageSource,
    ) -> i32 {
        0
    }

    /// 查询指定阵亡精灵是否在当前回合复活。
    fn get_revive_hp(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _fainted_pet: &PetBattleState,
    ) -> Option<i32> {
        None
    }

    /// 查询指定精灵特性对应的能量上限。
    fn energy_cap_for(&self, _pet: &PetBattleState) -> i32 {
        10
    }

    /// 查询特性增益是否永久。
    fn is_trait_buff_permanent(&self, _trait_name: &str) -> bool {
        false
    }

    /// 查询特性对当前技能威力的百分比修正。
    fn get_power_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        0.0
    }

    /// 查询特性是否使指定技能获得「迸发」。
    fn grants_burst(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> bool {
        false
    }

    /// 迸发触发时通知特性（技能自身或特性授予的迸发）。
    fn on_burst_triggered(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
    }

    /// 查询特性对当前技能威力的百分比修正（技能威力增减%通道）。
    fn get_power_percent_delta(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        0.0
    }

    /// [`Self::get_power_percent_delta`] 的**逐特性归因**（伤害推演 ADR-334 用）。
    ///
    /// 契约：返回项的 `(特性名, 贡献)` 之和必须等于 [`Self::get_power_percent_delta`]
    /// （同源聚合，L1-016）；只返回非零项。默认空实现 ⇒ 消费方退回「聚合值 + 无来源」
    /// 旧形态（不得因此丢掉归因）。
    fn get_power_percent_delta_breakdown(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Vec<(String, f64)> {
        Vec::new()
    }

    /// [`Self::get_power_modifier`] 的逐特性归因；契约同上。
    fn get_power_modifier_breakdown(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Vec<(String, f64)> {
        Vec::new()
    }

    /// 查询特性对当前技能威力的固定值修正。
    fn get_fixed_power_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        0
    }

    /// 条件型被动属性加成查询。
    fn get_conditional_stat_bonus(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _stat: &str,
    ) -> f64 {
        0.0
    }

    /// 查询被动型特性的当前数值描述。
    fn get_passive_bonus_label(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> Option<String> {
        None
    }

    /// **只读诊断**（ADR-434 特性生效点）：逐特性列出本回合的条件属性加成
    /// `(特性名, 属性, 加成值)`，只含非中性项。
    ///
    /// 为什么需要：协议 `et=9` 能告诉我们「哪个特性触发了」，但引擎侧此前只有
    /// `mark_trait_triggered`（**只服务 UI 高亮**，特性被查询就标）——两者语义不同，
    /// 不能对拍（C31）。本方法导出的是**真正生效的数值贡献**，才是可比信号。
    /// 默认空（未接线的实现不受影响）。
    fn explain_stat_bonus(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> Vec<(String, String, f64)> {
        Vec::new()
    }

    /// 查询当前技能的连击次数。
    fn get_hit_count(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        skill.max_hits.unwrap_or(1).max(1)
    }

    /// 查询特性对先手等级的修正。
    fn get_priority_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill_index: Option<i32>,
    ) -> i32 {
        0
    }

    /// 查询特性对属性克制倍率的覆盖。
    fn get_type_modifier_override(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _original_modifier: f64,
    ) -> Option<f64> {
        None
    }

    /// 查询特性对进入防御方伤害的最终乘区倍率。
    fn get_incoming_damage_modifier(
        &self,
        _state: &BattleState,
        _defender_idx: usize,
        _attack_type: &str,
        _source: DamageSource,
        _effective_cost: i32,
    ) -> f64 {
        1.0
    }

    /// 查询防守方特性对攻击方技能能耗的增加量。
    fn get_opponent_energy_cost_increase(
        &self,
        _state: &BattleState,
        _defender_idx: usize,
    ) -> i32 {
        0
    }

    /// 查询攻击方特性对自身技能能耗的增加量。
    fn get_self_cost_increase(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        0
    }

    /// 在指定动作执行期间注入萌化拦截回调。
    fn with_moe_interception(&self, _state: &mut BattleState, action: &mut dyn FnMut()) {
        action();
    }

    /// 在指定动作执行期间注入吸血回复拦截回调。
    fn with_life_steal_interception(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        action: &mut dyn FnMut(),
    ) {
        action();
    }

    /// 在指定动作执行期间注入能量获得/生命回复通知回调。
    ///
    /// 对齐 Dart `withEnergyAndHealCallback`：在 [action] 执行期间对 [side_idx]
    /// 方激活回复/能量拦截链（戏耍的 [on_before_heal] 拦截、吸血拦截、
    /// [on_healed] / [on_energy_gained] 通知），执行后恢复。
    ///
    /// 默认实现直接执行 [action]（无拦截注入），[TraitAwareHooks] 覆写为
    /// 在 [BattleState::heal_hook_side] 上激活拦截标记后再执行 [action]。
    ///
    /// 签名说明：Rust 端 [action] 接收 `&mut BattleState`（而非 Dart 的闭包捕获
    /// state），因为 Rust 借用检查器不允许闭包同时捕获 state 又被传入 state。
    fn with_energy_and_heal_callback(
        &self,
        state: &mut BattleState,
        _side_idx: usize,
        action: &mut dyn FnMut(&mut BattleState),
    ) {
        action(state);
    }

    /// 在指定动作执行期间注入双方能力等级变化回调（P0-1 接线预留；默认直通）。
    fn with_stat_buff_callback(&self, state: &mut BattleState, action: &mut dyn FnMut(&mut BattleState)) {
        action(state);
    }

    /// 在指定动作执行期间注入双方状态附加通知回调（P0-1 接线预留；默认直通）。
    ///
    /// `attacker_idx` = 该效果段的施法方（ADR-108 P0-1 来源闸）：差分派发时仅
    /// 通知与施法方同侧的观察特性——「持有者方自身技能/特性直接施加」的状态才
    /// 触发 `on_opponent_status_applied`（捉迷藏/抓到你了 口径），受方自挂状态
    /// 不通知对侧（旧行为不区分来源；天气施加不在包裹段内天然不触发）。
    fn with_status_callback(&self, state: &mut BattleState, _attacker_idx: usize, action: &mut dyn FnMut(&mut BattleState)) {
        action(state);
    }

    /// 查询特性为指定技能授予的巧变范围。
    fn get_granted_qiao_bian_scope(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Option<QiaoBianScope> {
        None
    }

    /// 查询攻击方特性对自身技能能耗变化效果的倍率。
    fn get_energy_cost_change_multiplier(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
    ) -> f64 {
        1.0
    }

    /// 回合末特性（2.5）。
    fn on_turn_end(&self, _state: &mut BattleState, _side_idx: usize) {}

    /// 查询场上持有此特性的精灵对中毒 tick 的总额外次数贡献。
    fn get_poison_tick_extra_count(&self, _state: &BattleState, _ticked_side_idx: usize) -> i32 {
        0
    }

    /// 自己首领化瞬间触发（2.1）。
    fn on_leader_transform(&self, _state: &mut BattleState, _side_idx: usize) {}

    /// 自身获得能量时触发。
    fn on_energy_gained(&self, _state: &mut BattleState, _side_idx: usize, _amount: i32) {}

    /// 自身回复生命后触发（requested=请求回复量，actual=实际回复量）。
    ///
    /// 典型应用："贪得无厌" — 过量回复（requested > actual）转化为物攻加成。
    /// 引擎在吸血/回复结算后调用；连击逐段结算下每段回复都会触发，
    /// 溢出转化在段间实时生效。
    fn on_healed(&self, _state: &mut BattleState, _side_idx: usize, _requested: i32, _actual: i32) {}

    /// 吸血回复前拦截查询（返回 true 表示拦截，不执行回复）。
    ///
    /// 典型应用："洗刷" — 拦截吸血回复转为对敌方造伤害。
    fn on_before_life_steal_heal(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _incoming_amount: i32,
    ) -> bool {
        false
    }

    /// 通用回复前拦截查询（返回 true 表示拦截，不执行回复）。
    ///
    /// 对齐 Dart `Trait.onBeforeHeal`（2026-07-25 阶段5扩展）：拦截**所有来源**
    /// 的回复（技能回复、特性回复、印记回复、吸血等），而非仅吸血。
    /// 典型应用："戏耍" — 自己无法回复生命，而是将回复生命转为对敌方
    /// 造成等量直接伤害（在回调内修改 state 并返回 true）。
    ///
    /// 与 [on_before_life_steal_heal] 的优先级：引擎回复助手
    /// （[crate::engine::battle_engine::BattleEngine::heal_with_interception]）
    /// 先检查本钩子，未拦截时才检查 [on_before_life_steal_heal]。
    ///
    /// 注意：与 [on_before_life_steal_heal] 不同，本钩子接收 `&mut BattleState`，
    /// 供"戏耍"等拦截型特性在回调内直接对敌方造成伤害。
    fn on_before_heal(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        _incoming_amount: i32,
    ) -> bool {
        false
    }

    /// 对手获得状态效果时触发。
    fn on_opponent_status_applied(
        &self,
        _state: &mut BattleState,
        _my_side_idx: usize,
        _status_type: StatusType,
        _stacks: i32,
    ) {
    }

    /// 对手受到状态 tick 伤害后触发。
    fn on_opponent_status_tick(
        &self,
        _state: &mut BattleState,
        _my_side_idx: usize,
        _opponent_side_idx: usize,
        _status_type: StatusType,
        _damage: i32,
    ) {
    }

    /// 灼烧衰减钩子。
    fn on_burn_tick(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _current_stacks: i32,
        _default_decayed_stacks: i32,
    ) -> i32 {
        _default_decayed_stacks
    }

    /// 查询特性为星陨印记引爆提供的额外层数。
    fn get_extra_starfall_stacks(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _defender_idx: usize,
    ) -> i32 {
        0
    }

    /// 查询特性对星陨印记消耗层数的覆写。
    fn get_meteor_consumption_count(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _defender_idx: usize,
        _meteor_stacks: i32,
    ) -> i32 {
        _meteor_stacks
    }

    /// 查询特性对技能系别的覆写。
    fn get_skill_type_override(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Option<String> {
        None
    }

    /// 能量不足时用 HP 替代能量的钩子。
    ///
    /// 返回 true 表示特性已用 HP（或其他代价）替代了全部缺口能量；
    /// 引擎随后将 effective_cost 调整为当前能量正常扣除，并检查阵亡。
    fn on_energy_shortfall(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        _effective_cost: i32,
        _shortfall: i32,
    ) -> bool {
        false
    }

    /// 当伤害即将致命时触发。
    fn on_before_fatal_damage(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _defender_idx: usize,
        _incoming_damage: i32,
        _source: DamageSource,
    ) -> bool {
        false
    }

    /// 致命伤「保留1血」查询通道（伤害照常结算、HP 钳至 1，如"不死鸟"）。
    fn retains_hp_on_fatal_damage(&self, _state: &BattleState, _defender_idx: usize) -> bool {
        false
    }

    /// 致命伤害被免疫后触发的副作用回调（`on_before_fatal_damage` 返回 true 且引擎
    /// 实际跳过伤害时调用；`defender_idx` 为免疫方/特性持有者）。
    fn on_fatal_damage_immunized(
        &self,
        _state: &mut BattleState,
        _attacker_idx: usize,
        _defender_idx: usize,
    ) {
    }

    /// 应对成功时触发（2.4）。
    fn on_counter_success(&self, _state: &mut BattleState, _side_idx: usize) {}

    /// 打断敌方技能时触发（2.4）。
    fn on_interrupt_enemy(
        &self,
        _state: &mut BattleState,
        _my_side_idx: usize,
        _enemy_side_idx: usize,
        _enemy_skill_index: i32,
    ) {
    }

    /// 行动后是否脱离战场（2.4）。
    fn should_force_switch_after_action(&self, _state: &BattleState, _side_idx: usize) -> bool {
        false
    }

    /// 行动后脱离时，新精灵是否跳过本回合剩余阶段。
    fn should_new_pet_skip_to_end_after_action(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> bool {
        true
    }

    /// 回合末是否脱离战场（2.5）。
    fn should_force_switch_at_turn_end(&self, _state: &BattleState, _side_idx: usize) -> bool {
        false
    }

    /// 查询场下精灵是否需要替换上场（回合末）。
    fn check_bench_switch_in_at_turn_end(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> Option<usize> {
        None
    }

    /// 查询本回合末效果触发次数修饰。
    fn get_turn_end_trigger_count_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> i32 {
        0
    }

    /// 通知己方场下精灵：敌方使用了一个技能。
    fn notify_opponent_skill_used(
        &self,
        _state: &mut BattleState,
        _opponent_side_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
    }

    /// 通知己方场下精灵：敌方更换了精灵。
    fn notify_opponent_switch_in(&self, _state: &mut BattleState, _opponent_side_idx: usize) {}

    /// 传动前特性（1.9）。
    fn on_pre_transmission(&self, _state: &mut BattleState, _side_idx: usize) {}

    /// 传动完成后触发（2.0）。
    fn on_after_transmission(&self, _state: &mut BattleState, _side_idx: usize) {}

    /// 查询特性对技能传动值的覆写。
    fn get_transmission_overrides(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> Option<std::collections::HashMap<i32, i32>> {
        None
    }

    /// 持有此特性的精灵在蓄力状态下是否可使用任一携带技能。
    fn can_use_any_skill_while_charging(&self, _state: &BattleState, _side_idx: usize) -> bool {
        false
    }

    /// 查询特性是否禁用指定技能槽位。
    fn is_skill_slot_disabled(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill_index: i32,
    ) -> bool {
        false
    }

    /// 自身进入蓄力状态时触发。
    fn on_enter_charging_state(&self, _state: &mut BattleState, _side_idx: usize) {}

    /// 查询特性是否为指定技能动态附加选择效果。
    fn get_granted_skill_choice(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Option<super::r#trait::SkillChoiceGrant> {
        None
    }

    /// 特性附加的选择效果（状态/防御技能）。
    fn apply_granted_choice_status_effect(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
        _choice: SkillChoice,
    ) {
    }

    /// 特性附加的选择效果（攻击后附加）。
    fn apply_granted_choice_after_damage(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
        _choice: SkillChoice,
    ) {
    }

    /// 选择技能使用后触发。
    fn on_choice_skill_used(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
        _choice: SkillChoice,
    ) {
    }

    /// 查询是否需要额外触发1次选择效果。
    fn get_extra_choice_to_trigger(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
        _choice: SkillChoice,
    ) -> Option<SkillChoice> {
        None
    }

    /// 查询是否对该技能施加1回合冷却。
    fn should_cooldown_skill(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> bool {
        false
    }

    /// 雪天回合末冻结替换查询（ADR-202 B3，环天顶弧）：返回 Some(n) 表示
    /// **side_idx 侧**的雪天冻结被对方（持有环天顶弧的一侧）改写为 n 层星陨印记；
    /// None = 正常冻结流程。
    fn snow_freeze_replacement_mark_stacks(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> Option<i32> {
        None
    }
}

/// 空特性钩子（MVP 默认实现）。
///
/// 所有方法均使用默认空实现，适用于无特性系统的测试场景。
pub struct EmptyAbilityHooks;
impl AbilityHooks for EmptyAbilityHooks {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::BattleState;
    
    use crate::models::pet_battle_state::PetBattleState;
    
    use crate::models::skill_choice::SkillChoice;
    

    /// 测试用 AbilityHooks 实现（覆写部分方法）。
    struct TestHooks;
    impl AbilityHooks for TestHooks {
        fn get_power_modifier(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> f64 { 0.5 }
        fn get_power_percent_delta(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> f64 { 0.15 }
        fn get_fixed_power_modifier(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> i32 { 40 }
        fn get_conditional_stat_bonus(&self, _state: &BattleState, _side_idx: usize, _stat: &str) -> f64 { 0.8 }
        fn get_passive_bonus_label(&self, _state: &BattleState, _side_idx: usize) -> Option<String> { Some("双防+80%".to_string()) }
        fn get_hit_count(&self, _state: &BattleState, _side_idx: usize, skill: &BattleSkillSpec) -> i32 {
            skill.max_hits.unwrap_or(1).max(1) + 2
        }
        fn get_priority_modifier(&self, _state: &BattleState, _side_idx: usize, _skill_index: Option<i32>) -> i32 { 1 }
        fn get_type_modifier_override(&self, _state: &BattleState, _attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _original_modifier: f64) -> Option<f64> { Some(0.5) }
        fn get_incoming_damage_modifier(&self, _state: &BattleState, _defender_idx: usize, _attack_type: &str, _source: DamageSource, _effective_cost: i32) -> f64 { 0.6 }
        fn get_opponent_energy_cost_increase(&self, _state: &BattleState, _defender_idx: usize) -> i32 { 1 }
        fn get_self_cost_increase(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> i32 { 2 }
        fn get_energy_cost_change_multiplier(&self, _state: &BattleState, _attacker_idx: usize) -> f64 { 2.0 }
        fn get_poison_tick_extra_count(&self, _state: &BattleState, _ticked_side_idx: usize) -> i32 { 1 }
        fn get_turn_end_trigger_count_modifier(&self, _state: &BattleState, _side_idx: usize) -> i32 { 1 }
        fn get_life_loss_reduction_on_faint(&self, _state: &BattleState, _side_idx: usize) -> i32 { 1 }
        fn get_opponent_life_loss_extra_on_faint(&self, _state: &BattleState, _killer_idx: usize, _fainted_idx: usize, _source: DamageSource) -> i32 { 1 }
        fn get_revive_hp(&self, _state: &BattleState, _side_idx: usize, _fainted_pet: &PetBattleState) -> Option<i32> { Some(100) }
        fn energy_cap_for(&self, _pet: &PetBattleState) -> i32 { 999 }
        fn is_trait_buff_permanent(&self, _trait_name: &str) -> bool { true }
        fn on_energy_shortfall(&self, _state: &mut BattleState, _side_idx: usize, _effective_cost: i32, _shortfall: i32) -> bool { true }
        fn on_before_fatal_damage(&self, _state: &BattleState, _attacker_idx: usize, _defender_idx: usize, _incoming_damage: i32, _source: DamageSource) -> bool { true }
        fn should_force_switch_after_action(&self, _state: &BattleState, _side_idx: usize) -> bool { true }
        fn should_new_pet_skip_to_end_after_action(&self, _state: &BattleState, _side_idx: usize) -> bool { false }
        fn should_force_switch_at_turn_end(&self, _state: &BattleState, _side_idx: usize) -> bool { true }
        fn check_bench_switch_in_at_turn_end(&self, _state: &BattleState, _side_idx: usize) -> Option<usize> { Some(2) }
        fn can_use_any_skill_while_charging(&self, _state: &BattleState, _side_idx: usize) -> bool { true }
        fn is_skill_slot_disabled(&self, _state: &BattleState, _side_idx: usize, _skill_index: i32) -> bool { true }
        fn should_cooldown_skill(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> bool { true }
        fn get_granted_skill_choice(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> Option<crate::abilities::r#trait::SkillChoiceGrant> {
            Some(crate::abilities::r#trait::SkillChoiceGrant {
                light_description: "明分支".to_string(),
                dark_description: "暗分支".to_string(),
                replaces_original_status_effect: false,
                dark_cost_delta: 0,
            })
        }
        fn get_extra_choice_to_trigger(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec, _choice: SkillChoice) -> Option<SkillChoice> {
            Some(SkillChoice::Dark)
        }
    }

    #[test]
    fn test_empty_hooks_defaults() {
        let hooks = EmptyAbilityHooks;
        assert_eq!(hooks.get_power_modifier(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.0);
        assert_eq!(hooks.get_power_percent_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.0);
        assert_eq!(hooks.get_fixed_power_modifier(&BattleState::default(), 0, &BattleSkillSpec::default()), 0);
        assert_eq!(hooks.get_conditional_stat_bonus(&BattleState::default(), 0, "defense"), 0.0);
        assert!(hooks.get_passive_bonus_label(&BattleState::default(), 0).is_none());
        assert_eq!(hooks.get_priority_modifier(&BattleState::default(), 0, None), 0);
        assert!(hooks.get_type_modifier_override(&BattleState::default(), 0, 0, &BattleSkillSpec::default(), 1.0).is_none());
        assert_eq!(hooks.get_incoming_damage_modifier(&BattleState::default(), 0, "fire", DamageSource::MainSkill, 0), 1.0);
        assert_eq!(hooks.get_opponent_energy_cost_increase(&BattleState::default(), 0), 0);
        assert_eq!(hooks.get_self_cost_increase(&BattleState::default(), 0, &BattleSkillSpec::default()), 0);
        assert_eq!(hooks.get_energy_cost_change_multiplier(&BattleState::default(), 0), 1.0);
        assert_eq!(hooks.get_poison_tick_extra_count(&BattleState::default(), 0), 0);
        assert_eq!(hooks.get_turn_end_trigger_count_modifier(&BattleState::default(), 0), 0);
        assert_eq!(hooks.get_life_loss_reduction_on_faint(&BattleState::default(), 0), 0);
        assert_eq!(hooks.get_opponent_life_loss_extra_on_faint(&BattleState::default(), 0, 0, DamageSource::MainSkill), 0);
        assert!(hooks.get_revive_hp(&BattleState::default(), 0, &PetBattleState::default()).is_none());
        assert_eq!(hooks.energy_cap_for(&PetBattleState::default()), 10);
        assert!(!hooks.is_trait_buff_permanent("test"));
        assert!(!hooks.on_energy_shortfall(&mut BattleState::default(), 0, 5, 2));
        assert!(!hooks.on_before_fatal_damage(&BattleState::default(), 0, 0, 50, DamageSource::MainSkill));
        assert!(!hooks.should_force_switch_after_action(&BattleState::default(), 0));
        assert!(hooks.should_new_pet_skip_to_end_after_action(&BattleState::default(), 0));
        assert!(!hooks.should_force_switch_at_turn_end(&BattleState::default(), 0));
        assert!(hooks.check_bench_switch_in_at_turn_end(&BattleState::default(), 0).is_none());
        assert!(!hooks.can_use_any_skill_while_charging(&BattleState::default(), 0));
        assert!(!hooks.is_skill_slot_disabled(&BattleState::default(), 0, 0));
        assert!(!hooks.should_cooldown_skill(&BattleState::default(), 0, &BattleSkillSpec::default()));
        assert!(hooks.get_granted_skill_choice(&BattleState::default(), 0, &BattleSkillSpec::default()).is_none());
        assert!(hooks.get_extra_choice_to_trigger(&BattleState::default(), 0, &BattleSkillSpec::default(), SkillChoice::Light).is_none());
    }

    #[test]
    fn test_hooks_overrides() {
        let hooks = TestHooks;
        assert_eq!(hooks.get_power_modifier(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.5);
        assert_eq!(hooks.get_power_percent_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.15);
        assert_eq!(hooks.get_fixed_power_modifier(&BattleState::default(), 0, &BattleSkillSpec::default()), 40);
        assert_eq!(hooks.get_conditional_stat_bonus(&BattleState::default(), 0, "defense"), 0.8);
        assert_eq!(hooks.get_passive_bonus_label(&BattleState::default(), 0), Some("双防+80%".to_string()));
        assert_eq!(hooks.get_priority_modifier(&BattleState::default(), 0, None), 1);
        assert_eq!(hooks.get_type_modifier_override(&BattleState::default(), 0, 0, &BattleSkillSpec::default(), 1.0), Some(0.5));
        assert_eq!(hooks.get_incoming_damage_modifier(&BattleState::default(), 0, "fire", DamageSource::MainSkill, 0), 0.6);
        assert_eq!(hooks.get_opponent_energy_cost_increase(&BattleState::default(), 0), 1);
        assert_eq!(hooks.get_self_cost_increase(&BattleState::default(), 0, &BattleSkillSpec::default()), 2);
        assert_eq!(hooks.get_energy_cost_change_multiplier(&BattleState::default(), 0), 2.0);
        assert_eq!(hooks.get_poison_tick_extra_count(&BattleState::default(), 0), 1);
        assert_eq!(hooks.get_turn_end_trigger_count_modifier(&BattleState::default(), 0), 1);
        assert_eq!(hooks.get_life_loss_reduction_on_faint(&BattleState::default(), 0), 1);
        assert_eq!(hooks.get_opponent_life_loss_extra_on_faint(&BattleState::default(), 0, 0, DamageSource::MainSkill), 1);
        assert_eq!(hooks.get_revive_hp(&BattleState::default(), 0, &PetBattleState::default()), Some(100));
        assert_eq!(hooks.energy_cap_for(&PetBattleState::default()), 999);
        assert!(hooks.is_trait_buff_permanent("test"));
        assert!(hooks.on_energy_shortfall(&mut BattleState::default(), 0, 5, 2));
        assert!(hooks.on_before_fatal_damage(&BattleState::default(), 0, 0, 50, DamageSource::MainSkill));
        assert!(hooks.should_force_switch_after_action(&BattleState::default(), 0));
        assert!(!hooks.should_new_pet_skip_to_end_after_action(&BattleState::default(), 0));
        assert!(hooks.should_force_switch_at_turn_end(&BattleState::default(), 0));
        assert_eq!(hooks.check_bench_switch_in_at_turn_end(&BattleState::default(), 0), Some(2));
        assert!(hooks.can_use_any_skill_while_charging(&BattleState::default(), 0));
        assert!(hooks.is_skill_slot_disabled(&BattleState::default(), 0, 0));
        assert!(hooks.should_cooldown_skill(&BattleState::default(), 0, &BattleSkillSpec::default()));
        assert!(hooks.get_granted_skill_choice(&BattleState::default(), 0, &BattleSkillSpec::default()).is_some());
        assert_eq!(hooks.get_extra_choice_to_trigger(&BattleState::default(), 0, &BattleSkillSpec::default(), SkillChoice::Light), Some(SkillChoice::Dark));
    }

    #[test]
    fn test_get_hit_count_default() {
        let hooks = EmptyAbilityHooks;
        let mut skill = BattleSkillSpec::default();
        skill.max_hits = None;
        assert_eq!(hooks.get_hit_count(&BattleState::default(), 0, &skill), 1);
        skill.max_hits = Some(0);
        assert_eq!(hooks.get_hit_count(&BattleState::default(), 0, &skill), 1);
        skill.max_hits = Some(3);
        assert_eq!(hooks.get_hit_count(&BattleState::default(), 0, &skill), 3);
    }

    #[test]
    fn test_get_hit_count_override() {
        let hooks = TestHooks;
        let mut skill = BattleSkillSpec::default();
        skill.max_hits = Some(3);
        assert_eq!(hooks.get_hit_count(&BattleState::default(), 0, &skill), 5); // 3 + 2
    }

    #[test]
    fn test_box_ability_hooks_delegation() {
        let hooks: Box<dyn AbilityHooks> = Box::new(TestHooks);
        assert_eq!(hooks.get_power_modifier(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.5);
        assert_eq!(hooks.get_priority_modifier(&BattleState::default(), 0, None), 1);
        assert!(hooks.should_force_switch_after_action(&BattleState::default(), 0));
    }

    #[test]
    fn test_box_empty_hooks_delegation() {
        let hooks: Box<dyn AbilityHooks> = Box::new(EmptyAbilityHooks);
        assert_eq!(hooks.get_power_modifier(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.0);
        assert!(!hooks.should_force_switch_after_action(&BattleState::default(), 0));
    }

    #[test]
    fn test_on_burn_tick_default() {
        let hooks = EmptyAbilityHooks;
        assert_eq!(hooks.on_burn_tick(&BattleState::default(), 0, 10, 5), 5);
    }

    #[test]
    fn test_get_extra_starfall_stacks_default() {
        let hooks = EmptyAbilityHooks;
        assert_eq!(hooks.get_extra_starfall_stacks(&BattleState::default(), 0, 0), 0);
    }

    #[test]
    fn test_get_meteor_consumption_count_default() {
        let hooks = EmptyAbilityHooks;
        assert_eq!(hooks.get_meteor_consumption_count(&BattleState::default(), 0, 0, 10), 10);
    }

    #[test]
    fn test_get_skill_type_override_default() {
        let hooks = EmptyAbilityHooks;
        assert!(hooks.get_skill_type_override(&BattleState::default(), 0, &BattleSkillSpec::default()).is_none());
    }

    #[test]
    fn test_get_granted_qiao_bian_scope_default() {
        let hooks = EmptyAbilityHooks;
        assert!(hooks.get_granted_qiao_bian_scope(&BattleState::default(), 0, &BattleSkillSpec::default()).is_none());
    }

    #[test]
    fn test_get_transmission_overrides_default() {
        let hooks = EmptyAbilityHooks;
        assert!(hooks.get_transmission_overrides(&BattleState::default(), 0).is_none());
    }
}

/// 为 `Box<dyn AbilityHooks>` 实现 `AbilityHooks` trait。
///
/// 允许将 `Box<dyn AbilityHooks>` 直接传递给需要 `impl AbilityHooks` 的泛型参数，
/// 或直接在其上调用 trait 方法（通过自动解引用转发）。
impl<T: AbilityHooks + ?Sized> AbilityHooks for Box<T> {
    fn bind_battle_rules(&mut self, rules: std::sync::Arc<crate::balance::BattleRules>) {
        (**self).bind_battle_rules(rules);
    }

    fn on_turn_start_with_rules(
        &self, state: &mut BattleState, side_idx: usize, rules: &crate::balance::BattleRules,
    ) {
        (**self).on_turn_start_with_rules(state, side_idx, rules)
    }
    fn on_turn_start(&self, state: &mut BattleState, side_idx: usize) {
        (**self).on_turn_start(state, side_idx)
    }
    fn on_switch_in(&self, state: &mut BattleState, side_idx: usize, pet_idx: usize, entry_type: EntryType) {
        (**self).on_switch_in(state, side_idx, pet_idx, entry_type)
    }
    fn on_switch_out(&self, state: &mut BattleState, side_idx: usize, old_pet_idx: usize, new_pet_idx: usize) {
        (**self).on_switch_out(state, side_idx, old_pet_idx, new_pet_idx)
    }
    fn on_opponent_switch_out(&self, state: &mut BattleState, opponent_side_idx: usize, old_pet_idx: usize, new_pet_idx: usize) {
        (**self).on_opponent_switch_out(state, opponent_side_idx, old_pet_idx, new_pet_idx)
    }
    fn on_opponent_switch_out_after_clear(&self, state: &mut BattleState, opponent_side_idx: usize, old_pet_idx: usize, new_pet_idx: usize) {
        (**self).on_opponent_switch_out_after_clear(state, opponent_side_idx, old_pet_idx, new_pet_idx)
    }
    fn on_ally_switch_out(&self, state: &mut BattleState, side_idx: usize, old_pet_idx: usize, new_pet_idx: usize) {
        (**self).on_ally_switch_out(state, side_idx, old_pet_idx, new_pet_idx)
    }
    fn check_swift(&self, state: &BattleState, side_idx: usize) -> Option<SwiftResult> {
        (**self).check_swift(state, side_idx)
    }
    fn on_before_skill_damage(&self, state: &mut BattleState, attacker_idx: usize, defender_idx: usize, skill: &BattleSkillSpec) {
        (**self).on_before_skill_damage(state, attacker_idx, defender_idx, skill)
    }
    fn on_after_skill_damage(&self, state: &mut BattleState, attacker_idx: usize, defender_idx: usize, skill: &BattleSkillSpec, type_modifier: f64, effective_cost: i32, defender_defeated: bool, actual_damage: i32) {
        (**self).on_after_skill_damage(state, attacker_idx, defender_idx, skill, type_modifier, effective_cost, defender_defeated, actual_damage)
    }
    fn on_after_damage_taken(&self, state: &BattleState, attacker_idx: usize, defender_idx: usize, skill: &BattleSkillSpec, damage: i32, type_modifier: f64, hit_count: i32) -> Option<CounterAttack> {
        (**self).on_after_damage_taken(state, attacker_idx, defender_idx, skill, damage, type_modifier, hit_count)
    }
    fn on_after_taking_damage_mut(&self, state: &mut BattleState, attacker_idx: usize, defender_idx: usize, skill: &BattleSkillSpec, damage: i32, type_modifier: f64, hit_count: i32) {
        (**self).on_after_taking_damage_mut(state, attacker_idx, defender_idx, skill, damage, type_modifier, hit_count)
    }
    fn on_faint(&self, state: &mut BattleState, side_idx: usize, fainted_pet: &PetBattleState) {
        (**self).on_faint(state, side_idx, fainted_pet)
    }
    fn get_life_loss_reduction_on_faint(&self, state: &BattleState, side_idx: usize) -> i32 {
        (**self).get_life_loss_reduction_on_faint(state, side_idx)
    }
    fn get_opponent_life_loss_extra_on_faint(&self, state: &BattleState, killer_idx: usize, fainted_idx: usize, source: DamageSource) -> i32 {
        (**self).get_opponent_life_loss_extra_on_faint(state, killer_idx, fainted_idx, source)
    }
    fn get_revive_hp(&self, state: &BattleState, side_idx: usize, fainted_pet: &PetBattleState) -> Option<i32> {
        (**self).get_revive_hp(state, side_idx, fainted_pet)
    }
    fn energy_cap_for(&self, pet: &PetBattleState) -> i32 {
        (**self).energy_cap_for(pet)
    }
    fn is_trait_buff_permanent(&self, trait_name: &str) -> bool {
        (**self).is_trait_buff_permanent(trait_name)
    }
    fn get_power_modifier(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> f64 {
        (**self).get_power_modifier(state, side_idx, skill)
    }
    fn grants_burst(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> bool {
        (**self).grants_burst(state, side_idx, skill)
    }
    fn on_burst_triggered(&self, state: &mut BattleState, side_idx: usize, skill: &BattleSkillSpec) {
        (**self).on_burst_triggered(state, side_idx, skill)
    }
    fn get_power_percent_delta(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> f64 {
        (**self).get_power_percent_delta(state, side_idx, skill)
    }
    fn get_power_percent_delta_breakdown(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Vec<(String, f64)> {
        (**self).get_power_percent_delta_breakdown(state, side_idx, skill)
    }
    fn get_power_modifier_breakdown(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Vec<(String, f64)> {
        (**self).get_power_modifier_breakdown(state, side_idx, skill)
    }
    fn get_fixed_power_modifier(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> i32 {
        (**self).get_fixed_power_modifier(state, side_idx, skill)
    }
    fn get_conditional_stat_bonus(&self, state: &BattleState, side_idx: usize, stat: &str) -> f64 {
        (**self).get_conditional_stat_bonus(state, side_idx, stat)
    }
    fn get_passive_bonus_label(&self, state: &BattleState, side_idx: usize) -> Option<String> {
        (**self).get_passive_bonus_label(state, side_idx)
    }
    fn get_hit_count(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> i32 {
        (**self).get_hit_count(state, side_idx, skill)
    }
    fn explain_stat_bonus(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Vec<(String, String, f64)> {
        (**self).explain_stat_bonus(state, side_idx)
    }
    fn get_priority_modifier(&self, state: &BattleState, side_idx: usize, skill_index: Option<i32>) -> i32 {
        (**self).get_priority_modifier(state, side_idx, skill_index)
    }
    fn get_type_modifier_override(&self, state: &BattleState, attacker_idx: usize, defender_idx: usize, skill: &BattleSkillSpec, original_modifier: f64) -> Option<f64> {
        (**self).get_type_modifier_override(state, attacker_idx, defender_idx, skill, original_modifier)
    }
    fn get_incoming_damage_modifier(&self, state: &BattleState, defender_idx: usize, attack_type: &str, source: DamageSource, effective_cost: i32) -> f64 {
        (**self).get_incoming_damage_modifier(state, defender_idx, attack_type, source, effective_cost)
    }
    fn get_opponent_energy_cost_increase(&self, state: &BattleState, defender_idx: usize) -> i32 {
        (**self).get_opponent_energy_cost_increase(state, defender_idx)
    }
    fn get_self_cost_increase(&self, state: &BattleState, attacker_idx: usize, skill: &BattleSkillSpec) -> i32 {
        (**self).get_self_cost_increase(state, attacker_idx, skill)
    }
    fn with_moe_interception(&self, state: &mut BattleState, action: &mut dyn FnMut()) {
        (**self).with_moe_interception(state, action)
    }
    fn with_life_steal_interception(&self, state: &mut BattleState, side_idx: usize, action: &mut dyn FnMut()) {
        (**self).with_life_steal_interception(state, side_idx, action)
    }
    fn with_energy_and_heal_callback(&self, state: &mut BattleState, side_idx: usize, action: &mut dyn FnMut(&mut BattleState)) {
        (**self).with_energy_and_heal_callback(state, side_idx, action)
    }
    fn with_stat_buff_callback(&self, state: &mut BattleState, action: &mut dyn FnMut(&mut BattleState)) {
        (**self).with_stat_buff_callback(state, action)
    }
    fn with_status_callback(&self, state: &mut BattleState, attacker_idx: usize, action: &mut dyn FnMut(&mut BattleState)) {
        (**self).with_status_callback(state, attacker_idx, action)
    }
    fn get_granted_qiao_bian_scope(&self, state: &BattleState, attacker_idx: usize, skill: &BattleSkillSpec) -> Option<QiaoBianScope> {
        (**self).get_granted_qiao_bian_scope(state, attacker_idx, skill)
    }
    fn get_energy_cost_change_multiplier(&self, state: &BattleState, attacker_idx: usize) -> f64 {
        (**self).get_energy_cost_change_multiplier(state, attacker_idx)
    }
    fn on_turn_end(&self, state: &mut BattleState, side_idx: usize) {
        (**self).on_turn_end(state, side_idx)
    }
    fn get_poison_tick_extra_count(&self, state: &BattleState, ticked_side_idx: usize) -> i32 {
        (**self).get_poison_tick_extra_count(state, ticked_side_idx)
    }
    fn on_leader_transform(&self, state: &mut BattleState, side_idx: usize) {
        (**self).on_leader_transform(state, side_idx)
    }
    fn on_energy_gained(&self, state: &mut BattleState, side_idx: usize, amount: i32) {
        (**self).on_energy_gained(state, side_idx, amount)
    }
    fn on_healed(&self, state: &mut BattleState, side_idx: usize, requested: i32, actual: i32) {
        (**self).on_healed(state, side_idx, requested, actual)
    }
    fn on_before_life_steal_heal(&self, state: &BattleState, side_idx: usize, incoming_amount: i32) -> bool {
        (**self).on_before_life_steal_heal(state, side_idx, incoming_amount)
    }
    fn on_before_heal(&self, state: &mut BattleState, side_idx: usize, incoming_amount: i32) -> bool {
        (**self).on_before_heal(state, side_idx, incoming_amount)
    }
    fn on_opponent_status_applied(&self, state: &mut BattleState, my_side_idx: usize, status_type: StatusType, stacks: i32) {
        (**self).on_opponent_status_applied(state, my_side_idx, status_type, stacks)
    }
    fn on_opponent_status_tick(&self, state: &mut BattleState, my_side_idx: usize, opponent_side_idx: usize, status_type: StatusType, damage: i32) {
        (**self).on_opponent_status_tick(state, my_side_idx, opponent_side_idx, status_type, damage)
    }
    fn on_burn_tick(&self, state: &BattleState, side_idx: usize, current_stacks: i32, default_decayed_stacks: i32) -> i32 {
        (**self).on_burn_tick(state, side_idx, current_stacks, default_decayed_stacks)
    }
    fn get_extra_starfall_stacks(&self, state: &BattleState, attacker_idx: usize, defender_idx: usize) -> i32 {
        (**self).get_extra_starfall_stacks(state, attacker_idx, defender_idx)
    }
    fn get_meteor_consumption_count(&self, state: &BattleState, attacker_idx: usize, defender_idx: usize, meteor_stacks: i32) -> i32 {
        (**self).get_meteor_consumption_count(state, attacker_idx, defender_idx, meteor_stacks)
    }
    fn get_skill_type_override(&self, state: &BattleState, attacker_idx: usize, skill: &BattleSkillSpec) -> Option<String> {
        (**self).get_skill_type_override(state, attacker_idx, skill)
    }
    fn on_energy_shortfall(&self, state: &mut BattleState, side_idx: usize, effective_cost: i32, shortfall: i32) -> bool {
        (**self).on_energy_shortfall(state, side_idx, effective_cost, shortfall)
    }
    fn on_before_fatal_damage(&self, state: &BattleState, attacker_idx: usize, defender_idx: usize, incoming_damage: i32, source: DamageSource) -> bool {
        (**self).on_before_fatal_damage(state, attacker_idx, defender_idx, incoming_damage, source)
    }
    fn retains_hp_on_fatal_damage(&self, state: &BattleState, defender_idx: usize) -> bool {
        (**self).retains_hp_on_fatal_damage(state, defender_idx)
    }
    fn on_fatal_damage_immunized(&self, state: &mut BattleState, attacker_idx: usize, defender_idx: usize) {
        (**self).on_fatal_damage_immunized(state, attacker_idx, defender_idx)
    }
    fn on_counter_success(&self, state: &mut BattleState, side_idx: usize) {
        (**self).on_counter_success(state, side_idx)
    }
    fn on_interrupt_enemy(&self, state: &mut BattleState, my_side_idx: usize, enemy_side_idx: usize, enemy_skill_index: i32) {
        (**self).on_interrupt_enemy(state, my_side_idx, enemy_side_idx, enemy_skill_index)
    }
    fn should_force_switch_after_action(&self, state: &BattleState, side_idx: usize) -> bool {
        (**self).should_force_switch_after_action(state, side_idx)
    }
    fn should_new_pet_skip_to_end_after_action(&self, state: &BattleState, side_idx: usize) -> bool {
        (**self).should_new_pet_skip_to_end_after_action(state, side_idx)
    }
    fn should_force_switch_at_turn_end(&self, state: &BattleState, side_idx: usize) -> bool {
        (**self).should_force_switch_at_turn_end(state, side_idx)
    }
    fn check_bench_switch_in_at_turn_end(&self, state: &BattleState, side_idx: usize) -> Option<usize> {
        (**self).check_bench_switch_in_at_turn_end(state, side_idx)
    }
    fn get_turn_end_trigger_count_modifier(&self, state: &BattleState, side_idx: usize) -> i32 {
        (**self).get_turn_end_trigger_count_modifier(state, side_idx)
    }
    fn notify_opponent_skill_used(&self, state: &mut BattleState, opponent_side_idx: usize, skill: &BattleSkillSpec) {
        (**self).notify_opponent_skill_used(state, opponent_side_idx, skill)
    }
    fn notify_opponent_switch_in(&self, state: &mut BattleState, opponent_side_idx: usize) {
        (**self).notify_opponent_switch_in(state, opponent_side_idx)
    }
    fn on_pre_transmission(&self, state: &mut BattleState, side_idx: usize) {
        (**self).on_pre_transmission(state, side_idx)
    }
    fn on_after_transmission(&self, state: &mut BattleState, side_idx: usize) {
        (**self).on_after_transmission(state, side_idx)
    }
    fn get_transmission_overrides(&self, state: &BattleState, side_idx: usize) -> Option<std::collections::HashMap<i32, i32>> {
        (**self).get_transmission_overrides(state, side_idx)
    }
    fn can_use_any_skill_while_charging(&self, state: &BattleState, side_idx: usize) -> bool {
        (**self).can_use_any_skill_while_charging(state, side_idx)
    }
    fn is_skill_slot_disabled(&self, state: &BattleState, side_idx: usize, skill_index: i32) -> bool {
        (**self).is_skill_slot_disabled(state, side_idx, skill_index)
    }
    fn on_enter_charging_state(&self, state: &mut BattleState, side_idx: usize) {
        (**self).on_enter_charging_state(state, side_idx)
    }
    fn get_granted_skill_choice(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> Option<super::r#trait::SkillChoiceGrant> {
        (**self).get_granted_skill_choice(state, side_idx, skill)
    }
    fn apply_granted_choice_status_effect(&self, state: &mut BattleState, side_idx: usize, skill: &BattleSkillSpec, choice: SkillChoice) {
        (**self).apply_granted_choice_status_effect(state, side_idx, skill, choice)
    }
    fn apply_granted_choice_after_damage(&self, state: &mut BattleState, side_idx: usize, defender_idx: usize, skill: &BattleSkillSpec, result: &DamageResult, choice: SkillChoice) {
        (**self).apply_granted_choice_after_damage(state, side_idx, defender_idx, skill, result, choice)
    }
    fn on_choice_skill_used(&self, state: &mut BattleState, side_idx: usize, skill: &BattleSkillSpec, choice: SkillChoice) {
        (**self).on_choice_skill_used(state, side_idx, skill, choice)
    }
    fn get_extra_choice_to_trigger(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec, choice: SkillChoice) -> Option<SkillChoice> {
        (**self).get_extra_choice_to_trigger(state, side_idx, skill, choice)
    }
    fn should_cooldown_skill(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> bool {
        (**self).should_cooldown_skill(state, side_idx, skill)
    }
    fn snow_freeze_replacement_mark_stacks(&self, state: &BattleState, side_idx: usize) -> Option<i32> {
        (**self).snow_freeze_replacement_mark_stacks(state, side_idx)
    }
    // P0 修复（ADR-202 B3 复盘）：B1 新增的 on_self_skill_used 此前未在此处转发，
    // Box<dyn AbilityHooks> 生产路径（skill_phase_resolver 步骤 9.1 / 状态路径尾）
    // 静默走空默认实现 → 储备金/沙滩节拍/虫草多糖在线上不会触发（测试直调 trait
    // 方法故不可见）。**教训：每次给 AbilityHooks 加方法必须同步补此处转发。**
    fn on_opponent_released(&self, state: &mut BattleState, actor: usize, skill: &BattleSkillSpec) {
        (**self).on_opponent_released(state, actor, skill);
    }

    fn on_self_skill_used(&self, state: &mut BattleState, side_idx: usize, skill: &BattleSkillSpec) {
        (**self).on_self_skill_used(state, side_idx, skill)
    }
}
