//! ADR-444 D3：协议阵亡 → 换人决策态（pending）与协议换入应用。
//!
//! 为什么存在：协议真值注入把 current 置为阵亡后，引擎 `pending_switch` 并不会自动出现
//! （它只由 `faint_handler`/结算阶段设置）⇒ `legal_action_generator` 对「当前阵亡 + 无
//! pending」返回空集（军师 0 动作、浮窗补位卡空）。本模块是**共享单点**：
//! - `apply_protocol_death_switch`：协议阵亡后创建 `source=protocol_truth` 的 pending；
//! - `apply_protocol_switch`：协议换入观测到达时，显式 old/new 走 faint 换人同一实现；
//! - `promote_deferred_switch`：全局单槽被另一侧占用时，第二侧排队，第一侧解析后提升。
//!
//! 纪律：不猜换入者；候选只用引擎 `faint_switch_candidates()`（规则单源）。

use std::sync::atomic::{AtomicU64, Ordering};

use crate::engine::battle_engine::BattleEngine;
use crate::models::battle_state::{
    BattleState, DeferredSwitch, PendingSwitchRequest, SOURCE_PROTOCOL_TRUTH,
};

static NEXT_PENDING_ID: AtomicU64 = AtomicU64::new(1);

fn next_pending_id() -> u64 {
    NEXT_PENDING_ID.fetch_add(1, Ordering::Relaxed)
}

/// 协议阵亡 → 创建/沿用该侧的换人决策 pending。
///
/// 返回 `Some(id)` = 该侧当前有 protocol pending；`None` = 未创建（非阵亡/无候选/被另一侧占用）。
pub fn apply_protocol_death_switch(state: &mut BattleState, side_idx: usize) -> Option<u64> {
    if side_idx > 1 || state.sides.len() < 2 {
        return None;
    }
    if !state.sides[side_idx].current_pet().fainted {
        return None;
    }
    if let Some(cur) = state.pending_switch.as_ref() {
        if cur.side_idx == side_idx && cur.source == SOURCE_PROTOCOL_TRUTH {
            return Some(cur.id);
        }
        // 全局单槽被另一侧占用：排队（同侧去重，候选由提升时按当前状态重算）。
        if !state.deferred_switch.iter().any(|d| d.side_idx == side_idx) {
            let candidates = state.sides[side_idx].faint_switch_candidates();
            if !candidates.is_empty() {
                state.deferred_switch.push(DeferredSwitch {
                    side_idx,
                    dead_slot: state.sides[side_idx].current_idx,
                    created_turn: state.turn,
                    candidates,
                });
                state.add_log(format!(
                    "  [ADR-444] 换人排队：side={} 阵亡但另一侧 pending 未决（deferred）",
                    side_idx
                ));
            }
        }
        return None;
    }
    let candidates = state.sides[side_idx].faint_switch_candidates();
    if candidates.is_empty() {
        // 无可换目标（阵容未揭示/规则限制）：不造空 pending，交由上层显式原因。
        return None;
    }
    let id = next_pending_id();
    let created_turn = state.turn;
    state.pending_switch = Some(PendingSwitchRequest {
        id,
        created_turn,
        created_phase: "protocol_truth".to_string(),
        side_idx,
        alive_indices: candidates,
        is_emergency: false,
        source: SOURCE_PROTOCOL_TRUTH.to_string(),
        trigger_full_entry: false,
        is_faint: true,
        skip_new_pet_to_end: true,
        clears_stun_eligibility: false,
        choice: None,
    });
    state.add_log(format!(
        "  [ADR-444] 等待换人：side={} 阵亡 → pending id={}（候选 {:?}）",
        side_idx,
        id,
        state
            .pending_switch
            .as_ref()
            .map(|p| p.alive_indices.clone())
            .unwrap_or_default()
    ));
    Some(id)
}

/// 全局单槽空闲时，把最早排队的 deferred 请求提升为 pending（候选按当前状态重算）。
pub fn promote_deferred_switch(state: &mut BattleState) -> Option<u64> {
    if state.pending_switch.is_some() || state.deferred_switch.is_empty() {
        return None;
    }
    let Some(pos) = state
        .deferred_switch
        .iter()
        .position(|d| state.sides[d.side_idx].current_pet().fainted)
    else {
        state.deferred_switch.clear();
        return None;
    };
    let d = state.deferred_switch.remove(pos);
    if d.candidates.is_empty() {
        return None;
    }
    let candidates = state.sides[d.side_idx].faint_switch_candidates();
    if candidates.is_empty() {
        return None;
    }
    let id = next_pending_id();
    state.pending_switch = Some(PendingSwitchRequest {
        id,
        created_turn: state.turn,
        created_phase: "deferred_promote".to_string(),
        side_idx: d.side_idx,
        alive_indices: candidates,
        is_emergency: false,
        source: SOURCE_PROTOCOL_TRUTH.to_string(),
        trigger_full_entry: false,
        is_faint: true,
        skip_new_pet_to_end: true,
        clears_stun_eligibility: false,
        choice: None,
    });
    state.add_log(format!(
        "  [ADR-444] 换人排队提升：side={} → pending id={}",
        d.side_idx, id
    ));
    Some(id)
}

