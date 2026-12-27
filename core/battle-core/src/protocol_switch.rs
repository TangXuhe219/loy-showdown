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
use crate::engine::switch_phase_resolver::SwitchPhaseResolver;
use crate::models::battle_state::{
    BattleState, DeferredSwitch, PendingSwitchRequest, SOURCE_PROTOCOL_DETACH,
    SOURCE_PROTOCOL_TRUTH,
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

/// 协议观测到的「存活 → 存活」主动换人：补跑引擎换人阶段钩子。
///
/// 2026-12-25 定因：收束驱动在 step 前先注入 `activeNames` ⇒ `current_idx` 已被切到新宠，
/// 随后 step 里的 `SwitchPet` 因 `target == current` 被 `SwitchPhaseResolver::phase_switch`
/// 跳过 ⇒ 整段换人阶段钩子从不触发：
/// - `invoke_initial_entry`（落雷每次入场 +40 等永久威力成长）不累加；
/// - `on_switch_out` / `on_opponent_switch_out(_after_clear)`（孤傲继承、下黑手 5 层中毒等）
///   不触发；
/// - `_activeSwitchEntry`（主动换入迅捷可用标记）与 `on_switch_in(Active)` 不触发。
///
/// 本函数按真实换人阶段同一实现（`SwitchPhaseResolver::perform_switch_out_and_in`）补跑，
/// 双方同回合换人按 `effective_speed` 快者先换（对齐 `phase_switch` 排序）。协议已观测到
/// 换入事实，因此不做合法性/禁足校验；仅校验 old/new 槽位与存活状态，非法条目跳过由调用
/// 方直接切位兜底（返回实际应用条目）。
///
/// 入参 `switches`：`(side_idx, old_idx, new_idx)`。`old_idx` 必须等于该侧当前 `current_idx`，
/// 或已被调用方直接切到 `new_idx`（FFI `apply_truth_frame` 路径）——后者在本函数内先复原
/// `current_idx = old_idx` 再走换人阶段，保证换出/对手响应钩子解析的是旧宠特性。
pub fn apply_protocol_active_switches(
    state: &mut BattleState,
    engine: &BattleEngine,
    switches: &[(usize, usize, usize)],
) -> Vec<(usize, usize, usize)> {
    let mut ordered: Vec<(usize, usize, usize)> = switches.to_vec();
    // 速度快的先换（对齐 phase_switch；同速按侧序稳定，协议观测无需同速随机）。
    ordered.sort_by(|a, b| {
        let sa = engine.effective_speed(state, a.0);
        let sb = engine.effective_speed(state, b.0);
        sb.cmp(&sa).then(a.0.cmp(&b.0))
    });
    let mut applied = Vec::new();
    for (side_idx, old_idx, new_idx) in ordered {
        if side_idx > 1 || state.sides.len() < 2 {
            continue;
        }
        let Some(side) = state.sides.get(side_idx) else {
            continue;
        };
        if old_idx >= side.pets.len() || new_idx >= side.pets.len() || old_idx == new_idx {
            continue;
        }
        // 只接受两种前置：当前仍在旧宠（wasm 真值注入延迟路径）或已直切到新宠（FFI 路径）。
        if side.current_idx != old_idx && side.current_idx != new_idx {
            continue;
        }
        let old_pet = &side.pets[old_idx];
        let new_pet = &side.pets[new_idx];
        if old_pet.fainted || new_pet.fainted || new_pet.is_placeholder {
            continue;
        }
        // 换人阶段钩子按 current_pet() 解析特性 ⇒ 先确保 current_idx = 旧宠。
        if state.sides[side_idx].current_idx != old_idx {
            state.sides[side_idx].current_idx = old_idx;
        }
        // 协议已观测到换入：清该侧未决换人 pending（若有），与 apply_protocol_switch 同口径。
        if state
            .pending_switch
            .as_ref()
            .is_some_and(|p| p.side_idx == side_idx && p.choice.is_none())
        {
            state.pending_switch = None;
        }
        state.deferred_switch.retain(|d| d.side_idx != side_idx);
        let _ = SwitchPhaseResolver::apply_observed_active_switch(
            state, engine, side_idx, old_idx, new_idx,
        );
        let old_name = state.sides[side_idx]
            .pets
            .get(old_idx)
            .map(|p| p.spec.name.clone())
            .unwrap_or_default();
        let new_name = state.sides[side_idx].current_pet().spec.name.clone();
        state.add_log(format!(
            "  [协议主动换人] 补触发换人阶段钩子：side={side_idx} {} → {}（入场/离场/对手响应）",
            old_name, new_name
        ));
        applied.push((side_idx, old_idx, new_idx));
    }
    applied
}

/// 2026-12-25 keepalive：协议脱离 pending 的**规则阻断判定**（单一判据，供
/// [apply_protocol_detach_switch] 与 wasm 侧「豁免一次即本窗口不再重试」共用）：
/// - 当前精灵缺失/阵亡/占位；
/// - 禁足（`switch_lock_turns > 0`）；
/// - 本回合刚上场且非首回合（`burst_entry_turn == turn`，ADR-532 D2 豁免）；
/// - 蓄力中（`charging_skill_index` 有值，2026-12-24 用户裁定）。
///
/// 为什么上收：窗口 keepalive 后（回合收束不再关窗、`detachForced` 跨回合持续下发），
/// 「豁免」条件（如刚上场 = 仅本回合）会随回合推进失效 ⇒ 下一回合会误建 pending。
/// wasm 侧首次命中本判定即置 suppressed 直到窗口关闭，故豁免判定必须单点。
pub fn protocol_detach_exempt(state: &BattleState, side_idx: usize) -> bool {
    if side_idx > 1 || state.sides.len() < 2 {
        return false;
    }
    let side = &state.sides[side_idx];
    let Some(pet) = side.pets.get(side.current_idx) else {
        return true;
    };
    if pet.fainted || pet.is_placeholder {
        return true;
    }
    if pet.switch_lock_turns > 0 {
        return true;
    }
    if state.turn > 1 && pet.burst_entry_turn == state.turn {
        return true;
    }
    if pet.charging_skill_index.is_some() {
        return true;
    }
    false
}

/// 2026-12-24：协议「脱离」技能（风隐/移花接木/吓退…）→ 我方强制换人决策 pending。
///
/// 为什么存在：协议真值注入按 `activeNames` 直接切 `current_idx`，不会经过引擎的
/// `consume_pending_switch_out`；而脱离技能施放后游戏会进入我方选替补窗口（实测风隐
/// 24s），旧链路只在阵亡时建 pending ⇒ 该窗口内合法动作/军师/候选面板全空。本函数在
/// 施放帧由协议真值注入调用，创建 `source=protocol_detach:<技能名>[:both]`、
/// `is_faint=false` 的 pending，复用 ADR-244 的补位建议链路（候选/估值/换人面板）。
///
/// 口径：
/// - 不猜换入者：候选 = 引擎 `switch_in_candidates()`（与 `consume_pending_switch_out` 同源）；
/// - 引擎脱离阻断规则同口径：当前阵亡/占位、禁足（`switch_lock_turns > 0`）、
///   「刚上场」（本回合入场且非首回合）、蓄力中 ⇒ 不建 pending（返回 None，由调用方
///   留痕；判据单点 = [protocol_detach_exempt]）；
/// - 全局单槽已有其他来源 pending（阵亡等）⇒ 不抢占（返回 None）；
/// - 同侧已有本来源 pending ⇒ 幂等返回同 id；
/// - `both_sides=true`（风隐/无风）编码进 `source` 后缀 `:both`，供
///   `switch_options` 同时给出敌方可能换上候选（UI 只读）。
pub fn apply_protocol_detach_switch(
    state: &mut BattleState,
    side_idx: usize,
    reason: &str,
    both_sides: bool,
) -> Option<u64> {
    if side_idx > 1 || state.sides.len() < 2 || state.winner.is_some() {
        return None;
    }
    if let Some(cur) = state.pending_switch.as_ref() {
        if cur.side_idx == side_idx
            && cur.choice.is_none()
            && cur.source.starts_with(SOURCE_PROTOCOL_DETACH)
        {
            return Some(cur.id);
        }
        return None;
    }
    // 引擎脱离阻断规则（与 SkillPhaseResolver::consume_pending_switch_out 同口径）：
    // 禁足 / 本回合刚上场且非首回合 / 蓄力中 ⇒ 脱离不发生，不造空 pending。
    // 不写 state.log：本函数可能随每次真值注入重入（窗口未关），禁刷屏/扰指纹。
    if protocol_detach_exempt(state, side_idx) {
        return None;
    }
    let side = &state.sides[side_idx];
    let candidates = side.switch_in_candidates();
    if candidates.is_empty() {
        return None;
    }
    let reason_clean = {
        let r = reason.trim();
        if r.is_empty() { "脱离" } else { r }
    };
    let source = format!(
        "{SOURCE_PROTOCOL_DETACH}:{reason_clean}{}",
        if both_sides { ":both" } else { "" }
    );
    let id = next_pending_id();
    let pet_name = state.sides[side_idx].current_pet().spec.name.clone();
    state.pending_switch = Some(PendingSwitchRequest {
        id,
        created_turn: state.turn,
        created_phase: "protocol_detach".to_string(),
        side_idx,
        alive_indices: candidates.clone(),
        is_emergency: false,
        source: source.clone(),
        trigger_full_entry: true,
        is_faint: false,
        skip_new_pet_to_end: false,
        clears_stun_eligibility: false,
        choice: None,
    });
    state.add_log(format!(
        "  [protocol_detach] 等待换人：side={} 「{}」因【{}】脱离 → pending id={} source={}（候选 {:?}）",
        side_idx, pet_name, reason_clean, id, source, candidates
    ));
    Some(id)
}

/// 清除协议脱离强制换人 pending（窗口关闭：换人行已由 `resolve_protocol_detach_switch`
/// 应用、或窗口过期/回合收束）。只清本来源的 pending，不动阵亡/其他来源。
pub fn clear_protocol_detach_switch(state: &mut BattleState) {
    let is_ours = state
        .pending_switch
        .as_ref()
        .is_some_and(|p| p.choice.is_none() && p.source.starts_with(SOURCE_PROTOCOL_DETACH));
    if is_ours {
        state.pending_switch = None;
        state.add_log("  [protocol_detach] 窗口关闭：清除脱离换人 pending".to_string());
    }
}

/// 我方选好替补后的协议换人行到达：清 pending 并切 `current_idx`（不重复触发引擎
/// 换人钩子——状态效果由协议真值注入权威校准，与旧「直接切位」路径同语义）。
///
/// 返回 true = 本函数接管了此次换位（调用方不再直接写 `current_idx`）。
pub fn resolve_protocol_detach_switch(
    state: &mut BattleState,
    side_idx: usize,
    new_idx: usize,
) -> bool {
    let is_ours = state.pending_switch.as_ref().is_some_and(|p| {
        p.side_idx == side_idx
            && p.choice.is_none()
            && p.source.starts_with(SOURCE_PROTOCOL_DETACH)
    });
    if !is_ours {
        return false;
    }
    let Some(side) = state.sides.get_mut(side_idx) else {
        return false;
    };
    let Some(new_pet) = side.pets.get(new_idx) else {
        return false;
    };
    if new_pet.fainted || new_pet.is_placeholder || new_idx == side.current_idx {
        return false;
    }
    let old_name = side
        .pets
        .get(side.current_idx)
        .map(|p| p.spec.name.clone())
        .unwrap_or_default();
    let new_name = new_pet.spec.name.clone();
    side.current_idx = new_idx;
    state.pending_switch = None;
    state.deferred_switch.retain(|d| d.side_idx != side_idx);
    state.add_log(format!(
        "  [protocol_detach] 脱离换人完成：side={} {} → {}",
        side_idx, old_name, new_name
    ));
    true
}

/// 2026-12-25 实机缺陷修复（本地 01:07 局「阵亡强制换人阶段军师推荐水炮」定因）：
/// [apply_protocol_death_switch] 的前置是「current 是亡宠」，而生产上阵亡拍建 pending
/// 从未现形（2816 条引擎审计 `pending=` 全空），阵亡后 1~2 拍 ADR-442 兜底把 current
/// 顶到最小存活下标 ⇒ 前置永久失效，强制换人窗口退化为普通选行动（补位等待期军师
/// 推荐技能，CORR-BATTLE-019/050④ 违反；敌我两侧同签名）。
///
/// 本函数 = keepalive 自愈：协议真值层每拍携带「本侧有阵亡且换入观测未到」的亡宠锚
/// （payload `faintSwitchAwait`，复用 12-24 detachForced 的 create/keepalive/clear 模式），
/// wasm 幂等调用——
/// - 本侧已有未决阵亡 pending（protocol_truth）：保留，仅刷新候选 + 出战位复位（幂等）；
/// - 本侧已有未决**脱离** pending：阵亡权威，替换为阵亡 pending；
/// - 无 pending：按**亡宠锚**创建（不依赖 current.fainted 前置）；
/// - current 已漂移（≠ 亡宠锚）：复位回亡宠（恢复「卡面出战=死者」回放不变量
///   ADR-440 D1，合法动作随之回到「只剩换人候选」）。
///
/// 候选 = [crate::models::BattleSide::faint_switch_candidates_excluding]（排除锚位而非
/// current——被顶位的活宠也是合法候选）。标志消失由调用方走
/// [clear_protocol_death_keepalive]（只清本路径创建的 pending）。
/// 返回 `Some(id)` = 该侧阵亡等待 pending 已确保；`None` = 未确保（锚非亡宠/无候选/被占）。
pub fn ensure_protocol_death_switch(
    state: &mut BattleState,
    side_idx: usize,
    dead_idx: usize,
) -> Option<u64> {
    if side_idx > 1 || state.sides.len() < 2 {
        return None;
    }
    let dead_fainted = state
        .sides
        .get(side_idx)
        .and_then(|s| s.pets.get(dead_idx))
        .map(|p| p.fainted)
        .unwrap_or(false);
    if !dead_fainted {
        // 锚不是亡宠（观测陈旧/假杀已恢复）：不造 pending。
        return None;
    }
    let candidates = state.sides[side_idx].faint_switch_candidates_excluding(dead_idx);
    if candidates.is_empty() {
        // 无可换目标（真全灭/阵容未揭示）：不造空 pending，交由上层显式原因。
        return None;
    }
    if let Some(cur) = state.pending_switch.as_ref() {
        if cur.side_idx != side_idx {
            return None; // 全局单槽被另一侧占用：不抢占（deferred 排队由既有路径处理）
        }
        if cur.choice.is_some() {
            return None; // 已选待恢复：交给引擎恢复路径
        }
        let cur_id = cur.id;
        let is_truth = cur.source == SOURCE_PROTOCOL_TRUTH;
        let is_detach = cur.source.starts_with(SOURCE_PROTOCOL_DETACH);
        if is_detach {
            // 阵亡权威：未决脱离 pending 被阵亡 pending 取代。
            let id = next_pending_id();
            state.pending_switch = Some(PendingSwitchRequest {
                id,
                created_turn: state.turn,
                created_phase: "protocol_truth_keepalive".to_string(),
                side_idx,
                alive_indices: candidates.clone(),
                is_emergency: false,
                source: SOURCE_PROTOCOL_TRUTH.to_string(),
                trigger_full_entry: false,
                is_faint: true,
                skip_new_pet_to_end: true,
                clears_stun_eligibility: false,
                choice: None,
            });
            restore_current_to_dead(state, side_idx, dead_idx);
            state.add_log(format!(
                "  [ADR-444] keepalive 替换：side={} 未决脱离 pending → 阵亡 pending（阵亡权威）",
                side_idx
            ));
            return Some(id);
        }
        if is_truth {
            // 本侧阵亡 pending 已在：幂等保活（候选刷新 + 出战位复位，不刷屏）。
            if let Some(p) = state.pending_switch.as_mut() {
                if p.alive_indices != candidates {
                    p.alive_indices = candidates;
                }
            }
            restore_current_to_dead(state, side_idx, dead_idx);
            return Some(cur_id);
        }
        return None; // 其他来源（引擎 faint/force 等）：既有治理路径负责，不动
    }
    if state.deferred_switch.iter().any(|d| d.side_idx == side_idx) {
        return None; // 排队中（双方同帧阵亡）：promote_deferred_switch 统一处理
    }
    let id = next_pending_id();
    state.pending_switch = Some(PendingSwitchRequest {
        id,
        created_turn: state.turn,
        created_phase: "protocol_truth_keepalive".to_string(),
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
    restore_current_to_dead(state, side_idx, dead_idx);
    state.add_log(format!(
        "  [ADR-444] keepalive 重建等待换人：side={} 亡宠 #{dead_idx} → pending id={}（含出战位复位）",
        side_idx, id
    ));
    Some(id)
}

/// keepalive 期间出战位必须停在亡宠（回放不变量 + 合法动作只剩换人候选的前提）；
/// 被 ADR-442 兜底/预测切位顶走时拉回。只拉回、不前进——前进只能由协议换入观测
/// （apply_protocol_switch）做。不刷屏：仅实际漂移时留痕。
fn restore_current_to_dead(state: &mut BattleState, side_idx: usize, dead_idx: usize) {
    let Some(side) = state.sides.get_mut(side_idx) else {
        return;
    };
    if side.current_idx != dead_idx {
        let prev = side.current_idx;
        side.current_idx = dead_idx;
        // 与 ADR-442 顶位时的处理一致：复位不引入额外副作用，skip_to_end 一并清。
        side.skip_to_end = false;
        state.add_log(format!(
            "  [ADR-444] keepalive 出战位复位：side={side_idx} #{prev} → #{dead_idx}（阵亡等换人期间不得顶位）"
        ));
    }
}

/// keepalive 关闭（协议已观测到换入 / 新局 / 结算 ⇒ TS 不再携带 `faintSwitchAwait`）：
/// 只清**本路径创建**的未决 pending（`created_phase == "protocol_truth_keepalive"`），
/// 不动阵亡帧路径（`protocol_truth`）与其他来源——那些由既有解析路径
/// （apply_protocol_switch / 引擎恢复）治理，行为与修复前一致。
pub fn clear_protocol_death_keepalive(state: &mut BattleState, side_idx: usize) {
    let is_ours = state.pending_switch.as_ref().is_some_and(|p| {
        p.side_idx == side_idx
            && p.choice.is_none()
            && p.created_phase == "protocol_truth_keepalive"
    });
    if is_ours {
        state.pending_switch = None;
        state.add_log(format!(
            "  [ADR-444] keepalive 关闭：side={} 清除等待换人 pending（换入观测已到）",
            side_idx
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::{EffectContext, EngineContext};
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_skill_spec::BattleSkillSpec;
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
    fn detach_creates_pending_and_resolves_without_faint() {
        let mut s = state();
        let id = apply_protocol_detach_switch(&mut s, 0, "风隐", true).expect("pending");
        let p = s.pending_switch.as_ref().expect("pending");
        assert_eq!(p.id, id);
        assert_eq!(p.source, "protocol_detach:风隐:both");
        assert!(!p.is_faint, "脱离换人不是阵亡换人");
        assert!(p.trigger_full_entry, "状态类脱离按主动换入完整入场");
        assert_eq!(p.alive_indices, vec![1]);
        assert_eq!(p.created_phase, "protocol_detach");
        // 幂等：同来源重复施放不新建
        assert_eq!(apply_protocol_detach_switch(&mut s, 0, "风隐", true), Some(id));
        // 协议换人行到达：接管换位并清 pending
        assert!(resolve_protocol_detach_switch(&mut s, 0, 1));
        assert!(s.pending_switch.is_none());
        assert_eq!(s.sides[0].current_idx, 1);
        // 非本来源 pending 不被清除
        let mut s2 = state();
        s2.pending_switch = Some(PendingSwitchRequest {
            id: 42,
            side_idx: 0,
            source: SOURCE_PROTOCOL_TRUTH.to_string(),
            is_faint: true,
            choice: None,
            ..Default::default()
        });
        clear_protocol_detach_switch(&mut s2);
        assert_eq!(s2.pending_switch.as_ref().map(|p| p.id), Some(42));
    }

    #[test]
    fn detach_blocked_by_switch_lock_or_fresh_entry() {
        // 禁足：石锁/流沙使脱离被阻止
        let mut lock = state();
        lock.sides[0].pets[0].switch_lock_turns = 2;
        assert_eq!(apply_protocol_detach_switch(&mut lock, 0, "风隐", false), None);
        assert!(lock.pending_switch.is_none());
        // 刚上场（本回合入场且非首回合）：脱离被阻止
        let mut fresh = state();
        fresh.turn = 3;
        fresh.sides[0].pets[0].burst_entry_turn = 3;
        assert_eq!(apply_protocol_detach_switch(&mut fresh, 0, "风隐", false), None);
        assert!(fresh.pending_switch.is_none());
        // 蓄力中：脱离被阻止
        let mut charging = state();
        charging.sides[0].pets[0].charging_skill_index = Some(0);
        assert_eq!(apply_protocol_detach_switch(&mut charging, 0, "风隐", false), None);
        assert!(charging.pending_switch.is_none());
        // 已有其他来源 pending（阵亡）不抢占
        let mut busy = state();
        busy.pending_switch = Some(PendingSwitchRequest {
            id: 7,
            side_idx: 1,
            source: SOURCE_PROTOCOL_TRUTH.to_string(),
            is_faint: true,
            choice: None,
            ..Default::default()
        });
        assert_eq!(apply_protocol_detach_switch(&mut busy, 0, "风隐", false), None);
        assert_eq!(busy.pending_switch.as_ref().map(|p| p.id), Some(7));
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

    #[test]
    fn active_switch_runs_entry_hooks_and_accumulates_luolei_power() {
        let mut s = state();
        // 侧 0 后备宠携带落雷（35 威力）；主动换入应触发 invoke_initial_entry → +40。
        s.sides[0].pets[1].spec.skills.push(BattleSkillSpec {
            name: "落雷".to_string(),
            power: 35,
            r#type: "electric".to_string(),
            category: "magical".to_string(),
            energy_cost: 3,
            ..Default::default()
        });
        let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
        assert_eq!(s.sides[0].current_idx, 0);
        let applied = apply_protocol_active_switches(&mut s, &engine, &[(0, 0, 1)]);
        assert_eq!(applied, vec![(0, 0, 1)]);
        assert_eq!(s.sides[0].current_idx, 1, "换人后 current 指向新宠");
        let delta = s.sides[0].pets[1]
            .skill_overrides
            .get("落雷")
            .map(|o| o.power_delta)
            .unwrap_or(0);
        assert_eq!(delta, 40, "落雷入场即时 +40（修复前真实路径被跳过）");
        assert!(
            s.sides[0].pets[1].trait_buffs.contains_key("_activeSwitchEntry"),
            "主动换入应设置迅捷入场标记"
        );
        assert_eq!(s.sides[0].pets[1].burst_entry_turn, s.turn);
    }

    #[test]
    fn active_switch_already_on_new_pet_still_runs_hooks_once() {
        // FFI apply_truth_frame 路径：apply_active_slot 已把 current 直接切到新宠，
        // 但换人阶段钩子尚未触发；helper 复原 old 后走同一换人阶段，恰好补一次。
        let mut s = state();
        s.sides[0].pets[1].spec.skills.push(BattleSkillSpec {
            name: "落雷".to_string(),
            power: 35,
            r#type: "electric".to_string(),
            category: "magical".to_string(),
            energy_cost: 3,
            ..Default::default()
        });
        s.sides[0].current_idx = 1;
        let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
        let applied = apply_protocol_active_switches(&mut s, &engine, &[(0, 0, 1)]);
        assert_eq!(applied, vec![(0, 0, 1)]);
        assert_eq!(s.sides[0].current_idx, 1);
        assert_eq!(
            s.sides[0].pets[1]
                .skill_overrides
                .get("落雷")
                .map(|o| o.power_delta)
                .unwrap_or(0),
            40,
            "已直切新宠的 FFI 路径也应补触发一次入场钩子"
        );
    }

    #[test]
    fn active_switch_triggers_gu_ao_buff_inheritance_on_switching_side() {
        // 侧 0 在场带「孤傲」：敌方主动换出时，敌方旧宠的增减益应由敌方新宠继承。
        let mut s = state();
        s.sides[0].pets[0].spec.trait_name = Some("孤傲".to_string());
        let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
        {
            let mut ctx = EngineContext::new_status(&mut s, 0);
            ctx.apply_buff(1, "defense", 3);
        }
        let applied = apply_protocol_active_switches(&mut s, &engine, &[(1, 0, 1)]);
        assert_eq!(applied, vec![(1, 0, 1)]);
        assert_eq!(s.sides[1].current_idx, 1);
        let transferred: i32 = s.sides[1].pets[1]
            .buffs
            .values()
            .map(|e| e.stacks)
            .sum();
        assert_eq!(transferred, 3, "孤傲应把敌方旧宠 buff 继承给敌方换入宠");
    }
}
