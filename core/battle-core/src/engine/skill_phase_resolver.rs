use crate::abilities::ability_hooks::{AbilityHooks, CounterAttack, DamageSource};
use crate::models::battle_action::BattleAction;
use crate::models::battle_event::BattleEvent;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::{BattleState, Weather};
use crate::models::counter_type::CounterType;
use crate::models::damage_result::DamageResult;
use crate::models::status_effect::StatusType;

use super::battle_engine::BattleEngine;
use super::skill_effect_handler::SkillEffectHandler;

/// 连击段数逐通道分解（[`SkillPhaseResolver::explain_hit_count`] 的返回值；只读诊断）。
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HitCountExplanation {
    pub skill_name: String,
    pub is_combo: bool,
    pub table_max_hits: i32,
    /// 特性钩子给出的基础段数（含覆写；无特性时 = `table_max_hits`）。
    pub trait_hook: i32,
    pub counter_override: Option<i32>,
    pub hit_count_buff: i32,
    pub hit_count_double: i32,
    pub dice: i32,
    pub skill_conditional: Option<i32>,
    pub skill_override: i32,
    pub total: i32,
}

/// 技能阶段解析器（2.4）。
///
/// 负责：
/// - 迅捷判断
/// - 比较 priority → 比较 speed 决定先后手
/// - 先手技能结算（含追加技能）
/// - 检查阵亡 → 扣生命格 → 检查胜负
/// - 后手技能结算
/// - 检查阵亡 → 扣生命格 → 检查胜负
pub struct SkillPhaseResolver;

impl SkillPhaseResolver {
    /// 冻结死亡线检查（CORR-BATTLE-011 补充）：HP 越线(低于 N层×5% maxHP)且存活
    /// → 直接阵亡(置 0 + fainted),由调用点的标准阵亡结算接管;越线即死,非伤害致死。
    fn check_freeze_death_floor(state: &mut BattleState, side_idx: usize) {
        let pet = &state.sides[side_idx].current_pet();
        let floor = pet.freeze_death_floor();
        if floor > 0 && pet.current_hp > 0 && pet.current_hp < floor {
            let name = pet.spec.name.clone();
            let pet = state.sides[side_idx].current_pet_mut();
            let tick = BattleEvent::StatusTick {
                pet_id: pet.spec.id.clone(), status_type: "freeze".into(), damage: pet.current_hp,
            };
            pet.current_hp = 0;
            pet.fainted = true;
            state.add_event(tick);
            state.add_log(format!("  [冻结] {name} 血量越过冻结死亡线,直接阵亡"));
        }
    }
    fn record_survival(state: &mut BattleState, defender: usize,
        source: crate::abilities::ability_hooks::DamageSource) {
        let pet = state.sides[defender].current_pet();
        let event = BattleEvent::TraitTriggered {
            pet_id: pet.spec.id.clone(),
            trait_name: pet.spec.trait_name.clone().unwrap_or_default(),
            effect_brief: format!("{source:?} {} HP:{}/{}", pet.spec.name, pet.current_hp, pet.max_hp),
        };
        state.add_event(event);
    }

    /// A combo is one packet. Repeated casts and starfall each get a new check.
    /// Returns actual HP loss and two flags: immunity and triggered survival.
    fn apply_attack_packet(
        state: &mut BattleState, engine: &BattleEngine, attacker: usize, defender: usize,
        damage: i32, source: crate::abilities::ability_hooks::DamageSource,
    ) -> (i32, bool, bool) {
        let hp = state.sides[defender].current_pet().current_hp;
        if hp > 0 && damage >= hp {
            if engine.ability_hooks.retains_hp_on_fatal_damage(state, defender) {
                // Never leave a one-shot survival flag active on a later packet.
                if hp > engine.rules().param_i32(527, 1) {
                    let lost = state.sides[defender].current_pet_mut().take_damage(hp - engine.rules().param_i32(527, 1));
                    engine.ability_hooks.on_fatal_damage_immunized(state, attacker, defender);
                    return (lost, false, true);
                }
            } else if engine.ability_hooks.on_before_fatal_damage(
                state, attacker, defender, damage, source,
            ) {
                engine.ability_hooks.on_fatal_damage_immunized(state, attacker, defender);
                return (0, true, true);
            }
        }
        (state.sides[defender].current_pet_mut().take_damage(damage), false, false)
    }

    /// 执行技能阶段。
    ///
    /// 返回 true 表示已分胜负。
    pub fn resolve(state: &mut BattleState, engine: &BattleEngine, actions: &[BattleAction; 2]) -> bool {
        Self::phase_skill(state, engine, actions)
    }

    /// 阶段 2.4：技能结算。
    ///
    /// 流程：
    /// 1. 跳过检查：阵亡方跳过技能
    /// 1.5 眩晕检查：眩晕精灵本回合跳过技能（对齐 Dart 步骤 0.9 / 3.14e）
    /// 2. 迅捷判断：检查双方是否触发迅捷
    /// 3. 确定实际技能行动（迅捷优先，否则按玩家选择）
    /// 4. 比较 priority → 比较 speed 决定先后手
    /// 5. 先手技能结算
    /// 6. 检查阵亡 → 扣生命格 → 检查胜负
    /// 7. 后手技能结算
    /// 8. 检查阵亡 → 扣生命格 → 检查胜负
    ///
    /// 暂停-恢复（2026-08-23，对齐 Dart turnResumeStep 6/7/8）：
    /// - 步骤5/5.5（先手技能/先手脱离消费）暂停 → turn_resume_step = 6
    /// - 步骤6/6.5（后手技能/后手脱离消费）暂停 → turn_resume_step = 7
    /// - 步骤7（残留消费）暂停 → turn_resume_step = 8
    /// - 恢复时：技能行动从 phase_context.selected_skill_indices_this_turn 快照
    ///   重建、先后手从 state.skill_first_idx_this_turn 重建，跳过已执行的
    ///   技能结算，避免换人后新精灵被错误分配技能或技能重复执行
    fn phase_skill(state: &mut BattleState, engine: &BattleEngine, actions: &[BattleAction; 2]) -> bool {
        state.set_phase("2.4", "2.4 技能阶段");

        // ── 暂停-恢复：读取并消费恢复点（turn_resume_step） ──
        let resume_step = state.turn_resume_step;
        state.turn_resume_step = 0;
        let is_resume = resume_step >= 6;

        // 跳过检查（恢复时同样执行：已阵亡/已跳过方自然跳过，幂等）
        let skip0 = state.sides[0].skip_to_end || state.sides[0].current_pet().fainted;
        let skip1 = state.sides[1].skip_to_end || state.sides[1].current_pet().fainted;
        if skip0 && skip1 {
            state.add_log("  双方均跳过技能阶段".to_string());
            return false;
        }

        // 0.9 眩晕检查（对齐 Dart 步骤 3.14e / 0.9）：
        // 眩晕中的精灵本回合无法使用技能（允许换人，不允许使用技能）。
        // 时序：回合末 2.5.3.5 才清除眩晕，此处仅"检查→跳过技能"。
        // stunClearEligibleThisTurn 已在回合开始时（2.6）为在场精灵设置为 true，
        // 紧急脱离换上的精灵在 processForceSwitch 中设置（接替前一只精灵）。
        for i in 0..2 {
            if state.sides[i].skip_to_end || state.sides[i].current_pet().fainted {
                continue;
            }
            let has_stun = state.sides[i]
                .current_pet()
                .status_stacks(crate::models::status_effect::StatusType::Stun)
                > 0;
            if has_stun {
                state.sides[i].skip_to_end = true;
                state.add_log(format!(
                    "  {} {} 眩晕中，本回合无法使用技能",
                    state.sides[i].player_name(),
                    state.sides[i].current_pet().spec.name
                ));
            }
        }

        // 确定实际技能行动：
        // - 正常流程（!is_resume）：从 actions 推导（含迅捷覆写/应对打断），
        //   并快照到 phase_context.selected_skill_indices_this_turn（暂停-恢复用）
        // - 恢复流程（is_resume）：从快照重建——恢复时部分精灵可能已换人
        //   （阵亡/脱离），重新从 actions 推导会错误地把旧技能索引分配给
        //   新精灵（对齐 Dart selectedSkillIndicesThisTurn）
        let mut choices: [Option<String>; 2] = std::array::from_fn(|i| match &actions[i] {
            BattleAction::UseSkill { skill_choice: Some(choice), .. } => Some(choice.to_string()),
            _ => None,
        });
        let mut skill_actions: [Option<usize>; 2] = if is_resume {
            [
                state.phase_context.selected_skill_indices_this_turn[0],
                state.phase_context.selected_skill_indices_this_turn[1],
            ]
        } else {
            [None, None]
        };

        if !is_resume {
            for i in 0..2 {
                if state.sides[i].skip_to_end || state.sides[i].current_pet().fainted {
                    continue;
                }
                match &actions[i] {
                    BattleAction::UseSkill { skill_index, use_resonance, skill_choice } => {
                        // 索引合法性兜底（2026-09-21）：非法下标在后续应对判定 /
                        // 先后手排序中会索引 spec/runtime 技能列表 —— WASM 边界 panic
                        // 会带崩整局。此处统一拒绝（等价「本回合不使用技能」），
                        // 与 `execute_skill_for_side` 的守卫构成双防线。
                        if *skill_index >= Self::runtime_skill_count(state, i) {
                            state.add_log(format!(
                                "  [拒绝] {} 提交的技能索引 {} 越界（可用技能 {} 个），本回合按未行动处理",
                                state.sides[i].player_name(),
                                skill_index,
                                Self::runtime_skill_count(state, i)
                            ));
                            continue;
                        }
                        let actor = state.sides[i].current_pet();
                        if actor.action_skill_ref(*skill_index).is_some_and(|s| actor.blocks_devolved_skill(s)) {
                            state.add_log("  [拒绝] 退化期间不能使用传说专属技能".to_owned());
                            continue;
                        }
                        if actor.action_skill_ref(*skill_index).is_some_and(|s| s.name == "疾风涡轮") {
                            state.add_log("  [拒绝] 疾风涡轮只能自动触发".to_owned());
                            continue;
                        }
                        let face = actor.carried_skills_override.as_deref().unwrap_or(&actor.spec.skills);
                        if *skill_index < face.len() && engine.ability_hooks.is_skill_slot_disabled(state, i, *skill_index as i32) {
                            state.add_log(format!("  [拒绝] 特性禁用技能位置 {}", *skill_index + 1));
                            continue;
                        }
                        // 愿力冲击（共鸣「愿力强化」授予）只允许「技能＋共鸣」形态：
                        // 裸 `use_skill` 会绕过共鸣次数 / 冷却，变成无限 80 威力应对技
                        //（规则单源 L1-018）。合法动作生成器本就不产出该形态，这里对
                        // 客户端提交的非法形态兜底拒绝。
                        if crate::engine::resonance_wish_strike_index(state, i) == Some(*skill_index)
                            && !*use_resonance
                        {
                            state.add_log(format!(
                                "  [拒绝] {} 提交的愿力冲击未携带共鸣（愿力强化），本回合按未行动处理",
                                state.sides[i].player_name()
                            ));
                            continue;
                        }
                        skill_actions[i] = Some(*skill_index);
                        // 选择技能分支（明/暗），写入当前技能阶段上下文
                        // （供 SkillEffect 的 is_choice_skill / apply_after_damage_with_choice 查询）
                        if let Some(choice) = skill_choice {
                            state.phase_context.current_skill_choice = Some(choice.to_string());
                        }
                    }
                    BattleAction::Wait => {
                        // 等待（用户 2026-10-31 裁定）：本回合什么都不做。
                        // 眩晕时即「空动作」（上面 0.9 门已置 skip_to_end，这里通常
                        // 不可达）；非眩晕方提交 Wait 同样是无操作——不报错、不结算
                        // 技能、不消耗能量（0 能耗且不产生任何效果）。
                    }
                    _ => {
                        // 换人行动：本回合不使用技能
                    }
                }
            }

            // 迅捷判断（对齐 Dart 阶段 2.4 步骤2）：
            // 若某方本回合换了人（主动换人入场），且新上场精灵满足迅捷触发条件
            // （特性迅捷或技能自带 isSwift），该迅捷技能替代玩家原本选择的技能行动。
            for i in 0..2 {
                if state.sides[i].skip_to_end || state.sides[i].current_pet().fainted {
                    continue;
                }
                if let Some(swift) = engine.ability_hooks.check_swift(state, i) {
                    let swift_idx = swift.skill_index.max(0) as usize;
                    let actor = state.sides[i].current_pet();
                    if swift_idx < Self::runtime_skill_count(state, i)
                        && !actor.action_skill_ref(swift_idx).is_some_and(|s| actor.blocks_devolved_skill(s))
                        && !engine.ability_hooks.is_skill_slot_disabled(state, i, swift_idx as i32)
                        && Self::preview_effective_energy_cost(state, engine, i, swift_idx) <= state.sides[i].current_pet().energy {
                        // P1-5：迅捷触发后消费一次性入场标记（对齐 Dart check_swift 内 remove），
                        // 同一次入场至多触发一次技能级迅捷。
                        state.sides[i]
                            .current_pet_mut()
                            .trait_buffs
                            .remove("_activeSwitchEntry");
                        let swift_name = Self::resolve_skill_at(state, i, swift_idx).name.clone();
                        // 记录迅捷技能名（供疾风连袭查询 releasedSwiftSkillNames）
                        state.sides[i].current_pet_mut()
                            .released_swift_skill_names.insert(swift_name.clone());
                        // ADR-042：消费「授予迅捷」标记（一次性，对齐 is_swift 语义）
                        if let Some(oe) = state.sides[i]
                            .current_pet_mut()
                            .skill_overrides
                            .get_mut(&swift_name)
                        {
                            oe.is_swift_granted = false;
                        }
                        skill_actions[i] = Some(swift_idx);
                        state.add_log(format!(
                            "  ⚡ {} {} 触发迅捷：{}",
                            state.sides[i].player_name(),
                            state.sides[i].current_pet().spec.name,
                            swift_name
                        ));
                    }
                }
            }

        // ── 蓄力状态下技能锁定（对齐 Dart 阶段 2.4 步骤 2.1）──
        //
        // 处于蓄力状态的精灵（charging_skill_index != None），引擎强制把本回合实际
        // 执行的技能锁定为已蓄力技能；例外：
        //   - 聚能（状态技能）：允许使用，蓄力状态保留（在释放回合仍允许聚能）
        //   - 持「嫉妒 / 游弋」类特性（can_use_any_skill_while_charging）：可用任一
        //     携带技能，使用后由 execute_skill_for_side 清空蓄力状态
        //
        // 为什么必须在引擎侧锁定（而非只靠 legal_action_generator 过滤）：
        // 后者是**查询 API**（MCTS / 客户端合法动作枚举），本地对战（WASM / FFI）的
        // 技能选择 UI 不消费它，客户端可直接提交任意索引；且 `execute_skill_for_side`
        // 的蓄力分支注释早已假定「_phaseSkill 已强制锁定」，该不变量此前从未在
        // Rust 侧建立（Dart skill_phase_resolver.dart 步骤 2.1 有而 Rust 漏移植）。
        // 缺此锁定时，蓄力中的玩家改选其他技能会照常执行并让蓄力状态悬空挂起，
        // 与官方机制（蓄力期间技能被锁定）不符。
        for i in 0..2 {
            if state.sides[i].skip_to_end || state.sides[i].current_pet().fainted {
                continue;
            }
            let Some(selected_idx) = skill_actions[i] else {
                continue; // 换人行动：本回合不使用技能
            };
            let Some(charged_idx) = state.sides[i].current_pet().charging_skill_index else {
                continue; // 未在蓄力
            };
            let charged_idx = charged_idx.max(0) as usize;
            if charged_idx >= Self::runtime_skill_count(state, i) {
                continue; // 越界（异常状态）：不锁定，交由后续按原索引执行
            }
            if selected_idx == charged_idx {
                continue; // 已选中已蓄力技能：无需锁定
            }
            // 聚能：保留蓄力状态（execute_skill_for_side 中同样识别聚能后不清空状态）
            if Self::resolve_skill_at(state, i, selected_idx).name == "聚能" {
                continue;
            }
            // 嫉妒 / 游弋：可使用任一携带技能（execute_skill_for_side 中清空蓄力状态）
            if engine.ability_hooks.can_use_any_skill_while_charging(state, i) {
                continue;
            }
            // 技能级例外：技能自带「可在蓄力状态下使用」（官方文本用例「龙血」）
            if engine
                .skill_effect_registry
                .resolve(&Self::resolve_skill_at(state, i, selected_idx).name)
                .map(|e| e.can_be_used_while_charging())
                .unwrap_or(false)
            {
                continue;
            }

            // 强制锁定为已蓄力技能（覆盖玩家选择）
            state.add_log(format!(
                "  [蓄力] {} {} 处于蓄力状态，技能锁定为{}",
                state.sides[i].player_name(),
                state.sides[i].current_pet().spec.name,
                Self::resolve_skill_at(state, i, charged_idx).name
            ));
            skill_actions[i] = (!state.sides[i].current_pet()
                .blocks_devolved_skill(&Self::resolve_skill_at(state, i, charged_idx)))
                .then_some(charged_idx);
            // 原 skillChoice 属于被覆盖的技能，对锁定技能无效；仅当该选择确实来自
            // 被锁定的一方时清除（current_skill_choice 为单槽，最后写入者胜）。
            if matches!(
                &actions[i],
                BattleAction::UseSkill { skill_choice: Some(_), .. }
            ) {
                choices[i] = None;
            }
        }

        // A locked release cannot win priority, interrupt, or trigger a counter trait.
        if resume_step == 0 {
            for i in 0..2 {
                let Some(slot) = skill_actions[i] else { continue };
                let pet = state.sides[i].current_pet();
                if pet.skill_cooldowns.is_empty() { continue; }
                let resolved = Self::resolve_skill_at(state, i, slot);
                if pet.skill_cooldowns.contains_key(&resolved.name) {
                    state.add_log(format!("  [拒绝] {} 的技能「{}」冷却中，本回合无法使用", pet.spec.name, resolved.name));
                    skill_actions[i] = None;
                }
            }
        }

        // A locked release cannot win priority, interrupt, or trigger a counter trait.
        if resume_step == 0 {
            for i in 0..2 {
                let Some(slot) = skill_actions[i] else { continue };
                let pet = state.sides[i].current_pet();
                if pet.vacant_morph(slot) {
                    skill_actions[i] = None;
                }
            }
        }

        // 应对检测（对齐 Dart 阶段 2.4 步骤3）：
        // - 双方都释放技能时检查应对关系
        // - 应对成功 → 应对方必定先手，触发 onCounterSuccess + invokeAnyCounterSuccess
        // - 打断：应对方技能 isInterrupt 或 SkillEffect.counterSuccessInterrupts 时，
        //   被应对方技能本回合无效（不执行、不扣能量）
        let mut counter_success_side: Option<usize> = None;
        if skill_actions[0].is_some() && skill_actions[1].is_some() {
            counter_success_side = Self::check_counter_success(state, engine, &skill_actions);
        } else if let Some(side) = state.protocol_counter_success_hint {
            // 协议观测到「应对！」变体施放（如 434203 T3 愿力冲击对敌方换人），
            // 被应对方本回合未施放技能（换人/空动作）时也按应对成功结算；
            // 旧条件要求双方 skill_actions 都为 Some，会把协议事实丢掉。
            if skill_actions.get(side).copied().flatten().is_some() {
                counter_success_side = Some(side);
            }
        }
        if let Some(counter_side) = counter_success_side {
            state.phase_context.current_skill_choice = choices[counter_side].clone();
            let countered_side = 1 - counter_side;
            let counter_skill = Self::resolve_skill_at(state, counter_side, skill_actions[counter_side].unwrap());

            // 记录应对成功方 + 应对类型（供 SkillEffect 应对状态效果查询）
            state.phase_context.counter_success_side = Some(counter_side);
            state.phase_context.last_counter_type =
                Some(parse_counter_type(&counter_skill.counter_type));
            // 回合作用域记录（供下回合"气势一击"等查询上回合应对状态）
            state.counter_success_side_this_turn = Some(counter_side);

            // 记录被应对技能 spec（供透镜实验暗分支查询；打断判定前填充避免丢失）
            let countered_action = skill_actions[countered_side];
            if let Some(countered_idx) = countered_action {
                state.phase_context.countered_skill_specs.insert(
                    counter_side,
                    Self::resolve_skill_at(state, countered_side, countered_idx),
                );
            }

            // 判定是否打断：技能固有 isInterrupt 或 SkillEffect 动态打断
            // （明暗分支技能走 `counter_success_interrupts_for_choice`，按当前选择判定）
            // 被应对方无技能动作（换人/空动作）时无可打断对象，不进入打断链。
            let mut interrupt_triggered = counter_skill.is_interrupt && countered_action.is_some();
            if countered_action.is_some() {
                if let Some(effect) = engine.skill_effect_registry.resolve(&counter_skill.name) {
                    if effect.counter_success_interrupts() {
                        interrupt_triggered = true;
                    }
                    let choice = state
                        .phase_context
                        .current_skill_choice
                        .clone()
                        .unwrap_or_else(|| "light".to_string());
                    if effect.counter_success_interrupts_for_choice(
                        crate::models::skill_choice::SkillChoice::parse(&choice),
                    ) {
                        interrupt_triggered = true;
                    }
                }
            }

            if interrupt_triggered {
                let interrupted_skill = Self::resolve_skill_at(state, countered_side, skill_actions[countered_side].unwrap());
                state.add_log(format!(
                    "  ⚡ 应对成功（打断）！{} {}（{}）打断了 {} {}（{}）",
                    state.sides[counter_side].player_name(),
                    state.sides[counter_side].current_pet().spec.name,
                    counter_skill.name,
                    state.sides[countered_side].player_name(),
                    state.sides[countered_side].current_pet().spec.name,
                    interrupted_skill.name
                ));
                // 记录被打断技能索引
                let interrupted_idx = skill_actions[countered_side].unwrap() as i32;
                state.phase_context.interrupted_skill_index = Some(interrupted_idx);
                // 打断特性派发（CORR-BATTLE-012 终扫补接，对齐 Dart
                // skill_phase_resolver.dart:778：确实发生打断时调用
                // onInterruptEnemy——威慑：双攻+30% + 被打断技能进 2 回合冷却；
                // 此前 Rust 检测打断但从不派发，威慑特性永不触发）
                engine.ability_hooks.on_interrupt_enemy(
                    state,
                    counter_side,
                    countered_side,
                    interrupted_idx,
                );
                // 被应对方技能本回合无效
                skill_actions[countered_side] = None;
            } else {
                state.add_log(format!(
                    "  ⚡ 应对成功！{} {}（{}）必定先手",
                    state.sides[counter_side].player_name(),
                    state.sides[counter_side].current_pet().spec.name,
                    counter_skill.name
                ));
            }

            // 触发应对成功特性
            engine.ability_hooks.on_counter_success(state, counter_side);
            // 被动监听：己方任意应对成功后触发
            engine.skill_effect_registry.invoke_any_counter_success(
                state, counter_side, &counter_skill, countered_side,
            );
        }

            // 快照最终技能行动（含迅捷覆写/应对打断后的结果），
            // 供暂停-恢复时从快照重建（对齐 Dart selectedSkillIndicesThisTurn）
            state.phase_context.selected_skill_indices_this_turn = skill_actions;
        } // ── 正常流程推导技能行动结束 ──

        // 决定先后手：
        // - 正常流程：resolve_skill_order（应对成功方必定先手），并持久化
        //   skill_first_idx_this_turn（回合作用域，暂停-恢复用）
        // - 恢复流程：从 skill_first_idx_this_turn 重建（换人后速度/先手加值
        //   可能变化，重新推导会得到不同的先后手，破坏恢复语义）
        let (first_idx, second_idx) = if is_resume {
            match state.skill_first_idx_this_turn {
                Some(first) => (
                    first,
                    if skill_actions[1 - first].is_some() {
                        Some(1 - first)
                    } else {
                        None
                    },
                ),
                None => {
                    state.add_log("  双方均无技能行动".to_string());
                    return false;
                }
            }
        } else {
            let order = Self::resolve_skill_order(state, engine, &skill_actions);
            if order.is_empty() {
                state.add_log("  双方均无技能行动".to_string());
                return false;
            }
            let first = order[0];
            let second = if order.len() > 1 { Some(order[1]) } else { None };
            // 持久化先手（暂停-恢复用，回合作用域字段）
            state.skill_first_idx_this_turn = Some(first);
            state.phase_context.current_skill_first_idx = Some(first);
            (first, second)
        };

        // ── 步骤5：先手技能结算（恢复模式 resume_step >= 6 时跳过：已执行） ──
        if resume_step < 6 {
            // BV1QPYN6DEH3 1012s: absorb the attack before leaving at step 7.
            let responder = state.sides[first_idx].current_idx;
            let (defer_exit, commit_exit) = if state.phase_context.counter_success_side == Some(first_idx) {
                skill_actions[first_idx].map_or((false, false), |slot| {
                    // ADR-560：观测施放的是「应对！X」变体名（如 应对！泡沫幻影 /
                    // 应对！遁地）；此前按精确名匹配 → defer_exit=false，引擎先换下
                    // 再让对手打新宠，观测是承伤后脱离（旧宠吃攻击再换）。按基础名归一。
                    let skill = Self::resolve_skill_at(state, first_idx, slot);
                    match BattleSkillSpec::base_skill_name(&skill.name) {
                        "泡沫幻影" => (true, true),
                        // 无风（应对！无风）：先承伤后双方脱离。319797 T15 铁证：
                        // 领域展开(速165) 对 火羽(速225) 回旋风暴 应对成功先手释放无风，
                        // 减伤 50% 后 火羽 仍打旧宠 领域展开 127（494→367），随后
                        // 火羽→霹雳迪迪、领域展开→两面宿傩；旧实现非延迟在 5.5 先把
                        // 领域展开换下，火羽改打新上两面宿傩 83 致死（多扣生命格→提前结束）。
                        "无风" => (true, true),
                        "遁地" => (true, false), // 仅确认承伤后脱离，禁足交互待实测
                        // 哨兵/防过载保护持防御技应对成功时：先减伤承下对方攻击，
                        // 再行动后脱离（389142 T4 应对！硬化后龙卷风仍打旧宠）。
                        // 旧行为在 5.5 立即强制换人把攻击转给新宠（target mismatch）。
                        _ if skill.is_defense()
                            && engine.ability_hooks.should_force_switch_after_action(state, first_idx) =>
                        {
                            (true, true)
                        }
                        _ => (false, false),
                    }
                })
            } else { (false, false) };
            if let Some(skill_idx) = skill_actions[first_idx] {
                state.phase_context.current_skill_choice = choices[first_idx].clone();
                if !Self::execute_skill_for_side(state, engine, first_idx, skill_idx) {
                    // 返回 false 可能是真正分胜负，也可能是阵亡暂停
                    //（process_faints 设置 pending_switch）——暂停时记录恢复点 6
                    if state.pending_switch.is_some() {
                        state.turn_resume_step = 6;
                    }
                    return true;
                }
            }

            // ── 步骤5.A：行动后脱离检查（CORR-BATTLE-012 批D 补接，对齐 Dart
            // skill_phase_resolver.dart:634，激活 shouldForceSwitchAfterAction
            // 死通道：哨兵/防过载保护）。实测走紧急脱离语义路径（clears_stun=true）；
            // skip_new_pet 由 should_new_pet_skip_to_end_after_action 决定
            // （防过载保护=true/哨兵=false）。旗子由下方 5.5 消费点统一执行。
            if !state.sides[first_idx].current_pet().fainted
                && !state.sides[first_idx].skip_to_end
                && engine
                    .ability_hooks
                    .should_force_switch_after_action(state, first_idx)
            {
                let skip_new_pet = engine
                    .ability_hooks
                    .should_new_pet_skip_to_end_after_action(state, first_idx);
                let name = state.sides[first_idx].current_pet().spec.name.clone();
                state.add_log(format!("  {name} 行动后脱离战场"));
                let pet = state.sides[first_idx].current_pet_mut();
                pet.pending_switch_out = true;
                // 防御技应对成功的延迟脱离需走 5.5 的 commit_exit（承伤后由 step7
                // 消费），不得标 emergency（否则 5.5 条件立即换人）。
                pet.pending_switch_out_is_emergency = !(defer_exit && commit_exit);
                pet.pending_force_switch_opts = Some((false, skip_new_pet, true));
            }

            // 步骤5.5：先手方技能结算后立即消费状态脱离标记（风隐等"用完即换"），
            // 让后手方技能作用于新换入的精灵（脱离方避免被攻击）
            let active = state.sides[first_idx].current_pet();
            if !defer_exit || active.pending_switch_out_is_emergency {
                Self::consume_pending_switch_out(state, engine, first_idx);
            } else if commit_exit && active.pending_switch_out && active.switch_lock_turns == 0
                && state.sides[first_idx].current_idx == responder
            {
                // 实机 00:44.641 显示禁止更换，00:45.094 已离场。
                // 只保留这一次的资格，伤害和命中效果仍结算给原精灵。
                state.phase_context.committed_exit = Some((first_idx, responder));
                state.add_log("  应对成功，已预定承伤后脱离".to_string());
            }
            if state.pending_switch.is_some() {
                // 脱离换人暂停：恢复点 6（跳过先手技能，从后手技能继续；
                // consume 幂等，恢复时重复调用安全）
                state.turn_resume_step = 6;
                return true;
            }
        }

        // ── 步骤6：后手技能结算（恢复模式 resume_step >= 7 时跳过：已执行） ──
        if resume_step < 7 {
            if let Some(second) = second_idx {
                if let Some(skill_idx) = skill_actions[second] {
                    if !state.sides[second].skip_to_end {
                        state.phase_context.current_skill_choice = choices[second].clone();
                        if !Self::execute_skill_for_side(state, engine, second, skill_idx) {
                            if state.pending_switch.is_some() {
                                state.turn_resume_step = 7;
                            }
                            return true;
                        }
                    }
                }

                // ── 步骤6.A：后手方行动后脱离检查（CORR-BATTLE-012 批D 补接，
                // 对齐 Dart skill_phase_resolver.dart:702；旗子由下方 6.5 消费）──
                if !state.sides[second].current_pet().fainted
                    && !state.sides[second].skip_to_end
                    && engine
                        .ability_hooks
                        .should_force_switch_after_action(state, second)
                {
                    let skip_new_pet = engine
                        .ability_hooks
                        .should_new_pet_skip_to_end_after_action(state, second);
                    let name = state.sides[second].current_pet().spec.name.clone();
                    state.add_log(format!("  {name} 行动后脱离战场"));
                    let pet = state.sides[second].current_pet_mut();
                    pet.pending_switch_out = true;
                    pet.pending_switch_out_is_emergency = true;
                    pet.pending_force_switch_opts = Some((false, skip_new_pet, true));
                }

                // 步骤6.5：后手方技能结算后消费状态脱离标记
                Self::consume_pending_switch_out(state, engine, second);
                if state.pending_switch.is_some() {
                    state.turn_resume_step = 7;
                    return true;
                }
            }
        }

        // ── 步骤7：残留消费（恢复模式 resume_step >= 8 时跳过） ──
        // 残留检测：状态脱离技能（风隐等）可能标记**非行动方**（如本回合换人、
        // 未使用技能的一方），因此对双方都执行消费（consume 幂等，重复调用安全）。
        // 规则处理：
        // - 刚上场的精灵（本回合入场）→ 脱离被阻止，不换人
        // - 禁足中的精灵 → 脱离被阻止
        // - 其余方 → 正常执行强制换人（暂停模式下设置 pending_switch）
        if resume_step < 8 {
            Self::consume_pending_switch_out(state, engine, 0);
            if state.pending_switch.is_some() {
                state.turn_resume_step = 8;
                return true;
            }
            Self::consume_pending_switch_out(state, engine, 1);
            if state.pending_switch.is_some() {
                state.turn_resume_step = 8;
                return true;
            }
        }

        // ── 步骤9.5：安可瞬时自换（CORR-BATTLE-012 批E-① 补实，对齐 Dart
        // skill_phase_resolver.dart:1125-1165）：使用光系技能后自己下场+返场
        // 一次完整周期（清非永久 buff + 全换人钩子，保留 skillOverrides）。
        // 迭代顺序：Dart 主场方在前；Rust 遵循 CORR-BATTLE-001 改按速度序
        // （同一时间触发的效果按速度序结算）。
        let an_ke_order = engine.sort_by_speed(state, &[0, 1]);
        for &an_ke_side in &an_ke_order {
            if state.sides[an_ke_side].skip_to_end
                || state.sides[an_ke_side].current_pet().fainted
            {
                continue;
            }
            if !state.sides[an_ke_side].current_pet().pending_an_ke_switch {
                continue;
            }
            // 先清标记（一次性消费，避免周期内部再触发）
            let pet = state.sides[an_ke_side].current_pet_mut();
            pet.pending_an_ke_switch = false;
            if crate::engine::switch_phase_resolver::SwitchPhaseResolver::perform_instant_switch_out_and_in(
                state, engine, an_ke_side,
            ) {
                return true;
            }
        }

        // ── 步骤9.6：分离式脱离检测（对齐 Dart skill_phase_resolver.dart:1164-1211
        // 步骤9.6）：过载回路/集中/踏雷等技能在效果结算中置 pending_detached_switch_out，
        // 引擎在此执行**完整下场阶段**（仅下场，返场由回合末 apply_pending_return 处理）。
        // 迭代顺序：Dart 主场方在前；Rust 遵循 CORR-BATTLE-001 改按速度序。
        // 时序：步骤9.5（安可）之后、步骤10 之前。
        let detached_order = engine.sort_by_speed(state, &[0, 1]);
        for &detached_side in &detached_order {
            if state.sides[detached_side].skip_to_end
                || state.sides[detached_side].current_pet().fainted
            {
                continue;
            }
            if !state.sides[detached_side]
                .current_pet()
                .pending_detached_switch_out
            {
                continue;
            }
            // 先清标记（一次性消费，避免下场阶段内部 clearTraitBuffs 再触发检测）
            state.sides[detached_side]
                .current_pet_mut()
                .pending_detached_switch_out = false;
            crate::engine::switch_phase_resolver::SwitchPhaseResolver::perform_detached_switch_out(
                state, engine, detached_side,
            );
        }

        // 防御性清理：清空双方所有透射标记（防跨回合泄漏，对齐 Dart _phaseSkill finally）
        for i in 0..2 {
            for oe in state.sides[i].current_pet_mut().skill_overrides.values_mut() {
                oe.is_pierce_this_turn = false;
            }
        }

        // 技能阶段结束：清空阶段作用域应对字段（counter_success_side 等）
        // 回合作用域 counter_success_side_this_turn 保留到回合末快照。
        // 注意：暂停时提前 return 不清空——phase_context.selected_skill_indices_this_turn
        // 快照得以保留，供恢复时重建 skill_actions。
        state.phase_context.reset_skill();

        false
    }

