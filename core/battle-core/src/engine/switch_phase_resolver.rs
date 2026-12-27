use crate::models::battle_action::BattleAction;
use crate::models::battle_state::BattleState;

use super::battle_engine::BattleEngine;

/// 换人阶段解析器（2.3）。
///
/// 负责：
/// - 双方换人判定（速度快先换）
/// - 换出前触发 onSwitchOut
/// - 换入后触发 onSwitchIn
/// - 检查阵亡 → 扣生命格 → 检查胜负
pub struct SwitchPhaseResolver;

impl SwitchPhaseResolver {
    /// 执行换人阶段。
    ///
    /// 返回 true 表示已分胜负。
    pub fn resolve(state: &mut BattleState, engine: &BattleEngine, actions: &[BattleAction; 2]) -> bool {
        let result = Self::phase_switch(state, engine, actions);
        // Snapshot existing locks. The last locked turn includes all skill and end-turn exits.
        for (i,side) in state.sides.iter().enumerate() {
            let n = side.current_pet().switch_lock_turns;
            state.phase_context.locks_at_switch[i] = (n > 0).then_some((side.current_idx,n));
        }
        result
    }

    /// 阶段 2.3：换人。
    ///
    /// 规则：
    /// - 换人阶段独立于先手级，不受 priority 影响
    /// - 双方都换人时，速度快的一方先换
    /// - 换出前触发 onSwitchOut + 清除非印记负面状态
    /// - 换入后触发 onSwitchIn（入场效果特性）
    /// - 换人后检查阵亡（入场效果可能致死）
    fn phase_switch(state: &mut BattleState, engine: &BattleEngine, actions: &[BattleAction; 2]) -> bool {
        state.set_phase("2.3", "2.3 换人阶段");

        // 收集双方换人意图
        let mut switch_intents: Vec<(usize, usize)> = Vec::new(); // (side_idx, target_idx)
        for i in 0..2 {
            if state.sides[i].skip_to_end {
                continue;
            }
            match &actions[i] {
                BattleAction::SwitchPet { pet_index, .. } => {
                    // 禁足检查（switch_lock_turns > 0，石锁/流沙）：无法主动换人。
                    // 与 Dart 引擎语义一致：禁足同时阻止主动换人与技能效果脱离。
                    if state.sides[i].current_pet().switch_lock_turns > 0 {
                        state.add_log(format!(
                            "  {} {} 处于禁足状态，无法主动换人（剩余{}回合）",
                            state.sides[i].player_name(),
                            state.sides[i].current_pet().spec.name,
                            state.sides[i].current_pet().switch_lock_turns
                        ));
                        continue;
                    }
                    switch_intents.push((i, *pet_index));
                }
                _ => {}
            }
        }

        if switch_intents.is_empty() {
            state.add_log("  双方均无换人意图".to_string());
            return false;
        }

        // 按速度排序，速度快先换（实时速度含buff+印记，对齐 Dart toPetStats().speed）
        if switch_intents.len() == 2 {
            let a = switch_intents[0].0;
            let b = switch_intents[1].0;
            let speed_a = engine.effective_speed(state, a);
            let speed_b = engine.effective_speed(state, b);
            if speed_b > speed_a {
                switch_intents.swap(0, 1);
            } else if speed_a == speed_b {
                // 同速随机（2026-10-05 修订 v3）：对局种子驱动（rng_seed 绑定层播种，
                // 实战真实随机；旧 turn+实例ID 哈希局内可推算，CORR-BATTLE-001 修订）。
                // 站点盐 0x5EED_0002（与技能阶段同速判定独立分流）。
                let seed = crate::engine::pseudo_random::mix_seed(state, 0x5EED_0002);
                if seed % 2 == 1 {
                    switch_intents.swap(0, 1);
                }
            }
        }

        // 双方换人时记录先后判定与速度对决明细（对齐 Dart
        // switch_phase_resolver.dart:156-167：换人先后恒由速度决定，
        // hadPriorityDecision=false；明细供客户端校准场下精灵速度）。
        if switch_intents.len() == 2 {
            state.skill_first_idx_this_turn = Some(switch_intents[0].0);
            state.had_priority_decision_this_turn = false;
            state.speed_duel_pet_ids_this_turn = Some(vec![
                state.sides[0].current_pet().spec.id.clone(),
                state.sides[1].current_pet().spec.id.clone(),
            ]);
            state.speed_duel_speeds_this_turn = Some(vec![
                engine.effective_speed(state, 0),
                engine.effective_speed(state, 1),
            ]);
        }

        for &(side_idx, target_idx) in &switch_intents {
            let old_idx = state.sides[side_idx].current_idx;

            // 边界检查（使用索引访问避免持有引用）
            if target_idx == old_idx {
                state.add_log(format!("  {} 换人目标与当前相同，跳过", state.sides[side_idx].player_name()));
                continue;
            }
            if target_idx >= state.sides[side_idx].pets.len() {
                state.add_log(format!("  {} 换人目标越界：{}，跳过", state.sides[side_idx].player_name(), target_idx));
                continue;
            }
            if !state.sides[side_idx].pets[target_idx].is_active_combatant() {
                state.add_log(format!("  {} 目标精灵已倒下或为未确定占位槽，跳过", state.sides[side_idx].player_name()));
                continue;
            }

            // 阶段E-4（规则A，2026-11-20 用户裁定）：主动换人目标必须是
            // BattleSide::switch_in_candidates 的成员——单一实现覆盖三向限制：
            // ①随机宠在场⇒只能换回持有者；②普通队友在场⇒随机宠不可换入；
            // ③持有者（方舟）阵亡⇒随机宠永久锁死。此前此处只写①且与
            // legal_action_generator 各一份，refresh/脱离路径全缺（口径漂移根因）。
            // 阵亡换人走 faint_handler 的候选过滤（faint_switch_candidates），不经此处。
            if !state.sides[side_idx].switch_in_candidates().contains(&target_idx) {
                let cur_name = state.sides[side_idx].pets[old_idx].spec.name.clone();
                state.add_log(format!(
                    "  {} {} 换人目标 {} 违反随机精灵交换限制，跳过",
                    state.sides[side_idx].player_name(),
                    cur_name,
                    target_idx
                ));
                continue;
            }

            // 执行换人
            if Self::perform_switch_out_and_in(state, engine, side_idx, old_idx, target_idx) {
                return true;
            }
        }

        false
    }

