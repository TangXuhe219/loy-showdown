use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;
use crate::models::pet_battle_state::PetBattleState;
use crate::models::qiao_bian_scope::QiaoBianScope;
use crate::models::skill_choice::SkillChoice;
use crate::models::status_effect::StatusType;

use super::ability_hooks::{CounterAttack, DamageSource, SwiftResult};
use super::rule_capability::RuleCapability;

/// 入场类型（统一替代原 onSwitchIn/onFaintSwitchIn/onInitialEntry 三钩子）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryType {
    /// 主动换入（玩家主动换人、风隐等主动脱离技能换人）。
    /// 触发自身入场特性 + 留守方 onOpponentSwitchIn 响应。
    Active,
    /// 阵亡换入（精灵阵亡后被强制换上）。
    /// 仅触发自身入场特性，不触发对方响应。
    Faint,
    /// 首回合首发（战斗开始时初始精灵入场）。
    /// 仅触发自身入场特性，不触发对方响应（双方同时入场）。
    Initial,
}

/// 特性触发接口。
///
/// 所有方法默认空实现，子类按需覆写。
pub trait Trait: Send + Sync {
    /// Called when installing or replacing a battle-specific rule set.
    fn bind_parameters(&mut self, _rules: &std::sync::Arc<crate::balance::BattleRules>) {}

