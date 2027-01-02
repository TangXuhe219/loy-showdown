use crate::engine::effect_context::EngineContext;
use crate::models::battle_event::BattleEvent;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;
use crate::models::pet_battle_state::PetBattleState;
use crate::models::qiao_bian_scope::QiaoBianScope;
use crate::models::skill_choice::SkillChoice;
use crate::models::status_effect::StatusType;

use super::ability_hooks::{AbilityHooks, CounterAttack, DamageSource, SwiftResult};
use super::composite_trait::CompositeTrait;
use super::r#trait::{EntryType, SkillChoiceGrant, Trait};
use super::trait_registry::TraitRegistry;

/// 通用入场标记 key（由 SwitchPhaseResolver 设置，checkSwift 消费）。
///
/// 用于标识"当前回合为主动换人入场回合"，供技能自带迅捷（isSwift）检查。
const ACTIVE_SWITCH_ENTRY_KEY: &str = "_activeSwitchEntry";

/// 该侧当前出战精灵生效的特性名（主特性在前，窃取/叠加特性随后，去重）。
///
/// 多特性解析（CORR-BATTLE-004）：钩子聚合口径见 `composite_trait.rs` 头注。
/// 单点实现（L1-016）：[`TraitAwareHooks::trait_of`] 的组合分发与伤害推演的
/// 逐特性归因（`get_power_percent_delta_breakdown`）共用本函数，禁止各写一份。
fn trait_names_of(state: &BattleState, side_idx: usize) -> Vec<String> {
    let pet = state.sides[side_idx].current_pet();
    let mut names: Vec<String> = Vec::new();
    if let Some(n) = pet.spec.trait_name.as_deref() {
        if !n.is_empty() {
            names.push(n.to_string());
        }
    }
    for n in &pet.stolen_trait_names {
        if !names.contains(n) {
            names.push(n.clone());
        }
    }
    names
}

/// TraitAwareHooks — 特性感知的 AbilityHooks 实现。
///
/// 通过 [TraitRegistry] 查询当前精灵的特性，并将 [AbilityHooks] 调用
/// 委托给对应的 [Trait] 子类实例。
pub struct TraitAwareHooks {
    /// 特性注册表。
    pub registry: TraitRegistry,
}

impl TraitAwareHooks {
    pub fn new(registry: TraitRegistry) -> Self {
        Self { registry }
    }

    /// 获取指定方当前精灵的特性实例。
    ///
    /// 显式生命周期：返回值仅借用 `self`（registry），不借用 `state`，
    /// 以便调用方在获取 trait 引用后可以继续可变借用 `state` 创建 EngineContext。
    fn trait_of<'a>(&'a self, state: &BattleState, side_idx: usize) -> Option<CompositeTrait<'a>> {
        let names = trait_names_of(state, side_idx);
        if names.is_empty() {
            return None;
        }
        let traits: Vec<&dyn Trait> = names
            .into_iter()
            .filter_map(|n| self.registry.resolve(&n))
            .collect();
        if traits.is_empty() {
            None
        } else {
            Some(CompositeTrait::new(traits))
        }
    }

    /// 按特性名查询特性实例（不限于当前出战精灵）。
    fn resolve_by_name(&self, trait_name: Option<&str>) -> Option<&dyn Trait> {
        trait_name.and_then(|name| self.registry.resolve(name))
    }

    /// P1-2b：标记某方当前出战精灵本回合触发过特性（对齐 Dart BattleState.markTraitTriggered：
    /// 无特性的精灵（spec.trait_name 为空且无叠加特性）不标记，避免 UI 错误高亮「生效」）。
    /// 集合回合末由引擎 clear（battle_engine.rs 回合结束处），仅回合内生效。
    fn mark_trait_triggered(&self, state: &mut BattleState, side_idx: usize) {
        let pet = state.sides[side_idx].current_pet();
        let has_trait = pet
            .spec
            .trait_name
            .as_deref()
            .map_or(false, |n| !n.is_empty())
            || !pet.stolen_trait_names.is_empty();
        if has_trait {
            let instance_id = state.sides[side_idx].current_pet().instance_id;
            state.pets_triggered_trait_this_turn.insert(instance_id);
        }
    }
}

impl AbilityHooks for TraitAwareHooks {
    fn bind_battle_rules(&mut self, rules: std::sync::Arc<crate::balance::BattleRules>) {
        self.registry.bind_parameters(rules);
    }

    fn on_turn_start(&self, state: &mut BattleState, side_idx: usize) {
        self.on_turn_start_with_rules(state, side_idx, &self.registry.rules);
    }

    fn on_turn_start_with_rules(
        &self, state: &mut BattleState, side_idx: usize, rules: &crate::balance::BattleRules,
    ) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(rules);
            t.on_turn_start(&mut ctx, side_idx);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn on_switch_in(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        pet_idx: usize,
        entry_type: EntryType,
    ) {
        // 0. 骰子账本（「游戏的本质」，ADR-303）：对手切人清空——**初始入场
        // （Initial）不清**（开局双方首发同时入场，互不为「对手切人」；
        // 阵亡换入（Faint）按换人计，[TODO·ADR-303] 边界待实机验证）。
        // 镜像对局各清对方：switching_side 自己持有的条目保留。
        if entry_type != EntryType::Initial {
            let cleared = state.clear_dice_effects_on_opponent_switch(side_idx);
            if cleared > 0 {
                state.add_log(format!(
                    "  [骰子] 对手换入，{} 条骰子效果消散",
                    cleared
                ));
                state.add_event(BattleEvent::DiceEffectsCleared {
                    switching_side: side_idx,
                    cleared,
                });
            }
        }
        // 1. 换入方自己的入场特性（所有入场类型都触发）
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_switch_in(&mut ctx, side_idx, pet_idx, entry_type);
        }
        // 0.5 骰子账本 upsert：入场特性已把掷点写入 POINTS_KEY（「游戏的本质」
        // 骨架），此处读回并按 spec 判阶段写入全局账本（uid 权威、名字兜底，
        // 见 dice_effect::stage_of）。同 holder 重入场 = 替换旧条目（新掷点生效）。
        {
            let roll = state
                .sides
                .get(side_idx)
                .and_then(|s| s.pets.get(pet_idx))
                .and_then(|p| p.trait_buffs.get(super::traits::you_xi_de_ben_zhi_trait::YouXiDeBenZhiTrait::POINTS_KEY))
                .copied();
            if let Some(roll) = roll {
                let (stage, holder_id) = {
                    let spec = &state.sides[side_idx].pets[pet_idx].spec;
                    let stage = crate::models::dice_effect::stage_of(
                        &spec.name,
                        spec.trait_uid.as_deref(),
                    );
                    (stage, spec.id.clone())
                };
                state.upsert_dice_effect(crate::models::dice_effect::DiceFieldEffect {
                    holder_side: side_idx,
                    holder_pet_idx: pet_idx,
                    roll,
                    stage,
                });
                state.add_event(BattleEvent::DiceRolled {
                    holder_side: side_idx,
                    holder_pet_id: holder_id,
                    roll,
                    stage,
                });
            }
        }
        // 0.6 圣龙的心愿（ADR-304）：入场时把累计 3 耗使用计数一次性消费转
        // 战斗内等级（+2/次），见 you… 同款「分发器管账、特性管语义」模式。
        super::traits::sheng_long_de_xin_yuan_trait::ShengLongDeXinYuanTrait::apply_entry_level_gain(
            state, side_idx, pet_idx,
        );
        // 0.7 烈冰钻（ADR-304）：速度标记随「敌方当前是哪只」刷新——己方入场 +
        // 对手换入两个时点（spec.skills 静态，无需回合内重估）。
        super::traits::lie_bing_zuan_trait::LieBingZuanTrait::refresh_speed_flag_state(
            state, side_idx,
        );
        // ADR-042 基建：入场标记在特性分发之后置位（供「首次入场」类特性判定，
        // 如结晶水——首个入场事件时该标志仍为 false）
        if let Some(pet) = state.sides.get_mut(side_idx).and_then(|s| s.pets.get_mut(pet_idx)) {
            pet.ever_entered_battle = true;
        }
        // ADR-042 基建：登场状态派发（观测者效应「月陨星状态登场」等）——
        // 技能置入 pending_entry_state_by_side，入场时写入入场精灵 traitBuffs
        // 具名标记（同木桶戏法模式）后清除。
        if let Some(state_name) = state.pending_entry_state_by_side[side_idx].take() {
            let entering_name = state.sides[side_idx].pets[pet_idx].spec.name.clone();
            state.sides[side_idx].pets[pet_idx]
                .trait_buffs
                .insert(state_name.clone(), 1);
            state.add_log(format!(
                "    [登场状态] {} 以「{}」状态登场",
                entering_name, state_name
            ));
        }
        self.mark_trait_triggered(state, side_idx);