    /// 执行单个精灵的下场+入场核心流程。
    fn perform_switch_out_and_in(state: &mut BattleState, engine: &BattleEngine, side_idx: usize, old_idx: usize, new_idx: usize) -> bool {
        let ability_hooks = engine.ability_hooks.as_ref();

        // 1. 触发下场钩子（使用索引访问避免持有引用）
        let was_charging = state.sides[side_idx].pets[old_idx].charging_skill_index.is_some();
        if !was_charging {
            ability_hooks.on_switch_out(state, side_idx, old_idx, new_idx);
            ability_hooks.on_opponent_switch_out(state, side_idx, old_idx, new_idx);
            // 队友换出通知（审计 M8 修复：CORR-BATTLE-012 终扫只补了安可路径，
            // 普通换人——最高频路径——漏派发；对齐 Dart switch_phase_resolver.dart:313，
            // 「瞳中倒影」等队友换出特性在此消费）
            ability_hooks.on_ally_switch_out(state, side_idx, old_idx, new_idx);
            // 阶段3.6：被动监听技能下场钩子
            engine.skill_effect_registry.invoke_switch_out(state, side_idx, old_idx);
        }

        // 1.5 清除旧精灵状态（对齐 Dart clearTraitBuffs + clearDefaultBuffs）
        // 换人清除所有非印记状态：traitBuffs/buffs/冷却/覆写/一次性标记。
        // 永久增益（permanent_buffs/permanent_debuffs）保留；**永久特性增益
        // （is_permanent 特性的 trait_buffs 层数：爆燃/蓄电池/超级电池/指挥家/
        // 三鼓作气/渗透/恶魔的晚宴）按 Dart keepPredicate 一并保留**。
        let old_pet = &mut state.sides[side_idx].pets[old_idx];
        old_pet.clear_trait_buffs(&|name| ability_hooks.is_trait_buff_permanent(name), false);
        old_pet.clear_default_buffs();
        // 换人清除可清异常状态（CORR-BATTLE-012 补接，对齐 Dart clearDebuffs
        // 调用点 switch_phase_resolver.dart:326）：中毒/灼烧/寄生/麻痹清，
        // 冻结/眩晕保留（permanentDebuffs 语义）。
        old_pet.clear_switch_clearable_statuses();

        // 1.6 暗涌印记离场效果（CORR-BATTLE-012 接线，对齐 Dart 时序
        // onSwitchOut → applyDarkSurgeOnSwitchOut → onSwitchIn）：持有方精灵
        // 离场时，每层让更换入场的精灵获得随机 5 种各 -1 属性减益；印记常驻
        // 不消耗。
        crate::engine::mark_effect_resolver::MarkEffectResolver::apply_dark_surge_on_switch_out(
            state, side_idx, new_idx,
        );

        // 2. 执行换人
        let old_name = state.sides[side_idx].current_pet().spec.name.clone();
        state.sides[side_idx].current_idx = new_idx;
        let new_name = state.sides[side_idx].current_pet().spec.name.clone();
        state.add_log(format!(
            "  {} 换人: {} → {} (HP:{}/{})",
            state.sides[side_idx].player_name(),
            old_name,
            new_name,
            state.sides[side_idx].current_pet().current_hp,
            state.sides[side_idx].current_pet().max_hp
        ));

        // 3. 应用继承 buff（走 stat-buff-gained 回调：营养液泡等「获得增益额外+2层」
        //    对吉利丁片等离场继承双防 buff 同样生效；446769 T1 电弧 目标双防
        //    2层→4层(+40%)，旧直接写 buffs 绕过特性导致伤害 47 vs 40）
        state.sides[side_idx].apply_inherited_damage_reduction();
        ability_hooks.with_stat_buff_callback(state, &mut |battle| {
            battle.sides[side_idx].apply_inherited_switch_in_buff();
        });
        state.sides[side_idx].apply_inherited_stat_buffs();

        // 3.5 on_opponent_switch_out_after_clear（对齐 Dart switch_phase_resolver L366，P0-1 接线）
        // 时序：换出清理（clear_trait_buffs/clear_default_buffs）全部完成后、入场特性前触发；
        // 仅非蓄力换出（蓄力免疫离场效果，对齐 Dart `if (!wasCharging)`）。
        // 实际实现效果：「下黑手」等留守方观察型特性在对方主动换人后对新入场精灵生效。
        if !was_charging {
            ability_hooks.on_opponent_switch_out_after_clear(state, side_idx, old_idx, new_idx);
        }

        // 4. 记录本回合换人标记（P1-1：此前只 clear 不 insert → 砂石冲撞/转圈圈恒不触发）
        state.switched_in_this_turn.insert(side_idx);

        // 4.1 P1-5：主动换人入场设置迅捷可用标记（isSwift 技能迅捷的检查前提）。
        // 仅主动换人设置（对齐 Dart SwitchPhaseResolver）；首回合首发/阵亡换入不设置；
        // 换出时 clear_trait_buffs 自动清除；check_swift 触发后一次性消费（见 skill_phase_resolver）。
        state.sides[side_idx]
            .current_pet_mut()
            .trait_buffs
            .insert("_activeSwitchEntry".to_string(), 1);

        // 4.5 触发入场钩子
        ability_hooks.on_switch_in(state, side_idx, new_idx, crate::abilities::r#trait::EntryType::Active);
        // 通知「对方场下精灵：敌方更换了精灵」（对齐 Dart switch_phase_resolver 同款调用）
        ability_hooks.notify_opponent_switch_in(state, side_idx);
        // 阶段3.6：被动监听技能入场钩子（落雷等在入场时叠加威力）
        engine.skill_effect_registry.invoke_initial_entry(state, side_idx, state.turn);

        // 5. 记录迸发入场回合
        state.sides[side_idx].current_pet_mut().burst_entry_turn = state.turn;

        // 5.5 入场印记结算（CORR-BATTLE-012 接线，对齐 Dart applySwitchInMarks：
        // 仅普通换人触发，阵亡/强制换人不触发）：棘刺入场扣血 / 降灵入场扣能 /
        // 蓄电记录入场回合号。棘刺致死由下方步骤 6 标准阵亡结算接管。
        crate::engine::mark_effect_resolver::MarkEffectResolver::apply_switch_in_marks(
            state, side_idx,
        );

        // 6. 检查阵亡（入场效果可能致死）
        if engine.faint_handler.process_faints(state, &[side_idx, state.opponent_index(side_idx)]) {
            return true;
        }

        false
    }

    /// 协议观测到的主动换人（旧宠存活 → 新宠上场）：按普通换人阶段**同一实现**补齐
    /// 换出/清理/继承/入场钩子（含 `invoke_initial_entry` 落雷 +40、`_activeSwitchEntry`
    /// 迅捷标记、`on_opponent_switch_out` 孤傲/下黑手响应等）。
    ///
    /// 为什么存在（2026-12-25 定因）：收束驱动在 step 前先注入 `activeNames`，引擎
    /// `current_idx` 已被切到新宠；随后 step 里的 `SwitchPet` 因 target == current 被
    /// `phase_switch` 跳过 ⇒ 整段换人阶段钩子从不触发。协议已裁定换人事实，本入口只补
    /// 执行引擎换人语义（不做合法性/速度排序，排序由调用方按 `effective_speed` 处理
    /// 双方同回合换人）。
    ///
    /// 返回 `true` = 入场效果导致阵亡/暂停（`process_faints` 已处理）。
    pub fn apply_observed_active_switch(
        state: &mut BattleState,
        engine: &BattleEngine,
        side_idx: usize,
        old_idx: usize,
        new_idx: usize,
    ) -> bool {
        Self::perform_switch_out_and_in(state, engine, side_idx, old_idx, new_idx)
    }

    /// 分离式脱离的**下场阶段**（对齐 Dart `performDetachedSwitchOut`，
    /// isInstantSelfSwitch=true）。
    ///
    /// 由技能阶段步骤 9.6 消费 `pending_detached_switch_out` 后调用：
    /// - 禁足（switch_lock_turns > 0）→ 脱离失效（不设标记，精灵留在场上）
    /// - 下场钩子全派发（onSwitchOut / onOpponentSwitchOut / onAllySwitchOut /
    ///   invokeSwitchOut）
    /// - 清非永久（可清异常状态 + clearTraitBuffs【保留 skillOverrides：
    ///   同一只精灵返场，永久技能累积不丢】+ clearDefaultBuffs）
    /// - **重设三个标记**（clearTraitBuffs 会把它们清掉，对齐 Dart 注释）：
    ///   isOffField（脱离期状态 tick/天气跳过）+ pendingReturnThisTurn（回合末返场）
    ///   + pendingDetachedSwitchIn（返场走完整入场流程）
    ///
    /// 与安可的区别：安可脱离+返场瞬时完成；分离式脱离只做下场，返场在回合末。
    /// 返回 true = 本路径不产生胜负（保留签名对称性）。
    pub fn perform_detached_switch_out(
        state: &mut BattleState,
        engine: &BattleEngine,
        side_idx: usize,
    ) -> bool {
        let ability_hooks = engine.ability_hooks.as_ref();
        let current_idx = state.sides[side_idx].current_idx;
        let name = state.sides[side_idx].pets[current_idx].spec.name.clone();

        // 禁足检查（对齐 Dart 阶段8：阻止所有技能/特性触发的脱离）
        let lock = state.sides[side_idx].pets[current_idx].switch_lock_turns;
        if lock > 0 {
            state.add_log(format!(
                "  {} 处于禁足状态（剩余{}回合），分离式脱离失效",
                name, lock
            ));
            return false;
        }

        state.add_log(format!("    {} 分离式脱离战场（下场阶段）", name));

        // 下场钩子（洁癖等换出特性 / 孤傲等对手响应 / 队友换出通知 / 落雷等被动监听）
        ability_hooks.on_switch_out(state, side_idx, current_idx, current_idx);
        ability_hooks.on_opponent_switch_out(state, side_idx, current_idx, current_idx);
        ability_hooks.on_ally_switch_out(state, side_idx, current_idx, current_idx);
        engine
            .skill_effect_registry
            .invoke_switch_out(state, side_idx, current_idx);

        // 清除非永久（isInstantSelfSwitch=true：保留 skillOverrides + 巧变能耗名单处理）
        let pet = &mut state.sides[side_idx].pets[current_idx];
        pet.clear_switch_clearable_statuses();
        // keep_skill_overrides = true：同一只精灵返场——保留 skillOverrides 与
        // 「下回合」一次性字段，仅移除巧变引入条目（函数内处理，对齐 Dart）
        pet.clear_trait_buffs(&|name| ability_hooks.is_trait_buff_permanent(name), true);
        pet.clear_default_buffs();

        // 重设标记（clear_trait_buffs 已清空 → 供回合末 apply_pending_return 检测）
        let pet = &mut state.sides[side_idx].pets[current_idx];
        pet.is_off_field = true;
        pet.pending_return_this_turn = true;
        pet.pending_detached_switch_in = true;
        false
    }

    /// 安可瞬时自换（CORR-BATTLE-012 批E-① 补实，对齐 Dart
    /// `performInstantSwitchOutAndIn`，isInstantSelfSwitch=true）：
    /// 同一只精灵完成一次完整「下场+入场」周期（old_idx == new_idx）。
    ///
    /// - 下场：onSwitchOut / onOpponentSwitchOut / invokeSwitchOut +
    ///   清非永久（可清异常状态 / clearTraitBuffs【保留 skillOverrides：
    ///   落雷 powerDelta 等永久技能累积不丢，Dart 安可专属口径】/ clearDefaultBuffs）
    /// - 入场：onSwitchIn(Active) + applySwitchInMarks + burstEntryTurn +
    ///   invokeInitialEntry
    /// - 跳过（对齐 Dart）：换人日志与 SwitchEvent、继承 buff、
    ///   switchedInThisTurn、notifyOpponentSwitchIn（精灵未实际更换）
    ///
    /// 返回 true = 入场效果致死且已分胜负（由调用方传播）。
    pub fn perform_instant_switch_out_and_in(
        state: &mut BattleState,
        engine: &BattleEngine,
        side_idx: usize,
    ) -> bool {
        if state.sides[side_idx].current_pet().switch_lock_turns > 0 {
            state.add_log("  禁足阻止即时脱离".to_string());
            return false;
        }
        let ability_hooks = engine.ability_hooks.as_ref();
        let current_idx = state.sides[side_idx].current_idx;

        // 下场钩子（洁癖等换出特性 / 孤傲等对手响应 / 技能被动监听）
        ability_hooks.on_switch_out(state, side_idx, current_idx, current_idx);
        ability_hooks.on_opponent_switch_out(state, side_idx, current_idx, current_idx);
        // 队友换出通知（CORR-BATTLE-012 终扫补接，对齐 Dart
        // switch_phase_resolver.dart:313 普通换人同样派发 onAllySwitchOut）
        ability_hooks.on_ally_switch_out(state, side_idx, current_idx, current_idx);
        engine
            .skill_effect_registry
            .invoke_switch_out(state, side_idx, current_idx);

        // 清除非永久（keepSkillOverrides=true，安可专属口径）：
        // skillOverrides 与「下回合」一次性字段由 clear_trait_buffs 内部按
        // keep_skill_overrides=true 保留（含巧变引入条目的定向移除）
        let pet = &mut state.sides[side_idx].pets[current_idx];
        pet.clear_switch_clearable_statuses();
        pet.clear_trait_buffs(&|name| ability_hooks.is_trait_buff_permanent(name), true);
        pet.clear_default_buffs();

        // 暗涌印记离场效果（审计矩阵#4：安可"下场+入场"对齐 Dart
        // _performSwitchOutPhase 同样触发 applyDarkSurgeOnSwitchOut）
        crate::engine::mark_effect_resolver::MarkEffectResolver::apply_dark_surge_on_switch_out(
            state, side_idx, current_idx,
        );
        // 迅捷入场标记（审计矩阵#9：对齐 Dart _performSwitchInPhase 无条件设置，
        // 安可返场当回合 isSwift 技能可用）
        state.sides[side_idx]
            .current_pet_mut()
            .trait_buffs
            .insert("_activeSwitchEntry".to_string(), 1);

        // 入场钩子（含对方响应如"下黑手"）
        ability_hooks.on_switch_in(
            state,
            side_idx,
            current_idx,
            crate::abilities::r#trait::EntryType::Active,
        );
        // 入场印记（对齐 Dart performInstantSwitchOutAndIn 含 applySwitchInMarks）
        crate::engine::mark_effect_resolver::MarkEffectResolver::apply_switch_in_marks(
            state, side_idx,
        );
        // 记录迸发入场回合
        state.sides[side_idx].current_pet_mut().burst_entry_turn = state.turn;
        // 被动监听技能入场钩子（落雷等在入场时叠加威力）
        engine
            .skill_effect_registry
            .invoke_initial_entry(state, side_idx, state.turn);

        // 阵亡检查（入场效果可能致死）
        engine
            .faint_handler
            .process_faints(state, &[side_idx, state.opponent_index(side_idx)])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::trait_registry::TraitRegistry;
    use crate::abilities::trait_aware_hooks::TraitAwareHooks;
    use crate::models::battle_pet_spec::PetStatsSpec;
    use crate::models::pet_battle_state::PetBattleState;
    use crate::models::status_effect::StatusType;
    use crate::models::{BattlePetSpec, BattleSkillSpec, BattleSide};

    /// 构造带下黑手观察方的简易状态：
    /// side0 两只普通精灵（无特性），side1 单只带「下黑手」。
    fn make_switch_state() -> BattleState {
        let make_spec = |id: &str, name: &str, trait_name: Option<&str>| BattlePetSpec {
            id: id.to_string(),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: trait_name.map(|s| s.to_string()),
            skills: vec![BattleSkillSpec {
                id: "s0".to_string(),
                name: "测试技能".to_string(),
                power: 0,
                r#type: "normal".to_string(),
                category: "status".to_string(),
                priority: 0,
                energy_cost: 0,
                max_hits: None,
                ..Default::default()
            }],
            stats: PetStatsSpec {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            ..Default::default()
        };
        let make_pet = |idx: usize, spec: BattlePetSpec| PetBattleState {
            spec,
            instance_id: idx as i32,
            max_hp: 100,
            current_hp: 100,
            energy: 10,
            energy_cap: 10,
            ..Default::default()
        };
        let mut sides = Vec::with_capacity(2);
        // side0：两只精灵，主动换人用
        let spec0 = make_spec("pet_0_0", "甲一", None);
        let spec1 = make_spec("pet_0_1", "甲二", None);
        sides.push(BattleSide {
            pets: vec![make_pet(0, spec0), make_pet(1, spec1)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        });
        // side1：单只，带「下黑手」（观察方，敌方主动换人后给新上场精灵挂毒）
        let spec2 = make_spec("pet_1_0", "乙", Some("下黑手"));
        sides.push(BattleSide {
            pets: vec![make_pet(0, spec2)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        });
        BattleState {
            sides,
            turn: 1,
            ..Default::default()
        }
    }

    fn make_engine() -> BattleEngine {
        BattleEngine::new(
            Some(Box::new(TraitAwareHooks::new(TraitRegistry::default_registry()))),
            None,
            |_, _| 1.0,
        )
    }

    /// P0-1（1g）回归：引擎此前从不调用 on_opponent_switch_out_after_clear。
    /// side0 主动换人（0 → 1）后，「下黑手」（side1）应给新上场的甲二挂 5 层中毒。
    #[test]
    fn test_xia_hei_shou_poisons_new_pet_on_active_switch() {
        let mut state = make_switch_state();
        let engine = make_engine();
        let switched_end =
            SwitchPhaseResolver::perform_switch_out_and_in(&mut state, &engine, 0, 0, 1);
        assert!(!switched_end, "换人不应直接分胜负");
        assert_eq!(state.sides[0].current_idx, 1, "side0 应已换到甲二");
        assert!(
            state.switched_in_this_turn.contains(&0),
            "主动换人后应记录本回合换人标记（P1-1）"
        );
        let poisoned = state.sides[0]
            .current_pet()
            .status_effects
            .iter()
            .any(|s| s.r#type == StatusType::Poison);
        assert!(poisoned, "「下黑手」应在对方主动换人后给新上场精灵挂中毒");
    }

    /// 分离式脱离完整化（2026-09-25）：下场阶段执行 + 三标记重设 + 禁足阻止。
    #[test]
    fn detached_switch_out_clears_and_resets_markers() {
        let mut state = make_switch_state();
        let engine = make_engine();
        // 预置：buff + 状态 + skill_overrides（下场应清前两者、保留覆写）
        {
            let pet = state.sides[0].current_pet_mut();
            pet.add_status(StatusType::Poison, 3);
            pet.buffs.insert(
                crate::models::buff::BuffKey::Typed {
                    buff_type: crate::models::buff::BuffType::Attack,
                    halved: false,
                    source: None,
                    from_trait: false,
                },
                crate::models::buff_entry::BuffEntry::positive(2),
            );
            let mut ov = crate::models::skill_override::SkillOverride::new();
            ov.power_delta = 20;
            pet.skill_overrides.insert("测试技能".to_string(), ov);
        }

        let ok = SwitchPhaseResolver::perform_detached_switch_out(&mut state, &engine, 0);
        assert!(!ok);

        let pet = state.sides[0].current_pet();
        // 清除非永久：中毒（可清异常）与常规 buff 清空
        assert_eq!(pet.status_stacks(StatusType::Poison), 0, "中毒应被清除");
        assert!(pet.buffs.is_empty(), "常规 buff 应被清除");
        // 保留 skillOverrides（isInstantSelfSwitch=true：同一只精灵返场）
        assert_eq!(
            pet.skill_overrides.get("测试技能").map(|o| o.power_delta),
            Some(20),
            "skillOverrides 应保留"
        );
        // 三标记重设
        assert!(pet.is_off_field, "is_off_field 应重设");
        assert!(pet.pending_return_this_turn, "pending_return_this_turn 应重设");
        assert!(pet.pending_detached_switch_in, "pending_detached_switch_in 应重设");
    }

    /// 禁足（switch_lock_turns > 0）阻止分离式脱离：不下场、不设标记、buff 保留。
    #[test]
    fn detached_switch_out_blocked_by_switch_lock() {
        let mut state = make_switch_state();
        let engine = make_engine();
        {
            let pet = state.sides[0].current_pet_mut();
            pet.switch_lock_turns = 3;
            pet.add_status(StatusType::Poison, 2);
        }
        SwitchPhaseResolver::perform_detached_switch_out(&mut state, &engine, 0);
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.status_stacks(StatusType::Poison), 2, "禁足时不应下场（中毒保留）");
        assert!(!pet.is_off_field, "禁足时不应设置脱离标记");
        assert!(!pet.pending_return_this_turn);
        assert!(!pet.pending_detached_switch_in);
    }
}