/// 协议换入观测到达：显式 old/new 应用 faint 换人（清 pending、触发一次入场钩子）。
///
/// `skip_to_end` 由 pending 的 `created_turn` 与当前 `state.turn` 判定：
/// 同回合解决 ⇒ true（新宠本回合不再行动）；下一回合解决 ⇒ false。
pub fn apply_protocol_switch(
    state: &mut BattleState,
    engine: &BattleEngine,
    side_idx: usize,
    old_idx: usize,
    new_idx: usize,
) -> Result<(), String> {
    let skip_to_end = match state.pending_switch.as_ref() {
        Some(p) if p.side_idx == side_idx && p.source == SOURCE_PROTOCOL_TRUTH => {
            state.turn <= p.created_turn
        }
        _ => true,
    };
    // 协议换入观测到达 = 该侧换人请求已被现实解决：清本侧所有来源的 pending
    // （protocol/faint/force 都可能挂在同一侧重演；不清会让驱动层再做一次换人）。
    if let Some(p) = state.pending_switch.as_ref() {
        if p.side_idx == side_idx {
            state.add_log(format!(
                "  [ADR-444] 协议换入解决 pending id={} source={}",
                p.id, p.source
            ));
            state.pending_switch = None;
        }
    }
    state.deferred_switch.retain(|d| d.side_idx != side_idx);
    engine
        .faint_handler
        .apply_protocol_faint_switch(state, side_idx, old_idx, new_idx, skip_to_end)?;
    // 第一侧解决后，第二侧排队可提升。
    promote_deferred_switch(state);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::pet_battle_state::PetBattleState;
    use crate::BattleSide;

    fn pet(name: &str, idx: usize) -> PetBattleState {
        PetBattleState::new(
            BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                level: 60,
                stats: PetStatsSpec::default(),
                ..Default::default()
            },
            idx as i32,
            100,
            10,
            10,
        )
    }

    fn state() -> BattleState {
        BattleState::new(vec![
            BattleSide {
                pets: vec![pet("A0", 0), pet("A1", 1)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![pet("B0", 2), pet("B1", 3)],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ])
    }

    #[test]
    fn protocol_switch_resolves_engine_pending_of_same_side() {
        let mut s = state();
        s.sides[0].pets[0].fainted = true;
        s.pending_switch = Some(PendingSwitchRequest {
            id: 7,
            created_turn: s.turn,
            created_phase: "engine_faint".into(),
            side_idx: 0,
            alive_indices: vec![1],
            source: "faint".to_string(),
            is_faint: true,
            ..Default::default()
        });
        let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
        apply_protocol_switch(&mut s, &engine, 0, 0, 1).expect("apply");
        assert!(s.pending_switch.is_none(), "协议换入已解决该侧 pending");
        assert_eq!(s.sides[0].current_idx, 1);
    }

    #[test]
    fn death_creates_protocol_pending_with_candidates() {
        let mut s = state();
        s.sides[0].pets[0].fainted = true;
        let id = apply_protocol_death_switch(&mut s, 0).expect("pending");
        let p = s.pending_switch.as_ref().expect("pending");
        assert_eq!(p.id, id);
        assert_eq!(p.source, SOURCE_PROTOCOL_TRUTH);
        assert!(p.alive_indices.contains(&1));
        assert!(p.created_turn >= 1);
        // 重复调用沿用同一 pending（不重置）。
        assert_eq!(apply_protocol_death_switch(&mut s, 0), Some(id));
    }

    #[test]
    fn other_side_pending_is_not_overwritten_deferred_instead() {
        let mut s = state();
        s.sides[0].pets[0].fainted = true;
        s.pending_switch = Some(PendingSwitchRequest {
            id: 999,
            created_turn: s.turn,
            created_phase: "test".into(),
            side_idx: 1,
            alive_indices: vec![1],
            is_emergency: false,
            source: SOURCE_PROTOCOL_TRUTH.to_string(),
            trigger_full_entry: false,
            is_faint: true,
            skip_new_pet_to_end: true,
            clears_stun_eligibility: false,
            choice: None,
            ..Default::default()
        });
        assert_eq!(apply_protocol_death_switch(&mut s, 0), None);
        assert_eq!(s.pending_switch.as_ref().map(|p| p.id), Some(999));
        assert_eq!(s.deferred_switch.len(), 1);
        assert_eq!(s.deferred_switch[0].side_idx, 0);
    }

    #[test]
    fn deferred_is_promoted_when_slot_frees() {
        let mut s = state();
        s.sides[0].pets[0].fainted = true;
        s.pending_switch = Some(PendingSwitchRequest {
            id: 999,
            created_turn: s.turn,
            created_phase: "test".into(),
            side_idx: 1,
            alive_indices: vec![1],
            source: SOURCE_PROTOCOL_TRUTH.to_string(),
            is_faint: true,
            ..Default::default()
        });
        let _ = apply_protocol_death_switch(&mut s, 0);
        s.pending_switch = None;
        let id = promote_deferred_switch(&mut s).expect("promoted");
        let p = s.pending_switch.as_ref().expect("pending");
        assert_eq!(p.id, id);
        assert_eq!(p.side_idx, 0);
        assert_eq!(p.created_phase, "deferred_promote");
        assert!(p.alive_indices.contains(&1));
    }
}
