use crate::abilities::ability_hooks::AbilityHooks;
use crate::abilities::skill_effect_registry::SkillEffectRegistry;
use crate::abilities::EmptyAbilityHooks;
use crate::models::battle_event::BattleEvent;
use crate::models::battle_state::{BattleSide, BattleState, PendingSwitchRequest};

/// 阵亡公共流程处理器。
///
/// 封装阵亡公共流程：扣生命格 → 检查胜负 → 选择替换精灵 → 入场特性 → 跳过到回合末。
pub struct FaintHandler {
    /// 特性触发框架。
    pub ability_hooks: Box<dyn AbilityHooks>,
    /// 技能效果注册表（供阵亡换入时调用 invokeInitialEntry）。
    pub skill_effect_registry: SkillEffectRegistry,
    /// 阵亡换人模式（暂停-恢复协议，2026-08-23）：
    /// - `true`（默认）：**自动选第一只存活**完成换人（旧行为）。
    ///   用于 MCTS 对局模拟（battle-ai rollout）、服务端裁判（battle-server referee）
    ///   等无玩家交互的确定性路径——引擎内部自洽推进，不产生暂停。
    /// - `false`：**暂停等待玩家选择**——设置 [BattleState::pending_switch]
    ///   （choice=None）后返回"已暂停"标志，由驱动层（FFI step/step_both）推送
    ///   换人请求，玩家选好后设置 choice 再恢复执行。
    ///
    /// 对齐 Dart `FaintHandler.petChooser`：petChooser 非 null = 自动选人（此处
    /// auto_switch=true），null = 暂停（此处 auto_switch=false）。
    pub auto_switch: bool,
}

impl Default for FaintHandler {
    fn default() -> Self {
        Self {
            ability_hooks: Box::new(EmptyAbilityHooks),
            skill_effect_registry: SkillEffectRegistry::default_registry(),
            auto_switch: true,
        }
    }
}

impl FaintHandler {
    pub fn new(ability_hooks: Box<dyn AbilityHooks>) -> Self {
        Self {
            ability_hooks,
            skill_effect_registry: SkillEffectRegistry::default_registry(),
            auto_switch: true,
        }
    }

    /// 获取存活精灵索引列表（排除当前已阵亡的、以及未确定占位槽）。
    ///
    /// 占位槽（[PetBattleState::is_placeholder]）语义上尚未确定精灵，不可作为换人目标
    /// （否则「真全灭」会被占位槽撑过）。但**空列表 ≠ 全灭**——占位存在时语义是
    /// 「阵容未揭示」，必须走三态判据（见 `crate::truth_winner`，2026-11-10 报错 61）。
    ///
    /// **委托壳**（RM-OVL-006 / ADR-298 D4-4 前置，2026-11-10 上收）：唯一实现已移至
    /// [BattleSide::alive_pet_indices]（协议注入刷新 pending_switch 与 wasm/ffi 边界
    /// 需要同一口径）；保留本函数以维持引擎内部调用点（battle_engine 等）零改动。
    pub(crate) fn alive_pet_indices(side: &BattleSide) -> Vec<usize> {
        side.alive_pet_indices()
    }

    /// 处理阵亡公共流程（便捷入口，无击杀方信息）。
    ///
    /// 各 tick/共鸣/入场效果致死的调用方使用本方法（对齐 Dart：非主技能/反击击杀
    /// 不填充 killerInfo → 不触发击杀方追加命格钩子）。
    pub fn process_faints(&self, state: &mut BattleState, faint_order: &[usize]) -> bool {
        self.process_faints_with_killers(state, faint_order, &[])
    }