    /// 该特性的规则能力描述（配置/对局分析消费；默认无）。
    ///
    /// 只描述引擎已实现、可判定的规则；事件型/未验证语义返回空，不臆造。
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        Vec::new()
    }

    /// 该特性的增益是否永久（换人后不消失）。
    fn is_permanent(&self) -> bool {
        false
    }

    /// 持有此特性的精灵的初始能量值。
    fn initial_energy(&self) -> i32 {
        10
    }

    /// 持有此特性的精灵的能量上限。
    fn energy_cap(&self) -> i32 {
        10
    }

    /// 持有此特性的精灵的初始生命百分比。
    fn initial_hp_percent(&self) -> f64 {
        1.0
    }

    /// 查询特性对当前技能威力的百分比修正（伤害计算前调用）。
    fn get_power_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        0.0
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
    fn get_conditional_stat_bonus(&self, _pet: &PetBattleState, _stat: &str) -> f64 {
        0.0
    }

    /// 条件型被动属性加成查询（含 BattleState 上下文）。
    fn get_conditional_stat_bonus_with_state(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        self.get_conditional_stat_bonus(pet, stat)
    }

    /// 查询被动型特性的当前数值描述（UI 显示用）。
    fn get_passive_bonus_label(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _pet: &PetBattleState,
    ) -> Option<String> {
        None
    }

    /// 查询当前技能的连击次数（含主段，默认 1）。
    fn get_hit_count(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        skill.max_hits.unwrap_or(1).max(1)
    }

    /// 查询特性对当前技能连击次数的覆盖（场内全场效果）。
    fn get_hit_count_override(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Option<i32> {
        None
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
        meteor_stacks: i32,
    ) -> i32 {
        meteor_stacks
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

    /// 查询此特性对敌方技能能耗的增加量。
    fn get_opponent_energy_cost_increase(&self, _state: &BattleState, _my_side_idx: usize) -> i32 {
        0
    }

    /// 查询此特性对自身技能能耗的增加量。
    fn get_self_cost_increase(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        0
    }

    /// 查询此特性是否为指定技能授予巧变范围。
    fn get_granted_qiao_bian_scope(
        &self,
        _state: &BattleState,
        _my_side_idx: usize,
        _skill_side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Option<QiaoBianScope> {
        None
    }

    /// 萌化施加前拦截钩子。
    fn on_before_moe_gain(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _incoming_stacks: i32,
    ) -> bool {
        false
    }

    /// 吸血回复前拦截钩子。
    fn on_before_life_steal_heal(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _incoming_amount: i32,
    ) -> bool {
        false
    }

    /// 通用回复前拦截钩子。
    ///
    /// 返回 true 表示拦截本次回复（heal 返回 0），回调内部可对敌方造成伤害
    /// 等副作用（典型应用"戏耍"：回复转为对敌方等量直接伤害）。
    /// 接收 `&mut BattleState` 以支持在回调内修改状态（对齐 Dart `onBeforeHeal`）。
    fn on_before_heal(
        &self,
        _state: &mut BattleState,
        _side_idx: usize,
        _incoming_amount: i32,
    ) -> bool {
        false
    }

    /// 查询此特性对自身技能能耗变化效果的倍率。
    fn get_energy_cost_change_multiplier(&self, _state: &BattleState, _side_idx: usize) -> f64 {
        1.0
    }

    /// 回合开始特性（1.8）。
    fn on_turn_start(&self, _ctx: &mut dyn EffectContext, _side_idx: usize) {}

    /// 自己换入时的入场效果特性（2.3）。
    fn on_switch_in(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
    }

    /// 对方换入时触发的特性（2.3）。
    fn on_opponent_switch_in(
        &self,
        _ctx: &mut dyn EffectContext,
        _my_side_idx: usize,
        _opponent_pet_idx: usize,
    ) {
    }

    /// 对手换出时触发的特性（对手离场后、状态清除前触发）。
    fn on_opponent_switch_out(
        &self,
        _ctx: &mut dyn EffectContext,
        _opponent_side_idx: usize,
        _old_pet_idx: usize,
        _new_pet_idx: usize,
    ) {
    }

    /// 对手换出后、状态清除后触发的特性。
    fn on_opponent_switch_out_after_clear(
        &self,
        _ctx: &mut dyn EffectContext,
        _opponent_side_idx: usize,
        _old_pet_idx: usize,
        _new_pet_idx: usize,
    ) {
    }

    /// 自己换出时的特性（2.3）。
    fn on_switch_out(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _old_idx: usize,
        _new_idx: usize,
    ) {
    }

    /// 同侧其他精灵换出时，场下/场上精灵视角的响应特性。
    fn on_ally_switch_out(
        &self,
        _ctx: &mut dyn EffectContext,
        _my_side_idx: usize,
        _my_pet_idx: usize,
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
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
    }

    /// 技能伤害结算后触发（2.4）。
    fn on_after_skill_damage(
        &self,
        _ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
    }

    /// 自己使用技能后触发（ADR-202 B1 新增广播）。
    ///
    /// 时序与 [crate::abilities::skill_effect::SkillEffect::on_after_skill_used]
    /// 对齐：全类别（攻击/状态/防御）均触发，主动使用与额外释放均触发；
    /// 调用点为 `skill_phase_resolver` 状态路径早返回尾 + 攻击路径步骤 9 后。
    /// 典型应用：储备金（聚能计数）/沙滩节拍（水系置标）/虫草多糖（草虫系分流）。
    fn on_opponent_released(&self, _ctx: &mut dyn EffectContext, _actor: usize, _skill: &BattleSkillSpec) {  }

    fn on_self_skill_used(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
    }

    /// 己方队友（出战精灵）使用技能后，场下精灵视角触发的钩子。
    fn on_ally_after_skill_damage(
        &self,
        _ctx: &mut dyn EffectContext,
        _ally_idx: usize,
        _my_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
    ) {
    }

    /// 主技能伤害应用后触发（2.4，防守方视角，反击类特性）。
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

    /// 主技能伤害应用后触发（防守方视角，**可变更状态**的变体钩子，ADR-042）。
    ///
    /// 与 [Trait::on_after_damage_taken]（`&BattleState` 只读，返回反击配置）
    /// 同时机、同粒度（每次技能行动一次，主段合计伤害），但提供 `&mut BattleState`
    /// 供受击反应类特性直接变更状态（如乌龟塔理论给敌方叠加星陨印记）。
    /// 追加式扩展点：默认空实现，既有特性实现不受影响。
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

    /// 自己阵亡时触发。
    fn on_faint(&self, _ctx: &mut dyn EffectContext, _side_idx: usize, _fainted_pet: &PetBattleState) {}

    /// 查询特性对自身阵亡时扣减生命格的修饰量。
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

    /// 查询特性是否在当前回合触发复活。
    fn get_revive_hp(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _fainted_pet: &PetBattleState,
    ) -> Option<i32> {
        None
    }

    /// 回合末特性（2.5）。
    fn on_turn_end(&self, _ctx: &mut dyn EffectContext, _side_idx: usize) {}

    /// 查询特性对中毒 tick 的额外次数贡献。
    fn get_poison_tick_extra_count(&self, _state: &BattleState, _ticked_side_idx: usize) -> i32 {
        0
    }

    /// 自己首领化瞬间触发（2.1）。
    fn on_leader_transform(&self, _ctx: &mut dyn EffectContext, _side_idx: usize) {}

    /// 自身获得能量时触发。
    fn on_energy_gained(&self, _ctx: &mut dyn EffectContext, _side_idx: usize, _amount: i32) {}
    /// Actual loss inflicted by an opponent, separate from paying the actor's skill cost.
    fn on_forced_energy_loss(&self, _ctx: &mut dyn EffectContext, _side: usize, _amount: i32) {}

    /// 自身回复生命时触发。
    fn on_healed(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _requested: i32,
        _actual: i32,
    ) {
    }

    /// 对手获得状态效果时触发。
    fn on_opponent_status_applied(
        &self,
        _ctx: &mut dyn EffectContext,
        _my_side_idx: usize,
        _status_type: StatusType,
        _stacks: i32,
    ) {
    }

    /// 对手受到状态 tick 伤害后触发。
    fn on_opponent_status_tick(
        &self,
        _ctx: &mut dyn EffectContext,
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

    /// 对手获得增益时触发。
    fn on_opponent_stat_buff_gained(
        &self,
        _ctx: &mut dyn EffectContext,
        _my_side_idx: usize,
        _key: &str,
        _delta: i32,
    ) {
    }

    /// 自身获得增益时触发。
    fn on_stat_buff_gained(&self, _ctx: &mut dyn EffectContext, _side_idx: usize, _key: &str, _delta: i32) {
    }

    /// 自身失去增益（获得减益）时触发；`lost` 为损失层数的正数。
    fn on_stat_buff_lost(&self, _ctx: &mut dyn EffectContext, _side_idx: usize, _key: &str, _lost: i32) {
    }

    /// 对手失去增益（获得减益）时触发；`lost` 为损失层数的正数。
    fn on_opponent_stat_buff_lost(
        &self,
        _ctx: &mut dyn EffectContext,
        _my_side_idx: usize,
        _key: &str,
        _lost: i32,
    ) {
    }

    /// 查询该特性是否使指定技能获得「迸发」（电流刺激/超负荷等）。
    fn grants_burst(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> bool {
        false
    }

    /// 迸发触发时通知（技能自身带迸发或特性授予的迸发都会触发）。
    fn on_burst_triggered(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
    }

    /// 能量不足时用 HP 替代能量的钩子。
    ///
    /// 返回 true 表示特性已用 HP（或其他代价）替代了全部缺口能量；
    /// 引擎随后将 effective_cost 调整为当前能量正常扣除，并检查阵亡。
    /// 经 [EffectContext] 修改状态（如 damage_current_pet 扣 HP）。
    fn on_energy_shortfall(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _effective_cost: i32,
        _shortfall: i32,
    ) -> bool {
        false
    }

    /// 应对成功时触发。
    fn on_counter_success(&self, _ctx: &mut dyn EffectContext, _side_idx: usize) {}

    /// Counter rewards granted after the selected skill consumes its cost and resolves.
    fn on_counter_resolved(&self, _ctx: &mut dyn EffectContext, _side: usize, _skill: &BattleSkillSpec) {}

    /// 己方应对成功时，场下精灵视角触发的钩子。
    fn on_ally_counter_success(&self, _ctx: &mut dyn EffectContext, _ally_idx: usize, _my_idx: usize) {}

    /// 场下精灵监听敌方使用技能。
    fn on_opponent_skill_used_from_bench(
        &self,
        _ctx: &mut dyn EffectContext,
        _my_side_idx: usize,
        _my_pet_idx: usize,
        _opponent_side_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
    }

    /// 场下精灵监听敌方更换精灵。
    fn on_opponent_switch_in_from_bench(
        &self,
        _ctx: &mut dyn EffectContext,
        _my_side_idx: usize,
        _my_pet_idx: usize,
        _opponent_side_idx: usize,
    ) {
    }

    /// 自己打断敌方技能时触发。
    fn on_interrupt_enemy(
        &self,
        _ctx: &mut dyn EffectContext,
        _my_side_idx: usize,
        _enemy_side_idx: usize,
        _enemy_skill_index: i32,
    ) {
    }

    /// 行动后是否脱离战场。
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

    /// 回合末是否脱离战场。
    fn should_force_switch_at_turn_end(&self, _state: &BattleState, _side_idx: usize) -> bool {
        false
    }

    /// 场下精灵在回合末是否需要替换上场。
    fn should_switch_in_at_turn_end(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _pet_idx: usize,
    ) -> bool {
        false
    }

    /// 回合末触发次数修饰。
    fn get_turn_end_trigger_count_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> i32 {
        0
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

    /// 致命伤「保留1血」通道（官方文本语义：伤害照常结算，HP 钳至 1）。
    ///
    /// 与 [`Trait::on_before_fatal_damage`]（免疫式，如"化茧"）互为独立通道；
    /// 返回 true 时引擎设置 `retain_hp_this_turn` 后走正常结算，
    /// 由 `take_damage` 的保留1HP 钳制接管。存活生效后引擎回调
    /// [`Trait::on_fatal_damage_immunized`] 供特性消耗标记/施加副作用。
    fn retains_hp_on_fatal_damage(
        &self,
        _state: &BattleState,
        _defender_idx: usize,
    ) -> bool {
        false
    }

    /// 致命伤害被免疫后触发的副作用回调（如"不死鸟"写每场1次标记 + 对攻击方施加灼烧）。
    ///
    /// 仅当 `on_before_fatal_damage` 返回 true 且引擎实际跳过该次伤害时调用；
    /// `defender_idx` 为免疫方（特性持有者），`attacker_idx` 为施加方。
    fn on_fatal_damage_immunized(
        &self,
        _ctx: &mut dyn EffectContext,
        _defender_idx: usize,
        _attacker_idx: usize,
    ) {
    }

    /// 持有此特性的精灵在蓄力状态下是否可使用任一携带技能。
    fn can_use_any_skill_while_charging(&self, _state: &BattleState, _side_idx: usize) -> bool {
        false
    }

    /// 自身进入蓄力状态时触发。
    fn on_enter_charging_state(&self, _ctx: &mut dyn EffectContext, _side_idx: usize) {}

    /// 查询特性是否禁用指定技能槽位。
    fn is_skill_slot_disabled(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill_index: i32,
    ) -> bool {
        false
    }

    /// 传动前特性（1.9）。
    fn on_pre_transmission(&self, _ctx: &mut dyn EffectContext, _side_idx: usize) {}

    /// 传动完成后触发（2.0）。
    fn on_after_transmission(&self, _ctx: &mut dyn EffectContext, _side_idx: usize) {}

    /// 查询特性对技能传动值的覆写。
    fn get_transmission_overrides(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> Option<std::collections::HashMap<i32, i32>> {
        None
    }

    /// 查询特性是否为指定技能动态附加选择效果。
    fn get_granted_skill_choice(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Option<SkillChoiceGrant> {
        None
    }

    /// 特性附加的选择效果（状态/防御技能）。
    fn apply_granted_choice_status_effect(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _skill: &BattleSkillSpec,
        _choice: SkillChoice,
    ) {
    }

    /// 特性附加的选择效果（攻击后附加）。
    fn apply_granted_choice_after_damage(
        &self,
        _ctx: &mut dyn EffectContext,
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
        _ctx: &mut dyn EffectContext,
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

    /// 雪天回合末冻结替换（ADR-202 B3）：返回 Some(n) 表示该侧当前精灵不受雪天
    /// 冻结，改为获得 n 层星陨印记（环天顶弧）。None = 正常冻结流程。
    fn turn_end_snow_replacement_mark_stacks(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> Option<i32> {
        None
    }
}

/// 特性授予的选择效果。
pub struct SkillChoiceGrant {
    /// 明分支描述。
    pub light_description: String,
    /// 暗分支描述。
    pub dark_description: String,
    /// 是否替代技能原有的 applyStatusEffect。
    pub replaces_original_status_effect: bool,
    /// 暗分支额外能耗（CORR-BATTLE-012 批E-③ 补齐，对齐 Dart
    /// `SkillChoiceGrant.darkCostDelta`，如异类暗分支+1；生成器据此做
    /// 暗分支能量检查，0 = 无额外能耗）。
    pub dark_cost_delta: i32,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::BattleState;
    use crate::models::pet_battle_state::PetBattleState;

    /// 测试用空特性（所有方法默认空实现）。
    struct TestTrait;
    impl Trait for TestTrait {}

    /// 测试用覆写特性。
    struct TestOverrideTrait {
        permanent: bool,
        init_energy: i32,
        energy_cap: i32,
        hp_percent: f64,
    }
    impl Trait for TestOverrideTrait {
        fn is_permanent(&self) -> bool { self.permanent }
        fn initial_energy(&self) -> i32 { self.init_energy }
        fn energy_cap(&self) -> i32 { self.energy_cap }
        fn initial_hp_percent(&self) -> f64 { self.hp_percent }
        fn get_power_modifier(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> f64 { 0.5 }
        fn get_power_percent_delta(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> f64 { 0.15 }
        fn get_fixed_power_modifier(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> i32 { 40 }
        fn get_hit_count(&self, _state: &BattleState, _side_idx: usize, skill: &BattleSkillSpec) -> i32 {
            let base = skill.max_hits.unwrap_or(1).max(1);
            base + 2 // 嫁祸 +2
        }
        fn get_hit_count_override(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> Option<i32> { Some(2) }
        fn get_extra_starfall_stacks(&self, _state: &BattleState, _attacker_idx: usize, _defender_idx: usize) -> i32 { 3 }
        fn get_meteor_consumption_count(&self, _state: &BattleState, _attacker_idx: usize, _defender_idx: usize, _meteor_stacks: i32) -> i32 { 2 }
        fn get_skill_type_override(&self, _state: &BattleState, _attacker_idx: usize, _skill: &BattleSkillSpec) -> Option<String> { Some("flying".to_string()) }
        fn get_priority_modifier(&self, _state: &BattleState, _side_idx: usize, _skill_index: Option<i32>) -> i32 { 1 }
        fn get_type_modifier_override(&self, _state: &BattleState, _attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _original_modifier: f64) -> Option<f64> { Some(0.5) }
        fn get_incoming_damage_modifier(&self, _state: &BattleState, _defender_idx: usize, _attack_type: &str, _source: DamageSource, _effective_cost: i32) -> f64 { 0.6 }
        fn get_opponent_energy_cost_increase(&self, _state: &BattleState, _my_side_idx: usize) -> i32 { 1 }
        fn get_self_cost_increase(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> i32 { 2 }
        fn get_energy_cost_change_multiplier(&self, _state: &BattleState, _side_idx: usize) -> f64 { 2.0 }
        fn get_conditional_stat_bonus(&self, _pet: &PetBattleState, _stat: &str) -> f64 { 0.8 }
        fn get_passive_bonus_label(&self, _state: &BattleState, _side_idx: usize, _pet: &PetBattleState) -> Option<String> { Some("双防+80%".to_string()) }
        fn get_poison_tick_extra_count(&self, _state: &BattleState, _ticked_side_idx: usize) -> i32 { 1 }
        fn get_turn_end_trigger_count_modifier(&self, _state: &BattleState, _side_idx: usize) -> i32 { 1 }
        fn get_life_loss_reduction_on_faint(&self, _state: &BattleState, _side_idx: usize) -> i32 { 1 }
        fn get_opponent_life_loss_extra_on_faint(&self, _state: &BattleState, _killer_idx: usize, _fainted_idx: usize, _source: DamageSource) -> i32 { 1 }
        fn get_revive_hp(&self, _state: &BattleState, _side_idx: usize, _fainted_pet: &PetBattleState) -> Option<i32> { Some(100) }
        fn on_before_moe_gain(&self, _state: &BattleState, _side_idx: usize, _incoming_stacks: i32) -> bool { true }
        fn on_before_life_steal_heal(&self, _state: &BattleState, _side_idx: usize, _incoming_amount: i32) -> bool { true }
        fn on_before_heal(&self, _state: &mut BattleState, _side_idx: usize, _incoming_amount: i32) -> bool { true }
        fn on_energy_shortfall(&self, _ctx: &mut dyn EffectContext, _side_idx: usize, _effective_cost: i32, _shortfall: i32) -> bool { true }
        fn on_before_fatal_damage(&self, _state: &BattleState, _attacker_idx: usize, _defender_idx: usize, _incoming_damage: i32, _source: DamageSource) -> bool { true }
        fn should_force_switch_after_action(&self, _state: &BattleState, _side_idx: usize) -> bool { true }
        fn should_new_pet_skip_to_end_after_action(&self, _state: &BattleState, _side_idx: usize) -> bool { false }
        fn should_force_switch_at_turn_end(&self, _state: &BattleState, _side_idx: usize) -> bool { true }
        fn should_switch_in_at_turn_end(&self, _state: &BattleState, _side_idx: usize, _pet_idx: usize) -> bool { true }
        fn can_use_any_skill_while_charging(&self, _state: &BattleState, _side_idx: usize) -> bool { true }
        fn is_skill_slot_disabled(&self, _state: &BattleState, _side_idx: usize, _skill_index: i32) -> bool { true }
        fn should_cooldown_skill(&self, _state: &BattleState, _side_idx: usize, _skill: &BattleSkillSpec) -> bool { true }
    }

    #[test]
    fn test_trait_defaults() {
        let t = TestTrait;
        assert!(!t.is_permanent());
        assert_eq!(t.initial_energy(), 10);
        assert_eq!(t.energy_cap(), 10);
        assert_eq!(t.initial_hp_percent(), 1.0);
        assert_eq!(t.get_power_modifier(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.0);
        assert_eq!(t.get_power_percent_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.0);
        assert_eq!(t.get_fixed_power_modifier(&BattleState::default(), 0, &BattleSkillSpec::default()), 0);
        assert_eq!(t.get_conditional_stat_bonus(&PetBattleState::default(), "defense"), 0.0);
        assert!(t.get_passive_bonus_label(&BattleState::default(), 0, &PetBattleState::default()).is_none());
        assert_eq!(t.get_extra_starfall_stacks(&BattleState::default(), 0, 0), 0);
        assert!(t.get_skill_type_override(&BattleState::default(), 0, &BattleSkillSpec::default()).is_none());
        assert_eq!(t.get_priority_modifier(&BattleState::default(), 0, None), 0);
        assert!(t.get_type_modifier_override(&BattleState::default(), 0, 0, &BattleSkillSpec::default(), 1.0).is_none());
        assert_eq!(t.get_incoming_damage_modifier(&BattleState::default(), 0, "fire", DamageSource::MainSkill, 0), 1.0);
        assert_eq!(t.get_opponent_energy_cost_increase(&BattleState::default(), 0), 0);
        assert_eq!(t.get_self_cost_increase(&BattleState::default(), 0, &BattleSkillSpec::default()), 0);
        assert_eq!(t.get_energy_cost_change_multiplier(&BattleState::default(), 0), 1.0);
        assert_eq!(t.get_poison_tick_extra_count(&BattleState::default(), 0), 0);
        assert_eq!(t.get_turn_end_trigger_count_modifier(&BattleState::default(), 0), 0);
        assert_eq!(t.get_life_loss_reduction_on_faint(&BattleState::default(), 0), 0);
        assert_eq!(t.get_opponent_life_loss_extra_on_faint(&BattleState::default(), 0, 0, DamageSource::MainSkill), 0);
        assert!(t.get_revive_hp(&BattleState::default(), 0, &PetBattleState::default()).is_none());
        assert!(!t.on_before_moe_gain(&BattleState::default(), 0, 1));
        assert!(!t.on_before_life_steal_heal(&BattleState::default(), 0, 10));
        assert!(!t.on_before_heal(&mut BattleState::default(), 0, 10));
        assert!(!t.on_energy_shortfall(&mut EngineContext::new(&mut BattleState::default(), 0, 1), 0, 5, 2));
        assert!(!t.on_before_fatal_damage(&BattleState::default(), 0, 0, 50, DamageSource::MainSkill));
        assert!(!t.should_force_switch_after_action(&BattleState::default(), 0));
        assert!(t.should_new_pet_skip_to_end_after_action(&BattleState::default(), 0));
        assert!(!t.should_force_switch_at_turn_end(&BattleState::default(), 0));
        assert!(!t.should_switch_in_at_turn_end(&BattleState::default(), 0, 0));
        assert!(!t.can_use_any_skill_while_charging(&BattleState::default(), 0));
        assert!(!t.is_skill_slot_disabled(&BattleState::default(), 0, 0));
        assert!(!t.should_cooldown_skill(&BattleState::default(), 0, &BattleSkillSpec::default()));
    }

    #[test]
    fn test_trait_overrides() {
        let t = TestOverrideTrait {
            permanent: true,
            init_energy: 0,
            energy_cap: 999,
            hp_percent: 0.1,
        };
        assert!(t.is_permanent());
        assert_eq!(t.initial_energy(), 0);
        assert_eq!(t.energy_cap(), 999);
        assert_eq!(t.initial_hp_percent(), 0.1);
        assert_eq!(t.get_power_modifier(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.5);
        assert_eq!(t.get_power_percent_delta(&BattleState::default(), 0, &BattleSkillSpec::default()), 0.15);
        assert_eq!(t.get_fixed_power_modifier(&BattleState::default(), 0, &BattleSkillSpec::default()), 40);
        assert_eq!(t.get_conditional_stat_bonus(&PetBattleState::default(), "defense"), 0.8);
        assert_eq!(t.get_passive_bonus_label(&BattleState::default(), 0, &PetBattleState::default()), Some("双防+80%".to_string()));
        assert_eq!(t.get_extra_starfall_stacks(&BattleState::default(), 0, 0), 3);
        assert_eq!(t.get_meteor_consumption_count(&BattleState::default(), 0, 0, 10), 2);
        assert_eq!(t.get_skill_type_override(&BattleState::default(), 0, &BattleSkillSpec::default()), Some("flying".to_string()));
        assert_eq!(t.get_priority_modifier(&BattleState::default(), 0, None), 1);
        assert_eq!(t.get_type_modifier_override(&BattleState::default(), 0, 0, &BattleSkillSpec::default(), 1.0), Some(0.5));
        assert_eq!(t.get_incoming_damage_modifier(&BattleState::default(), 0, "fire", DamageSource::MainSkill, 0), 0.6);
        assert_eq!(t.get_opponent_energy_cost_increase(&BattleState::default(), 0), 1);
        assert_eq!(t.get_self_cost_increase(&BattleState::default(), 0, &BattleSkillSpec::default()), 2);
        assert_eq!(t.get_energy_cost_change_multiplier(&BattleState::default(), 0), 2.0);
        assert_eq!(t.get_poison_tick_extra_count(&BattleState::default(), 0), 1);
        assert_eq!(t.get_turn_end_trigger_count_modifier(&BattleState::default(), 0), 1);
        assert_eq!(t.get_life_loss_reduction_on_faint(&BattleState::default(), 0), 1);
        assert_eq!(t.get_opponent_life_loss_extra_on_faint(&BattleState::default(), 0, 0, DamageSource::MainSkill), 1);
        assert_eq!(t.get_revive_hp(&BattleState::default(), 0, &PetBattleState::default()), Some(100));
        assert!(t.on_before_moe_gain(&BattleState::default(), 0, 1));
        assert!(t.on_before_life_steal_heal(&BattleState::default(), 0, 10));
        assert!(t.on_before_heal(&mut BattleState::default(), 0, 10));
        assert!(t.on_energy_shortfall(&mut EngineContext::new(&mut BattleState::default(), 0, 1), 0, 5, 2));
        assert!(t.on_before_fatal_damage(&BattleState::default(), 0, 0, 50, DamageSource::MainSkill));
        assert!(t.should_force_switch_after_action(&BattleState::default(), 0));
        assert!(!t.should_new_pet_skip_to_end_after_action(&BattleState::default(), 0));
        assert!(t.should_force_switch_at_turn_end(&BattleState::default(), 0));
        assert!(t.should_switch_in_at_turn_end(&BattleState::default(), 0, 0));
        assert!(t.can_use_any_skill_while_charging(&BattleState::default(), 0));
        assert!(t.is_skill_slot_disabled(&BattleState::default(), 0, 0));
        assert!(t.should_cooldown_skill(&BattleState::default(), 0, &BattleSkillSpec::default()));
    }

    #[test]
    fn test_get_hit_count_default() {
        let t = TestTrait;
        let mut skill = BattleSkillSpec::default();
        skill.max_hits = None;
        assert_eq!(t.get_hit_count(&BattleState::default(), 0, &skill), 1);
        skill.max_hits = Some(0);
        assert_eq!(t.get_hit_count(&BattleState::default(), 0, &skill), 1);
        skill.max_hits = Some(3);
        assert_eq!(t.get_hit_count(&BattleState::default(), 0, &skill), 3);
    }

    #[test]
    fn test_get_hit_count_override() {
        let t = TestOverrideTrait {
            permanent: false, init_energy: 10, energy_cap: 10, hp_percent: 1.0,
        };
        assert_eq!(t.get_hit_count_override(&BattleState::default(), 0, &BattleSkillSpec::default()), Some(2));
    }

    #[test]
    fn test_get_conditional_stat_bonus_with_state_delegates() {
        let t = TestOverrideTrait {
            permanent: false, init_energy: 10, energy_cap: 10, hp_percent: 1.0,
        };
        assert_eq!(
            t.get_conditional_stat_bonus_with_state(&BattleState::default(), 0, &PetBattleState::default(), "defense"),
            0.8
        );
    }

    #[test]
    fn test_get_granted_qiao_bian_scope_default() {
        let t = TestTrait;
        assert!(t.get_granted_qiao_bian_scope(&BattleState::default(), 0, 0, &BattleSkillSpec::default()).is_none());
    }

    #[test]
    fn test_get_transmission_overrides_default() {
        let t = TestTrait;
        assert!(t.get_transmission_overrides(&BattleState::default(), 0).is_none());
    }

    #[test]
    fn test_get_granted_skill_choice_default() {
        let t = TestTrait;
        assert!(t.get_granted_skill_choice(&BattleState::default(), 0, &BattleSkillSpec::default()).is_none());
    }

    #[test]
    fn test_get_extra_choice_to_trigger_default() {
        let t = TestTrait;
        assert!(t.get_extra_choice_to_trigger(&BattleState::default(), 0, &BattleSkillSpec::default(), SkillChoice::Light).is_none());
    }
}
