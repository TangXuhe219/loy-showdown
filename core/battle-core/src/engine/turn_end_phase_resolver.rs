use crate::abilities::ability_hooks::{AbilityHooks, DamageSource};
use crate::abilities::r#trait::EntryType;
use crate::models::battle_event::BattleEvent;
use crate::models::battle_state::{BattleState, Weather};
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

use super::battle_engine::BattleEngine;

/// 中毒 / 中毒印记单次 tick 伤害（**公式单点**，ADR-456 P0）。
///
/// `base = floor(maxHp × 3% × 层数)`；`damage = floor(base × 属性克制 × 受方减免)`。
/// 毒印与中毒各自独立按本方层数调用（次数由 `1 + get_poison_tick_extra_count` 控制）。
/// 状态结算预览（`crate::status_preview`）复用本函数，禁止另写一份公式。
pub(crate) fn poison_tick_damage(rules: &crate::balance::BattleRules,
    max_hp: i32,
    stacks: i32,
    type_modifier: f64,
    incoming_modifier: f64,
) -> i32 {
    let base = (max_hp as f64 * rules.poison_tick_damage() * stacks as f64).floor() as i32;
    (base as f64 * type_modifier * incoming_modifier).floor() as i32
}

/// 灼烧单次 tick 伤害（**公式单点**，ADR-456 P0；2026-12-12 判别修正）。
///
/// `damage = floor(maxHp × 2% × 层数 × 属性克制 × 受方减免)`（只在末次取整）。
///
/// 2026-12-12 实机判别（fcd201b 局，账本 ledger_1797081231085_11024_1）：陨星虫
/// （maxHp=359，草系）引燃 10 层 → 协议 tick 143（floor(359×0.02×10×2.0)=143.6→143）；
/// 衰减 5 层 → 协议 tick 71（71.8→71）；2 层 → 28（28.72→28）。旧公式（先 floor 基数
/// 再 round）给 142/70/28，两处差 1 ⇒ 旧「先 floor 基数再四舍五入」被协议判别推翻。
/// 层数重施语义同局实锚：引燃重施=刷新到 10 层（非叠加：5+10 后 tick 仍 143）。
/// 毒/寄生维持各自既有公式不动（本判别只覆盖灼烧）。
pub(crate) fn burn_tick_damage(rules: &crate::balance::BattleRules,
    max_hp: i32,
    stacks: i32,
    type_modifier: f64,
    incoming_modifier: f64,
) -> i32 {
    (max_hp as f64 * rules.burn_tick_damage() * stacks as f64 * type_modifier * incoming_modifier).floor() as i32
}

/// 寄生单次 tick 伤害（**公式单点**，ADR-456 P0）。
///
/// `base = floor(maxHp × 2% × 层数)`；`damage = floor(base × 受方减免)`。
/// 寄生**不参与**属性克制（现有实现即如此），仅按受方减免结算。
pub(crate) fn parasite_tick_damage(rules: &crate::balance::BattleRules, max_hp: i32, stacks: i32, incoming_modifier: f64) -> i32 {
    let base = (max_hp as f64 * rules.parasite_tick_damage() * stacks as f64).floor() as i32;
    (base as f64 * incoming_modifier).floor() as i32
}

/// 回合末阶段解析器（2.5）。
///
/// 负责：
/// - ① 回合末特性 onTurnEnd → 脱离检查 → 脱离返场
/// - ② 状态效果 tick：光合印记 → 中毒 → 寄生 → 灼烧
/// - ③ 天气效果 tick：雪天+2冻结 → 冻毙检查
/// - 每个伤害源后检查阵亡 → 扣生命格 → 检查胜负
pub struct TurnEndPhaseResolver;

fn end_rounds(modifiers: impl IntoIterator<Item=i32>) -> i32 {
    let mut rounds = 1i32;
    for modifier in modifiers {
        if modifier < 0 { return 0; }
        rounds = rounds.saturating_add(modifier);
    }
    rounds
}

#[test]
fn multiple_end_contributors() {
    assert_eq!(end_rounds([1,1,1,0]),4);
    assert_eq!(end_rounds([1,1,-1,1]),0);
}

impl TurnEndPhaseResolver {
    /// 执行回合末阶段。
    ///
    /// 返回 true 表示已分胜负。
    pub fn resolve(state: &mut BattleState, engine: &BattleEngine) -> bool {
        Self::phase_turn_end(state, engine)
    }

    /// 阶段 2.5：回合末效果判定。
    ///
    /// 结算结构（速度快的一方先行，一方全部结算完再另一方；官方 2026-09
    /// 更新公告第 4 条：同一时间触发的效果，双方速度不同时速度更高的一方
    /// 优先触发，速度相同时按随机顺序触发）：
    ///   先手方：① 回合末特性 → ② 状态效果tick → ③ 天气效果tick → 2.5.3.5 眩晕清除
    ///           → ① 脱离返场
    ///   后手方：① 回合末特性 → ② 状态效果tick → ③ 天气效果tick → 2.5.3.5 眩晕清除
    ///           → ① 脱离返场
    ///
    /// 阶段3.17-8：触发次数循环支持（"双向光速"+1 / "陨落"-1，对齐 Dart 阶段3.17-8）。
    /// 进入阶段时查询双方 [AbilityHooks::get_turn_end_trigger_count_modifier]，聚合后
    /// 决定本回合末效果的触发次数（trigger_count）：
    /// - 任一方返回负数 → trigger_count = 0（"陨落绝对优先"，用户确认 2026-07-13：
    ///   完全抑制双方所有回合末效果，仅执行全局清理）
    /// - 否则 trigger_count = 1 + sum(modifier0, modifier1)
    ///
    /// 循环结构（2026-09-15 用户裁定跟随官方新规，取代 2026-07-13
    /// "主客场分别循环"旧口径的双方顺序；单方完整结算后再另一方的迭代结构保留）：
    /// - trigger_count >= 1：按触发次数循环执行，每次循环：
    ///   先手方 ①→②→③→2.5.3.5→①脱离返场 → 后手方 ①→②→③→2.5.3.5→①脱离返场 → 下一轮
    /// - 双方顺序在首次进入时按当轮实时速度结算一次（[BattleEngine::sort_by_speed]，
    ///   同速伪随机），缓存于 [BattleState::turn_end_side_order]；暂停恢复复用
    ///   缓存（暂停必置 resume_step / loop_iteration，恢复不会重掷随机）。
    ///
    /// 全局清理仅执行 1 次（所有触发次数循环完成后，对齐 Dart）。
    /// 技能冷却回合末递减（**公开单点**：回合末流程与测试共用）。
    ///
    /// 计时口径（用户 2026-09-25 裁定）：「a 回合施加 N 回合冷却 ⇒ 第 a+N+1
    /// 回合可用」⇒ 施加回合末 **不**递减（否则 off-by-one）；之后每回合末 -1，
    /// 归零移除。只计持有者可行动的在场回合，换下与返场均不消耗冷却。
    pub fn tick_skill_cooldowns(state: &mut BattleState) {
        for (idx,side) in state.sides.iter_mut().enumerate() {
            for (slot,pet) in side.pets.iter_mut().enumerate() {
                if pet.fainted || slot != side.current_idx || state.switched_in_this_turn.contains(&idx) {
                    pet.cooldowns_applied_this_turn.clear();
                    continue;
                }
                // 本回合新施加的冷却跳过（一次性消费标记）
                let skip: std::collections::HashSet<String> =
                    std::mem::take(&mut pet.cooldowns_applied_this_turn);
                for (name, value) in pet.skill_cooldowns.iter_mut() {
                    if skip.contains(name) {
                        continue;
                    }
                    *value -= 1;
                }
                pet.skill_cooldowns.retain(|_, v| *v > 0);
            }
        }
    }

    fn phase_turn_end(state: &mut BattleState, engine: &BattleEngine) -> bool {
        state.set_phase("2.5", "2.5 回合末");
        if crate::engine::faint_handler::FaintHandler::settle_magic(state) { return true; }
        if state.sides.iter().any(|s| s.current_pet().fainted && !s.current_pet().faint_accounted) {
            let order = engine.sort_by_speed(state, &[0,1]);
            if engine.faint_handler.process_faints(state, &order) { return true; }
        }

        // 暂停-恢复：读取并重置恢复状态（turn_resume_step 1/2 + 迭代跟踪）
        // - turn_resume_step：0 = 从头；1 = 先手方暂停点（恢复后跳过先手方①）；
        //   2 = 后手方暂停点（恢复后跳过先手方全部 + 后手方①）
        // - turn_end_loop_iteration：暂停发生的触发次数迭代索引（跨迭代恢复，
        //   前 start_iteration 个迭代已完成）
        // - turn_end_trigger_count：缓存触发次数（避免恢复时因特性持有者换人而改变）
        let resume_step = state.turn_resume_step;
        let start_iteration = state.turn_end_loop_iteration;
        state.turn_resume_step = 0;
        state.turn_end_loop_iteration = 0;

        // 阶段3.17-8：计算触发次数（仅在首次进入时计算，恢复时复用缓存值）。
        // 判定"首次进入"：resume_step == 0 && start_iteration == 0
        // —— 恢复时至少有一个非零（暂停时会设置 turn_resume_step 或 turn_end_loop_iteration）
        if resume_step == 0 && start_iteration == 0 {
            state.turn_end_trigger_count = end_rounds((0..state.sides.len()).filter(|&i| !state.sides[i].current_pet().fainted).map(|side|
                engine.ability_hooks.get_turn_end_trigger_count_modifier(state, side)));

            // 双方结算顺序（官方 2026-09 公告第 4 条：速度高者优先，同速伪随机），
            // 首次进入时结算并缓存，恢复进入复用缓存（见函数头注释）
            let order = engine.sort_by_speed(state, &[0, 1]);
            state.turn_end_side_order = [order[0], order[1]];
        }
        let trigger_count = state.turn_end_trigger_count;
        let first_idx = state.turn_end_side_order[0];
        let second_idx = state.turn_end_side_order[1];

        // 旧录像 1/2 指向双方特性之后。新游标 10..22 指向下一个未结算阶段。
        let resume = match resume_step {
            1 => 1, 2 => 7, 10.. => resume_step - 10, _ => 0,
        };
        for iter in start_iteration..trigger_count {
            let from = if iter == start_iteration { resume } else { 0 };
            for cursor in from..12 {
                let side = if cursor < 6 { first_idx } else { second_idx };
                let stop = match cursor % 6 {
                    0 => Self::apply_turn_end_abilities(state, engine, side),
                    1 => Self::apply_side_status_ticks(state, engine, side),
                    2 => Self::apply_side_weather(state, engine, side),
                    3 => { Self::apply_side_stun_clear(state, side); false }
                    4 => Self::apply_pending_return(state, engine, side),
                    _ => Self::apply_bench_switch_in(state, engine, side),
                };
                if stop || state.pending_switch.is_some() {
                    if state.pending_switch.is_some() {
                        state.turn_resume_step = 11 + cursor;
                        state.turn_end_loop_iteration = iter;
                    }
                    return true;
                }
            }
            // 骰子也是回合末效果。暂定每轮双方完成后执行，阵亡换入后从下一轮继续。
            if !state.dice_effects.is_empty() {
                state.dice_turn_end_applied_turn = None;
                if crate::abilities::traits::you_xi_de_ben_zhi_trait::YouXiDeBenZhiTrait::apply_turn_end_effects(state, engine) {
                    if state.pending_switch.is_some() {
                        state.turn_resume_step = 10;
                        state.turn_end_loop_iteration = iter + 1;
                    }
                    return true;
                }
            }
        }


        // Fill only after both sides and all repeated ticks. Resume after the loop.
        if engine.faint_handler.fill_vacancies(state) {
            if state.pending_switch.is_some() {
                state.turn_resume_step = 22;
                state.turn_end_loop_iteration = trigger_count;
            }
            return true;
        }
        // 全局清理（仅执行 1 次，不受触发次数循环影响）
        // 血气在最后一轮回合末效果之后解除。回到 1 不是治疗。
        for side in &mut state.sides {
            for pet in &mut side.pets {
                if std::mem::take(&mut pet.blood_guard_this_turn) && !pet.fainted && pet.current_hp == 0 {
                    pet.current_hp = engine.rules().param_i32(472, 1);
                }
            }
        }
        Self::global_cleanup(state);

        false
    }