    /// 处理阵亡公共流程（含击杀方信息，P0-1 接线）。
    ///
    /// [faint_order]：双方同时阵亡时的处理顺序（先阵亡的在前）。
    /// 默认 [0, 1]（side 0 先处理）。
    ///
    /// [killers]：`(阵亡方 side, 击杀方 side, DamageSource)` 列表，供击杀方特性
    /// `get_opponent_life_loss_extra_on_faint`（付给恶魔的赎价）追加命格损失；
    /// 无击杀方（状态 tick/共鸣/入场致死）传空切片即可。
    ///
    /// 返回 true 表示"停止当前阶段处理"——可能是**真正分胜负**
    /// （winner 已设置），也可能是**阵亡暂停**（[BattleState::pending_switch]
    /// 已设置且 choice=None，等待玩家选择替换精灵）。调用方需检查
    /// [BattleState::pending_switch] 区分；引擎层由 [crate::engine::battle_engine::BattleEngine::is_paused]
    /// 统一判定。
    ///
    /// 实际实现效果（2026-08-23，暂停-恢复协议）：
    /// - `auto_switch == true`（默认，MCTS/服务端裁判路径）：保持旧行为，
    ///   自动选第一只存活替补完成换人，不暂停
    /// - `auto_switch == false`（FFI 交互对战路径）：阵亡后设置
    ///   `pending_switch = Some(PendingSwitchRequest{ is_faint: true, choice: None })`
    ///   并返回 true（已暂停），不自动换人；玩家选好后由驱动层设置 choice
    ///   并调用 [Self::complete_faint_switch] 恢复
    pub fn process_faints_with_killers(
        &self,
        state: &mut BattleState,
        faint_order: &[usize],
        killers: &[(usize, usize, crate::abilities::ability_hooks::DamageSource)],
    ) -> bool {
        for &side_idx in faint_order {
            // 跳过未阵亡或已处理的（使用索引访问避免持有引用）
            let slot = state.sides[side_idx].current_idx;
            if !state.sides[side_idx].current_pet().fainted ||
                state.phase_context.vacancies.iter().any(|&(s,i,_)| s==side_idx && i==slot) {
                continue;
            }

            // P0-1 结构化事件：精灵倒下（player_id + pet_id，对齐 Dart FaintEvent）。
            let (faint_player, faint_pet) = {
                let side = &state.sides[side_idx];
                (
                    side.player_id().to_string(),
                    side.current_pet().spec.id.clone(),
                )
            };
            state.add_event(BattleEvent::Faint {
                player_id: faint_player,
                pet_id: faint_pet,
            });

            // 1. 查询特性对生命格扣减的修饰量（阵亡方自身特性视角）
            let reduction = self.ability_hooks.get_life_loss_reduction_on_faint(state, side_idx);

            // 1b. 击杀方特性追加命格损失（对齐 Dart faint_handler L139-141，P0-1 接线）
            // - 仅当调用方提供了击杀方信息（主技能/反击击杀）时触发；
            //   状态 tick/共鸣/入场致死不填 killers → 不触发（对齐 Dart killerInfo 语义）。
            // - 击杀方当前精灵已阵亡（同归于尽，先处理方已扣命）时不触发（对齐 Dart L136-138）。
            let extra_loss = killers
                .iter()
                .find(|(fainted_side, _, _)| *fainted_side == side_idx)
                .and_then(|&(_, killer_side, source)| {
                    if state.sides[killer_side].current_pet().fainted {
                        return None;
                    }
                    Some(
                        self.ability_hooks
                            .get_opponent_life_loss_extra_on_faint(state, killer_side, side_idx, source),
                    )
                })
                .unwrap_or(0);

            // 2. 扣生命格（对齐 Dart：actualLoss = (1 - reduction + extra).clamp(0, 999)）
            // 2026-10-15 命格双杀根修：**单一计账点**——同一死亡会被协议注入链（wasm
            // battle_apply_protocol_truth）与本函数各触发一次，先到者扣命并置
            // faint_accounted，后到者跳过扣减（事件/特性/换人/判负检查照常）。
            let already_accounted = state.sides[side_idx].current_pet().faint_accounted;
            use crate::models::battle_state::TurnPhase;
            let defer = matches!(state.current_turn_phase, TurnPhase::Skill | TurnPhase::TurnEnd);
            let mut outstanding = 0;
            if !already_accounted {
                let actual_loss = (state.sides[side_idx].current_pet().parameter_rules().param_i32(890, 1) - reduction + extra_loss).clamp(0, 999);
                // Non-terminal skill exits finish before the survivor's end effects.
                if state.current_turn_phase == TurnPhase::Skill && actual_loss > 0
                    && state.sides[side_idx].lives > actual_loss
                    && !state.sides[side_idx].faint_switch_candidates().is_empty() {
                    outstanding = actual_loss;
                } else {
                    state.sides[side_idx].lives -= actual_loss;
                    let s = &mut state.sides[side_idx];
                    s.pets[s.current_idx].faint_accounted = true;
                }
            }

            let trait_name = state.sides[side_idx].current_pet().spec.trait_name.clone()
                .unwrap_or_else(|| "未知".to_string());
            if outstanding > 0 {
                state.add_log(format!("  {} 倒下，待结算魔力", state.sides[side_idx].current_pet().spec.name));
            } else if reduction >= 1 {
                state.add_log(format!(
                    "  ⚡ {} 倒下！由于「{}」特性，{} 没有扣除魔力值（生命格: {}）",
                    state.sides[side_idx].current_pet().spec.name,
                    trait_name,
                    state.sides[side_idx].player_name(),
                    state.sides[side_idx].lives
                ));
            } else {
                state.add_log(format!(
                    "  ⚡ {} 倒下！{} 生命格: {}",
                    state.sides[side_idx].current_pet().spec.name,
                    state.sides[side_idx].player_name(),
                    state.sides[side_idx].lives
                ));
            }

            // 3. 触发阵亡特性
            let fainted_pet = state.sides[side_idx].current_pet().clone();
            let turn = state.turn;
            let side = &mut state.sides[side_idx];
            if side.pets.iter().any(|p| p.spec.trait_name.as_deref() == Some("正模标本")) {
                side.current_pet_mut().fainted_turn.get_or_insert(turn);
            }
            self.ability_hooks.on_faint(state, side_idx, &fainted_pet);

            // 4. 检查生命格是否到 0 → 判负
            if state.sides[side_idx].lives <= 0 {
                state.winner = Some(state.opponent_index(side_idx));
                state.add_log(format!("  {} 生命格归 0，判负！", state.sides[side_idx].player_name()));
                return true;
            }

            if defer && (outstanding > 0 || !state.sides[side_idx].faint_switch_candidates().is_empty()) {
                state.phase_context.vacancies.push((side_idx, slot, outstanding));
                continue;
            }
            if self.replace_fainted(state, side_idx) { return true; }
        }
        state.winner.is_some()
    }