        // 2. 留守方的"对方换入"特性（仅主动换入时触发）
        if entry_type == EntryType::Active {
            let opponent_idx = 1 - side_idx;
            if let Some(t) = self.trait_of(state, opponent_idx) {
                let mut ctx = EngineContext::new_status(state, opponent_idx).with_rules(&self.registry.rules);
                t.on_opponent_switch_in(&mut ctx, opponent_idx, pet_idx);
            }
            self.mark_trait_triggered(state, opponent_idx);
            // 烈冰钻（ADR-304）：对手换入 → 己方速度标记按新敌方携带面刷新
            super::traits::lie_bing_zuan_trait::LieBingZuanTrait::refresh_speed_flag_state(
                state,
                opponent_idx,
            );
        }
    }

    fn on_switch_out(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        state.phase_context.inherited_on_exit = false;
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_switch_out(&mut ctx, side_idx, old_pet_idx, new_pet_idx);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    /// 对手换出 → 通知我方留守精灵（如"孤傲"继承对手 buff）。
    ///
    /// 查询我方（1 - opponent_side_idx）的特性，而非对手的特性。
    fn on_opponent_switch_out(
        &self,
        state: &mut BattleState,
        opponent_side_idx: usize,
        old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        let my_side_idx = 1 - opponent_side_idx;
        if let Some(t) = self.trait_of(state, my_side_idx) {
            let mut ctx = EngineContext::new_status(state, my_side_idx).with_rules(&self.registry.rules);
            t.on_opponent_switch_out(&mut ctx, opponent_side_idx, old_pet_idx, new_pet_idx);
        }
        self.mark_trait_triggered(state, my_side_idx);
    }

    /// 对手换出后、状态清除后触发（用户确认 2026-07-29 方案 A2）。
    ///
    /// 与 [on_opponent_switch_out] 同模式：通知我方留守精灵。
    fn on_opponent_switch_out_after_clear(
        &self,
        state: &mut BattleState,
        opponent_side_idx: usize,
        old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        let my_side_idx = 1 - opponent_side_idx;
        if let Some(t) = self.trait_of(state, my_side_idx) {
            let mut ctx = EngineContext::new_status(state, my_side_idx).with_rules(&self.registry.rules);
            t.on_opponent_switch_out_after_clear(&mut ctx, opponent_side_idx, old_pet_idx, new_pet_idx);
        }
        self.mark_trait_triggered(state, my_side_idx);
    }

    /// 同侧其他精灵换出时，遍历同侧所有存活精灵（排除离场方）调用其特性。
    ///
    /// 实现说明（用户确认 2026-07-26）：
    /// - 遍历范围含场上和场下存活精灵（不限于场下）
    /// - 排除离场方 old_pet_idx（其自身特性已由 on_switch_out 触发）
    /// - 用 resolve_by_name 查询指定精灵的特性（而非 currentPet 的特性）
    fn on_ally_switch_out(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        // Collect trait names first to avoid borrow conflicts
        let entries: Vec<(usize, Option<String>)> = state.sides[side_idx].pets.iter().enumerate()
            .filter(|(pet_idx, pet)| *pet_idx != old_pet_idx && !pet.fainted)
            .map(|(pet_idx, pet)| (pet_idx, pet.spec.trait_name.clone()))
            .collect();
        for (pet_idx, trait_name) in entries {
            if let Some(t) = trait_name.as_deref().and_then(|name| self.registry.resolve(name)) {
                let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
                t.on_ally_switch_out(&mut ctx, side_idx, pet_idx, old_pet_idx, new_pet_idx);
            }
        }
    }

    /// 迅捷特性/技能检查（2.4）。
    ///
    /// 1. 先查询特性迅捷（飓风/暴食/快锤/翼轴）
    /// 2. 特性未返回迅捷 → 检查技能自带迅捷（翼击/龙卷风等 isSwift 技能）
    fn check_swift(&self, state: &BattleState, side_idx: usize) -> Option<SwiftResult> {
        let pet = state.sides[side_idx].current_pet();

        // 回放观测抑制（session_replay_driver 写入的临时标记，生产恒无）：
        // 协议换人动作未带 swiftSkillId ⇒ 本回合实际未释放迅捷；不得由引擎
        // 自行在技能面里扫出 isSwift 技能补放。375124 T17 铁证：雪之巨人换入，
        // 技能面含 龙卷风(index9, isSwift)，但协议 switch 无 swiftSkillId，观测
        // 未用龙卷风（仅结晶水+挨打）；旧自动迅捷多出 65 伤害 only_engine。
        if pet.trait_buffs.contains_key("_obsNoAutoSwift") {
            return None;
        }

        // 1. 先查询特性迅捷
        if let Some(t) = self.trait_of(state, side_idx) {
            let trait_result = t.check_swift(state, side_idx);
            if trait_result.is_some() {
                // 特性迅捷触发，消费入场标记（避免下回合误触发技能自带迅捷）
                // 注意：pet 是 &PetBattleState，不可变，标记消费由引擎层处理
                return trait_result;
            }
        }

        // 2. 特性未返回迅捷 → 检查技能自带迅捷
        // _activeSwitchEntry 标记由 SwitchPhaseResolver 在主动换人入场后设置，
        // 仅主动换人入场当回合存在（首回合首发/阵亡换入不设置）。
        if !pet.trait_buffs.contains_key(ACTIVE_SWITCH_ENTRY_KEY) {
            return None;
        }
        // 入场回合守卫（与特性侧 check_swift 的 `burst_entry_turn == state.turn`
        // 同口径）：标记在「入场当回合未释放任何迅捷」时会残留到下回合，若不校验
        // 入场回合，未换人的回合也会被自动释放迅捷（永久迅捷特性放大该风险——
        // CORR-BATTLE-060）。`burst_entry_turn` 由换人阶段与完整返场同步写入。
        if pet.burst_entry_turn != state.turn {
            return None;
        }

        // 遍历 runtimeSkills（携带覆写 + 追加技，与动作/结算索引空间同源）找第一个
        // isSwift（或被授予迅捷，ADR-042）且**冷却就绪/能量足够**的技能。
        // 2026-12-25（CORR-BATTLE-014 已登记缺口收口）：①索引改用 runtime 槽位序
        // （旧实现用 spec.skills 简化序，授予技/覆盖面错位）；②冷却就绪校验：
        // 任意技能在 `skill_cooldowns` 中不可自动释放；防御类迅捷技（风墙等）另需
        // 防御技能共享冷却就绪（上回合用过防御技且无壁垒豁免时全防御技不可用）。
        let defense_locked = pet.used_defense_last_turn && !pet.defense_override_next_turn;
        for (i, skill) in pet.runtime_skills_refs().into_iter().enumerate() {
            // 迅捷来源：①技能自带 is_swift；②一次性授予 is_swift_granted（ADR-042，
            // 释放后消费）；③**永久**授予（起飞加速/相争，首次使用后常驻、释放不消费，
            // 存于 PetBattleState.permanent_swift_skill_names，跨换人存活）。
            let granted_swift = pet.permanent_swift_skill_names.contains(&skill.name)
                || pet
                    .skill_overrides
                    .get(&skill.name)
                    .map(|o| o.is_swift_granted)
                    .unwrap_or(false);
            if !skill.is_swift && !granted_swift {
                continue;
            }
            if pet.skill_cooldowns.contains_key(&skill.name) {
                continue;
            }
            if skill.is_defense() && defense_locked {
                continue;
            }
            // 有效能耗 = 原始能耗 - 特性减免等，不低于 0
            let effective_cost = (skill.energy_cost).max(0);
            if pet.energy < effective_cost {
                continue;
            }
            return Some(SwiftResult { skill_index: i as i32 });
        }

        None
    }

    fn on_before_skill_damage(
        &self,
        state: &mut BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        if let Some(t) = self.trait_of(state, attacker_idx) {
            let mut ctx = EngineContext::new(state, attacker_idx, defender_idx).with_rules(&self.registry.rules);
            t.on_before_skill_damage(&mut ctx, attacker_idx, defender_idx, skill);
        }
        self.mark_trait_triggered(state, attacker_idx);
    }

    fn on_opponent_released(&self, state: &mut BattleState, actor: usize, skill: &BattleSkillSpec) {
        let opponent = state.opponent_index(actor);
        if let Some(t) = self.trait_of(state, opponent) {
            t.on_opponent_released(&mut EngineContext::new_status(state, opponent).with_rules(&self.registry.rules), actor, skill);
        }
    }

    fn on_self_skill_used(&self, state: &mut BattleState, side_idx: usize, skill: &BattleSkillSpec) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_self_skill_used(&mut ctx, side_idx, skill);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn on_after_skill_damage(
        &self,
        state: &mut BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        type_modifier: f64,
        effective_cost: i32,
        defender_defeated: bool,
        actual_damage: i32,
    ) {
        // 1. 出战精灵自身特性
        if let Some(t) = self.trait_of(state, attacker_idx) {
            let countered = state.phase_context.counter_success_side == Some(attacker_idx)
                && !state.phase_context.is_extra_burst_execution;
            let mut ctx = EngineContext::new(state, attacker_idx, defender_idx).with_rules(&self.registry.rules);
            t.on_after_skill_damage(
                &mut ctx,
                attacker_idx,
                defender_idx,
                skill,
                type_modifier,
                effective_cost,
                defender_defeated,
                actual_damage,
            );
            if countered { t.on_counter_resolved(&mut ctx, attacker_idx, skill); }
        }
        self.mark_trait_triggered(state, attacker_idx);

        // 2. 遍历攻击方同侧场下精灵，派发 on_ally_after_skill_damage
        // 先收集特性名，避免借用冲突
        let current_idx = state.sides[attacker_idx].current_idx;
        let entries: Vec<(usize, Option<String>)> = state.sides[attacker_idx].pets.iter().enumerate()
            .filter(|(i, pet)| *i != current_idx && !pet.fainted)
            .map(|(i, pet)| (i, pet.spec.trait_name.clone()))
            .collect();
        for (i, trait_name) in entries {
            if let Some(t) = trait_name.as_deref().and_then(|name| self.registry.resolve(name)) {
                let mut ctx = EngineContext::new(state, attacker_idx, defender_idx).with_rules(&self.registry.rules);
                t.on_ally_after_skill_damage(
                    &mut ctx, attacker_idx, i, defender_idx, skill, type_modifier,
                );
            }
        }
    }

    fn on_after_damage_taken(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        damage: i32,
        type_modifier: f64,
        hit_count: i32,
    ) -> Option<CounterAttack> {
        self.trait_of(state, defender_idx).and_then(|t| {
            t.on_after_damage_taken(
                state,
                attacker_idx,
                defender_idx,
                skill,
                damage,
                type_modifier,
                hit_count,
            )
        })
    }

    fn on_after_taking_damage_mut(
        &self,
        state: &mut BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        damage: i32,
        type_modifier: f64,
        hit_count: i32,
    ) {
        if let Some(t) = self.trait_of(state, defender_idx) {
            t.on_after_taking_damage_mut(
                state,
                attacker_idx,
                defender_idx,
                skill,
                damage,
                type_modifier,
                hit_count,
            );
        }
        self.mark_trait_triggered(state, defender_idx);
    }

    fn on_faint(&self, state: &mut BattleState, side_idx: usize, fainted_pet: &PetBattleState) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_faint(&mut ctx, side_idx, fainted_pet);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn get_life_loss_reduction_on_faint(&self, state: &BattleState, side_idx: usize) -> i32 {
        self.trait_of(state, side_idx)
            .map(|t| t.get_life_loss_reduction_on_faint(state, side_idx))
            .unwrap_or(0)
    }

    fn get_opponent_life_loss_extra_on_faint(
        &self,
        state: &BattleState,
        killer_idx: usize,
        fainted_idx: usize,
        source: DamageSource,
    ) -> i32 {
        self.trait_of(state, killer_idx)
            .map(|t| t.get_opponent_life_loss_extra_on_faint(state, killer_idx, fainted_idx, source))
            .unwrap_or(0)
    }

    fn get_revive_hp(
        &self,
        state: &BattleState,
        side_idx: usize,
        fainted_pet: &PetBattleState,
    ) -> Option<i32> {
        // 使用 resolve_by_name 而非 trait_of：阵亡精灵不是 currentPet
        self.resolve_by_name(fainted_pet.spec.trait_name.as_deref())
            .and_then(|t| t.get_revive_hp(state, side_idx, fainted_pet))
    }

    fn energy_cap_for(&self, pet: &PetBattleState) -> i32 {
        pet.spec
            .trait_name
            .as_deref()
            .and_then(|name| self.registry.resolve(name))
            .map(|t| t.energy_cap())
            .unwrap_or(self.registry.rules.param_i32(510, 10))
    }

    fn is_trait_buff_permanent(&self, trait_name: &str) -> bool {
        self.registry
            .resolve(trait_name)
            .map(|t| t.is_permanent())
            .unwrap_or(false)
    }

    fn get_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        // 隐藏状态清除检测（引擎在技能伤害计算前调用本方法）
        let _pet = state.sides[side_idx].current_pet();
        // 注意：pet 为不可变引用，隐藏状态清除由引擎层处理

        self.trait_of(state, side_idx)
            .map(|t| t.get_power_modifier(state, side_idx, skill))
            .unwrap_or(0.0)
    }

    fn grants_burst(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> bool {
        self.trait_of(state, side_idx)
            .map(|t| t.grants_burst(state, side_idx, skill))
            .unwrap_or(false)
    }

    fn on_burst_triggered(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        let enemy_idx = state.opponent_index(side_idx);
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new(state, side_idx, enemy_idx).with_rules(&self.registry.rules);
            t.on_burst_triggered(&mut ctx, side_idx, skill);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn get_power_percent_delta(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        self.trait_of(state, side_idx)
            .map(|t| t.get_power_percent_delta(state, side_idx, skill))
            .unwrap_or(0.0)
    }

    /// 逐特性归因（ADR-334 伤害推演）：按 [`trait_names_of`] 的同一顺序逐条查询，
    /// 之和 == [`Self::get_power_percent_delta`]（CompositeTrait 以「逐特性求和」聚合）。
    fn get_power_percent_delta_breakdown(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Vec<(String, f64)> {
        trait_names_of(state, side_idx)
            .into_iter()
            .filter_map(|name| {
                let t = self.registry.resolve(&name)?;
                let delta = t.get_power_percent_delta(state, side_idx, skill);
                (delta != 0.0).then_some((name, delta))
            })
            .collect()
    }

    /// 逐特性归因（威力修正通道），契约同上。
    fn get_power_modifier_breakdown(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Vec<(String, f64)> {
        trait_names_of(state, side_idx)
            .into_iter()
            .filter_map(|name| {
                let t = self.registry.resolve(&name)?;
                let delta = t.get_power_modifier(state, side_idx, skill);
                (delta != 0.0).then_some((name, delta))
            })
            .collect()
    }

    fn get_fixed_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        self.trait_of(state, side_idx)
            .map(|t| t.get_fixed_power_modifier(state, side_idx, skill))
            .unwrap_or(0)
    }

    fn get_conditional_stat_bonus(
        &self,
        state: &BattleState,
        side_idx: usize,
        stat: &str,
    ) -> f64 {
        // 骰子面板加成（「游戏的本质」S5，ADR-303）：字段级全局账本 → 双方在场
        // 精灵查询型生效（与特性条件被动同通道累加；在此单点聚合，全部经
        // hooks 的属性调用点自动生效）。
        let dice = state.dice_stat_bonus(side_idx, stat);
        let trait_bonus = self
            .trait_of(state, side_idx)
            .map(|t| {
                t.get_conditional_stat_bonus_with_state(
                    state,
                    side_idx,
                    state.sides[side_idx].current_pet(),
                    stat,
                )
            })
            .unwrap_or(0.0);
        trait_bonus + dice
    }

    fn get_passive_bonus_label(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Option<String> {
        self.trait_of(state, side_idx).and_then(|t| {
            t.get_passive_bonus_label(state, side_idx, state.sides[side_idx].current_pet())
        })
    }

    fn get_hit_count(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 己方在场连击数覆盖（无差别过滤/强制过滤；ADR-561 实测：仅作用于持有者
        // 所在侧——129706/317184 中泥吼牙/吸泥鸥在敌方场上时，我方攻击观测仍是
        // 单段/原连击数，而持有者己方攻击才固定为 2 段）。
        if let Some(holder_side_state) = state.sides.get(side_idx) {
            if !holder_side_state.current_pet().fainted && !holder_side_state.skip_to_end {
                if let Some(t) = self.trait_of(state, side_idx) {
                    if let Some(override_val) = t.get_hit_count_override(state, side_idx, skill) {
                        return override_val.max(1).min(999);
                    }
                }
            }
        }

        // 原逻辑：攻击方特性连击数 + buffs 连击增减
        let trait_hit_count = self
            .trait_of(state, side_idx)
            .map(|t| t.get_hit_count(state, side_idx, skill))
            .unwrap_or_else(|| skill.max_hits.unwrap_or(1).max(1));
        // 注意：buffs 连击增减由引擎层聚合，此处仅返回特性基础值
        trait_hit_count.max(1).min(self.registry.rules.param_i32(528, 999))
    }

    /// 只读诊断（ADR-434 特性生效点）：逐特性 × 六维列出**非中性**的条件加成。
    ///
    /// 与 [`Self::get_conditional_stat_bonus`] 同源（后者是「总和」，这里摊开成「谁贡献了多少」），
    /// 供回放对拍与协议 `et=9` 的特性触发链路比对——这是「引擎侧真正生效的信号」，
    /// 不是 UI 高亮标记（C31 已证后者不可用）。
    fn explain_stat_bonus(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Vec<(String, String, f64)> {
        const STATS: [&str; 6] = [
            "attack",
            "magic_attack",
            "defense",
            "magic_defense",
            "speed",
            "hp",
        ];
        let mut out = Vec::new();
        let pet = state.sides[side_idx].current_pet();
        for name in trait_names_of(state, side_idx) {
            let Some(t) = self.registry.resolve(&name) else { continue };
            for stat in STATS {
                let value = t.get_conditional_stat_bonus_with_state(state, side_idx, pet, stat);
                if value.abs() > 1e-9 {
                    out.push((name.clone(), stat.to_string(), value));
                }
            }
        }
        out
    }

    fn get_priority_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill_index: Option<i32>,
    ) -> i32 {
        self.trait_of(state, side_idx)
            .map(|t| t.get_priority_modifier(state, side_idx, skill_index))
            .unwrap_or(0)
    }

    fn get_type_modifier_override(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        original_modifier: f64,
    ) -> Option<f64> {
        self.trait_of(state, defender_idx).and_then(|t| {
            t.get_type_modifier_override(state, attacker_idx, defender_idx, skill, original_modifier)
        })
    }

    fn get_incoming_damage_modifier(
        &self,
        state: &BattleState,
        defender_idx: usize,
        attack_type: &str,
        source: DamageSource,
        effective_cost: i32,
    ) -> f64 {
        self.trait_of(state, defender_idx)
            .map(|t| {
                t.get_incoming_damage_modifier(
                    state, defender_idx, attack_type, source, effective_cost,
                )
            })
            .unwrap_or(1.0)
    }

    fn get_opponent_energy_cost_increase(
        &self,
        state: &BattleState,
        defender_idx: usize,
    ) -> i32 {
        self.trait_of(state, defender_idx)
            .map(|t| t.get_opponent_energy_cost_increase(state, defender_idx))
            .unwrap_or(0)
    }

    fn get_self_cost_increase(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        self.trait_of(state, attacker_idx)
            .map(|t| t.get_self_cost_increase(state, attacker_idx, skill))
            .unwrap_or(0)
    }

    fn get_granted_qiao_bian_scope(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<QiaoBianScope> {
        // 齐鸣 grants a team-wide named target. A native skill scope was checked first.
        if skill.r#type == "bug" && skill.name != "虫鸣" &&
            state.sides[attacker_idx].pets.iter().any(|p| !p.fainted &&
                (p.spec.trait_name.as_deref() == Some("齐鸣") ||
                 p.stolen_trait_names.iter().any(|n| n == "齐鸣"))) {
            return Some(QiaoBianScope { special: Some("bugSong".into()), ..Default::default() });
        }
        // No allocation for the normal non-morphing path. Only active holders
        // can grant 换碟 / 魔术帽. Attacker first to keep side reversal symmetric.
        for side_idx in [attacker_idx, 1 - attacker_idx] {
            let pet = state.sides[side_idx].current_pet();
            if pet.fainted { continue; }
            for name in pet.spec.trait_name.iter().chain(&pet.stolen_trait_names) {
                if let Some(scope) = self.registry.resolve(name).and_then(|t|
                    t.get_granted_qiao_bian_scope(state, side_idx, attacker_idx, skill)) {
                    return Some(scope);
                }
            }
        }
        None
    }

    fn get_energy_cost_change_multiplier(
        &self,
        state: &BattleState,
        attacker_idx: usize,
    ) -> f64 {
        self.trait_of(state, attacker_idx)
            .map(|t| t.get_energy_cost_change_multiplier(state, attacker_idx))
            .unwrap_or(1.0)
    }

    fn on_turn_end(&self, state: &mut BattleState, side_idx: usize) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_turn_end(&mut ctx, side_idx);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn get_poison_tick_extra_count(&self, state: &BattleState, ticked_side_idx: usize) -> i32 {
        let mut total = 0;
        for side_idx in 0..2 {
            if let Some(t) = self.trait_of(state, side_idx) {
                total += t.get_poison_tick_extra_count(state, ticked_side_idx);
            }
        }
        total
    }

    fn on_leader_transform(&self, state: &mut BattleState, side_idx: usize) {
        if self.registry.rules.season6.is_some() {
            crate::season6::leaders::transform(state, side_idx);
        }
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_leader_transform(&mut ctx, side_idx);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn on_energy_gained(&self, state: &mut BattleState, side_idx: usize, amount: i32) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_energy_gained(&mut ctx, side_idx, amount);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn on_healed(&self, state: &mut BattleState, side_idx: usize, requested: i32, actual: i32) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_healed(&mut ctx, side_idx, requested, actual);
        }
    }

    fn on_before_life_steal_heal(
        &self,
        state: &BattleState,
        side_idx: usize,
        incoming_amount: i32,
    ) -> bool {
        self.trait_of(state, side_idx)
            .map(|t| t.on_before_life_steal_heal(state, side_idx, incoming_amount))
            .unwrap_or(false)
    }

    /// 通用回复前拦截查询：委托当前精灵特性的 [Trait::on_before_heal]。
    ///
    /// 典型应用："戏耍" — 自己无法回复生命，任意 heal 前拦截并转为对敌方伤害。
    fn on_before_heal(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        incoming_amount: i32,
    ) -> bool {
        if let Some(t) = self.trait_of(state, side_idx) {
            return t.on_before_heal(state, side_idx, incoming_amount);
        }
        false
    }

    /// 能量获得/生命回复拦截回调注入（覆盖引擎非 trait hook 路径）。
    ///
    /// 对齐 Dart `withEnergyAndHealCallback`：在 [action] 执行期间将
    /// [BattleState::heal_hook_side] 激活为 [side_idx]，使引擎回复助手
    /// （`BattleEngine::heal_with_interception` / `gain_energy_with_interception`）
    /// 对该方执行完整拦截链：
    /// - [on_before_heal]（戏耍拦截所有来源回复）
    /// - [on_before_life_steal_heal]（吸血拦截，仅 is_life_steal）
    /// - [on_healed]（系统发育/贪得无厌等回复后通知）
    /// - [on_energy_gained]（系统发育等能量获得后通知）
    ///
    /// 仅激活指定方（[side_idx]）：指定方是可能获得能量/回复的一方，
    /// 对方在此场景不获得能量/回复，无需注入。
    ///
    /// 阵亡精灵跳过注入（直接执行 action），与 Dart 行为一致。
    fn with_energy_and_heal_callback(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        action: &mut dyn FnMut(&mut BattleState),
    ) {
        if state.sides[side_idx].current_pet().fainted {
            action(state);
            return;
        }
        let prev = state.heal_hook_side;
        state.heal_hook_side = Some(side_idx);
        action(state);
        state.heal_hook_side = prev;
    }

    fn on_opponent_status_applied(
        &self,
        state: &mut BattleState,
        my_side_idx: usize,
        status_type: StatusType,
        stacks: i32,
    ) {
        if let Some(t) = self.trait_of(state, my_side_idx) {
            let mut ctx = EngineContext::new_status(state, my_side_idx).with_rules(&self.registry.rules);
            t.on_opponent_status_applied(&mut ctx, my_side_idx, status_type, stacks);
        }
        self.mark_trait_triggered(state, my_side_idx);
    }

    /// 能力等级（buffs）增益观察回调（对齐 Dart `withStatBuffCallback`，P0-1 接线）。
    ///
    /// 在 [action] 前后快照双方当前精灵 buffs 层数，结束后把「某方精灵的正向增益」
    /// 依次分派：
    /// 1. 该方自身特性 `on_stat_buff_gained`（营养液泡等可对该条目追加层数放大）；
    /// 2. 放大后重读层数差，再通知对方（1 - side）特性 `on_opponent_stat_buff_gained`
    ///    （衡量等，携带放大后的 delta）。
    ///
    /// 设计说明（实际实现效果）：仅正向变化（delta > 0）通知；与
    /// [Self::with_status_callback] 同为「段后差分」，特性内部再改 buffs（放大）不会递归。
    fn with_stat_buff_callback(&self, state: &mut BattleState, action: &mut dyn FnMut(&mut BattleState)) {
        use crate::models::buff::{BuffKey, BuffPolarity};
        use std::collections::HashMap;

        // Fast path for ordinary battles. No buffs are cloned when neither
        // side has an observer. Include layered traits acquired during play.
        let watches = |name: &str| matches!(name, "营养液泡" | "衡量" | "王子的诺言");
        if !state.sides.iter().any(|side| {
            let p = side.current_pet();
            p.spec.trait_name.as_deref().is_some_and(watches) ||
                p.stolen_trait_names.iter().any(|name| watches(name))
        }) {
            action(state);
            return;
        }
        let snap = |state: &BattleState| -> [HashMap<BuffKey, (i32, BuffPolarity)>; 2] {
            std::array::from_fn(|s| state.sides[s].current_pet().buffs.iter()
                .map(|(k, e)| (k.clone(), (e.stacks, e.polarity))).collect())
        };
        let before = snap(state);
        action(state);
        // Freeze the delta set before firing any effects. In particular an
        // opponent's 衡量 copy cannot trigger a second copy in this batch.
        let after = snap(state);
        for gained_side in 0..2 {
            let mut gained: Vec<(BuffKey, i32)> = after[gained_side]
                .iter()
                .filter_map(|(k, &(s, polarity))| {
                    let prev = before[gained_side]
                        .get(k)
                        .map(|(stacks, _)| *stacks)
                        .unwrap_or(0);
                    // 只有正面极性层数上升才算「获得增益」；Negative 层数
                    // 上升属于「获得减益」，交给下方负向差分。
                    let is_positive = matches!(
                        polarity,
                        BuffPolarity::Positive | BuffPolarity::Permanent
                    );
                    (is_positive && s > prev).then(|| (k.clone(), s - prev))
                })
                .collect();
            if gained.is_empty() {
                continue;
            }
            gained.sort_by_cached_key(|(k, _)| format!("{:?}", k));
            for (key, delta) in gained {
                // 供特性使用的 key 标签：Typed 用 buff_type 的 Debug 名（对齐 apply_buff_delta 匹配分支）
                let label = match &key {
                    BuffKey::Typed { buff_type, .. } => format!("{:?}", buff_type),
                    other => format!("{:?}", other),
                };
                // 1. 自身特性（可放大）
                if !state.sides[gained_side].current_pet().fainted {
                    if let Some(t) = self.trait_of(state, gained_side) {
                        let mut ctx = EngineContext::new_status(state, gained_side).with_rules(&self.registry.rules);
                        t.on_stat_buff_gained(&mut ctx, gained_side, &label, delta);
                    }
                    self.mark_trait_triggered(state, gained_side);
                }
                // 2. 放大后重读 → 通知对方特性
                let now = state.sides[gained_side]
                    .current_pet()
                    .buffs
                    .get(&key)
                    .map(|e| e.stacks)
                    .unwrap_or(0);
                let amplified = now
                    - before[gained_side]
                        .get(&key)
                        .map(|(stacks, _)| *stacks)
                        .unwrap_or(0);
                let observer_side = 1 - gained_side;
                if amplified > 0 && !state.sides[observer_side].current_pet().fainted {
                    if let Some(t) = self.trait_of(state, observer_side) {
                        let mut ctx = EngineContext::new_status(state, observer_side).with_rules(&self.registry.rules);
                        t.on_opponent_stat_buff_gained(&mut ctx, observer_side, &label, amplified);
                    }
                    self.mark_trait_triggered(state, observer_side);
                }
            }
        }

        // ── 负向差分（2026-10-23：王子的诺言需要「获得减益」通知）──
        // Receiving a debuff includes the very first negative entry. A dispel
        // that only removes a positive buff is not a debuff application.
        for lost_side in 0..2 {
            if state.sides[lost_side].current_pet().fainted { continue; }
            let mut lost: Vec<(BuffKey, i32)> = after[lost_side].iter()
                .filter_map(|(key, &(now, polarity))| {
                    if !matches!(polarity, BuffPolarity::Negative) { return None; }
                    let prev = match before[lost_side].get(key) {
                        Some((value, BuffPolarity::Negative)) => value.abs(),
                        _ => 0,
                    };
                    (now.abs() > prev).then(|| (key.clone(), now.abs() - prev))
                }).collect();
            lost.sort_by_cached_key(|(k, _)| format!("{:?}", k));
            for (key, amount) in lost {
                let label = match &key {
                    BuffKey::Typed { buff_type, .. } => format!("{:?}", buff_type),
                    other => format!("{:?}", other),
                };
                if let Some(t) = self.trait_of(state, lost_side) {
                    let mut ctx = EngineContext::new_status(state, lost_side).with_rules(&self.registry.rules);
                    t.on_stat_buff_lost(&mut ctx, lost_side, &label, amount);
                }
                self.mark_trait_triggered(state, lost_side);
                let observer_side = 1 - lost_side;
                if !state.sides[observer_side].current_pet().fainted {
                    if let Some(t) = self.trait_of(state, observer_side) {
                        let mut ctx = EngineContext::new_status(state, observer_side).with_rules(&self.registry.rules);
                        t.on_opponent_stat_buff_lost(&mut ctx, observer_side, &label, amount);
                    }
                    self.mark_trait_triggered(state, observer_side);
                }
            }
        }
    }

    /// 状态附加观察回调（对齐 Dart `withStatusCallback`，P0-1 接线）。
    ///
    /// 在 [action] 执行前后快照双方当前精灵的状态列表，结束后把「某方精灵
    /// 新增 / 层数提升的状态」分派给观察方（1 - 承受方）当前精灵特性：
    /// `on_opponent_status_applied`（毒牙 / 抓到你了 / 捉迷藏 / 加个雪球等）。
    ///
    /// 设计说明（实际实现效果）：
    /// - 采用「段后差分」而非 Dart 的「addStatus 即时回调注入」，天然避免特性
    ///   内部再次 add_status（毒牙 +2 层等）导致的无限递归；
    /// - 承受方或观察方当前精灵已阵亡时跳过分派（对齐 Dart 注入时跳过阵亡精灵）；
    /// - 本方法须包裹**叶子效果段**使用（请勿嵌套，嵌套会造成重复分派）；
    /// - **来源闸（ADR-108 P0-1）**：仅当观察方 == 施法方（`attacker_idx`）时分派
    ///   ——「持有者方自身技能/特性直接施加」的状态才触发观察特性（捉迷藏/
    ///   抓到你了用户口径：天气施加不触发、受方自挂不触发）。旧行为不区分来源，
    ///   既有观察特性（毒牙等）的触发全部来自己方施加，加闸零影响。
    fn with_status_callback(&self, state: &mut BattleState, attacker_idx: usize, action: &mut dyn FnMut(&mut BattleState)) {
        use crate::models::status_effect::{StatusEffect, StatusType};
        use std::collections::HashMap;

        let before: Vec<Vec<StatusEffect>> = (0..2)
            .map(|s| state.sides[s].current_pet().status_effects.clone())
            .collect();
        action(state);
        for received_side in 0..2 {
            let after = &state.sides[received_side].current_pet().status_effects;
            let mut gained: HashMap<StatusType, i32> = HashMap::new();
            for e in after {
                let prev = before[received_side]
                    .iter()
                    .find(|be| be.r#type == e.r#type)
                    .map(|be| be.stacks)
                    .unwrap_or(0);
                if e.stacks > prev {
                    gained.insert(e.r#type, e.stacks - prev);
                }
            }
            let observer_side = 1 - received_side;
            // 来源闸：观察方必须 == 施法方（受方自挂状态不通知对侧特性）
            if observer_side != attacker_idx {
                continue;
            }
            if gained.is_empty()
                || state.sides[observer_side].current_pet().fainted
                || state.sides[received_side].current_pet().fainted
            {
                continue;
            }
            for (status_type, stacks) in gained {
                self.on_opponent_status_applied(state, observer_side, status_type, stacks);
            }
        }
    }

    fn on_opponent_status_tick(
        &self,
        state: &mut BattleState,
        my_side_idx: usize,
        opponent_side_idx: usize,
        status_type: StatusType,
        damage: i32,
    ) {
        if let Some(t) = self.trait_of(state, my_side_idx) {
            let mut ctx = EngineContext::new_status(state, my_side_idx).with_rules(&self.registry.rules);
            t.on_opponent_status_tick(
                &mut ctx, my_side_idx, opponent_side_idx, status_type, damage,
            );
        }
        self.mark_trait_triggered(state, my_side_idx);
    }

    fn on_burn_tick(
        &self,
        state: &BattleState,
        side_idx: usize,
        current_stacks: i32,
        default_decayed_stacks: i32,
    ) -> i32 {
        self.trait_of(state, side_idx)
            .map(|t| t.on_burn_tick(state, side_idx, current_stacks, default_decayed_stacks))
            .unwrap_or(default_decayed_stacks)
    }

    fn get_extra_starfall_stacks(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        defender_idx: usize,
    ) -> i32 {
        self.trait_of(state, attacker_idx)
            .map(|t| t.get_extra_starfall_stacks(state, attacker_idx, defender_idx))
            .unwrap_or(0)
    }

    fn get_meteor_consumption_count(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        meteor_stacks: i32,
    ) -> i32 {
        self.trait_of(state, attacker_idx)
            .map(|t| t.get_meteor_consumption_count(state, attacker_idx, defender_idx, meteor_stacks))
            .unwrap_or(meteor_stacks)
    }

    fn get_skill_type_override(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<String> {
        self.trait_of(state, attacker_idx)
            .and_then(|t| t.get_skill_type_override(state, attacker_idx, skill))
    }

    fn on_energy_shortfall(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        effective_cost: i32,
        shortfall: i32,
    ) -> bool {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_energy_shortfall(&mut ctx, side_idx, effective_cost, shortfall)
        } else {
            false
        }
    }

    fn on_before_fatal_damage(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        defender_idx: usize,
        incoming_damage: i32,
        source: DamageSource,
    ) -> bool {
        self.trait_of(state, defender_idx)
            .map(|t| {
                t.on_before_fatal_damage(state, attacker_idx, defender_idx, incoming_damage, source)
            })
            .unwrap_or(false)
    }

    fn retains_hp_on_fatal_damage(&self, state: &BattleState, defender_idx: usize) -> bool {
        self.trait_of(state, defender_idx)
            .map(|t| t.retains_hp_on_fatal_damage(state, defender_idx))
            .unwrap_or(false)
    }

    fn on_fatal_damage_immunized(
        &self,
        state: &mut BattleState,
        attacker_idx: usize,
        defender_idx: usize,
    ) {
        // 免疫/保留1血生效方的副作用回调：写每场1次标记、对攻击方施加灼烧等
        if let Some(t) = self.trait_of(state, defender_idx) {
            let mut ctx = EngineContext::new_status(state, defender_idx).with_rules(&self.registry.rules);
            t.on_fatal_damage_immunized(&mut ctx, defender_idx, attacker_idx);
        }
        self.mark_trait_triggered(state, defender_idx);
    }

    fn on_counter_success(&self, state: &mut BattleState, side_idx: usize) {
        // 1. 出战精灵自身特性
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_counter_success(&mut ctx, side_idx);
        }
        self.mark_trait_triggered(state, side_idx);

        // 2. 遍历同侧场下精灵，派发 on_ally_counter_success
        // 先收集特性名，避免借用冲突
        let current_idx = state.sides[side_idx].current_idx;
        let entries: Vec<(usize, Option<String>)> = state.sides[side_idx].pets.iter().enumerate()
            .filter(|(i, pet)| *i != current_idx && !pet.fainted)
            .map(|(i, pet)| (i, pet.spec.trait_name.clone()))
            .collect();
        for (i, trait_name) in entries {
            if let Some(t) = trait_name.as_deref().and_then(|name| self.registry.resolve(name)) {
                let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
                t.on_ally_counter_success(&mut ctx, side_idx, i);
            }
        }
    }

    fn on_interrupt_enemy(
        &self,
        state: &mut BattleState,
        my_side_idx: usize,
        enemy_side_idx: usize,
        enemy_skill_index: i32,
    ) {
        if let Some(t) = self.trait_of(state, my_side_idx) {
            let mut ctx = EngineContext::new_status(state, my_side_idx).with_rules(&self.registry.rules);
            t.on_interrupt_enemy(&mut ctx, my_side_idx, enemy_side_idx, enemy_skill_index);
        }
        self.mark_trait_triggered(state, my_side_idx);
    }

    fn should_force_switch_after_action(&self, state: &BattleState, side_idx: usize) -> bool {
        self.trait_of(state, side_idx)
            .map(|t| t.should_force_switch_after_action(state, side_idx))
            .unwrap_or(false)
    }

    fn should_new_pet_skip_to_end_after_action(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> bool {
        self.trait_of(state, side_idx)
            .map(|t| t.should_new_pet_skip_to_end_after_action(state, side_idx))
            .unwrap_or(true)
    }

    fn should_force_switch_at_turn_end(&self, state: &BattleState, side_idx: usize) -> bool {
        self.trait_of(state, side_idx)
            .map(|t| t.should_force_switch_at_turn_end(state, side_idx))
            .unwrap_or(false)
    }

    fn check_bench_switch_in_at_turn_end(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Option<usize> {
        // 遍历场下存活精灵
        for (pet_idx, pet) in state.sides[side_idx].pets.iter().enumerate() {
            if pet_idx == state.sides[side_idx].current_idx {
                continue;
            }
            if pet.fainted {
                continue;
            }
            if let Some(t) = pet
                .spec
                .trait_name
                .as_deref()
                .and_then(|name| self.registry.resolve(name))
            {
                if t.should_switch_in_at_turn_end(state, side_idx, pet_idx) {
                    return Some(pet_idx);
                }
            }
        }
        None
    }

    fn get_turn_end_trigger_count_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> i32 {
        self.trait_of(state, side_idx)
            .map(|t| t.get_turn_end_trigger_count_modifier(state, side_idx))
            .unwrap_or(0)
    }

    fn notify_opponent_skill_used(
        &self,
        state: &mut BattleState,
        opponent_side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        let my_side_idx = 1 - opponent_side_idx;
        // 先收集特性名（主特性 + 叠加窃取特性），避免借用冲突
        let current_idx = state.sides[my_side_idx].current_idx;
        let entries: Vec<(usize, Vec<String>)> = state.sides[my_side_idx].pets.iter().enumerate()
            .filter(|(pet_idx, pet)| *pet_idx != current_idx && !pet.fainted)
            .map(|(pet_idx, pet)| {
                let mut names = Vec::new();
                if let Some(n) = pet.spec.trait_name.as_deref() {
                    if !n.is_empty() {
                        names.push(n.to_string());
                    }
                }
                for n in &pet.stolen_trait_names {
                    if !names.contains(n) {
                        names.push(n.clone());
                    }
                }
                (pet_idx, names)
            })
            .collect();
        for (pet_idx, names) in entries {
            for name in names {
                if let Some(t) = self.registry.resolve(&name) {
                    let mut ctx = EngineContext::new_status(state, my_side_idx).with_rules(&self.registry.rules);
                    t.on_opponent_skill_used_from_bench(
                        &mut ctx, my_side_idx, pet_idx, opponent_side_idx, skill,
                    );
                }
            }
        }
    }

    fn notify_opponent_switch_in(&self, state: &mut BattleState, opponent_side_idx: usize) {
        let my_side_idx = 1 - opponent_side_idx;
        // 先收集特性名（主特性 + 叠加窃取特性），避免借用冲突
        let current_idx = state.sides[my_side_idx].current_idx;
        let entries: Vec<(usize, Vec<String>)> = state.sides[my_side_idx].pets.iter().enumerate()
            .filter(|(pet_idx, pet)| *pet_idx != current_idx && !pet.fainted)
            .map(|(pet_idx, pet)| {
                let mut names = Vec::new();
                if let Some(n) = pet.spec.trait_name.as_deref() {
                    if !n.is_empty() {
                        names.push(n.to_string());
                    }
                }
                for n in &pet.stolen_trait_names {
                    if !names.contains(n) {
                        names.push(n.clone());
                    }
                }
                (pet_idx, names)
            })
            .collect();
        for (pet_idx, names) in entries {
            for name in names {
                if let Some(t) = self.registry.resolve(&name) {
                    let mut ctx = EngineContext::new_status(state, my_side_idx).with_rules(&self.registry.rules);
                    t.on_opponent_switch_in_from_bench(&mut ctx, my_side_idx, pet_idx, opponent_side_idx);
                }
            }
        }
    }

    fn on_pre_transmission(&self, state: &mut BattleState, side_idx: usize) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_pre_transmission(&mut ctx, side_idx);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn on_after_transmission(&self, state: &mut BattleState, side_idx: usize) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_after_transmission(&mut ctx, side_idx);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn get_transmission_overrides(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Option<std::collections::HashMap<i32, i32>> {
        self.trait_of(state, side_idx)
            .and_then(|t| t.get_transmission_overrides(state, side_idx))
    }

    fn can_use_any_skill_while_charging(&self, state: &BattleState, side_idx: usize) -> bool {
        self.trait_of(state, side_idx)
            .map(|t| t.can_use_any_skill_while_charging(state, side_idx))
            .unwrap_or(false)
    }

    fn is_skill_slot_disabled(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill_index: i32,
    ) -> bool {
        self.trait_of(state, side_idx)
            .map(|t| t.is_skill_slot_disabled(state, side_idx, skill_index))
            .unwrap_or(false)
    }

    fn on_enter_charging_state(&self, state: &mut BattleState, side_idx: usize) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_enter_charging_state(&mut ctx, side_idx);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn get_granted_skill_choice(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<SkillChoiceGrant> {
        self.trait_of(state, side_idx)
            .and_then(|t| t.get_granted_skill_choice(state, side_idx, skill))
    }

    fn apply_granted_choice_status_effect(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.apply_granted_choice_status_effect(&mut ctx, side_idx, skill, choice);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn apply_granted_choice_after_damage(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        result: &DamageResult,
        choice: SkillChoice,
    ) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new(state, side_idx, defender_idx).with_rules(&self.registry.rules);
            t.apply_granted_choice_after_damage(&mut ctx, side_idx, defender_idx, skill, result, choice);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn on_choice_skill_used(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        if let Some(t) = self.trait_of(state, side_idx) {
            let mut ctx = EngineContext::new_status(state, side_idx).with_rules(&self.registry.rules);
            t.on_choice_skill_used(&mut ctx, side_idx, skill, choice);
        }
        self.mark_trait_triggered(state, side_idx);
    }

    fn get_extra_choice_to_trigger(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) -> Option<SkillChoice> {
        self.trait_of(state, side_idx)
            .and_then(|t| t.get_extra_choice_to_trigger(state, side_idx, skill, choice))
    }

    fn should_cooldown_skill(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> bool {
        self.trait_of(state, side_idx)
            .map(|t| t.should_cooldown_skill(state, side_idx, skill))
            .unwrap_or(false)
    }

    fn snow_freeze_replacement_mark_stacks(
        &self,
        state: &BattleState,
        side_idx: usize,
    ) -> Option<i32> {
        // 环天顶弧语义：「回合结束**敌方**不会获得冻结」——判定查的是持有者
        // （side_idx 的对方）的特性，改写落在 side_idx 侧。
        let holder_side = state.opponent_index(side_idx);
        self.trait_of(state, holder_side)
            .and_then(|t| t.turn_end_snow_replacement_mark_stacks(state, holder_side))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// P0 回归（ADR-202 B3 复盘）：`Box<dyn AbilityHooks>` 的 blanket impl 必须
    /// 转发 `on_self_skill_used`——此前漏转发，生产路径（skill_phase_resolver 经
    /// `engine.ability_hooks` 即 Box 调用）静默走空默认实现，储备金/沙滩节拍/
    /// 虫草多糖三特性不会触发（直调 trait 方法的单测无法暴露此缺陷）。
    /// **维护约定：AbilityHooks 每新增方法，`impl<T: ?Sized> AbilityHooks for Box<T>`
    /// 必须同步补转发。**
    #[test]
    fn box_dyn_dispatch_forwards_on_self_skill_used() {
        let hooks: Box<dyn AbilityHooks> =
            Box::new(TraitAwareHooks::new(TraitRegistry::default_registry()));
        let mut state = crate::BattleState::default();
        for i in 0..2 {
            let mut side = crate::BattleSide::default();
            side.pets.push(crate::models::pet_battle_state::PetBattleState::new(
                crate::models::battle_pet_spec::BattlePetSpec {
                    name: format!("p{i}"),
                    trait_name: if i == 0 { Some("储备金".to_string()) } else { None },
                    ..Default::default()
                },
                i,
                100,
                10,
                10,
            ));
            side.current_idx = 0;
            state.sides.push(side);
        }
        let gather = crate::models::battle_skill_spec::BattleSkillSpec {
            name: "聚能".to_string(),
            ..Default::default()
        };
        hooks.on_self_skill_used(&mut state, 0, &gather);
        assert_eq!(
            state.sides[0].current_pet().trait_buffs.get("储备金_待结算"),
            Some(&1),
            "经 Box<dyn AbilityHooks> 派发必须触达储备金（blanket 转发回归）"
        );
    }

    use crate::engine::effect_context::EffectContext;
    
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::BattleState;
    

    /// 测试用特性：on_switch_in 记录调用。  
    struct TestSwitchInTrait;
    impl Trait for TestSwitchInTrait {
        fn on_switch_in(
            &self,
            _ctx: &mut dyn EffectContext,
            _side_idx: usize,
            _pet_idx: usize,
            _entry_type: EntryType,
        ) {
        }
        fn on_opponent_switch_in(
            &self,
            _ctx: &mut dyn EffectContext,
            _my_side_idx: usize,
            _opponent_pet_idx: usize,
        ) {
        }
    }

    /// 测试用特性：on_opponent_switch_out 记录调用。
    struct TestOpponentSwitchOutTrait;
    impl Trait for TestOpponentSwitchOutTrait {
        fn on_opponent_switch_out(
            &self,
            _ctx: &mut dyn EffectContext,
            _opponent_side_idx: usize,
            _old_pet_idx: usize,
            _new_pet_idx: usize,
        ) {
        }
    }

    /// 测试用特性：on_ally_switch_out 记录调用。
    struct TestAllySwitchOutTrait;
    impl Trait for TestAllySwitchOutTrait {
        fn on_ally_switch_out(
            &self,
            _ctx: &mut dyn EffectContext,
            _my_side_idx: usize,
            _my_pet_idx: usize,
            _old_pet_idx: usize,
            _new_pet_idx: usize,
        ) {
        }
    }

    fn make_test_state() -> BattleState {
        crate::test_helpers::test_helpers::create_test_battle_state()
    }

    #[test]
    fn test_trait_of_nonexistent() {
        let reg = TraitRegistry::new();
        let hooks = TraitAwareHooks::new(reg);
        let state = make_test_state();
        assert!(hooks.trait_of(&state, 0).is_none());
    }

    #[test]
    fn test_mark_trait_triggered_on_hook() {
        // P1-2b：特性 effect hook 后应标记当前出战精灵 instanceId（对齐 Dart markTraitTriggered）；
        // 无特性（spec.trait_name 空）不标记。
        let reg = TraitRegistry::new();
        let hooks = TraitAwareHooks::new(reg);
        let mut state = make_test_state();

        // 无特性：hook 触发不标记（避免 UI 错误高亮「生效」）。
        hooks.on_turn_start(&mut state, 0);
        assert!(state.pets_triggered_trait_this_turn.is_empty());

        // 赋予当前出战精灵特性名 → 同一 hook 标记其 instance_id。
        let id = state.sides[0].current_pet().instance_id;
        state.sides[0].current_pet_mut().spec.trait_name = Some("任意特性".to_string());
        hooks.on_turn_start(&mut state, 0);
        assert!(state.pets_triggered_trait_this_turn.contains(&id));
    }

    #[test]
    fn test_on_switch_in_triggers_both_sides() {
        let mut reg = TraitRegistry::new();
        reg.register("test", Box::new(TestSwitchInTrait));
        let hooks = TraitAwareHooks::new(reg);
        let mut state = make_test_state();
        // 没有 trait_name 的精灵，不会触发任何特性
        hooks.on_switch_in(&mut state, 0, 0, EntryType::Active);
        hooks.on_switch_in(&mut state, 0, 0, EntryType::Faint);
        hooks.on_switch_in(&mut state, 0, 0, EntryType::Initial);
    }

    #[test]
    fn test_on_opponent_switch_out_queries_my_side() {
        let mut reg = TraitRegistry::new();
        reg.register("test", Box::new(TestOpponentSwitchOutTrait));
        let hooks = TraitAwareHooks::new(reg);
        let mut state = make_test_state();
        // opponent_side_idx = 0 → my_side_idx = 1
        hooks.on_opponent_switch_out(&mut state, 0, 0, 1);
        // opponent_side_idx = 1 → my_side_idx = 0
        hooks.on_opponent_switch_out(&mut state, 1, 0, 1);
    }

    #[test]
    fn test_on_ally_switch_out_skips_leaving_pet() {
        let mut reg = TraitRegistry::new();
        reg.register("test", Box::new(TestAllySwitchOutTrait));
        let hooks = TraitAwareHooks::new(reg);
        let mut state = make_test_state();
        // 空队伍，不会触发任何特性
        hooks.on_ally_switch_out(&mut state, 0, 0, 1);
    }

    #[test]
    fn test_check_swift_no_trait() {
        let reg = TraitRegistry::new();
        let hooks = TraitAwareHooks::new(reg);
        let state = make_test_state();
        assert!(hooks.check_swift(&state, 0).is_none());
    }

    /// 2026-12-25：迅捷自动释放的冷却门（CORR-BATTLE-014 登记缺口收口）：
    /// 技能在 `skill_cooldowns` 中 / 防御类迅捷技遇防御共享冷却 ⇒ 不触发；
    /// 索引按 runtime 槽位序（carried_skills_override / 追加技与结算同源）。
    #[test]
    fn check_swift_respects_cooldown_and_runtime_index() {
        use crate::models::battle_skill_spec::BattleSkillSpec;
        let hooks = TraitAwareHooks::new(TraitRegistry::default_registry());
        let mut state = make_test_state();
        state.turn = 3;
        let skill = |name: &str, cat: &str, swift: bool, cost: i32| BattleSkillSpec {
            id: name.to_string(),
            name: name.to_string(),
            power: 0,
            r#type: "flying".to_string(),
            category: cat.to_string(),
            energy_cost: cost,
            is_swift: swift,
            ..Default::default()
        };
        {
            let pet = state.sides[0].current_pet_mut();
            pet.spec.skills = vec![skill("风墙", "defense", true, 2)];
            pet.energy = 10;
            pet.trait_buffs.insert("_activeSwitchEntry".to_string(), 1);
            pet.burst_entry_turn = 3;
        }
        assert_eq!(
            hooks.check_swift(&state, 0).map(|r| r.skill_index),
            Some(0),
            "无冷却时风墙可自动释放"
        );
        // 技能冷却中 → 不自动释放
        state.sides[0]
            .current_pet_mut()
            .skill_cooldowns
            .insert("风墙".to_string(), 1);
        assert!(hooks.check_swift(&state, 0).is_none(), "风墙冷却中不得自动释放");
        // 冷却就绪但上回合用了防御技（共享冷却锁）→ 防御类迅捷技不可用
        state.sides[0].current_pet_mut().skill_cooldowns.clear();
        state.sides[0].current_pet_mut().used_defense_last_turn = true;
        assert!(hooks.check_swift(&state, 0).is_none(), "防御共享冷却锁定防御类迅捷技");
        // 壁垒豁免（defense_override_next_turn）→ 可用
        state.sides[0].current_pet_mut().defense_override_next_turn = true;
        assert_eq!(hooks.check_swift(&state, 0).map(|r| r.skill_index), Some(0));
        // runtime 槽序：carried_skills_override 中的迅捷技按 runtime 下标返回
        {
            let pet = state.sides[0].current_pet_mut();
            pet.used_defense_last_turn = false;
            pet.defense_override_next_turn = false;
            pet.carried_skills_override = Some(vec![
                skill("普通技", "status", false, 1),
                skill("飞羽", "status", true, 1),
            ]);
        }
        assert_eq!(
            hooks.check_swift(&state, 0).map(|r| r.skill_index),
            Some(1),
            "迅捷索引应取 runtime 槽位序而非 spec.skills 简化序"
        );
    }

    #[test]
    fn test_get_hit_count_override() {
        let mut reg = TraitRegistry::new();
        // 注册一个提供 hit_count_override 的特性
        struct OverrideHitCountTrait;
        impl Trait for OverrideHitCountTrait {
            fn get_hit_count_override(
                &self,
                _state: &BattleState,
                _side_idx: usize,
                _skill: &BattleSkillSpec,
            ) -> Option<i32> {
                Some(5)
            }
        }
        reg.register("override", Box::new(OverrideHitCountTrait));
        let hooks = TraitAwareHooks::new(reg);
        let state = make_test_state();
        // 没有 trait_name 的精灵，不会触发覆盖
        assert_eq!(
            hooks.get_hit_count(&state, 0, &BattleSkillSpec::default()),
            1
        );
    }

    /// ADR-561：连击数覆盖（无差别过滤/强制过滤）只作用于持有者所在侧。
    /// 旧实现遍历双方场上特性，敌方持有「无差别过滤」会把我方单段攻击翻成 2 段。
    #[test]
    fn hit_count_override_only_applies_to_holders_own_side() {
        let hooks = TraitAwareHooks::new(TraitRegistry::default_registry());
        let mut state = make_test_state();
        // 无差别过滤只覆盖连击技（ADR-566：非连击技返回 None，保留原 1 段）。
        let skill = BattleSkillSpec { is_combo: true, ..Default::default() };
        state.sides[1].current_pet_mut().spec.trait_name = Some("无差别过滤".to_string());

        assert_eq!(
            hooks.get_hit_count(&state, 0, &skill),
            1,
            "敌方持有无差别过滤不得改我方攻击段数"
        );
        assert_eq!(
            hooks.get_hit_count(&state, 1, &skill),
            2,
            "持有者己方攻击固定为 2 段"
        );

        state.sides[1].current_pet_mut().fainted = true;
        assert_eq!(hooks.get_hit_count(&state, 1, &skill), 1, "阵亡持有者不生效");
    }

    #[test]
    fn test_get_poison_tick_extra_count() {
        let reg = TraitRegistry::new();
        let hooks = TraitAwareHooks::new(reg);
        let state = make_test_state();
        assert_eq!(hooks.get_poison_tick_extra_count(&state, 0), 0);
    }

    #[test]
    fn test_check_bench_switch_in_at_turn_end_empty() {
        let reg = TraitRegistry::new();
        let hooks = TraitAwareHooks::new(reg);
        let state = make_test_state();
        assert!(hooks.check_bench_switch_in_at_turn_end(&state, 0).is_none());
    }

    #[test]
    fn test_notify_opponent_skill_used_empty() {
        let reg = TraitRegistry::new();
        let hooks = TraitAwareHooks::new(reg);
        let mut state = make_test_state();
        hooks.notify_opponent_skill_used(&mut state, 0, &BattleSkillSpec::default());
    }

    #[test]
    fn test_notify_opponent_switch_in_empty() {
        let reg = TraitRegistry::new();
        let hooks = TraitAwareHooks::new(reg);
        let mut state = make_test_state();
        hooks.notify_opponent_switch_in(&mut state, 0);
    }

    #[test]
    fn test_get_granted_qiao_bian_scope_empty() {
        let reg = TraitRegistry::new();
        let hooks = TraitAwareHooks::new(reg);
        let state = make_test_state();
        assert!(hooks
            .get_granted_qiao_bian_scope(&state, 0, &BattleSkillSpec::default())
            .is_none());
    }

    #[test]
    fn test_get_transmission_overrides_empty() {
        let reg = TraitRegistry::new();
        let hooks = TraitAwareHooks::new(reg);
        let state = make_test_state();
        assert!(hooks.get_transmission_overrides(&state, 0).is_none());
    }

    #[test]
    fn test_get_granted_skill_choice_empty() {
        let reg = TraitRegistry::new();
        let hooks = TraitAwareHooks::new(reg);
        let state = make_test_state();
        assert!(hooks
            .get_granted_skill_choice(&state, 0, &BattleSkillSpec::default())
            .is_none());
    }

    #[test]
    fn test_get_extra_choice_to_trigger_empty() {
        let reg = TraitRegistry::new();
        let hooks = TraitAwareHooks::new(reg);
        let state = make_test_state();
        assert!(hooks
            .get_extra_choice_to_trigger(&state, 0, &BattleSkillSpec::default(), SkillChoice::Light)
            .is_none());
    }
}