    /// ① 回合末特性 + 脱离检查。
    fn apply_turn_end_abilities(state: &mut BattleState, engine: &BattleEngine, side_idx: usize) -> bool {
        if engine.rules().season6.is_some() {
            crate::season6::leaders::end(state.sides[side_idx].current_pet_mut());
        }
        // 阵亡精灵跳过整个回合末
        if state.sides[side_idx].current_pet().fainted || state.sides[side_idx].skip_to_end {
            // 换入当回合 skip_to_end 只跳过技能阶段；回合末被动 watcher（水波术/绵里藏针）
            // 仍按「本回合在场未攻击」成长（432356 T1 紧急脱离换上 pet1_0 → T5 水波术
            // 少 1 层 +20：引擎 60 vs 观测 80 固定威力；该宠 T1 回合末仍存活在场）。
            if !state.sides[side_idx].current_pet().fainted && state.sides[side_idx].skip_to_end {
                engine.skill_effect_registry.invoke_turn_end(state, side_idx, state.turn);
            }
            return false;
        }

        // 触发回合末特性
        engine.ability_hooks.on_turn_end(state, side_idx);
        // 阶段3.7：回合末特性后触发被动监听 invokeTurnEnd
        engine.skill_effect_registry.invoke_turn_end(state, side_idx, state.turn);

        if state.sides[side_idx].current_pet_mut().trait_buffs.remove("羽刃_回合末脱离").is_some()
            && !state.sides[side_idx].current_pet().fainted {
            let pet = state.sides[side_idx].current_pet_mut();
            pet.pending_switch_out = true;
            pet.pending_switch_out_is_emergency = true;
            pet.pending_force_switch_opts = Some((false, true, true));
            crate::engine::skill_phase_resolver::SkillPhaseResolver::consume_pending_switch_out(
                state, engine, side_idx);
            return false;
        }

        // ── 回合末脱离检查（CORR-BATTLE-012 批D 补接，对齐 Dart
        // turn_end_phase_resolver.dart:584，激活 shouldForceSwitchAtTurnEnd
        // 死通道：奔波命/警提等）。processForceSwitch 默认参数：faint 入场 /
        // skip_new_pet_to_end=true / clears_stun=false。注：不检查 skip_to_end
        //（对齐 Dart：新换上的精灵也可能有回合末脱离特性）。
        if !state.sides[side_idx].current_pet().fainted
            && engine
                .ability_hooks
                .should_force_switch_at_turn_end(state, side_idx)
        {
            let name = state.sides[side_idx].current_pet().spec.name.clone();
            state.add_log(format!("  {name} 回合末尝试脱离战场"));
            let pet = state.sides[side_idx].current_pet_mut();
            pet.pending_switch_out = true;
            pet.pending_force_switch_opts = Some((false, true, false));
            crate::engine::skill_phase_resolver::SkillPhaseResolver::consume_pending_switch_out(
                state, engine, side_idx,
            );
            // 暂停时 pending_switch 已设置（由阶段层处理）；完成时 Dart 同样
            // 返回 false（跳过本侧后续 process_faints，与参考端一致）
            return false;
        }

        // 检查阵亡
        if engine.faint_handler.process_faints(state, &[side_idx, state.opponent_index(side_idx)]) {
            return true;
        }

        false
    }

    /// ② 状态效果 tick（光合印记 → 光合治愈持续回复 → 中毒 → 寄生 → 灼烧）。
    ///
    /// 对齐 Dart 回合末时序（用户确认）：
    /// - a. 光合印记 — 回复能量（先于伤害结算）
    /// - a2. 光合治愈持续回复 — 15% maxHp（2026-09-02 官方改版新增，剩余回合递减）
    /// - b. 中毒伤害 — 中毒印记 + 中毒状态（3%×层数 maxHp，含属性克制+偏振）
    /// - c. 寄生 — 2% maxHp（Bwiki 现行，CORR-BATTLE-012），寄生者回复等量
    /// - d. 灼烧 — 2%×层数 maxHp，层数减半（向下取整）
    /// 每个伤害源后检查阵亡 → 扣生命格 → 检查胜负。
    fn apply_side_status_ticks(state: &mut BattleState, engine: &BattleEngine, side_idx: usize) -> bool {
        // 脱离中（is_off_field）精灵不参与回合末状态 tick（CORR-BATTLE-012 补接，
        // 对齐 Dart turn_end_phase_resolver.dart:760 的 isOffField 守卫）。
        if state.sides[side_idx].current_pet().fainted
            || state.sides[side_idx].current_pet().is_off_field
            || state.sides[side_idx].skip_to_end
        {
            return false;
        }

        // a0. 延迟回复能量（ADR-305「冥暗诅咒」）：敌方下回合末一次性回 N 点，
        // 经统一回复漏斗（拦截链 + 钳 energy_cap），消费后清零。
        // 位置在光合印记之前（均为回合末回能，相对顺序待实机 [TODO·ADR-305]）。
        let delayed_gain = state.sides[side_idx].current_pet().delayed_gain_energy;
        if delayed_gain > 0 && state.sides[side_idx].current_pet()
            .trait_buffs.get("冥暗诅咒到期").copied().unwrap_or(0) <= state.turn {
            state.sides[side_idx].current_pet_mut().trait_buffs.remove("冥暗诅咒到期");
            let mut gained = 0;
            engine.ability_hooks.with_energy_and_heal_callback(state, side_idx, &mut |st| {
                gained = engine.gain_energy_with_interception(st, side_idx, delayed_gain);
            });
            state.sides[side_idx].current_pet_mut().delayed_gain_energy = 0;
            if gained > 0 {
                state.add_event(BattleEvent::SettlementEnergy {
                    pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
                    source: "delayed".into(), amount: gained,
                });
                let pet = state.sides[side_idx].current_pet();
                state.add_log(format!(
                    "  冥暗诅咒延迟回复：{} +{} 能量（{}/{}）",
                    pet.spec.name, gained, pet.energy, pet.energy_cap
                ));
            }
        }

        // a. 光合印记 — 回复能量（先于伤害结算）
        // 包裹 with_energy_and_heal_callback：注入 on_energy_gained 通知
        // （供"系统发育"等通知型特性监听光合印记的能量获得），
        // 对齐 Dart _applyPhotoMark 的实现。
        let photo_stacks = state.sides[side_idx].stacks_of(MarkType::Photo);
        if photo_stacks > 0 {
            let mut gained = 0;
            let mut name = String::new();
            let mut energy = 0;
            let mut energy_cap = 0;
            engine.ability_hooks.with_energy_and_heal_callback(state, side_idx, &mut |st| {
                gained = engine.gain_energy_with_interception(st, side_idx, photo_stacks);
                let pet = st.sides[side_idx].current_pet();
                name = pet.spec.name.clone();
                energy = pet.energy;
                energy_cap = pet.energy_cap;
            });
            if gained > 0 {
                state.add_event(BattleEvent::SettlementEnergy {
                    pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
                    source: "photo".into(), amount: gained,
                });
                state.add_log(format!(
                    "  {} 光合印记 +{} 能量 (印记:{}层, 能量:{}/{})",
                    name, gained, photo_stacks, energy, energy_cap
                ));
            }
        }

        // a2. 光合治愈持续回复（2026-09-02 官方改版：立即15% + 每回合结束15%×3回合）。
        // 精灵级字段 photosynthesis_hot_turns > 0 时每轮回复当前精灵 15% maxHp，计时独立；
        // 经拦截链结算（与共鸣阶段即时部分同通道）；换下场经 clear_trait_buffs
        // 清除（2026-09-15 用户口径：换下场即失效，再次上场不恢复）。
        if state.sides[side_idx].current_pet().photosynthesis_hot_turns > 0 {
            let heal_amount = (state.sides[side_idx].current_pet().max_hp as f64 * engine.rules().param_f64(165, 0.15)) as i32;
            let mut actual = 0;
            if heal_amount > 0 {
                engine.ability_hooks.with_energy_and_heal_callback(state, side_idx, &mut |st| {
                    actual = engine.heal_from(st, side_idx, heal_amount, false, "photosynthesis_hot");
                });
            }
            // 伪造账单和戏耍都能在回复回调中造成力竭，不能依赖下一方的结算。
            if state.sides.iter().any(|side| {
                let pet = side.current_pet();
                pet.fainted && !pet.faint_accounted
            }) {
                let owner = state.sides[side_idx].current_idx;
                if engine.faint_handler.process_faints(state, &[side_idx, 1 - side_idx]) {
                    return true;
                }
                if state.sides[side_idx].current_idx != owner || state.sides[side_idx].current_pet().fainted {
                    return false;
                }
            }
            // Duration advances once in global_cleanup, even with extra effect rounds.
            if actual > 0 {
                let pet = state.sides[side_idx].current_pet();
                state.add_log(format!(
                    "  {} 光合治愈持续回复了 {} HP（{}/{}），本轮计时 {} 回合",
                    pet.spec.name, actual, pet.current_hp, pet.max_hp, pet.photosynthesis_hot_turns
                ));
            }
        }

        // b. 中毒伤害（中毒印记 + 中毒状态，同时存在时印记先结算）
        // A synchronous replacement changes current_pet without pausing the resolver.
        // Do not apply the original occupant's remaining status queue to its substitute.
        let owner = state.sides[side_idx].current_idx;
        if Self::apply_poison_damage(state, engine, side_idx) {
            return true;
        }

        if state.sides[side_idx].current_idx != owner || state.sides[side_idx].current_pet().fainted { return false; }

        // c. 寄生
        if Self::apply_parasite_tick(state, engine, side_idx) {
            return true;
        }

        if state.sides[side_idx].current_idx != owner || state.sides[side_idx].current_pet().fainted { return false; }

        // d. 灼烧
        if Self::apply_burn_tick(state, engine, side_idx) {
            return true;
        }

        false
    }