    /// 消费技能效果设置的脱离标记（[PetBattleState::pending_switch_out]）并执行强制换人。
    ///
    /// 实际实现效果（2026-08-23，对齐 Dart 引擎步骤 5.5/6.5「状态脱离用完即换」）：
    /// - 状态脱离技能（风隐/移花接木/恶意逃离等）与应对脱离技能释放时设置
    ///   [PetBattleState::pending_switch_out]，本方法在技能结算后立即检测并执行换人
    /// - 规则「刚上场的精灵无法被换下场」：本回合入场的精灵（burst_entry_turn == turn，
    ///   排除首回合首发）即使被标记脱离也不换人，标记被清除
    /// - 禁足（switch_lock_turns > 0，石锁/流沙）同样阻止技能效果脱离换人
    /// - **脱离失效一并作废继承队列**（禁足 / 刚上场 / 无替补三分支，CORR-BATTLE-018①）：
    ///   击鼓传花「自己脱离，下个入场精灵继承自己增益」的继承与脱离绑定，脱离未发生
    ///   效果落空，队列不残留（防经后续阵亡换入变相「死切送增益」）
    /// - 无存活替补时跳过换人（清除标记，避免回合末残留）
    /// - **自动模式**（engine.faint_handler.auto_switch == true，MCTS/服务端裁判）：
    ///   自动选择第一只存活替补，不暂停；完整入场（trigger_full_entry = true，
    ///   entryType = active，含对方响应）
    /// - **暂停模式**（auto_switch == false，FFI 交互对战）：设置
    ///   [BattleState::pending_switch]（is_faint = false，choice = None）暂停等待
    ///   玩家选择替换精灵；恢复时由驱动层设置 choice 后经 complete_force_switch 完成
    ///
    /// 幂等：标记在消费后清除，重复调用安全跳过（暂停-恢复时重复调用无副作用）。
    /// pub(crate)：回合末脱离检查（CORR-BATTLE-012 批D，TurnEndPhaseResolver）亦调用。
    pub(crate) fn consume_pending_switch_out(
        state: &mut BattleState,
        engine: &BattleEngine,
        side_idx: usize,
    ) {
        // 跳过：已标记跳过 / 阵亡 / 无脱离标记
        if state.sides[side_idx].skip_to_end {
            return;
        }
        if state.sides[side_idx].current_pet().fainted {
            return;
        }
        if !state.sides[side_idx].current_pet().pending_switch_out {
            return;
        }

        let pet_name = state.sides[side_idx].current_pet().spec.name.clone();
        let switch_lock = state.sides[side_idx].current_pet().switch_lock_turns;
        let burst_entry_turn = state.sides[side_idx].current_pet().burst_entry_turn;

        // 禁足检查：石锁/流沙使敌方 3 回合无法换人，技能效果脱离同样被阻止
        let committed = state.phase_context.committed_exit
            == Some((side_idx, state.sides[side_idx].current_idx));
        if committed {
            state.phase_context.committed_exit = None;
        }
        if switch_lock > 0 && !committed {
            state.sides[side_idx].current_pet_mut().pending_switch_out = false;
            // 脱离失效 → 技能排队的继承一并作废（CORR-BATTLE-018①：击鼓传花
            // 「自己脱离，下个入场精灵继承自己增益」中继承与脱离绑定，脱离未发生
            // 效果落空；掩护「紧急脱离……下个入场精灵获得减伤」同理）。
            state.sides[side_idx].drop_inherited_queue();
            state.add_log(format!(
                "  {} {} 处于禁足状态，脱离被阻止（剩余{}回合）",
                state.sides[side_idx].player_name(),
                pet_name,
                switch_lock
            ));
            return;
        }

        // 「刚上场」规则：本回合入场的精灵无法被换下场。
        // 排除首回合（turn == 1）：首回合双方首发精灵的 burst_entry_turn 也是 1，
        // 但首发精灵不属于「刚换上」，应允许被脱离换下。
        if state.turn > 1 && burst_entry_turn == state.turn {
            state.sides[side_idx].current_pet_mut().pending_switch_out = false;
            state.sides[side_idx].drop_inherited_queue();
            state.add_log(format!(
                "  {} {} 刚上场，本回合无法被换下场，脱离被阻止",
                state.sides[side_idx].player_name(),
                pet_name
            ));
            return;
        }

        // 2026-12-24 用户裁定：处于蓄力技能状态的精灵不会被强制脱离
        // （charging_skill_index 有值 = 蓄力中，脱离标记清除、继承队列作废）。
        if state.sides[side_idx].current_pet().charging_skill_index.is_some() {
            state.sides[side_idx].current_pet_mut().pending_switch_out = false;
            state.sides[side_idx].drop_inherited_queue();
            state.add_log(format!(
                "  {} {} 处于蓄力状态，脱离被阻止",
                state.sides[side_idx].player_name(),
                pet_name
            ));
            return;
        }

        // 查找可换入替补（规则A 单一实现，2026-11-20）：旧实现只滤 is_alive()——
        // 无占位排除、无「随机精灵只与持有者互换」限制 ⇒ 脱离路径可绕开狂欢锁
        //（随机宠在场时可被脱离换去任意队友 / 普通队友在场时可脱离换入随机宠）。
        let alive_indices: Vec<usize> = state.sides[side_idx].switch_in_candidates();
        if alive_indices.is_empty() {
            state.sides[side_idx].current_pet_mut().pending_switch_out = false;
            state.sides[side_idx].drop_inherited_queue();
            state.add_log(format!(
                "  {} {} 欲脱离战场，但没有可替换精灵，脱离取消",
                state.sides[side_idx].player_name(),
                pet_name
            ));
            return;
        }

        // 紧急脱离（掩护/羽刃）：faint 入场语义（对齐 Dart `pendingSwitchOutIsEmergency`
        // 分支——trigger_full_entry=false、is_faint=true、新精灵继续后续行动）。
        if committed && switch_lock > 0 {
            state.add_log(format!("  {pet_name} 获得禁足，已预定的脱离继续执行"));
        }
        let is_emergency = state.sides[side_idx]
            .current_pet()
            .pending_switch_out_is_emergency;

        // B1/B2 脱离参数穿透（CORR-BATTLE-012 批D）：行动后/回合末脱离的
        // trigger_full_entry / skip_new_pet_to_end / clears_stun_eligibility
        // 由接线点写入（对齐 Dart processForceSwitch 各调用点差异），
        // 读取后清除；普通状态脱离为 None（保持原默认）。
        let force_switch_opts = state.sides[side_idx]
            .current_pet_mut()
            .pending_force_switch_opts
            .take();
        let (opts_full_entry, opts_skip_new, opts_clears_stun) =
            force_switch_opts.unwrap_or((
                !is_emergency, false, false,
            ));

        // 清除脱离标记并记录脱离日志（两种模式共用；标记清除后幂等）
        state.sides[side_idx].current_pet_mut().pending_switch_out = false;
        state.sides[side_idx].current_pet_mut().pending_switch_out_is_emergency = false;
        state.add_log(format!(
            "  {} {} {}战场",
            state.sides[side_idx].player_name(),
            pet_name,
            if is_emergency { "紧急脱离" } else { "脱离" }
        ));

        if engine.faint_handler.auto_switch {
            // 自动模式（MCTS/服务端裁判）：自动选第一只存活替补，立即完成换人。
            // 状态脱离 → 完整入场（trigger_full_entry = true，entryType = active，
            // 含对方响应）；紧急脱离 → faint 入场（trigger_full_entry = false）。
            engine.faint_handler.complete_force_switch(
                state,
                side_idx,
                alive_indices[0],
                opts_full_entry,   // trigger_full_entry：默认=状态脱离主动换入/紧急脱离 faint 语义；B1/B2 由 opts 指定
                opts_skip_new,     // skip_new_pet_to_end：防过载保护=true/哨兵/奔波命按调用点
                opts_clears_stun,  // clears_stun_eligibility：B1 紧急脱离语义=true
            );
        } else {
            // 暂停模式（FFI 交互对战）：设置 pending_switch（choice=None），
            // 等玩家选择替换精灵后由驱动层恢复（complete_force_switch）。
            // source 携带脱离原因（如技能名"风隐"），供 UI/日志追踪。
            let reason = state.sides[side_idx]
                .pending_switch_out_reason
                .clone()
                .unwrap_or_else(|| "状态脱离".to_string());
            state.pending_switch = Some(crate::models::battle_state::PendingSwitchRequest {
                side_idx,
                alive_indices,
                is_emergency,
                source: format!("{}（{}）", reason, pet_name),
                // 状态脱离为主动换入（完整入场）；紧急脱离走 faint 入场语义
                trigger_full_entry: opts_full_entry,
                is_faint: is_emergency,
                skip_new_pet_to_end: opts_skip_new,
                clears_stun_eligibility: opts_clears_stun,
                choice: None,
                    ..Default::default()
                });
        }
    }

    /// 解析指定索引的实际技能（对齐 Dart runtimeSkills）。
    ///
    /// 覆盖优先级（对齐 Dart `PetBattleState.runtimeSkills`，由高到低）：
    /// 1. `skill_replacements`（愿力冲击 / 镜像反射复制等一次性替换）
    /// 2. `skill_morphs`（复写/取念/借用：回合开始整格变形，本回合实际可用的技能。
    ///    2026-11-06 补接，CORR-BATTLE-056 / ADR-294 AD-1——此前只写不读，
    ///    抽到的技能从不参与执行）
    /// 3. `qiao_bian_morphs`（巧变变形：使用该槽位时执行变形后的技能）
    /// 4. `runtime_skills_for_side()[idx]`（携带技能 + 通用技能「聚能」+ 授予技能 +
    ///    共鸣「愿力强化」授予的愿力冲击——索引空间与 [LegalActionGenerator] 一致）
    fn resolve_skill_at(
        state: &BattleState,
        side_idx: usize,
        skill_index: usize,
    ) -> BattleSkillSpec {
        let pet = &state.sides[side_idx].current_pet();
        if let Some(replacements) = &pet.skill_replacements {
            if let Some(replaced) = replacements.get(&(skill_index as i32)) {
                return replaced.clone();
            }
        }
        if let Some(morphs) = &pet.skill_morphs {
            if let Some(morphed) = morphs.get(&(skill_index as i32)) {
                return morphed.clone();
            }
        }
        if let Some(morphs) = &pet.qiao_bian_morphs {
            if let Some(morphed) = morphs.get(&(skill_index as i32)) {
                return morphed.clone();
            }
        }
        // 行动技能面末位 = 共鸣授予的愿力冲击（按需构造，避免每次结算深克隆整表）。
        if let Some(wish) = crate::engine::resonance_willpower_strike(state, side_idx) {
            if skill_index == pet.runtime_skills_refs().len() {
                return wish;
            }
        }
        // 越界索引（客户端/探针提交非法下标）**拒绝而非 panic**（与 runtime_skill_count
        // 同纪律；2026-12-14 实证：覆写面短于 spec 面时索引错位直接打崩对局）——
        // 兜底聚能（status、零耗），语义=未执行任何攻击技。
        pet.action_skill_ref(skill_index)
            .cloned()
            .unwrap_or_else(|| BattleSkillSpec {
                id: "skill_gather_fallback".into(),
                name: "聚能".into(),
                r#type: "normal".into(),
                category: "status".into(),
                power: 0,
                energy_cost: 0,
                ..Default::default()
            })
    }

    /// 技能索引空间上界（行动技能面条目数，含共鸣授予的愿力冲击）。
    ///
    /// 越界索引（客户端提交非法下标）一律**拒绝而非 panic**——WASM 边界上 panic
    /// 会直接崩掉浏览器内的对战会话（实证：提交 `skill_index = 4` 且技能只有 4 条时
    /// 触发 `index out of bounds`）。
    pub(crate) fn runtime_skill_count(state: &BattleState, side_idx: usize) -> usize {
        let Some(side) = state.sides.get(side_idx) else {
            return 0;
        };
        let Some(pet) = side.pets.get(side.current_idx) else {
            return 0;
        };
        pet.runtime_skills_refs().len()
            + usize::from(crate::engine::resonance_willpower_strike(state, side_idx).is_some())
    }

    fn resolve_swift_releases(state: &mut BattleState, engine: &BattleEngine,
        attacker_idx: usize, slot: usize, skill: &BattleSkillSpec) -> bool {
        // 步骤10：疾风连袭额外释放（非额外释放时触发）
        // 疾风连袭使用后，释放 releasedSwiftSkillNames 中记录的所有迅捷技能
        // （不扣能量，is_extra_swift_release 标志）。排除自身避免递归。
        // 额外释放的迅捷技能会通过 onAfterSkillUsed 递增翼系计数（若为翼系）。
        if !state.phase_context.is_extra_swift_release
            && !state.sides[attacker_idx].current_pet().fainted
        {
            let actor = state.sides[attacker_idx].current_idx;
            let pet = state.sides[attacker_idx].current_pet_mut();
            if skill.is_swift || pet.permanent_swift_skill_names.contains(&skill.name)
                || pet.released_swift_skill_names.contains(&skill.name) {
                pet.remember_swift(slot, skill);
            }
            // 疾风连袭使用次数+1（永久递增，精灵绑定）
            if skill.name == "疾风连袭" {
                let pet = state.sides[attacker_idx].current_pet_mut();
                pet.ji_feng_lian_xi_use_count += 1;
                state.add_log(format!(
                    "    [疾风连袭] 使用次数+1（当前:{}）",
                    state.sides[attacker_idx].current_pet().ji_feng_lian_xi_use_count
                ));
            }

            if skill.name == "疾风连袭" {
                let pet = state.sides[attacker_idx].current_pet();
                let history: Vec<_> = pet.swift_history().map(|(slot,s)| (slot,s.clone())).collect();
                state.phase_context.is_extra_swift_release = true;
                for (old_slot, past) in history {
                    let team = &state.sides[attacker_idx];
                    if team.current_idx != actor || team.current_pet().fainted { break; }
                    let count = Self::runtime_skill_count(state, attacker_idx);
                    let slot = (0..count).find(|&i| Self::resolve_skill_at(state, attacker_idx, i).name == past.name).unwrap_or(old_slot);
                    if !Self::execute_resolved(state, engine, attacker_idx, slot, Some(past)) {
                        state.phase_context.is_extra_swift_release = false;
                        return false;
                    }
                }
                state.phase_context.is_extra_swift_release = false;
            } else if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
                let extra_indices = effect.get_extra_skill_releases(state, attacker_idx, skill);
                if !extra_indices.is_empty() {
                    // 设置额外释放标志（避免递归触发额外释放）
                    state.phase_context.is_extra_swift_release = true;
                    for idx in extra_indices {
                        let idx = idx as usize;
                        if idx < Self::runtime_skill_count(state, attacker_idx) {
                            if !Self::execute_skill_for_side(state, engine, attacker_idx, idx) {
                                state.phase_context.is_extra_swift_release = false;
                                return false;
                            }
                        }
                    }
                    state.phase_context.is_extra_swift_release = false;
                }
            }
        }