    pub(crate) fn settle_magic(state: &mut BattleState) -> bool {
        for n in 0..state.phase_context.vacancies.len() {
            let (side,slot,loss) = state.phase_context.vacancies[n];
            if loss == 0 { continue; }
            state.phase_context.vacancies[n].2 = 0;
            if state.sides[side].pets[slot].faint_accounted { continue; }
            state.sides[side].pets[slot].faint_accounted = true;
            state.sides[side].lives -= loss;
            state.add_log(format!("  {} 生命格: {}", state.sides[side].player_name(), state.sides[side].lives));
            if state.sides[side].lives <= 0 {
                state.winner = Some(state.opponent_index(side));
                return true;
            }
        }
        false
    }

    pub(crate) fn fill_vacancies(&self, state: &mut BattleState) -> bool {
        while !state.phase_context.vacancies.is_empty() {
            let (side,slot,_) = state.phase_context.vacancies.remove(0);
            if state.sides[side].current_idx == slot && state.sides[side].current_pet().fainted
                && self.replace_fainted(state,side) { return true; }
        }
        false
    }

    fn replace_fainted(&self, state: &mut BattleState, side_idx: usize) -> bool {
            // 5. 选择替换精灵
            // 规则A（2026-11-20 用户裁定）：候选 = BattleSide::faint_switch_candidates
            // 单一实现——①随机精灵阵亡⇒替补只能回持有者（既有阶段E-4）
            // ②持有者（方舟）阵亡⇒随机 3 只永久锁死不可换上（用户新规则）
            // ③普通队友阵亡⇒随机宠不可换入（随机宠只与持有者互换，DB 原文口径）。
            let alive_indices = state.sides[side_idx].faint_switch_candidates();
            if alive_indices.is_empty() {
                // 6. 三态判据（2026-11-10 报错 61 根修）：`无可换真身` ≠ `全灭`。
                //
                // 阵容未揭示局（ADR-173 隐藏名单）里 6 槽可能只有 1 只是真身，其余是
                // 占位——唯一已知那只倒下时旧实现直接判负，`winner=Some` ⇒ 引擎
                // `finished=true` ⇒ 此后整局不再推进（实机 61：引擎停在 R6，协议已到 R25）。
                // 这是 L1-019：把「不知道」当成「没有」。判据单点 = `crate::truth_winner`。
                use crate::truth_winner::{side_alive_state, SideAliveState, LINEUP_UNREVEALED_SOURCE};
                let alive_state = side_alive_state(
                    state.sides[side_idx]
                        .pets
                        .iter()
                        .map(|p| (p.fainted, p.is_placeholder)),
                );
                if alive_state != SideAliveState::Wiped {
                    // 未知槽（阵容未揭示）/ 随机池过滤后无合法目标：**不判负**，挂起推演等
                    // 揭示后恢复。空候选 + 专用 source 表达「不是换人请求、不允许判负」：
                    // 驱动层据此不得弹替补选择（候选为空），也不得结束对局。
                    let side = &state.sides[side_idx];
                    let side_name = side.player_name();
                    let unknown_slots = side.pets.iter().filter(|p| p.is_placeholder).count();
                    let (source, reason) = match alive_state {
                        SideAliveState::Unknown => (
                            LINEUP_UNREVEALED_SOURCE,
                            format!(
                                "  ⏸ {} 阵容尚未揭示（{}/{} 槽未知），不判定胜负，暂停推演",
                                side_name,
                                unknown_slots,
                                side.pets.len()
                            ),
                        ),
                        // 有真身存活但规则不允许换（狂欢开始随机精灵只能回到持有者，
                        // 而持有者已不可用）：旧实现判负，同样属于臆断（L1-019）。
                        _ => (
                            "no_switch_target",
                            format!("  ⏸ {} 无可换目标（规则限制），不判定胜负，暂停推演", side_name),
                        ),
                    };
                    state.add_log(reason);
                    state.pending_switch = Some(PendingSwitchRequest {
                        side_idx,
                        alive_indices: Vec::new(),
                        is_emergency: false,
                        source: source.to_string(),
                        trigger_full_entry: false,
                        is_faint: true,
                        skip_new_pet_to_end: true,
                        clears_stun_eligibility: false,
                        choice: None,
                    ..Default::default()
                });
                    return true;
                }
                // 真全灭（无占位且全部阵亡）⇒ 判负（原行为）
                state.winner = Some(state.opponent_index(side_idx));
                state.add_log(format!("  {} 无可替换精灵，判负！", state.sides[side_idx].player_name()));
                return true;
            }

            if self.auto_switch {
                // 自动模式（MCTS/服务端裁判）：默认选择第一个存活精灵，立即完成换人
                let new_idx = alive_indices[0];
                let old_idx = state.sides[side_idx].current_idx;
                Self::complete_faint_switch_internal(
                    state,
                    side_idx,
                    old_idx,
                    new_idx,
                    true,
                    &self.ability_hooks,
                    &self.skill_effect_registry,
                );
            } else {
                // 暂停模式（FFI 交互对战）：设置 pending_switch（choice=None），
                // 不自动换人。返回 true（已暂停），由驱动层推送换人请求。
                //
                // 注意：faint_order 中后续仍未处理的阵亡方（如双方同时阵亡的
                // 第二方）暂不处理——其生命格扣减/换人推迟到恢复后重跑的阶段
                // 再次进入本方法时处理（对齐 Dart 行为）。
                state.pending_switch = Some(PendingSwitchRequest {
                    side_idx,
                    alive_indices,
                    is_emergency: false,
                    source: "faint".to_string(),
                    trigger_full_entry: false,
                    is_faint: true,
                    skip_new_pet_to_end: true,
                    clears_stun_eligibility: false,
                    choice: None,
                    ..Default::default()
                });
                return true;
            }
        state.winner.is_some()
    }