    /// 中毒伤害统筹 — 中毒印记 + 中毒状态，同时存在时印记先。
    ///
    /// 印记是队伍级（换人不消失），状态是精灵级。两者独立结算：
    /// - 中毒印记：3%×层数 maxHp，'poison' 系属性克制 + 偏振减免
    /// - 中毒状态：3%×层数 maxHp，'poison' 系属性克制 + 偏振减免，不衰减
    ///
    /// 复方汤剂等特性通过 getPoisonTickExtraCount 增加 tick 次数，
    /// 每次独立结算（伤害、克制、阵亡检查），不修改层数。
    fn apply_poison_damage(state: &mut BattleState, engine: &BattleEngine, side_idx: usize) -> bool {
        let mark_stacks = state.sides[side_idx].stacks_of(MarkType::Poison);
        let status_stacks = state.sides[side_idx].current_pet().status_stacks(StatusType::Poison);

        if mark_stacks > 0 {
            // 中毒印记伤害（'poison' 系克制 + 偏振减免）
            let extra_count = engine.ability_hooks.get_poison_tick_extra_count(state, side_idx);
            let total_ticks = engine.rules().poison_base_ticks() + extra_count;
            for _ in 0..total_ticks {
                if state.sides[side_idx].current_pet().fainted {
                    break;
                }
                let (damage, type_modifier, modifier) = {
                    let pet = state.sides[side_idx].current_pet();
                    let type_modifier = engine.type_multiplier("poison", &pet.spec.types);
                    let modifier = engine.ability_hooks.get_incoming_damage_modifier(
                        state, side_idx, "poison", DamageSource::StatusTick, 0);
                    (poison_tick_damage(engine.rules(), pet.max_hp, mark_stacks, type_modifier, modifier), type_modifier, modifier)
                };
                let actual = state.sides[side_idx].current_pet_mut().take_damage(damage);
                let name = state.sides[side_idx].current_pet().spec.name.clone();
                state.add_log(format!(
                    "  {} 中毒印记 -{} HP (印记:{}层, HP:{}/{})",
                    name,
                    actual,
                    mark_stacks,
                    state.sides[side_idx].current_pet().current_hp,
                    state.sides[side_idx].current_pet().max_hp
                ));
                state.add_event(BattleEvent::StatusTick {
                    pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
                    status_type: "poison_mark".to_string(),
                    damage: actual,
                });
                if type_modifier != 1.0 {
                    state.add_log(format!("    (属性克制×{:.2})", type_modifier));
                }
                if modifier < 1.0 {
                    state.add_log(format!("    (偏振减免{}%)", ((1.0 - modifier) * 100.0).round()));
                }
                // 通知对手特性（耐活王等回复）
                let opponent_idx = state.opponent_index(side_idx);
                if !state.sides[opponent_idx].current_pet().fainted {
                    engine.ability_hooks.on_opponent_status_tick(
                        state, opponent_idx, side_idx, StatusType::Poison, actual);
                }
                if state.sides[side_idx].current_pet().fainted {
                    if engine.faint_handler.process_faints(state, &[side_idx, opponent_idx]) {
                        return true;
                    }
                    // The status snapshot belongs to the fainted pet.
                    return false;
                }
            }
        }

        if status_stacks > 0 && !state.sides[side_idx].current_pet().fainted {
            // 中毒状态伤害（'poison' 系克制 + 偏振减免，不衰减）
            let extra_count = engine.ability_hooks.get_poison_tick_extra_count(state, side_idx);
            let total_ticks = engine.rules().poison_base_ticks() + extra_count;
            for _ in 0..total_ticks {
                if state.sides[side_idx].current_pet().fainted {
                    break;
                }
                let (damage, type_modifier, modifier) = {
                    let pet = state.sides[side_idx].current_pet();
                    let type_modifier = engine.type_multiplier("poison", &pet.spec.types);
                    let modifier = engine.ability_hooks.get_incoming_damage_modifier(
                        state, side_idx, "poison", DamageSource::StatusTick, 0);
                    (poison_tick_damage(engine.rules(), pet.max_hp, status_stacks, type_modifier, modifier), type_modifier, modifier)
                };
                let actual = state.sides[side_idx].current_pet_mut().take_damage(damage);
                let name = state.sides[side_idx].current_pet().spec.name.clone();
                state.add_log(format!(
                    "  {} 中毒 -{} HP (HP:{}/{})",
                    name,
                    actual,
                    state.sides[side_idx].current_pet().current_hp,
                    state.sides[side_idx].current_pet().max_hp
                ));
                state.add_event(BattleEvent::StatusTick {
                    pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
                    status_type: "poison".to_string(),
                    damage: actual,
                });
                if type_modifier != 1.0 {
                    state.add_log(format!("    (属性克制×{:.2})", type_modifier));
                }
                if modifier < 1.0 {
                    state.add_log(format!("    (偏振减免{}%)", ((1.0 - modifier) * 100.0).round()));
                }
                let opponent_idx = state.opponent_index(side_idx);
                if !state.sides[opponent_idx].current_pet().fainted {
                    engine.ability_hooks.on_opponent_status_tick(
                        state, opponent_idx, side_idx, StatusType::Poison, actual);
                }
                if state.sides[side_idx].current_pet().fainted {
                    if engine.faint_handler.process_faints(state, &[side_idx, opponent_idx]) {
                        return true;
                    }
                    break;
                }
            }
        }

        false
    }

