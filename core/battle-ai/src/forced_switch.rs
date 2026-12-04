//! ADR-244 D4（第一步）：**模拟层的阵亡/脱离补位解析**。
//!
//! ## 为什么必须在这里做
//!
//! 引擎在阵亡（或强制脱离）时把 `pending_switch.choice = None` 置位并**暂停**，
//! 恢复协议是「驱动层设置 `choice` 后**重新执行同一动作对**」（`execute_turn` /
//! `execute_pre_action` 的 resume 分支）。模拟层（MCTS rollout / 纳什支付矩阵）
//! 此前不解析这个暂停：
//!
//! - 旧行为：`legal_actions` 在阵亡态返回空集 ⇒ 模拟在该点停住（`paused_awaiting_input`
//!   视作终止）⇒「活切丝血送掉 → 强制阵亡换 X」这类**跨回合计划结构上不可表达**；
//! - ADR-244 D1 之后：`legal_actions` 会返回补位候选。若把补位当**常规动作**再调
//!   `execute_turn`，引擎不会走 resume 分支（`choice` 仍是 None），而是拿**已阵亡的
//!   当前宠**重新跑一回合 —— 状态语义被污染。所以 D1 之后，模拟层必须先解析暂停。
//!
//! ## 边界（本模块不做的事）
//!
//! 只做**解析**（选谁上 + 继续执行本回合剩余），**不改树的形状**：把补位做成
//! 正式的决策节点（我方在树里枚举、对手按模型选）是 D4 后半，另行实施。
//! 本步的价值：①消除 D1 带来的模拟污染风险；②让阵亡之后的局面估值不再是「死宠态」，
//! 牺牲计划的**近似**代价可被评估（补位选择暂由确定性策略给出，非对抗最优）。

use battle_core::engine::battle_engine::BattleEngine;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

/// 单次回合推进内最多解析几次补位。
///
/// 正常最多 2 次（双方各一次阵亡）；入场效果致死可再触发，留 2 次余量防死循环。
const MAX_SWITCH_RESOLUTIONS: usize = 4;

/// 默认补位策略：存活替补里 **HP 最高**（并列取索引最小）。
///
/// 确定性（同状态 ⇒ 同选择），满足 ADR-058「同种子产物逐字节一致」。
/// 语义是**中性占位策略**，不是「最优补位」——D4 后半接入价值网/对抗模型后替换。
/// `alive` 为空（全队阵亡）时返回 0（引擎随后判负，不会再读该索引）。
pub fn pick_highest_hp(state: &BattleState, side_idx: usize, alive: &[usize]) -> usize {
    let Some(side) = state.sides.get(side_idx) else {
        return 0;
    };
    let mut best: Option<(usize, i32)> = None;
    for &idx in alive {
        let Some(pet) = side.pets.get(idx) else { continue };
        let hp = pet.current_hp;
        best = match best {
            Some((bi, bh)) if bh >= hp && bi <= idx => Some((bi, bh)),
            _ => Some((idx, hp)),
        };
    }
    best.map(|(i, _)| i).unwrap_or_else(|| alive.first().copied().unwrap_or(0))
}

/// 推进一回合，并在阵亡/脱离暂停时按 `chooser` 解析补位后**继续**执行同一动作对。
///
/// 调用时序 = 引擎恢复协议（与 `resolve_switch` 的驱动层完全一致）：
/// 1. `execute_turn(a0, a1)`；
/// 2. 若 `pending_switch.choice == None` ⇒ `chooser` 选人 → 写回 `choice` → 再次
///    `execute_turn(a0, a1)`（走 resume 分支继续未完成阶段）；
/// 3. 重复至无待决策或达上限 [`MAX_SWITCH_RESOLUTIONS`]。
///
/// 返回实际解析次数（0 = 本回合无补位）。
pub fn step_turn_resolving(
    engine: &BattleEngine,
    state: &mut BattleState,
    action0: BattleAction,
    action1: BattleAction,
    mut chooser: impl FnMut(&BattleState, usize, &[usize]) -> usize,
) -> usize {
    engine.execute_turn(state, action0.clone(), action1.clone());
    let mut resolved = 0usize;
    while resolved < MAX_SWITCH_RESOLUTIONS {
        let Some(req) = state
            .pending_switch
            .as_ref()
            .filter(|r| r.choice.is_none())
        else {
            break;
        };
        let side_idx = req.side_idx;
        let alive = req.alive_indices.clone();
        if alive.is_empty() {
            // 全队阵亡：引擎应已判负；不清 choice（无可选），交回上层。
            break;
        }
        let pick = chooser(state, side_idx, &alive);
        let pick = if alive.contains(&pick) { pick } else { alive[0] };
        if let Some(req) = state.pending_switch.as_mut() {
            req.choice = Some(pick);
        }
        engine.execute_turn(state, action0.clone(), action1.clone());
        resolved += 1;
    }
    resolved
}


/// 解析 **pre-turn 暂停**（1.8/1.9 回合开始特性致死）后继续准备阶段。
///
/// 恢复协议与 `execute_pre_action` 的 resume 分支一致：写入 `choice` → 重跑
/// `execute_pre_action`（内部完成换人并继续 1.9 阵亡检查）。返回是否解析过。
/// 无待决策 ⇒ 立即返回 false（零开销）。
pub fn resolve_pre_action_pause(
    engine: &BattleEngine,
    state: &mut BattleState,
    mut chooser: impl FnMut(&BattleState, usize, &[usize]) -> usize,
) -> bool {
    let mut resolved = false;
    for _ in 0..MAX_SWITCH_RESOLUTIONS {
        let Some(req) = state
            .pending_switch
            .as_ref()
            .filter(|r| r.choice.is_none())
        else {
            break;
        };
        let side_idx = req.side_idx;
        let alive = req.alive_indices.clone();
        if alive.is_empty() {
            break;
        }
        let pick = chooser(state, side_idx, &alive);
        let pick = if alive.contains(&pick) { pick } else { alive[0] };
        if let Some(req) = state.pending_switch.as_mut() {
            req.choice = Some(pick);
        }
        resolved = true;
        // 恢复模式：完成换人 + 继续后续准备阶段；true = 已分胜负
        if engine.execute_pre_action(state) {
            break;
        }
    }
    resolved
}