    /// 阵亡换人内部实现。
    fn complete_faint_switch_internal(
        state: &mut BattleState,
        side_idx: usize,
        old_idx: usize,
        new_idx: usize,
        skip_to_end: bool,
        ability_hooks: &dyn AbilityHooks,
        skill_effect_registry: &SkillEffectRegistry,
    ) {
        // ADR-444 D3.1：old_idx 由调用方显式传入（ADR-442 恢复后 current_idx 可能已不是
        // 亡宠）；禁止再用 current_idx 当 old。调用方保证 old 已阵亡、new 存活非占位。
        let old_name = state.sides[side_idx]
            .pets
            .get(old_idx)
            .map(|p| p.spec.name.clone())
            .unwrap_or_default();

        // 0. 清除旧精灵状态（对齐 Dart clearTraitBuffs + clearDefaultBuffs）
        // 阵亡精灵已无 buff 可传递（onSwitchOut 不触发），但仍需清除状态。
        let old_pet = &mut state.sides[side_idx].pets[old_idx];
        old_pet.clear_trait_buffs(&|name| ability_hooks.is_trait_buff_permanent(name), false);
        old_pet.clear_default_buffs();

        // 1. 切换到新精灵
        state.sides[side_idx].current_idx = new_idx;
        state.add_log(format!(
            "  {} 换人: {} → {} (HP:{}/{})",
            state.sides[side_idx].player_name(),
            old_name,
            state.sides[side_idx].current_pet().spec.name,
            state.sides[side_idx].current_pet().current_hp,
            state.sides[side_idx].current_pet().max_hp
        ));
        // P0-1 结构化事件：换人（player_id + old/new pet_id，对齐 Dart SwitchEvent）。
        let (switch_player, old_pet_id) = {
            let side = &state.sides[side_idx];
            let pet = &side.pets[old_idx];
            (side.player_id().to_string(), pet.spec.id.clone())
        };
        state.add_event(BattleEvent::Switch {
            player_id: switch_player,
            old_pet_id,
            new_pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
        });

        // 2. 阵亡换入不送达继承（CORR-BATTLE-018①「死切不送增益」，2026-10-15 用户裁定）：
        // 未消费的继承队列随死者一起作废，禁止经死切把增益送给接位宠。
        // （技能显式脱离 / 紧急脱离的接位宠仍正常送达——掩护「下个入场精灵获得减伤」
        // 走 complete_force_switch / 主动换人路径，不受此闸影响。）
        state.sides[side_idx].drop_inherited_queue();

        // 2.5 暗涌印记：阵亡换人不触发（ADR-571 D31 语料实证 317345 T14 死亡换入
        // 无暗涌减益；存活主动/强制换人才触发，见 complete_force_switch 与
        // switch_phase_resolver 调用点）。保留此注释防误接回。

        // 3. 记录本回合换人标记（P1-1：此前只 clear 不 insert → 换人检测类技能恒不触发）
        state.switched_in_this_turn.insert(side_idx);
        // 3.1 触发阵亡换入入场特性（entryType: faint）
        ability_hooks.on_switch_in(state, side_idx, new_idx, crate::abilities::r#trait::EntryType::Faint);
        // 通知对方场下精灵：敌方更换了精灵（与 complete_force_switch 同口径）。
        // 此前阵亡换人/紧急脱离走本路径缺这一步：搜刮等「敌方换人累积」特性漏层
        // （123387 T6 倾泻行动后紧急脱离 → T9 阻断 引擎 rank1.4 应 1.6：116 vs 132）。
        ability_hooks.notify_opponent_switch_in(state, side_idx);

        // 4. 阶段3.6：被动监听技能入场钩子（落雷等入场时威力+40）
        skill_effect_registry.invoke_initial_entry(state, side_idx, state.turn);

        // 5. 记录迸发入场回合
        state.sides[side_idx].current_pet_mut().burst_entry_turn = state.turn;

        // 6. 跳过剩余阶段到回合末（ADR-444 D3.3：由 created_turn/state.turn 决定）
        state.sides[side_idx].skip_to_end = skip_to_end;

        // 7. 回合末阶段内完成的阵亡换人：新上场精灵补跑回合末被动监听
        // （375124 T15 岚鸟倒下后 pet0_3 在 2.5 补位，观测 T16 绵里藏针应多 1 层
        // +20 永久威力；旧实现 fill_vacancies 在回合末能力钩子之后才换人，导致漏层。
        // 仅补 invoke_turn_end（水波术/绵里藏针等被动 watcher），不重跑完整 trait
        // end-turn 避免与既有阶段顺序叠加。）
        if state.current_turn_phase == crate::models::battle_state::TurnPhase::TurnEnd {
            skill_effect_registry.invoke_turn_end(state, side_idx, state.turn);
        }
    }

    /// 完成阵亡换人（恢复时调用）。
    pub fn complete_faint_switch(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        choice: usize,
    ) {
        let old_idx = state.sides[side_idx].current_idx;
        Self::complete_faint_switch_internal(
            state,
            side_idx,
            old_idx,
            choice,
            true,
            &self.ability_hooks,
            &self.skill_effect_registry,
        );
    }

    /// ADR-444 D3.1：协议换入路径（显式 old/new；与 faint_handler 共用同一实现，禁止复制）。
    ///
    /// 调用方保证 old 已阵亡、new 存活非占位；本函数只做状态切换与入场钩子。
    pub fn apply_protocol_faint_switch(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        old_idx: usize,
        new_idx: usize,
        skip_to_end: bool,
    ) -> Result<(), String> {
        if side_idx > 1 {
            return Err("side_out_of_range".to_string());
        }
        let side = &state.sides[side_idx];
        let Some(old) = side.pets.get(old_idx) else {
            return Err("old_out_of_range".to_string());
        };
        if !old.fainted {
            return Err("old_not_fainted".to_string());
        }
        let Some(new_pet) = side.pets.get(new_idx) else {
            return Err("new_out_of_range".to_string());
        };
        if new_pet.fainted || new_pet.is_placeholder || new_idx == old_idx {
            return Err("new_not_combatant".to_string());
        }
        Self::complete_faint_switch_internal(
            state,
            side_idx,
            old_idx,
            new_idx,
            skip_to_end,
            &self.ability_hooks,
            &self.skill_effect_registry,
        );
        Ok(())
    }

    /// 完成强制换人（恢复时调用）。
    pub fn complete_force_switch(
        &self,
        state: &mut BattleState,
        side_idx: usize,
        choice: usize,
        trigger_full_entry: bool,
        skip_new_pet_to_end: bool,
        clears_stun_eligibility: bool,
    ) {
        let old_idx = state.sides[side_idx].current_idx;
        let old_pet = state.sides[side_idx].current_pet().clone();
        let old_was_fainted = old_pet.fainted;
        let old_name = old_pet.spec.name.clone();
        let switch_out_reason = state.sides[side_idx].pending_switch_out_reason.clone();
        // 注：随机精灵阵亡换人的持有者过滤在 process_faints 候选处（本文件上方）。

        // 1. 触发换出特性（蓄力中跳过）
        let was_charging = old_pet.charging_skill_index.is_some();
        if !was_charging {
            self.ability_hooks.on_switch_out(state, side_idx, old_idx, choice);
            self.ability_hooks.on_opponent_switch_out(state, side_idx, old_idx, choice);
            self.ability_hooks.on_ally_switch_out(state, side_idx, old_idx, choice);
        }

        // 2. 清除旧精灵状态
        // 换人清除所有非印记状态（对齐 Dart clearTraitBuffs + clearDefaultBuffs）
        // 永久特性增益（爆燃/蓄电池/超级电池/指挥家/三鼓作气/渗透/恶魔的晚宴）跨换人保留。
        let old_pet = &mut state.sides[side_idx].pets[old_idx];
        old_pet.clear_trait_buffs(&|name| self.ability_hooks.is_trait_buff_permanent(name), false);
        old_pet.clear_default_buffs();
        // 换人清除可清异常状态（CORR-BATTLE-012 补接，对齐 Dart clearDebuffs
        // 调用点 faint_handler.dart:561）：中毒/灼烧/寄生/麻痹清，冻结/眩晕保留。
        old_pet.clear_switch_clearable_statuses();
        // 已获准的脱离实际完成后才清除新禁足，既不传给替补，也不冻结在后排。
        old_pet.switch_lock_turns = 0;

        // 2.5 暗涌印记离场效果（CORR-BATTLE-012 / ADR-571 D31）：存活强制换人
        // 触发；阵亡换人不触发（317345 T14 语料实证）。
        if !old_was_fainted {
            crate::engine::mark_effect_resolver::MarkEffectResolver::apply_dark_surge_on_switch_out(
                state, side_idx, choice,
            );
        }

        // 3. 执行换人
        state.sides[side_idx].current_idx = choice;
        let new_name = state.sides[side_idx].current_pet().spec.name.clone();

        let reason_suffix = switch_out_reason
            .as_ref()
            .map(|r| format!(" 使用{}", r))
            .unwrap_or_default();
        state.add_log(format!(
            "  {}{}脱离战场，换上 {} (HP:{}/{})",
            old_name,
            reason_suffix,
            new_name,
            state.sides[side_idx].current_pet().current_hp,
            state.sides[side_idx].current_pet().max_hp
        ));
        state.sides[side_idx].pending_switch_out_reason = None;

        // 4. 应用继承的减伤/buff
        state.sides[side_idx].apply_inherited_damage_reduction();
        self.ability_hooks.with_stat_buff_callback(state, &mut |battle| {
            battle.sides[side_idx].apply_inherited_switch_in_buff();
        });
        state.sides[side_idx].apply_inherited_stat_buffs();

        // 4.5 on_opponent_switch_out_after_clear（对齐 Dart switch_phase_resolver L366，P0-1 接线）
        // 强制换人（状态类脱离 = trigger_full_entry/Active）与主动换人同语义：换出清理完成后、
        // 入场前触发；紧急换人/阵亡换人（entry_type=Faint）不触发，阵亡离场不算主动离场。
        if trigger_full_entry && !was_charging {
            self.ability_hooks
                .on_opponent_switch_out_after_clear(state, side_idx, old_idx, choice);
        }

        // 5. 触发入场特性
        let entry_type = if trigger_full_entry {
            crate::abilities::r#trait::EntryType::Active
        } else {
            crate::abilities::r#trait::EntryType::Faint
        };
        // 记录本回合换人标记（P1-1，强制换人同语义）
        state.switched_in_this_turn.insert(side_idx);
        // P1-5：状态类强制换人（完整入场 Active）同样授予迅捷可用标记；紧急/阵亡换入不授。
        if trigger_full_entry {
            state.sides[side_idx]
                .current_pet_mut()
                .trait_buffs
                .insert("_activeSwitchEntry".to_string(), 1);
        }
        self.ability_hooks.on_switch_in(state, side_idx, choice, entry_type);
        // 通知「对方场下精灵：敌方更换了精灵」（对齐 Dart faint_handler 的
        // `notifyOpponentSwitchIn`）——遍历对方场下存活精灵的 `on_opponent_switch_in`。
        self.ability_hooks
            .notify_opponent_switch_in(state, side_idx);
        // 阶段3.6：被动监听技能入场钩子（落雷等入场时威力+40）
        self.skill_effect_registry.invoke_initial_entry(state, side_idx, state.turn);

        // 6. 记录迸发入场回合
        state.sides[side_idx].current_pet_mut().burst_entry_turn = state.turn;

        // 7. 标记跳过剩余阶段
        if skip_new_pet_to_end {
            state.sides[side_idx].skip_to_end = true;
        }

        // 8. 设置眩晕清除资格
        state.sides[side_idx].current_pet_mut().stun_clear_eligible_this_turn = clears_stun_eligibility;
    }
}