    /// 寄生 tick — 2%×层数 maxHp（CORR-BATTLE-021 裁定：层数放大，2026-10-17），
    /// 回复量等量给寄生来源方当前场上精灵（CORR-BATTLE-028，2026-10-25）。
    ///
    /// 数值口径（CORR-BATTLE-012，用户 2026-09-24 拍板：Bwiki 最新优先，
    /// 不照搬 Dart 旧数值）：Bwiki「游戏描述图鉴」现行文本「从寄生来源吸收
    /// 2%生命」——8%（Dart 旧值）→6%（本地 DESC_NOTE_CONF）→2%（Bwiki 现行）
    /// 为连续削弱链，三份静态提取均滞后。
    /// 偏振减免按 'grass' 系查询；寄生吸血量按减免后的实际伤害计算。
    /// 吸血回复走 [Self::heal_parasiter]（来源方场上精灵，经
    /// [AbilityHooks::with_energy_and_heal_callback] 包裹，戏耍可拦截）。
    fn apply_parasite_tick(state: &mut BattleState, engine: &BattleEngine, side_idx: usize) -> bool {
        let parasite_stacks = state.sides[side_idx].current_pet().status_stacks(StatusType::Parasite);
        if parasite_stacks <= 0 {
            return false;
        }
        let (damage, modifier) = {
            let pet = state.sides[side_idx].current_pet();
            let modifier = engine.ability_hooks.get_incoming_damage_modifier(
                state, side_idx, "grass", DamageSource::StatusTick, 0);
            (parasite_tick_damage(engine.rules(), pet.max_hp, parasite_stacks, modifier), modifier)
        };
        let actual = state.sides[side_idx].current_pet_mut().take_damage(damage);
        let name = state.sides[side_idx].current_pet().spec.name.clone();
        state.add_log(format!(
            "  {} 被寄生 -{} HP (HP:{}/{})",
            name,
            actual,
            state.sides[side_idx].current_pet().current_hp,
            state.sides[side_idx].current_pet().max_hp
        ));
        state.add_event(BattleEvent::StatusTick {
            pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
            status_type: "parasite".to_string(),
            damage: actual,
        });
        if modifier < 1.0 {
            state.add_log(format!("    (偏振减免{}%)", ((1.0 - modifier) * 100.0).round()));
        }
        let opponent_idx = state.opponent_index(side_idx);
        if !state.sides[opponent_idx].current_pet().fainted {
            engine.ability_hooks.on_opponent_status_tick(
                state, opponent_idx, side_idx, StatusType::Parasite, actual);
        }
        // 寄生吸血：回复给寄生来源方当前场上精灵（CORR-BATTLE-028）。
        // 来源主动换下时治疗当前在场者；力竭空位没有治疗对象。
        // 目标恒在场上 → 统一包裹 with_energy_and_heal_callback 注入 on_before_heal
        // 回调，使"戏耍"等回复拦截特性对寄生吸血生效。
        let parasited_by = state.sides[side_idx]
            .current_pet()
            .status_effects
            .iter()
            .find(|s| s.r#type == StatusType::Parasite)
            .and_then(|s| s.parasited_by.clone());
        if let Some(source_id) = parasited_by {
            Self::heal_parasiter(state, engine, &source_id, actual);
        }
        if state.sides[side_idx].current_pet().fainted {
            return engine.faint_handler.process_faints(state, &[side_idx, opponent_idx]);
        }
        false
    }

    /// 找到寄生来源并回复等量 HP。
    ///
    /// 口径（2026-10-25 用户裁定，CORR-BATTLE-028）：吸血回复给「寄生来源所在方
    /// **当前场上**的精灵」——治疗对象是场上个体，不是固定回给施加者本身。
    /// 施加者已换下（或已阵亡）时，由接替上场的精灵获得回复。
    /// 因目标恒在场上，统一经 [AbilityHooks::with_energy_and_heal_callback] 注入
    /// 拦截链，使"戏耍"可拦截吸血回复并转为对敌方伤害。
    fn heal_parasiter(state: &mut BattleState, engine: &BattleEngine, parasited_by_id: &str, amount: i32) {
        if amount <= 0 {
            return;
        }
        // 先按来源个体定位所属方（不要求该个体仍存活/在场）
        let Some(side_idx) = (0..2).find(|&i| {
            state.sides[i].pets.iter().any(|p| p.spec.id == parasited_by_id)
        }) else {
            return;
        };
        if state.sides[side_idx].current_pet().fainted {
            return;
        }
        engine.ability_hooks.with_energy_and_heal_callback(state, side_idx, &mut |st| {
            let healed = engine.heal_from(st, side_idx, amount, true, "parasite");
            let pet = st.sides[side_idx].current_pet();
            if healed > 0 {
                st.add_log(format!(
                    "  {} 吸血 +{} HP (HP:{}/{})",
                    pet.spec.name, healed, pet.current_hp, pet.max_hp
                ));
            } else {
                // 被戏耍等特性拦截（回复转为对敌方伤害）
                st.add_log(format!(
                    "  {} 吸血被特性拦截 (HP:{}/{})",
                    pet.spec.name, pet.current_hp, pet.max_hp
                ));
            }
        });
    }

    /// 仅触发灼烧伤害及监听。充分燃烧在行动时调用，层数只在回合末衰减。
    pub(crate) fn burn_damage_now(state: &mut BattleState, engine: &BattleEngine, side_idx: usize) -> i32 {
        let burn_stacks = state.sides[side_idx].current_pet().status_stacks(StatusType::Burn);
        if burn_stacks <= 0 {
            return 0;
        }
        let (damage, type_modifier, modifier) = {
            let pet = state.sides[side_idx].current_pet();
            let type_modifier = engine.type_multiplier("fire", &pet.spec.types);
            let modifier = engine.ability_hooks.get_incoming_damage_modifier(
                state, side_idx, "fire", DamageSource::StatusTick, 0);
            (burn_tick_damage(engine.rules(), pet.max_hp, burn_stacks, type_modifier, modifier), type_modifier, modifier)
        };
        let actual = state.sides[side_idx].current_pet_mut().take_damage(damage);
        let name = state.sides[side_idx].current_pet().spec.name.clone();
        state.add_log(format!(
            "  {} 灼烧 -{} HP ({}层, HP:{}/{})",
            name,
            actual,
            burn_stacks,
            state.sides[side_idx].current_pet().current_hp,
            state.sides[side_idx].current_pet().max_hp
        ));
        state.add_event(BattleEvent::StatusTick {
            pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
            status_type: "burn".to_string(),
            damage: actual,
        });
        if type_modifier != 1.0 {
            state.add_log(format!("    (属性克制×{:.2})", type_modifier));
        }
        if modifier < 1.0 {
            state.add_log(format!("    (偏振减免{}%)", ((1.0 - modifier) * 100.0).round()));
        }
        let opponent_idx = state.opponent_index(side_idx);
        if !state.sides[opponent_idx].current_pet().fainted {
            engine.ability_hooks.on_opponent_status_tick(
                state, opponent_idx, side_idx, StatusType::Burn, actual);
        }
        burn_stacks
    }

    fn apply_burn_tick(state: &mut BattleState, engine: &BattleEngine, side_idx: usize) -> bool {
        let burn_stacks = Self::burn_damage_now(state, engine, side_idx);
        if burn_stacks == 0 { return false; }
        let opponent_idx = state.opponent_index(side_idx);

        // 层数减半（向下取整），onBurnTick 钩子可修改衰减结果
        let default_decayed = burn_stacks / engine.rules().burn_decay_divisor();
        let mut new_stacks = engine.ability_hooks.on_burn_tick(state, side_idx, burn_stacks, default_decayed);
        let active = |name: &str| state.sides.iter().any(|side| !side.current_pet().fainted
            && side.current_pet().spec.trait_name.as_deref() == Some(name));
        if active("煤渣草") { new_stacks = burn_stacks * engine.rules().param_i32(485, 2); }
        if new_stacks < burn_stacks && active("焰色反应") && !state.sides[side_idx].current_pet().fainted {
            state.sides[side_idx].current_pet_mut().add_status(StatusType::Poison, burn_stacks - new_stacks);
        }
        if new_stacks <= 0 {
            let pet = state.sides[side_idx].current_pet_mut();
            pet.status_effects.retain(|s| s.r#type != StatusType::Burn);
            state.add_log(format!("    → {} 灼烧已清除", state.sides[side_idx].current_pet().spec.name));
            state.add_event(BattleEvent::StatusCleared {
                pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
            });
        } else {
            let pet = state.sides[side_idx].current_pet_mut();
            if let Some(burn) = pet.status_effects.iter_mut().find(|s| s.r#type == StatusType::Burn) {
                burn.stacks = new_stacks;
            }
            state.add_log(format!("    → {} 灼烧衰减至 {} 层", state.sides[side_idx].current_pet().spec.name, new_stacks));
        }

        if state.sides[side_idx].current_pet().fainted {
            return engine.faint_handler.process_faints(state, &[side_idx, opponent_idx]);
        }
        false
    }

    /// ③ 天气效果 tick + 冻毙检查。
    ///
    /// 对齐官方现行文本：
    /// - a. 天气效果（雪天：场上精灵 +2 层冻结；雷鸣：双方当前精灵 +1 层引电
    ///   → 2 层即爆发检测，DBT-ENGINE-010 收敛）
    /// - b. 冻毙检查（currentHp < maxHp × stacks / 20 时阵亡，每层 5% 斩杀线）
    /// 冻毙检查始终执行（不依赖天气），因冻结可能由技能施加。
    fn apply_side_weather(state: &mut BattleState, engine: &BattleEngine, side_idx: usize) -> bool {
        // 脱离中（is_off_field）精灵不受天气 tick/冻毙检查（CORR-BATTLE-012 补接，
        // 对齐 Dart turn_end_phase_resolver.dart:1139 的 isOffField 守卫）。
        if state.sides[side_idx].current_pet().fainted
            || state.sides[side_idx].current_pet().is_off_field
            || state.sides[side_idx].skip_to_end
        {
            return false;
        }

        // a. 天气效果（雪天加冻结层；雷鸣加引电层+爆发检测）
        if state.weather != Weather::None && state.weather_turns > 0 {
            match state.weather {
                Weather::Snow => {
                    let pet_name = state.sides[side_idx].current_pet().spec.name.clone();
                    // 环天顶弧（S5/ADR-202 B3）：雪天回合末冻结替换钩子——持有者一侧
                    // 「不会获得冻结，而是获得 3 层星陨印记」（DBT-ENGINE-028 待实测口径，
                    // 先按直读语义：仅替换持有者当前精灵这一侧的冻结获取）。
                    if let Some(meteor) = engine
                        .ability_hooks
                        .snow_freeze_replacement_mark_stacks(state, side_idx)
                    {
                        state.apply_mark(side_idx, MarkType::Meteor, meteor);
                        state.add_event(BattleEvent::MarkApplied {
                            player_id: state.sides[side_idx].player_id().to_string(),
                            mark_type: crate::engine::effect_context::mark_type_str(MarkType::Meteor)
                                .to_string(),
                            stacks: meteor,
                        });
                        state.add_log(format!(
                            "  [环天顶弧] {} 不受雪天冻结，改为获得 {} 层星陨印记",
                            pet_name, meteor
                        ));
                        return false;
                    }
                    // 统一施加漏斗（CORR-BATTLE-012）：冰系精灵免疫冻结
                    // （官方 desc_3007「冰系精灵免疫此效果」），免疫时漏斗记日志。
                    let added = engine.rules().snow_freeze_stacks();
                    let applied = crate::engine::effect_context::apply_status_checked(
                        state, side_idx, StatusType::Freeze, added,
                    );
                    if applied {
                        let stacks = state.sides[side_idx].current_pet().status_stacks(StatusType::Freeze);
                        state.add_log(format!(
                            "  {} 受雪天影响，冻结+{} (层数:{})",
                            pet_name, added, stacks
                        ));
                        state.add_event(BattleEvent::StatusApplied {
                            pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
                            status_type: "freeze".to_string(),
                            stacks,
                        });
                    }
                }
                Weather::Thunder => {
                    // 官方现行文本（Bwiki desc_3021，2026-09-24 核对；DBT-ENGINE-010 收敛）：
                    // 「天气为雷鸣时，双方每回合结束获得1层引电。（电系精灵免疫此效果）」。
                    // 免疫语义按用户 2026-07-25 拍板口径：电系免疫的是爆发伤害，
                    // 层数仍累积/消耗（2 层即爆，爆发检测与技能施加同走
                    // apply_induction_burst_if_due 单点）。
                    let pet_name = state.sides[side_idx].current_pet().spec.name.clone();
                    // 集中化施加漏斗（印记替换/吟游之弦共存策略统一收口，
                    // 同 EffectContext::add_mark；回合末无 EffectContext，直呼同构三步）。
                    state.apply_mark(side_idx, MarkType::ElectricInduction, engine.rules().param_i32(705, 1));
                    state.add_event(BattleEvent::MarkApplied {
                        player_id: state.sides[side_idx].player_id().to_string(),
                        mark_type: crate::engine::effect_context::mark_type_str(
                            MarkType::ElectricInduction,
                        )
                        .to_string(),
                        stacks: engine.rules().param_i32(705, 1),
                    });
                    let stacks = state.sides[side_idx].stacks_of(MarkType::ElectricInduction);
                    state.add_log(format!("  {} 受雷鸣影响，引电+{v0} (层数:{})",
                        pet_name, stacks,
                v0 = engine.rules().param_i32(705, 1)));
                    crate::engine::mark_effect_resolver::MarkEffectResolver::apply_induction_burst_if_due(
                        state, side_idx,
                    );
                    if state.sides[side_idx].current_pet().fainted {
                        let opponent_idx = state.opponent_index(side_idx);
                        return engine
                            .faint_handler
                            .process_faints(state, &[side_idx, opponent_idx]);
                    }
                }
                _ => {
                    // 其他天气无回合末 tick 效果（沙暴/雨天的能耗/威力修正走技能结算路径）
                }
            }
        }

        // b. 冻毙检查（CORR-BATTLE-011 补充边界：HP **低于**死亡线即阵亡，
        // 官方文本「低于冻结比例，则力竭」；`<` 边界与施加时/受伤后两检查点
        // 经 check_freeze_death_line 三处统一——有意区别于 Dart 的 `<=`）
        let freeze_stacks = state.sides[side_idx].current_pet().status_stacks(StatusType::Freeze);
        if freeze_stacks > 0 {
            let current_hp = state.sides[side_idx].current_pet().current_hp;
            let killed = {
                let pet = state.sides[side_idx].current_pet_mut();
                pet.check_freeze_death_line()
            };
            if killed {
                let actual = current_hp;
                let name = state.sides[side_idx].current_pet().spec.name.clone();
                state.add_log(format!(
                    "  {} 冻毙！-{} HP (HP:{}/{})",
                    name,
                    actual,
                    state.sides[side_idx].current_pet().current_hp,
                    state.sides[side_idx].current_pet().max_hp
                ));
                state.add_event(BattleEvent::StatusTick {
                    pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
                    status_type: "freeze".to_string(),
                    damage: actual,
                });
                // 通知对手特性
                let opponent_idx = state.opponent_index(side_idx);
                if !state.sides[opponent_idx].current_pet().fainted {
                    engine.ability_hooks.on_opponent_status_tick(
                        state, opponent_idx, side_idx, StatusType::Freeze, actual);
                }
                if state.sides[side_idx].current_pet().fainted {
                    return engine.faint_handler.process_faints(state, &[side_idx, opponent_idx]);
                }
            }
        }

        false
    }

    /// 2.5.3.5 眩晕清除（对齐 Dart _applyStunClear）。
    ///
    /// 时序：天气tick（2.5.3）之后、过载回路返场（2.5.4）之前。
    ///
    /// 清除条件（两者同时满足）：
    /// - [PetBattleState::stun_clear_eligible_this_turn] == true（参与本回合技能结算）
    /// - [StatusType::Stun] > 0（当前处于眩晕状态）
    ///
    /// 资格标志设置规则（已在 battle_engine 回合开始 / faint_handler 中实现）：
    /// - 回合开始时（2.6）在场的精灵 → true（battle_engine.rs 重置时设置）
    /// - 紧急脱离语义路径换上的精灵 → true（faint_handler processForceSwitch 中设置）
    /// - 非紧急脱离语义路径换上的精灵 → false（需下回合 2.6 重置）
    ///
    /// 阵亡精灵跳过。不重置 stun_clear_eligible_this_turn（对齐 Dart，
    /// 该标志在回合开始时由 battle_engine 统一重写，无需在此消费）。
    fn apply_side_stun_clear(state: &mut BattleState, side_idx: usize) {
        // 先判断是否满足清除条件（不可变借用结束后再可变借用）
        let should_clear = {
            let pet = state.sides[side_idx].current_pet();
            !pet.fainted
                && pet.stun_clear_eligible_this_turn
                && pet.status_stacks(StatusType::Stun) > 0
        };
        if should_clear {
            // 清除眩晕状态（可变借用，retain 后释放）
            let name = {
                let pet = state.sides[side_idx].current_pet_mut();
                pet.status_effects.retain(|s| s.r#type != StatusType::Stun);
                pet.spec.name.clone()
            };
            state.add_log(format!("  {} 眩晕解除（回合末结算）", name));
            state.add_event(BattleEvent::StatusCleared {
                pet_id: state.sides[side_idx].current_pet().spec.id.clone(),
            });
        }
    }

    /// ① 脱离返场（过载回路/集中/踏雷返场，2.5.3.5 眩晕清除之后）。
    ///
    /// 处理 [PetBattleState::pending_return_this_turn] == true 的精灵
    /// （分离式脱离：脱离在技能阶段、返场在本回合末）。
    ///
    /// 两条路径（对齐 Dart `_applyPendingReturn`）：
    /// - `pending_detached_switch_in == true` → 完整入场（performDetachedSwitchIn）：
    ///   触发 on_switch_in（Active，对方响应特性如"抓到你了"）+ 入场印记
    ///   （棘刺/降灵）+ `_activeSwitchEntry`（迅捷入场标记）+ burstEntryTurn +
    ///   invoke_initial_entry（落雷等叠加威力）+ 阵亡检查
    /// - `false` → 简单返场（仅清标记 + 日志；被「远程访问」强制返场时走此路径）
    ///
    /// 清除标记：is_off_field / pending_return_this_turn / pending_detached_switch_in
    ///
    /// 返回 true 表示入场效果导致阵亡并已分胜负。
    fn apply_pending_return(state: &mut BattleState, engine: &BattleEngine, side_idx: usize) -> bool {
        // 仅检查 fainted，不检查 skip_to_end：
        // 新换上的精灵如有待返场状态也应正常处理（对齐 Dart）。
        if state.sides[side_idx].current_pet().fainted {
            return false;
        }
        let turn = state.turn;
        let pet = state.sides[side_idx].current_pet_mut();
        if pet.reboot_until.is_some_and(|end| turn <= end) && pet.reboot_last != Some(turn) {
            pet.reboot_last = Some(turn);
            state.add_log("  [重启] 回合末返场".to_owned());
            return crate::engine::switch_phase_resolver::SwitchPhaseResolver::perform_instant_switch_out_and_in(
                state, engine, side_idx);
        }
        if !state.sides[side_idx].current_pet().pending_return_this_turn {
            return false;
        }

        // 入场方式（对齐 Dart _applyPendingReturn）：
        // - pending_detached_switch_in = true → 完整入场流程（performDetachedSwitchIn）
        // - false → 简单返场（仅清标记 + 日志；当前无技能走此路径）
        let detached_full_entry = state.sides[side_idx]
            .current_pet()
            .pending_detached_switch_in;
        // 先清空脱离标记（无论返场方式如何，返场后精灵不再脱离）
        let name = state.sides[side_idx].current_pet().spec.name.clone();
        {
            let pet = state.sides[side_idx].current_pet_mut();
            pet.is_off_field = false;
            pet.pending_return_this_turn = false;
            pet.pending_detached_switch_in = false;
        }
        if detached_full_entry {
            state.add_log(format!("  {} 返场回到战场（入场阶段）", name));
        } else {
            state.add_log(format!("  {} 返场回到战场", name));
        }

        // [TODO] 完整入场流程：当前最小实现（见方法注释）。
        // 触发入场特性（entryType = active，触发对方响应特性）
        let current_idx = state.sides[side_idx].current_idx;
        engine.ability_hooks.on_switch_in(state, side_idx, current_idx, EntryType::Active);
        if detached_full_entry {
            // 完整入场专属（对齐 Dart performDetachedSwitchIn → _performSwitchInPhase）：
            // 迅捷入场标记 + 迸发入场回合（简单返场不设）
            state.sides[side_idx]
                .current_pet_mut()
                .trait_buffs
                .insert("_activeSwitchEntry".to_string(), 1);
            state.sides[side_idx].current_pet_mut().burst_entry_turn = state.turn;
        }
        // 被动监听技能入场钩子（落雷等在入场时叠加威力）
        engine.skill_effect_registry.invoke_initial_entry(state, side_idx, state.turn);

        // 分离式脱离返场按普通换人口径结算入场印记（CORR-BATTLE-012 接线，
        // 对齐 Dart _applyPendingReturn → performDetachedSwitchIn →
        // applySwitchInMarks；棘刺致死由下方 process_faints 接管）
        crate::engine::mark_effect_resolver::MarkEffectResolver::apply_switch_in_marks(
            state, side_idx,
        );

        // 检查阵亡（入场效果可能致死）
        if engine.faint_handler.process_faints(state, &[side_idx, state.opponent_index(side_idx)]) {
            return true;
        }
        false
    }

    /// 回合末「场下精灵替换上场」（对齐 Dart `TurnEndPhaseResolver._applyBenchSwitchIn`）。
    ///
    /// 触发链：`AbilityHooks::check_bench_switch_in_at_turn_end`（遍历场下存活精灵，
    /// 查各特性 `should_switch_in_at_turn_end`，如「星地善良」：场上精灵能量为 0）
    /// → 命中则走**强制换人**流程（faint 入场语义：`trigger_full_entry=false` +
    /// `skip_new_pet_to_end=true`，对齐参考端"不触发 onSwitchOut/主动入场、
    /// 不应用入场印记、触发 onFaintSwitchIn、新精灵本回合剩余阶段跳过"）。
    ///
    /// 时序：所有回合末效果（状态 tick + 天气 tick）之后、全局清理之前。
    /// 返回 true = 已处理阵亡（调用方按回合末循环约定重入/暂停）。
    fn apply_bench_switch_in(
        state: &mut BattleState,
        engine: &BattleEngine,
        side_idx: usize,
    ) -> bool {
        if state.sides[side_idx].skip_to_end || state.sides[side_idx].current_pet().fainted {
            return false;
        }
        let Some(bench_idx) = engine
            .ability_hooks
            .check_bench_switch_in_at_turn_end(state, side_idx)
        else {
            return false;
        };
        if bench_idx == state.sides[side_idx].current_idx
            || bench_idx >= state.sides[side_idx].pets.len()
        {
            return false;
        }
        let old_name = state.sides[side_idx].current_pet().spec.name.clone();
        let new_name = state.sides[side_idx].pets[bench_idx].spec.name.clone();
        state.add_log(format!(
            "  [回合末换人] {} 能量为 0，{} 自动替换上场",
            old_name, new_name
        ));
        engine.faint_handler.complete_force_switch(
            state,
            side_idx,
            bench_idx,
            false, // trigger_full_entry=false：faint 入场语义（不触发主动入场链）
            true,  // skip_new_pet_to_end=true：新精灵本回合剩余阶段跳过
            false, // clears_stun_eligibility=false
        );
        engine
            .faint_handler
            .process_faints(state, &[side_idx, state.opponent_index(side_idx)])
    }

    /// 全局清理（天气回合递减、技能冷却递减等）。
    fn global_cleanup(state: &mut BattleState) {
        for side in &mut state.sides {
            let pet = side.current_pet_mut();
            pet.photosynthesis_hot_turns = (pet.photosynthesis_hot_turns - 1).max(0);
            pet.trait_buffs.remove("奔波命");
        }
        // 天气回合 -1
        if state.weather != crate::models::battle_state::Weather::None && state.weather_turns > 0 {
            state.weather_turns -= 1;
            if state.weather_turns <= 0 {
                state.add_log(format!("  天气已结束"));
                state.weather = crate::models::battle_state::Weather::None;
                state.add_event(BattleEvent::WeatherChanged {
                    weather: "none".to_string(),
                    turns: 0,
                });
            }
        }

        // 技能冷却每回合末递减（提取为公开单点，供回合末与测试共用）
        for (i, lock) in std::mem::take(&mut state.phase_context.locks_at_switch).into_iter().enumerate() {
            match lock {
                Some((slot, n)) => {
                    let side = &mut state.sides[i];
                    if side.current_idx == slot && side.current_pet().switch_lock_turns == n {
                        side.current_pet_mut().switch_lock_turns -= 1;
                    }
                }
                None => {
                    // 本回合技能阶段新施加的禁足（石锁/流沙/矿物置换）：游戏把
                    // 施加回合算作第 1 回合（869382 T11 石锁 → T12/T13 禁足，
                    // T14 已可换人；旧实现 T11 末不减 ⇒ T14 仍剩 1 回合被误拦，
                    // 连带缺回合末钩子）。此处对“换人阶段后才获得”的 lock 当回合末递减。
                    let side = &mut state.sides[i];
                    if side.current_pet().switch_lock_turns > 0 {
                        side.current_pet_mut().switch_lock_turns -= 1;
                    }
                }
            }
        }
        Self::tick_skill_cooldowns(state);

        // 共鸣魔法冷却每回合末递减（对齐 Dart `turn_end_phase_resolver.dart:378-383`：
        // 「使用后设 3 → 本回合末 -1=2 → 第2回合末 1 → 第3回合末 0（第4回合可再用）」）。
        // 旧实现只在 `resonance_phase_resolver` 写入、**全仓无递减** ⇒ 愿力强化用一次后
        // `usable` 永久为 false、合法动作永久缺席（ADR-451 修正 / 2026-12-03）。
        // 与技能冷却不同：共鸣冷却**当回合末即递减**（不跳过施加回合），这是参考端口径。
        for side in &mut state.sides {
            if side.resonance_cooldown > 0 {
                side.resonance_cooldown -= 1;
            }
        }

        // 回合级减伤倍率清零（对齐 Dart turn_end：`incomingDamageMultiplierThisTurn = null`）。
        // 防御技能减伤仅在本回合剩余行动内生效（回合末清除，不能跨回合残留）。
        // 同批：无畏之心「减免转回复」与听桥/硬门「受击反击」均为回合级，一并清零。
        for side in &mut state.sides {
            for pet in &mut side.pets {
                pet.incoming_damage_multiplier_this_turn = None;
                pet.reduction_to_heal_this_turn = false;
                pet.counter_damage_on_hit = None;
            }
        }

        // 限时 buffs duration 递减（对齐 Dart tickDurations，阶段6.1）：
        // 双方所有非阵亡精灵的 buffs / permanent_buffs / permanent_debuffs
        // 三通道中带 duration 的 BuffEntry -1，归 0 时移除该 buff。
        // duration = None（永久）不递减。
        // 场下非阵亡精灵也需递减（duration 应跨回合计时，即使精灵换到场下）。
        for side in &mut state.sides {
            for pet in &mut side.pets {
                if pet.fainted {
                    continue;
                }
                for map in [
                    &mut pet.buffs,
                    &mut pet.permanent_buffs,
                    &mut pet.permanent_debuffs,
                ] {
                    let mut expired = Vec::new();
                    for (key, entry) in map.iter_mut() {
                        if let Some(d) = &mut entry.duration {
                            *d -= 1;
                            if *d <= 0 {
                                expired.push(key.clone());
                            }
                        }
                    }
                    for key in expired {
                        map.remove(&key);
                    }
                }
            }
        }

        // SkillOverride.duration 递减（对齐 Dart tickSkillOverrideDurations，阶段6.2）：
        // 双方所有非阵亡精灵的 skill_overrides 中带 duration 的覆写 -1，
        // 归 0 时清空 timed_cost_delta（仅清空定时字段，保留永久 cost_delta 等）。
        // 用于操控/激怒等"3回合限制"技能自动过期。
        // 场下非阵亡精灵也需递减（skill_overrides 上的 duration 应跨回合计时）。
        for side in &mut state.sides {
            for pet in &mut side.pets {
                if pet.fainted {
                    continue;
                }
                for override_entry in pet.skill_overrides.values_mut() {
                    override_entry.tick();
                }
            }
        }

        // 阶段3.16-20：技能变形（借用/取念/复写）回合末清空（对齐 Dart
        // turn_end_phase_resolver 3.16-20，审计 P0-10）。
        // Temporary discounts are attached to the slot, never to permanent overrides.
        for side in &mut state.sides {
            for pet in &mut side.pets {
                pet.vacant_morph_slots = 0;
                // Only the paid charge survives. Other slots draw normally next turn.
                if let (Some(slot), Some(map)) = (pet.charging_skill_index, &mut pet.skill_morphs) {
                    map.retain(|k, _| *k == slot);
                    if map.is_empty() { pet.skill_morphs = None; }
                } else {
                    pet.skill_morphs = None;
                }
            }
        }

        // 回合级字段清除
        for side in &mut state.sides {
            for pet in &mut side.pets {
                pet.pending_switch_out = false;
                pet.pending_switch_out_is_emergency = false;
                pet.retain_hp_this_turn = false;
                pet.next_skill_no_charge = false;
                pet.incoming_damage_multiplier_this_turn = None;

                // 入梦"下回合能量回复减少量"：回合末执行"待生效 → 生效"提升与自动清除。
                // - 施加回合（待生效 > 0）：提升为生效值 → 敌方下回合所有 gain_energy 扣减；
                // - 生效回合结束（待生效 == 0）：赋值 0 自动清除（一次性）。
                pet.next_turn_energy_recovery_delta =
                    pet.pending_energy_recovery_delta_next_turn;
                pet.pending_energy_recovery_delta_next_turn = 0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::battle_engine::BattleEngine;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn create_test_state() -> BattleState {
        let mut sides = Vec::with_capacity(2);
        for side_idx in 0..2 {
            let spec = BattlePetSpec {
                id: format!("pet_{}", side_idx),
                name: format!("测试精灵{}", side_idx),
                types: vec!["normal".to_string()],
                skills: vec![BattleSkillSpec {
                    id: format!("skill_{}", side_idx),
                    name: "撞击".to_string(),
                    power: 40,
                    r#type: "normal".to_string(),
                    category: "physical".to_string(),
                    energy_cost: 2,
                    ..Default::default()
                }],
                ..Default::default()
            };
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

    fn engine() -> BattleEngine {
        BattleEngine::new(None, None, |_attack_type, _defender_types| 1.0)
    }

    fn engine_with_traits() -> BattleEngine {
        BattleEngine::new(
            Some(Box::new(crate::abilities::TraitAwareHooks::new(
                crate::abilities::TraitRegistry::default_registry(),
            ))),
            None,
            |_attack_type, _defender_types| 1.0,
        )
    }

    #[test]
    fn nested_contexts_keep_their_own_rules() {
        use crate::abilities::{TraitAwareHooks, TraitRegistry};
        use crate::engine::effect_context::EffectContext;
        use crate::engine::skill_effect_handler::SkillEffectHandler;
        use crate::models::battle_skill_spec::BattleSkillSpec;
        use std::sync::Arc;

        struct Probe;
        impl crate::abilities::r#trait::Trait for Probe {
            fn on_turn_end(&self, ctx: &mut dyn EffectContext, _: usize) {
                assert_eq!(ctx.battle_rules().version(), Some("outer"));
                let nested = engine_with_traits().with_rules(Arc::new(
                    crate::balance::sample("inner", 4, "", 0.0, 0),
                ));
                assert_eq!(nested.rules().snow_freeze_stacks(), 4);
                assert_eq!(ctx.snow_freeze_stacks(), 7);
                ctx.add_log("outer-hook".into());
            }
        }
        impl crate::abilities::skill_effect::SkillEffect for Probe {
            fn apply_status_effect(&self, ctx: &mut dyn EffectContext, _: usize, _: &BattleSkillSpec) {
                assert_eq!(ctx.battle_rules().version(), Some("outer"));
                assert_eq!(ctx.snow_freeze_stacks(), 7);
                ctx.add_log("outer-skill".into());
            }
        }
        let hooks = || {
            let mut registry = TraitRegistry::new();
            registry.register("probe", Box::new(Probe));
            Box::new(TraitAwareHooks::new(registry))
        };
        let mut engine = BattleEngine::new(
            Some(hooks()),
            Some(crate::engine::faint_handler::FaintHandler::new(hooks())),
            |_, _| 1.0,
        ).with_rules(Arc::new(crate::balance::sample("outer", 7, "", 0.0, 0)));
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().spec.trait_name = Some("probe".into());
        engine.ability_hooks.on_turn_end(&mut state, 0);
        engine.faint_handler.ability_hooks.on_turn_end(&mut state, 0);
        let skill = BattleSkillSpec::willpower_strike("probe".into(), "ice", 1, 1);
        engine.skill_effect_registry.register(&skill.name, Box::new(Probe));
        SkillEffectHandler::handle_status_effect(&mut state, &engine.skill_effect_registry, 0, &skill);
        assert_eq!(state.log.iter().filter(|s| s.as_str() == "outer-hook").count(), 2);
        assert!(state.log.iter().any(|s| s == "outer-skill"));
    }

    #[test]
    fn array_bound_pet_and_preview_use_same_threshold_after_restore() {
        use crate::parameters::{Parameters, SCHEMA};
        use crate::abilities::trait_speed_preview::trait_speed_bonus_preview_with_rules;
        use std::sync::Arc;
        let (mut ints, rates) = crate::parameters::tests::inputs();
        for (key, value) in [("status.freeze_percent", 13), ("alert.speed", 42),
                             ("SkillEffectRegistry.default_registry.毒针.1", 7)] {
            ints.iter_mut().find(|r| r.0 == key).unwrap().1 = value;
        }
        let params = Parameters::load(SCHEMA, &ints, &rates).unwrap();
        let rules = Arc::new(crate::balance::sample("pet", 2, "", 0.0, 0)
            .with_parameters(params).unwrap());
        let engine = engine_with_traits().with_rules(rules.clone());
        let mut state = create_test_state();
        state.weather = Weather::Snow;
        state.weather_turns = 2;
        let pet = state.sides[0].current_pet_mut();
        pet.max_hp = 100;
        pet.current_hp = 100;
        engine.bind_state_parameters(&mut state);
        let preview = crate::status_preview::preview_status_settlement(&state, &engine, 0, None);
        assert_eq!(preview.freeze.line_after_weather, 26);
        TurnEndPhaseResolver::apply_side_weather(&mut state, &engine, 0);
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.freeze_death_floor(), 26);
        assert_eq!(trait_speed_bonus_preview_with_rules("哨兵", &rules)[0].flat_value, Some(42));
        let mut poison = create_test_state();
        let spec = crate::models::battle_skill_spec::BattleSkillSpec {
            name: "毒针".into(), ..Default::default()
        };
        crate::engine::skill_effect_handler::SkillEffectHandler::handle_after_damage(
            &mut poison, &engine.skill_effect_registry, 0, 1, &spec,
            &crate::models::damage_result::DamageResult::new(0, 0, 0, 1.0, 1, 0),
        );
        assert_eq!(poison.sides[1].current_pet().status_stacks(StatusType::Poison), 7);
        let bytes = serde_json::to_vec(&state).unwrap();
        let mut restored: BattleState = serde_json::from_slice(&bytes).unwrap();
        assert!(restored.sides[0].current_pet().parameter_source.is_none());
        engine.bind_state_parameters(&mut restored);
        assert_eq!(restored.sides[0].current_pet().freeze_death_floor(), 26);
        engine_with_traits().bind_state_parameters(&mut restored);
        assert_eq!(restored.sides[0].current_pet().freeze_death_floor(), 10);
    }

    #[test]
    fn named_status_amounts_reach_skills_counters_and_traits() {
        use crate::balance::{sample, STATUS_FIELDS};
        use crate::engine::skill_effect_handler::SkillEffectHandler;
        use crate::models::battle_skill_spec::BattleSkillSpec;
        use crate::models::damage_result::DamageResult;
        let base = || sample("status", 2, "", 0.0, 0);
        let mut rows = std::array::from_fn::<_, { STATUS_FIELDS.len() }, _>(|i| {
            (STATUS_FIELDS[i], 11 + i as i32)
        });
        assert!(base().with_status_amounts(&rows[1..]).is_err());
        let id = base().with_status_amounts(&rows).unwrap().identity();
        assert_ne!(base().identity().layout, id.layout);
        let mut invalid = rows;
        invalid[0].1 = 0;
        assert!(base().with_status_amounts(&invalid).is_err());
        invalid[0] = rows[1];
        assert!(base().with_status_amounts(&invalid).is_err());
        rows.reverse();
        let rules = base().with_status_amounts(&rows).unwrap();
        assert_eq!(rules.identity(), id);
        let custom = engine_with_traits().with_rules(std::sync::Arc::new(rules));
        let legacy = engine_with_traits();
        for (name, kind, old, new) in [
            ("冰点", StatusType::Freeze, 5, 11),
            ("引燃", StatusType::Burn, 10, 13),
            ("毒孢子", StatusType::Poison, 5, 14),
            ("打喷嚏", StatusType::Freeze, 1, 15),
            ("孢子", StatusType::Parasite, 3, 16),
        ] {
            for (engine, expected) in [(&legacy, old), (&custom, new), (&legacy, old)] {
                let mut state = create_test_state();
                let spec = BattleSkillSpec { name: name.into(), ..Default::default() };
                let registry = &engine.skill_effect_registry;
                SkillEffectHandler::handle_status_effect(&mut state, registry, 0, &spec);
                assert_eq!(state.sides[1].current_pet().status_stacks(kind), expected, "{name}");
                assert_eq!(state.sides[0].current_pet().status_stacks(kind), 0);
                if name == "冰点" {
                    SkillEffectHandler::handle_counter_success(&mut state, registry, 0, 1,
                        &spec, &DamageResult::new(0, 0, 0, 1.0, 1, 0));
                    let extra = if expected == old { 5 } else { 12 };
                    assert_eq!(state.sides[1].current_pet().status_stacks(kind), expected + extra);
                }
            }
        }
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().spec.trait_name = Some("冰封".into());
        custom.dispatch_turn_start(&mut state, 0);
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Freeze), 17);
    }


    #[test]
    fn matrix_identity_and_burn_preview_follow_the_battle() {
        use damage_core::ElementType;
        use crate::balance::BattleRules;
        let ints = [(BattleRules::SNOW_KEY, 2), ("status.burn_decay_divisor", 2),
            ("status.poison_base_ticks", 1)];
        let rates = [("status.burn_tick_damage", 0.05), ("status.poison_tick_damage", 0.03),
            ("status.parasite_tick_damage", 0.02)];
        let mut rows: Vec<_> = ElementType::ALL.into_iter().flat_map(|a|
            ElementType::ALL.into_iter().map(move |d| (a, d, 1.0))).collect();
        let load = |rows: &[(ElementType, ElementType, f64)]|
            BattleRules::load_with_matrix("v", BattleRules::MATRIX_LAYOUT, &ints, &rates, rows);
        assert!(load(&rows[1..]).is_err());
        assert!(BattleRules::load("v", BattleRules::MATRIX_LAYOUT, &ints, &rates).is_err());
        let first = load(&rows).unwrap();
        let id = first.identity();
        rows.reverse();
        assert_eq!(id, load(&rows).unwrap().identity());
        rows.iter_mut().find(|r| r.0 == ElementType::Fire && r.1 == ElementType::Normal).unwrap().2 = 1.5;
        let second = load(&rows).unwrap();
        assert_eq!(id.layout, second.identity().layout);
        assert!(second.verify("v", id).is_err());
        let run = |engine: &BattleEngine| {
            let mut state = create_test_state();
            state.sides[0].current_pet_mut().add_status(StatusType::Burn, 4);
            let preview = crate::status_preview::preview_status_settlement(&state, engine, 0, None);
            let row = preview.statuses.iter().find(|s| s.kind == "burn").unwrap();
            TurnEndPhaseResolver::apply_burn_tick(&mut state, engine, 0);
            assert_eq!(row.total, 100 - state.sides[0].current_pet().current_hp);
            row.total
        };
        let a = engine_with_traits().with_rules(std::sync::Arc::new(first));
        let b = engine_with_traits().with_rules(std::sync::Arc::new(second));
        assert_eq!((run(&a), run(&b), run(&a)), (20, 30, 20));
    }

    #[test]
    fn snow_preview_matches_weather_tick() {
        let engine = engine_with_traits();
        let mut base = create_test_state();
        base.weather = Weather::Snow;
        base.weather_turns = 1;
        base.sides[0].current_pet_mut().add_status(StatusType::Freeze, 1);

        let check = |state: &mut BattleState| {
            let preview = crate::status_preview::preview_status_settlement(state, &engine, 0, None);
            assert!(preview.ok);
            let before = state.sides[0].current_pet().status_stacks(StatusType::Freeze);
            let marks = state.sides[0].stacks_of(MarkType::Meteor);
            TurnEndPhaseResolver::apply_side_weather(state, &engine, 0);
            let side = &state.sides[0];
            let pet = side.current_pet();
            assert_eq!(
                preview.freeze.weather_add,
                pet.status_stacks(StatusType::Freeze) - before
            );
            assert_eq!(
                preview.freeze.weather_replaced_by_meteor,
                side.stacks_of(MarkType::Meteor) - marks
            );
            assert_eq!(preview.freeze.line_after_weather, pet.freeze_death_floor());
        };

        check(&mut base.clone());
        let mut ice = base.clone();
        ice.sides[0].current_pet_mut().spec.types = vec!["ice".to_string()];
        check(&mut ice);
        let mut meteor = base.clone();
        meteor.sides[1].current_pet_mut().spec.trait_name = Some("环天顶弧".to_string());
        check(&mut meteor);
        let mut expired = base.clone();
        expired.weather_turns = 0;
        check(&mut expired);
        let mut clear = base.clone();
        clear.weather = Weather::None;
        check(&mut clear);
        let mut absent = base.clone();
        absent.sides[0].current_pet_mut().is_off_field = true;
        check(&mut absent);
        let mut fainted = base.clone();
        fainted.sides[0].current_pet_mut().fainted = true;
        fainted.sides[0].current_pet_mut().current_hp = 0;
        check(&mut fainted);
        base.sides[0].skip_to_end = true;
        check(&mut base);
    }


    #[test]
    fn versioned_parasite_preview_matches_tick() {
        let rules = crate::balance::sample("custom", 2, "status.parasite_tick_damage", 0.05, 0);
        let engine = engine_with_traits().with_rules(std::sync::Arc::new(rules));
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().add_status(StatusType::Parasite, 4);
        let preview = crate::status_preview::preview_status_settlement(&state, &engine, 0, None);
        let row = preview.statuses.iter().find(|row| row.kind == "parasite").unwrap();
        assert_eq!(row.per_layer, 5);
        assert_eq!(row.per_tick, 20);
        assert_eq!(row.total, 20);
        TurnEndPhaseResolver::apply_parasite_tick(&mut state, &engine, 0);
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.current_hp, 100 - row.total);
    }


    #[test]
    fn versioned_burn_preview_matches_tick() {
        let rules = crate::balance::sample("custom", 2, "status.burn_tick_damage", 0.05, 3);
        let engine = engine_with_traits().with_rules(std::sync::Arc::new(rules));
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().add_status(StatusType::Burn, 4);
        let preview = crate::status_preview::preview_status_settlement(&state, &engine, 0, None);
        let row = preview.statuses.iter().find(|row| row.kind == "burn").unwrap();
        assert_eq!(row.per_layer, 5);
        assert_eq!(row.per_tick, 20);
        assert_eq!(row.total, 20);
        TurnEndPhaseResolver::apply_burn_tick(&mut state, &engine, 0);
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.current_hp, 100 - row.total);
        assert_eq!(preview.burn_decay_to, 1);
        assert_eq!(pet.status_stacks(StatusType::Burn), 1);
    }


    #[test]
    fn versioned_poison_preview_matches_tick() {
        let rules = crate::balance::sample("custom", 2, "status.poison_tick_damage", 0.05, 2);
        let engine = engine_with_traits().with_rules(std::sync::Arc::new(rules));
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().add_status(StatusType::Poison, 4);
        let preview = crate::status_preview::preview_status_settlement(&state, &engine, 0, None);
        let row = preview.statuses.iter().find(|row| row.kind == "poison").unwrap();
        assert_eq!(row.per_layer, 5);
        assert_eq!(row.per_tick, 20);
        assert_eq!(row.total, 40);
        TurnEndPhaseResolver::apply_poison_damage(&mut state, &engine, 0);
        let pet = state.sides[0].current_pet();
        assert_eq!(pet.current_hp, 100 - row.total);
    }

    #[test]
    fn snow_versions_isolate_preview_tick_and_sentinel() {
        use crate::balance::BattleRules;
        use std::sync::Arc;

        fn rules(version: &str, stacks: i32) -> Arc<BattleRules> {
            Arc::new(crate::balance::sample(version, stacks, "", 0.0, 0))
        }

        fn run(engine: &BattleEngine) -> (i32, i32, i32, bool) {
            let mut state = create_test_state();
            state.weather = Weather::Snow;
            state.weather_turns = 1;
            let pet = state.sides[0].current_pet_mut();
            pet.spec.trait_name = Some("哨兵".to_string());
            pet.add_status(StatusType::Freeze, 1);
            // 100 HP 受 85 伤害后剩 15。三层冻结刚好存活，四层则进入冻毙线。
            state.phase_context.predicted_max_incoming_damage[0] = 85;
            engine.dispatch_turn_start(&mut state, 0);
            let triggered = state.sides[0].current_pet().trait_buffs.contains_key("哨兵");
            let preview = crate::status_preview::preview_status_settlement(&state, engine, 0, None);
            assert!(preview.ok);
            TurnEndPhaseResolver::apply_side_weather(&mut state, engine, 0);
            let pet = state.sides[0].current_pet();
            assert_eq!(preview.freeze.line_after_weather, pet.freeze_death_floor());
            (
                preview.freeze.weather_add,
                pet.status_stacks(StatusType::Freeze),
                preview.freeze.line_after_weather,
                triggered,
            )
        }

        let a = rules("A", 2);
        let b = rules("B", 3);
        let first = engine_with_traits().with_rules(Arc::clone(&a));
        let second = engine_with_traits().with_rules(Arc::clone(&b));
        assert_eq!(first.rules().version(), Some("A"));
        assert_eq!(second.rules().version(), Some("B"));
        let baseline = run(&engine_with_traits());
        assert_eq!(baseline, (2, 3, 15, false));
        assert_eq!(run(&first), baseline);
        assert_eq!(run(&second), (3, 4, 20, true));
        assert_eq!(run(&first), baseline);
        std::thread::scope(|scope| {
            let worker = scope.spawn(move || run(&engine_with_traits().with_rules(a)));
            assert_eq!(run(&engine_with_traits().with_rules(b)), (3, 4, 20, true));
            assert_eq!(worker.join().unwrap(), baseline);
        });
    }

    #[test]
    fn snow_threat_matches_preview_at_freeze_boundary() {
        use crate::engine::effect_context::{EffectContext, EngineContext};
        let engine = engine_with_traits();
        let mut state = create_test_state();
        state.weather = Weather::Snow;
        state.weather_turns = 1;
        state.sides[0].current_pet_mut().add_status(StatusType::Freeze, 1);
        let preview = crate::status_preview::preview_status_settlement(&state, &engine, 0, None);
        let boundary = state.sides[0].current_pet().current_hp - preview.freeze.line_after_weather;
        // 剩余生命恰好等于冻毙线时存活，再多受一点伤害才触发致死预判。
        for (damage, lethal) in [(boundary, false), (boundary + 1, true)] {
            state.phase_context.predicted_max_incoming_damage[0] = damage;
            let ctx = EngineContext::new(&mut state, 0, 1);
            assert_eq!(ctx.would_incoming_damage_defeat(0), lethal);
        }
    }

    /// 环天顶弧（ADR-202 B3）：雪天回合末，持有者的**对侧**不获冻结，改为
    /// +3 层星陨印记；持有者自身侧照常走冻结流程（冰系免疫由漏斗承担）。
    #[test]
    fn test_snow_turn_end_huan_tian_ding_gu_replaces_enemy_freeze_with_meteor() {
        let engine = engine_with_traits();
        let mut state = create_test_state();
        // side1 持有环天顶弧 → side0（其敌方）的雪天冻结被改写。
        state.sides[1].current_pet_mut().spec.trait_name = Some("环天顶弧".to_string());
        state.weather = Weather::Snow;
        state.weather_turns = 5;

        TurnEndPhaseResolver::apply_side_weather(&mut state, &engine, 0);
        assert_eq!(
            state.sides[0].current_pet().status_stacks(StatusType::Freeze),
            0,
            "敌方不获得冻结"
        );
        assert_eq!(
            state.sides[0].stacks_of(MarkType::Meteor),
            3,
            "改为获得3层星陨印记"
        );

        // 持有者侧（side1）照常冻结流程（normal 系非免疫 → +2）。
        TurnEndPhaseResolver::apply_side_weather(&mut state, &engine, 1);
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Freeze), 2);
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 0, "持有者侧不改写");
    }

    /// 无环天顶弧的回归基线：雪天双方照常 +2 冻结（行为不回归）。
    #[test]
    fn test_snow_turn_end_without_trait_still_freezes() {
        let engine = engine_with_traits();
        let mut state = create_test_state();
        state.weather = Weather::Snow;
        state.weather_turns = 5;
        TurnEndPhaseResolver::apply_side_weather(&mut state, &engine, 0);
        assert_eq!(state.sides[0].current_pet().status_stacks(StatusType::Freeze), 2);
        assert_eq!(state.sides[0].stacks_of(MarkType::Meteor), 0);
    }

    /// 收集本批新增事件中的状态 tick（(pet_id, status_type, damage)）。
    fn status_ticks(state: &BattleState, from: usize) -> Vec<(String, String, i32)> {
        state.events[from..]
            .iter()
            .filter_map(|e| match e {
                BattleEvent::StatusTick {
                    pet_id,
                    status_type,
                    damage,
                } => Some((pet_id.clone(), status_type.clone(), *damage)),
                _ => None,
            })
            .collect()
    }

    fn cleared_ids(state: &BattleState, from: usize) -> Vec<String> {
        state.events[from..]
            .iter()
            .filter_map(|e| match e {
                BattleEvent::StatusCleared { pet_id } => Some(pet_id.clone()),
                _ => None,
            })
            .collect()
    }

    /// W48：中毒状态回合末 tick → StatusTick 事件（pet_id + 伤害>0）。
    #[test]
    fn test_poison_status_tick_emits_event() {
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().add_status(StatusType::Poison, 5);
        let before = state.events.len();
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        let ticks = status_ticks(&state, before);
        assert_eq!(ticks.len(), 1, "仅中毒状态一个 tick 源: {:?}", ticks);
        assert_eq!(ticks[0].0, "pet_0");
        assert_eq!(ticks[0].1, "poison");
        assert_eq!(ticks[0].2, 15, "3%×5层×100HP");
    }

    /// W48：中毒印记（队伍级）回合末 tick → StatusTick 事件。
    #[test]
    fn test_poison_mark_tick_emits_event() {
        let mut state = create_test_state();
        state.sides[0].add_mark(MarkType::Poison, 2);
        let before = state.events.len();
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        let ticks = status_ticks(&state, before);
        assert_eq!(ticks.len(), 1, "仅中毒印记一个 tick 源: {:?}", ticks);
        assert_eq!(ticks[0].1, "poison_mark");
        assert_eq!(ticks[0].2, 6, "3%×2层×100HP");
    }

    /// 2026-09-02 光合治愈改版：回合末持续回复 15% maxHp × 3 回合，递减归零。
    #[test]
    fn test_photosynthesis_hot_ticks_three_turns() {
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().current_hp = 40;
        state.sides[0].current_pet_mut().photosynthesis_hot_turns = 3;
        for remaining in (0..3).rev() {
            TurnEndPhaseResolver::resolve(&mut state, &engine());
            assert_eq!(state.sides[0].current_pet().photosynthesis_hot_turns, remaining);
        }
        let hp = state.sides[0].current_pet().current_hp;
        assert_eq!(hp, 40 + 15 * 3, "每回合结束回复 15%×100HP=15，共 3 次");
        // 耗尽后不再回复
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        assert_eq!(state.sides[0].current_pet().current_hp, hp);
    }

    /// 2026-09-15 用户口径：光合治愈持续回复换下场即清除
    /// （clear_trait_buffs 为换出/阵亡替换的统一清理通道，再次上场不恢复）。
    #[test]
    fn test_photosynthesis_hot_cleared_on_switch_out() {
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().photosynthesis_hot_turns = 3;
        // 换出清理（switch_phase_resolver / faint_handler 换人均调用）
        state.sides[0].current_pet_mut().clear_trait_buffs(&|_| false, false);
        assert_eq!(state.sides[0].current_pet().photosynthesis_hot_turns, 0);
    }

    /// W48：寄生 tick → StatusTick（parasite）；灼烧 1 层 → tick + 衰减归零 StatusCleared。
    #[test]
    fn test_parasite_and_burn_clear_events() {
        let mut state = create_test_state();
        {
            let pet = state.sides[0].current_pet_mut();
            pet.add_status(StatusType::Parasite, 1);
            pet.add_status(StatusType::Burn, 1);
        }
        let before = state.events.len();
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        let ticks = status_ticks(&state, before);
        let kinds: Vec<&str> = ticks.iter().map(|t| t.1.as_str()).collect();
        assert!(kinds.contains(&"parasite"), "寄生 tick 缺失: {:?}", ticks);
        assert!(kinds.contains(&"burn"), "灼烧 tick 缺失: {:?}", ticks);
        assert_eq!(
            ticks.iter().filter(|t| t.1 == "burn").map(|t| t.2).sum::<i32>(),
            2,
            "2%×1层×100HP"
        );
        assert!(
            cleared_ids(&state, before).contains(&"pet_0".to_string()),
            "灼烧衰减归零应发 StatusCleared"
        );
    }

    /// CORR-BATTLE-021：寄生伤害按 2%×层数（此前固定 2% 与层数无关）。
    #[test]
    fn test_parasite_damage_scales_with_stacks() {
        let mut state = create_test_state();
        {
            let pet = state.sides[0].current_pet_mut();
            pet.add_status(StatusType::Parasite, 3);
        }
        let before = state.events.len();
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        let ticks = status_ticks(&state, before);
        let parasite: Vec<i32> = ticks.iter().filter(|t| t.1 == "parasite").map(|t| t.2).collect();
        assert_eq!(parasite, vec![6], "2%×3层×100HP=6（原固定 2% 实现只得 2）");
    }

    /// CORR-BATTLE-028：寄生吸血回复给来源方当前场上精灵——
    /// 来源仍在场时回给自己。
    #[test]
    fn test_parasite_heals_source_on_field_pet() {
        let mut state = create_test_state();
        state.sides[1].current_pet_mut().current_hp = 40;
        {
            let pet = state.sides[0].current_pet_mut();
            pet.add_status(StatusType::Parasite, 3);
            for se in pet.status_effects.iter_mut() {
                if se.r#type == StatusType::Parasite {
                    se.parasited_by = Some("pet_1".to_string());
                }
            }
        }
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        assert_eq!(
            state.sides[1].current_pet().current_hp,
            46,
            "2%×3层×100HP=6 回复给场上的施加者"
        );
    }

    /// CORR-BATTLE-028：来源已换下时，吸血回复给来源方**接替上场**的精灵，
    /// 不再回给已下场的施加者个体。
    #[test]
    fn test_parasite_heals_replacement_not_benched_source() {
        let mut state = create_test_state();
        // side 1 追加第二只精灵并换上（模拟施加者已换下）
        let mut backup = state.sides[1].pets[0].clone();
        backup.spec.id = "pet_1b".to_string();
        backup.spec.name = "测试精灵1b".to_string();
        backup.instance_id = 10;
        backup.current_hp = 50;
        state.sides[1].pets.push(backup);
        state.sides[1].current_idx = 1;
        state.sides[1].pets[0].current_hp = 70;
        {
            let pet = state.sides[0].current_pet_mut();
            pet.add_status(StatusType::Parasite, 1);
            for se in pet.status_effects.iter_mut() {
                if se.r#type == StatusType::Parasite {
                    se.parasited_by = Some("pet_1".to_string());
                }
            }
        }
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        assert_eq!(
            state.sides[1].current_pet().current_hp,
            52,
            "2%×1层×100HP=2 回复给接替上场的精灵"
        );
        assert_eq!(
            state.sides[1].pets[0].current_hp,
            70,
            "已下场的施加者个体不再获得回复"
        );
    }

    /// CORR-BATTLE-021：游戏百分比取整=向下取整——灼烧 2%×475HP=9.5 → 9
    ///（四舍五入会得 10；用户实机口径 501 一半伤害 250.5→250 同源）。
    #[test]
    fn test_burn_tick_rounds_down() {
        let mut state = create_test_state();
        {
            let pet = state.sides[0].current_pet_mut();
            pet.max_hp = 475;
            pet.current_hp = 475;
            pet.add_status(StatusType::Burn, 1);
        }
        let before = state.events.len();
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        let ticks = status_ticks(&state, before);
        let burn: i32 = ticks.iter().filter(|t| t.1 == "burn").map(|t| t.2).sum();
        assert_eq!(burn, 9, "2%×475=9.5 向下取整=9");
    }

    /// ADR-470 批3（2026-12-12 判别修正）：末次 floor 公式对协议判别样本逐位吻合
    /// （陨星虫 maxHp=359 草系 / 引燃 10 层 → 143；衰减 5 层 → 71；旧公式 142/70 被推翻）。
    #[test]
    fn test_burn_tick_end_floor_matches_protocol_samples() {
        // 判别样本①：S=10 → 143（floor(359×0.02×10×2.0)=143.6→143；旧公式 142）
        assert_eq!(burn_tick_damage(&crate::balance::BattleRules::UPSTREAM, 359, 10, 2.0, 1.0), 143);
        // 判别样本②：衰减 S=5 → 71（floor(71.8)=71；旧公式 70）
        assert_eq!(burn_tick_damage(&crate::balance::BattleRules::UPSTREAM, 359, 5, 2.0, 1.0), 71);
        // 判别样本③：衰减 S=2 → 28（floor(28.72)=28；两公式巧合同值）
        assert_eq!(burn_tick_damage(&crate::balance::BattleRules::UPSTREAM, 359, 2, 2.0, 1.0), 28);
        // 中性克制回归：floor(475×0.02×1×1.0)=floor(9.5)=9（与旧公式同值）
        assert_eq!(burn_tick_damage(&crate::balance::BattleRules::UPSTREAM, 475, 1, 1.0, 1.0), 9);
    }

    /// W48：眩晕（具备回合末清除资格）→ StatusCleared。
    #[test]
    fn test_stun_clear_emits_event() {
        let mut state = create_test_state();
        {
            let pet = state.sides[0].current_pet_mut();
            pet.add_status(StatusType::Stun, 1);
            pet.stun_clear_eligible_this_turn = true;
        }
        let before = state.events.len();
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        assert!(
            cleared_ids(&state, before).contains(&"pet_0".to_string()),
            "眩晕解除应发 StatusCleared"
        );
    }

    /// W48：雪天回合末冻结+2 → StatusApplied；天气回合耗尽 → WeatherChanged(none)。
    #[test]
    fn test_snow_freeze_applied_and_weather_expiry_events() {
        let mut state = create_test_state();
        state.weather = Weather::Snow;
        state.weather_turns = 1;
        let before = state.events.len();
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        let applied: Vec<(String, i32)> = state.events[before..]
            .iter()
            .filter_map(|e| match e {
                BattleEvent::StatusApplied {
                    pet_id,
                    status_type,
                    stacks,
                } if status_type == "freeze" => Some((pet_id.clone(), *stacks)),
                _ => None,
            })
            .collect();
        assert_eq!(applied.len(), 2, "雪天对双方各 +2 冻结: {:?}", applied);
        assert!(applied.iter().all(|(_, s)| *s == 2));
        let weather_events: Vec<(String, i32)> = state.events[before..]
            .iter()
            .filter_map(|e| match e {
                BattleEvent::WeatherChanged { weather, turns } => {
                    Some((weather.clone(), *turns))
                }
                _ => None,
            })
            .collect();
        assert_eq!(
            weather_events,
            vec![("none".to_string(), 0)],
            "天气过期应发 WeatherChanged(none)"
        );
    }

    /// DBT-ENGINE-010：雷鸣回合末双方当前精灵各 +1 层引电（官方现行 desc_3021）。
    #[test]
    fn test_thunder_weather_grants_induction_both_sides() {
        let mut state = create_test_state();
        state.weather = Weather::Thunder;
        state.weather_turns = 8;
        let before = state.events.len();
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        assert_eq!(
            state.sides[0].stacks_of(MarkType::ElectricInduction),
            1,
            "先手方 +1 引电"
        );
        assert_eq!(
            state.sides[1].stacks_of(MarkType::ElectricInduction),
            1,
            "后手方 +1 引电"
        );
        let applied: Vec<&str> = state.events[before..]
            .iter()
            .filter_map(|e| match e {
                BattleEvent::MarkApplied { mark_type, .. } if mark_type == "electric_induction" => {
                    Some(mark_type.as_str())
                }
                _ => None,
            })
            .collect();
        assert_eq!(applied.len(), 2, "双方应各发 1 条 MarkApplied: {:?}", applied);
        // 1 层不爆发：满血不变
        assert_eq!(state.sides[0].current_pet().current_hp, 100);
        assert_eq!(state.sides[1].current_pet().current_hp, 100);
    }

    /// DBT-ENGINE-010：雷鸣 + 既有 1 层引电 → 回合末达 2 层即爆发，
    /// 非电系精灵受 25% maxHp 伤害并消耗 2 层。
    #[test]
    fn test_thunder_induction_bursts_at_two_stacks() {
        let mut state = create_test_state();
        state.weather = Weather::Thunder;
        state.weather_turns = 8;
        state.sides[0].add_mark(MarkType::ElectricInduction, 1);
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        assert_eq!(
            state.sides[0].stacks_of(MarkType::ElectricInduction),
            0,
            "2 层爆发消耗 2 层"
        );
        assert_eq!(
            state.sides[0].current_pet().current_hp,
            75,
            "爆发 25% maxHp=25 伤害（100 → 75）"
        );
        // 后手方仅 1 层：不爆发
        assert_eq!(state.sides[1].stacks_of(MarkType::ElectricInduction), 1);
        assert_eq!(state.sides[1].current_pet().current_hp, 100);
    }

    /// DBT-ENGINE-010：电系精灵在雷鸣下仍累积引电并照常爆发消耗，
    /// 但免疫爆发伤害（用户 2026-07-25 拍板口径）。
    #[test]
    fn test_thunder_electric_pet_gains_stacks_without_burst_damage() {
        let mut state = create_test_state();
        state.weather = Weather::Thunder;
        state.weather_turns = 8;
        state.sides[0].current_pet_mut().spec.types = vec!["electric".to_string()];
        state.sides[0].add_mark(MarkType::ElectricInduction, 1);
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        assert_eq!(
            state.sides[0].stacks_of(MarkType::ElectricInduction),
            0,
            "电系精灵 2 层照常爆发消耗"
        );
        assert_eq!(
            state.sides[0].current_pet().current_hp,
            100,
            "电系免疫爆发伤害"
        );
    }

    /// 记录 on_turn_end 触发顺序的测试钩子。
    struct RecordingHooks(std::sync::Arc<std::sync::Mutex<Vec<usize>>>);
    impl AbilityHooks for RecordingHooks {
        fn on_turn_end(&self, _state: &mut BattleState, side_idx: usize) {
            self.0.lock().unwrap().push(side_idx);
        }
    }

    fn recording_engine() -> (
        BattleEngine,
        std::sync::Arc<std::sync::Mutex<Vec<usize>>>,
    ) {
        let calls = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let engine = BattleEngine::new(
            Some(Box::new(RecordingHooks(calls.clone()))),
            None,
            |_attack_type, _defender_types| 1.0,
        );
        (engine, calls)
    }

    /// 官方 2026-09 公告第 4 条 a：回合末同一时间触发的效果，速度更高的
    /// 一方优先触发——回合末特性先手方（速度快者）先行。
    #[test]
    fn test_turn_end_resolves_faster_side_first() {
        // side 1 速度快 → side 1 的回合末特性先触发
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().spec.stats.speed = 60;
        state.sides[1].current_pet_mut().spec.stats.speed = 120;
        let (engine, calls) = recording_engine();
        let _ = TurnEndPhaseResolver::resolve(&mut state, &engine);
        assert_eq!(
            *calls.lock().unwrap(),
            vec![1, 0],
            "速度 120 的 side 1 应先触发回合末特性"
        );

        // 反向速度：side 0 先
        let mut state = create_test_state();
        state.sides[0].current_pet_mut().spec.stats.speed = 120;
        state.sides[1].current_pet_mut().spec.stats.speed = 60;
        let (engine, calls) = recording_engine();
        let _ = TurnEndPhaseResolver::resolve(&mut state, &engine);
        assert_eq!(*calls.lock().unwrap(), vec![0, 1]);
    }

    /// 官方 2026-09 公告第 4 条 b：同速按随机顺序触发——引擎用伪随机
    /// （回合号+实例ID熵源）保证确定性：同状态重复 resolve 顺序一致，
    /// 且顺序缓存于 turn_end_side_order 供暂停恢复复用（不重掷）。
    #[test]
    fn test_turn_end_same_speed_pseudo_random_deterministic() {
        let mut state = create_test_state();
        let (engine, calls) = recording_engine();
        let _ = TurnEndPhaseResolver::resolve(&mut state, &engine);
        let first = calls.lock().unwrap().clone();
        assert_eq!(first.len(), 2, "双方各触发一次回合末特性");

        // 同状态重建 → 必须复现同一顺序（引擎全局确定性，裁判可复现）
        let mut state = create_test_state();
        let (engine, calls) = recording_engine();
        let _ = TurnEndPhaseResolver::resolve(&mut state, &engine);
        assert_eq!(
            calls.lock().unwrap().clone(),
            first,
            "同速伪随机必须可复现"
        );
    }

    /// ADR-451 修正（2026-12-03）：共鸣魔法冷却每回合末递减。
    /// 参考端口径（Dart `turn_end_phase_resolver.dart:378-383`）：
    /// 使用后设 3 → 本回合末 2 → 第2回合末 1 → 第3回合末 0（第4回合可再用）。
    /// 旧 Rust 端口只写不递减 ⇒ 愿力强化用一次后 `usable` 永久 false。
    #[test]
    fn test_resonance_cooldown_ticks_down_each_turn_end() {
        let mut state = create_test_state();
        state.sides[0].resonance_cooldown = 3;
        state.sides[0].resonance_uses_left = 1;
        state.sides[1].resonance_cooldown = 0;

        TurnEndPhaseResolver::global_cleanup(&mut state);
        assert_eq!(state.sides[0].resonance_cooldown, 2);
        TurnEndPhaseResolver::global_cleanup(&mut state);
        assert_eq!(state.sides[0].resonance_cooldown, 1);
        TurnEndPhaseResolver::global_cleanup(&mut state);
        assert_eq!(state.sides[0].resonance_cooldown, 0, "归 0 即下一次可用");
        // 已归零不再变负（消费端按 <=0 判可用）
        TurnEndPhaseResolver::global_cleanup(&mut state);
        assert_eq!(state.sides[0].resonance_cooldown, 0);
        // 次数不被 tick 改动（次数只由使用动作消耗）
        assert_eq!(state.sides[0].resonance_uses_left, 1);
        assert_eq!(state.sides[1].resonance_cooldown, 0);
    }

    #[test]
    fn blood_guard_restores_one_only_once() {
        let mut state = create_test_state();
        let pet = state.sides[0].current_pet_mut();
        pet.blood_guard_this_turn = true;
        pet.current_hp = 1;
        assert_eq!(pet.take_damage(9), 1);
        assert_eq!(pet.current_hp, 0);
        assert!(!pet.fainted);
        TurnEndPhaseResolver::resolve(&mut state, &engine());
        let pet = state.sides[0].current_pet_mut();
        assert_eq!(pet.current_hp, 1);
        assert!(!pet.blood_guard_this_turn);
        pet.take_damage(1);
        assert!(pet.fainted);
    }
}