/// 本状态是否停在「待补位」暂停：返回 `(side_idx, alive_indices)`。
///
/// ADR-244 D4②：树内决策节点用它判断「当前节点是不是补位决策点」。
pub fn pending_choice(state: &BattleState) -> Option<(usize, Vec<usize>)> {
    state
        .pending_switch
        .as_ref()
        .filter(|r| r.choice.is_none())
        .map(|r| (r.side_idx, r.alive_indices.clone()))
}

/// 用**指定选择**恢复被中断的回合：写 `choice` → 用**原始动作对**重执行（resume）。
///
/// 返回 `true` = 恢复过程中**再次**暂停（入场效果致死链），调用方需继续处理。
/// 与 [`step_turn_resolving`] 的差别：这里不替调用方选人（树内决策节点要自己选）。
pub fn resume_with_choice(
    engine: &BattleEngine,
    state: &mut BattleState,
    choice: usize,
    action0: BattleAction,
    action1: BattleAction,
) -> bool {
    if let Some(req) = state.pending_switch.as_mut() {
        req.choice = Some(choice);
    }
    engine.execute_turn(state, action0, action1);
    pending_choice(state).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::{BattleSide, PendingSwitchRequest};
    use battle_core::models::pet_battle_state::PetBattleState;

    fn mk_pet(name: &str, hp: i32, max_hp: i32) -> PetBattleState {
        let spec = BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            skills: vec![BattleSkillSpec {
                id: "tackle".to_string(),
                name: "撞击".to_string(),
                power: 40,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                energy_cost: 0,
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 1, max_hp, 10, 10);
        pet.current_hp = hp;
        pet
    }

    /// 阵亡暂停态（choice=None）构造：当前宠已阵亡 + 两个存活替补。
    fn paused_state() -> BattleState {
        let mut dead = mk_pet("阵亡者", 0, 300);
        dead.fainted = true;
        let side = BattleSide {
            pets: vec![dead, mk_pet("替补甲", 180, 300), mk_pet("替补乙", 260, 300)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let opp = BattleSide {
            pets: vec![mk_pet("对手", 300, 300)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let mut state = BattleState {
            sides: vec![side, opp],
            turn: 5,
            ..Default::default()
        };
        state.pending_switch = Some(PendingSwitchRequest {
            side_idx: 0,
            alive_indices: vec![1, 2],
            is_emergency: false,
            source: "faint".to_string(),
            trigger_full_entry: false,
            is_faint: true,
            skip_new_pet_to_end: true,
            clears_stun_eligibility: false,
            choice: None,
                    ..Default::default()
                });
        state
    }

    /// 策略：HP 最高者优先（乙 260 > 甲 180）。
    #[test]
    fn pick_highest_hp_prefers_more_hp() {
        let state = paused_state();
        assert_eq!(pick_highest_hp(&state, 0, &[1, 2]), 2);
        assert_eq!(pick_highest_hp(&state, 0, &[1]), 1);
        assert_eq!(pick_highest_hp(&state, 0, &[]), 0, "空候选不 panic");
    }

    /// pre-turn 暂停（回合开始特性致死）同样被解析：换人完成、pending 清空、
    /// 准备阶段继续（不把死宠带进技能阶段）。
    #[test]
    fn resolve_pre_action_pause_clears_pending_and_continues() {
        let engine = BattleEngine::new(None, None, |_atk: &str, _defs: &[String]| 1.0);
        let mut state = paused_state();
        let resolved = resolve_pre_action_pause(&engine, &mut state, pick_highest_hp);
        assert!(resolved, "pre-turn 暂停必须被解析");
        assert!(state.pending_switch.is_none(), "残留 pending_switch");
        assert!(!state.sides[0].current_pet().fainted, "当前出战必须存活");
        assert_eq!(state.sides[0].current_idx, 2, "按策略换上 HP 更高的替补");
    }

    /// 核心不变量：暂停态被**解析**（choice 写回、阵亡宠不再是 current、pending 清空），
    /// 而不是拿死宠再跑一回合（D1 之前的污染路径）。
    #[test]
    fn step_turn_resolving_clears_pending_switch() {
        // 中性克制表（本测只验补位解析，不验伤害）
        let engine = BattleEngine::new(None, None, |_atk: &str, _defs: &[String]| 1.0);
        let mut state = paused_state();
        let resolved = step_turn_resolving(
            &engine,
            &mut state,
            BattleAction::ResonanceOnly,
            BattleAction::ResonanceOnly,
            pick_highest_hp,
        );
        assert!(resolved >= 1, "暂停态必须被解析（实际 {resolved}）");
        assert!(
            state.pending_switch.is_none(),
            "补位完成后不应残留 pending_switch"
        );
        assert!(
            !state.sides[0].current_pet().fainted,
            "解析后当前出战必须存活（不再是阵亡宠）"
        );
        assert_eq!(
            state.sides[0].current_idx, 2,
            "按策略应换上 HP 更高的替补乙（索引 2）"
        );
    }
}