        true
    }

    /// 巧变变形两向处理（对齐 Dart `_executeSkillForSide` 巧变段 +
    /// `_triggerQiaoBianMorph`）。
    ///
    /// 变形（E-24-8）：从 `state.global_skill_pool` 中筛选符合范围的技能
    /// （排除当前技能自身与「聚能」；`special=sameType` 额外要求与原技能同系别），
    /// **随机**取一个写入 `qiao_bian_morphs[skill_index]`，并把该技能的
    /// `skill_overrides.cost_delta` 置为 -1（能耗-1）。
    ///
    /// 还原（E-24-9）：使用变形技能后移除变形条目与对应的能耗覆写。
    ///
    /// 候选为空（范围内无其他技能）→ 不变形，仅记日志（Dart 同口径）。
    ///
    /// 随机口径：与引擎其它随机点一致（`web_time` 纳秒取模，无 `rand` 依赖）；
    /// 候选列表先按技能名排序，保证同一状态下候选集合确定（仅取值随机）。
    fn apply_qiao_bian(
        state: &mut BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        skill_index: usize,
        original: &BattleSkillSpec,
    ) {
        // Work from the skill that actually ran. Its effect may already have rotated
        // the carried slots (过山车) or applied a replacement.
        let pet = state.sides[attacker_idx].current_pet();
        let slot = skill_index as i32;
        if let Some(m) = pet.qiao_bian_morphs.as_ref().and_then(|m| m.get(&slot)) {
            // A higher-priority temporary replacement did not spend this morph.
            if pet.skill_replacements.as_ref().is_some_and(|r| r.contains_key(&slot))
                || pet.skill_morphs.as_ref().is_some_and(|r| r.contains_key(&slot))
                || m.name != original.name || m.id != original.id { return; }
            let pet = state.sides[attacker_idx].current_pet_mut();
            if let Some(map) = &mut pet.qiao_bian_morphs {
                map.remove(&slot);
                if map.is_empty() { pet.qiao_bian_morphs = None; }
            }
            let msg = format!("  [巧变] {} 使用变形技能「{}」后变回原技能",
                pet.spec.name, original.name);
            state.add_log(msg);
            return;
        }

        // Native scope precedes grants. Only choose from this battle's versioned pool.
        let grant;
        let scope = if let Some(scope) = &original.qiao_bian_scope {
            scope
        } else {
            if skill_index >= pet.carried_skills_override.as_ref().unwrap_or(&pet.spec.skills).len().min(4) { return; }
            grant = engine.ability_hooks.get_granted_qiao_bian_scope(state, attacker_idx, original);
            let Some(scope) = grant.as_ref() else { return; };
            scope
        };
        let pet_name = &pet.spec.name;
        let same_type_only = scope.special.as_deref() == Some("sameType");
        let eligible = |c: &&BattleSkillSpec| c.is_morph_target() && c.name != original.name && c.name != "聚能"
            && (!same_type_only || c.r#type == original.r#type) && scope.matches(c);
        let mut candidates: Vec<&BattleSkillSpec> = if scope.special.as_deref() == Some("bugSong") {
            state.global_skill_pool.get("虫鸣").into_iter().filter(eligible).collect()
        } else {
            state.global_skill_pool.values().filter(eligible).collect()
        };

        if candidates.is_empty() {
            // A cross-team rotation may have replaced this slot during the cast.
            // Only the source can become vacant, never the newly arrived move.
            let carried = pet.carried_skills_override.as_deref().unwrap_or(&pet.spec.skills);
            if !carried.get(skill_index).is_some_and(|s| s.id == original.id) { return; }
            let pet_name = pet_name.clone();
            state.sides[attacker_idx].current_pet_mut().vacant_qiao_slots |= 1u32.checked_shl(skill_index as u32).unwrap_or(0);
            state.add_log(format!(
                "  [巧变] {} 使用「{}」，无可用候选，巧变槽留空",
                pet_name, original.name
            ));
            return;
        }

        let idx = crate::engine::pseudo_random::pick_index(
            state,
            0x51A0_0001 ^ (skill_index as u64),
            candidates.len(),
        );
        // Select the same lexical rank as sorting, in linear time. Clone only the winner.
        let morphed = (**candidates.select_nth_unstable_by(idx, |a,b| a.name.cmp(&b.name)).1).clone();
        let pet_name = pet_name.clone();
        let morphed_name = morphed.name.clone();

        let pet = state.sides[attacker_idx].current_pet_mut();
        pet.qiao_bian_morphs
            .get_or_insert_with(std::collections::HashMap::new)
            .insert(skill_index as i32, morphed);
        // 能耗-1 不在此处写 skill_overrides（Dart 以技能 id 为键、按实例隔离；
        // Rust 以技能名为键会污染同名技能的永久累积）——改由能耗计算按**该槽位
        // 是否正在执行变形目标**应用，见 execute_skill_for_side 能耗块的
        // 「巧变变形技能的能耗-1」。

        state.add_log(format!(
            "  [巧变] {} 使用「{}」后变形为「{}」（能耗-1），使用后变回原技能",
            pet_name, original.name, morphed_name
        ));
    }

    /// 能量不足处理（对齐 Dart onEnergyShortfall 调用链：正常释放 L1792-1819 /
    /// 蓄力开始 L1580-1601）。
    ///
    /// 调用顺序（与 Dart `traitHandled || skillHandled` 短路一致）：
    /// 1. 先查特性钩子 [AbilityHooks::on_energy_shortfall]（如"石头大餐"/"盛宴"）
    /// 2. 未处理再查技能效果 [SkillEffect::on_energy_shortfall]（如"骗局"）
    ///
    /// 返回值：
    /// - `Some(cost)`：本次实际扣除能量。HP 已替代缺口（或未处理）时
    ///   cost = 当前能量（扣到下限 0 继续释放，不跳过——用户规则 2026-07-17）；
    ///   能量充足时原样返回
    /// - `None`：HP 支付致濒死，技能跳过（调用方直接 return true）
    ///
    /// [mode] 仅用于日志文案（"释放" / "蓄力"）。
    fn resolve_energy_shortfall(
        state: &mut BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        energy_cost: i32,
        mode: &str,
    ) -> Option<i32> {
        let pet_energy = state.sides[attacker_idx].current_pet().energy;
        if pet_energy >= energy_cost {
            return Some(energy_cost);
        }
        let shortfall = energy_cost - pet_energy;
        // 1. 先查特性钩子（HP 代能量，如"石头大餐"）
        let trait_handled = engine
            .ability_hooks
            .on_energy_shortfall(state, attacker_idx, energy_cost, shortfall);
        // 2. 未处理再查技能效果（特性已处理则短路，对齐 Dart `traitHandled || ...`）
        let skill_handled = if trait_handled {
            true
        } else {
            match engine.skill_effect_registry.resolve(&skill.name) {
                Some(effect) => {
                    let mut ctx = crate::engine::effect_context::EngineContext::new(
                        state, attacker_idx, defender_idx,
                    ).with_rules(engine.rules());
                    effect.on_energy_shortfall(&mut ctx, attacker_idx, skill, energy_cost, shortfall)
                }
                None => false,
            }
        };
        if skill_handled {
            // HP 已替代缺口能量：effective_cost 降为剩余能量正常扣除
            let adjusted = state.sides[attacker_idx].current_pet().energy;
            // HP 支付可能导致濒死（本身残血 + 缺口大），此时技能不释放
            if state.sides[attacker_idx].current_pet().fainted {
                state.add_log(format!(
                    "  {} {} 消耗生命代替能量后阵亡，跳过 {}",
                    state.sides[attacker_idx].player_name(),
                    state.sides[attacker_idx].current_pet().spec.name,
                    skill.name
                ));
                // P1-13：HP 代能量致死立即结算阵亡（扣命/换人/判负），
                // 避免阵亡精灵残留在场（此前推迟到回合末 → 后手技能落空/时序错乱）。
                engine.faint_handler.process_faints(state, &[attacker_idx, defender_idx]);
                return None;
            }
            Some(adjusted)
        } else {
            // 用户规则（对齐 Dart 2026-07-17）：能量不足不跳过，
            // effective_cost 调整为 pet.energy（扣到下限 0）继续执行
            state.add_log(format!(
                "  {} {} 能量不足（当前:{}, 需要:{}），扣到下限继续{} {}",
                state.sides[attacker_idx].player_name(),
                state.sides[attacker_idx].current_pet().spec.name,
                pet_energy,
                energy_cost,
                mode,
                skill.name
            ));
            Some(pet_energy)
        }
    }

    /// 为某方执行一次技能结算（含连击逐段结算）。
    ///
    /// 返回 true 表示战斗继续，false 表示已分胜负。
    ///
    /// 连击逐段实时结算（对齐真游戏机制，用户确认 2026-08-23）：
    /// - 每段独立重新计算完整伤害链（实时属性：能力等级 buffs ±10%/层 +
    ///   条件被动加成），段间 buff 变化会反映到下一段伤害
    /// - 段间触发效果（每段独立生效）：
    ///   1. 受击被动监听 [SkillEffectRegistry::invoke_after_taken_damage]
    ///      （如"嗜痛"每受 1 次伤害双攻+40%，面对连击时敌方受伤不断增加）
    ///   2. 受击反击 [AbilityHooks::on_after_damage_taken]
    ///      （如"刺肤"每段连击独立反击，无属性物攻，用实时攻击力计算）
    ///   3. 吸血结算（如"贪得无厌"每段吸血溢出转物攻，下一段伤害更高）
    /// - 中段阵亡：防守方在连击中间阵亡时，后续段继续打空（伤害 0），
    ///   阵亡结算推迟到连击结束后统一处理；先阵亡的一方判负
    ///   （石冠王蜥"双方最后一命 + 用防御 + 被主伤害打死 + 反击触发"
    ///   的特殊反转规则保留：攻击方先扣命格）
    /// 龙噬印记增益（对齐 Dart 步骤9 后的 `applyDragonMarkBuff`）：
    /// 技能耗 == 3 且己方龙噬印记层数 > 0 → 双攻 +4 层（2026-09-02 官方 +40%）。
    /// 同回合**首次施加**印记抑制（`dragon_mark_applied_turn == 当前回合` → 跳过），
    /// 刷新（旧回合号）正常触发。攻击路径与状态/防御路径都调用（龙威即状态 3 费）。
    fn resolve_dragon_mark_buff(state: &mut BattleState, attacker_idx: usize, skill: &BattleSkillSpec) {
        let source = state.sides[attacker_idx].pets.get(state.sides[attacker_idx].current_idx)
            .and_then(|pet| pet.parameter_source.clone());
        static ORIGINAL: crate::balance::BattleRules = crate::balance::BattleRules::UPSTREAM;
        let parameters = source.as_deref().unwrap_or(&ORIGINAL);
        if state.sides[attacker_idx].current_pet().fainted || skill.energy_cost != parameters.param_i32(486, 3) {
            return;
        }
        if state.sides[attacker_idx]
            .stacks_of(crate::models::team_mark::MarkType::Dragon)
            <= 0
        {
            return;
        }
        if state.sides[attacker_idx].dragon_mark_applied_turn == Some(state.turn) {
            state.add_log(format!(
                "    [龙噬印记] {} 印记本回合刚施加，不触发增益（施加回合:{}）",
                state.sides[attacker_idx].current_pet().spec.name,
                state.turn
            ));
            return;
        }
        crate::engine::mark_effect_resolver::MarkEffectResolver::apply_dragon_mark_buff(
            state,
            attacker_idx,
        );
        state.add_log(format!("    [龙噬印记] {} {v0}费技能触发双攻增益（+{v1}层/各，萌芽加成另计）",
            state.sides[attacker_idx].current_pet().spec.name,
                v0 = parameters.param_i32(486, 3),
                v1 = parameters.param_i32(853, 4)));
    }

    /// 选择系统步骤 9.5/9.6（对齐 Dart `_executeSkillForSide` 步骤9.5/9.6，DBT-ENGINE-008 ②）：
    ///
    /// 9.5 记录：固有选择技能（`is_choice_skill`）或被 A 类特性授予选择的技能
    /// （`get_granted_skill_choice` 非 null），使用后：
    /// - `skill_choice_history[skill.id][choice] += 1`（C 类特性「猫精灵的礼物」
    ///   查询"明暗各 N 次 = 完整使用 N 次"）；
    /// - `choice_skill_use_count += 1`（「做好事/吃独食」查询）。
    ///
    /// 9.6 额外触发：「一意孤行」（相同 choice）/「有求必应」（相反 choice）——
    /// 经 `on_choice_skill_used` 通知 + `get_extra_choice_to_trigger` 查询；
    /// 命中则切换 currentSkillChoice 并**重新调用 WithChoice 钩子**；若为攻击技能，
    /// 还按 `extra_cast_single_damage` 对同一目标补第二段伤害包（语料 245468 T3/T5
    /// 友谊满溢两行同额伤害；不重跑通用 on_after_skill_used 防明分支 +20 双计）；
    /// 同时按 extraChoice 计入历史与计数；随后 `should_cooldown_skill` 命中时对
    /// 仅本次使用的技能冷却 1 回合。
    ///
    /// 精灵绑定语义：history / use_count / cooldowns 均精灵绑定，换人不清除。
    fn resolve_choice_system(
        state: &mut BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
        skill_index: usize,
        extra_cast_single_damage: i32,
    ) {
        if state.sides[attacker_idx].current_pet().fainted {
            return;
        }
        let effect = engine.skill_effect_registry.resolve(&skill.name);
        let is_inherent_choice = effect.map(|e| e.is_choice_skill()).unwrap_or(false);
        let granted = engine
            .ability_hooks
            .get_granted_skill_choice(state, attacker_idx, skill);
        // 冷却针对全部已释放技能，额外分支不重复计入冷却。
        if engine.ability_hooks.should_cooldown_skill(state, attacker_idx, skill) {
            use crate::engine::effect_context::EffectContext as _;
            crate::engine::effect_context::EngineContext::new_status(state, attacker_idx).with_rules(engine.rules())
                .add_skill_cooldown(attacker_idx, &skill.name, engine.rules().param_i32(699, 1));
        }
        let is_choice = is_inherent_choice || granted.is_some();
        if !is_choice {
            return;
        }

        // ── 9.5 记录 ──
        let choice_str = state
            .phase_context
            .current_skill_choice
            .clone()
            .unwrap_or_else(|| "light".to_string());
        let choice = crate::models::skill_choice::SkillChoice::parse(&choice_str);
        {
            let pet = state.sides[attacker_idx].current_pet_mut();
            let key = skill.id.clone();
            let history = pet.skill_choice_history.entry(key).or_default();
            *history.entry(choice).or_insert(0) += 1;
            pet.choice_skill_use_count += 1;
            let use_count = pet.choice_skill_use_count;
            let name = pet.spec.name.clone();
            state.add_log(format!(
                "    [选择系统] {} 使用选择技能 {}（分支:{}，累计使用次数:{}）",
                name,
                skill.name,
                if choice == crate::models::skill_choice::SkillChoice::Dark { "暗" } else { "明" },
                use_count
            ));
        }

        // ── 9.6 额外触发 ──
        engine
            .ability_hooks
            .on_choice_skill_used(state, attacker_idx, skill, choice);
        let extra = engine
            .ability_hooks
            .get_extra_choice_to_trigger(state, attacker_idx, skill, choice);
        if let Some(extra_choice) = extra {
            // 切换 choice 并重新调用 WithChoice 钩子（不重新结算伤害）
            let prev = state.phase_context.current_skill_choice.replace(format!("{extra_choice}"));
            // Replay the branch's own hooks only, not the general skill-used listeners.
            let effect_ref = effect;
            if let Some(e) = effect_ref.filter(|_| is_inherent_choice) {
                let target = state.opponent_index(attacker_idx);
                let counter = state.phase_context.counter_success_side == Some(attacker_idx);
                let mut ctx = crate::engine::effect_context::EngineContext::new(state, attacker_idx, target).with_rules(engine.rules());
                e.on_after_skill_used(&mut ctx, attacker_idx, skill, skill);
                if counter {
                    let result = crate::models::damage_result::DamageResult::new(0, 0, 0, 1.0, 1, 0);
                    e.apply_on_counter_success_with_choice(&mut ctx, attacker_idx, target, skill, &result, extra_choice);
                }
            }
            if skill.is_attack() {
                let defender_now = state.opponent_index(attacker_idx);
                // 有求必应/一意孤行的额外 choice 在游戏里会再打一次完整伤害行
                // （245468 T3/T5 友谊满溢观测两行同额伤害；旧实现只重放 choice
                // 钩子不结算伤害，只有一半）。仅对同一目标补第二段伤害包，不重跑
                // 通用 on_after_skill_used 监听（避免明分支永久+20 双计）。
                if extra_cast_single_damage > 0
                    && !state.sides[defender_now].current_pet().fainted
                {
                    let (actual_damage, damage_negated, _) = Self::apply_attack_packet(
                        state,
                        engine,
                        attacker_idx,
                        defender_now,
                        extra_cast_single_damage,
                        crate::abilities::ability_hooks::DamageSource::MainSkill,
                    );
                    if !damage_negated {
                        state.add_log(format!(
                            "    [额外选择] 造成 {} 伤害 ({} HP:{}/{})",
                            actual_damage,
                            state.sides[defender_now].current_pet().spec.name,
                            state.sides[defender_now].current_pet().current_hp,
                            state.sides[defender_now].current_pet().max_hp
                        ));
                        let is_counter_success =
                            state.phase_context.counter_success_side == Some(attacker_idx);
                        let countered_skill_category =
                            Self::countered_skill_category_for(state, attacker_idx);
                        state.add_event(crate::models::battle_event::BattleEvent::Damage {
                            attacker_id: state.sides[attacker_idx].current_pet().spec.id.clone(),
                            defender_id: state.sides[defender_now].current_pet().spec.id.clone(),
                            skill_id: skill.id.clone(),
                            skill_name: skill.name.clone(),
                            damage: actual_damage,
                            defender_hp_after: state.sides[defender_now].current_pet().current_hp,
                            hit_count: 1,
                            is_counter_success,
                            countered_skill_category,
                            derivation: None,
                        });
                    }
                }
                if let Some(e) = effect_ref {
                    let result = crate::models::damage_result::DamageResult::new(0, 0, 0, 1.0, 1, 0);
                    let mut c = crate::engine::effect_context::EngineContext::new(
                        state, attacker_idx, defender_now,
                    ).with_rules(engine.rules());
                    e.apply_after_damage_with_choice(
                        &mut c,
                        attacker_idx,
                        defender_now,
                        &skill,
                        &result,
                        extra_choice,
                    );
                }
                engine.ability_hooks.apply_granted_choice_after_damage(
                    state, attacker_idx, state.opponent_index(attacker_idx), skill,
                    &crate::models::damage_result::DamageResult::new(0, 0, 0, 1.0, 1, 0),
                    extra_choice,
                );
            } else {
                if let Some(e) = effect_ref {
                    let mut c = crate::engine::effect_context::EngineContext::new_status(
                        state, attacker_idx,
                    ).with_rules(engine.rules());
                    e.apply_status_effect_with_choice(&mut c, attacker_idx, &skill, extra_choice);
                }
                engine.ability_hooks.apply_granted_choice_status_effect(
                    state, attacker_idx, skill, extra_choice,
                );
            }
            // 计入历史（按 extraChoice）与计数
            {
                let pet = state.sides[attacker_idx].current_pet_mut();
                let history = pet
                    .skill_choice_history
                    .entry(skill.id.clone())
                    .or_default();
                *history.entry(extra_choice).or_insert(0) += 1;
                pet.choice_skill_use_count += 1;
            }
            state.phase_context.current_skill_choice = prev;
        }

        let _ = skill_index; // 槽位预留（冷却按技能名记录，与覆写通道同 key）
    }

    /// 「应对后对敌方造成反击伤害」消费端（官方文本：听桥 / 硬门）。
    ///
    /// 技能效果在应对成功时经 `set_counter_damage_on_hit` 置位（威力/系别/类别）；
    /// 此处立即结算一次独立伤害（不扣能量、不触发反击/特性链以免递归）并清空标记。
    /// 放在**应对后置效果**处而非受击处：硬门会打断被应对技能，被应对技能可能不落地。
    ///
    /// 听桥的威力 =「被应对技能威力」取**有效威力**（含条件固定/百分比与特性修正），
    /// 在此时按对手当前状态现算：若被应对技能有「使用后条件」且反击先扣血（如筛管奔流
    /// 生命>80% +75），反击威力须按反击发生前的满血判定，不能取 `spec.power` 基础值。
    /// 该反击在防御技能先手时立即扣血，随后对手原技能再按扣血后的生命判条件，
    /// 两条连锁均由此处时点自然成立。
    fn resolve_counter_damage(
        state: &mut BattleState,
        engine: &BattleEngine,
        countering_idx: usize,
        counter_skill: &BattleSkillSpec,
    ) {
        let opponent_idx = state.opponent_index(countering_idx);
        if state.sides[opponent_idx].current_pet().fainted {
            return;
        }
        let staged = state.sides[countering_idx]
            .current_pet()
            .counter_damage_on_hit
            .clone();
        let Some((power, ty, category)) = staged else {
            return;
        };
        state.sides[countering_idx].current_pet_mut().counter_damage_on_hit = None;
        if power <= 0 {
            return;
        }
        let mut power = power;
        if BattleSkillSpec::base_skill_name(&counter_skill.name) == "听桥" {
            if let Some(countered) = state
                .phase_context
                .countered_skill_specs
                .get(&countering_idx)
                .cloned()
            {
                let (next_mult, next_flat) = {
                    let pet = state.sides[opponent_idx].current_pet();
                    let next_mult = pet
                        .next_attack_power_multiplier
                        .filter(|m| *m > 0.0)
                        .unwrap_or(1.0);
                    let next_flat = pet.next_attack_power_flat_bonus.unwrap_or(0);
                    (next_mult, next_flat)
                };
                let (_, _, _, final_power, _) = Self::calculate_damage(
                    state,
                    engine,
                    opponent_idx,
                    countering_idx,
                    &countered,
                    countered.energy_cost,
                    next_mult,
                    next_flat,
                    None,
                );
                if final_power > 0 {
                    power = final_power;
                }
            }
        }
        let spec = BattleSkillSpec {
            id: "counter_skill".to_string(),
            name: "反击".to_string(),
            power,
            r#type: ty,
            category,
            energy_cost: 0,
            ..Default::default()
        };
        let counter_attacker = state.sides[countering_idx].current_pet().clone();
        let counter_defender = state.sides[opponent_idx].current_pet().clone();
        // 特性条件属性加成必须进反伤公式（2026-12-24 用户口径：听桥/硬门吃被反伤方的
        // 物防影响——棋绮后「渗透」攻防+5%/层 → 层数越高反伤越低）。旧实现传 0 会漏掉
        // 渗透等走 get_conditional_stat_bonus 通道的攻/防加成（能力等级 buff 本来就在
        // effective_damage_base 里生效，不受影响）。
        let damage = {
            let cond = |side_idx: usize, stat: &str| {
                engine
                    .ability_hooks
                    .get_conditional_stat_bonus(state, side_idx, stat)
            };
            // #572（@pack-carben #577）：听桥/硬门反击按目标携带系别查受击特性
            // （偏振等独立 ×0.6）；旧实现传 1.0 绕过受击查询，偏振目标实扣 107
            // vs 模拟 179。免伤特性（返回 ≤0）时本次反击不落地。
            let incoming = engine.ability_hooks.get_incoming_damage_modifier(
                state, opponent_idx, &spec.r#type, DamageSource::CounterAttack, spec.energy_cost,
            );
            if incoming <= 0.0 {
                return;
            }
            engine.calculate_skill_damage(
                &counter_attacker,
                &counter_defender,
                &spec,
                countering_idx,
                opponent_idx,
                &cond,
                0.0,
                0.0,
                None,
                incoming,
                0,
                1.0,
                // ADR-334：应对反击不采集推演（推演只描述主伤害结算）。
                None,
            )
        };
        // 受击反击类特性（刺肤/乌龟塔等）在承受「应对反击」伤害后也触发：
        // 156844 T1 铁证：帅帅魔偶 听桥反击 命中石冠王蜥 185 后，石冠王蜥「刺肤」
        // 对帅帅魔偶反击 48（观测 counterAttack 行）；旧实现不派发 on_after_damage_taken，
        // 该行缺失 only_obs。查询在扣血前（保留原防守方状态），应用在扣血后；
        // apply_counter_attack 本身不走受击钩子，不会递归。
        let pending_counter = if damage > 0 {
            engine.ability_hooks.on_after_damage_taken(
                state,
                countering_idx,
                opponent_idx,
                &spec,
                damage.max(1),
                1.0,
                1,
            )
        } else {
            None
        };
        let actual = state.sides[opponent_idx]
            .current_pet_mut()
            .take_damage(damage.max(1));
        state.add_log(format!(
            "    [应对反击] 对 {} {} 造成 {} 伤害（HP:{}/{})",
            state.sides[opponent_idx].player_name(),
            state.sides[opponent_idx].current_pet().spec.name,
            actual,
            state.sides[opponent_idx].current_pet().current_hp,
            state.sides[opponent_idx].current_pet().max_hp
        ));
        if actual > 0 {
            if let Some(counter) = pending_counter {
                Self::apply_counter_attack(
                    state,
                    engine,
                    opponent_idx,
                    countering_idx,
                    &counter_defender,
                    &counter,
                    1,
                );
            }
        }
    }

    /// 「使用次数+1」额外释放消费端（对齐 Dart `pendingSkillUsageBonusNextTurn`
    /// 与 `SkillEffect::get_extra_use_count`）。
    ///
    /// 来源：电磁偏转（应对攻击：下回合所选技能使用次数+1）、集中/踏雷（脱离返场标记附带）、
    /// 过载回路类技能效果。挂起计数为一次性：本次技能结算后追加执行 N 次同技能并清零。
    ///
    /// [skill_index] 为本次实际执行的技能槽位；[skill_name] 供效果层查询额外次数。
    /// 返回 false = 会话需终止（阵亡结算等致命路径）。
    fn resolve_extra_uses(
        state: &mut BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        skill_index: usize,
        skill: &BattleSkillSpec,
        actor: usize,
        claimed_bonus: i32,
    ) -> bool {
        if state.sides[attacker_idx].current_idx != actor
            || state.phase_context.is_extra_swift_release
            || state.sides[attacker_idx].current_pet().fainted
        {
            return true;
        }
        let skill_name = skill.name.as_str();
        // claimed_bonus = 技能开始前已挂起的额度。本回合内新写入的额度（踏雷/集中
        // 自带 detach-return 附加）留给下一回合——避免同回合自我重触发
        // （踏雷 bug 实证：同写同耗会让迸发复制翻倍）。
        let effect_extra = engine
            .skill_effect_registry
            .resolve(skill_name)
            .map(|e| e.get_extra_use_count(state, attacker_idx, skill))
            .unwrap_or(0)
            .max(0);
        // Consume the entry grant only on a completed, non-recursive use.
        let pipa = state.sides[attacker_idx].current_pet_mut().trait_buffs.remove("噼啪！").is_some();
        // ADR-571 D32：同宠可同时持有种族特性「噼啪！」与血脉特性「噼啪噼啪！」
        // （spec.skills 含两条特性伪技能 200162 + 280033）；两者均给入场首次行动
        // 所选技能使用次数+1 → 156844 T23 雷暴 观测 3 次施放（主使用 +2 额外），
        // 旧实现只认单 trait_buffs 标记给 +1（2 次）。按伪技能名单计数。
        let pipa_bonus = if pipa {
            let pet = state.sides[attacker_idx].current_pet();
            let n = pet
                .spec
                .skills
                .iter()
                .filter(|s| matches!(s.name.as_str(), "噼啪！" | "噼啪噼啪！"))
                .count() as i32;
            n.max(1)
        } else {
            0
        };
        let extra_times = claimed_bonus.max(0) + effect_extra + pipa_bonus;
        if extra_times == 0 || state.phase_context.chain_target.is_none() {
            return true;
        }
        state.add_log(format!(
            "    [额外释放] {} 的 {} 使用次数+{}（不扣能量）",
            state.sides[attacker_idx].current_pet().spec.name,
            skill_name,
            extra_times
        ));
        state.phase_context.is_extra_swift_release = true;
        for _ in 0..extra_times {
            if state.phase_context.chain_target.is_none() { break; }
            if state.sides[attacker_idx].current_idx != actor || state.sides[attacker_idx].current_pet().fainted {
                break;
            }
            if !Self::execute_resolved(state, engine, attacker_idx, skill_index, Some(skill.clone())) {
                state.phase_context.is_extra_swift_release = false;
                return false;
            }
        }
        state.phase_context.is_extra_swift_release = false;
        true
    }

    /// ADR-571 D32：消费「应对！捧杀」延迟萌化标记（在目标本次行动伤害结算后）。
    pub(crate) fn consume_pending_pengsha_moe(state: &mut BattleState, side: usize, engine: &BattleEngine) {
        use crate::engine::effect_context::EffectContext;
        let stacks = state
            .sides
            .get_mut(side)
            .and_then(|sd| sd.current_pet_mut().trait_buffs.remove("_pengsha_pending_moe"))
            .unwrap_or(0);
        if stacks > 0 {
            let mut ctx = crate::engine::effect_context::EngineContext::new_status(state, side).with_rules(engine.rules());
            ctx.add_moe_stacks(side, stacks);
        }
    }

    fn execute_skill_for_side(state: &mut BattleState, engine: &BattleEngine, attacker_idx: usize, skill_index: usize) -> bool {
        Self::execute_resolved(state, engine, attacker_idx, skill_index, None)
    }

    fn release_turbine(state: &mut BattleState, engine: &BattleEngine, side: usize, actor: usize) -> bool {
        let team = &state.sides[side];
        let pet = team.current_pet();
        if pet.wing_skill_use_count < engine.rules().param_i32(817, 3) || pet.fainted || team.current_idx != actor
            || state.phase_context.is_extra_swift_release {
            return true;
        }
        let count = pet.carried_skills_override.as_ref().unwrap_or(&pet.spec.skills).len();
        let Some(slot) = (0..count).find(|&i| {
            let skill = Self::resolve_skill_at(state, side, i);
            skill.name == "疾风涡轮" && !pet.blocks_devolved_skill(&skill)
        })
            else { return true; };
        state.sides[side].current_pet_mut().wing_skill_use_count -= engine.rules().param_i32(817, 3);
        state.add_log(format!("    [疾风涡轮] 翼系技能累计 {v0} 次，额外释放！",
                v0 = engine.rules().param_i32(817, 3)));
        Self::execute_skill_for_side(state, engine, side, slot)
    }

    fn execute_resolved(
        state: &mut BattleState, engine: &BattleEngine, attacker_idx: usize,
        skill_index: usize, repeat: Option<BattleSkillSpec>,
    ) -> bool {
        let defender_idx = state.opponent_index(attacker_idx);

        // A released chain belongs to one pair of combatants. Survival in-place permits another release.
        let pair = (state.sides[attacker_idx].current_idx, state.sides[defender_idx].current_idx);
        let chained = repeat.is_some() || state.phase_context.is_extra_burst_execution
            || state.phase_context.is_extra_swift_release || state.phase_context.is_extra_use_release;
        if !chained {
            state.phase_context.chain_target = Some(pair);
        } else if state.phase_context.chain_target != Some(pair)
            || state.winner.is_some() || state.pending_switch.is_some()
            || state.sides[defender_idx].current_pet().fainted {
            return true;
        }

        // 索引越界防护（2026-09-21）：客户端可提交任意下标，越界在 WASM 边界上会
        // panic 并带崩整个对战会话（实证：4 技能精灵收到 skill_index=4）。
        // 合法下标的真相源 = runtime_skills()（携带 + 聚能 + 授予），此处只做兜底拒绝。
        if skill_index >= Self::runtime_skill_count(state, attacker_idx) {
            state.add_log(format!(
                "  [拒绝] {} 提交的技能索引 {} 越界（可用技能 {} 个），本回合跳过该技能",
                state.sides[attacker_idx].player_name(),
                skill_index,
                Self::runtime_skill_count(state, attacker_idx)
            ));
            return true;
        }

        // 技能冷却硬拦截（2026-11-11 用户实测「防御技能仍能连续使用」）：
        // legal_action_generator 只过滤 AI 合法动作，人类提交路径此前无任何消费方，
        // 冷却表写了但拦不住（defense_cooldown.rs 也只验了「表=1」没验「用不了」）。
        // 此处为提交路径的单点拦截，与 AI 过滤同一键空间（技能名）。
        // Resolve once. An extra use replays the paid skill even if it moved the team slots.
        let actor = state.sides[attacker_idx].current_idx;
        let skill = repeat.unwrap_or_else(|| Self::resolve_skill_at(state, attacker_idx, skill_index));
        // 选招后可能被先手萌化，追加释放也须按当前阶位重新检查。
        if state.sides[attacker_idx].current_pet().blocks_devolved_skill(&skill) {
            state.add_log(format!("  [拒绝] 退化期间不能使用传说专属技能「{}」", skill.name));
            return true;
        }
        if !chained && state.sides[attacker_idx].current_pet().skill_cooldowns.contains_key(&skill.name) {
            let name = &skill.name;
            state.add_log(format!(
                "  [拒绝] {} 的技能「{}」冷却中，本回合无法使用",
                state.sides[attacker_idx].player_name(),
                name
            ));
            return true;
        }

        // 攻击方已阵亡或被标记跳过（使用索引访问避免持有引用）
        if state.sides[attacker_idx].skip_to_end || state.sides[attacker_idx].current_pet().fainted {
            state.add_log(format!("  {} 跳过技能", state.sides[attacker_idx].player_name()));            return true;
        }
        // 防守方已阵亡（无目标）
        if state.sides[defender_idx].current_pet().fainted {
            state.add_log(format!(
                "  {} {} 已倒下，无目标",
                state.sides[defender_idx].player_name(),
                state.sides[defender_idx].current_pet().spec.name
            ));
            return true;
        }

        let pet_name = state.sides[attacker_idx].current_pet().spec.name.clone();

        let skill_name = skill.name.clone();

        // 认领「下回合所选技能使用次数+1」额度（技能开始前快照并清零挂起计数）。
        // 本回合内效果新写入的额度（踏雷/集中的 detach-return）留给下一回合，
        // 防止同回合写+耗导致自我重触发（踏雷复制翻倍 bug 实证）。
        let claimed_usage_bonus =
            std::mem::take(&mut state.sides[attacker_idx].current_pet_mut().pending_skill_usage_bonus_next_turn)
                .max(0);

        // 大火球「持久免蓄力」标志转移（对齐 Dart `_executeSkillForSide` 开头）：
        // onAfterSkillDamage 直接置 nextSkillNoCharge 会被回合末清空，故先挂
        // pendingNoChargeNextSkill（跨回合持久），此处转移为 nextSkillNoCharge。
        // 转移时机在蓄力机制判定之前，蓄力技能可跳过蓄力直接释放。
        if state.sides[attacker_idx].current_pet().pending_no_charge_next_skill {
            state.sides[attacker_idx].current_pet_mut().pending_no_charge_next_skill = false;
            state.sides[attacker_idx].current_pet_mut().next_skill_no_charge = true;
            state.add_log(format!(
                "  [持久免蓄力] {} 持久免蓄力标志生效，本次技能无需蓄力",
                state.sides[attacker_idx].current_pet().spec.name
            ));
        }

        // ── 技能系别使用历史记录（ADR-042 基建，单点）──
        // 位于状态/防御早返回之前，覆盖 status/defense/attack 全类别；
        // 能量不足按规则「扣到下限继续」（非跳过），故每次执行到的技能都记为使用。
        // - used_skill_types_this_turn：本回合双方系别集合（回合末轮转到 last_turn_*，
        //   供热成像/冷光源的「上回合双方有精灵使用 X 系技能」条件）；
        // - skill_type_use_counts：每侧累计次数（供结晶水/旧玩具/蒸汽革命等累计口径）；
        // - used_skill_energy_cost_sum_this_turn：双方基础能耗总和（回合末轮转，
        //   供基因编辑的「基础能耗变为上回合双方技能能耗之和」）。
        state.used_skill_types_this_turn.insert(skill.r#type.clone());
        state.used_skill_energy_cost_sum_this_turn += skill.energy_cost;
        // ADR-042 基建：追踪每侧最近使用过的技能（翻垃圾桶「敌方最近使用过的技能」）
        state.last_used_skill_by_side[attacker_idx] = Some(skill.clone());

        // 通知「己方场下精灵：敌方使用了一个技能」（对齐 Dart `_executeSkillForSide`
        // 中的 `notifyOpponentSkillUsed`）：遍历**对方**场下存活精灵的特性回调
        // `on_opponent_skill_used`（典型应用「搜刮」：敌方每使用 1 次技能累积魔攻加成）。
        // 与应对结果无关——被应对方的技能仍视为"被使用"（本单点位于所有类别技能
        // 执行路径上，含状态/防御/攻击）。
        engine
            .ability_hooks
            .notify_opponent_skill_used(state, attacker_idx, &skill);

        // ── 有效能耗：权威单点聚合（compute_effective_energy_cost；dry_run=false
        // 保留全部一次性消费副作用，与历史行为逐字一致）──
        let mut energy_cost = Self::compute_effective_energy_cost(
            state,
            engine,
            attacker_idx,
            defender_idx,
            &skill,
            skill_index,
            false,
        );

        let quoted_cost = energy_cost;
        // Preview already tests the granted dark action separately. Charge only at execution.
        if state.phase_context.current_skill_choice.as_deref() == Some("dark") {
            if let Some(grant) = engine.ability_hooks.get_granted_skill_choice(state, attacker_idx, &skill) {
                energy_cost = (energy_cost + grant.dark_cost_delta).max(0);
            }
        }

        let is_charge_skill = skill.is_charge_skill;

        // 蓄力判定（对齐 Dart）：
        // - is_charge_start：蓄力技能且未在蓄力且无免蓄力标志 → 扣能量进入蓄力，跳过伤害结算
        // - is_charge_release：释放已蓄力技能 → 清空蓄力状态，能耗绝对 0
        let charging_idx = state.sides[attacker_idx].current_pet().charging_skill_index;
        let no_charge = state.sides[attacker_idx].current_pet().next_skill_no_charge;
        let mastered = skill.name == "画龙点睛" && state.sides[attacker_idx].current_pet().charge_starts >= engine.rules().param_i32(685, 2);
        let is_charge_start = is_charge_skill && charging_idx.is_none() && !no_charge && !mastered;
        let is_charge_release = charging_idx == Some(skill_index as i32) && is_charge_skill;

        // 一次性"下次技能能耗变化"消费（对齐 Dart _calculateEffectiveCost L1364-1387）：
        // - next_skill_cost_delta：任意技能生效（读取后清零，如"蓄水"字段版）
        // - next_attack_cost_delta：仅攻击技能生效（状态/防御技能不消费，
        //   保留至下次攻击技能，如"踏雷复制·超导/雷暴迸发"仅影响攻击技能）
        // 蓄力释放（is_charge_release）能耗绝对为 0，不消费（对齐 Dart 早返回路径）；
        // 蓄力开始（is_charge_start）正常消费（Dart 蓄力开始同样走 _calculateEffectiveCost）；
        // 通用技能（is_common，聚能）同样不消费——Dart `_calculateEffectiveCost` 对
        // isCommon 早返回，一次性 delta 顺延给下一个受限技能。
        if !is_charge_release && !skill.is_common {
            // 先取出字段值并清零，再统一累加/日志，避免对 state 的借用冲突
            let (skill_delta, attack_delta) = {
                let pet = &mut state.sides[attacker_idx].current_pet_mut();
                let skill_delta = pet.next_skill_cost_delta.take();
                let attack_delta = if !skill.is_status() && !skill.is_defense() {
                    pet.next_attack_cost_delta.take()
                } else {
                    None
                };
                (skill_delta, attack_delta)
            };
            if let Some(delta) = skill_delta {
                energy_cost += delta;
                state.add_log(format!(
                    "    [下次技能能耗] {} 本次能耗{}（剩余有效能耗:{}）",
                    skill_name, delta, energy_cost
                ));
            }
            if let Some(delta) = attack_delta {
                energy_cost += delta;
                state.add_log(format!(
                    "    [下次攻击能耗] {} 本次能耗{}（剩余有效能耗:{}）",
                    skill_name, delta, energy_cost
                ));
            }
            if energy_cost < 0 {
                energy_cost = 0;
            }
        }

        // 一次性修正仍按原时点消费，但全能量技能总是按出手时余额支付。
        if energy_cost != quoted_cost && engine.skill_effect_registry.resolve(&skill.name)
            .is_some_and(|e| e.spends_all_energy()) {
            energy_cost = quoted_cost;
        }
        // Snapshot after discounts but before energy shortfall (paying HP is not a discount).
        state.phase_context.active_cost_delta = Some((attacker_idx, energy_cost - skill.energy_cost));
        // 蓄力开始：扣能量 → 进入蓄力状态 → 跳过伤害结算
        if is_charge_start {
            // 能量不足处理（对齐 Dart 蓄力开始路径 L1580-1601）：
            // - 先查特性钩子（AbilityHooks.on_energy_shortfall），
            //   未处理再查技能效果（SkillEffect.on_energy_shortfall）
            // - 处理后 effective_cost = pet.energy；HP 支付致濒死则跳过（return true）
            // - 都未处理：不跳过，effective_cost = pet.energy（扣到下限 0）继续蓄力
            let Some(effective_cost) = Self::resolve_energy_shortfall(
                state,
                engine,
                attacker_idx,
                defender_idx,
                &skill,
                energy_cost,
                "蓄力",
            ) else {
                return true;
            };
            state.total_energy_spent += state.sides[attacker_idx]
                .current_pet_mut()
                .lose_energy(effective_cost);
            // 逐宠累计消耗（ADR-305「碎银」）：蓄力开始同样计入（实际扣除量）。
            state.sides[attacker_idx].current_pet_mut().cumulative_energy_spent += effective_cost;
            state.sides[attacker_idx].current_pet_mut().charge_starts += 1;
            state.sides[attacker_idx].current_pet_mut().charging_skill_index = Some(skill_index as i32);
            state.add_log(format!(
                "  {} {} 进入蓄力状态（技能:{}，能耗:{}，剩余能量:{}）",
                state.sides[attacker_idx].player_name(),
                pet_name,
                skill_name,
                effective_cost,
                state.sides[attacker_idx].current_pet().energy
            ));
            // 通知特性：进入蓄力状态
            engine.ability_hooks.on_enter_charging_state(state, attacker_idx);
            return true;
        }

        // 免蓄力标志消费（龙血等技能：跳过蓄力直接释放）
        if no_charge {
            state.sides[attacker_idx].current_pet_mut().next_skill_no_charge = false;
            state.add_log(format!("  [无需蓄力] {} 本次技能 {} 无需蓄力直接释放", pet_name, skill_name));
        }

        // 蓄力状态下的技能执行判定
        if charging_idx.is_some() {
            if skill_name == "聚能" {
                // 聚能：保留蓄力状态（不修改 charging_skill_index）
                state.add_log(format!("  [蓄力] {} 蓄力状态下使用聚能，蓄力状态保留", pet_name));
            } else if is_charge_release {
                // 释放蓄力技能：清空状态，能耗设为 0（绝对），正常结算
                state.add_log(format!("  [蓄力] {} 释放蓄力技能 {}", pet_name, skill_name));
                state.sides[attacker_idx].current_pet_mut().charging_skill_index = None;
            } else if engine.ability_hooks.can_use_any_skill_while_charging(state, attacker_idx)
                || engine
                    .skill_effect_registry
                    .resolve(&skill_name)
                    .map(|e| e.can_be_used_while_charging())
                    .unwrap_or(false)
            {
                // 嫉妒/游弋（特性级）或龙血（技能级）：使用非聚能、非已蓄力技能，
                // 清空状态后正常执行
                state.add_log(format!(
                    "  [蓄力] {} 在蓄力状态下使用 {}，蓄力状态清空",
                    pet_name, skill_name
                ));
                state.sides[attacker_idx].current_pet_mut().charging_skill_index = None;
            }
        }

        // 能量不足处理（对齐 Dart 正常释放路径 L1792-1819）：
        // - 蓄力释放（is_charge_release）能耗绝对为 0，不触发能量不足检查/钩子
        //   （对齐 Dart isChargeRelease → effectiveCost = 0 早返回路径）
        // - 其余：先查特性钩子（AbilityHooks.on_energy_shortfall，如"石头大餐"），
        //   未处理再查技能效果（SkillEffect.on_energy_shortfall，如"骗局"）
        // - 处理后 effective_cost = pet.energy；HP 支付致濒死则跳过（return true）
        // - 都未处理：不跳过，effective_cost = pet.energy（扣到下限 0）继续释放
        let effective_cost = if is_charge_release || state.phase_context.is_extra_burst_execution || state.phase_context.is_extra_swift_release {
            0
        } else {
            match Self::resolve_energy_shortfall(
                state,
                engine,
                attacker_idx,
                defender_idx,
                &skill,
                energy_cost,
                "释放",
            ) {
                Some(cost) => cost,
                None => return true,
            }
        };

        // 扣除能量（蓄力释放时能耗为 0）
        if !is_charge_release {
            // 逐宠累计消耗（ADR-305「碎银」）：实际扣除量累加，换人不重置。
            let spent = state.sides[attacker_idx]
                .current_pet_mut()
                .lose_energy(effective_cost);
            state.total_energy_spent += spent;
            state.sides[attacker_idx].current_pet_mut().cumulative_energy_spent += spent;
        }

        state.add_log(format!(
            "  {} {} 使用 {}（能耗:{}，剩余能量:{}）",
            state.sides[attacker_idx].player_name(),
            state.sides[attacker_idx].current_pet().spec.name,
            skill_name,
            if is_charge_release { 0 } else { effective_cost },
            state.sides[attacker_idx].current_pet().energy
        ));

        // ── 迸发判定（对齐 Dart；2026-10-23 扩展特性授予迸发）──
        // 技能带迸发标记且在窗口内（入场回合 ~ 入场回合 + 延长），或特性授予
        // 本次技能迸发（电流刺激/超负荷：携带的攻击技能获得迸发）。
        // 判定单一实现 = [Self::burst_active_for]（预览/威胁估算/信念观测同源）。
        // 先清除上一方残留的 burst_active_side，每次独立判定。
        state.phase_context.burst_active_side = None;
        let mut burst_cost_delta = 0;
        let burst_entry_turn = state.sides[attacker_idx].current_pet().burst_entry_turn;
        let burst_triggered = Self::burst_active_for(state, engine, attacker_idx, &skill);
        let skill_burst = skill.has_burst;
        if !state.phase_context.is_extra_burst_execution && burst_triggered {
            state.add_log(format!(
                "  [迸发] {} 的 {} 触发迸发效果（{}）",
                pet_name,
                skill_name,
                if skill_burst {
                    format!("入场回合:{}, 当前回合:{}", burst_entry_turn, state.turn)
                } else {
                    "特性授予".to_string()
                }
            ));
            state.phase_context.burst_active_side = Some(attacker_idx);
            // 阶段3.16-30：快照当前已生效的迸发种类数（不含本次——insert 在
            // get_burst_cost_delta / calculate_damage 威力查询之后执行），供雷暴
            // 两次查询读到一致的 N。对齐 Dart skill_phase_resolver.dart L1700-1705。
            state.phase_context.burst_count = state.sides[attacker_idx]
                .current_pet()
                .triggered_burst_skill_names
                .len() as i32;
            if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
                // 1. 永久/聚合效果
                let mut ctx = crate::engine::effect_context::EngineContext::new(
                    state, attacker_idx, defender_idx,
                ).with_rules(engine.rules());
                effect.apply_burst_effect(&mut ctx, attacker_idx, &skill);
                // 2. 本次能耗临时变化
                burst_cost_delta = effect.get_burst_cost_delta(state, attacker_idx, &skill);
                // 3. 记录已触发迸发技能名
                state.sides[attacker_idx]
                    .current_pet_mut()
                    .triggered_burst_skill_names
                    .insert(skill.name.clone());
                // 4. 额外释放（双联脉冲）：主技能结算后递归执行
                if effect.triggers_extra_burst_execution() {
                    state.phase_context.pending_extra_burst_attacker = Some(attacker_idx);
                }
            }
            // 特性迸发通知（技能自带迸发也通知，供「超负荷」等响应）
            engine
                .ability_hooks
                .on_burst_triggered(state, attacker_idx, &skill);
        }
        // 迸发能耗修正（在能量扣除前应用）。
        // 基准为能量不足处理后的 effective_cost（无缺口时 == energy_cost），
        // 保证回补差额与本次实际扣除量一致。
        if burst_cost_delta != 0 {
            let adjusted = (effective_cost + burst_cost_delta).max(0);
            if !is_charge_release {
                // 重新计算：已扣原始能耗，回补差额
                let delta = effective_cost - adjusted;
                if delta > 0 {
                    state.sides[attacker_idx].current_pet_mut().gain_energy(delta);
                } else if delta < 0 {
                    state.sides[attacker_idx].current_pet_mut().lose_energy(-delta);
                }
            }
            state.add_log(format!("    [迸发·{}] 本次能耗{}", skill_name, burst_cost_delta));
        }

        // 技能实际消耗能量（供 incomingDamageModifier 查询，对齐 Dart effectiveCost）。
        // 基于能量不足处理后的 effective_cost（HP 代能量/扣到下限时已调整为当前能量），
        // 再叠加迸发能耗修正。
        let effective_cost = if is_charge_release || state.phase_context.is_extra_burst_execution || state.phase_context.is_extra_swift_release {
            0
        } else {
            (effective_cost + burst_cost_delta).max(0)
        };

        // 旧玩具/结晶水等「使用过不同系别」累计口径：通用聚能（is_common）不是
        // 携带技能，不计入系别历史。869382 T36 旧玩具：敌方 8 系别含聚能暗系，
        // 实际双攻只按 7 系 +70%（影袭 236 vs 观测 223）。
        if !skill.is_common {
            *state.skill_type_use_counts[attacker_idx]
                .entry(skill.r#type.clone())
                .or_insert(0) += 1;
        }
        state.phase_context.action_costs[attacker_idx] =
            Some((state.sides[attacker_idx].current_idx, effective_cost));

        // 技能自带冷却（2026-09-25 新增）：技能「已确认释放」后给自身挂冷却。
        // 走与威慑/上锁/破防/一意孤行同一条 `add_skill_cooldown` 漏斗（名称键 +
        // 施加标记 ⇒ 施加回合不递减，a 回合使用、a+N+1 恢复）。
        // 位置：蓄力起手已在更早处 return，能量已扣、双方存活检查已过 ⇒ 此后
        // 技能必落地（status/defense 与 attack 两条路径共用此处，单一施加点）。
        //
        // 2026-11-10 新增：**防御技能基础冷却 1 回合**（用户裁定）。
        // 依据：① 用户口径「只要是『减伤』+『应对攻击』就是防御技能，防御技能就有冷却」；
        // ② 文本反证——`壁垒` 描述「减伤90%，应对攻击：**防御技能冷却-1**」，若防御技
        //    没有基础冷却，这条效果无对象可减；③ 眩晕机制同样引用防御冷却。
        // 数据现状：58/58 防御技能 `self_cooldown = 0` ⇒ 基础冷却不能靠数据，必须是
        // **类别规则**（写在引擎，单一实现）。自带冷却更大时取自带值（不压成 1）。
        let cooldown_turns = if skill.is_defense() {
            skill.self_cooldown.max(engine.rules().param_i32(496, 1))
        } else {
            skill.self_cooldown
        };
        if cooldown_turns > 0 {
            let ctx_mut =
                crate::engine::effect_context::EngineContext::new_status(state, attacker_idx).with_rules(engine.rules());
            let mut adapter = ctx_mut;
            use crate::engine::effect_context::EffectContext as _;
            adapter.add_skill_cooldown(attacker_idx, &skill_name, cooldown_turns);
        }

        // 状态/防御技能：调用处理器
        if skill.is_status() { state.used_status_skill_this_turn.insert(attacker_idx); }
        if skill.is_status() || skill.is_defense() {
            // 7D-4（2026-09-10）：非攻击技能结构化事件（对齐 Dart
            // _applyNonAttackSkillEffects，skill_phase_resolver.dart:3984-3998）——
            // status/defense 路径发射 SkillUsed，客户端战报才能渲染非伤害技能行
            // （battleEventView skill_used 分支消费；攻击技能由 Damage 事件承载）。
            let is_counter_success =
                state.phase_context.counter_success_side == Some(attacker_idx);
            let countered_skill_category =
                Self::countered_skill_category_for(state, attacker_idx);
            state.add_event(BattleEvent::SkillUsed {
                player_id: state.sides[attacker_idx].player_id().to_string(),
                pet_id: state.sides[attacker_idx].current_pet().spec.id.clone(),
                skill_id: skill.id.clone(),
                skill_name: skill.name.clone(),
                category: if skill.is_defense() { "defense" } else { "status" }.to_string(),
                is_counter_success,
                countered_skill_category,
            });
            // 记录本回合使用过防御技能（供石冠王蜥特殊反转规则判定）
            if skill.is_defense() {
                state.sides[attacker_idx].current_pet_mut().used_defense_last_turn = true;
            }
            // P0-1（1e）接线：状态/防御技能效果段包裹状态观察回调
            // （对手被挂状态 → 毒牙/抓到你了等特性感知；段后差分防递归）。
            // A 类特性授予选择（阶段H3）：判定 grant（与 handle_status_effect 的
            // WithChoice 调用共用 choice 上下文）
            let granted_choice = engine
                .ability_hooks
                .get_granted_skill_choice(state, attacker_idx, &skill);
            let choice_ctx = state
                .phase_context
                .current_skill_choice
                .clone()
                .unwrap_or_else(|| "light".to_string());
            let skip_original = granted_choice
                .as_ref()
                .map(|g| g.replaces_original_status_effect)
                .unwrap_or(false);
            if !skip_original {
                // Snapshot combo count before any per-hit buff. Counter and
                // after-use hooks below still fire just once per skill.
                let hits = if skill.is_status() && skill.is_combo {
                    Self::derive_hit_count(state, engine, attacker_idx, &skill)
                } else { 1 };
                for _ in 0..hits {
                    engine.ability_hooks.with_stat_buff_callback(state, &mut |battle| {
                        engine.ability_hooks.with_status_callback(battle, attacker_idx, &mut |s| {
                            SkillEffectHandler::handle_status_effect(s, &engine.skill_effect_registry, attacker_idx, &skill);
                            // 充分燃烧：施放时立即结算一次灼烧（非连击状态技，hits=1，每次施放一次）。
                            if skill.name == "充分燃烧" {
                                crate::engine::turn_end_phase_resolver::TurnEndPhaseResolver::burn_damage_now(s, engine, defender_idx);
                            }
                        });
                    });
                }
                if skill.name == "聚盐" {
                    use crate::engine::effect_context::EffectContext as _;
                    crate::engine::effect_context::EngineContext::new_status(state, attacker_idx).with_rules(engine.rules())
                        .add_skill_hit_count_delta(attacker_idx, &skill.name, engine.rules().param_i32(686, 1));
                }
            }
            if granted_choice.is_some() {
                // 授予选择的附加/替代效果（光度换算暗分支、长久保存制法偷能等）
                engine.ability_hooks.with_stat_buff_callback(state, &mut |battle| {
                    engine.ability_hooks.with_status_callback(battle, attacker_idx, &mut |s| {
                        engine.ability_hooks.apply_granted_choice_status_effect(
                            s,
                            attacker_idx,
                            &skill,
                            crate::models::skill_choice::SkillChoice::parse(&choice_ctx),
                        );
                    });
                });
            }

            // ── ADR-042：状态/防御技能应对成功后置效果派发（对齐攻击路径 6.6）──
            // 防御技能按内置规则自动应对攻击（can_counter），其效果层的
            // apply_on_counter_success 此前无派发点；此处补齐（无伤害 → 零值 DamageResult）。
            if state.phase_context.counter_success_side == Some(attacker_idx)
                && !state.sides[attacker_idx].current_pet().fainted
            {
                let result = DamageResult::new(0, 0, 0, 1.0, 1, 0);
                engine.ability_hooks.with_stat_buff_callback(state, &mut |battle| {
                    engine.ability_hooks.with_status_callback(battle, attacker_idx, &mut |s| {
                        SkillEffectHandler::handle_counter_success(
                            s,
                            &engine.skill_effect_registry,
                            attacker_idx,
                            defender_idx,
                            &skill,
                            &result,
                        );
                    });
                });
                // 应对反击伤害（官方文本：听桥 = 被应对技能威力；硬门 = 90 威力物伤）
                Self::resolve_counter_damage(state, engine, attacker_idx, &skill);
            }
            // ADR-042：引力偏转应对分支——以魔法伤害触发敌方（攻击方）星陨效果，
            // 走统一引爆漏斗（正常消耗层数，用户口径 2026-09-16）。
            engine.ability_hooks.on_opponent_released(state, attacker_idx, &skill);
            if skill.name == "引力偏转"
                && state.phase_context.counter_success_side == Some(attacker_idx)
                && !state.sides[defender_idx].current_pet().fainted
            {
                Self::trigger_starfall_explosion(state, engine, attacker_idx, defender_idx, "magical", 0);
            }

            // ── 状态/防御技能路径：伤害后特性钩子（对齐 Dart L2475-2480，P0-1 接线）──
            // Dart 的 on_after_skill_damage 不要求伤害 > 0，状态/防御技能同样走到该钩子
            // （type_modifier=1.0 / actual=0），供「安可/首领化」等按行动计数的特性触发。
            // 守卫：仅攻击方存活时（对齐 Dart `if (!attacker.currentPet.fainted)`）。
            if !state.sides[attacker_idx].current_pet().fainted {
                engine.ability_hooks.on_after_skill_damage(
                    state,
                    attacker_idx,
                    defender_idx,
                    &skill,
                    1.0,
                    effective_cost,
                    false,
                    0,
                );
            }
            engine.skill_effect_registry.invoke_after_skill_used(state, attacker_idx, &skill);
            // 状态/防御技能同样消耗「下回合所选技能使用次数+1」挂起计数
            // （电磁偏转为防御技能，其额度由下一次技能行动兑现）
            if !Self::resolve_extra_uses(
                state,
                engine,
                attacker_idx,
                skill_index,
                &skill,
                actor,
                claimed_usage_bonus,
            ) {
                return false;
            }
            if !Self::release_turbine(state, engine, attacker_idx, actor) { return false; }
            // 选择系统（9.5 记录 + 9.6 额外触发 + 冷却写入）
            Self::resolve_choice_system(state, engine, attacker_idx, &skill, skill_index, 0);
            // 龙噬印记增益（3费技能触发；龙威即状态类 3 费，需在状态路径同样判定）
            Self::resolve_dragon_mark_buff(state, attacker_idx, &skill);
            // ── 特性侧「自己使用技能后」广播（ADR-202 B1）──
            // 状态/防御技能不走攻击路径步骤 9，在此补广播（与下方攻击路径互斥不重复）。
            // 典型应用：储备金（聚能为状态技能，必须经此触发）。
            engine.ability_hooks.on_self_skill_used(state, attacker_idx, &skill);
            // ── 骰子「行动后」效果（「游戏的本质」S5，ADR-303）：二阶 3/7 点 →
            // 对手 +6 灼烧 / +2 中毒。与上方广播点同时序（状态/防御路径）。
            crate::abilities::traits::you_xi_de_ben_zhi_trait::YouXiDeBenZhiTrait::apply_action_after_effects(
                state, attacker_idx,
            );
            // ── 状态/防御技能行动尾部：刷新动态持续效果（官方 cast_moment 6 类）──
            // 必须在 on_self_skill_used 之后：深层侵蚀等「使用技能后」特性在此附毒，
            // 不可接触的 order-40 动态减伤需按附毒后的实时中毒层数（状态+毒印）重算，
            // 才能得到协议实测口径（如 2 毒印→附 4 毒→6 层→100%）。
            {
                let counter_success =
                    state.phase_context.counter_success_side == Some(attacker_idx);
                SkillEffectHandler::handle_refresh_after_status_skill_used(
                    state,
                    &engine.skill_effect_registry,
                    attacker_idx,
                    defender_idx,
                    &skill,
                    counter_success,
                );
            }
            Self::consume_pending_pengsha_moe(state, attacker_idx, engine);
            // ── 3 耗技能使用计数（圣龙的心愿 ADR-304）：按基础能耗（直读口径，
            // [TODO·DBT-ENGINE-041]），聚能（0 耗）天然不计。
            if skill.energy_cost == engine.rules().param_i32(486, 3) {
                state.cost3_skill_use_count[attacker_idx] += 1;
            }
            if !state.phase_context.is_extra_swift_release
                && !state.phase_context.is_extra_use_release
                && !state.phase_context.is_extra_burst_execution
                && !state.sides[attacker_idx].current_pet().fainted
                && skill.name != "聚能"
            {
                Self::apply_qiao_bian(state, engine, attacker_idx, skill_index, &skill);
            }
            if !Self::resolve_swift_releases(state, engine, attacker_idx, skill_index, &skill) { return false; }
            if state.sides[defender_idx].current_pet().fainted || state.sides[attacker_idx].current_pet().fainted {
                state.phase_context.chain_target = None;
                // The old actor can no longer act. Settlement is separate from loss of eligibility.
            }
            for side in [defender_idx, attacker_idx] {
                Self::check_freeze_death_floor(state, side);
            }
            return true;
        }

        // 使用过攻击技能标记（对齐 Dart usedAttackSkillThisTurn.add）：
        // 状态/防御技能早返回之后才到这里，攻击技能（含 0 威力）写入。
        // 绵里藏针（on_after_skill_used）等被动据此判定；回合末清空、
        // 回合末快照到 last_turn_used_attack_skill。
        state.used_attack_skill_this_turn.insert(attacker_idx);
        let attack_pet_idx = state.sides[attacker_idx].current_idx;
        state
            .used_attack_skill_pets_this_turn
            .insert((attacker_idx, attack_pet_idx));

        // 灾厄 only targets the opponent on a successful counter. Keep the real
        // opponent index for later team notifications; a self-KO grants no kill.
        let self_target = skill.name == "灾厄" && state.phase_context.counter_success_side != Some(attacker_idx);
        let defender_idx = if self_target { attacker_idx } else { defender_idx };

        // 一次性"下次攻击"加成消费（对齐 Dart _resolveSkill L3629-3670）：
        // - next_attack_power_multiplier：下次攻击威力倍率（如"持续高温"应对成功后下次攻击×2）
        // - next_attack_power_flat_bonus：下次攻击固定威力加成（如"伺机而动"+70、
        //   踏雷复制·迸发威力加成）
        // 语义：仅攻击技能路径生效——状态/防御技能已在上面早返回，不消费；
        // 0 威力攻击技能同样消费（P0-6 修正：Dart _resolveSkill L3641-3649 位于
        // 状态/防御早返回之后，对全部攻击技能无条件消费并清零）。
        // 消费时机：技能结算前读取并清零，全连击段共享同一加成（Dart 中
        // singleDamage 一次性计算后 × hitCount，加成作用于整个连击而非仅首段）。
        // 清除时机：读取后立即置 None（一次性使用，即使值为 0/1.0 也清除避免残留）。
        let mut next_attack_power_mult = 1.0;
        let mut next_attack_flat_bonus = 0;
        {
            let pet = &mut state.sides[attacker_idx].current_pet_mut();
            if let Some(m) = pet.next_attack_power_multiplier.take() {
                // 对齐 Dart：仅 multiplier > 0 时应用（≤0 视为无效倍率，只清除）
                if m > 0.0 {
                    next_attack_power_mult = m;
                }
            }
            if let Some(b) = pet.next_attack_power_flat_bonus.take() {
                next_attack_flat_bonus = b;
            }
        }

        // 连击次数（实时查询，含特性覆写/应对覆写）——
        // 统一委托 [Self::derive_hit_count]（连击规则单一真相源，预览路径共用）。
        let hit_count = Self::derive_hit_count(state, engine, attacker_idx, &skill);

        // ── 伤害前特性钩子（对齐 Dart skill_phase_resolver L1886-1889，P0-1 接线）──
        // on_before_skill_damage：攻击技能、扣能量后、伤害计算前，每次行动恰好一次
        // （连击循环外，非每段触发）。状态/防御技能不走此路径（上方已早返回）。
        // 实际实现效果：地脉/磨洋工等「伤害前」特性从此可被引擎触发。
        if skill.is_attack() && !state.sides[attacker_idx].current_pet().fainted {
            engine
                .ability_hooks
                .on_before_skill_damage(state, attacker_idx, defender_idx, &skill);
        }

        // ── 应对成功·出伤前即时效果（官方 cast_moment 6/7 档）──
        // 例：崩拳「应对状态：自己获得物攻+100%」——协议实测 20010010 加层事件先于
        // 本技能伤害事件，须参与本次伤害计算；裂石/跌落等在 cm11（出伤后）不在此列。
        if state.phase_context.counter_success_side == Some(attacker_idx)
            && !state.sides[attacker_idx].current_pet().fainted
        {
            engine.ability_hooks.with_stat_buff_callback(state, &mut |battle| {
                engine.ability_hooks.with_status_callback(battle, attacker_idx, &mut |s| {
                    SkillEffectHandler::handle_counter_success_pre_damage(
                        s,
                        &engine.skill_effect_registry,
                        attacker_idx,
                        defender_idx,
                        &skill,
                    );
                });
            });
        }

        // ── 主技能结算（对齐 Dart _resolveSkill：仅计算，不应用伤害）──
        //
        // 连击合并语义（Dart 冻结基准 2026-08-07，P0-1 修复）：
        // - singleDamage 基于结算时刻的实时属性计算一次（含克制/本系/威力修正）
        // - mainDamage = singleDamage × hitCount（连击段数）
        // - 主伤害由下方一次性 takeDamage 应用（不分段，整体算 1 个技能）
        // - 段间不再重算：嗜痛等受击被动、反击配置、吸血均只在技能级触发一次
        // 防御技能减伤日志（对齐 Dart：`[防御技能减伤] ×0.2（叠加后总减伤：×0.2）`）
        if let Some(defense_skill_modifier) = state.sides[defender_idx]
            .current_pet()
            .incoming_damage_multiplier_this_turn
        {
            if defense_skill_modifier < 1.0 {
                state.add_log(format!(
                    "    [防御技能减伤] ×{defense_skill_modifier}"
                ));
            }
        }
        // ── 木桶戏法隐藏清除（CORR-BATTLE-012 批E-⑤ 补接，对齐 Dart
        // TraitAwareHooks.getPowerModifier :807：攻击方处于隐藏状态时，
        // 在伤害计算前解除，本次技能效果对敌方可见）──
        {
            let pet = state.sides[attacker_idx].current_pet();
            if pet.is_concealed {
                let name = pet.spec.name.clone();
                let pet = state.sides[attacker_idx].current_pet_mut();
                pet.is_concealed = false;
                pet.trait_buffs.remove("木桶戏法");
                state.add_log(format!("  [木桶戏法] {name} 行动后木桶状态解除！"));
            }
        }
        let (
            (
                single_damage,
                computed_type_modifier,
                incoming_modifier,
                computed_final_power,
                raw_before_reduction,
            ),
            damage_derivation,
        ) = {
            // ADR-334：主伤害结算采集推演（战报明细）；随 Damage 事件导出。
            // 捕获范围 = 本次结算，后续减免前重算不覆盖（见 calculate_damage 内注释）。
            let mut derivation = crate::models::damage_derivation::DamageDerivation::default();
            // 特性免伤通道（逐魂鸟「能耗≤1 的攻击技能免伤」等）的查询成本口径：
            // 蓄力释放回合 effective_cost 恒为 0（能量已在蓄力入场回合扣除，对齐
            // Dart 能量语义），但技能对特性条件的"能耗"仍是本体能耗——直传 0 会把
            // 高能耗蓄力技误判为 0 能耗技触发免伤（DBT-ENGINE-017：升龙咆哮能耗 3
            // 实测仅出 2~3 伤）。查询用技能本体能耗，能量结算语义不变。
            let trait_query_cost = if is_charge_release {
                skill.energy_cost
            } else {
                effective_cost
            };
            let tuple = Self::calculate_damage(
                state,
                engine,
                attacker_idx,
                defender_idx,
                &skill,
                trait_query_cost,
                next_attack_power_mult,
                next_attack_flat_bonus,
                Some(&mut derivation),
            );
            (tuple, derivation)
        };
        // 对齐 Dart：伤害为 0 时返回 (1.0, 0, 0, 1, 0)，不构造 DamageResult
        let (type_modifier, final_power) = if single_damage <= 0 {
            (1.0, 0)
        } else {
            (computed_type_modifier, computed_final_power)
        };
        let main_damage = single_damage.saturating_mul(hit_count);
        let before = state.sides[defender_idx].current_pet();
        let lethal_hp = (before.current_hp - (before.freeze_death_floor()-1).max(0)).max(1);
        state.phase_context.contact_hits = if single_damage > 0 {
            hit_count.min(1 + (lethal_hp - 1) / single_damage)
        } else { 0 };
        // 减伤前伤害（对齐 Dart 阶段3.14d，供"无畏之心"等需要原始伤害值的技能使用）：
        // 反推公式 rawTotalDamage = mainDamage / incomingDamageModifier（±1 精度可接受）
        let raw_total_damage = if incoming_modifier > 0.0 && incoming_modifier < 1.0 {
            (main_damage as f64 / incoming_modifier).floor() as i32
        } else {
            main_damage
        };
        if hit_count > 1 && main_damage > 0 {
            state.add_log(format!(
                "    连击 {} 段：{} × {} = {}",
                hit_count, single_damage, hit_count, main_damage
            ));
        }

        // ── 主伤害一次性应用（对齐 Dart 步骤2：连击合并为一次 takeDamage）──
        //
        // 状态/防御技能或伤害为 0 时 main_damage=0，跳过本步骤。
        // actual 为实际扣减值（min(mainDamage, 防守方剩余HP)），用于：
        // - 星陨击杀判定 / 击败触发 / 吸血结算（按 actual 封顶）
        let mut actual_main_damage = 0;
        let mut damage_negated = false;
        if main_damage > 0 {
            let survived;
            (actual_main_damage, damage_negated, survived) = Self::apply_attack_packet(
                state, engine, attacker_idx, defender_idx, main_damage,
                crate::abilities::ability_hooks::DamageSource::MainSkill,
            );
            if !damage_negated {
                state.add_log(format!(
                    "    造成 {} 伤害 ({} HP:{}/{})",
                    actual_main_damage,
                    state.sides[defender_idx].current_pet().spec.name,
                    state.sides[defender_idx].current_pet().current_hp,
                    state.sides[defender_idx].current_pet().max_hp
                ));
                // P0-1 结构化事件：伤害结算一次（连击合并，hitCount 随事件透传）。
                // 对齐 Dart DamageEvent（含 isCounterSuccess 标注，供战报渲染"应对！"）。
                let is_counter_success =
                    state.phase_context.counter_success_side == Some(attacker_idx);
                let countered_skill_category =
                    Self::countered_skill_category_for(state, attacker_idx);
                state.add_event(BattleEvent::Damage {
                    attacker_id: state.sides[attacker_idx].current_pet().spec.id.clone(),
                    defender_id: state.sides[defender_idx].current_pet().spec.id.clone(),
                    skill_id: skill.id.clone(),
                    skill_name: skill.name.clone(),
                    damage: actual_main_damage,
                    defender_hp_after: state.sides[defender_idx].current_pet().current_hp,
                    hit_count: hit_count as i32,
                    is_counter_success,
                    countered_skill_category,
                    // ADR-334：主伤害推演随事件导出（战报明细）。
                    derivation: Some(Box::new(damage_derivation.clone())),
                });

                // 注：「无畏之心（减免转回复）」与「听桥/硬门（应对反击）」分别在
                // 主伤害段之后 / 应对后置效果处结算（见下方同名注释块）。
            } else {
                // ADR-571 D32：致命伤被化茧/不死鸟免疫时协议仍下发 damage 行
                // （damage=命中原始伤害，随后 hpChange 恢复；100368 T16 色散 243、
                // T19 热砂 164、129737 T1/T3、270818 T5、317184 T15）。为对齐
                // 协议事件流与 Table2 per-cast 伤害域，回写一条 damage=本次命中
                // 伤害的 Damage 事件（HP 仍保持免疫后的不变值），同时保留公开施放。
                let is_counter_success =
                    state.phase_context.counter_success_side == Some(attacker_idx);
                let countered_skill_category =
                    Self::countered_skill_category_for(state, attacker_idx);
                state.add_event(BattleEvent::Damage {
                    attacker_id: state.sides[attacker_idx].current_pet().spec.id.clone(),
                    defender_id: state.sides[defender_idx].current_pet().spec.id.clone(),
                    skill_id: skill.id.clone(),
                    skill_name: skill.name.clone(),
                    damage: main_damage,
                    defender_hp_after: state.sides[defender_idx].current_pet().current_hp,
                    hit_count: hit_count as i32,
                    is_counter_success,
                    countered_skill_category,
                    derivation: Some(Box::new(damage_derivation.clone())),
                });
                // Still record the public cast.
                state.add_event(BattleEvent::SkillUsed {
                    player_id: state.sides[attacker_idx].player_id().to_string(),
                    pet_id: state.sides[attacker_idx].current_pet().spec.id.clone(),
                    skill_id: skill.id.clone(), skill_name: skill.name.clone(),
                    category: skill.category.clone(),
                    is_counter_success: state.phase_context.counter_success_side == Some(attacker_idx),
                    countered_skill_category: Self::countered_skill_category_for(state, attacker_idx),
                });
            }
            if survived {
                Self::record_survival(state, defender_idx, crate::abilities::ability_hooks::DamageSource::MainSkill);
            }
        }

        // 主伤害结算后、替补入场与回合末伤害前检查原对手。免伤或零威力仍算释放。
        // 灾厄自伤时 defender_idx 指向自己，监听方仍是另一侧。
        let listener = state.opponent_index(attacker_idx);
        if !state.sides[listener].current_pet().fainted {
            engine.ability_hooks.on_opponent_released(state, attacker_idx, &skill);
        }

        if self_target {
            if state.sides[attacker_idx].current_pet().fainted {
                return !engine.faint_handler.process_faints(state, &[attacker_idx]);
            }
            engine.ability_hooks.on_after_skill_damage(state, attacker_idx, state.opponent_index(attacker_idx),
                &skill, computed_type_modifier, effective_cost, false, actual_main_damage);
            engine.skill_effect_registry.invoke_after_skill_used(state, attacker_idx, &skill);
            return true;
        }

        // ── 「减免的伤害变为回复自己生命」（官方文本：无畏之心）──
        // 被减免部分 = 减伤前伤害 − 实际伤害；由技能效果在应对成功时置位
        // （回合级，回合末/换人清除）。
        // 注意：**100% 减伤**时 main_damage = 0（上方整段跳过），故本段独立于
        // `main_damage > 0` 分支，用精确的减免前伤害（`raw_before_reduction`）换算。
        if state.sides[defender_idx]
            .current_pet()
            .reduction_to_heal_this_turn
        {
            let reduced = (raw_before_reduction - actual_main_damage).max(0);
            if reduced > 0 {
                let healed = state.sides[defender_idx].current_pet_mut().heal(reduced);
                if healed > 0 {
                    state.add_event(BattleEvent::Healing {
                        pet_id: state.sides[defender_idx].current_pet().spec.id.clone(),
                        source: "reduction".into(), amount: healed,
                    });
                }
                state.add_log(format!(
                    "    [无畏之心] 减免伤害转为回复：+{} HP（{} HP:{}/{})",
                    healed,
                    state.sides[defender_idx].current_pet().spec.name,
                    state.sides[defender_idx].current_pet().current_hp,
                    state.sides[defender_idx].current_pet().max_hp
                ));
            }
        }

        // ── 反击配置提前查询（对齐 Dart 步骤3）──
        //
        // 时序（Dart 冻结基准 2026-08-07）：主伤害应用 → 防守方阵亡结算（6a）→
        // 刺肤反击（6b）→ 攻击方阵亡结算（6c）。
        // 反击配置在主伤害后立即查询（此时防守方仍是原精灵，能查到刺肤特性），
        // 但反击伤害在防守方阵亡结算之后才应用（见 6b）。
        // 保存原防守方精灵快照：阵亡换人后，反击仍用原精灵属性计算伤害。
        let original_defender = state.sides[defender_idx].current_pet().clone();
        let pending_counter = if actual_main_damage > 0 {
            engine.ability_hooks.on_after_damage_taken(
                state,
                attacker_idx,
                defender_idx,
                &skill,
                main_damage,
                type_modifier,
                hit_count as i32,
            )
        } else {
            None
        };
        let counter_will_trigger = pending_counter.is_some();
        // ADR-042：受击可变更状态变体钩子（乌龟塔理论给敌方叠星陨印记等）——
        // 与上方只读反击查询同时机同粒度，仅实际伤害触发。
        if actual_main_damage > 0 {
            engine.ability_hooks.on_after_taking_damage_mut(
                state,
                attacker_idx,
                defender_idx,
                &skill,
                main_damage,
                type_modifier,
                hit_count as i32,
            );
        }

        if actual_main_damage > 0 {
            Self::apply_ice_follow_up(state, engine, attacker_idx, defender_idx);
        }

        // ── ADR-042：幻系附加伤害（重组「下一次攻击时额外造成 100% 幻系伤害」）──
        // 用户口径（2026-09-16）：可顺延、只要在场可跨回合；应对防御（本回合防御态）
        // 时为 3 倍。基 = 主段实际伤害（口径登记 ADR-042 D6，待实测校正）。
        if main_damage > 0 && actual_main_damage > 0 {
            let rider_multiplier = state.sides[attacker_idx]
                .current_pet_mut()
                .pending_phantom_rider
                .take();
            if let Some(multiplier) = rider_multiplier {
                let branch_multiplier = if state.sides[defender_idx].current_pet().used_defense_last_turn
                {
                    multiplier * engine.rules().param_f64(185, 3.0)
                } else {
                    multiplier
                };
                let extra =
                    ((actual_main_damage as f64) * branch_multiplier).floor() as i32;
                if extra > 0 && !state.sides[defender_idx].current_pet().fainted {
                    let applied = state.sides[defender_idx]
                        .current_pet_mut()
                        .take_damage(extra);
                    let rider_name = state.sides[attacker_idx]
                        .current_pet()
                        .spec
                        .name
                        .clone();
                    state.add_log(format!(
                        "    [幻系附加] {} 额外造成 {} 点幻系伤害 ({} HP:{}/{})",
                        rider_name,
                        applied,
                        state.sides[defender_idx].current_pet().spec.name,
                        state.sides[defender_idx].current_pet().current_hp,
                        state.sides[defender_idx].current_pet().max_hp
                    ));
                }
            }
        }

        // ── 受击被动监听（对齐 Dart 阶段3.6：技能级触发一次，非每段）──
        // 触发条件：actualMainDamage > 0（真正扣减了 HP 才算"受到伤害"）。
        if actual_main_damage > 0 {
            let result = DamageResult::new(
                raw_total_damage,
                main_damage,
                actual_main_damage,
                type_modifier,
                hit_count as i32,
                final_power,
            );
            engine.skill_effect_registry.invoke_after_taken_damage(
                state,
                defender_idx,
                attacker_idx,
                &skill,
                &result,
            );
            // 排气标记：受到抵抗伤害（typeModifier < 1.0）时设置跨回合持久标记，
            // 使用排气技能时查询并重置（延迟触发语义）。
            if type_modifier < 1.0 {
                state.sides[defender_idx]
                    .current_pet_mut()
                    .resisted_since_last_reset = true;
                let defender = state.sides[defender_idx].current_pet_mut();
                if defender.carried_skills().iter().any(|s| s.name == "排气") {
                    *defender.trait_buffs.entry("排气计数".into()).or_default() += 1;
                }
            }
        }

        // ── 星陨印记引爆（对齐 Dart 步骤4-5）──
        // Each independent release checks the freeze line before its secondary packet.
        Self::check_freeze_death_floor(state, defender_idx);
        // 化茧只免疫主伤害。存活时星陨单独判定，连击仍只引爆一次。
        // + 目标身上有星陨印记层数 > 0（含特性额外贡献，如月牙雪糕）。
        // 连击算 1 次技能，沿用"非幻系攻击技能引爆"条件；
        // 对齐 Dart：不要求实际伤害 > 0（0 伤害攻击技能同样可引爆）。
        let defender_fainted_by_main = state.sides[defender_idx].current_pet().fainted;
        if !defender_fainted_by_main
            && skill.is_attack()
            && skill.r#type != "phantom"
        {
            let meteor_stacks = state.sides[defender_idx].stacks_of(crate::models::team_mark::MarkType::Meteor);
            let extra_stacks = engine.ability_hooks.get_extra_starfall_stacks(
                state, attacker_idx, defender_idx,
            );
            if meteor_stacks + extra_stacks > 0 {
                // 引爆的物/魔基准跟随**触发伤害的类型**（用户口径 2026-11-14
                // CORR-BATTLE-073）：本次结算技能是物攻 ⇒ 引爆按攻/物防，魔攻 ⇒
                // 按魔攻/魔防；幻系只决定克制倍率。`skill.category` 即触发技能类别。
                Self::trigger_starfall_explosion(
                    state, engine, attacker_idx, defender_idx, &skill.category, extra_stacks,
                );
            }
        }

        // ── 阵亡判定捕获（对齐 Dart 步骤6 前置）──
        // CORR-BATTLE-011 补充:冻结死亡线(攻击技能越线即死)——本结算块仅
        // 攻击技能走到(状态/防御技能上方早返回),与「被攻击技能打到线下」
        // 的语义精确吻合;越线置 0 + fainted,由 6a 标准阵亡结算接管。
        Self::check_freeze_death_floor(state, defender_idx);
        // defenderDefeated 在阵亡结算前捕获（含星陨引爆致死），供 6.7 击败触发
        // 与步骤8 onAfterSkillDamage 使用（换人后仍视为本次击杀）。
        let defender_defeated = state.sides[defender_idx].current_pet().fainted;
        if defender_defeated && skill.is_attack() && actual_main_damage > 0 {
            crate::season6::leaders::reward(state, engine, attacker_idx);
        }
        if defender_defeated {
            state.phase_context.chain_target = None;
            state.phase_context.pending_extra_burst_attacker = None;
            state.sides[attacker_idx].current_pet_mut().next_attack_extra_burst = false;
        }
        let defeated_slot = defender_defeated.then_some(state.sides[defender_idx].current_idx);

        // 感染病专用（对齐 Dart L2131-2135）：捕获被击败精灵的中毒层数。
        // 必须在 6a 阵亡结算之前——process_faints 会换上替补并清除原精灵
        // 状态，届时通过 currentPet 再也读不到；感染病（apply_on_defeat_enemy）
        // 据此将中毒层数转化为敌方队伍的中毒印记。未被击败时保持 None。
        if defender_defeated {
            state.phase_context.defeated_pet_poison_stacks = Some(
                state.sides[defender_idx]
                    .current_pet()
                    .status_stacks(StatusType::Poison),
            );
        }

        // 硬编码特殊前置条件（石冠王蜷反转，对齐 Dart 2026-08-07）：
        // 双方都只剩最后一条命 + 防守方本回合使用过防御技能 + 反击将触发
        // + 防守方已被主伤害打死 → 防守方阵亡结算延迟（6a 跳过），先反击、
        // 再结算攻击方（6c 攻击方先扣命格判负、防守方获胜），最后 6d 补处理防守方。
        let both_last_life =
            state.sides[attacker_idx].lives == 1 && state.sides[defender_idx].lives == 1;
        let defender_used_defense =
            state.sides[defender_idx].current_pet().used_defense_last_turn;
        let special_counter_faint_order = both_last_life
            && defender_used_defense
            && counter_will_trigger
            && state.sides[defender_idx].current_pet().fainted;

        // ── 6a. 防守方阵亡结算（先死先结算；特殊时序时延迟到 6d）──
        // 判负即结束：防守方扣命格判负（最后一条命）后立即返回，不再执行反击（6b）。
        if !special_counter_faint_order && state.sides[defender_idx].current_pet().fainted {
            // 仅主技能伤害致死填充击杀方信息（星陨引爆致死不填充，非技能直接伤害）
            let killers: Vec<(usize, usize, crate::abilities::ability_hooks::DamageSource)> =
                if defender_fainted_by_main {
                    vec![(
                        defender_idx,
                        attacker_idx,
                        crate::abilities::ability_hooks::DamageSource::MainSkill,
                    )]
                } else {
                    Vec::new()
                };
            if engine
                .faint_handler
                .process_faints_with_killers(state, &[defender_idx], &killers)
            {
                return false;
            }
        }

        // ── 6b. 反击伤害应用（防守方阵亡结算之后；用原刺肤精灵属性，阵亡也生效）──
        // repeatPerHit=true 时每段连击独立触发反击（每段独立计算独立应用）。
        let counter_triggered = match pending_counter.as_ref() {
            Some(counter) => Self::apply_counter_attack(
                state,
                engine,
                defender_idx,
                attacker_idx,
                &original_defender,
                counter,
                hit_count,
            ),
            None => false,
        };

        // ── 6c. 攻击方阵亡结算（被反击打死；先死先结算的对称分支）──
        // CORR-BATTLE-011:反击(应对攻击)同样按攻击技口径检查冻结死亡线
        Self::check_freeze_death_floor(state, attacker_idx);
        if state.sides[attacker_idx].current_pet().fainted {
            let killers: Vec<(usize, usize, crate::abilities::ability_hooks::DamageSource)> =
                if counter_triggered {
                    vec![(
                        attacker_idx,
                        defender_idx,
                        crate::abilities::ability_hooks::DamageSource::CounterAttack,
                    )]
                } else {
                    Vec::new()
                };
            if engine
                .faint_handler
                .process_faints_with_killers(state, &[attacker_idx], &killers)
            {
                return false;
            }
        }

        // ── 6d. 特殊补充：防守方结算被延迟，反击未打死攻击方（未分胜负）时补处理 ──
        if special_counter_faint_order
            && state.sides[defender_idx].current_pet().fainted
            && state.winner.is_none()
        {
            if engine.faint_handler.process_faints(state, &[defender_idx]) {
                return false;
            }
        }

        // 6.5 施招者存活就执行自身附加效果（脱离、等级、选择等）。
        // 目标仍是原精灵；异常、属性变化和禁足在写入时校验目标。
        if skill.is_attack() && !state.sides[attacker_idx].current_pet().fainted {
            let result = DamageResult::new(
                raw_total_damage,
                main_damage,
                actual_main_damage,
                type_modifier,
                hit_count as i32,
                final_power,
            );
            // 技能覆写「命中附加异常」（`SkillOverride.additional_status_on_hit`）：
            // 官方文本用例「重金属粉尘」——携带的攻击技能命中时附加中毒 N 层
            // （每次命中触发；换人随 skill_overrides 清除）。
            if let Some((status, stacks)) = state.sides[attacker_idx]
                .current_pet()
                .skill_overrides
                .get(&skill.name)
                .and_then(|o| o.additional_status_on_hit.clone())
            {
                if let Some(status_type) = crate::models::status_effect::StatusType::parse(&status) {
                    // 统一施加漏斗（CORR-BATTLE-012）：属性免疫拦截 + 冻结死亡线检查
                    crate::engine::effect_context::apply_status_checked(
                        state, defender_idx, status_type, stacks,
                    );
                    state.add_log(format!(
                        "    [{}] {} 命中附加异常 {} {} 层",
                        skill.name,
                        state.sides[attacker_idx].current_pet().spec.name,
                        status,
                        stacks
                    ));
                }
            }
            // P0-1（1e）接线：攻击技能附加效果段包裹 buffs/状态观察回调。
            engine.ability_hooks.with_stat_buff_callback(state, &mut |s| {
                engine.ability_hooks.with_status_callback(s, attacker_idx, &mut |s2| {
                    SkillEffectHandler::handle_after_damage(
                        s2,
                        &engine.skill_effect_registry,
                        attacker_idx,
                        defender_idx,
                        &skill,
                        &result,
                    );
                });
            });
            // A 类特性授予选择：攻击技能暗分支附加效果（光度换算暗分支等）
            if engine
                .ability_hooks
                .get_granted_skill_choice(state, attacker_idx, &skill)
                .is_some()
            {
                let choice = crate::models::skill_choice::SkillChoice::parse(
                    &state
                        .phase_context
                        .current_skill_choice
                        .clone()
                        .unwrap_or_else(|| "light".to_string()),
                );
                engine.ability_hooks.apply_granted_choice_after_damage(
                    state,
                    attacker_idx,
                    defender_idx,
                    &skill,
                    &result,
                    choice,
                );
            }
        }

        // ADR-571 D32：应对！捧杀 的萌化在本次攻击伤害结算之后生效。
        Self::consume_pending_pengsha_moe(state, attacker_idx, engine);
        // ── 6.6 应对成功后置效果（对齐 Dart 步骤6.6：攻击方存活即触发，不要求伤害>0）──
        // 不限定防守方存活：部分后置效果（如"翅刃偷取印记"）不依赖防守方存活。
        if state.phase_context.counter_success_side == Some(attacker_idx)
            && !state.sides[attacker_idx].current_pet().fainted
        {
            let result = DamageResult::new(
                raw_total_damage,
                main_damage,
                actual_main_damage,
                type_modifier,
                hit_count as i32,
                final_power,
            );
            // P0-1（1e）接线：应对成功后置效果段包裹状态观察回调。
            engine.ability_hooks.with_status_callback(state, attacker_idx, &mut |s| {
                SkillEffectHandler::handle_counter_success(
                    s,
                    &engine.skill_effect_registry,
                    attacker_idx,
                    defender_idx,
                    &skill,
                    &result,
                );
            });
            // 应对反击伤害（同状态/防御路径：应对成功后立即结算）
            Self::resolve_counter_damage(state, engine, attacker_idx, &skill);
        }

        // ── 6.7 击败触发（对齐 Dart 步骤6.7：defenderDefeated && 攻击方存活）──
        // defenderDefeated 在阵亡结算前捕获（防守方已换为新精灵，效果作用于攻击方）。
        if defender_defeated && !state.sides[attacker_idx].current_pet().fainted {
            let result = DamageResult::new(
                raw_total_damage,
                main_damage,
                actual_main_damage,
                type_modifier,
                hit_count as i32,
                final_power,
            );
            // P0-1（1e）接线：击败触发效果段包裹 buffs/状态观察回调。
            engine.ability_hooks.with_stat_buff_callback(state, &mut |s| {
                engine.ability_hooks.with_status_callback(s, attacker_idx, &mut |s2| {
                    SkillEffectHandler::handle_defeat_enemy(
                        s2,
                        &engine.skill_effect_registry,
                        attacker_idx,
                        defender_idx,
                        &skill,
                        &result,
                    );
                });
            });
        }

        // ── 7. 吸血结算（对齐 Dart 步骤7：技能级一次，非每段）──
        //
        // 触发条件：攻击方存活 && 主技能有伤害（mainDamage > 0，含被免疫的
        // 致命伤害场景——化茧免疫后攻击方仍吸血，基于原始 mainDamage 计算）。
        //
        // 吸血基准值：
        // - 正常命中：用 actualMainDamage（已被 takeDamage 截断为防守方剩余HP）
        // - 伤害被免疫（damageNegated）：用 mainDamage 封顶到防守方当前 HP
        // - 击杀仍吸血（actualMainDamage 已封顶为阵亡前剩余HP）
        if !state.sides[attacker_idx].current_pet().fainted && main_damage > 0 {
            // 骰子吸血通道（「游戏的本质」S5 二阶 17 点「吸血+50%」，ADR-303）
            // 普通吸血技已在自身 apply_after_damage 处理，不重复累计。
            let conditional = match skill.name.as_str() {
                "撕裂" if state.phase_context.counter_success_side == Some(attacker_idx) => 1.0,
                "暗突袭" => engine.rules().param_f64(186, 0.5),
                _ => 0.0,
            };
            let rate = conditional + state.sides[attacker_idx].current_pet().life_steal_rate()
                + state.dice_life_steal(attacker_idx);
            if rate > 0.0 {
                let steal_base = if damage_negated {
                    main_damage
                        .min(state.sides[defender_idx].current_pet().current_hp)
                } else {
                    actual_main_damage
                };
                let heal_requested = (steal_base as f64 * rate).floor() as i32;
                Self::settle_life_steal(state, engine, attacker_idx, heal_requested);
            }
        }

        // ── 7.5 二次阵亡检查（对齐 Dart 步骤7.5）──
        // 吸血结算中，戏耍等拦截型特性可能对敌方造成直接伤害（不走 takeDamage）；
        // 直接伤害致死时由此走完整阵亡流程（不填充击杀方信息，不算作攻击）。
        if state.sides[defender_idx].current_pet().fainted {
            if engine.faint_handler.process_faints(state, &[defender_idx]) {
                return false;
            }
        }

        // ── 8. 伤害后特性钩子（对齐 Dart 步骤8，P0-1 接线）──
        // 时序：主伤害 → 附加状态 → 星陨引爆 → 阵亡结算(6a) → 反击(6b) →
        // 吸血(7) → 本钩子 → invoke_after_skill_used(步骤9)。
        // - 每次技能行动恰好一次；本技能为状态/防御技能时走上方早返回分支（同钩子）。
        // - defender_defeated 在换人前捕获（对齐 Dart 2121 行语义，替换上场后仍视为本次击杀）。
        // - 守卫：仅攻击方存活时触发（对齐 Dart）。
        // 实际实现效果：氧循环/地脉/浸润/爆燃等约 60 个「技能命中后」特性由此恢复触发。
        if !state.sides[attacker_idx].current_pet().fainted {
            let previous = std::mem::replace(&mut state.phase_context.defeated_slot, defeated_slot);
            engine.ability_hooks.on_after_skill_damage(
                state,
                attacker_idx,
                defender_idx,
                &skill,
                type_modifier,
                effective_cost,
                defender_defeated,
                actual_main_damage,
            );
            state.phase_context.defeated_slot = previous;
        }

        // ── 9. 技能使用后触发被动监听 invokeAfterSkillUsed（对齐 Dart：无条件触发）──
        // 典型应用：山火（每使用1次其他火系技能，本技能基础威力永久翻倍）等累积型被动。
        // 攻击方若已阵亡被换人，currentPet 是新精灵，新精灵不携带被动监听技能则
        // 不会触发（_passiveWatcherNames 过滤后零开销，对齐 Dart 语义）。
        engine
            .skill_effect_registry
            .invoke_after_skill_used(state, attacker_idx, &skill);

        // ── 9.1 特性侧「自己使用技能后」广播（ADR-202 B1）──
        // 时序与 invoke_after_skill_used 完全一致（攻击路径；状态/防御路径见
        // 上方早返回分支内的同名调用，互斥不重复）。
        // 典型应用：沙滩节拍（水系置标/草系消费）、虫草多糖（草/虫系分流）。
        engine.ability_hooks.on_self_skill_used(state, attacker_idx, &skill);
        // ── 9.2 骰子「行动后」效果（「游戏的本质」S5，ADR-303）：二阶 3/7 点 →
        // 对手 +6 灼烧 / +2 中毒。与上方广播点同时序（攻击路径）。
        crate::abilities::traits::you_xi_de_ben_zhi_trait::YouXiDeBenZhiTrait::apply_action_after_effects(
            state, attacker_idx,
        );
        // ── 3 耗技能使用计数（圣龙的心愿 ADR-304，攻击路径；状态路径见上方早
        // 返回分支，互斥不重复）。
        if skill.energy_cost == engine.rules().param_i32(486, 3) {
            state.cost3_skill_use_count[attacker_idx] += 1;
        }

        // 龙噬印记增益（3费技能触发；状态路径同样判定，见 resolve_dragon_mark_buff）
        Self::resolve_dragon_mark_buff(state, attacker_idx, &skill);

        // 步骤 9.5/9.6：选择系统（历史记录 + B 类额外触发 + 冷却写入）
        Self::resolve_choice_system(state, engine, attacker_idx, &skill, skill_index, single_damage);

        if !Self::resolve_swift_releases(state, engine, attacker_idx, skill_index, &skill) { return false; }

        // 步骤10.5：所选技能「使用次数+1」额外释放（电磁偏转/集中/踏雷/过载回路）
        if !Self::resolve_extra_uses(
            state,
            engine,
            attacker_idx,
            skill_index,
            &skill,
            actor,
            claimed_usage_bonus,
        ) {
            return false;
        }

        if !Self::release_turbine(state, engine, attacker_idx, actor) { return false; }

        // 步骤12：额外迸发释放（双联脉冲等）
        // 主技能完全结算后，若迸发效果触发额外释放，递归执行。
        // 设置 is_extra_burst_execution 标志避免无限递归。
        // ADR-571 D32：目标以应对防御技能预定承伤后脱离（如 应对！泡沫幻影）时，
        // 主伤害结算后即离场，额外迸发释放不再追加（446769 T9 观测仅 1 次双联脉冲
        // 28 伤；引擎旧逻辑追加第 2 次 28 → 56）。普通无脱离目标照常追加。
        let defender_committed_exit = state
            .phase_context
            .committed_exit
            .is_some_and(|(s, idx)| s == defender_idx && idx == state.sides[defender_idx].current_idx);
        if state.phase_context.pending_extra_burst_attacker == Some(attacker_idx)
            && !state.sides[attacker_idx].current_pet().fainted
            && !defender_committed_exit
        {
            state.phase_context.pending_extra_burst_attacker = None;
            state.phase_context.is_extra_burst_execution = true;
            // Repeat the actual slot (including a copied skill), never scan the
            // base moveset for an unrelated skill with the same property.
            let again = Self::execute_skill_for_side(state, engine, attacker_idx, skill_index);
            state.phase_context.is_extra_burst_execution = false;
            if !again { return false; }
        } else if state.phase_context.pending_extra_burst_attacker == Some(attacker_idx) {
            state.phase_context.pending_extra_burst_attacker = None;
        }

        // 步骤12.5：踏雷「迸发复制·双联脉冲」通道（next_attack_extra_burst）——
        // 主技能结算后额外释放**同技能**一次（一次性，用后清除；救活 A 类死字段）。
        if state.sides[attacker_idx].current_pet().next_attack_extra_burst
            && !state.phase_context.is_extra_burst_execution
            && !state.sides[attacker_idx].current_pet().fainted
        {
            state.sides[attacker_idx].current_pet_mut().next_attack_extra_burst = false;
            state.phase_context.is_extra_burst_execution = true;
            state.add_log(format!(
                "    [迸发复制·双联脉冲] {} 下次攻击额外释放一次",
                state.sides[attacker_idx].current_pet().spec.name
            ));
            let again = Self::execute_skill_for_side(state, engine, attacker_idx, skill_index);
            state.phase_context.is_extra_burst_execution = false;
            if !again {
                return false;
            }
        }

        // 步骤13：巧变变形（阶段3.16-23；对齐 Dart skill_phase_resolver 巧变段）
        //
        // 两种互斥情况（仅对**主技能**触发，额外释放不触发）：
        // 1. 使用的是变形技能（`qiao_bian_morphs[skill_index]` 命中本次执行的技能槽）
        //    → 清除变形、变回原技能（Dart E-24-9）；
        // 2. 使用的是巧变技能（范围非空且当前未变形）→ 随机变为范围内技能、能耗-1
        //    （Dart E-24-8）。
        //
        // 跳过条件：迅捷额外释放 / 感电额外释放 / 额外迸发释放 / 阵亡 / 聚能
        // （Dart 另有 overdrive 额外释放，Rust 引擎无该机制）。
        if !state.phase_context.is_extra_swift_release
            && !state.phase_context.is_extra_use_release
            && !state.phase_context.is_extra_burst_execution
            && !state.sides[attacker_idx].current_pet().fainted
            && skill.name != "聚能"
        {
            Self::apply_qiao_bian(state, engine, attacker_idx, skill_index, &skill);
        }

        // 透射标记即时清理：主结算后清空当前执行方本技能的透射标记
        // （透镜实验暗分支写入的一次性标记，用后即清，防跨回合残留）
        if let Some(oe) = state.sides[attacker_idx]
            .current_pet_mut()
            .skill_overrides
            .get_mut(&skill_name)
        {
            oe.is_pierce_this_turn = false;
        }

        // F7（P1-10 补充）：轮班·暗「额外传动」消费（对齐 Dart skill_phase_resolver F7）。
        // 本行动经 set_extra_transmission 设置过额外传动（次数 > 0 且记录号位 >= 0）时，
        // 本技能结算末执行一次额外传动：以「该号位技能原始传动值 + 额外次数」作为覆写，
        // 复用传动计算器重排，随后一次性复位字段。
        let extra = {
            let pet = state.sides[attacker_idx].current_pet();
            (pet.extra_transmission_this_turn, pet.extra_transmission_position)
        };
        if extra.0 > 0
            && extra.1 >= 0
            && !state.sides[attacker_idx].current_pet().fainted
            && state.winner.is_none()
        {
            {
                let pet = state.sides[attacker_idx].current_pet_mut();
                pet.extra_transmission_this_turn = 0;
                pet.extra_transmission_position = -1;
            }
            let skills = state.sides[attacker_idx].current_pet().spec.skills.clone();
            let slot_order = state.sides[attacker_idx].current_pet().skill_slot_order.clone();
            let pos = extra.1 as usize;
            let idx = slot_order.get(pos).copied().unwrap_or(-1).max(0) as usize;
            if let Some(skill) = skills.get(idx) {
                // 与 1.8 一致的锁定查询（锁芯/主轴）
                let mut locked = std::collections::HashSet::new();
                for slot in 0..slot_order.len() {
                    let s_idx = slot_order[slot].max(0) as usize;
                    if let Some(sk) = skills.get(s_idx.min(skills.len().saturating_sub(1))) {
                        if engine
                            .skill_effect_registry
                            .resolve(&sk.name)
                            .map_or(false, |e| e.is_position_locked(state, attacker_idx, sk))
                        {
                            locked.insert(slot as i32);
                        }
                    }
                }
                let original = skill.transmission;
                let mut overrides = std::collections::HashMap::new();
                overrides.insert(pos as i32, original + extra.0);
                let new_order = engine
                    .transmission_calculator
                    .calculate(&skills, &slot_order, &locked, &overrides);
                state.add_log(format!(
                    "  [传动·额外] {} 触发额外传动 {}",
                    state.sides[attacker_idx].current_pet().spec.name,
                    extra.0
                ));
                // 对齐 Dart F7（skill_phase_resolver.dart:897-898）：额外传动同样通知
                // 位置变化监听（齿轮扭矩等）；不写入 last_transmission_changes（Dart 同）。
                let changed: std::collections::HashSet<String> = slot_order
                    .iter()
                    .zip(new_order.iter())
                    .filter(|(a, b)| a != b)
                    .map(|(_, &o)| skills[o.max(0) as usize].id.clone())
                    .collect();
                state.sides[attacker_idx].current_pet_mut().skill_slot_order = new_order;
                if !changed.is_empty() {
                    engine.skill_effect_registry.invoke_transmission_changed(
                        state,
                        attacker_idx,
                        &changed,
                    );
                }
            }
        }

        true
    }

    /// 应用反击伤害（对齐 Dart _applyCounterAttack，P0-1 修复）。
    ///
    /// 时序：在防守方阵亡结算（6a）之后调用；反击发起者 = 原防守方精灵快照
    /// [original_defender]（阵亡也生效，用原精灵属性计算反击伤害），
    /// 被反击者 = 攻击方（[counter_defender_idx] 当前精灵）。
    ///
    /// [counter.repeat_per_hit] 为 true 时每段连击独立触发反击（每段独立计算
    /// 独立应用），否则反击 1 次（连击整体算 1 次）。
    ///
    /// 反击伤害走 [BattleEngine::calculate_skill_damage] 完整公式：
    /// - 无属性反击（type == 'none'）：type_modifier 固定 1.0，不查克制表
    /// - 反击不吃条件/特性威力修正（power_percent_delta / trait_power_delta = 0）
    /// - 不触发星陨引爆 / onAfterSkillDamage / onAfterDamageTaken（避免连锁）
    ///
    /// 返回是否实际应用了反击（含伤害为 0 的尝试），供 6c 攻击方阵亡结算的
    /// killerInfo 判定使用（对齐 Dart counterTriggered）。
    fn apply_counter_attack(
        state: &mut BattleState,
        engine: &BattleEngine,
        counter_attacker_idx: usize,
        counter_defender_idx: usize,
        original_defender: &crate::models::pet_battle_state::PetBattleState,
        counter: &CounterAttack,
        hit_count: i32,
    ) -> bool {
        // repeatPerHit=true → 反击 hitCount 次（每段独立计算独立应用）
        let repeat_count = if counter.repeat_per_hit {
            hit_count.max(1)
        } else {
            1
        };

        let mut any_counter_applied = false;
        for i in 0..repeat_count {
            // 被反击者已阵亡则停止循环（继续反击已阵亡精灵无意义）
            if state.sides[counter_defender_idx].current_pet().fainted {
                break;
            }

            // 构造临时技能 spec 描述反击（能耗 0）
            let counter_skill_spec = BattleSkillSpec {
                id: "counter".to_string(),
                name: "反击".to_string(),
                power: counter.power,
                r#type: counter.r#type.clone(),
                category: counter.category.clone(),
                energy_cost: 0,
                ..Default::default()
            };

            // 无属性反击：type_modifier 固定 1.0；否则查克制表 + 特性覆盖
            let is_typeless = counter.r#type == CounterAttack::TYPELESS_TYPE;
            let counter_type_modifier = if is_typeless {
                1.0
            } else {
                let original = engine.type_multiplier(
                    &counter.r#type,
                    &state.sides[counter_defender_idx].current_pet().spec.types,
                );
                engine
                    .ability_hooks
                    .get_type_modifier_override(
                        state,
                        counter_attacker_idx,
                        counter_defender_idx,
                        &counter_skill_spec,
                        original,
                    )
                    .unwrap_or(original)
            };

            // 反击减伤乘区查询（对齐 Dart incomingDamageModifier，使用 CounterAttack 来源；反击能耗 0）
            let counter_incoming_mod = {
                // 第三参 = **技能系别**（偏振/绝对秩序按系别判定），不是技能分类
                // （physical/magical）。对齐 Dart skill_phase_resolver.dart:3353 `counter.type`。
                // ADR-571 D34：防御技能减伤（incoming_damage_multiplier_this_turn）不作用于
                // 受击反击（刺肤等）伤害——156844 T1 观测：帅帅魔偶 听桥 减伤60% 令地刺
                // 主伤 110→44（×0.4），但石冠王蜥刺肤反击仍 48（未乘 0.4，旧实现 19）。
                engine.ability_hooks.get_incoming_damage_modifier(
                    state,
                    counter_defender_idx,
                    &counter_skill_spec.r#type,
                    DamageSource::CounterAttack,
                    0,
                )
            };

            // 计算反击伤害：攻击者 = 原防守方精灵快照（阵亡也生效），
            // 被反击者 = 攻击方当前精灵（克隆避免借用冲突）
            let counter_defender = state.sides[counter_defender_idx].current_pet().clone();
            let counter_damage = engine.calculate_skill_damage(
                original_defender,
                &counter_defender,
                &counter_skill_spec,
                counter_attacker_idx,
                counter_defender_idx,
                &|side_idx: usize, stat: &str| {
                    engine
                        .ability_hooks
                        .get_conditional_stat_bonus(state, side_idx, stat)
                },
                0.0,   // power_percent_delta：反击不吃条件威力
                0.0,   // trait_power_delta：反击不吃特性威力修正
                Some(counter_type_modifier),
                counter_incoming_mod, // incoming_damage_modifier
                0,     // trait_fixed_power_delta
                1.0,   // skill_power_multiplier：反击无倍率修正
                None,  // ADR-334：反击不采集推演
            );

            let hit_label = if counter.repeat_per_hit && repeat_count > 1 {
                format!("（第{}/{}段）", i + 1, repeat_count)
            } else {
                String::new()
            };
            state.add_log(format!(
                "    ↩️ 反击触发{}（{} → {}，{} {} 威力 {}）",
                hit_label,
                original_defender.spec.name,
                counter_defender.spec.name,
                counter.r#type,
                counter.category,
                counter.power
            ));

            if counter_damage <= 0 {
                state.add_log("    反击伤害为 0，跳过".to_string());
                any_counter_applied = true;
                continue;
            }

            let actual = state.sides[counter_defender_idx]
                .current_pet_mut()
                .take_damage(counter_damage);
            state.add_log(format!(
                "    ↩️ 反击造成 {} 伤害 ({} HP:{}/{})",
                actual,
                state.sides[counter_defender_idx].current_pet().spec.name,
                state.sides[counter_defender_idx].current_pet().current_hp,
                state.sides[counter_defender_idx].current_pet().max_hp
            ));
            // P0-1 对齐 Dart：反击结算同样发出结构化伤害事件（战报渲染反击行）
            state.add_event(BattleEvent::Damage {
                attacker_id: original_defender.spec.id.clone(),
                defender_id: counter_defender.spec.id.clone(),
                skill_id: "counter".to_string(),
                skill_name: "反击".to_string(),
                damage: actual,
                defender_hp_after: state.sides[counter_defender_idx]
                    .current_pet()
                    .current_hp,
                hit_count: 1,
                is_counter_success: false,
                countered_skill_category: None,
                // ADR-334：反击伤害不采集推演（推演只描述主伤害结算）。
                derivation: None,
            });
            any_counter_applied = true;
        }

        any_counter_applied
    }

    /// 吸血结算（对齐 Dart 步骤7：技能级一次，非每段）。
    ///
    /// [heal_requested] 由调用方按 stealBase × lifeStealRate 向下取整预计算：
    /// - 正常命中：stealBase = actualMainDamage（已封顶防守方剩余 HP）
    /// - 伤害被免疫：stealBase = mainDamage 封顶防守方当前 HP
    ///
    /// 包裹 [AbilityHooks::with_energy_and_heal_callback] 使回复走完整拦截链：
    /// - [AbilityHooks::on_before_heal]（戏耍拦截吸血回复转为对敌方伤害）
    /// - [AbilityHooks::on_before_life_steal_heal]（洗刷等吸血拦截特性）
    /// - [AbilityHooks::on_healed]（贪得无厌溢出转物攻在此触发）
    fn settle_life_steal(
        state: &mut BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        heal_requested: i32,
    ) {
        if heal_requested <= 0 {
            return;
        }
        // 吸血拦截（对齐 Dart `withLifeStealInterception` → `onBeforeLifeStealHeal`）：
        // 「戏耍」等拦截型特性返回 true 时不回复（特性内部自行处理副作用）。
        // Rust 端不用闭包包裹（`&mut BattleState` 无法同时传入闭包与调用），
        // 改为「先查询拦截 → 命中则跳过回复」，语义与 Dart 包裹等价：
        // 拦截期间唯一动作就是这次 heal，先查后做不改变观察行为。
        let life_steal_intercepted = if state.sides[attacker_idx].current_pet().fainted {
            false
        } else {
            engine
                .ability_hooks
                .on_before_life_steal_heal(state, attacker_idx, heal_requested)
        };
        if life_steal_intercepted {
            return;
        }
        engine.ability_hooks.with_energy_and_heal_callback(state, attacker_idx, &mut |st| {
            let heal_actual = engine.heal_with_interception(st, attacker_idx, heal_requested, true);
            if heal_actual > 0 {
                let pet = st.sides[attacker_idx].current_pet();
                st.add_log(format!(
                    "    吸血回复 {} HP ({} HP:{}/{})",
                    heal_actual, pet.spec.name, pet.current_hp, pet.max_hp
                ));
            }
        });
    }

    /// 触发星陨印记引爆（对齐 Dart _triggerStarfallExplosion）。
    ///
    /// 触发条件：主技能是攻击技能 + 非幻系 + 未击杀目标 + 伤害未被免疫
    /// + 目标身上有星陨印记层数 > 0（含特性额外贡献）。
    ///
    /// 伤害走 damage-core calculate_starfall_mark_explosion：
    /// - 物/魔基准跟随**触发伤害类型**（`trigger_category` = 触发技能 category）：
    ///   物攻 → 攻/物防，魔攻 → 魔攻/魔防（CORR-BATTLE-073）
    /// - 等级系数按攻击方战斗内等级 `(0.45L+10)/41`（CORR-BATTLE-072）
    /// - 幻系克制倍率（typeResolver('phantom')）+ 特性覆写（完全偏振）
    /// - 受击乘区 = 特性独立减伤（source=StarfallExplosion，'phantom' 系）
    ///   × 防御技能/应对攻击减伤 `incoming_damage_multiplier_this_turn`
    ///   （独立乘算；引爆不是完全独立结算，CORR-BATTLE-073）
    /// - 消耗星陨印记（getMeteorConsumptionCount 特性可覆写消耗层数）
    fn trigger_starfall_explosion(
        state: &mut BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        defender_idx: usize,
        trigger_category: &str,
        extra_stacks: i32,
    ) {
        use crate::models::team_mark::MarkType;

        // ADR-457：引爆的装配/公式抽到 `starfall_preview` 只读单点，结算与面板预览同源。
        let Some(ctx) = crate::engine::starfall_preview::starfall_explosion_context(
            state,
            engine,
            attacker_idx,
            defender_idx,
            trigger_category,
            extra_stacks,
            None,
        ) else {
            return;
        };
        let stacks = ctx.base_stacks();
        let consumed_stacks = ctx.consumed_stacks();
        let result_damage = ctx.damage_for_stacks(ctx.total_stacks());

        let defense_skill_modifier = ctx.defense_skill_modifier();
        let (actual, _, survived) = Self::apply_attack_packet(
            state, engine, attacker_idx, defender_idx, result_damage,
            crate::abilities::ability_hooks::DamageSource::StarfallExplosion,
        );
        if defense_skill_modifier < 1.0 {
            state.add_log(format!(
                "    [星陨引爆·防御技能减伤] ×{defense_skill_modifier:.2}"
            ));
        }
        state.add_log(format!(
            "    💥 星陨引爆造成 {} 伤害 ({} HP:{}/{})",
            actual,
            state.sides[defender_idx].current_pet().spec.name,
            state.sides[defender_idx].current_pet().current_hp,
            state.sides[defender_idx].current_pet().max_hp
        ));

        if survived {
            Self::record_survival(state, defender_idx, crate::abilities::ability_hooks::DamageSource::StarfallExplosion);
        }
        state.add_event(BattleEvent::StatusTick {
            pet_id: state.sides[defender_idx].current_pet().spec.id.clone(),
            status_type: "meteor".into(), damage: actual,
        });
        Self::check_freeze_death_floor(state, defender_idx);
        // 消耗星陨印记（特性覆写消耗层数，保留剩余）
        // 9D-1（2026-09-10）：引爆消耗发 MarkConsumed（clear 分支清全部=stacks；
        // reduce 分支实扣 consumed_stacks）。
        let defender_player = state.sides[defender_idx].player_id().to_string();
        if consumed_stacks >= stacks {
            state.sides[defender_idx].clear_mark(MarkType::Meteor);
            state.add_event(BattleEvent::MarkConsumed {
                player_id: defender_player,
                mark_type: "meteor".to_string(),
                stacks,
            });
        } else {
            state.sides[defender_idx].reduce_mark(MarkType::Meteor, consumed_stacks);
            state.add_event(BattleEvent::MarkConsumed {
                player_id: defender_player,
                mark_type: "meteor".to_string(),
                stacks: consumed_stacks,
            });
        }
    }

    /// 当前状态下该侧使用 `skill` 是否会触发「迸发」（本次使用有效）。
    ///
    /// 判定 = 入场窗口内（入场回合 ~ 入场回合 + 1 回合 + 连续负荷延长 1 回合）且
    /// 「技能自带 `has_burst` 或特性授予迸发（`grants_burst`）」；与
    /// `execute_skill_for_side` 迸发判定块同源（该处也调用本函数）。
    /// 入场窗口基准含下一回合：换入当回合（2.3）通常不能行动，实际首次行动在
    /// 下一回合；语料实证 156844 T8 电弧、144236 T10 电弧（T7/T9 换入）均在
    /// 换入次回合获得 +40 迸发威力（T3 delta=2 无迸发确认上界）。
    ///
    /// 供伤害预览（`boundary_common::preview`）/ 威胁估算（`predict_skill_damage`）/
    /// 信念观测复用，避免电弧 +40 这类迸发固定威力只在实战结算生效、面板与 AI 看不见。
    pub fn burst_active_for(
        state: &BattleState,
        engine: &BattleEngine,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> bool {
        let Some(side) = state.sides.get(side_idx) else {
            return false;
        };
        let Some(pet) = side.pets.get(side.current_idx) else {
            return false;
        };
        if !engine.rules().in_burst_window(state.turn, pet) {
            return false;
        }
        skill.has_burst || engine.ability_hooks.grants_burst(state, side_idx, skill)
    }

    /// 派生技能连击数（连击规则单一真相源）。
    ///
    /// 实时结算路径（本文件 [Self::execute_skill_for_side]）与预览路径
    /// （[BattleEngine] 浮窗伤害预览）共用本函数，保证「屏显单次伤害 × 连击数」
    /// 中的连击数与实战胜负结算完全同源，不引入第二套连击规则。
    ///
    /// 派生链（对齐 Dart _buffHitCountDelta / hitCountDelta）：
    /// 1. `ability_hooks.get_hit_count`：基础段数（含特性覆写/应对覆写）
    /// 2. 仅连击技能生效的 trait_buff：
    ///    - `hitCount`：固定 ±段数
    ///    - `hitCountDouble`：翻倍增量 = base × stacks（base = skill.max_hits）
    /// 3. `skill_effect_registry` 条件连击增量（如虫鸣）
    /// 4. `skill_overrides.hit_count_delta`：技能永久连击增量（不限连击技能）
    ///
    /// 返回值已裁剪到 `[1, 999]`。
    pub fn derive_hit_count(
        state: &BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 连击次数（实时查询，含特性覆写/应对覆写）
        let mut percent_stacks = 0;
        let mut hit_count = engine
            .ability_hooks
            .get_hit_count(state, attacker_idx, skill)
            .max(1)
            .min(engine.rules().param_i32(528, 999));
        // 应对成功时的连击次数**覆写**（官方文本：「散手」应对状态改为6连击、
        // 「连续爪击」应对状态连击翻倍、「追打」应对状态变为3连击）。
        // 对齐 Dart `_resolveSkill`：`isCounterSuccess` 时以
        // `getCounterSuccessHitCount(state, side, skill, baseHitCount)` 覆写**基础**
        // 段数，trait_buffs 增量（hitCount/hitCountDouble）在其后叠加。
        if state.phase_context.counter_success_side == Some(attacker_idx) {
            if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
                let overridden =
                    effect.get_counter_success_hit_count(state, attacker_idx, skill, hit_count);
                if overridden != hit_count {
                    hit_count = overridden.clamp(1, engine.rules().param_i32(528, 999));
                }
            }
        }
        // 连击数修正聚合（对齐 Dart _buffHitCountDelta）：
        // - "hitCount" trait_buff：固定 ±连击（仅连击技能生效，持续到换人清除）
        // - "hitCountDouble" trait_buff：连击翻倍（所有固定增量之后乘 1 + stacks）
        // - get_conditional_hit_count_delta：本次使用条件连击增量（如虫鸣）
        if skill.is_combo {
            let (hit_delta, double_stacks) = {
                let pet = &state.sides[attacker_idx].current_pet();
                (
                    pet.trait_buffs.get("hitCount").copied().unwrap_or(0),
                    pet.trait_buffs.get("hitCountDouble").copied().unwrap_or(0),
                )
            };
            hit_count += hit_delta;
            // 骰子连击通道（「游戏的本质」S5 二阶 5/8 点 ±2，ADR-303：
            // 双方在场精灵，仅连击技能生效，与 hitCount trait_buff 同门槛）。
            hit_count += state.dice_hit_delta(attacker_idx);
            percent_stacks = double_stacks.max(0).saturating_mul(engine.rules().param_i32(911, 1));
        }
        if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
            hit_count +=
                effect.get_conditional_hit_count_delta(state, attacker_idx, skill, hit_count);
        }
        // skill_overrides.hit_count_delta：技能永久连击增量（趁火打劫/叠势/乘胜追击/
        // 孢子爆散）。对齐 Dart hitCountDelta()（pet_battle_state.dart L4367）聚合
        // skillOverrides[skill.id].hitCountDelta：不限连击技能、在条件增量之后叠加。
        hit_count += state.sides[attacker_idx]
            .current_pet()
            .skill_overrides
            .get(&skill.name)
            .map(|o| o.hit_count_delta)
            .unwrap_or(0);
        hit_count.saturating_mul(1i32.saturating_add(percent_stacks)).clamp(1,engine.rules().param_i32(528, 999))
    }

    /// 连击段数的**逐通道分解**（只读诊断，ADR-434 §5.8 段数对拍用）。
    ///
    /// 与 [`Self::derive_hit_count`] 完全同序同口径，只是把每一步的贡献摊开；
    /// **不改变任何状态**，生产路径不调用。用于把「引擎给了 N 段」从猜测变成
    /// 「哪条通道贡献了几段」——此前对拍不一致时只能读日志猜来源（快锤 / 大爆炸
    /// 各猜了一轮），这里把它做成机械可读。
    pub fn explain_hit_count(
        state: &BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> HitCountExplanation {
        let mut out = HitCountExplanation::default();
        out.skill_name = skill.name.clone();
        out.is_combo = skill.is_combo;
        out.table_max_hits = skill.max_hits.unwrap_or(1).max(1);
        let trait_base = engine
            .ability_hooks
            .get_hit_count(state, attacker_idx, skill)
            .max(1)
            .min(engine.rules().param_i32(528, 999));
        out.trait_hook = trait_base;
        let mut hit_count = trait_base;
        let mut percent_stacks = 0;
        // 应对成功判定：执行路径读 phase_context（执行中已由 check_counter_success 设置）；
        // 驱动器的解释快照在 execute_turn **之前**取，phase_context 还是上回合残留 ⇒
        // 回退读协议提示（ADR-434：变体施放 = 按应对成功结算的协议事实）。
        let counter_success = state
            .phase_context
            .counter_success_side
            .or(state.protocol_counter_success_hint);
        if counter_success == Some(attacker_idx) {
            if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
                let overridden =
                    effect.get_counter_success_hit_count(state, attacker_idx, skill, hit_count);
                if overridden != hit_count {
                    out.counter_override = Some(overridden);
                    hit_count = overridden.clamp(1, engine.rules().param_i32(528, 999));
                }
            }
        }
        if skill.is_combo {
            let pet = &state.sides[attacker_idx].current_pet();
            let hit_delta = pet.trait_buffs.get("hitCount").copied().unwrap_or(0);
            let double_stacks = pet.trait_buffs.get("hitCountDouble").copied().unwrap_or(0);
            let dice = state.dice_hit_delta(attacker_idx);
            out.hit_count_buff = hit_delta;
            out.dice = dice;
            hit_count += hit_delta + dice;
            percent_stacks = double_stacks.max(0).saturating_mul(engine.rules().param_i32(911, 1));
        }
        if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
            out.skill_conditional = Some(
                effect.get_conditional_hit_count_delta(state, attacker_idx, skill, hit_count),
            );
            hit_count += out.skill_conditional.unwrap_or(0);
        }
        out.skill_override = state.sides[attacker_idx]
            .current_pet()
            .skill_overrides
            .get(&skill.name)
            .map(|o| o.hit_count_delta)
            .unwrap_or(0);
        hit_count += out.skill_override;
        out.hit_count_double = hit_count.saturating_mul(percent_stacks);
        out.total = hit_count.saturating_add(out.hit_count_double).clamp(1,engine.rules().param_i32(528, 999));
        out
    }

    /// 计算主技能伤害（对齐 Dart _resolveSkill：仅计算，不应用伤害）。
    ///
    /// 委托 [BattleEngine::calculate_skill_damage]：
    /// - stats 已注入（FFI 快照）→ 走 damage-core 真实公式（含克制/本系加成）
    /// - stats 未注入 → 引擎内部兜底 maxHp 比值公式，保证不崩
    ///
    /// 返回 `(damage, type_modifier, incoming_damage_modifier, final_power, raw_before_reduction)`：
    /// - type_modifier 供反击配置查询/DamageResult 使用
    /// - incoming_damage_modifier 供调用方反推减伤前伤害 rawTotalDamage 使用
    /// - final_power 供 DamageResult 构造（怨力打击等查询），计算口径对齐
    ///   Dart _resolveSkill：`(basePower + fixedPowerDelta) × (1 + powerPercentDelta)
    ///   × (1 + traitPowerDelta)` 四舍五入
    ///
    /// [next_attack_power_mult] / [next_attack_flat_bonus]：调用方在技能结算前
    /// 一次性消费的"下次攻击"加成（见 [Self::execute_skill_for_side]），
    /// 在此按 Rust 通道语义并入伤害计算。
    fn calculate_damage(
        state: &BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        effective_cost: i32,
        next_attack_power_mult: f64,
        next_attack_flat_bonus: i32,
        // ADR-334：推演采集出参（None = 不采集；AI/rollout 热路径传 None 零分配）。
        mut capture: Option<&mut crate::models::damage_derivation::DamageDerivation>,
    ) -> (i32, f64, f64, i32, i32) {
        let attacker = &state.sides[attacker_idx].current_pet();
        let defender = &state.sides[defender_idx].current_pet();

        // 状态/防御技能不造成伤害（对齐 Dart _resolveSkill 早返回）。
        // 0 威力攻击技能不走此早退（P0-6 修复）：钢钻/六自由度等位置加成技能
        // 依赖 fixed_power_bonus 通道补威力出伤，交由 damage-core 的
        // basePowerZone <= 0 / effectivePower <= 0 零伤害兜底处理。
        if skill.is_status() || skill.is_defense() {
            return (0, 1.0, 1.0, 0, 0);
        }

        // 查询技能效果的条件钩子
        let mut fixed_power_bonus = 0;
        let mut power_percent_delta = 0.0;
        // 应对成功百分比威力（独立乘区；与条件/特性普通威力百分比不同通道）。
        let mut counter_power_percent = 0.0;
        // 天气通用威力加成改由后段 `Weather::water_power_bonus` 统一处理
        // （#562：雨天单独增幅时先截尾再算本系；正算/威胁估算/反推三路共用）。
        // 能力等级/常驻「威力百分比」增益（对齐 Dart _buffPowerPercentDelta：
        // 「放晴」光系技能威力永久+50% 等，按 element_type 限定系别）
        let buff_power_percent = attacker.buff_power_percent_delta(skill);
        power_percent_delta += buff_power_percent;
        if let Some(d) = capture.as_deref_mut() {
            d.push_channel("buff_power_percent", buff_power_percent, 0, "");
        }
        // ── 有效技能系别与克制倍率（对齐 Dart skill_phase_resolver.dart:3445-3478）──
        // 顺序固定为：SkillEffect 动态系别 > 攻击方特性系别覆写 > 原始系别
        //            → 原始克制 → **防御方特性覆写克制** → 变透射下限 → 应对无视抵抗。
        // 历史缺陷（2026-11-14 同族排查）：防御方特性覆写 `get_type_modifier_override`
        // 此前只接在预览/反击/星陨路径，主伤害路径从未调用 ⇒「完全偏振」×0.5 与
        // 「狂欢开始」受克制 +25% 在实战中完全不生效（面板预估却按 Dart 口径算，
        // 形成「显示对、实战错」）。此处按参考端顺序补接，且覆写只提升下限时
        // 不覆盖克制倍率（见下方 pierce / counter-ignore 的分支）。
        let effective_type = {
            let mut ty = skill.r#type.clone();
            if let Some(override_type) = engine
                .skill_effect_registry
                .resolve(&skill.name)
                .and_then(|effect| effect.get_conditional_type(state, attacker_idx, skill))
            {
                // 技能效果级动态系别（天光等）优先
                ty = override_type;
            } else if let Some(trait_type) = engine.ability_hooks.get_skill_type_override(
                state, attacker_idx, skill,
            ) {
                // 特性级动态系别覆写（CORR-BATTLE-012，展翅等）。
                ty = trait_type;
            }
            ty
        };
        let original_type_modifier = engine.type_multiplier(&effective_type, &defender.spec.types);
        // None = 沿用引擎默认克制（`calculate_skill_damage` 内部按原始系别查表）；
        // Some = 有效系别或特性覆写后的最终值。
        let mut type_modifier_override: Option<f64> =
            if effective_type.as_str() != skill.r#type.as_str() {
                Some(original_type_modifier)
            } else {
                None
            };
        if let Some(overridden) = engine.ability_hooks.get_type_modifier_override(
            state,
            attacker_idx,
            defender_idx,
            skill,
            original_type_modifier,
        ) {
            type_modifier_override = Some(overridden);
        }

        // 应对成功状态（本技能执行方为应对成功方）：
        // 查询 SkillEffect 的应对威力修正/固定威力加成/连击次数覆写/无视抵抗。
        let is_counter_success = state.phase_context.counter_success_side == Some(attacker_idx);
        if is_counter_success {
            if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
                // 应对百分比威力修正（如闪燃威力4倍 → +3.0）
                let counter_percent =
                    effect.get_counter_success_power_percent_delta(state, attacker_idx, skill);
                // 应对固定威力加成（如灾厄+120）
                let counter_flat =
                    effect.get_counter_success_fixed_power_bonus(state, attacker_idx, skill);
                // 官方表「应对！X」变体行若已把应对威力预乘进 power（虫击180/原90
                // 等），power 本身已含百分比/固定加成，不能再叠一次；仅跳过威力
                // 通道，无视抵抗/打断/连击等非威力语义仍照常执行。
                if !skill.counter_power_preapplied {
                    counter_power_percent += counter_percent;
                    fixed_power_bonus += counter_flat;
                } else if let Some(d) = capture.as_deref_mut() {
                    d.push_channel("counter_success_preapplied", counter_percent, counter_flat, &skill.name);
                }
                if let Some(d) = capture.as_deref_mut() {
                    if !skill.counter_power_preapplied {
                        d.push_channel("counter_success", counter_percent, counter_flat, &skill.name);
                    }
                }
                // 应对无视抵抗：type_modifier < 1.0 时提升至 1.0（克制倍率不变）
                if effect.counter_success_ignores_resistance() {
                    let current = type_modifier_override.unwrap_or(original_type_modifier);
                    if current < 1.0 {
                        type_modifier_override = Some(1.0);
                    }
                }
            }
        }

        // 透镜实验暗分支：被应对技能变透射（typeModifier 下限 1.0，无视抵抗）。
        // 命中判断：执行方当前精灵的 skill_overrides 中本技能被标记 is_pierce_this_turn
        // （应对成功后由透镜实验暗分支写入），仅提升下限，克制倍率 >1.0 时保持不变。
        if let Some(override_entry) = attacker.skill_overrides.get(&skill.name) {
            if override_entry.is_pierce_this_turn {
                let current = type_modifier_override.unwrap_or(original_type_modifier);
                if current < 1.0 {
                    type_modifier_override = Some(1.0);
                }
            }
        }

        if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
            // 条件固定威力加成
            // 【2026-09-25 修复,DBT-ENGINE-013】原为覆盖赋值(=),会把上方已累加的
            // 应对成功固定加成 / 雨天水系 +75% / 常驻百分比增量全部清零
            // （conditional 默认返回 0.0）——T2′ 数值核验实弹捕获:攻击侧应对
            // 倍率 16 技能实测全 ≈1×（技巧打击 10× 实测 1.10×）。
            // 条件修正语义为**叠加**（对齐 Dart effectivePower 累加口径）。
            let conditional_bonus = effect.fixed_bonus_after_payment(state, attacker_idx, skill, effective_cost);
            fixed_power_bonus += conditional_bonus;
            // 条件百分比威力加成
            power_percent_delta += effect.get_conditional_power_percent_delta(state, attacker_idx, skill);
            if let Some(d) = capture.as_deref_mut() {
                d.push_channel(
                    "skill_conditional",
                    effect.get_conditional_power_percent_delta(state, attacker_idx, skill),
                    conditional_bonus,
                    &skill.name,
                );
            }
            // 动态系别覆写已在上方“有效技能系别”统一计算（SkillEffect 优先 > 特性），
            // 此处不再重复改写，避免把 pierce / 应对无视抵抗 的结果覆盖回去。
            // 条件无视抵抗（条件由 effect 从 state 现查，多线程安全）：
            // 仅当当前克制 < 1.0 时提升至 1.0，克制倍率 > 1.0 保持不变（对齐 Dart 3537-3550）。
            if effect.conditional_ignores_resistance(state, attacker_idx) {
                let current = type_modifier_override.unwrap_or(original_type_modifier);
                if current < 1.0 {
                    type_modifier_override = Some(1.0);
                }
            }
        }

        // 印记威力修正（蓄势/风起/蓄电/攻击印记）：
        // 在特性威力修正之后应用，与印记能耗修正配套。
        let is_first = state.phase_context.current_skill_first_idx == Some(attacker_idx);
        let (mark_power_percent, mark_power_flat) = crate::engine::mark_effect_resolver::MarkEffectResolver::get_skill_power_modifiers(
            state, attacker_idx, skill, is_first,
        );
        power_percent_delta += mark_power_percent;
        fixed_power_bonus += mark_power_flat;
        if let Some(d) = capture.as_deref_mut() {
            d.push_channel("mark", mark_power_percent, mark_power_flat, "mark");
        }

        // 迸发固定威力加成（如天旋地转+30、引雷+20）
        // 条件：phase_context.burst_active_side == attacker_idx（当前技能触发迸发）
        if state.phase_context.burst_active_side == Some(attacker_idx) {
            if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
                let burst_bonus = effect.get_burst_fixed_power_bonus(state, attacker_idx, skill);
                if burst_bonus != 0 {
                    fixed_power_bonus += burst_bonus;
                    if let Some(d) = capture.as_deref_mut() {
                        d.push_channel("burst", 0.0, burst_bonus, &skill.name);
                    }
                }
            }
        }

        // 通道接线（对齐 Dart 伤害链路 4 个 P0 通道）：
        // - trait_power_delta：特性威力百分比修正（getPowerModifier）
        // - incoming_damage_modifier：防御方减伤乘区（getIncomingDamageModifier）
        // - fixed_power_bonus 追加：powerFlatDelta（buff 固定威力）+ skillPowerDelta（skillOverrides 威力变化）
        //   + next_attack_flat_bonus（一次性"下次攻击"固定威力加成）
        // - skill_power_multiplier：基础威力倍率（skillOverrides.power_multiplier）
        //   × next_attack_power_mult（一次性"下次攻击"威力倍率，如持续高温×2）
        // 特性百分比威力通道（观星/冻土/目空/冰雪魂魄等）：2026-10-23 前该
        // 通道只在预估路径被消费，实战伤害链漏接，导致这批特性静默失效。
        // 与下方 trait_power_delta（get_power_modifier）为两个独立乘区。
        let trait_power_percent =
            engine
                .ability_hooks
                .get_power_percent_delta(state, attacker_idx, skill);
        power_percent_delta += trait_power_percent;
        let trait_power_delta =
            engine.ability_hooks.get_power_modifier(state, attacker_idx, skill);
        if let Some(d) = capture.as_deref_mut() {
            // 归因粒度 = 逐特性（ADR-334 §2.2 `source_ref` = 特性名）：用户要能看出
            // 「这 30% 是画间沉铁兽的变形活画（敌方 3 层增益）加的」，而不是一条无来源的
            // 百分比。逐特性查询与聚合同源（CompositeTrait 逐特性求和）；实现缺席
            // （测试桩/自定义 hooks 无 breakdown）⇒ 退回聚合值 + 空来源，不丢归因。
            let percent_items = engine.ability_hooks.get_power_percent_delta_breakdown(
                state,
                attacker_idx,
                skill,
            );
            if percent_items.is_empty() {
                d.push_channel("trait_power_percent", trait_power_percent, 0, "");
            } else {
                for (trait_name, delta) in &percent_items {
                    d.push_channel("trait_power_percent", *delta, 0, trait_name);
                }
            }
            let modifier_items = engine.ability_hooks.get_power_modifier_breakdown(
                state,
                attacker_idx,
                skill,
            );
            if modifier_items.is_empty() {
                d.push_channel("trait_power_modifier", trait_power_delta, 0, "");
            } else {
                for (trait_name, delta) in &modifier_items {
                    d.push_channel("trait_power_modifier", *delta, 0, trait_name);
                }
            }
        }
        // 第三参 = **技能系别**（"water"/"fire"…），供偏振/绝对秩序等按系别判定的
        // 特性查询；此前误传 `skill.category`（"physical"/"magical"），导致
        // `attacker.types.contains(attack_type)` 恒 false —— 绝对秩序全程 -50%、
        // 偏振永不触发（对齐 Dart skill_phase_resolver.dart:1837 `skill.type`）。
        // 注：此处沿用技能原始系别（Dart 同口径）；展翅等动态系别覆写不参与本判定。
        let incoming_damage_modifier = engine.ability_hooks.get_incoming_damage_modifier(
            state,
            defender_idx,
            &skill.r#type,
            DamageSource::MainSkill,
            effective_cost,
        );
        // 防御技能减伤乘区（`incoming_damage_multiplier_this_turn`，官方文本「减伤X%」）：
        // 与特性独立减伤**独立乘算**（对齐 Dart _calculateSkillDamage：
        // `incomingDamageModifier *= defender.incomingDamageMultiplierThisTurn`）。
        // 历史缺陷（DBT-ENGINE-006）：该字段此前只被防御技能效果写入、**无消费方**
        // ⇒ 所有防御技能减伤对伤害零效果；本批接入消费端。
        let incoming_damage_modifier = {
            let defense_skill_modifier = state.sides[defender_idx]
                .current_pet()
                .incoming_damage_multiplier_this_turn
                .unwrap_or(1.0);
            if defense_skill_modifier < 1.0 {
                // 注：本函数持 `&BattleState`（不可变），减伤日志由调用方在
                // &mut 上下文输出（见 execute_skill_for_side 的 [防御技能减伤] 行）。
                incoming_damage_modifier * defense_skill_modifier
            } else {
                incoming_damage_modifier
            }
        };
        let skill_power_mult =
            attacker.skill_power_multiplier(skill) * next_attack_power_mult;
        if let Some(d) = capture.as_deref_mut() {
            // 减伤记为「乘区倍率」：percent_delta = modifier - 1（负数 = 减伤）。
            if incoming_damage_modifier < 1.0 {
                d.push_channel(
                    "damage_reduction",
                    incoming_damage_modifier - 1.0,
                    0,
                    "trait_or_defense_skill",
                );
            }
        }
        // 固定威力合计 = 特性/位置固定加成 + 技能名关联持久加成 + 技能覆写
        // + 一次性加成 + 能力等级「威力」buff（每层 ±10，对齐 Dart `powerFlatDelta(skill)`
        // 的 `_buffPowerFlatDelta` 来源：「稀兽花宝-普通血脉」「化劲」「力量吞噬」等）。
        // 特性固定威力通道（对齐 Dart `getFixedPowerModifier`：向心力/幻蝶/齐鸣/
        // 蒸汽膨胀/异类/光度换算-光系累积 等）——此前引擎从未查询该通道，
        // 覆写这些钩子的特性固定威力加成完全不生效（DBT-ENGINE-008 B 类）。
        let trait_fixed_power = engine
            .ability_hooks
            .get_fixed_power_modifier(state, attacker_idx, skill);
        // 骰子固定威力通道（「游戏的本质」S5 二阶 2 点「技能威力+20」，ADR-303）
        let dice_fixed_power = state.dice_power_flat(attacker_idx);
        let valve = state.phase_context.selected_skill_indices_this_turn[attacker_idx]
            .filter(|&idx| attacker.action_skill_ref(idx).is_some_and(|s| s.id == skill.id))
            .or_else(|| (0..attacker.skill_slot_order.len()).find(|&idx|
                attacker.action_skill_ref(idx).is_some_and(|s| s.id == skill.id)))
            .map_or(0, |idx| attacker.neighbor_bonus(idx, "减压阀", engine.rules().param_i32(819, 10), engine.rules().param_i32(818, 20)));
        let total_fixed_power = fixed_power_bonus + valve
            + attacker.power_flat_delta(skill)
            + attacker.skill_power_delta(skill)
            + attacker.buff_power_flat_delta()
            + trait_fixed_power
            + dice_fixed_power
            + next_attack_flat_bonus;
        // 混合判定入参须含全部既有威力通道：% 侧含 trait_power_delta（ADR-561
        // 第一乘区成员）。漏入参会在「雨+特性威力%」时误走 flat 截尾（复核实证，
        // 较 percent 通道伤害偏高）。
        let (rain_pct, rain_flat) = state.weather.water_power_bonus(
            engine.rules(), skill, total_fixed_power, power_percent_delta + trait_power_delta, skill_power_mult,
        );
        power_percent_delta += rain_pct;
        let total_fixed_power = total_fixed_power + rain_flat;
        if let Some(d) = capture.as_deref_mut() {
            d.push_channel("weather_rain", rain_pct, rain_flat, "");
            // 固定威力细分来源（合计见 inputs.fixedPowerDelta）。
            d.push_channel("adjacent_valve", 0.0, valve, "");
            d.push_channel("buff_flat_power", 0.0, attacker.buff_power_flat_delta(), "");
            d.push_channel("trait_fixed_power", 0.0, trait_fixed_power, "");
            d.push_channel("dice", 0.0, dice_fixed_power, "");
            d.push_channel("skill_flat_power", 0.0, attacker.power_flat_delta(skill) + attacker.skill_power_delta(skill), "");
            d.push_channel("next_attack_flat", 0.0, next_attack_flat_bonus, "");
        }

        // Keep STAB and matchup on the same effective type. Borrow the common path.
        let changed;
        let skill = if effective_type != skill.r#type {
            changed = BattleSkillSpec { r#type: effective_type.clone(), ..skill.clone() };
            &changed
        } else { skill };
        let damage = engine.calculate_skill_damage(
            attacker,
            defender,
            skill,
            attacker_idx,
            defender_idx,
            // 条件被动加成：经 ability_hooks 查询当前精灵特性（对齐 Dart toPetStats）
            &|side_idx: usize, stat: &str| {
                engine
                    .ability_hooks
                    .get_conditional_stat_bonus(state, side_idx, stat)
            },
            power_percent_delta + trait_power_delta,
            counter_power_percent,
            type_modifier_override,
            incoming_damage_modifier,
            total_fixed_power,
            skill_power_mult,
            capture.as_deref_mut(),
        );
        if let Some(d) = capture.as_deref_mut() {
            // ADR-561：常规威力%（含特性百分比 + 特性 get_power_modifier）统一进第一
            // 乘区；第二乘区 = 应对成功百分比。三个子集字段只用于通道归属展示。
            d.inputs.power_percent_delta = power_percent_delta + trait_power_delta;
            d.inputs.trait_power_percent_delta = trait_power_percent;
            d.inputs.trait_power_modifier_delta = trait_power_delta;
            d.inputs.counter_power_percent_delta = counter_power_percent;
        }
        // 减免前伤害（「无畏之心」减免转回复用）：减伤为 100% 时伤害被完全免疫，
        // 反推公式（÷ modifier）在 modifier=0 时不可用，故置位该标记的精灵
        // 额外按「无减伤」重算一次，得到精确的减免前伤害。
        let raw_before_reduction = if state.sides[defender_idx]
            .current_pet()
            .reduction_to_heal_this_turn
            && incoming_damage_modifier < 1.0
        {
            engine.calculate_skill_damage(
                attacker,
                defender,
                skill,
                attacker_idx,
                defender_idx,
                &|side_idx: usize, stat: &str| {
                    engine
                        .ability_hooks
                        .get_conditional_stat_bonus(state, side_idx, stat)
                },
                power_percent_delta + trait_power_delta,
                counter_power_percent,
                type_modifier_override,
                1.0,
                total_fixed_power,
                skill_power_mult,
                // 减免前伤害的重算不覆盖推演：推演只描述**实际结算**那一次。
                None,
            )
        } else {
            damage
        };
        // 返回 damage + 克制倍率 + 减伤倍率 + 最终威力 + 减免前伤害
        // （供反击配置查询 / DamageResult 构造 / rawTotalDamage 反推 / 无畏之心回复量使用）
        let type_modifier = type_modifier_override.unwrap_or_else(|| {
            engine.type_multiplier(&skill.r#type, &defender.spec.types)
        });
        // 最终威力：
        // (basePower + fixedPowerDelta) × (1 + 常规威力%合计) × (1 + 应对成功威力%)，
        // 其中 basePower = skill.power × skillPowerMultiplier（四舍五入）。ADR-561。
        let final_power = (((skill.power as f64 * skill_power_mult).round() as i32
            + total_fixed_power) as f64
            * (1.0 + power_percent_delta + trait_power_delta)
            * (1.0 + counter_power_percent))
            .round() as i32;
        (damage, type_modifier, incoming_damage_modifier, final_power, raw_before_reduction)
    }

    /// ADR-373：被应对技能类别（仅当前出手侧是应对成功方时返回）。
    ///
    /// 数据来源 = 应对检测时已写入的 `countered_skill_specs`（应对侧 → 被应对技能）。
    /// 只供呈现层编排「被应对动作先出 → 30% 应对动作插入」，**不参与判定**。
    /// 被应对方的事件 / 反击事件不填（返回 None）。
    fn countered_skill_category_for(state: &BattleState, side_idx: usize) -> Option<String> {
        if state.phase_context.counter_success_side != Some(side_idx) {
            return None;
        }
        state
            .phase_context
            .countered_skill_specs
            .get(&side_idx)
            .map(|s| s.category.clone())
    }

    /// 判断双方技能是否构成应对关系（对齐 Dart _checkCounterSuccess）。
    ///
    /// 应对关系（均为技能属性 [BattleSkillSpec.counter_type] 标记）：
    /// - 内置规则：防御技能在未显式标记其他应对类型时，自动应对攻击技能
    /// - [CounterType::counter_attack]：应对攻击技能（防御技能可选标记，与内置等价）
    /// - [CounterType::counter_defense]：应对防御技能（状态技能或特殊防御技能如踏雷）
    /// - [CounterType::counter_status]：应对状态技能（攻击技能）
    ///
    /// 返回应对成功方索引，无应对返回 None。双方不可能同时应对成功（剪刀石头布）。
    fn check_counter_success(
        state: &BattleState,
        _engine: &BattleEngine,
        skill_actions: &[Option<usize>; 2],
    ) -> Option<usize> {
        // 协议事实优先（回放路径，ADR-434）：变体施放 = 本次按应对成功结算——
        // 技能对启发式推不出的场景（追打应对→3连击、连续爪击应对翻倍）靠它。
        // 生产恒 None（字段只由回放驱动器/探针设置）。
        if let Some(side) = state.protocol_counter_success_hint {
            return Some(side);
        }
        let skill_a = Self::resolve_skill_at(state, 0, skill_actions[0].unwrap());
        let skill_b = Self::resolve_skill_at(state, 1, skill_actions[1].unwrap());

        // A 应对 B
        if Self::can_counter(&skill_a, &skill_b) {
            return Some(0);
        }
        // B 应对 A
        if Self::can_counter(&skill_b, &skill_a) {
            return Some(1);
        }
        None
    }

    /// 判断 [my_skill] 是否应对 [opp_skill]（对齐 Dart _canCounter）。
    fn can_counter(my_skill: &BattleSkillSpec, opp_skill: &BattleSkillSpec) -> bool {
        // 内置规则：防御技能（未显式标记其他应对类型）自动应对攻击技能
        if my_skill.is_defense()
            && parse_counter_type(&my_skill.counter_type) == CounterType::None
            && opp_skill.is_attack()
        {
            return true;
        }
        // 显式标记：应对攻击技能
        if parse_counter_type(&my_skill.counter_type) == CounterType::DefenseVsAttack
            && opp_skill.is_attack()
        {
            return true;
        }
        // 显式标记：应对防御技能
        if parse_counter_type(&my_skill.counter_type) == CounterType::StatusVsDefense
            && opp_skill.is_defense()
        {
            return true;
        }
        // 显式标记：应对状态技能
        if parse_counter_type(&my_skill.counter_type) == CounterType::AttackVsStatus
            && opp_skill.is_status()
        {
            return true;
        }
        false
    }

    /// 决定技能先后手顺序。
    ///
    /// 优先级：应对成功 → priority → speed → 同速随机。
    fn resolve_skill_order(state: &mut BattleState, engine: &BattleEngine, skill_actions: &[Option<usize>; 2]) -> Vec<usize> {
        let mut candidates = Vec::new();
        for i in 0..2 {
            if skill_actions[i].is_some() {
                candidates.push(i);
            }
        }

        if candidates.is_empty() {
            return candidates;
        }
        if candidates.len() == 1 {
            return candidates;
        }

        // 应对成功方必定先手（对齐 Dart：应对优先于 priority/speed）
        let mut decided_by_speed = false;
        if let Some(counter_side) = state.phase_context.counter_success_side {
            let other = 1 - counter_side;
            if candidates.contains(&counter_side) {
                if candidates.contains(&other) {
                    // 先手由应对决定（decidedBySpeed=false）
                    Self::record_turn_order(state, engine, &[counter_side, other], false);
                    return vec![counter_side, other];
                }
                return vec![counter_side];
            }
        }

        // 有效优先级 = 技能基础priority + 特性先手修正 + 一次性先手加值 + 麻痹-1 + 条件优先度
        // 对齐 Dart _resolveSkillOrder 的 effectivePriority 计算
        let a = candidates[0];
        let b = candidates[1];
        let skill_a = &Self::resolve_skill_at(state, a, skill_actions[a].unwrap());
        let skill_b = &Self::resolve_skill_at(state, b, skill_actions[b].unwrap());

        let priority_of = |side_idx: usize, skill: &BattleSkillSpec| -> i32 {
            let mut p = skill.priority;
            // 特性先手修正（如"相争"特性 +1）
            p += engine.ability_hooks.get_priority_modifier(
                state,
                side_idx,
                Some(skill_actions[side_idx].unwrap() as i32),
            );
            // 一次性先手加值（如"有效预防"应对成功后下次先手+1）
            p += state.sides[side_idx].current_pet().pending_priority_delta;
            // 麻痹状态先手 -1
            if state.sides[side_idx].current_pet().status_effects.iter().any(|s| {
                s.r#type == crate::models::status_effect::StatusType::Paralysis
            }) {
                p -= engine.rules().param_i32(561, 1);
            }
            // 技能级条件优先度（对齐 Dart getConditionalPriorityDelta，
            // 如"扬尘"沙暴天气时本次先手 +1）
            if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
                p += effect.get_conditional_priority_delta(state, side_idx, skill);
            }
            p
        };

        let priority_a = priority_of(a, skill_a);
        let priority_b = priority_of(b, skill_b);

        // P1-2 修复：一次性先手加值（有效预防/预备势）读取后立即消费清零。
        // 此前仅在换人（clear_trait_buffs）时清零 → +1 对后续每回合都永久生效。
        state.sides[a].current_pet_mut().pending_priority_delta = 0;
        state.sides[b].current_pet_mut().pending_priority_delta = 0;

        if priority_a != priority_b {
            let order = if priority_a > priority_b { vec![a, b] } else { vec![b, a] };
            // 先手由 priority 决定（decidedBySpeed=false）
            Self::record_turn_order(state, engine, &order, false);
            return order;
        }

        // 同速时随机决定先后手（对齐 Dart Random().nextBool()）
        let speed_a = engine.effective_speed(state, a);
        let speed_b = engine.effective_speed(state, b);

        let order = if speed_a != speed_b {
            // 先手由 speed 决定（decidedBySpeed=true）
            // 霞光梦境（ADR-202 B3，2026-10-27 用户口径）：**仅改写速度层比较**——
            // 速度慢的一方先出手；应对成功/priority 分支不受影响（DBT-ENGINE-028-⑤）。
            let a_first = if state.weather == Weather::Dreamland {
                speed_a < speed_b
            } else {
                speed_a > speed_b
            };
            Self::record_turn_order(state, engine, &if a_first { vec![a, b] } else { vec![b, a] }, true);
            if a_first { vec![a, b] } else { vec![b, a] }
        } else {
            // 同速随机（2026-10-05 修订 v3）：对局种子驱动（rng_seed 绑定层播种，
            // 实战真实随机；旧 turn+实例ID 哈希局内可推算，CORR-BATTLE-001 修订）。
            // 站点盐 0x5EED_0003（与换人阶段同速判定独立分流）。
            // 同速也计入 decidedBySpeed=true（Dart 口径：客户端速度校准仍成立且更精确）
            let seed = crate::engine::pseudo_random::mix_seed(state, 0x5EED_0003);
            let order = if seed % 2 == 0 { vec![a, b] } else { vec![b, a] };
            Self::record_turn_order(state, engine, &order, true);
            order
        };
        order
    }

    /// 记录本回合先后手判定与速度对决明细（对齐 Dart skill_phase_resolver.dart:578-587
    /// 与 switch_phase_resolver.dart:156-167，审计 P1：字段此前只清零不记录 ⇒
    /// 协议 last_turn_* 恒默认）。
    ///
    /// - `had_priority_decision` = !decided_by_speed（先手由 priority/应对决定为 true）
    /// - 速度对决记录**双方**当前精灵 spec.id 与有效速度（含 buff），供客户端校准
    fn record_turn_order(
        state: &mut BattleState,
        engine: &BattleEngine,
        order: &[usize],
        decided_by_speed: bool,
    ) {
        if order.len() != 2 {
            return;
        }
        state.skill_first_idx_this_turn = Some(order[0]);
        state.had_priority_decision_this_turn = !decided_by_speed;
        state.speed_duel_pet_ids_this_turn = Some(vec![
            state.sides[0].current_pet().spec.id.clone(),
            state.sides[1].current_pet().spec.id.clone(),
        ]);
        state.speed_duel_speeds_this_turn =
            Some(vec![engine.effective_speed(state, 0), engine.effective_speed(state, 1)]);
    }

    /// Gate 0 离线反事实 harness 单点（ADR-553）：直接复用真实结算路径
    /// [`Self::calculate_damage`] 并采集 [`crate::models::damage_derivation::DamageDerivation`]，
    /// 供 Pilot A 的 `leave-one-out` 通道反事实重算。
    ///
    /// 仅离线工具调用；热路径仍走 `calculate_damage(..., None)` 零分配。
    /// 不改公式、不改产品运行时行为；事件时刻动态态重建的保真度由 spike 硬闸判定。
    #[allow(clippy::too_many_arguments)]
    pub fn offline_damage_with_derivation(
        state: &BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        effective_cost: i32,
        next_attack_power_mult: f64,
        next_attack_flat_bonus: i32,
    ) -> (i32, crate::models::damage_derivation::DamageDerivation) {
        let mut derivation = crate::models::damage_derivation::DamageDerivation::default();
        let (damage, _, _, _, _) = Self::calculate_damage(
            state,
            engine,
            attacker_idx,
            defender_idx,
            skill,
            effective_cost,
            next_attack_power_mult,
            next_attack_flat_bonus,
            Some(&mut derivation),
        );
        (damage, derivation)
    }
}

/// 解析技能应对类型字符串（对齐 Dart CounterType.parse）。
///
/// 支持 snake_case 与 camelCase：
/// - 'none' / '' → [CounterType::None]
/// - 'counter_attack' / 'counterAttack' → [CounterType::DefenseVsAttack]
/// - 'counter_defense' / 'counterDefense' → [CounterType::StatusVsDefense]
/// - 'counter_status' / 'counterStatus' → [CounterType::AttackVsStatus]
/// - 其他未知值 → [CounterType::None]（兜底，数据异常不抛错）
fn parse_counter_type(value: &str) -> CounterType {
    match value.trim() {
        "counter_attack" | "counterAttack" => CounterType::DefenseVsAttack,
        "counter_defense" | "counterDefense" => CounterType::StatusVsDefense,
        "counter_status" | "counterStatus" => CounterType::AttackVsStatus,
        _ => CounterType::None,
    }
}

/// 记录疾风连袭动态能耗日志（供技能效果调用）。
pub fn log_swift_dynamic_cost(extra_cost: i32, swift_cost_sum: i32, use_count: i32) {
    // 通过 state.log 由调用方注入；此处仅占位，实际日志在引擎层输出
    let _ = (extra_cost, swift_cost_sum, use_count);
}

/// 记录疾风涡轮翼系技能使用计数日志（供技能效果调用）。
pub fn log_wing_skill_count(side_idx: usize, count: i32) {
    let _ = (side_idx, count);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::trait_aware_hooks::TraitAwareHooks;
    use crate::abilities::trait_registry::TraitRegistry;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    /// ADR-122 P0（CORR-BATTLE-018①）：脱离失效（禁足）一并作废继承队列——
    /// 击鼓传花「自己脱离，下个入场精灵继承自己增益」中继承与脱离绑定，脱离被阻止
    /// 则队列不得残留（防经后续阵亡换入变相「死切送增益」）。
    #[test]
    fn void_switch_out_drops_inherited_queue_on_lock() {
        use crate::models::battle_state::InheritedSwitchInBuff;
        use crate::{BattleEngine, BattleTeamSpec};

        let spec = BattlePetSpec {
            id: "a0".into(),
            name: "被禁足".into(),
            types: vec!["normal".into()],
            level: 50,
            ..Default::default()
        };
        let mut pet0 = PetBattleState::new(spec.clone(), 1, 300, 10, 10);
        pet0.pending_switch_out = true;
        pet0.switch_lock_turns = 2;
        let spec1 = BattlePetSpec {
            id: "a1".into(),
            name: "替补".into(),
            types: vec!["normal".into()],
            level: 50,
            ..Default::default()
        };
        let pet1 = PetBattleState::new(spec1.clone(), 2, 300, 10, 10);
        let side0 = BattleSide::new(
            BattleTeamSpec {
                player_id: "p1".into(),
                player_name: "p1".into(),
                pets: vec![spec, spec1],
                ..Default::default()
            },
            vec![pet0, pet1],
        );
        let es = BattlePetSpec {
            id: "b0".into(),
            name: "靶子".into(),
            types: vec!["normal".into()],
            level: 50,
            ..Default::default()
        };
        let ep = PetBattleState::new(es.clone(), 3, 999, 10, 10);
        let side1 = BattleSide::new(
            BattleTeamSpec {
                player_id: "p2".into(),
                player_name: "p2".into(),
                pets: vec![es],
                ..Default::default()
            },
            vec![ep],
        );
        let mut state = BattleState::new(vec![side0, side1]);
        state.sides[0].inherited_switch_in_buff = Some(InheritedSwitchInBuff {
            heal_ratio: 0.2,
            buff_key: None,
            buff_stacks: 0,
            default_buff_entries: None,
            immune_statuses: Default::default(),
            energy_recovery: 0,
        });
        state.sides[0].inherited_damage_reduction = Some(0.30);

        let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
        SkillPhaseResolver::consume_pending_switch_out(&mut state, &engine, 0);

        assert!(!state.sides[0].current_pet().pending_switch_out, "禁足应清除脱离标记");
        assert_eq!(state.sides[0].current_idx, 0, "禁足时不应换人");
        assert!(
            state.sides[0].inherited_switch_in_buff.is_none()
                && state.sides[0].inherited_damage_reduction.is_none(),
            "脱离失效应作废继承队列（禁足分支）"
        );
    }

    /// 构造单技能连击测试状态。
    ///
    /// - side 0：攻击方，携带 [skill_name]（可指定连击数/威力/特性）
    /// - side 1：防守方，携带 1 个 0 威力技能（避免反伤干扰），可指定特性
    /// - 双方注入实际属性（避免兜底公式），attack/defense 等全 100，保证伤害可算
    fn make_state(
        attacker_trait: Option<&str>,
        defender_trait: Option<&str>,
        skill_name: &str,
        skill_power: i32,
        skill_category: &str,
        max_hits: Option<i32>,
    ) -> BattleState {
        let make_spec = |id: &str, name: &str, trait_name: Option<&str>, skills: Vec<BattleSkillSpec>| {
            BattlePetSpec {
                id: id.to_string(),
                name: name.to_string(),
                types: vec!["normal".to_string()],
                level: 60,
                trait_name: trait_name.map(|s| s.to_string()),
                skills,
                stats: PetStatsSpec {
                    hp: 100,
                    attack: 100,
                    magic_attack: 100,
                    defense: 100,
                    magic_defense: 100,
                    speed: 100,
                },
                ..Default::default()
            }
        };
        let attack_skill = BattleSkillSpec {
            id: "s0".to_string(),
            name: skill_name.to_string(),
            power: skill_power,
            r#type: "normal".to_string(),
            category: skill_category.to_string(),
            priority: 0,
            energy_cost: 2,
            max_hits,
            ..Default::default()
        };
        let dummy_skill = BattleSkillSpec {
            id: "s1".to_string(),
            name: "测试技能".to_string(),
            power: 0,
            r#type: "normal".to_string(),
            category: "status".to_string(),
            priority: 0,
            energy_cost: 0,
            max_hits: None,
            ..Default::default()
        };
        let mut sides = Vec::with_capacity(2);
        for (side_idx, (trait_name, skills)) in [
            (attacker_trait, vec![attack_skill]),
            (defender_trait, vec![dummy_skill]),
        ]
        .into_iter()
        .enumerate()
        {
            let spec = make_spec(
                &format!("pet_{side_idx}"),
                &format!("精灵{side_idx}"),
                trait_name,
                skills,
            );
            let pet = PetBattleState {
                spec,
                instance_id: side_idx as i32,
                max_hp: 100,
                current_hp: 100,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            };
            sides.push(BattleSide {
                pets: vec![pet],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            });
        }
        BattleState {
            sides,
            turn: 1,
            ..Default::default()
        }
    }

    /// 构造引擎：注入 TraitAwareHooks（默认特性注册表）+ 默认技能效果注册表。
    fn make_engine() -> BattleEngine {
        BattleEngine::new(
            Some(Box::new(TraitAwareHooks::new(TraitRegistry::default_registry()))),
            None,
            |_, _| 1.0,
        )
    }

    fn devolved_fixture(name: &str, flagged: bool) -> BattleState {
        use crate::models::battle_pet_spec::DevolutionStage;
        let mut state = make_state(None, None, name, 40, "physical", None);
        let pet = state.sides[0].current_pet_mut();
        pet.spec.skills[0].legendary_exclusive = flagged;
        pet.spec.devolution_chain = Some(vec![DevolutionStage {
            hp: 100, attack: 100, magic_attack: 100, defense: 100,
            magic_defense: 100, speed: 100, ..Default::default()
        }; 3]);
        pet.sync_moe_stacks_from_protocol(2);
        assert_eq!(pet.evolution_stage_index, Some(0));
        state
    }

    fn offers_first_slot(state: &BattleState) -> bool {
        crate::engine::LegalActionGenerator.generate_actions(state, 0).iter()
            .any(|a| matches!(a, BattleAction::UseSkill { skill_index: 0, .. }))
    }

    #[test]
    fn devolved_exclusives_require_full_recovery() {
        for name in ["过山车", "疾风连袭", "恶念交换", "做好事", "吃独食",
                     "月蚀", "荒芜之噬", "圣龙狂斩", "标记专属"] {
            let mut state = devolved_fixture(name, name == "标记专属");
            assert!(!offers_first_slot(&state), "{name}");
            state.sides[0].current_pet_mut().sync_moe_stacks_from_protocol(1);
            assert!(!offers_first_slot(&state), "{name}");
            state.sides[0].current_pet_mut().sync_moe_stacks_from_protocol(0);
            assert!(offers_first_slot(&state), "{name}");
        }
        assert!(offers_first_slot(&devolved_fixture("普通攻击", false)));
    }

    #[test]
    fn devolved_exclusive_rechecks_execution_and_initial_stage() {
        let engine = make_engine();
        let mut state = devolved_fixture("标记专属", true);
        let energy = state.sides[0].current_pet().energy;
        let hp = state.sides[1].current_pet().current_hp;
        use_skill(&mut state, &engine);
        SkillPhaseResolver::execute_skill_for_side(&mut state, &engine, 0, 0);
        assert_eq!(state.sides[0].current_pet().energy, energy);
        assert_eq!(state.sides[1].current_pet().current_hp, hp);
        let pet = state.sides[0].current_pet_mut();
        pet.spec.initial_evolution_index = Some(0);
        assert!(offers_first_slot(&state));
        use_skill(&mut state, &engine);
        assert!(state.sides[1].current_pet().current_hp < hp);
    }

    #[test]
    fn devolved_turbine_does_not_spend_trigger_or_announce_release() {
        let engine = make_engine();
        let mut state = devolved_fixture("疾风涡轮", false);
        let threshold = engine.rules().param_i32(817, 3);
        state.sides[0].current_pet_mut().wing_skill_use_count = threshold;
        SkillPhaseResolver::release_turbine(&mut state, &engine, 0, 0);
        assert_eq!(state.sides[0].current_pet().wing_skill_use_count, threshold);
        assert!(!state.log.iter().any(|s| s.contains("额外释放")));
        state.sides[0].current_pet_mut().sync_moe_stacks_from_protocol(0);
        SkillPhaseResolver::release_turbine(&mut state, &engine, 0, 0);
        assert!(state.log.iter().any(|s| s.contains("额外释放")));
    }

    /// 让 side 0 对 side 1 使用第 0 个技能，返回结算后的 state。
    fn use_skill(state: &mut BattleState, engine: &BattleEngine) {
        let actions = [
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::ResonanceOnly,
        ];
        SkillPhaseResolver::resolve(state, engine, &actions);
    }

    /// ADR-108 P3 复测：愿力冲击应对状态技能成功 → 威力 +150% 真实进伤害
    /// （DBT-ENGINE-013「三全一空」前科的联动复测；官方文本「应对状态：本次威力+150%」）。
    ///
    /// 相对对照法：实验组 counterStatus（构成应对 → +150%）vs 对照组 counter_type=none
    /// （同参数同伤害公式，仅差应对威力段），伤害线性于威力 ⇒ 断言比值 ≈ 2.5。
    #[test]
    fn test_willpower_strike_counter_status_power_bonus_e2e() {
        let run = |counter_status: bool| -> i32 {
            // 攻击技能名 = 愿力冲击（注册表按名 resolve，倍率与威力参数无关）；
            // 威力取 20：①×2.5 后仍远低于 100 血封顶（80 威力基础伤害 ≈90，
            // ×2.5 ≫ 剩余血 → 封顶假象，DBT-ENGINE-013 测量偏差的同款坑）；
            // ②本系 1.25 下 20×1.25=25、50×1.25=62.5→62(UE4) 均避开「精确 .5 向下」
            // 边界，保比值断言不被取整噪声污染（2026-10-25 公式 v2：旧威力 10 的
            // 10×1.25=12.5 恰为 .5，UE4 取 12 后 27/10=2.700 漂移超标）；
            // 防守方 dummy 技能 = 状态技能（make_state 内建「测试技能」status）。
            let mut state = make_state(None, None, "愿力冲击", 20, "physical", None);
            if counter_status {
                state.sides[0].current_pet_mut().spec.skills[0].counter_type =
                    "counterStatus".to_string();
            }
            let engine = make_engine();
            let actions = [
                BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
                BattleAction::UseSkill { skill_index: 0, use_resonance: false, skill_choice: None },
            ];
            SkillPhaseResolver::resolve(&mut state, &engine, &actions);
            100 - state.sides[1].current_pet().current_hp
        };
        let countered = run(true);
        let plain = run(false);
        assert!(plain > 0, "对照组应有基础伤害，实际 {plain}");
        let ratio = countered as f64 / plain as f64;
        assert!(
            (ratio - 2.5).abs() < 0.05,
            "应对成功伤害/普通伤害应 ≈ 2.5（+150%），实际 {countered}/{plain} = {ratio:.3}"
        );
    }

    /// 读取某精灵物攻 buff 层数（BuffKey::Typed Attack）。
    fn attack_stage(state: &BattleState, side: usize) -> i32 {
        use crate::models::buff::{BuffKey, BuffType};
        let pet = &state.sides[side].current_pet();
        pet.buffs
            .get(&BuffKey::Typed {
                buff_type: BuffType::Attack,
                halved: false,
                source: None,
                from_trait: false,
            })
            .map(|e| e.stacks)
            .unwrap_or(0)
    }

    /// 7D-4（2026-09-10）：非攻击技能（status/defense）发射 SkillUsed 结构化事件
    /// （对齐 Dart _applyNonAttackSkillEffects L3984-3998：战报渲染非伤害技能行，
    /// web battleEventView skill_used 分支消费）；攻击技能不发射（伤害行由 Damage
    /// 事件承载，双发会重复）。
    #[test]
    fn test_skill_used_event_emitted_for_non_attack_skill() {
        // 状态技能路径：应产生一条形状齐全的 SkillUsed。
        let mut state = make_state(None, None, "聚能", 0, "status", None);
        let engine = make_engine();
        use_skill(&mut state, &engine);
        let mut found = None;
        for e in &state.events {
            if let BattleEvent::SkillUsed {
                player_id,
                pet_id,
                skill_id,
                skill_name,
                category,
                is_counter_success,
                ..
            } = e
            {
                found = Some((
                    player_id.clone(),
                    pet_id.clone(),
                    skill_id.clone(),
                    skill_name.clone(),
                    category.clone(),
                    *is_counter_success,
                ));
            }
        }
        assert!(found.is_some(), "状态技能应发射 SkillUsed 事件");
        let (player_id, pet_id, skill_id, skill_name, category, is_counter_success) =
            found.unwrap();
        assert_eq!(pet_id, "pet_0", "pet_id 应为使用方在场精灵");
        assert_eq!(skill_id, "s0");
        assert_eq!(skill_name, "聚能");
        assert_eq!(category, "status", "状态技能 category=status");
        assert_eq!(player_id, state.sides[0].player_id(), "player_id 应为使用方");
        assert!(!is_counter_success, "status vs status 无应对成功");

        // 攻击技能路径：不发射 SkillUsed（只有 Damage）。
        let mut state2 = make_state(None, None, "冲撞", 10, "physical", None);
        let engine2 = make_engine();
        use_skill(&mut state2, &engine2);
        assert!(
            !state2
                .events
                .iter()
                .any(|e| matches!(e, BattleEvent::SkillUsed { .. })),
            "攻击技能不应发射 SkillUsed（Damage 承载）"
        );
        assert!(
            state2.events.iter().any(|e| matches!(e, BattleEvent::Damage { .. })),
            "攻击技能应产生 Damage 事件"
        );
    }

    /// skill_overrides.hit_count_delta 连击聚合消费点回归（趁火打劫/叠势/乘胜追击/
    /// 孢子爆散家族）：预置 overrides.hit_count_delta = +2 后，1 连击技能实际打 3 段。
    #[test]
    fn test_skill_override_hit_count_delta_consumed_in_combo_aggregation() {
        // 基线：无 overrides 时 1 连击单段伤害
        let base = {
            let mut state = make_state(None, None, "趁火打劫", 10, "physical", Some(1));
            let engine = make_engine();
            use_skill(&mut state, &engine);
            100 - state.sides[1].current_pet().current_hp
        };
        assert!(base > 0, "基线应出伤");

        // 预置永久连击 +2 → 1 + 2 = 3 段
        let mut state = make_state(None, None, "趁火打劫", 10, "physical", Some(1));
        state.sides[0]
            .current_pet_mut()
            .skill_overrides
            .entry("趁火打劫".to_string())
            .or_insert_with(crate::models::skill_override::SkillOverride::new)
            .hit_count_delta = 2;
        let engine = make_engine();
        use_skill(&mut state, &engine);
        assert!(
            state.sides[1].current_pet().current_hp > 0,
            "3 段威力 10 不应击倒防守方（避免阵亡换人干扰断言）"
        );
        let boosted = 100 - state.sides[1].current_pet().current_hp;
        assert_eq!(
            boosted, base * 3,
            "overrides.hit_count_delta=+2 应使 1 连击技能实际打 3 段（base={base}）"
        );
    }

    /// P0-1 回归：引擎此前从不调用 on_after_skill_damage，「氧循环」等命中后特性静默失效。
    /// 攻击方带「氧循环」使用草系攻击技能 → 结算后应回复 maxHp×10%（50 → 60）。
    #[test]
    fn test_oxygen_cycle_heals_after_grass_skill() {
        let mut state = make_state(Some("氧循环"), None, "草系攻击", 30, "physical", None);
        // 攻击技能属性改为草系（氧循环按 skill.type == 'grass' 触发）
        state.sides[0].current_pet_mut().spec.skills[0].r#type = "grass".to_string();
        // 压低攻击方血量，便于断言回复量
        state.sides[0].current_pet_mut().current_hp = 50;
        let engine = make_engine();
        use_skill(&mut state, &engine);
        let hp = state.sides[0].current_pet().current_hp;
        assert_eq!(
            hp, 60,
            "氧循环应在草系技能结算后回复 10% 生命（50 → 60），实际 {hp}"
        );
    }

    /// P0-1（1f）回归：引擎此前从不调用 get_opponent_life_loss_extra_on_faint。
    /// 攻击方带「付给恶魔的赎价」主技能击杀防守方 → 防守方应额外损失 1 生命格
    /// （lives 4 → 4-2=2；若钩子断链则只扣 1 → 3）。
    #[test]
    fn test_fu_gei_e_mo_de_shu_jia_extra_lives_loss_on_kill() {
        let mut state = make_state(Some("付给恶魔的赎价"), None, "重击", 200, "physical", None);
        // 压低防守方血量保证一击致死（单宠阵容 → 阵亡后无可替换即判负）
        state.sides[1].current_pet_mut().current_hp = 10;
        let engine = make_engine();
        use_skill(&mut state, &engine);
        assert_eq!(state.sides[1].lives, 2, "击杀方特性应追加 1 命格损失（4→2）");
        assert_eq!(state.winner, Some(0));
    }

    /// P0-1（1e）回归：引擎此前从不调用 with_status_callback / on_opponent_status_applied。
    #[test]
    fn versioned_quote_and_execution_use_the_same_discount() {
        for (name, slot) in [("超声波", 578), ("龙守望", 650)] {
            let mut state = make_state(None, None, name, 0, "status", None);
            state.sides[0].current_pet_mut().spec.skills[0].energy_cost = 9;
            let (mut ints, rates) = crate::parameters::tests::inputs();
            ints[slot].1 = 3;
            let p = crate::parameters::Parameters::load(crate::parameters::SCHEMA, &ints, &rates).unwrap();
            let rules = crate::balance::sample("fee", 3, "", 0.0, 0).with_parameters(p).unwrap();
            let engine = make_engine().with_rules(std::sync::Arc::new(rules));
            engine.bind_state_parameters(&mut state);
            let before = state.sides[0].current_pet().energy;
            let quote = SkillPhaseResolver::preview_variant_cost(&state, &engine, 0, 0, false);
            assert_eq!(quote, 6);
            assert_eq!(SkillPhaseResolver::preview_variant_cost(&state, &engine, 0, 0, true), 9);
            assert_eq!(state.sides[0].current_pet().energy, before);
            state.phase_context.current_skill_choice = Some("light".into());
            let skill = state.sides[0].current_pet().spec.skills[0].clone();
            assert_eq!(SkillPhaseResolver::compute_effective_energy_cost(
                &mut state, &engine, 0, 1, &skill, 0, false), quote);
        }
    }

    #[test]
    fn versioned_reduction_is_stable_before_and_after_status_refresh() {
        use crate::engine::effect_context::{EffectContext, EngineContext};
        let (ints, mut rates) = crate::parameters::tests::inputs();
        rates[10].1 = 0.32;
        rates[11].1 = 0.07;
        let p = crate::parameters::Parameters::load(crate::parameters::SCHEMA, &ints, &rates).unwrap();
        let rules = crate::balance::sample("reduce", 3, "", 0.0, 0).with_parameters(p).unwrap();
        let engine = make_engine().with_rules(std::sync::Arc::new(rules));
        let effect = engine.skill_effect_registry.resolve("不可接触").unwrap();
        let mut state = make_state(None, None, "不可接触", 0, "status", None);
        state.sides[1].current_pet_mut().add_status(crate::models::status_effect::StatusType::Poison, 2);
        let skill = state.sides[0].current_pet().spec.skills[0].clone();
        let mut ctx = EngineContext::new_status(&mut state, 0).with_rules(engine.rules());
        effect.apply_status_effect(&mut ctx, 0, &skill);
        assert_eq!(ctx.get_damage_multiplier(0), Some(0.68));
        effect.refresh_after_status_skill_used(&mut ctx, 0, 1, &skill, false);
        assert_eq!(ctx.get_damage_multiplier(0), Some(0.68));
        effect.refresh_after_status_skill_used(&mut ctx, 0, 1, &skill, true);
        assert_eq!(ctx.get_damage_multiplier(0), Some(0.54));
    }

    #[test]
    fn du_ya_versioned_poison_is_exclusive_and_respects_source() {
        use crate::models::buff::{BuffKey, BuffType};
        use crate::models::status_effect::StatusType;
        use crate::parameters::{Parameters, SCHEMA, tests::inputs};

        for (mode, first, second) in [(0, 4, 4), (1, 4, 4), (1, 3, 5)] {
            let (mut ints, rates) = inputs();
            for (key, value) in [
                ("poison_fang.mode", mode),
                ("poison_fang.first_stages", first),
                ("poison_fang.second_stages", second),
                ("du_ya_trait.extra_stacks", 2),
            ] {
                ints.iter_mut().find(|row| row.0 == key).unwrap().1 = value;
            }
            let params = Parameters::load(SCHEMA, &ints, &rates).unwrap();
            let rules = crate::balance::sample("fang", 3, "", 0.0, 0)
                .with_parameters(params).unwrap();
            let engine = make_engine().with_rules(std::sync::Arc::new(rules));
            let new_state = || {
                let mut state = make_state(Some("毒牙"), None, "随便", 0, "status", None);
                engine.bind_state_parameters(&mut state);
                state
            };
            let observe = |state: &BattleState| {
                let target = state.sides[1].current_pet();
                let stages = |buff_type| {
                    let key = BuffKey::Typed { buff_type, halved: false, source: None, from_trait: false };
                    target.buffs.get(&key).map_or(0, |entry| entry.stacks)
                };
                (target.status_stacks(StatusType::Poison), stages(BuffType::Attack), stages(BuffType::Speed))
            };
            let mut state = new_state();
            for n in 1..=2 {
                engine.ability_hooks.with_status_callback(&mut state, 0, &mut |s| {
                    s.sides[1].current_pet_mut().add_status(StatusType::Poison, 5);
                });
                let poison = if mode == 0 { 7 } else { 5 };
                assert_eq!(observe(&state), (n * poison, -n * mode * first, -n * mode * second));
                assert_eq!(state.sides[0].current_pet().inflicted_stat_drops, 2 * n * mode);
            }

            for (source, status, stacks, fainted, expected) in [
                (1, StatusType::Poison, 5, false, 5),
                (0, StatusType::Burn, 5, false, 0),
                (0, StatusType::Poison, 0, false, 0),
                (0, StatusType::Poison, 5, true, 5),
            ] {
                let mut state = new_state();
                engine.ability_hooks.with_status_callback(&mut state, source, &mut |s| {
                    let target = s.sides[1].current_pet_mut();
                    if stacks > 0 {
                        target.add_status(status, stacks);
                    }
                    if fainted {
                        target.current_hp = 0;
                        target.fainted = true;
                    }
                });
                assert_eq!(observe(&state), (expected, 0, 0));
                assert_eq!(state.sides[0].current_pet().inflicted_stat_drops, 0);
            }
        }
    }

    /// side0 精灵带「毒牙」：其对手（side1）被挂 5 层中毒后，毒牙应追加 2 层（共 7）。
    #[test]
    fn test_du_ya_extra_poison_on_opponent_status_applied() {
        let mut state = make_state(Some("毒牙"), None, "随便", 0, "status", None);
        let engine = make_engine();
        // 模拟引擎状态技能效果段：给 side1（毒牙持有方的对手）挂 5 层中毒
        //（施法方 = side0 毒牙持有方，来源闸 ADR-108 P0-1）
        engine
            .ability_hooks
            .with_status_callback(&mut state, 0, &mut |s| {
                s.sides[1].current_pet_mut().add_status(
                    crate::models::status_effect::StatusType::Poison,
                    5,
                );
            });
        // 断言 side1 中毒总层数 = 5（施加）+ 2（毒牙追加）
        let poison_stacks = state.sides[1]
            .current_pet()
            .status_effects
            .iter()
            .find(|e| e.r#type == crate::models::status_effect::StatusType::Poison)
            .map(|e| e.stacks)
            .unwrap_or(0);
        assert_eq!(
            poison_stacks, 7,
            "毒牙应在对手被挂毒后追加 2 层（5+2=7），实际 {poison_stacks}"
        );
    }

    /// P0-1（1e-②）回归：引擎此前从不调用 with_stat_buff_callback / on_stat_buff_gained。
    /// side0 精灵带「营养液泡」：自身获得 +1 物攻增益 → 应放大为 1+2=3 层。
    #[test]
    fn test_ying_yang_ye_pao_amplify_own_stat_buff() {
        let mut state = make_state(Some("营养液泡"), None, "随便", 0, "status", None);
        let engine = make_engine();
        // 模拟引擎效果段：给 side0（营养液泡持有方）施加 +1 物攻增益
        engine.ability_hooks.with_stat_buff_callback(&mut state, &mut |s| {
            use crate::models::buff::{BuffEntry, BuffKey, BuffPolarity, BuffType};
            let key = BuffKey::Typed {
                buff_type: BuffType::Attack,
                halved: false,
                source: None,
                from_trait: false,
            };
            s.sides[0].current_pet_mut().buffs.insert(
                key,
                BuffEntry {
                    stacks: 1,
                    polarity: BuffPolarity::Positive,
                    parasite_source: None,
                    duration: None,
                },
            );
        });
        assert_eq!(
            attack_stage(&state, 0),
            3,
            "营养液泡应在自身获得增益时放大 +2（1+2=3）"
        );
    }

    /// P1-2 回归：一次性先手加值（有效预防/预备势 +1）在本次先手判定后应被消费清零，
    /// 不得对后续回合永久生效（此前仅换人时才清）。
    #[test]
    fn test_pending_priority_delta_consumed_after_order() {
        let mut state = make_state(None, None, "先手技能", 10, "physical", None);
        // 给双方设置一次性 +1 先手加值
        state.sides[0].current_pet_mut().pending_priority_delta = 1;
        state.sides[1].current_pet_mut().pending_priority_delta = 1;
        let engine = make_engine();
        let _order = SkillPhaseResolver::resolve_skill_order(&mut state, &engine, &[Some(0), Some(0)]);
        assert_eq!(
            state.sides[0].current_pet().pending_priority_delta,
            0,
            "先手判定后 +1 应被消费清零（P1-2）"
        );
        assert_eq!(
            state.sides[1].current_pet().pending_priority_delta,
            0,
            "先手判定后 +1 应被消费清零（P1-2）"
        );
    }

    /// 霞光梦境慢速先手（ADR-202 B3，2026-10-27 用户口径 DBT-ENGINE-028-⑤）：
    /// 仅速度层反转让慢者先出手；应对/priority 分支不受天气影响。
    #[test]
    fn test_dreamland_slow_first_inverts_speed_only() {
        let mut state = make_state(None, None, "普攻", 40, "physical", None);
        state.sides[0].current_pet_mut().spec.stats.speed = 200;
        state.sides[1].current_pet_mut().spec.stats.speed = 100;
        let engine = make_engine();

        // 常规天气：速度层快者先手。
        let order = SkillPhaseResolver::resolve_skill_order(&mut state, &engine, &[Some(0), Some(0)]);
        assert_eq!(order, vec![0, 1], "常规：快者(200)先手");

        // 霞光梦境：速度层反转，慢者先手。
        state.weather = crate::models::battle_state::Weather::Dreamland;
        let order = SkillPhaseResolver::resolve_skill_order(&mut state, &engine, &[Some(0), Some(0)]);
        assert_eq!(order, vec![1, 0], "霞光梦境：慢者(100)先手");
    }

    /// 霞光梦境不改写 priority 分支：先手度更高的一方即使更慢也先出手
    /// （「先手+1等等先手度不受速度影响，所以也不会受到天气影响」——用户口径）。
    #[test]
    fn test_dreamland_does_not_override_priority() {
        let mut state = make_state(None, None, "普攻", 0, "physical", None);
        state.sides[0].current_pet_mut().spec.stats.speed = 200;
        state.sides[1].current_pet_mut().spec.stats.speed = 100;
        // side1 技能先手 +3（>0），天气为霞光梦境。
        state.sides[1].current_pet_mut().spec.skills[0].priority = 3;
        state.weather = crate::models::battle_state::Weather::Dreamland;
        let engine = make_engine();
        let order = SkillPhaseResolver::resolve_skill_order(&mut state, &engine, &[Some(0), Some(0)]);
        assert_eq!(order, vec![1, 0], "priority 分支优先于霞光梦境速度层：先手度高者(且更慢)先手");
    }

    /// P1-10 F7 回归：轮班·暗「额外传动」在技能结算末被消费。
    /// 预置 side0 额外传动 1 次（号位 0）→ 技能执行后槽位顺序应重排为 [1,0,2,3]
    ///（此前引擎无 F7 消费点，extra 字段写后永不生效）。
    #[test]
    fn test_f7_extra_transmission_consumed_after_skill() {
        let mut state = make_state(None, None, "重击", 30, "physical", None);
        {
            let pet = state.sides[0].current_pet_mut();
            // 扩充到 4 技能便于观察重排
            let base = pet.spec.skills[0].clone();
            let extra_skills: Vec<_> = (1..4)
                .map(|i| crate::models::battle_skill_spec::BattleSkillSpec {
                    id: format!("s{i}"),
                    name: format!("技{i}"),
                    power: 0,
                    category: "status".to_string(),
                    ..base.clone()
                })
                .collect();
            pet.spec.skills.extend(extra_skills);
            pet.skill_slot_order = vec![0, 1, 2, 3];
            pet.extra_transmission_this_turn = 1;
            pet.extra_transmission_position = 0;
        }
        let engine = make_engine();
        use_skill(&mut state, &engine);
        let pet = state.sides[0].current_pet();
        assert_eq!(
            pet.skill_slot_order,
            vec![1, 0, 2, 3],
            "额外传动应在技能结算后被消费（F7），实际 {:?}",
            pet.skill_slot_order
        );
        assert_eq!(pet.extra_transmission_this_turn, 0, "额外传动应一次性复位");
    }

    #[test]
    fn test_multi_hit_merged_single_settlement() {
        // P0-1（对齐 Dart 冻结基准 2026-08-07）：连击合并为一次结算。
        // singleDamage 计算一次 → mainDamage = single × 3 → 一次性 takeDamage。
        // 3 连击技能（stats 100 vs 100，威力 10 → 单段 ~9）：
        // 总伤害 = 单段 × 3，日志只有 1 条"造成 X 伤害"（无分段日志）。
        let mut state = make_state(None, None, "三连击", 10, "physical", Some(3));
        let engine = make_engine();
        use_skill(&mut state, &engine);
        let defender = &state.sides[1].current_pet();
        // 3 段各 ~9 伤害 → HP 应在 70~90 之间（若只算 1 段则 HP≈91）
        assert!(defender.current_hp < 90, "连击应按段数放大总伤害");
        assert!(defender.current_hp > 60, "连击 3 段总伤害不应超过 40");
        // 主伤害一次性结算：只有 1 条合并伤害日志，不应出现分段日志
        let merged_logs = state.log.iter().filter(|l| l.contains("造成") && l.contains("伤害")).count();
        assert_eq!(merged_logs, 1, "主伤害应合并为 1 条日志，实际 {merged_logs} 条");
        let segment_logs = state.log.iter().filter(|l| l.contains("段造成")).count();
        assert_eq!(segment_logs, 0, "不应存在分段伤害日志（连击合并结算）");
        // 连击展开日志应记录"3 段：single × 3 = total"
        let combo_log = state
            .log
            .iter()
            .filter(|l| l.contains("连击 3 段"))
            .count();
        assert_eq!(combo_log, 1, "应有一条连击展开日志");
    }

    #[test]
    fn test_shi_tong_per_hit_double_attack_buff() {
        // 防守方携带嗜痛技能：每受到 1 次伤害，双攻+40%（物攻/魔攻各 +4 层）
        let mut state = make_state(None, None, "单次攻击", 40, "physical", Some(1));
        // 给防守方加嗜痛技能 + 激活标记
        let shi_tong = BattleSkillSpec {
            id: "st".to_string(),
            name: "嗜痛".to_string(),
            power: 0,
            r#type: "normal".to_string(),
            category: "defense".to_string(),
            priority: 0,
            energy_cost: 2,
            max_hits: None,
            ..Default::default()
        };
        state.sides[1].pets[0].spec.skills.push(shi_tong);
        let engine = make_engine();
        // 先释放嗜痛（激活标记 + 减伤 80%）
        let actions = [
            BattleAction::ResonanceOnly,
            BattleAction::UseSkill {
                skill_index: 1,
                use_resonance: false,
                skill_choice: None,
            },
        ];
        SkillPhaseResolver::resolve(&mut state, &engine, &actions);
        // 标记已激活
        assert!(
            state.sides[1].current_pet().active_skill_marks.contains("嗜痛"),
            "嗜痛标记应激活"
        );
        // 攻击方打防守方 1 次 → 防守方受到伤害 → 双攻+40%
        use_skill(&mut state, &engine);
        assert_eq!(attack_stage(&state, 1), 4, "受到 1 次伤害后物攻+4 层");
    }

    #[test]
    fn ci_fu_polarization_uses_current_skill_types_before_rounding() {
        use crate::models::buff::{BuffEntry, BuffKey, NegativeBuffType};

        let damage = |ability, original: &str, replacement: Option<&str>, lowered: bool| {
            let mut state = make_state(ability, Some("刺肤"), "脉冲光线", 10, "magical", None);
            state.sides[1].current_pet_mut().spec.stats.attack = 223;
            let pet = state.sides[0].current_pet_mut();
            pet.spec.stats.defense = 208;
            pet.spec.skills[0].r#type = "light".into();
            pet.spec.skills.push(BattleSkillSpec {
                name: "镜像反射".into(),
                r#type: original.into(),
                ..Default::default()
            });
            if let Some(element) = replacement {
                pet.permanent_skill_name_replacements.insert(
                    "镜像反射".into(),
                    BattleSkillSpec {
                        name: "复制结果".into(),
                        r#type: element.into(),
                        ..Default::default()
                    },
                );
            }
            if lowered {
                pet.buffs.insert(
                    BuffKey::Negative {
                        negative_type: NegativeBuffType::DefenseDown,
                        per_stack_value: 10,
                        only_attack: false,
                    },
                    BuffEntry::negative(12),
                );
            }
            use_skill(&mut state, &make_engine());
            100 - state.sides[0].current_pet().current_hp
        };

        let polarized = Some("偏振");
        assert_eq!(damage(None, "normal", None, false), 48);
        assert_eq!(damage(polarized, "light", None, false), 48);
        assert_eq!(damage(polarized, "normal", Some("light"), false), 48);
        assert_eq!(damage(polarized, "normal", None, false), 29);
        assert_eq!(damage(polarized, "light", Some("normal"), false), 29);
        assert_eq!(damage(polarized, "light", Some("normal"), true), 63);
    }

    #[test]
    fn lock_still_applies_to_zero_power_and_status_releases() {
        for (name, category) in [("零威力", "physical"), ("引燃", "status")] {
            let mut state = make_state(None, Some("上锁"), name, 0, category, None);
            state.sides[1].current_pet_mut().current_hp = 1;
            use_skill(&mut state, &make_engine());
            assert_eq!(state.sides[0].current_pet().skill_cooldowns.get(name), Some(&1));
        }
    }

    #[test]
    fn lock_checks_survival_after_the_direct_hit() {
        for (hp, hits, expected) in [(100, 1, 1), (1, 1, 0), (15, 2, 0)] {
            let mut state = make_state(None, Some("上锁"), "测试攻击", 10, "physical", Some(hits));
            state.sides[1].current_pet_mut().current_hp = hp;
            use_skill(&mut state, &make_engine());
            let actor = state.sides[0].current_pet();
            assert_eq!(actor.skill_cooldowns.get("测试攻击").copied().unwrap_or(0), expected,
                "hp={hp}, hits={hits}");
        }
    }

    #[test]
    fn test_ci_fu_counter_attack_per_hit() {
        // 防守方持刺肤：每受到 1 次攻击（含每段连击），对攻击方造成 50 威力无属性物理伤害
        let mut state = make_state(None, Some("刺肤"), "二连击", 10, "physical", Some(2));
        let engine = make_engine();
        use_skill(&mut state, &engine);
        // 攻击方被 2 段反击各打一次 → HP 明显下降
        let attacker = &state.sides[0].current_pet();
        assert!(attacker.current_hp < 100, "攻击方应被刺肤反击");
        // 反击用实时属性（攻击方防御 100，反击威力 50 → 反击伤害明显 > 0）
        assert!(attacker.current_hp < 80, "两段反击应造成显著伤害");
    }

    #[test]
    fn test_tan_de_wu_yan_life_steal_overflow() {
        // 攻击方持贪得无厌：入场 50% 吸血 + 过量回复转化物攻
        let mut state = make_state(Some("贪得无厌"), None, "单次攻击", 40, "physical", Some(1));
        let engine = make_engine();
        // 触发入场（on_switch_in 写入吸血标记）
        engine.ability_hooks.on_switch_in(&mut state, 0, 0, crate::abilities::EntryType::Initial);
        assert_eq!(state.sides[0].current_pet().life_steal_rate(), 0.5, "入场后 50% 吸血");
        // 攻击方满血攻击，吸血溢出 → 每 5% maxHp 溢出转化 10% 物攻
        use_skill(&mut state, &engine);
        let pet = &state.sides[0].current_pet();
        // 吸血回复会溢出（满血）：至少 1 步转化
        let bonus = pet.trait_buffs.get("贪得无厌_attack_bonus").copied().unwrap_or(0);
        assert!(bonus >= 10, "溢出回复应转化为物攻加成，实际 bonus={bonus}");
    }

    // ──────────────────────────────────────────────
    // P0-6：0 威力动态技能经 fixedPowerDelta 通道出伤 + 最低伤害钳制移除
    // ──────────────────────────────────────────────

    /// P0-6 回归：0 威力攻击技能 + 固定威力加成（next_attack_flat_bonus 通道，
    /// 如"伺机而动"+70 / 钢钻位置加成同类管线）应正常出伤。
    /// 旧实现 `skill.power <= 0` 早退导致此类技能恒 0 伤害。
    #[test]
    fn test_zero_power_skill_with_fixed_bonus_deals_damage() {
        let mut state = make_state(None, None, "零威力攻击", 0, "physical", None);
        // 注入一次性固定威力加成 +90（走 fixed_power_delta 通道）
        state.sides[0].current_pet_mut().next_attack_power_flat_bonus = Some(90);
        let engine = make_engine();
        use_skill(&mut state, &engine);
        let defender = &state.sides[1].current_pet();
        assert!(
            defender.current_hp < 100,
            "0 威力 + 90 固定威力加成应造成伤害（等价威力 90 技能），实际 HP={}",
            defender.current_hp
        );
        // 加成应被一次性消费（读取后清零）
        assert!(
            state.sides[0].current_pet().next_attack_power_flat_bonus.is_none(),
            "0 威力攻击技能同样消费下次攻击加成（对齐 Dart _resolveSkill）"
        );
    }

    /// P0-6 回归：0 威力攻击技能、无任何固定威力加成 → 伤害为 0，
    /// 不扣 HP、不产生伤害日志（对齐 Dart mainDamage=0 跳过 takeDamage）。
    #[test]
    fn test_zero_power_skill_without_bonus_deals_zero() {
        let mut state = make_state(None, None, "零威力攻击", 0, "physical", None);
        let engine = make_engine();
        use_skill(&mut state, &engine);
        assert_eq!(
            state.sides[1].current_pet().current_hp,
            100,
            "0 威力无加成不应造成伤害"
        );
        let damage_logs = state
            .log
            .iter()
            .filter(|l| l.contains("造成") && l.contains("伤害"))
            .count();
        assert_eq!(damage_logs, 0, "不应有伤害日志");
    }

    /// P1-#2 回归（与 P0-6 同行纠缠修复）：正威力技能打超高防御 → 伤害为 0
    /// （不做 `.max(1)` 最低钳制，对齐 Dart battle_engine.dart:764）。
    #[test]
    fn test_no_min_damage_clamp_on_tough_defender() {
        let mut state = make_state(None, None, "弱攻击", 10, "physical", None);
        // 防守方物防拉满（100 vs 100000 → damage-core 公式结果 < 1 → floor 0）
        state.sides[1].pets[0].spec.stats.defense = 100000;
        let engine = make_engine();
        use_skill(&mut state, &engine);
        assert_eq!(
            state.sides[1].current_pet().current_hp,
            100,
            "超高防御下伤害应为 0（旧实现 .max(1) 会强制 1 点）"
        );
    }

    // ──────────────────────────────────────────────
    // 「刚上场的精灵无法被换下场」规则 + 风隐双方脱离（2026-08-23）
    // ──────────────────────────────────────────────

    /// 构造双方各 2 只精灵（1 在场 + 1 存活替补）的测试状态。
    ///
    /// - side 0 在场精灵携带 [side0_skill]、side 1 携带 [side1_skill]（状态技能）
    /// - [side0_entry_turn] / [side1_entry_turn] 指定各自在场精灵的入场回合，
    ///   用于构造「刚上场」（== turn）与「非刚上场」（< turn）场景
    fn make_state_with_bench(
        side0_skill: &str,
        side1_skill: &str,
        turn: i32,
        side0_entry_turn: i32,
        side1_entry_turn: i32,
    ) -> BattleState {
        let make_pet = |id: &str, name: &str, skill_name: &str, entry_turn: i32| {
            let spec = BattlePetSpec {
                id: id.to_string(),
                name: name.to_string(),
                types: vec!["normal".to_string()],
                level: 60,
                trait_name: None,
                skills: vec![BattleSkillSpec {
                    id: format!("{}_skill", id),
                    name: skill_name.to_string(),
                    power: 0,
                    r#type: "normal".to_string(),
                    category: "status".to_string(),
                    // 风隐真实数据 priority = -1（先手-1）
                    priority: if skill_name == "风隐" { -1 } else { 0 },
                    energy_cost: 2,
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
            PetBattleState {
                spec,
                instance_id: 0,
                max_hp: 100,
                current_hp: 100,
                energy: 10,
                energy_cap: 10,
                burst_entry_turn: entry_turn,
                ..Default::default()
            }
        };

        let mut sides = Vec::with_capacity(2);
        for side_idx in 0..2 {
            let entry_turn = if side_idx == 0 { side0_entry_turn } else { side1_entry_turn };
            let skill_name = if side_idx == 0 { side0_skill } else { side1_skill };
            let active = make_pet(
                &format!("p{}_a", side_idx),
                &format!("精灵{}_A", side_idx),
                skill_name,
                entry_turn,
            );
            let bench = make_pet(
                &format!("p{}_b", side_idx),
                &format!("精灵{}_B", side_idx),
                "聚能",
                0,
            );
            sides.push(BattleSide {
                pets: vec![active, bench],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            });
        }
        BattleState {
            sides,
            turn,
            natural_round: turn,
            ..Default::default()
        }
    }

    /// 让 side 0 使用第 0 个技能（风隐），side 1 无行动，返回结算后的 state。
    fn use_feng_yin(state: &mut BattleState, engine: &BattleEngine) {
        let actions = [
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::ResonanceOnly,
        ];
        SkillPhaseResolver::resolve(state, engine, &actions);
    }

    #[test]
    fn test_feng_yin_both_switch_when_neither_just_entered() {
        // 双方在场精灵都不是本回合入场（burst_entry_turn = 1 < turn = 2）：
        // 风隐标记双方脱离 → 双方都执行换人
        let mut state = make_state_with_bench("风隐", "聚能", 2, 1, 1);
        let engine = make_engine();
        use_feng_yin(&mut state, &engine);
        assert_eq!(state.sides[0].current_idx, 1, "风隐使用方应脱离换人");
        assert_eq!(state.sides[1].current_idx, 1, "非刚上场方被风隐标记应脱离换人");
        // 换入的替补精灵记录了本回合入场回合
        assert_eq!(state.sides[0].current_pet().burst_entry_turn, 2, "替补入场应记录入场回合");
    }

    #[test]
    fn test_just_entered_pet_cannot_be_forced_out() {
        // 用户场景：side 1 本回合刚换入（burst_entry_turn = 2 == turn），
        // side 0 使用风隐标记双方脱离。
        // 预期：只有风隐使用方（side 0）换人；刚上场的 side 1 无法被换下场。
        let mut state = make_state_with_bench("风隐", "聚能", 2, 1, 2);
        let engine = make_engine();
        use_feng_yin(&mut state, &engine);
        assert_eq!(state.sides[0].current_idx, 1, "风隐使用方应脱离换人");
        assert_eq!(state.sides[1].current_idx, 0, "刚上场的精灵不能被换下场");
        assert!(
            !state.sides[1].current_pet().pending_switch_out,
            "刚上场精灵的脱离标记应被清除（不残留到回合末）"
        );
        // 日志应包含「刚上场...无法被换下场」提示
        assert!(
            state.log.iter().any(|l| l.contains("刚上场")),
            "日志应记录刚上场脱离被阻止，实际日志：{:?}",
            state.log
        );
    }

    #[test]
    fn test_switch_lock_blocks_forced_switch() {
        // 禁足（石锁/流沙 3 回合无法换人）：技能效果脱离同样被阻止
        let mut state = make_state_with_bench("风隐", "聚能", 2, 1, 1);
        state.sides[1].current_pet_mut().switch_lock_turns = 3;
        let engine = make_engine();
        use_feng_yin(&mut state, &engine);
        assert_eq!(state.sides[0].current_idx, 1, "风隐使用方应脱离换人");
        assert_eq!(state.sides[1].current_idx, 0, "禁足中的精灵不能被换下场");
        assert!(!state.sides[1].current_pet().pending_switch_out, "禁足精灵的脱离标记应被清除");
    }

    #[test]
    fn test_first_turn_initial_pet_not_treated_as_just_entered() {
        // 首回合（turn == 1）：双方首发精灵 burst_entry_turn == turn，
        // 但首发不属于「刚换上」，应允许被风隐强制换人
        let mut state = make_state_with_bench("风隐", "聚能", 1, 1, 1);
        let engine = make_engine();
        use_feng_yin(&mut state, &engine);
        assert_eq!(state.sides[0].current_idx, 1, "首回合首发精灵应允许脱离换人");
        assert_eq!(state.sides[1].current_idx, 1, "首回合首发精灵应允许脱离换人");
    }

    #[test]
    fn test_full_turn_switch_then_feng_yin_only_switches_feng_yin_user() {
        // 用户场景完整流程（execute_turn：2.3 换人阶段 → 2.4 技能阶段）：
        // - side0 本回合主动换人（换上替补 idx 1）
        // - side1 使用风隐（标记双方脱离）
        // 预期：side0 刚换上的精灵无法被换下场（保持 idx 1）；
        //       只有风隐使用方 side1 脱离换人（换成替补 idx 1）。
        let mut state = make_state_with_bench("聚能", "风隐", 2, 1, 1);
        let engine = make_engine();
        let winner = engine.execute_turn(
            &mut state,
            BattleAction::SwitchPet {
                pet_index: 1,
                use_resonance: false,
            },
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
        );
        assert!(winner.is_none(), "未分胜负");
        // side0：刚换上的精灵（idx 1）不被风隐换下 → 保持 idx 1
        // （若规则失效，会被强制换回首发 idx 0）
        assert_eq!(state.sides[0].current_idx, 1, "刚换上的精灵不能被风隐换下");
        // side1：风隐使用方 → 脱离换人（idx 1）
        assert_eq!(state.sides[1].current_idx, 1, "风隐使用方应脱离换人");
        // side0 的脱离标记应被清除（不残留）
        assert!(!state.sides[0].current_pet().pending_switch_out, "刚上场精灵的脱离标记应被清除");
    }

    #[test]
    fn test_charging_pet_is_not_forced_to_detach() {
        // 2026-12-24 用户裁定：使用蓄力技能状态下的精灵不会被强制脱离。
        let mut state = make_state_with_bench("聚能", "风隐", 2, 1, 1);
        state.sides[0].current_pet_mut().charging_skill_index = Some(0);
        let engine = make_engine();
        let winner = engine.execute_turn(
            &mut state,
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
        );
        assert!(winner.is_none(), "未分胜负");
        assert_eq!(state.sides[0].current_idx, 0, "蓄力中的精灵不能被风隐脱离换下");
        assert!(
            !state.sides[0].current_pet().pending_switch_out,
            "蓄力中精灵的脱离标记应被清除"
        );
        // side1（风隐使用方，未蓄力）仍正常脱离换人
        assert_eq!(state.sides[1].current_idx, 1, "风隐使用方正常脱离换人");
    }

    /// 分离式脱离端到端（2026-09-25 完整化）：释放「过载回路」→ 技能阶段步骤9.6
    /// 执行完整下场（清 buff + 三标记重设）→ 回合末完整返场（_activeSwitchEntry
    /// + burst_entry_turn）。
    #[test]
    fn test_detached_switch_out_end_to_end() {
        let mut state = make_state_with_bench("过载回路", "聚能", 2, 1, 1);
        // side0 中毒（下场应清除）
        state.sides[0].current_pet_mut().add_status(StatusType::Poison, 3);
        // 回合号基线：返场发生在**本回合末**（标记存该回合号；execute_turn 后 turn 已递增）
        let turn_before = state.turn;
        let engine = make_engine();
        let winner = engine.execute_turn(
            &mut state,
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
        );
        assert!(winner.is_none(), "未分胜负");
        // 下场已执行（步骤9.6）：中毒清除
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.status_stacks(StatusType::Poison), 0, "分离式脱离应清非永久状态");
        // 回合末返场已执行（完整入场）：脱离标记清除 + 迅捷入场标记置位
        assert!(!pet.is_off_field, "回合末应已返场（脱离标记清除）");
        assert!(!pet.pending_return_this_turn);
        assert!(!pet.pending_detached_switch_in);
        assert!(
            pet.trait_buffs.contains_key("_activeSwitchEntry"),
            "完整返场应设置 _activeSwitchEntry（迅捷入场标记）"
        );
        assert_eq!(
            pet.burst_entry_turn, turn_before,
            "完整返场应记录迸发入场回合（返场所属回合）"
        );
    }

    /// 构造迅捷主链路测试状态（P1-3，2026-09-04）：
    /// - side0：首发「精灵0_A」（普通技能，idx 0）+ 替补「精灵0_B」（idx 1，唯一技能是
    ///   is_swift 迅捷技能——换人后经 check_swift 应被引擎自动释放）
    /// - side1：单只 dummy（普通技能），不干扰 side0 迅捷断言
    fn make_swift_state() -> BattleState {
        let make_spec = |id: &str, name: &str, skill: BattleSkillSpec| BattlePetSpec {
            id: id.to_string(),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: None,
            skills: vec![skill],
            stats: PetStatsSpec {
                hp: 200,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            ..Default::default()
        };
        let dummy_skill = BattleSkillSpec {
            id: "s_dummy".to_string(),
            name: "测试技能".to_string(),
            power: 0,
            r#type: "normal".to_string(),
            category: "status".to_string(),
            priority: 0,
            energy_cost: 0,
            max_hits: None,
            ..Default::default()
        };
        let swift_skill = BattleSkillSpec {
            id: "s_swift".to_string(),
            name: "迅捷冲击".to_string(),
            power: 30,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            priority: 0,
            energy_cost: 2,
            max_hits: None,
            is_swift: true,
            ..Default::default()
        };
        let make_pet = |spec: BattlePetSpec, instance_id: i32| PetBattleState {
            spec,
            instance_id,
            max_hp: 200,
            current_hp: 200,
            energy: 10,
            energy_cap: 10,
            ..Default::default()
        };
        let side0 = BattleSide {
            pets: vec![
                make_pet(make_spec("p0_a", "精灵0_A", dummy_skill.clone()), 0),
                make_pet(make_spec("p0_b", "精灵0_B", swift_skill), 1),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let side1 = BattleSide {
            pets: vec![make_pet(make_spec("p1_a", "精灵1_A", dummy_skill), 2)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        BattleState {
            sides: vec![side0, side1],
            turn: 2,
            natural_round: 2,
            ..Default::default()
        }
    }

    /// P1-3（回合推进主线方案阶段 2，2026-09-04）：迅捷主链路端到端单测。
    ///
    /// 覆盖（此前全仓仅负向用例 test_check_swift_no_trait，主链路零覆盖）：
    /// 主动换人（[crate::engine::switch_phase_resolver::SwitchPhaseResolver] 写
    /// `_activeSwitchEntry` 标记）→ 技能阶段 [SkillPhaseResolver] 经
    /// `ability_hooks.check_swift` 检测到新上场精灵的 is_swift 技能 → 自动释放迅捷技能
    /// 替代本回合技能行动 → 标记**一次性消费** → `released_swift_skill_names` 记录技能名。
    ///
    /// 语义背景：Android 悬浮助手单帧送 `switch` 动作，引擎内部补「换人 → 迅捷技能」，
    /// 与本用例完全一致（Android 侧无需再送 use_skill）。
    #[test]
    fn test_swift_mainline_auto_release_after_active_switch() {
        let mut state = make_swift_state();
        let engine = make_engine();
        let winner = engine.execute_turn(
            &mut state,
            BattleAction::SwitchPet {
                pet_index: 1,
                use_resonance: false,
            },
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
        );
        assert!(winner.is_none(), "未分胜负");
        // ① 换人已生效：side0 当前出战 = 替补 idx 1
        assert_eq!(state.sides[0].current_idx, 1, "主动换人应切到替补");
        // ② 迅捷技能已自动释放：记录进 released_swift_skill_names
        let released = &state.sides[0].current_pet().released_swift_skill_names;
        assert!(
            released.contains("迅捷冲击"),
            "换人入场的 is_swift 技能应被引擎自动释放并记录，实际 released={released:?}"
        );
        // ③ 入场标记被一次性消费（同一次入场至多触发一次技能级迅捷，避免下回合误触发）
        let pet = state.sides[0].current_pet();
        assert!(
            !pet.trait_buffs.contains_key("_activeSwitchEntry"),
            "_activeSwitchEntry 应在迅捷触发后一次性消费，实际仍残留"
        );
        // ④ 日志呈现迅捷释放过程（供 logcat 排查定位）
        assert!(
            state.log.iter().any(|l| l.contains("触发迅捷") && l.contains("迅捷冲击")),
            "日志应记录迅捷触发，实际日志：{:?}",
            state.log
        );
    }

    /// P1-3 对照：未换人（无 _activeSwitchEntry 标记）时，is_swift 技能不得自动释放
    /// （首发精灵首回合/阵亡换入不触发，对齐 check_swift 语义）。
    #[test]
    fn test_swift_not_released_without_active_switch_entry() {
        let mut state = make_swift_state();
        let engine = make_engine();
        // side0 不换人（首发直接用普通技能），无入场标记
        let winner = engine.execute_turn(
            &mut state,
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
            BattleAction::UseSkill {
                skill_index: 0,
                use_resonance: false,
                skill_choice: None,
            },
        );
        assert!(winner.is_none(), "未分胜负");
        assert!(
            state.sides[0].current_pet().released_swift_skill_names.is_empty(),
            "无入场标记时 is_swift 技能不应自动释放"
        );
        assert_eq!(state.sides[0].current_idx, 0, "首发精灵应保持在 idx 0");
    }

    /// Gate 0（ADR-553）：离线反事实 harness 与真实结算同值，通道归因确定性可序列化。
    #[test]
    fn gate0_offline_damage_harness_matches_realtime_and_captures_derivation() {
        let engine = make_engine();
        let state = make_state(None, None, "测试攻击", 100, "physical", None);
        let skill = state.sides[0].pets[0].spec.skills[0].clone();
        let realtime = SkillPhaseResolver::calculate_damage(
            &state, &engine, 0, 1, &skill, 2, 1.0, 0, None,
        )
        .0;
        let (offline, derivation) = SkillPhaseResolver::offline_damage_with_derivation(
            &state, &engine, 0, 1, &skill, 2, 1.0, 0,
        );
        assert_eq!(realtime, offline, "离线包装必须与真实结算路径同值");
        let (offline2, derivation2) = SkillPhaseResolver::offline_damage_with_derivation(
            &state, &engine, 0, 1, &skill, 2, 1.0, 0,
        );
        assert_eq!(offline, offline2);
        assert_eq!(derivation, derivation2, "同输入通道归因须逐字段一致");
        let json = serde_json::to_string(&derivation).expect("derivation 可序列化");
        assert!(json.contains("inputs"), "{json}");
        assert!(json.contains("formula"), "{json}");
    }

    /// ADR-561 公式两乘区：常规威力%（技能条件 / 特性 get_power_modifier）加法合并进
    /// 第一乘区，应对成功百分比独立第二乘区（顺风+扇风=+100% 加法；愿力冲击应对
    /// +150% 与顺风 +50% 相乘）。
    #[test]
    fn power_percent_brackets_split_normal_additive_and_counter_multiplicative() {
        let engine = make_engine();

        // 顺风（trait get_power_modifier +0.5）+ 扇风（技能条件 +0.5）→ 同一乘区 +1.0。
        let mut state = make_state(Some("顺风"), None, "扇风", 75, "physical", None);
        state.phase_context.current_skill_first_idx = Some(0);
        let skill = state.sides[0].pets[0].spec.skills[0].clone();
        let (_, d) = SkillPhaseResolver::offline_damage_with_derivation(
            &state, &engine, 0, 1, &skill, 2, 1.0, 0,
        );
        assert!((d.inputs.power_percent_delta - 1.0).abs() < 1e-9, "{d:?}");
        assert!((d.inputs.trait_power_modifier_delta - 0.5).abs() < 1e-9, "{d:?}");
        assert!((d.inputs.trait_power_percent_delta).abs() < 1e-9, "{d:?}");
        assert!((d.inputs.counter_power_percent_delta).abs() < 1e-9, "{d:?}");
        assert_eq!(d.formula.effective_power, 150, "75 × (1+0.5+0.5) = 150，不是 75×1.5×1.5");

        // 愿力冲击应对成功 +150%（第二乘区）× 顺风 +50%（第一乘区）→ 80×1.5×2.5=300。
        let mut state = make_state(Some("顺风"), None, "愿力冲击", 80, "physical", None);
        state.phase_context.current_skill_first_idx = Some(0);
        state.phase_context.counter_success_side = Some(0);
        let skill = state.sides[0].pets[0].spec.skills[0].clone();
        let (_, d) = SkillPhaseResolver::offline_damage_with_derivation(
            &state, &engine, 0, 1, &skill, 2, 1.0, 0,
        );
        assert!((d.inputs.power_percent_delta - 0.5).abs() < 1e-9, "{d:?}");
        assert!((d.inputs.counter_power_percent_delta - 1.5).abs() < 1e-9, "{d:?}");
        assert_eq!(d.formula.effective_power, 300, "80 × (1+0.5) × (1+1.5) = 300");
    }

    /// 回归（2026-11-14 用户实机反馈）：绝对秩序只对**非本系**攻击减伤。
    ///
    /// 旧实现把 `skill.category`（physical/magical）传给 `attack_type` 参数，
    /// 使 `attacker.types.contains(attack_type)` 恒 false ⇒ 水系用水系技能也被 -50%。
    /// 本测锁定真实结算路径（`calculate_damage`）的接线，而非只测特性单体。
    #[test]
    fn absolute_order_reduces_only_non_stab_damage() {
        let engine = make_engine();
        let run = |skill_type: &str, defender_trait: Option<&str>| -> (i32, f64) {
            let mut state = make_state(None, defender_trait, "测试攻击", 100, "physical", None);
            state.sides[0].pets[0].spec.types = vec!["water".to_string()];
            state.sides[0].pets[0].spec.skills[0].r#type = skill_type.to_string();
            let skill = state.sides[0].pets[0].spec.skills[0].clone();
            let (damage, _, incoming, _, _) = SkillPhaseResolver::calculate_damage(
                &state, &engine, 0, 1, &skill, 2, 1.0, 0, None,
            );
            (damage, incoming)
        };

        // 本系（水系精灵 × 水系技能）：绝对秩序不生效，伤害与无特性基线一致。
        let (stab, stab_incoming) = run("water", Some("绝对秩序"));
        let (stab_base, _) = run("water", None);
        assert_eq!(stab_incoming, 1.0, "本系攻击 ⇒ 绝对秩序不生效");
        assert_eq!(stab, stab_base, "本系伤害不应被减半");

        // 非本系（水系精灵 × 火系技能）：-50%，伤害恰为无特性基线的一半（floor ±1）。
        let (off_type, off_type_incoming) = run("fire", Some("绝对秩序"));
        let (off_type_base, _) = run("fire", None);
        assert_eq!(off_type_incoming, 0.5, "非本系攻击 ⇒ -50%");
        assert!(
            (off_type * 2 - off_type_base).abs() <= 1,
            "非本系 {off_type} 应约为基线 {off_type_base} 的一半"
        );
    }

    /// 同源回归（2026-11-14 同族排查）：防御方特性覆写克制倍率必须进主伤害路径。
    ///
    /// 旧实现只在 pre-turn/反击/星陨路径调用 `get_type_modifier_override`，主伤害
    /// 路径从未调用 ⇒ 完全偏振（携带系别→×0.5）与狂欢开始（受克制→×1.25）实战失效。
    #[test]
    fn defender_type_modifier_override_is_applied_on_main_damage_path() {
        // 完全偏振：防御方携带水系技能，被水系技能命中 → 克制倍率被覆写为 0.5。
        let engine = make_engine();
        let run_polarized = |defender_trait: Option<&str>| -> (i32, f64) {
            let mut state = make_state(None, defender_trait, "测试攻击", 100, "physical", None);
            state.sides[0].pets[0].spec.types = vec!["normal".to_string()];
            state.sides[0].pets[0].spec.skills[0].r#type = "water".to_string();
            state.sides[1].pets[0].spec.skills[0].r#type = "water".to_string();
            let skill = state.sides[0].pets[0].spec.skills[0].clone();
            let (damage, type_modifier, _, _, _) = SkillPhaseResolver::calculate_damage(
                &state, &engine, 0, 1, &skill, 2, 1.0, 0, None,
            );
            (damage, type_modifier)
        };
        let (base_damage, base_mod) = run_polarized(None);
        let (reduced_damage, reduced_mod) = run_polarized(Some("完全偏振"));
        assert_eq!(base_mod, 1.0, "基线（中性克制表）应为 1.0");
        assert_eq!(reduced_mod, 0.5, "完全偏振应把克制覆写为 0.5");
        assert!(
            (reduced_damage * 2 - base_damage).abs() <= 1,
            "完全偏振伤害 {reduced_damage} 应约为基线 {base_damage} 的一半"
        );

        // 狂欢开始：防御方被水系克制 → 原倍率 2.0 被覆写为 2.5（×1.25）。
        let engine = BattleEngine::new(
            Some(Box::new(TraitAwareHooks::new(TraitRegistry::default_registry()))),
            None,
            |attack, defenders| {
                if attack == "water" && defenders.iter().any(|t| t.as_str() == "fire") {
                    2.0
                } else {
                    1.0
                }
            },
        );
        let run_carnival = |defender_trait: Option<&str>| -> (i32, f64) {
            let mut state = make_state(None, defender_trait, "测试攻击", 100, "physical", None);
            state.sides[0].pets[0].spec.types = vec!["normal".to_string()];
            state.sides[0].pets[0].spec.skills[0].r#type = "water".to_string();
            state.sides[1].pets[0].spec.types = vec!["fire".to_string()];
            let skill = state.sides[0].pets[0].spec.skills[0].clone();
            let (damage, type_modifier, _, _, _) = SkillPhaseResolver::calculate_damage(
                &state, &engine, 0, 1, &skill, 2, 1.0, 0, None,
            );
            (damage, type_modifier)
        };
        let (base_damage, base_mod) = run_carnival(None);
        let (amplified_damage, amplified_mod) = run_carnival(Some("狂欢开始"));
        assert_eq!(base_mod, 2.0, "基线克制倍率应为 2.0");
        assert_eq!(amplified_mod, 2.5, "狂欢开始应把受克制倍率提升为 2.5");
        assert!(
            (amplified_damage * 4 - base_damage * 5).abs() <= 2,
            "狂欢开始伤害 {amplified_damage} 应约为基线 {base_damage} 的 1.25 倍"
        );
    }

    /// 同源回归：偏振按「防御方携带技能系别」判定，也必须拿到技能系别而非分类。
    #[test]
    fn polarization_reduces_only_attack_type_in_defender_carried_types() {
        let engine = make_engine();
        let run = |skill_type: &str| -> f64 {
            let mut state = make_state(None, Some("偏振"), "测试攻击", 100, "physical", None);
            state.sides[0].pets[0].spec.types = vec!["water".to_string()];
            state.sides[0].pets[0].spec.skills[0].r#type = skill_type.to_string();
            // 防御方携带水系技能 ⇒ 水系攻击打进来 -40%。
            state.sides[1].pets[0].spec.skills[0].r#type = "water".to_string();
            let skill = state.sides[0].pets[0].spec.skills[0].clone();
            let (_, _, incoming, _, _) = SkillPhaseResolver::calculate_damage(
                &state, &engine, 0, 1, &skill, 2, 1.0, 0, None,
            );
            incoming
        };

        assert_eq!(run("water"), 0.6, "携带系别命中 ⇒ 偏振 ×0.6");
        assert_eq!(run("fire"), 1.0, "未携带系别 ⇒ 不减免");
    }

    /// 从结算日志取星陨引爆伤害（`💥 星陨引爆造成 N 伤害`）。
    fn starfall_explosion_damage(state: &BattleState) -> i32 {
        let line = state
            .log
            .iter()
            .rev()
            .find(|l| l.contains("星陨引爆造成"))
            .expect("应产出星陨引爆日志");
        line.split("星陨引爆造成 ")
            .nth(1)
            .and_then(|s| s.split(' ').next())
            .and_then(|n| n.parse().ok())
            .unwrap_or_else(|| panic!("无法解析引爆伤害：{line}"))
    }

    /// 「4 层星陨 + 厚血防守方」引爆场景：攻击方 攻/魔攻 各 200，
    /// 防守方 物防 100 / 魔防 200 ⇒ 物/魔基准不同会差一倍，便于区分。
    fn make_starfall_state(skill_category: &str) -> BattleState {
        let mut state = make_state(None, None, "普通打击", 1, skill_category, None);
        state.sides[0].pets[0].spec.stats.attack = 200;
        state.sides[0].pets[0].spec.stats.magic_attack = 200;
        state.sides[1].pets[0].spec.stats.defense = 100;
        state.sides[1].pets[0].spec.stats.magic_defense = 200;
        state.sides[1].pets[0].max_hp = 10_000;
        state.sides[1].pets[0].current_hp = 10_000;
        state.apply_mark(1, crate::models::team_mark::MarkType::Meteor, 4);
        state
    }

    /// CORR-BATTLE-073②（用户口径 2026-11-14）：引爆的物/魔基准跟随**触发伤害的类型**
    /// ——物攻技能走物伤（攻/物防），魔攻技能走魔伤（魔攻/魔防）。
    /// 4 层威力 88：物攻 88×200/100×37/41 = 158；魔攻 88×200/200×37/41 = 79。
    #[test]
    fn starfall_explosion_uses_trigger_skill_category_as_damage_basis() {
        let engine = make_engine();

        let mut physical_state = make_starfall_state("physical");
        use_skill(&mut physical_state, &engine);
        assert_eq!(
            starfall_explosion_damage(&physical_state),
            158,
            "物攻技能触发 ⇒ 走物伤（攻 200 / 物防 100）"
        );

        let mut magical_state = make_starfall_state("magical");
        use_skill(&mut magical_state, &engine);
        assert_eq!(
            starfall_explosion_damage(&magical_state),
            79,
            "魔攻技能触发 ⇒ 走魔伤（魔攻 200 / 魔防 200）"
        );
    }

    /// CORR-BATTLE-073①（用户口径 2026-11-14）：引爆**不是完全独立计算**——
    /// 防御技能/应对攻击的减伤（`incoming_damage_multiplier_this_turn`）同样
    /// 作用于引爆伤害（与主伤害/反击独立乘算同口径）。
    #[test]
    fn starfall_explosion_is_reduced_by_defense_skill_modifier() {
        let engine = make_engine();
        let mut state = make_starfall_state("physical");
        state.sides[1].pets[0].incoming_damage_multiplier_this_turn = Some(0.5);
        use_skill(&mut state, &engine);

        assert_eq!(
            starfall_explosion_damage(&state),
            79,
            "物攻基准 158 × 0.5 = 79.4 → 79（旧实现无视防御技能减伤恒为 158）"
        );
        assert!(
            state
                .log
                .iter()
                .any(|l| l.contains("[星陨引爆·防御技能减伤] ×0.50")),
            "应留下防御技能减伤留痕"
        );
    }

    /// ADR-457：只读上下文与实战结算同源（4 层物攻 = 158，与上面的统一口径）。
    #[test]
    fn starfall_preview_context_matches_settlement_damage() {
        use crate::engine::starfall_preview::starfall_explosion_context;
        let engine = make_engine();
        let state = make_starfall_state("physical");
        let ctx = starfall_explosion_context(&state, &engine, 0, 1, "physical", 0, None)
            .expect("4 层星陨应产出上下文");
        assert_eq!(ctx.base_stacks(), 4);
        assert_eq!(ctx.total_stacks(), 4);
        assert_eq!(ctx.damage_for_stacks(ctx.total_stacks()), 158);
        assert_eq!(ctx.damage_for_stacks(0), 0, "0 层不产生伤害");
        // 多算一层必须不低于当前层（单调递增，供 0..99 搜索使用）。
        assert!(ctx.damage_for_stacks(5) > ctx.damage_for_stacks(4));

        // ADR-457：协议状态板覆盖优先于引擎账（引擎 marks 可能未同步）。
        let overridden = starfall_explosion_context(&state, &engine, 0, 1, "physical", 0, Some(6))
            .expect("覆盖层数应产出上下文");
        assert_eq!(overridden.base_stacks(), 6);
        assert_eq!(overridden.total_stacks(), 6);
        assert_eq!(
            overridden.damage_for_stacks(6),
            ctx.damage_for_stacks(6),
            "同层数伤害必须同式"
        );
        assert!(overridden.damage_for_stacks(6) > ctx.damage_for_stacks(4));
    }

    /// DBT-ENGINE-052：星陨引爆走**不取整**能力等级倍率（与主伤害同口径）——
    /// 倍率之比 ≥1 与 <1 两个分支都验证：基数面板进公式，倍率经 rates 通道折入。
    #[test]
    fn starfall_damage_uses_unrounded_stage_ratio_in_both_directions() {
        use crate::engine::starfall_preview::starfall_explosion_context;
        use crate::models::buff::{BuffEntry, BuffKey, BuffType};
        let engine = make_engine();

        // 分支 ①（攻方倍率 > 1）：攻 56 ×+1 档（1.1）= 61.6（不取整），物防 100，4 层威力 88：
        // floor(88 × 61.6 / 100 × 37/41) = 48；若先把 56×1.1 取整成 62 会得 49。
        let mut up = make_starfall_state("physical");
        up.sides[0].pets[0].spec.stats.attack = 56;
        up.sides[0].pets[0].buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::Attack,
                halved: false,
                source: None,
                from_trait: false,
            },
            BuffEntry::positive(1),
        );
        let up_ctx = starfall_explosion_context(&up, &engine, 0, 1, "physical", 0, None)
            .expect("4 层星陨应产出上下文");
        assert_eq!(up_ctx.damage_for_stacks(4), 48, "攻方倍率 >1：不取整 ⇒ 48（取整 62 攻 ⇒ 49）");

        // 分支 ②（攻方倍率 < 1，走分母）：守方 54 防 ×+1 档（1.1）= 59.4（不取整），攻 200：
        // floor(88 × 200 / 59.4 × 37/41) = 267；若先把 54×1.1 取整成 59 会得 269。
        let mut down = make_starfall_state("physical");
        down.sides[1].pets[0].spec.stats.defense = 54;
        down.sides[1].pets[0].buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::Defense,
                halved: false,
                source: None,
                from_trait: false,
            },
            BuffEntry::positive(1),
        );
        let down_ctx = starfall_explosion_context(&down, &engine, 0, 1, "physical", 0, None)
            .expect("4 层星陨应产出上下文");
        assert_eq!(
            down_ctx.damage_for_stacks(4),
            267,
            "守方倍率 >1（攻方倍率 <1 走分母）：不取整 ⇒ 267（取整 59 防 ⇒ 269）"
        );

        // 魔攻分支同口径：魔攻 200 / 魔防 200 ×+1 档（1.1）⇒ floor(88 × 200/220 × 37/41) = 72。
        let mut magical = make_starfall_state("magical");
        magical.sides[1].pets[0].buffs.insert(
            BuffKey::Typed {
                buff_type: BuffType::MagicDefense,
                halved: false,
                source: None,
                from_trait: false,
            },
            BuffEntry::positive(1),
        );
        let magical_ctx = starfall_explosion_context(&magical, &engine, 0, 1, "magical", 0, None)
            .expect("4 层星陨应产出上下文");
        assert_eq!(magical_ctx.damage_for_stacks(4), 72, "魔攻分支倍率 <1 走分母");
    }

    /// ADR-457：所需层数含回合末结算；直伤/结算已击杀 ⇒ 0；直伤已杀 ⇒ 不引燃。
    #[test]
    fn starfall_kill_preview_required_layers_and_settlement() {
        use crate::engine::starfall_preview::{
            starfall_explosion_context, starfall_kill_preview,
        };
        let engine = make_engine();
        let state = make_starfall_state("physical");
        let ctx = starfall_explosion_context(&state, &engine, 0, 1, "physical", 0, None).unwrap();
        let hp = state.sides[1].pets[0].current_hp;
        assert_eq!(hp, 10_000);

        let plain = starfall_kill_preview(&state, &engine, 0, 1, "physical", 0, 0, 0, None).unwrap();
        let req = plain.required_starfall_layers.expect("99 层内应能找到斩杀层数");
        assert!(ctx.damage_for_stacks(req) >= hp);
        if req > 0 {
            assert!(ctx.damage_for_stacks(req - 1) < hp);
        }
        assert_eq!(plain.starfall_damage, ctx.damage_for_stacks(4));
        assert_eq!(plain.starfall_applied, true);
        assert_eq!(plain.combined_damage, plain.starfall_damage);

        let with_settlement =
            starfall_kill_preview(&state, &engine, 0, 1, "physical", 0, 500, 0, None).unwrap();
        assert!(
            with_settlement.required_starfall_layers.unwrap() <= req,
            "结算参与后所需层数不应变多"
        );

        let direct_kill =
            starfall_kill_preview(&state, &engine, 0, 1, "physical", hp, 0, 0, None).unwrap();
        assert_eq!(direct_kill.required_starfall_layers, Some(0));
        assert_eq!(direct_kill.starfall_damage, 0, "直伤已击杀 ⇒ 引擎不引爆");
        assert_eq!(direct_kill.starfall_applied, false);
        assert!(direct_kill.lethal);
    }
}

impl SkillPhaseResolver {
    /// 有效能耗**权威单点**（审计 P1：能耗聚合此前内联于执行流，Web UI 与
    /// wire 投影各自另算一套 ⇒ 三处口径分裂）。
    ///
    /// 聚合通道（对齐 Dart `_calculateEffectiveCost`）：通用技能免疫段 →
    /// 特性 hooks（缩壳/消波块/青鸦乘区）→ trait_buffs 标记族（costIncrease/
    /// attackCostIncrease/selected/otherSkillCostIncrease/nextSkillCostDelta/
    /// costReduction/守护者）→ 机械变式/气沉丹田/技能覆写/巧变槽位 −1 →
    /// 湿润印记 → 蓄势印记 → 条件能耗修正 → 沙暴地系减半 → costImmune 覆盖。
    /// `dry_run=true` 供导出预览：跳过消费副作用（nextSkillCostDelta 移除），
    /// 结果与执行口径一致。
    /// 执行路径的有效能耗计算：读 [Self::read_effective_energy_cost] 单一来源 +
    /// 一次性消费 mutation。dry_run=true 时与 [Self::preview_effective_energy_cost]
    /// 等价（只读不消费）。
    fn compute_effective_energy_cost(
        state: &mut BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        skill_index: usize,
        dry_run: bool,
    ) -> i32 {
        let energy_cost = Self::read_effective_energy_cost(
            state, engine, attacker_idx, defender_idx, skill, skill_index, None,
        );
        if !dry_run && !skill.is_common {
            // 蓄水标记一次性消费：读取后立即清除（用完即止，与 Dart 语义一致）。
            // dry_run 预览不消费——预览必须无副作用。位于 !skill.is_common 语义段
            // （通用技能能耗修正免疫段不做任何消费），与原实现逐字等价。
            state.sides[attacker_idx]
                .current_pet_mut()
                .trait_buffs
                .remove("nextSkillCostDelta");
        }
        energy_cost
    }

    /// 有效能耗纯读计算（[Self::compute_effective_energy_cost] 与
    /// [Self::preview_effective_energy_cost] 的单一来源）。
    ///
    /// `&BattleState` 只读、零副作用（借用检查器强制该不变量——蓄水标记的一次性
    /// 消费在 compute 层按执行/预览语义做，不在此层）。
    ///
    /// ── 通用技能（is_common）：能耗固定，不受任何修正影响 ──
    pub(super) fn read_effective_energy_cost(
        state: &BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        skill_index: usize,
        preview_dark: Option<bool>,
    ) -> i32 {
        //
        // 对齐 Dart `_calculateEffectiveCost` 早返回（用户规则 2026-07-16：「聚能属于
        // 特殊的技能……不受能耗变化影响，固定 0 能耗」）。通用技能本质上是「所有精灵
        // 共享的注入式状态技能」，不属于精灵技能体系 —— 特性加成 / 印记 / 天气 /
        // 覆写 / 迸发 / 一次性 delta 等一切能耗修正都不应作用于它。
        // 作用面：目前唯一通用技能 = 聚能（`models::common_skill`，0 能耗）。
        // 注意：仅跳过**能耗修正段**，技能本身照常执行（聚能回复能量）。
        let effect = engine.skill_effect_registry.resolve(&skill.name);
        if effect.is_some_and(|e| e.spends_all_energy()) {
            return state.sides[attacker_idx].current_pet().energy.max(0);
        }
        if skill.name == "岩脉崩毁" { return engine.rules().param_i32(687, 4); }
        let mut energy_cost = skill.energy_cost;
        if !skill.is_common {
        // ── 乘区通道（cost_change，CORR-BATTLE-012 批D 重构）──
        // 对齐 Dart `_calculateEffectiveCost`：costChange = totalCostIncrease
        // + opponentCostIncrease + selfCostIncrease − totalCostReduction − wetStacks，
        // 乘 get_energy_cost_change_multiplier（青鸦/对垒，激活死通道）后加到基础能耗。
        let mut cost_change = 0i32;
        let holder = state.sides[attacker_idx].current_pet();
        if let Some(morphs) = &holder.skill_morphs {
            let slot = skill_index as i32;
            let face = holder.carried_skills_override.as_deref().unwrap_or(&holder.spec.skills);
            if morphs.get(&slot).is_some_and(|m| m.name == skill.name)
                && !holder.skill_replacements.as_ref().is_some_and(|r| r.contains_key(&slot))
                && face.get(skill_index).is_some_and(|s| matches!(s.name.as_str(), "取念" | "复写")) {
                cost_change -= engine.rules().param_i32(691, 2);
            }
        }

        // 特性层能耗修正（缩壳/消波块等，P1-D）
        let self_cost_inc = engine.ability_hooks.get_self_cost_increase(state, attacker_idx, &skill);
        let opp_cost_inc = engine.ability_hooks.get_opponent_energy_cost_increase(state, defender_idx);
        cost_change += self_cost_inc + opp_cost_inc;
        cost_change -= state.sides[attacker_idx].current_pet().water_wing_discount();
        let active = state.sides[attacker_idx].current_pet();
        if skill.r#type == "electric" && active.trait_buffs.contains_key("生物电")
            && active.burst_entry_turn >= 0 && state.turn == active.burst_entry_turn {
            cost_change -= engine.rules().param_i32(692, 2);
        }

        // 冻结触发的全技能能耗修正（ADR-108 P0-1，回合作用域）：
        // 施放者身上的计数（每次被「捉迷藏/抓到你了」方施加冻结事件 +1，不按
        // 层数叠加；回合末/换下场清零）。封顶对齐 costIncrease ±10 口径。
        cost_change += state.sides[attacker_idx]
            .current_pet()
            .freeze_energy_cost_delta_this_turn
            .min(engine.rules().param_i32(693, 10));

        // 骰子能耗通道（「游戏的本质」S5 二阶 4 点「技能能耗-1」，ADR-303：
        // 双方在场精灵全技能 -1，字段级账本查询）。
        cost_change += state.dice_cost_delta(attacker_idx);

        // ── trait_buffs 能耗标记消费（对齐 Dart SkillOverride 通道，P1-E）──
        // 敌方（defender_idx）标记 → 累加到攻击方能耗：
        // - costIncrease（冰冻光线+2/冰晶坠+1/霜天+冻结层数）：敌方全技能能耗+N
        // - attackCostIncrease（聒噪+2）：敌方全攻击技能能耗+2（攻击技能生效）
        // - selectedSkillCostIncrease（操控+7）：敌方本回合选中技能能耗+7
        // - otherSkillCostIncrease（激怒+3）：敌方其他技能能耗+3
        let cost_buffs = &state.sides[attacker_idx].current_pet().trait_buffs;
        // CORR-BATTLE-011(2026-09-24):costIncrease 按文本为「全技能能耗+1/层」,
        // 移出攻击技门槛;增/减益双向封顶 ±10(最高能耗技能即 10,多了无意义)。
        if let Some(&stacks) = cost_buffs.get("costIncrease") {
            cost_change += stacks.min(engine.rules().param_i32(694, 10));
        }
        if skill.is_attack() {
            if let Some(&stacks) = cost_buffs.get("attackCostIncrease") {
                cost_change += stacks.min(engine.rules().param_i32(695, 10));
            }
        }
        if let Some(&stacks) = cost_buffs.get("selectedSkillCostIncrease") {
            cost_change += stacks;
        }
        if let Some(&stacks) = cost_buffs.get("otherSkillCostIncrease") {
            cost_change += stacks;
        }
        // 自己（attacker_idx）标记 → 攻击方能耗增减：
        // - nextSkillCostDelta（蓄水-6）：下次技能能耗-6，一次性，读取后立即清零
        // - costReduction（赤子之心-3/洗礼-1）：全技能能耗-N
        // - 气沉丹田 counterCostDelta（应对成功累积，使用本体重置）
        // - 技能永久能耗覆写 skill_overrides[技能名].cost_delta（中央聚合，可正可负）
        // - 巧变变形：槽位级 -1（仅本次执行正是该槽位变形目标时）
        {
            let my_pet = &state.sides[attacker_idx].current_pet();
            if let Some(&delta) = my_pet.trait_buffs.get("nextSkillCostDelta") {
                cost_change += delta;
            }
            // The switch hook stores trigger count, not a flat cost reduction.
            if let Some(&stacks) = my_pet.trait_buffs.get("珊瑚骨") {
                cost_change -= stacks * engine.rules().param_i32(696, 3);
            }
            if let Some(&reduction) = my_pet.trait_buffs.get("costReduction") {
                // CORR-BATTLE-011:减能耗增益同样封顶 10
                cost_change -= reduction.min(engine.rules().param_i32(697, 10));
            }
            // 2026-10-19（赤子之心永久-2）：永久键同样进入实时能耗；换人不清。
            if let Some(&reduction) = my_pet.trait_buffs.get("permanentCostReduction") {
                cost_change -= reduction.min(engine.rules().param_i32(698, 10));
            }
            // 机械变式减免：技能位置变化累积 -1/次（对齐 Dart totalCostReduction 第4通道）
            if let Some(&reduction) = my_pet.mechanical_variant_reduction.get(&skill.id) {
                cost_change -= reduction;
            }
            // 气沉丹田通道（对齐 Dart totalCostReduction 第7通道）
            for over in my_pet.skill_overrides.values() {
                cost_change += over.counter_cost_delta;
            }
            // 守护者通道（CORR-BATTLE-012 终扫补接，对齐 Dart _traitCostReduction
            // '守护者' case）：入场快照的己方其他精灵萌化总层数，每层全技能能耗-1；
            // 此前 trait_buffs["守护者"] 写入后无任何消费方（折射吸血同型半接线）。
            if let Some(&stacks) = my_pet.trait_buffs.get("守护者") {
                cost_change -= stacks;
            }
            // 技能永久能耗覆写（对齐 Dart 第 6 通道 / totalCostIncrease；中央聚合）
            if let Some(over) = my_pet.skill_overrides.get(&skill.name) {
                cost_change += over.cost_delta + over.timed_cost_delta;
            }
            // 巧变变形技能的能耗-1（槽位级应用，语义与 Dart 等价）
            if let Some(morphs) = my_pet.qiao_bian_morphs.as_ref() {
                let slot = skill_index as i32;
                if !my_pet.skill_morphs.as_ref().is_some_and(|m| m.contains_key(&slot))
                    && !my_pet.skill_replacements.as_ref().is_some_and(|r| r.contains_key(&slot))
                    && morphs.get(&slot).is_some_and(|m| m.name == skill.name)
                {
                    cost_change -= engine.rules().param_i32(488, 1);
                }
            }
            // 湿润印记：全技能能耗 -1/层（乘区通道，对齐 Dart −wetStacks）
            let wet_stacks = state.sides[attacker_idx].stacks_of(crate::models::team_mark::MarkType::Wet);
            cost_change -= wet_stacks;
        }

        // 能耗变化乘区（青鸦/对垒等特性覆写；默认 1.0，行为与线性累加一致）
        let cost_multiplier =
            engine.ability_hooks.get_energy_cost_change_multiplier(state, attacker_idx);
        cost_change -= state.sides[attacker_idx].current_pet().neighbor_bonus(skill_index, "轴承支撑", engine.rules().param_i32(688, 1), engine.rules().param_i32(689, 1));
        energy_cost += (cost_multiplier * cost_change as f64).floor() as i32;
        if let Some(season) = &engine.rules().season6 {
            energy_cost -= crate::season6::leaders::discount(state, attacker_idx, season);
        }

        // ── 非乘区通道（对齐 Dart：markCostDelta / burst / conditional 在乘区外）──
        // 蓄势印记：攻击技能能耗 +1/层（官方文本「全攻击技能威力+30%，且能耗+1」）
        energy_cost += crate::engine::mark_effect_resolver::MarkEffectResolver::get_skill_cost_delta(
            state, attacker_idx, &skill,
        );
        // 条件能耗修正（get_conditional_cost_delta，如彼岸之手/四维降解；
        // 对齐 Dart：在乘区/印记/沙暴之后应用）
        // Preview the actual variant before clamping. Execution uses the submitted branch.
        if let Some(dark) = preview_dark.filter(|_| matches!(skill.name.as_str(), "超声波" | "龙守望")) {
            if !dark {
                energy_cost -= engine.rules().choice_discount(&skill.name);
            }
        } else if let Some(effect) = engine.skill_effect_registry.resolve(&skill.name) {
            energy_cost += effect.get_conditional_cost_delta(state, attacker_idx, &skill);
        }
        if energy_cost < 0 {
            energy_cost = 0;
        }
        // 沙暴天气：地系技能能耗减半（对齐 Dart :1348，整除取小；在印记之后、
        // 条件修正之前——本实现置于条件修正之前，与 Dart 顺序对齐）
        if state.weather == Weather::Sandstorm && skill.r#type == "ground" {
            energy_cost /= engine.rules().param_i32(690, 2);
        }
        // costImmune:{技能名}（岩脉崩毁）：能耗固定为 4（最高优先级，覆盖所有修正）
        if state
            .sides[attacker_idx]
            .current_pet()
            .active_skill_marks
            .contains(&format!("costImmune:{}", skill.name))
        {
            energy_cost = engine.rules().param_i32(687, 4);
        }
        } // ← end: !skill.is_common（通用技能能耗修正免疫段）

        energy_cost
    }

    /// 预览指定槽位技能的当前有效能耗（无副作用，state_to_json 导出/客户端展示用）。
    ///
    /// 技能经 [Self::resolve_skill_at]（含共鸣替换/巧变变形运行时口径），
    /// 聚合与执行路径完全同源（compute_effective_energy_cost dry_run=true）。
    ///
    /// 退化态守卫：`state.sides` 缺侧 / 任一侧无精灵（单侧构造的单测、结算中间态）时
    /// 不做对手特性能耗修正，直接回基础能耗——`read_effective_energy_cost` 会解引用
    /// 双方 `current_pet()`，无精灵会越界 panic（ADR-294 接入合法集闸后 5 条单测暴露）。
    pub fn preview_effective_energy_cost(
        state: &BattleState,
        engine: &BattleEngine,
        side_idx: usize,
        skill_index: usize,
    ) -> i32 {
        Self::preview_variant_cost(state, engine, side_idx, skill_index, false)
    }

    pub(crate) fn preview_variant_cost(
        state: &BattleState, engine: &BattleEngine, side_idx: usize, skill_index: usize, dark: bool,
    ) -> i32 {
        // 零克隆：直接走纯读路径（与 compute dry_run=true 同源同值）。此前每次调用
        // clone 整个 BattleState，而本函数在 state_to_json 的技能槽循环中逐槽调用
        // （每次 UI 渲染战斗状态 = N 个技能槽 × 全状态深拷贝）。
        let Some(side) = state.sides.get(side_idx) else {
            return 0;
        };
        if side.pets.is_empty() {
            return 0;
        }
        let skill = Self::resolve_skill_at(state, side_idx, skill_index);
        let defender_idx = state.opponent_index(side_idx);
        if state
            .sides
            .get(defender_idx)
            .map(|s| s.pets.is_empty())
            .unwrap_or(true)
        {
            return skill.energy_cost;
        }
        Self::read_effective_energy_cost(state, engine, side_idx, defender_idx, &skill, skill_index, Some(dark))
    }
}

impl SkillPhaseResolver {
    pub(super) fn preview_ice_follow_up(
        state: &BattleState,
        engine: &BattleEngine,
        a: usize,
        d: usize,
    ) -> i32 {
        let Some((k, count)) = crate::season6::leaders::follow_up(state, engine, a, d) else {
            return 0;
        };
        Self::calculate_damage(state, engine, a, d, &k, 0, 1., 0, None)
            .0
            .saturating_mul(count)
    }
    fn apply_ice_follow_up(
        state: &mut BattleState,
        engine: &BattleEngine,
        attacker_idx: usize,
        defender_idx: usize,
    ) {
        use crate::abilities::ability_hooks::DamageSource;
        let Some((extra, count)) =
            crate::season6::leaders::follow_up(state, engine, attacker_idx, defender_idx)
        else {
            return;
        };
        for _ in 0..count {
            let defender = state.sides[defender_idx].current_pet();
            if defender.fainted || defender.current_hp <= 0 {
                break;
            }
            let (damage, modifier, _, _, _) = Self::calculate_damage(
                state,
                engine,
                attacker_idx,
                defender_idx,
                &extra,
                0,
                1.,
                0,
                None,
            );
            if damage <= 0 {
                break;
            }
            let (lost, _, saved) = Self::apply_attack_packet(
                state,
                engine,
                attacker_idx,
                defender_idx,
                damage,
                DamageSource::MainSkill,
            );
            if saved {
                Self::record_survival(state, defender_idx, DamageSource::MainSkill);
            }
            state.add_event(BattleEvent::Damage {
                attacker_id: state.sides[attacker_idx].current_pet().spec.id.clone(),
                defender_id: state.sides[defender_idx].current_pet().spec.id.clone(),
                skill_id: extra.id.clone(),
                skill_name: extra.name.clone(),
                damage: lost,
                defender_hp_after: state.sides[defender_idx].current_pet().current_hp,
                hit_count: 1,
                is_counter_success: false,
                countered_skill_category: None,
                derivation: None,
            });
            if lost > 0 {
                engine.ability_hooks.on_after_taking_damage_mut(
                    state,
                    attacker_idx,
                    defender_idx,
                    &extra,
                    lost,
                    modifier,
                    1,
                );
            }
        }
    }
}
