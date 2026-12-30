//! 对局回放驱动器（**ADR-434 §13 T2b**）：`battle_session_replay/v1` → 引擎步进 → 三域对拍。
//!
//! ## 边界
//!
//! - 输入是**契约包**（`battle_record::session_replay`），不是原始帧；解析仍归 `protocol-wire`；
//! - 本模块**只驱动引擎 + 对拍**，不解析协议、不做样本导出；
//! - 引擎态从包的 `sides` 建（技能表由调用方注入），动作取包的 `turns[].actions`
//!   （`Observed` 映射失败或 `Fallback` 时按兜底动作并计数）；
//! - 观测（`turns[].observed`）只用于锚定与对照，**不回喂给引擎**（防循环论证）。
//!
//! ## 锚定模式
//!
//! - `None`：整局自由跑（历史口径，累计漂移）；
//! - `Start`：局中开始（首回合 > 1）时用首回合观测锚定一次，跳过该回合比较；
//! - `EachTurn`：每回合用**上一回合观测**重锚，只比本回合转移（步进定位）。
//!
//! 三域 = HP / 在场 / 阵亡（与 `protocol_apply` 六域中的三域同口径；状态/效果/技能面
//! 不在本版驱动器范围，显式留空）。

use std::collections::{BTreeMap, BTreeSet};

use battle_record::session_replay::{
    ActionKind, ActionRecord, Provenance, SessionReplay, TurnObserved,
};

use crate::engine::battle_engine::TypeEffectivenessResolverFn;
use crate::engine::BattleEngine;
use crate::models::battle_action::BattleAction;
use crate::models::battle_pet_spec::{LeaderFormInfo, PetStatsSpec};
use crate::models::team_mark::MarkType;
use crate::models::{
    BattlePetSpec, BattleSide, BattleSkillSpec, BattleState, BattleTeamSpec, PetBattleState,
};

/// 锚定模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Anchor {
    None,
    Start,
    EachTurn,
}

#[derive(Debug, Clone, Copy)]
pub struct DriveOptions {
    pub anchor: Anchor,
    /// 每回合结束后快照状态层数 + 采集本回合新增引擎日志（PF-001/PF-002 的只读观测；默认关）。
    pub watch_status: bool,
}

/// 一条状态层数快照（只读观测，不参与对拍）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusSnapshot {
    pub turn: i32,
    pub side: u8,
    pub slot: u8,
    pub status: String,
    pub stacks: i32,
}

/// 单回合新增引擎日志（只读观测；用于读「连击 N 段」等事实，不改引擎行为）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnLog {
    pub turn: i32,
    pub lines: Vec<String>,
}

/// 一条特性 buff 快照（`hitCount` / `hitCountDouble` 等；只读观测）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TraitBuffSnapshot {
    pub turn: i32,
    pub side: u8,
    pub slot: u8,
    pub key: String,
    pub stacks: i32,
}

/// 单回合新增事件（引擎 `BattleEvent` + 阶段标签；只读观测）。
#[derive(Debug, Clone)]
pub struct TurnEvents {
    pub turn: i32,
    pub events: Vec<crate::models::BattleEvent>,
    pub phases: Vec<String>,
}

/// 一回合一侧的段数分解（只读诊断）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HitExplanationRow {
    pub turn: i32,
    pub side: u8,
    #[serde(flatten)]
    pub explanation: crate::engine::skill_phase_resolver::HitCountExplanation,
}

/// 一条「回合 × 侧 × 特性 × 属性」的生效贡献（ADR-434 特性生效点导出）。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraitEffectRow {
    pub turn: i32,
    pub side: u8,
    pub trait_name: String,
    pub stat: String,
    pub value: f64,
}

/// 一条「回合 × 侧 × 槽」的特性触发记录（ADR-434 特性触发域对拍用）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraitTriggeredRow {
    pub turn: i32,
    pub side: u8,
    pub slot: u8,
}

/// 一条「回合 × 侧 × 槽」的能量前后值（ADR-434 能量域对拍用）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnergyDeltaRow {
    pub turn: i32,
    pub side: u8,
    pub slot: u8,
    pub before: i32,
    pub after: i32,
}

/// 一条「回合 × 侧 × 槽」的 HP 前后值（ADR-434 HP 变化域对拍用）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HpDeltaRow {
    pub turn: i32,
    pub side: u8,
    pub slot: u8,
    pub before: i32,
    pub after: i32,
}

/// 一条首分叉（引擎值与真值都保留，便于直接出报告）。
#[derive(Debug, Clone, PartialEq)]
pub struct Divergence {
    pub turn: i32,
    pub domain: &'static str,
    pub side: Option<u8>,
    pub slot: Option<u8>,
    pub engine: serde_json::Value,
    pub truth: serde_json::Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TurnDrive {
    pub turn: i32,
    pub compared: bool,
    pub full_match: bool,
}

#[derive(Debug, Clone, Default)]
pub struct DriveResult {
    pub turns: Vec<TurnDrive>,
    pub turns_compared: u64,
    pub full_match: u64,
    pub hp_match: u64,
    pub hp_total: u64,
    pub of_match: u64,
    pub of_total: u64,
    pub deaths_match_turns: u64,
    pub fallback_actions: u64,
    pub skill_missing: u64,
    /// 观测施放补进技能面的次数（协议事实，非推断）。
    pub skill_face_learned: u64,
    /// 每回合每侧施放技能的段数逐通道分解（只读诊断，ADR-434 §5.8）。
    pub hit_explanations: Vec<HitExplanationRow>,
    /// 每回合每只精灵的 HP 前后值（只读诊断）：`after - before` = 引擎单回合净变化，
    /// 供 HP 变化域对拍（比「回合末 HP 相等」细一层：能分辨「伤害对了治疗缺了」）。
    pub hp_deltas: Vec<HpDeltaRow>,
    /// 每回合每只精灵的能量前后值（只读诊断）：能量是 A 档输入（协议覆盖），不依赖六维，
    /// 供能量域对拍（`energyChange` 行的 `energyAfter` 是协议真值）。
    pub energy_deltas: Vec<EnergyDeltaRow>,
    /// 每回合「引擎认为触发了特性」的精灵（只读诊断）：读 `last_turn_triggered_traits`
    /// （回合末转存），与协议 `et=9` 特性触发链路对拍（ADR-434 C30）。
    /// **注意**：这个信号只对应 UI 高亮，语义上与协议链路不同（C31），不要当判据。
    pub trait_triggered: Vec<TraitTriggeredRow>,
    /// 每回合每侧**特性真正生效的数值贡献**（只读诊断，ADR-434 C31 结论后的正确信号）：
    /// `(特性名, 属性, 加成值)`，只含非中性项。这才是能与协议特性链路对拍的引擎侧事实。
    pub trait_effects: Vec<TraitEffectRow>,
    pub initial_anchor: Option<i32>,
    pub first_overall: Option<Divergence>,
    pub first_by_domain: BTreeMap<&'static str, Divergence>,
    pub status_snapshots: Vec<StatusSnapshot>,
    pub logs: Vec<TurnLog>,
    pub trait_buffs: Vec<TraitBuffSnapshot>,
    pub events: Vec<TurnEvents>,
    /// 按协议施放者槽位纠正当前宠的次数（换人回合/在场位错位时）。
    pub actor_overrides: u64,
    /// 协议效果注入回执：已注入条数 / 未映射条数 / 跳过的回合数（快照缺失）。
    pub injected_effects: u64,
    pub unmapped_effects: u64,
    /// 未映射效果 id → 出现次数（只读诊断；Gate 2 映射补全用）。
    pub unmapped_effect_ids: std::collections::BTreeMap<u64, u64>,
    pub effects_turns_skipped: u64,
    /// 天气注入回执（Gate 2）：已写 / 未建模键标记+协议 id 拒写计数。
    pub weather_applied: u64,
    pub weather_unknown: u64,
    /// 技能回合态（冷却/蓄力）注入回执（Gate 2）：应用只数 / 带缺失标记只数。
    pub skill_runtime_applied: u64,
    pub skill_runtime_missing: u64,
    /// ADR-560：观测施放与引擎冷却冲突时按协议动作清冷却的次数。
    /// 敌方动态技能栏 state 恒 0（无法用协议 READY 重锚），防御技基础冷却/
    /// 上锁/换下返场计时口径与观测不一致会让引擎拒绝执行观测动作；观测动作
    /// 本身是合法施放事实，执行前清掉该技能冷却避免连锁误杀（如防御减伤缺失
    /// 导致多杀一人、生命格提前归零）。
    pub observed_cast_cleared_cooldown: u64,
    /// 引擎暂停（阵亡换人/分支进化）后自动选位并恢复推演的只数（Gate 2）。
    pub pause_resumes: u64,
}

/// 解析引擎暂停请求（阵亡换人/分支进化）：优先按协议观测到的接位槽，否则首个合法候选。
///
/// 返回 `true` = 确实填入了一个 choice（调用方应重新调用相同阶段入口恢复推演）。
pub fn auto_choose_pending(
    state: &mut BattleState,
    preferred: [Option<u8>; 2],
    observed_death_preferred: [Option<u8>; 2],
) -> bool {
    let mut resolved = false;
    if let Some(req) = state.pending_switch.as_mut() {
        if req.choice.is_none() {
            // 行动后强制脱离（哨兵/保护）常换入“本回合随后阵亡”的槽：此时
            // 下一回合 on_field 已是再次接位后的另一只，按 next on_field 会选错
            // 目标（100368 T22 / 156844 T23 / 389162 T28 target mismatch）。若当前
            // 精灵未阵亡且本回合有观测阵亡槽可换入，优先换到该槽。
            let current_fainted = state
                .sides
                .get(req.side_idx)
                .map(|sd| sd.current_pet().fainted)
                .unwrap_or(true);
            let death_pref = if !current_fainted {
                observed_death_preferred
                    .get(req.side_idx)
                    .copied()
                    .flatten()
                    .map(|slot| slot as usize)
                    .filter(|slot| req.alive_indices.contains(slot))
            } else {
                None
            };
            let preferred_slot = preferred
                .get(req.side_idx)
                .copied()
                .flatten()
                .map(|slot| slot as usize)
                .filter(|slot| req.alive_indices.contains(slot));
            req.choice = Some(
                death_pref
                    .or(preferred_slot)
                    .or_else(|| req.alive_indices.first().copied())
                    .unwrap_or(0),
            );
            resolved = true;
        }
    }
    if let Some(evo) = state.pending_evolution_direction.as_mut() {
        if evo.choice.is_none() {
            evo.choice = Some(0);
            resolved = true;
        }
    }
    resolved
}

/// 驱动一局并做三域对拍。
pub fn drive(
    replay: &SessionReplay,
    skills: &BTreeMap<u64, BattleSkillSpec>,
    opts: DriveOptions,
    type_resolver: TypeEffectivenessResolverFn,
) -> DriveResult {
    drive_inner(replay, skills, opts, type_resolver, None)
}

/// Decode a JSON session only after verifying the host-supplied rules.
/// The host supplies the corresponding historical skill catalog separately.
pub fn drive_pinned(
    snapshot: crate::rules_snapshot::PinnedSnapshot,
    skills: &BTreeMap<u64, BattleSkillSpec>,
    opts: DriveOptions,
    type_resolver: TypeEffectivenessResolverFn,
    rules: std::sync::Arc<crate::balance::BattleRules>,
) -> Result<DriveResult, &'static str> {
    let bytes = snapshot.restore(&rules)?;
    let replay: SessionReplay = serde_json::from_slice(&bytes)
        .map_err(|_| "invalid session replay")?;
    Ok(drive_inner(&replay, skills, opts, type_resolver, Some(rules)))
}

fn drive_inner(
    replay: &SessionReplay,
    skills: &BTreeMap<u64, BattleSkillSpec>,
    opts: DriveOptions,
    type_resolver: TypeEffectivenessResolverFn,
    rules: Option<std::sync::Arc<crate::balance::BattleRules>>,
) -> DriveResult {
    let mut result = DriveResult::default();
    let level = rules.as_deref().map_or(60, |r| r.param_i32(914, 60));
    let mut state = build_state_at_level(replay, skills, &mut result.skill_missing, level);
    // ADR-560：回放驱动使用「暂停-恢复」模式（auto_switch=false），由下回合观测
    // 的 on_field（协议接位结果）选择阵亡/技能脱离的替补；旧默认 auto_switch=true
    // 恒选首个存活替补，与真实换人目标不同（Table2 目标错配主因之一）。
    let faint_handler = {
        let mut handler = crate::engine::FaintHandler::new(Box::new(
            crate::abilities::TraitAwareHooks::new(
                crate::abilities::TraitRegistry::default_registry(),
            ),
        ));
        handler.auto_switch = false;
        handler
    };
    let engine = BattleEngine::new(None, Some(faint_handler), type_resolver);
    let engine = match rules {
        Some(rules) => engine.with_rules(rules),
        None => engine,
    };
    let mut truth_dead: BTreeSet<(u8, u8)> = BTreeSet::new();
    let mut previous: Option<&battle_record::session_replay::TurnRecord> = None;

    for turn in &replay.turns {
        let prior = previous;
        previous = Some(turn);

        match opts.anchor {
            Anchor::Start if prior.is_none() && turn.turn > 1 => {
                apply_observed(&mut state, &turn.observed);
                result.initial_anchor = Some(turn.turn);
                result.turns.push(TurnDrive { turn: turn.turn, compared: false, full_match: false });
                continue;
            }
            Anchor::EachTurn => {
                if let Some(prior) = prior {
                    // 上一回合实测 HP/阵亡（回合末事实）→ 本回合状态；
                    // 在场位用**本回合起始帧**的观测（而非上一回合起始值，后者会把
                    // 上回合已执行的换人拉回旧宠——ADR-560 / ADR-557 F1）。
                    apply_observed_state(&mut state, &prior.observed);
                } else if turn.turn > 1 {
                    apply_observed(&mut state, &turn.observed);
                    result.initial_anchor = Some(turn.turn);
                    result.turns.push(TurnDrive { turn: turn.turn, compared: false, full_match: false });
                    continue;
                }
                // ADR-560：本回合动作是换人到 X，而同回合协议 on_field 观测也已是 X
                // （回合内帧后置：4890 帧出现在换人之后）⇒ 该 on_field 是换人后状态，
                // 不能当回合起始位提前写，否则引擎 2.3 见「目标==当前」跳过换人，
                // 入场特性/迅捷（翼轴/快锤/飓风）整条链不触发。
                let mut of_view = turn.observed.clone();
                for side in 0usize..2 {
                    let is_switch_to_of = turn
                        .actions
                        .get(side)
                        .and_then(|a| a.as_ref())
                        .filter(|a| a.kind == ActionKind::Switch)
                        .and_then(|a| a.to_slot)
                        .is_some_and(|to| {
                            let of = if side == 0 {
                                turn.observed.my_on_field
                            } else {
                                turn.observed.enemy_on_field
                            };
                            of == Some(to)
                        });
                    if is_switch_to_of {
                        if side == 0 {
                            of_view.my_on_field = None;
                        } else {
                            of_view.enemy_on_field = None;
                        }
                    }
                }
                // ADR-565：本回合观测动作是 cast actor=X，而 on_field 把 current_idx
                // 直接切到 X（协议无 Switch 动作的强制/漏记换人，如风隐 389162 T8）：
                // 至少补跑技能入场被动（落雷每次入场+40 / 感电）。只补技能被动、不
                // 补全套 trait 换人钩子——后者会额外触发对手响应/离场特性造成回归。
                let before_idx = [
                    state.sides[0].current_idx,
                    state.sides[1].current_idx,
                ];
                apply_observed_on_field(&mut state, &of_view);
                for side in 0usize..2 {
                    let old = before_idx[side];
                    let new = state.sides[side].current_idx;
                    if old == new {
                        continue;
                    }
                    let cast_actor = turn
                        .actions
                        .get(side)
                        .and_then(|a| a.as_ref())
                        .filter(|a| a.kind == ActionKind::Cast)
                        .and_then(|a| a.actor_slot);
                    if cast_actor == Some(new as u8) {
                        engine
                            .skill_effect_registry
                            .invoke_initial_entry(&mut state, side, turn.turn);
                        engine.ability_hooks.on_switch_in(
                            &mut state,
                            side,
                            new,
                            crate::abilities::EntryType::Active,
                        );
                        result.actor_overrides += 1;
                    }
                }
            }
            _ => {}
        }

        // 协议施放者槽位优先：必须在 pre_action 之前纠正（回合开始特性/入场钩子按
        // 本回合实际施放者运行；旧位置在 pre_action 之后，锚定把 current_idx 指到
        // 已阵亡旧宠时会带着死宠跑 pre_action）。
        for (side, action) in turn.actions.iter().enumerate() {
            if let Some(slot) = action.as_ref().and_then(|action| action.actor_slot) {
                if (slot as usize) < state.sides[side].pets.len()
                    && state.sides[side].current_idx != slot as usize
                {
                    state.sides[side].current_idx = slot as usize;
                    if matches!(action.as_ref().map(|a| a.kind), Some(ActionKind::Cast)) {
                        engine
                            .skill_effect_registry
                            .invoke_initial_entry(&mut state, side, turn.turn);
                        engine.ability_hooks.on_switch_in(
                            &mut state,
                            side,
                            slot as usize,
                            crate::abilities::EntryType::Active,
                        );
                    }
                    result.actor_overrides += 1;
                }
            }
        }

        // Gate 2 动态态注入（回合开始前）：天气 + 各宠技能回合态（冷却/蓄力）。
        // 旧包缺字段保持引擎当前值，不补默认；未知天气键拒写并计数（L1-019）。
        if let Some(weather) = turn.observed.weather_before_turn.as_ref() {
            if crate::protocol_effects::apply_weather_truth(
                &mut state,
                &weather.key,
                weather.expire_round,
            ) {
                result.weather_applied += 1;
            } else {
                result.weather_unknown += 1;
            }
        }
        if let Some(rows) = turn.observed.skill_states_before_turn.as_ref() {
            for row in rows {
                if let Some(pet) = state
                    .sides
                    .get_mut(row.side as usize)
                    .and_then(|sd| sd.pets.get_mut(row.slot as usize))
                {
                    let truth = crate::protocol_apply::apply_skill_runtime_obs(pet, row);
                    result.skill_runtime_applied += 1;
                    if truth.cooldown_missing || truth.charging_missing {
                        result.skill_runtime_missing += 1;
                    }
                }
            }
        }
        // 协议 effects/marks 快照必须在 execute_pre_action（1.5~1.9，含哨兵/
        // 预警/先知 on_turn_start 致死预测）之前注入：否则回合开始特性读到的是
        // 上一回合残留的 Typed buff（如 148626 T3 彩虹独角兽 T2 折射的魔攻+3
        // 在 T3 协议快照已清，但旧顺序下 pre_action 先跑 → 预测气泡 481 > HP393
        // → 误触发哨兵行动后脱离，实际 T3 气泡仅 370）。面板 stats 仍留在
        // pre_action 之后（需要入场特性的 level_override 定战斗等级）。
        if let Some(by_cluster) = turn.observed.effects_before_turn.as_ref() {
            inject_effects(
                &mut state,
                replay,
                by_cluster,
                turn.observed.marks_before_turn.as_ref(),
                &mut result,
            );
        } else {
            result.effects_turns_skipped += 1;
        }
        // 暂停恢复（Gate 2）：阵亡换人/分支进化暂停时按协议接位槽自动选位并
        // 重新调用同一阶段入口；此前只调用一次导致阵亡后引擎停在暂停态、
        // 后续回合全跳技能（Table2 only_observed 大头的根因之一）。
        let next_turn = replay.turns.iter().find(|candidate| candidate.turn == turn.turn + 1);
        let pause_preferred = [
            next_turn
                .and_then(|t| t.observed.my_on_field)
                .or(turn.observed.my_on_field),
            next_turn
                .and_then(|t| t.observed.enemy_on_field)
                .or(turn.observed.enemy_on_field),
        ];
        let mut observed_death_preferred = [None, None];
        for death in &turn.observed.deaths {
            let side = death.side as usize;
            if side < 2 && observed_death_preferred[side].is_none() {
                observed_death_preferred[side] = Some(death.slot);
            }
        }
        for _ in 0..4 {
            if engine.execute_pre_action(&mut state) {
                break;
            }
            if (BattleEngine::is_paused(&state) || state.pending_evolution_direction.is_some())
                && auto_choose_pending(&mut state, pause_preferred, observed_death_preferred)
            {
                result.pause_resumes += 1;
                continue;
            }
            break;
        }
        while let Some(request) = state.pending_switch.as_mut() {
            if request.choice.is_some() {
                break;
            }
            let current_fainted = state
                .sides
                .get(request.side_idx)
                .map(|sd| sd.current_pet().fainted)
                .unwrap_or(true);
            let death_pref = if !current_fainted {
                observed_death_preferred
                    .get(request.side_idx)
                    .copied()
                    .flatten()
                    .map(|slot| slot as usize)
                    .filter(|slot| request.alive_indices.contains(slot))
            } else {
                None
            };
            let preferred_slot = pause_preferred
                .get(request.side_idx)
                .copied()
                .flatten()
                .map(|slot| slot as usize)
                .filter(|slot| request.alive_indices.contains(slot));
            request.choice = Some(
                death_pref
                    .or(preferred_slot)
                    .or_else(|| request.alive_indices.first().copied())
                    .unwrap_or(0),
            );
        }
        // ADR-560：协议技能号位在 pre_action（1.8 传动）之后覆盖，否则传动会
        // 再旋转一次已含本轮结果的协议号位。
        if let Some(rows) = turn.observed.skill_states_before_turn.as_ref() {
            for row in rows {
                if let Some(pet) = state
                    .sides
                    .get_mut(row.side as usize)
                    .and_then(|sd| sd.pets.get_mut(row.slot as usize))
                {
                    crate::protocol_apply::apply_skill_slot_order_obs(pet, row);
                }
            }
        }
        // ADR-560：回合开始面板快照（含性格/萌化/形态，外部诊断口径）。
        // 放在 pre_action 之后：此时入场特性（如恶龙的奢望 +39 级）已写入
        // level_override，能拿到本轮真实战斗等级。覆盖 spec.stats 后同步
        // spec.level = battle_level()，使 stats_at_battle_level() 不再对已经
        // 是当前等级面板的快照二次缩放（否则伤害整体偏高 ~1.2x）。
        // hpMax/current_hp 仍由既有 hp/hp_max 通道管。
        // 协议 battle_attr 的 speed 已包含固定值速度能力等级（20010100/20010091
        // 等 ±10/层，如 317345 403 速度 187→157 对应 20010091:3；101379 404
        // 294↔144 差 150 = 20010102:15）。引擎随后注入 effects_before_turn 时
        // 会再加一次 ±10/层 → 先扣掉待注入量，避免速度双计让出手顺序反转
        // （317345 T23 火神先手打死食尘→石锁未执行→渗透少 1 层，T25 一拳偏低）。
        let mut speed_buff_by_slot: std::collections::HashMap<(u8, u8), i32> =
            std::collections::HashMap::new();
        if let Some(by_cluster) = turn.observed.effects_before_turn.as_ref() {
            for (si, side) in replay.sides.iter().enumerate() {
                for pet_seed in &side.pets {
                    let Some(cluster) = pet_seed.cluster else { continue };
                    let Some(effects) = by_cluster.get(&cluster.to_string()) else {
                        continue;
                    };
                    let mut delta = 0i32;
                    for (id, stacks) in effects {
                        if let Some((buff_type, dir)) =
                            crate::protocol_effects::protocol_stat_stage_buff(*id)
                        {
                            if matches!(buff_type, crate::models::buff::BuffType::Speed) {
                                // ADR-588 单点→B2-13 槽 846（legacy 10 恒等；引擎侧随链参数化）。
                                delta += dir * (*stacks).clamp(1, 99) * engine.rules().param_i32(846, 10);
                            }
                        }
                    }
                    speed_buff_by_slot.insert((si as u8, pet_seed.slot as u8), delta);
                }
            }
        }
        let mut stats_rows_applied: std::collections::HashSet<(u8, u8)> =
            std::collections::HashSet::new();
        if let Some(rows) = turn.observed.stats_before_turn.as_ref() {
            for row in rows {
                // 协议 battle_attr 的 speed 已含：①速度能力等级（effects_before_turn 的
                // ±10/层）②减速印记（-10/层，marks_before_turn）。引擎注入 effects/marks
                // 后会再加一次，故先反扣这两项，避免双计导致同速平局判成先后手反转
                // （291910 T3：观测双方 158 同速、side0 先动；旧实现 side0 再被减速印
                // 记扣 20 → 138，引擎判 side1 先动且目标错配 38 vs 17）。
                let slow_delta: i32 = turn
                    .observed
                    .marks_before_turn
                    .as_ref()
                    .and_then(|by_side| by_side.get(&row.side))
                    .map(|marks| {
                        marks
                            .iter()
                            .filter(|(id, _)| {
                                crate::protocol_effects::protocol_mark_type(**id)
                                    == Some(crate::models::team_mark::MarkType::Slow)
                            })
                            .map(|(_, stacks)| -engine.rules().param_i32(855, 10) * (*stacks).clamp(1, 99))
                            .sum()
                    })
                    .unwrap_or(0);
                let speed_delta = speed_buff_by_slot
                    .get(&(row.side, row.slot))
                    .copied()
                    .unwrap_or(0)
                    + slow_delta;
                if let Some(pet) = state
                    .sides
                    .get_mut(row.side as usize)
                    .and_then(|sd| sd.pets.get_mut(row.slot as usize))
                {
                    pet.spec.stats = PetStatsSpec {
                        hp: row.stats.hp,
                        attack: row.stats.attack,
                        magic_attack: row.stats.magic_attack,
                        defense: row.stats.defense,
                        magic_defense: row.stats.magic_defense,
                        speed: (row.stats.speed - speed_delta).max(1),
                    };
                    pet.spec.level = pet.battle_level();
                    stats_rows_applied.insert((row.side, row.slot));
                }
            }
        }
        // ADR-571 D32：协议 battle_attr 的 speed 是**含特性条件百分比**的有效速度
        // （311152 T5 迪莫：roster 中性 161 × 最好的伙伴 1 层 +20% = 193 落在面板），
        // 引擎 effective_stats 会再乘一次条件速度加成（193×1.2=231→错误先手，还让
        // 福瑞来袭 T5 愿力冲击由 466 跌到 399）。这里在注入 effects（trait_buffs 已
        // 就位）后把面板 speed 反除回基数，引擎再乘一次即还原协议面板口径。
        // 仅处理 speed 百分比条件通道；固定值通道（预警/先知/哨兵 +50）协议面板
        // 不含（257586 黑猫 170=roster 中性，非 220），保留给引擎/trait_buff 管理。
        {
            let mut speed_fixes: Vec<(usize, usize, i32)> = Vec::new();
            for (si, sd) in state.sides.iter().enumerate() {
                for (idx, pet) in sd.pets.iter().enumerate() {
                    // 仅处理本回合刚用协议面板覆盖过的槽；未覆盖槽沿用上回合已还原的基数。
                    if !stats_rows_applied.contains(&(si as u8, idx as u8)) {
                        continue;
                    }
                    let Some(name) = pet.spec.trait_name.as_deref() else { continue };
                    let Some(t) = crate::abilities::trait_registry_singleton().resolve(name) else {
                        continue;
                    };
                    use crate::abilities::r#trait::Trait;
                    let bonus = t.get_conditional_stat_bonus_with_state(&state, si, pet, "speed")
                        + state.dice_stat_bonus(si, "speed");
                    if bonus > 0.0 {
                        let base = ((pet.spec.stats.speed as f64) / (1.0 + bonus)).round() as i32;
                        speed_fixes.push((si, idx, base.max(1)));
                    }
                }
            }
            for (si, idx, v) in speed_fixes {
                if let Some(pet) = state.sides.get_mut(si).and_then(|sd| sd.pets.get_mut(idx)) {
                    pet.spec.stats.speed = v;
                }
            }
        }
        // ADR-571 D31：注入协议观测的随机属性增减结果（暗涌印记 / 叠加态）。
        // 先清上一回合未被消费者的残留键，再按目标簇写到对应精灵 trait_buffs；
        // 随机消费者消费并移除，缺失才回退引擎伪随机（旧包 random_stat_rolls=None）。
        for sd in state.sides.iter_mut() {
            for pet in sd.pets.iter_mut() {
                pet.trait_buffs
                    .retain(|k, _| !k.starts_with(crate::protocol_effects::OBS_RANDOM_STAT_ROLL_PREFIX));
            }
        }
        if let Some(by_cluster) = turn.observed.random_stat_rolls.as_ref() {
            for (si, side) in replay.sides.iter().enumerate() {
                for pet_seed in &side.pets {
                    let Some(cluster) = pet_seed.cluster else { continue };
                    let Some(attrs) = by_cluster.get(&cluster.to_string()) else { continue };
                    let Some(pet) = state
                        .sides
                        .get_mut(si)
                        .and_then(|sd| sd.pets.get_mut(pet_seed.slot as usize))
                    else {
                        continue;
                    };
                    for (attr, delta) in attrs {
                        if *delta != 0 {
                            pet.trait_buffs.insert(
                                format!("{}{}", crate::protocol_effects::OBS_RANDOM_STAT_ROLL_PREFIX, attr),
                                *delta,
                            );
                        }
                    }
                }
            }
        }
        // 能量：协议权威覆盖（A 档）。只写观测到的槽；未观测保留引擎值。
        if let Some(energy) = turn.observed.energy_before_turn.as_ref() {
            for (side, slots) in energy {
                for (slot, value) in slots.iter().enumerate() {
                    if let Some(value) = value {
                        if let Some(pet) = state.sides.get_mut(*side as usize).and_then(|sd| sd.pets.get_mut(slot)) {
                            pet.energy = (*value).clamp(0, pet.energy_cap);
                        }
                    }
                }
            }
        }
        // 观测换人迅捷抑制标记：每回合先清（上一回合遗留），action_for 在本回合
        // Switch 动作缺 swiftSkillId 时给目标宠挂 `_obsNoAutoSwift`，技能阶段
        // check_swift 见此标记即不自动补放迅捷技（375124 T17 龙卷风铁证）。
        for side in &mut state.sides {
            for pet in &mut side.pets {
                pet.trait_buffs.remove("_obsNoAutoSwift");
            }
        }
        let mut swift_order_restore: Vec<(usize, usize, Vec<i32>)> = Vec::new();
        let mut my_action = action_for(
            &mut state,
            0,
            turn.actions[0].as_ref(),
            skills,
            &mut result,
            &mut swift_order_restore,
        );
        let mut enemy_action = action_for(
            &mut state,
            1,
            turn.actions[1].as_ref(),
            skills,
            &mut result,
            &mut swift_order_restore,
        );
        // 协议 et=29 skill=7010070「进化之力（首领化）」事实：在 2.1 阶段挂到对应侧
        // 本回合动作上（Cast/Switch 同时使用共鸣魔法；无动作则仅共鸣）。引擎据此在
        // 行动前完成首领化（切换形态特性/属性 + 触发入场特性），解决「首领化后本回合
        // 技能/承伤仍按旧形态结算」（285113 T8 超级电池 / T11 深渊罗隐 实证）。
        if let Some(plan) = replay.leader_transform.as_ref() {
            for (side, action) in [(0usize, &mut my_action), (1usize, &mut enemy_action)] {
                if !plan.turns[side].contains(&turn.turn) {
                    continue;
                }
                *action = match action.clone() {
                    BattleAction::UseSkill { skill_index, skill_choice, .. } => {
                        BattleAction::UseSkill { skill_index, use_resonance: true, skill_choice }
                    }
                    BattleAction::SwitchPet { pet_index, .. } => {
                        BattleAction::SwitchPet { pet_index, use_resonance: true }
                    }
                    BattleAction::Wait | BattleAction::ResonanceOnly => {
                        BattleAction::ResonanceOnly
                    }
                };
            }
        }
        // 号位门禁（正位宝剑=仅1号位 / 宝剑王派=仅1/3号位）在回放里可能因协议
        // skillState 快照残缺/滞后把真实施放判成非法：观测施放本身是协议合法事实，
        // 若引擎仍判禁用，则把该技排到号位序首位（1号位）放行，避免整回合被拒
        // （417992 T6 拖拉机 / 101379 T6 愿力冲击 实证）。
        for (side, action, record) in [
            (0usize, &my_action, turn.actions[0].as_ref()),
            (1usize, &enemy_action, turn.actions[1].as_ref()),
        ] {
            let is_observed_cast = record
                .is_some_and(|r| r.kind == ActionKind::Cast && r.source == Provenance::Observed);
            if !is_observed_cast {
                continue;
            }
            if let BattleAction::UseSkill { skill_index, .. } = action {
                let idx = *skill_index as i32;
                if engine
                    .ability_hooks
                    .is_skill_slot_disabled(&state, side, idx)
                {
                    if let Some(pet) = state
                        .sides
                        .get_mut(side)
                        .and_then(|sd| sd.pets.get_mut(sd.current_idx))
                    {
                        if let Some(pos) = pet.skill_slot_order.iter().position(|v| *v == idx) {
                            let moved = pet.skill_slot_order.remove(pos);
                            pet.skill_slot_order.insert(0, moved);
                        } else {
                            pet.skill_slot_order.insert(0, idx);
                        }
                    }
                }
            }
        }
        // 协议应对事实（ADR-434）：本回合有变体施放 ⇒ 该侧按应对成功结算——引擎的
        // check_counter_success 优先消费本提示（技能对启发式推不出攻击型应对，如
        // 追打应对→3连击）；解释快照在 execute 前取，也经它回退读到该事实。
        state.protocol_counter_success_hint =
            turn.actions.iter().position(|a| a.as_ref().is_some_and(|r| r.counter_variant));
        // 段数逐通道分解（只读；在 execute_turn 前取，反映施放时刻的真实输入）。
        if opts.watch_status {
            for (side, action) in turn.actions.iter().enumerate() {
                let Some(record) = action else { continue };
                if record.kind != ActionKind::Cast { continue; }
                let pet = state.sides[side].pets.get(state.sides[side].current_idx);
                let Some(index) = pet.and_then(|pet| {
                    find_skill_index(pet, record.skill_id, record.skill_name.as_deref())
                }) else { continue };
                let Some(skill) = pet
                    .and_then(|p| p.runtime_skills().get(index).cloned())
                else {
                    continue;
                };
                let skill = &skill;
                let explanation = crate::engine::skill_phase_resolver::SkillPhaseResolver::explain_hit_count(
                    &state, &engine, side, skill,
                );
                result.hit_explanations.push(HitExplanationRow { turn: turn.turn, side: side as u8, explanation });
            }
        }
        let log_start = state.log.len();
        let event_start = state.events.len();
        // HP 变化域对拍：执行前后各拍一次（只看 HP，不引入其它状态）。
        let hp_before: Vec<(u8, u8, i32)> = state
            .sides
            .iter()
            .enumerate()
            .flat_map(|(side, sd)| {
                sd.pets
                    .iter()
                    .enumerate()
                    .map(move |(slot, pet)| (side as u8, slot as u8, pet.current_hp))
            })
            .collect();
        let energy_before: Vec<(u8, u8, i32)> = state
            .sides
            .iter()
            .enumerate()
            .flat_map(|(side, sd)| {
                sd.pets
                    .iter()
                    .enumerate()
                    .map(move |(slot, pet)| (side as u8, slot as u8, pet.energy))
            })
            .collect();
        // ADR-571 D32：同速平局消歧（协议首动方）。仅在双方都施放且有效速度相等时
        // 把 rng_seed 临时调到让引擎同速随机与观测一致；回合结束后恢复原种子，
        // 不影响后续回合。291910 T15 岚鸟 254 同速：观测 side0 先手冰爪，
        // 引擎旧随机 side1 先手 → 顺风 +50% 使 606 vs 404。
        let saved_rng_seed = state.rng_seed;
        if let Some(first_side) = turn.observed.first_side {
            let both_cast = matches!(my_action, BattleAction::UseSkill { .. })
                && matches!(enemy_action, BattleAction::UseSkill { .. });
            if both_cast
                && engine.effective_speed(&state, 0) == engine.effective_speed(&state, 1)
            {
                let wanted = if first_side == 0 { 0u64 } else { 1u64 };
                for cand in 0..1024u64 {
                    state.rng_seed = cand;
                    if crate::engine::pseudo_random::mix_seed(&state, 0x5EED_0003) % 2 == wanted {
                        break;
                    }
                }
            }
        }
        // 回合内暂停（阵亡换人/脱离换人/分支进化）：选择接位后携带**原始动作**
        // 重入 execute_turn 直到本回合真正完成（有界 8 次防异常循环）。
        for _ in 0..8 {
            let winner = engine.execute_turn(&mut state, my_action.clone(), enemy_action.clone());
            if winner.is_some() || state.winner.is_some() {
                break;
            }
            if BattleEngine::is_paused(&state) || state.pending_evolution_direction.is_some() {
                if auto_choose_pending(&mut state, pause_preferred, observed_death_preferred) {
                    result.pause_resumes += 1;
                    continue;
                }
            }
            break;
        }
        state.rng_seed = saved_rng_seed;
        // 迅捷号位提示仅是本回合选技引导：回合结束后恢复提示前的号位序，
        // 避免后续回合传动基于被改写的顺序漂移。
        for (side, slot, old_order) in swift_order_restore.drain(..) {
            if let Some(pet) = state
                .sides
                .get_mut(side)
                .and_then(|sd| sd.pets.get_mut(slot))
            {
                pet.skill_slot_order = old_order;
            }
        }
        for (side, slot, before) in hp_before {
            let after = state
                .sides
                .get(side as usize)
                .and_then(|sd| sd.pets.get(slot as usize))
                .map(|pet| pet.current_hp)
                .unwrap_or(before);
            result.hp_deltas.push(HpDeltaRow { turn: turn.turn, side, slot, before, after });
        }
        // 特性生效点：逐特性 × 六维的非中性加成（与 UI 高亮的 trait_triggered 不同，
        // 这是「真正生效的数值贡献」，可与协议 et=9 链路对拍）。
        for side in 0..state.sides.len() {
            for (trait_name, stat, value) in engine.ability_hooks.explain_stat_bonus(&state, side) {
                result.trait_effects.push(TraitEffectRow {
                    turn: turn.turn,
                    side: side as u8,
                    trait_name,
                    stat,
                    value,
                });
            }
        }
        // 特性触发：读回合末转存的历史集合，按 instance_id 落到 (side, slot)。
        for (side, sd) in state.sides.iter().enumerate() {
            for (slot, pet) in sd.pets.iter().enumerate() {
                if state.last_turn_triggered_traits.contains(&pet.instance_id) {
                    result.trait_triggered.push(TraitTriggeredRow {
                        turn: turn.turn,
                        side: side as u8,
                        slot: slot as u8,
                    });
                }
            }
        }
        for (side, slot, before) in energy_before {
            let after = state
                .sides
                .get(side as usize)
                .and_then(|sd| sd.pets.get(slot as usize))
                .map(|pet| pet.energy)
                .unwrap_or(before);
            result.energy_deltas.push(EnergyDeltaRow { turn: turn.turn, side, slot, before, after });
        }
        if opts.watch_status {
            snapshot_statuses(&mut result, &state, turn.turn);
            result.logs.push(TurnLog {
                turn: turn.turn,
                lines: state.log[log_start..].to_vec(),
            });
            result.events.push(TurnEvents {
                turn: turn.turn,
                events: state.events[event_start..].to_vec(),
                phases: state.event_phases[event_start..].to_vec(),
            });
        }

        result.turns_compared += 1;
        let mut all_ok = true;
        for hp in &turn.observed.hp {
            result.hp_total += 1;
            let Some(pet) = state
                .sides
                .get(hp.side as usize)
                .and_then(|side| side.pets.get(hp.slot as usize))
            else {
                continue;
            };
            if pet.current_hp == hp.hp {
                result.hp_match += 1;
            } else {
                all_ok = false;
                record(
                    &mut result,
                    Divergence {
                        turn: turn.turn,
                        domain: "hp",
                        side: Some(hp.side),
                        slot: Some(hp.slot),
                        engine: serde_json::json!(pet.current_hp),
                        truth: serde_json::json!(hp.hp),
                    },
                );
            }
        }
        for (side, truth, label) in [
            (0usize, turn.observed.my_on_field, "on_field_my"),
            (1usize, turn.observed.enemy_on_field, "on_field_enemy"),
        ] {
            let Some(truth) = truth else { continue };
            result.of_total += 1;
            let engine = state.sides.get(side).map(|s| s.current_idx).unwrap_or(usize::MAX);
            if engine == truth as usize {
                result.of_match += 1;
            } else {
                all_ok = false;
                record(
                    &mut result,
                    Divergence {
                        turn: turn.turn,
                        domain: label,
                        side: Some(side as u8),
                        slot: None,
                        engine: serde_json::json!(engine),
                        truth: serde_json::json!(truth),
                    },
                );
            }
        }
        // ADR-558：deaths 为增量、hp 为当前实测；复活槽（hp>0）从当前阵亡位移除，
        // 与 apply_observed 的复活清标记同口径（对拍 deaths 域 = 当前阵亡位）。
        for death in &turn.observed.deaths {
            truth_dead.insert((death.side, death.slot));
        }
        for hp in &turn.observed.hp {
            if hp.hp > 0 {
                truth_dead.remove(&(hp.side, hp.slot));
            }
        }
        let mut engine_dead: BTreeSet<(u8, u8)> = BTreeSet::new();
        for (side, sd) in state.sides.iter().enumerate() {
            for (slot, pet) in sd.pets.iter().enumerate() {
                if pet.fainted || pet.current_hp <= 0 {
                    engine_dead.insert((side as u8, slot as u8));
                }
            }
        }
        if engine_dead == truth_dead {
            result.deaths_match_turns += 1;
        } else {
            all_ok = false;
            record(
                &mut result,
                Divergence {
                    turn: turn.turn,
                    domain: "deaths",
                    side: None,
                    slot: None,
                    engine: serde_json::json!(fmt_slots(&engine_dead)),
                    truth: serde_json::json!(fmt_slots(&truth_dead)),
                },
            );
        }
        if all_ok {
            result.full_match += 1;
        }
        result.turns.push(TurnDrive { turn: turn.turn, compared: true, full_match: all_ok });
    }
    result
}

/// 只读状态快照（PF-001 等机制证明用；不参与三域对拍）。
fn snapshot_statuses(result: &mut DriveResult, state: &BattleState, turn: i32) {
    for (side, sd) in state.sides.iter().enumerate() {
        for (slot, pet) in sd.pets.iter().enumerate() {
            for effect in &pet.status_effects {
                if effect.stacks > 0 {
                    result.status_snapshots.push(StatusSnapshot {
                        turn,
                        side: side as u8,
                        slot: slot as u8,
                        status: format!("{:?}", effect.r#type).to_lowercase(),
                        stacks: effect.stacks,
                    });
                }
            }
            let mut buffs: Vec<_> = pet.trait_buffs.iter().collect();
            buffs.sort_by_key(|(key, _)| (*key).clone());
            for (key, stacks) in buffs {
                if *stacks != 0 {
                    result.trait_buffs.push(TraitBuffSnapshot {
                        turn,
                        side: side as u8,
                        slot: slot as u8,
                        key: key.clone(),
                        stacks: *stacks,
                    });
                }
            }
        }
    }
}

fn record(result: &mut DriveResult, divergence: Divergence) {    if result.first_overall.is_none() {
        result.first_overall = Some(divergence.clone());
    }
    result
        .first_by_domain
        .entry(divergence.domain)
        .or_insert(divergence);
}

fn fmt_slots(set: &BTreeSet<(u8, u8)>) -> Vec<String> {
    set.iter().map(|(side, slot)| format!("{side}:{slot}")).collect()
}

/// 引擎态播种：包的 `sides` → `BattleState`（未知字段按契约的 `None` 处理，不猜）。
#[cfg(test)]
fn build_state(
    replay: &SessionReplay,
    skills: &BTreeMap<u64, BattleSkillSpec>,
    skill_missing: &mut u64,
) -> BattleState {
    build_state_at_level(replay, skills, skill_missing, 60)
}

fn build_state_at_level(
    replay: &SessionReplay,
    skills: &BTreeMap<u64, BattleSkillSpec>,
    skill_missing: &mut u64,
    level: i32,
) -> BattleState {
    let mut sides = Vec::new();
    for (side, seed) in replay.sides.iter().enumerate() {
        let mut ordered: Vec<_> = seed.pets.iter().collect();
        ordered.sort_by_key(|pet| pet.slot);
        let mut pets_state = Vec::new();
        let mut team_pets = Vec::new();
        for (index, pet_seed) in ordered.iter().enumerate() {
            let mut pet_skills: Vec<BattleSkillSpec> = Vec::new();
            for skill in &pet_seed.skills {
                let found = skill
                    .id
                    .and_then(|id| skills.get(&id))
                    .cloned()
                    .or_else(|| {
                        skill
                            .name
                            .as_ref()
                            .and_then(|name| skills.values().find(|spec| &spec.name == name).cloned())
                    });
                match found {
                    Some(spec) => {
                        // 官方表愿力冲击行 category=status（不结算）→ 按该宠双攻/系别重建
                        // 自适应攻击技（power 80 / counterStatus，willpower_strike 单点）。
                        let attack = pet_seed.stats.as_ref().map(|s| s.attack).unwrap_or(0);
                        let magic_attack = pet_seed
                            .stats
                            .as_ref()
                            .map(|s| s.magic_attack)
                            .unwrap_or(0);
                        let spec = spec
                            .hydrate_willpower_strike(attack, magic_attack)
                            .unwrap_or(spec);
                        if !pet_skills.iter().any(|known| known.name == spec.name) {
                            pet_skills.push(spec);
                        }
                    }
                    None => *skill_missing += 1,
                }
            }
            if pet_skills.is_empty() {
                pet_skills.push(stub_gather());
            }
            let mut spec = BattlePetSpec {
                id: format!("s{side}p{index}"),
                name: pet_seed
                    .name
                    .clone()
                    .unwrap_or_else(|| format!("pet{side}_{index}")),
                // 属性（边界层用种子库形态表填；空 = 未观测 ⇒ 回退中性）。
                // 属性决定克制，直接影响伤害与中毒/灼烧 tick（`type_resolver("poison", types)`）。
                types: if pet_seed.types.is_empty() {
                    vec!["normal".into()]
                } else {
                    pet_seed.types.clone()
                },
                // PF-002：特性注入（confId → form_traits 生成表；缺失 = None，不猜）。
                trait_name: pet_seed.trait_name.clone(),
                trait_uid: pet_seed.trait_uid.clone(),
                // 血脉注入（协议 f47 派生；缺失 = None，不猜）：色散混血判定 /
                // 愿力冲击系别等消费。
                bloodline_type: pet_seed.bloodline_type.clone(),
                bloodline_element: pet_seed.bloodline_element.clone(),
                level: pet_seed.level.unwrap_or(level),
                skills: pet_skills,
                ..Default::default()
            };
            // 协议 et=29 进化之力（首领化）：把边界层装配的首领形态种子写入 spec，
            // 供 2.1 阶段 `transform_to_leader` 切换特性/名称/属性（旧包无该字段 =
            // 保持 has_leader_form=false，行为不变）。
            if let Some(form) = replay
                .leader_transform
                .as_ref()
                .and_then(|plan| {
                    pet_seed
                        .cluster
                        .and_then(|cluster| plan.forms.get(&cluster))
                })
            {
                spec.has_leader_form = true;
                spec.leader_trait_name = form.trait_name.clone();
                spec.leader_forms = Some(vec![form.name.clone()]);
                spec.leader_form_infos = vec![LeaderFormInfo {
                    name: form.name.clone(),
                    trait_name: form.trait_name.clone(),
                    types: form.types.clone(),
                    base_stats: form.base_stats.map(|s| PetStatsSpec {
                        hp: s.hp,
                        attack: s.attack,
                        magic_attack: s.magic_attack,
                        defense: s.defense,
                        magic_defense: s.magic_defense,
                        speed: s.speed,
                    }),
                }];
            }
            // 六维（ADR-434 伤害域）：面板终值 → `spec.stats`，种族值 → `spec.base_stats`。
            // **两个字段不同口径，不能互相顶替**——把面板值填进 base_stats 会与等级/个体
            // 缩放叠加（2026-12-01 实测伤害虚高 6 倍）。各自缺失 = 保持默认（0 = 未知），
            // 引擎按既有回退处理，缺口由 measurement.registered_approximations 登记。
            if let Some(stats) = pet_seed.stats {
                spec.stats = PetStatsSpec {
                    hp: stats.hp,
                    attack: stats.attack,
                    magic_attack: stats.magic_attack,
                    defense: stats.defense,
                    magic_defense: stats.magic_defense,
                    speed: stats.speed,
                };
            }
            if let Some(base) = pet_seed.base_stats {
                spec.base_stats = PetStatsSpec {
                    hp: base.hp,
                    attack: base.attack,
                    magic_attack: base.magic_attack,
                    defense: base.defense,
                    magic_defense: base.magic_defense,
                    speed: base.speed,
                };
            }
            // ADR-560：退化链注入（化茧 natural_moe_cap / 萌化退化 / 进化之力）。
            // 旧包缺字段为空 → 保持 None（不猜）。
            if !pet_seed.devolution_chain.is_empty() {
                spec.devolution_chain = Some(
                    pet_seed
                        .devolution_chain
                        .iter()
                        .map(|stage| crate::models::battle_pet_spec::DevolutionStage {
                            name: stage.name.clone(),
                            trait_name: stage.trait_name.clone(),
                            hp: stage.hp,
                            attack: stage.attack,
                            magic_attack: stage.magic_attack,
                            defense: stage.defense,
                            magic_defense: stage.magic_defense,
                            speed: stage.speed,
                        })
                        .collect(),
                );
                // ADR-560：回放链的 spec.stats / 链阶六维都是**战斗面板值**（非种族值）。
                // 退化后引擎 `recompute_max_hp_after_devolution` 若发现 stage_bases
                // 为空，会把 spec.stats 当种族值再套一遍养成公式（实测 396 → 894，
                // 毒/灼烧 tick 按虚高 maxHp 超杀）。填 stage_bases 后退化直接以
                // 链阶面板作 max_hp（面板直取分支），与协议 hpMax 同口径。
                let stage_types = spec.types.clone();
                spec.stage_bases = pet_seed
                    .devolution_chain
                    .iter()
                    .map(|stage| {
                        (
                            PetStatsSpec {
                                hp: stage.hp,
                                attack: stage.attack,
                                magic_attack: stage.magic_attack,
                                defense: stage.defense,
                                magic_defense: stage.magic_defense,
                                speed: stage.speed,
                            },
                            stage_types.clone(),
                        )
                    })
                    .collect();
            }
            let max_hp = pet_seed.max_hp.unwrap_or(100);
            pets_state.push(PetBattleState::new(
                spec.clone(),
                index as i32,
                max_hp,
                10,
                10,
            ));
            team_pets.push(spec);
        }
        let team = BattleTeamSpec {
            player_id: format!("side{side}"),
            player_name: format!("side{side}"),
            pets: team_pets,
            // 仅当包内存在该侧的进化之力事件时才声明共鸣魔法=进化之力；
            // 其余情况保持 None（不开启未观测的共鸣魔法）。
            resonance_magic: replay
                .leader_transform
                .as_ref()
                .filter(|plan| !plan.turns[side].is_empty())
                .map(|_| "进化之力".to_string()),
        };
        sides.push(BattleSide::new(team, pets_state));
    }
    let mut state = BattleState::new(sides);
    // 局初在场位：优先用契约的 `initial`（协议首帧锚）；缺失才回退首回合观测。
    let mut initial_my = replay.initial.my_on_field;
    let mut initial_enemy = replay.initial.enemy_on_field;
    if initial_my.is_none() && initial_enemy.is_none() {
        if let Some(first) = replay.turns.first() {
            initial_my = first.observed.my_on_field;
            initial_enemy = first.observed.enemy_on_field;
        }
    }
    if let Some(slot) = initial_my {
        if (slot as usize) < state.sides[0].pets.len() {
            state.sides[0].current_idx = slot as usize;
        }
    }
    if let Some(slot) = initial_enemy {
        if (slot as usize) < state.sides[1].pets.len() {
            state.sides[1].current_idx = slot as usize;
        }
    }
    // ADR-565：局初首发精灵的入场回合 = 第 1 回合（burst_entry_turn 默认 -1 使
    // 首回合迸发技能（电弧+40/天旋地转+30/双联脉冲多次）全部丢窗口；129922 T1
    // 电弧 250 vs 376 实证）。切换入场路径在换人阶段/静默切换处另行写入。
    for side in 0..2usize {
        let idx = state.sides[side].current_idx;
        if let Some(pet) = state.sides[side].pets.get_mut(idx) {
            pet.burst_entry_turn = state.turn;
        }
    }
    state
}

/// 队伍级印记合并：同 `MarkType` 取最大层数（同一印记多个变体 id 不叠加）。
fn merge_mark_stacks(marks: &mut Vec<(MarkType, i32)>, mark: MarkType, stacks: i32) {
    let stacks = stacks.clamp(1, 99);
    if let Some((_, current)) = marks.iter_mut().find(|(kind, _)| *kind == mark) {
        *current = (*current).max(stacks);
    } else {
        marks.push((mark, stacks));
    }
}

/// 用协议快照重建侧级印记：清掉引擎既知印记后按观测共存写入（协议权威）。
///
/// `observed` 已按 `MarkType` 归并（同类型取最大层数）；只写协议可判定的印记。
fn apply_mark_snapshot(
    side: &mut BattleSide,
    observed: &[(MarkType, i32)],
) -> usize {
    for mark in crate::protocol_effects::ALL_TEAM_MARK_TYPES {
        side.clear_mark(*mark);
    }
    let mut applied = 0usize;
    for (mark, stacks) in observed {
        if *stacks > 0 {
            side.add_coexisting_mark(*mark, (*stacks).clamp(0, 99));
            applied += 1;
        }
    }
    applied
}

/// 奉献族（队伍级，`devotion_buff.rs:62` 单点同口径）→ 引擎 `DevotionType`。
/// 协议按簇下发但语义是**队伍级**（挂任意一只），取最大值。
fn protocol_devotion(id: u64) -> Option<crate::models::devotion_type::DevotionType> {
    use crate::models::devotion_type::DevotionType;
    match id {
        20640010 => Some(DevotionType::Power),
        20640020 => Some(DevotionType::Combo),
        20640030 => Some(DevotionType::Bind),
        20640040 => Some(DevotionType::Doze),
        20640050 => Some(DevotionType::Cocoon),
        _ => None,
    }
}

/// 把回合前的协议效果快照注入引擎态（只在驱动器回放路径；生产不经过这里）。
///
/// - 簇 → 精灵：按 `PetSeed.cluster` 对到 `(side, slot)`；对不上的簇整条跳过（不猜）；
/// - 毒印 → **优先走 `marks_before_turn`**（队伍级「最新写入」；契约 additive 字段，
///   探针按帧序逐侧跟踪）。按簇残值是陈旧快照共存，取 max/last 都是猜——旧路径
///   （字段缺席的旧包）才按簇聚合，且按侧取 max（曾按宠物迭代 last-wins，s060 T31
///   把 11 层印记注成最后一只 405 的 1 层）；
/// - 奉献（队伍级）→ 先按侧聚合（同侧多簇同现取**最大**——协议 13/13：虫群段数 =
///   1 + 队伍内草虫冲击层数最大值，不是求和），循环后**覆盖**为协议值、缺席即清零；
/// - 未映射条目如实计数（L1-019），调用方落报告。
fn inject_effects(
    state: &mut BattleState,
    replay: &SessionReplay,
    by_cluster: &std::collections::BTreeMap<String, std::collections::BTreeMap<u64, i32>>,
    marks_before_turn: Option<&std::collections::BTreeMap<u8, std::collections::BTreeMap<u64, i32>>>,
    result: &mut DriveResult,
) {
    use crate::models::devotion_type::DevotionType;
    use crate::protocol_effects::{apply_effects_to_pet, protocol_mark_type, ProtocolEffect};

    // 奉献按侧聚合（DevotionType 只实现 Hash/Eq ⇒ 用 HashMap）；`side_observed` = 该侧
    // 至少有一个簇出现在协议快照里（空字典也算观测到）。
    let mut devotions_by_side: [std::collections::HashMap<DevotionType, i32>; 2] = Default::default();
    let mut side_observed = [false; 2];
    // 旧包回退：按簇提取印记，按侧聚合取 max（不用 last-wins）。
    let mut marks_by_side: [Vec<(MarkType, i32)>; 2] = [Vec::new(), Vec::new()];
    let use_fresh_marks = marks_before_turn.is_some();

    for (side, seed) in replay.sides.iter().enumerate() {
        for pet_seed in &seed.pets {
            let Some(cluster) = pet_seed.cluster else { continue };
            let Some(effects) = by_cluster.get(&cluster.to_string()) else { continue };
            side_observed[side] = true;
            let slot = pet_seed.slot as usize;
            if effects.is_empty() {
                // DBT-ENGINE-054：快照明确为空 ⇒ 萌化目标 0（解除萌化沿链回升；与生产真值通道同口径）。
                if let Some(pet) = state.sides[side].pets.get_mut(slot) {
                    pet.sync_moe_stacks_from_protocol(0);
                }
                continue;
            }
            let mut rest: Vec<ProtocolEffect> = Vec::new();
            for (id, stacks) in effects {
                // 队伍级印记（中毒/湿润/光合/星陨/减速/龙噬/降棘/降灵/风起/蓄势/攻击/蓄电）：
                // 优先由 `marks_before_turn` 的最新写入快照统一重建；旧包按簇聚合。
                // 湿润印记另有「全技能能耗-1」单宠状态，仍交 apply_effects_to_pet 处理。
                if let Some(mark) = protocol_mark_type(*id) {
                    if !use_fresh_marks && mark != MarkType::Wet {
                        merge_mark_stacks(&mut marks_by_side[side], mark, *stacks);
                        result.injected_effects += 1;
                    }
                    if mark != MarkType::Wet {
                        continue;
                    }
                }
                if let Some(devotion) = protocol_devotion(*id) {
                    let entry = devotions_by_side[side].entry(devotion).or_insert(0);
                    *entry = (*entry).max(*stacks);
                    result.injected_effects += 1;
                    continue;
                }
                rest.push(ProtocolEffect {
                    id: *id,
                    stacks: *stacks,
                    // 协议显示名由包携带（契约 `effect_names`，边界层装配）；有名且命中
                    // 已注册特性的效果才能落到 trait_buffs[特性名]。旧包无此字段 ⇒ None，
                    // 该路径不生效、照旧走未映射留痕（不猜名）。
                    name: replay.effect_names.as_ref().and_then(|names| names.get(id).cloned()),
                });
            }
            if rest.is_empty() {
                // 快照只含毒印/奉献（无萌化条目）⇒ 同样视同萌化目标 0。
                if let Some(pet) = state.sides[side].pets.get_mut(slot) {
                    pet.sync_moe_stacks_from_protocol(0);
                }
                continue;
            }
            let on_field = state.sides[side].current_idx == slot;
            let Some(pet) = state.sides[side].pets.get_mut(slot) else {
                continue };
            // 驱动器回放路径**两侧都写**能力等级：ADR-170 的「敌方跳过」是防生产环境
            // 「协议注入 + 反解观测」双计；回放没有反解通道，不覆盖就缺输入
            // （authority_split.json A 档第 1 条）。
            let receipt = apply_effects_to_pet(pet, true, on_field, &rest);
            result.injected_effects += receipt.applied as u64;
            result.unmapped_effects += receipt.unmapped as u64;
            for (id, _stacks) in &receipt.unmapped_ids {
                *result.unmapped_effect_ids.entry(*id).or_insert(0) += 1;
            }
        }
    }

    // 奉献**覆盖**为协议值（A 档：队伍级由协议权威；缺席即清零）。此前是 `max` 累加：
    // 引擎自己的花精灵随机奉献（类型随机、回合末触发）多出来的层永远降不回去，虫群
    // 段数只升不降（s013 T7 协议 0 层引擎 1；s004 T23 协议 3 层引擎 6）。回合内引擎自己
    // 加的奉献（同回合虫群过境 +1）仍即时生效，到下一回合初再被协议快照校正。
    // 主类型与历史别名一并重建（`devotion_stacks` = 主 + 别名，防别名残留双计）。
    for side in 0..2 {
        if !side_observed[side] {
            continue;
        }
        let sd = &mut state.sides[side];
        for devotion in DevotionType::CANONICAL {
            let value = devotions_by_side[side].get(&devotion).copied().unwrap_or(0).max(0);
            sd.devotions.remove(&devotion);
            if let Some(alias) = devotion.legacy_alias() {
                sd.devotions.remove(&alias);
            }
            if value > 0 {
                sd.devotions.insert(devotion, value);
            }
        }
    }

    // 队伍级印记：优先「最新写入」快照（`marks_before_turn` 为协议权威，0/缺席 ⇒ 清）；
    // 旧包回退按簇聚合（仅清准备写入的印记，保持旧语义）。
    if let Some(by_side) = marks_before_turn {
        // 协议原始印记 id 的「不同种数」：引擎 MarkType 把 20490020/21 合并为
        // Spirit，动态计数少 1（123387 T17 场上 6 种原始印记 → 动态 5 种，协议
        // 20011588:6 晚一回合才下发；和弦共振未拿到协议层数时按原始 id 种数补）。
        let raw_mark_kinds: std::collections::HashSet<u64> = by_side
            .values()
            .flat_map(|marks| {
                marks.iter().filter_map(|(id, stacks)| {
                    (*stacks > 0 && protocol_mark_type(*id).is_some()).then_some(*id)
                })
            })
            .collect();
        for (side, marks) in by_side {
            let Some(sd) = state.sides.get_mut(*side as usize) else { continue };
            let mut observed: Vec<(MarkType, i32)> = Vec::new();
            for (id, stacks) in marks {
                if let Some(mark) = protocol_mark_type(*id) {
                    merge_mark_stacks(&mut observed, mark, *stacks);
                }
            }
            let applied = apply_mark_snapshot(sd, &observed);
            result.injected_effects += applied as u64;
        }
        if !raw_mark_kinds.is_empty() {
            let n = raw_mark_kinds.len() as i32;
            for side in &mut state.sides {
                for pet in &mut side.pets {
                    if pet.spec.trait_name.as_deref() == Some("和弦共振") {
                        let e = pet.trait_buffs.entry("和弦共振".to_string()).or_insert(0);
                        *e = (*e).max(n);
                    }
                }
            }
        }
    } else {
        for side in 0..2 {
            if marks_by_side[side].is_empty() {
                continue;
            }
            let applied = apply_mark_snapshot(&mut state.sides[side], &marks_by_side[side]);
            result.injected_effects += applied as u64;
        }
    }
}

/// 只写观测到的槽位；未观测的不动（不猜）。
///
/// 写入顺序（ADR-558）：先写增量阵亡 `deaths`，再写本回合实测 `hp`。
/// 累计阵亡集合只增不减，而协议 `hp>0` 是当前存活的权威事实；若同槽
/// 已记阵亡却观测到 `hp>0`，按 `protocol_apply::revive_now` 同口径解除
/// 阵亡（`fainted / faint_accounted / death_round` 一并复位），避免把
/// 复活/假死槽永久锁死在死亡态（此前 Table2 提前判负根因）。
fn apply_observed(state: &mut BattleState, observed: &TurnObserved) {
    apply_observed_state(state, observed);
    apply_observed_on_field(state, observed);
}

/// 写回合末状态（阵亡增量、HP、hpMax）；不碰 current_idx。
fn apply_observed_state(state: &mut BattleState, observed: &TurnObserved) {
    let replay_turn = state.turn;
    for death in &observed.deaths {
        if let Some(pet) = state
            .sides
            .get_mut(death.side as usize)
            .and_then(|side| side.pets.get_mut(death.slot as usize))
        {
            pet.fainted = true;
            pet.current_hp = 0;
            // 与引擎/真值注入同口径维护 death_round（回放/对拍链当前无 structural 读者，
            // 但保持字段不变量「fainted ⇒ death_round 有值」）。
            if pet.death_round.is_none() {
                pet.death_round = Some(replay_turn);
            }
            // 重锚写入的阵亡是**已发生事实**（死亡轮次已在引擎外结算）；若留
            // `faint_accounted=false`，下一回合 pre_action 会再次把该宠当"新阵亡"
            // 触发自动换人并置 skip_to_end ⇒ 双方连续跳过技能阶段（Table2 回放停滞根因）。
            pet.faint_accounted = true;
        }
    }
    // ADR-558：实测 HP 晚于累计阵亡标记；hp>0 是协议证实的复活/存活，
    // 与 protocol_apply::revive_now 同一字段不变量（不猜、不借视觉）。
    for hp in &observed.hp {
        if let Some(pet) = state
            .sides
            .get_mut(hp.side as usize)
            .and_then(|side| side.pets.get_mut(hp.slot as usize))
        {
            pet.current_hp = hp.hp;
            if hp.hp > 0 && pet.fainted {
                pet.fainted = false;
                pet.faint_accounted = false;
                pet.death_round = None;
            }
            if pet.current_hp > pet.max_hp {
                pet.max_hp = pet.current_hp;
            }
        }
    }
    // 协议 hpMax 权威写入（ADR-506 §D5 根修：此前 max_hp 无协议写者，萌化退化/回升
    // 改 spec.stats 后 max_hp 停在种子值，HP% 对照整局失真）。生产口径 = 协议 hpMax
    // 权威（sync_moe_stacks_from_protocol 不重算 maxHp 同源）；因此观测到即整写，
    // 不做 grow-only。只在 hp_max > 0 时写（0/负 = 脏值；未采集 = 空表，保持引擎自身
    // 推导，不猜——L1-019）。回合帧观测（每回合 1–2 帧、同回合取末帧）⇒ 滞后至多
    // 一回合，退化发生的当回合仍用旧 max（与 hp 的回合末口径对称），下一回合收敛。
    //
    // ★current 与 max 冲突时按「哪个事实更晚」分叉（复核修正：无条件截断会把
    // 回升+治疗场景里更新的 current 压回陈旧 max）：
    // - 本回合有该槽的 HP 行（回合内执行同步，晚于回合帧）⇒ current 比 max 观测新：
    //   抬 max 到 current 维持不变量（max 取两事实的并集下界，下一回合回合帧收敛）；
    // - 本回合无 HP 行 ⇒ current 是更早的旧值（种子/上回回末），回合帧 max 是最新
    //   事实：截断 current（真值侧 current ≤ 真实 max——萌化退化压缩的正是这种
    //   「current 停在旧 max」形态，即本修复要治的本体）。
    for m in &observed.hp_max {
        if m.hp_max <= 0 {
            continue;
        }
        if let Some(pet) = state
            .sides
            .get_mut(m.side as usize)
            .and_then(|side| side.pets.get_mut(m.slot as usize))
        {
            let old_max = pet.max_hp;
            let hp_observed_this_turn =
                observed.hp.iter().any(|h| h.side == m.side && h.slot == m.slot);
            pet.max_hp = m.hp_max;
            // ADR-571 D32：种子 max 来自退化阶/旧形态而协议 hpMax 抬高的**满血**
            // 精灵（current == 旧 max 且本回合无 HP 行），current 同步抬到新 max。
            // 270818 卡洛儿 cluster405 种子 max 366（古钟蛇）但实战 hpMax 401，
            // 满血换上却被按 366 计，T18 误判阵亡→生命格提前归0→提前结束 4 局。
            if !hp_observed_this_turn && pet.current_hp == old_max && pet.max_hp > old_max {
                pet.current_hp = pet.max_hp;
            }
            if pet.current_hp > pet.max_hp {
                if hp_observed_this_turn {
                    pet.max_hp = pet.current_hp;
                } else {
                    pet.current_hp = pet.max_hp;
                }
            }
        }
    }
    // 当前出战位由 `apply_observed_on_field` 单点写入（见 drive 的回合起始锚定）。
}

/// 当前出战位锚定：只接受存活真身；观测滞后/陈旧指向已阵亡槽时保持引擎当前接位宠。
fn apply_observed_on_field(state: &mut BattleState, observed: &TurnObserved) {
    for (side_idx, slot) in [
        (0usize, observed.my_on_field),
        (1usize, observed.enemy_on_field),
    ] {
        let Some(slot) = slot else { continue };
        let Some(side) = state.sides.get_mut(side_idx) else { continue };
        let Some(pet) = side.pets.get(slot as usize) else { continue };
        if !pet.fainted && !pet.is_placeholder {
            side.current_idx = slot as usize;
        }
    }
}

fn current_pet(state: &BattleState, side: usize) -> Option<&PetBattleState> {
    let sd = state.sides.get(side)?;
    sd.pets.get(sd.current_idx)
}

/// 协议技能身份 → 引擎**运行时技能面**索引（与 UseSkill skill_index 同一空间：
/// 携带面 + 本回合槽位变形（借用/复写/取念）+ extra_skills）。旧实现只查
/// `spec.skills`：借用/复写槽位变形后观测到的技能在运行时面第 X 槽（可能是
/// 1/3 号位条件位），却落到 appended spec 下标末尾，号位条件/形态语义全错
/// （156844 T18 伊贝粉粉借用离子震荡 应 3 号位 +40，旧实现判末尾无加成）。
fn find_skill_index(
    pet: &PetBattleState,
    skill_id: Option<u64>,
    skill_name: Option<&str>,
) -> Option<usize> {
    let face = pet.runtime_skills();
    if let Some(id) = skill_id {
        let target = format!("skill_{id}");
        if let Some(index) = face.iter().position(|spec| spec.id == target) {
            return Some(index);
        }
        if let Some(index) = face.iter().position(|spec| spec.id == id.to_string()) {
            return Some(index);
        }
    }
    skill_name.and_then(|name| face.iter().position(|spec| spec.name == name))
}

/// 协议观测施放 = 本回合变形槽（借用/复写/取念）抽到的技能的真源。
///
/// 旧实现把观测到的变形技能追加到 `spec.skills` 末尾再按运行时面找到末尾下标
///（156844 T18 伊贝粉粉借用离子震荡本应占 3 号位，却判成第 9 槽 → 离子震荡
/// 3 号位 +40 失效、伤害 123 vs 观测 177）。仅当携带面（前 4 槽）恰有一个
/// 变形源技能且观测技能不在非变形携带槽时，才把该变形槽覆写为观测技能；
/// 多变形槽无法从单视角确定具体槽位，不猜（保留旧行为）。
fn apply_observed_morph_override(
    pet: &mut PetBattleState,
    observed: &BattleSkillSpec,
) -> Option<usize> {
    let carried: Vec<(usize, &BattleSkillSpec)> = pet
        .spec
        .skills
        .iter()
        .take(4)
        .enumerate()
        .collect();
    // 观测技能本来就是携带槽（非变形）→ 无需替身槽。两侧都按基名归一：
    // 「应对！能量守恒」等变体观测名须命中携带槽「能量守恒」，否则会被误判为
    // 变形技能、把变形槽（取念）整格覆写并破坏原应对减伤动作（148626 T17）。
    let observed_base = BattleSkillSpec::base_skill_name(&observed.name);
    if carried.iter().any(|(_, s)| {
        s.name == observed.name || BattleSkillSpec::base_skill_name(&s.name) == observed_base
    }) {
        return None;
    }
    let morph_sources: Vec<usize> = carried
        .iter()
        .filter(|(_, s)| {
            let base = BattleSkillSpec::base_skill_name(&s.name);
            matches!(base, "借用" | "复写" | "取念")
        })
        .map(|(i, _)| *i)
        .collect();
    if morph_sources.len() != 1 {
        return None;
    }
    let slot = morph_sources[0];
    pet.skill_morphs
        .get_or_insert_with(std::collections::HashMap::new)
        .insert(slot as i32, observed.clone());
    // 引擎回合开始 1.6 随机变形可能因候选为空置 vacant 位；协议观测已给出
    // 本回合真实变形技能，必须一并清掉 vacant 位，否则 skill_phase_resolver
    // 会把该槽动作静默清空（432356 T4 跺地 / 144236 T21 天体吸积 实证）。
    pet.vacant_morph_slots &= !(1u32.checked_shl(slot as u32).unwrap_or(0));
    Some(slot)
}

/// ADR-560：把协议观测到的「换人同回合迅捷施放」技能排到入场精灵号位序首位，
/// 让翼轴/快锤/飓风等按 `skill_slot_order` 选 1 号位迅捷的钩子选对技能。
/// 只调整号位序（不猜技能面顺序）；找不到匹配技能则不动。
fn apply_swift_order_hint(
    state: &mut BattleState,
    side: usize,
    slot: usize,
    swift_skill_id: u64,
    skills: &BTreeMap<u64, BattleSkillSpec>,
    restore: &mut Vec<(usize, usize, Vec<i32>)>,
) {
    let Some(pet) = state
        .sides
        .get_mut(side)
        .and_then(|sd| sd.pets.get_mut(slot))
    else {
        return;
    };
    let target_name = skills.get(&swift_skill_id).map(|s| s.name.clone());
    let target_base = target_name
        .as_deref()
        .map(BattleSkillSpec::base_skill_name)
        .map(str::to_string);
    let idx = pet.spec.skills.iter().position(|s| {
        s.id == format!("skill_{swift_skill_id}")
            || s.id == swift_skill_id.to_string()
            || target_name.as_deref() == Some(s.name.as_str())
            || target_base.as_deref() == Some(s.name.as_str())
    });
    let Some(idx) = idx else { return };
    let old_order = pet.skill_slot_order.clone();
    if pet.skill_slot_order.is_empty() {
        pet.skill_slot_order = (0..pet.spec.skills.len() as i32).collect();
    }
    let idx_i = idx as i32;
    if let Some(pos) = pet.skill_slot_order.iter().position(|v| *v == idx_i) {
        let moved = pet.skill_slot_order.remove(pos);
        pet.skill_slot_order.insert(0, moved);
        if pet.skill_slot_order != old_order {
            restore.push((side, slot, old_order));
        }
    }
}

/// ADR-560：观测动作是「本回合该技能成功释放」的协议事实；若引擎因冷却计时
/// 口径差（敌方 state 恒 0 / 防御技基础冷却 / 上锁 / 换下返场）仍挂冷却，
/// 执行前清掉并留痕，避免引擎拒绝合法观测动作造成连锁错位。
fn clear_observed_cast_cooldown(
    pet: &mut PetBattleState,
    skill_index: usize,
    result: &mut DriveResult,
) {
    // 用运行时技能面（含借用/复写/取念变形槽）：变形槽静态名是「借用」，
    // 观测施放实际是变形后的技能名，按静态名清冷却会清错键。
    let Some(name) = pet
        .runtime_skills()
        .get(skill_index)
        .map(|s| s.name.clone())
    else {
        return;
    };
    let base = BattleSkillSpec::base_skill_name(&name).to_string();
    let mut cleared = false;
    for key in [name, base] {
        if pet.skill_cooldowns.remove(&key).is_some() {
            cleared = true;
        }
        pet.cooldowns_applied_this_turn.remove(&key);
    }
    if cleared {
        result.observed_cast_cleared_cooldown += 1;
    }
}

fn action_for(
    state: &mut BattleState,
    side: usize,
    record: Option<&ActionRecord>,
    skills: &BTreeMap<u64, BattleSkillSpec>,
    result: &mut DriveResult,
    swift_order_restore: &mut Vec<(usize, usize, Vec<i32>)>,
) -> BattleAction {
    // ADR-559（ADR-557 §4 P0 第 2 项）：无观测动作 ⇒ 引擎已支持 Wait，
    // 不得用首个攻击技兜底造伤害并抢先后手（此前 183 侧回合中 78 次纯造 only_engine）。
    if record.is_none() {
        result.fallback_actions += 1;
        return BattleAction::Wait;
    }
    if let Some(record) = record {
        match record.kind {
            ActionKind::Cast => {
                let choice = record
                    .skill_choice
                    .as_deref()
                    .map(crate::models::skill_choice::SkillChoice::parse);
                if record.source == Provenance::Observed {
                    // 愿力冲击协议 id 族（770000x/770010x）在官方表 category=status，不能
                    // 直接按表行结算；按当前宠双攻 + 表内系别/ID 族构造 willpower_strike。
                    let is_wish = record
                        .skill_id
                        .is_some_and(BattleSkillSpec::is_willpower_strike_id)
                        || record
                            .skill_name
                            .as_deref()
                            .is_some_and(BattleSkillSpec::is_willpower_strike_display_name);
                    if is_wish {
                        if let Some(pet) = state
                            .sides
                            .get_mut(side)
                            .and_then(|sd| sd.pets.get_mut(sd.current_idx))
                        {
                            let existing = pet
                                .spec
                                .skills
                                .iter()
                                .position(|s| s.name == "愿力冲击");
                            let index = existing.or_else(|| {
                                let element = record
                                    .skill_id
                                    .and_then(|id| skills.get(&id))
                                    .map(|s| s.r#type.clone())
                                    .filter(|t| !t.trim().is_empty())
                                    .or_else(|| {
                                        record
                                            .skill_id
                                            .and_then(BattleSkillSpec::willpower_element_from_id)
                                            .map(str::to_string)
                                    })?;
                                let wish = BattleSkillSpec::willpower_strike(
                                    format!("skill_{}", record.skill_id.unwrap_or(0)),
                                    &element,
                                    pet.spec.stats.attack,
                                    pet.spec.stats.magic_attack,
                                );
                                pet.spec.skills.push(wish);
                                result.skill_face_learned += 1;
                                Some(pet.spec.skills.len() - 1)
                            });
                            if let Some(skill_index) = index {
                                clear_observed_cast_cooldown(pet, skill_index, result);
                                return BattleAction::UseSkill {
                                    skill_index,
                                    use_resonance: false,
                                    skill_choice: choice,
                                };
                            }
                        }
                    }
                    // 借用/复写/取念：观测施放即本回合变形结果（协议事实）；先看
                    // 是否可落回唯一变形槽，避免追加到技能面末尾导致号位错位。
                    if let Some(spec) = record
                        .skill_id
                        .and_then(|id| skills.get(&id))
                        .or_else(|| {
                            record.skill_name.as_deref().and_then(|name| {
                                skills.values().find(|s| s.name == name)
                            })
                        })
                        .cloned()
                    {
                        let override_idx = state
                            .sides
                            .get_mut(side)
                            .and_then(|sd| sd.pets.get_mut(sd.current_idx))
                            .and_then(|pet| {
                                let idx = apply_observed_morph_override(pet, &spec);
                                if let Some(slot) = idx {
                                    clear_observed_cast_cooldown(pet, slot, result);
                                }
                                idx
                            });
                        if let Some(skill_index) = override_idx {
                            return BattleAction::UseSkill {
                                skill_index,
                                use_resonance: false,
                                skill_choice: choice,
                            };
                        }
                    }
                    let found = current_pet(state, side).and_then(|pet| {
                        find_skill_index(pet, record.skill_id, record.skill_name.as_deref())
                    });
                    if let Some(index) = found {
                        if let Some(pet) = state
                            .sides
                            .get_mut(side)
                            .and_then(|sd| sd.pets.get_mut(sd.current_idx))
                        {
                            clear_observed_cast_cooldown(pet, index, result);
                        }
                        return BattleAction::UseSkill {
                            skill_index: index,
                            use_resonance: false,
                            skill_choice: choice,
                        };
                    }
                    // 技能在表但不在该宠当前技能面（过山车/传动/形态切换/观测学习）：
                    // 协议说「它用了 X」就是技能面事实 ⇒ 补进面再映射（与探针同口径，不是猜）。
                    if let Some(spec) = record
                        .skill_id
                        .and_then(|id| skills.get(&id))
                        .or_else(|| {
                            record.skill_name.as_deref().and_then(|name| {
                                skills.values().find(|s| s.name == name)
                            })
                        })
                    {
                        if let Some(pet) = state.sides.get_mut(side).and_then(|sd| sd.pets.get_mut(sd.current_idx)) {
                            if !pet.spec.skills.iter().any(|s| s.name == spec.name) {
                                pet.spec.skills.push(spec.clone());
                                result.skill_face_learned += 1;
                            }
                            if let Some(index) = find_skill_index(pet, record.skill_id, record.skill_name.as_deref()) {
                                clear_observed_cast_cooldown(pet, index, result);
                                return BattleAction::UseSkill {
                                    skill_index: index,
                                    use_resonance: false,
                                    skill_choice: choice,
                                };
                            }
                        }
                    }
                    result.skill_missing += 1;
                }
                // Fallback 记录：按记录的技能名再试一次，失败才用通用兜底。
                if let Some(index) = current_pet(state, side).and_then(|pet| {
                    find_skill_index(pet, record.skill_id, record.skill_name.as_deref())
                }) {
                    result.fallback_actions += 1;
                    return BattleAction::UseSkill {
                        skill_index: index,
                        use_resonance: false,
                        skill_choice: None,
                    };
                }
            }
            ActionKind::Switch => {
                if let Some(slot) = record.to_slot {
                    if let Some(swift_skill_id) = record.swift_skill_id {
                        apply_swift_order_hint(
                            state,
                            side,
                            slot as usize,
                            swift_skill_id,
                            skills,
                            swift_order_restore,
                        );
                    } else if let Some(pet) = state
                        .sides
                        .get_mut(side)
                        .and_then(|sd| sd.pets.get_mut(slot as usize))
                    {
                        // 协议换人无 swiftSkillId = 本回合未释放迅捷，抑制引擎
                        // 自行扫 isSwift 技能补放（375124 T17 龙卷风 only_engine）。
                        pet.trait_buffs.insert("_obsNoAutoSwift".to_string(), 1);
                    }
                    return BattleAction::SwitchPet {
                        pet_index: slot as usize,
                        use_resonance: false,
                    };
                }
            }
        }
    }
    result.fallback_actions += 1;
    fallback_action(state, side)
}

fn fallback_action(state: &BattleState, side: usize) -> BattleAction {
    let Some(pet) = current_pet(state, side) else {
        return BattleAction::Wait;
    };
    for (index, skill) in pet.spec.skills.iter().enumerate() {
        if (skill.category == "physical" || skill.category == "magical")
            && pet.energy >= skill.energy_cost
        {
            return BattleAction::UseSkill {
                skill_index: index,
                use_resonance: false,
                skill_choice: None,
            };
        }
    }
    let index = pet
        .spec
        .skills
        .iter()
        .position(|skill| skill.name == "聚能")
        .unwrap_or_else(|| pet.spec.skills.len().saturating_sub(1));
    BattleAction::UseSkill {
        skill_index: index,
        use_resonance: false,
        skill_choice: None,
    }
}

fn stub_gather() -> BattleSkillSpec {
    BattleSkillSpec {
        id: "stub_gather".into(),
        name: "聚能".into(),
        r#type: "normal".into(),
        category: "status".into(),
        power: 0,
        energy_cost: 0,
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_record::session_replay::{
        ActionRecord, Comparable, EnergyInit, HpMaxObs, HpObs, Measurement, Meta, PetSeed, SideSeed,
        SkillSeed, TurnRecord, TypeChart,
    };

    fn skill(id: u64) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("skill_{id}"),
            name: format!("技能{id}"),
            r#type: "normal".into(),
            category: "physical".into(),
            power: 40,
            energy_cost: 1,
            max_hits: Some(2),
            ..Default::default()
        }
    }

    fn skills() -> BTreeMap<u64, BattleSkillSpec> {
        BTreeMap::from([(1u64, skill(1)), (2u64, skill(2))])
    }

    fn replay(turn: i32, action: Option<ActionRecord>, hp: i32) -> SessionReplay {
        let pet = PetSeed {
            slot: 0,
            cluster: None,
            name: Some("甲".into()),
            level: Some(60),
            max_hp: Some(300),
            skills: vec![SkillSeed { id: Some(1), name: None }],
            trait_name: None,
            trait_uid: None,
            types: Vec::new(),
            bloodline_id: None,
            bloodline_type: None,
            bloodline_element: None,
            stats: None,
            base_stats: None,
            devolution_chain: Vec::new(),
            stats_provenance: Provenance::Absent,
            skills_provenance: Provenance::Protocol,
        };
        let enemy = PetSeed {
            slot: 0,
            cluster: None,
            name: Some("乙".into()),
            level: Some(60),
            max_hp: Some(300),
            skills: vec![SkillSeed { id: Some(2), name: None }],
            trait_name: None,
            trait_uid: None,
            types: Vec::new(),
            bloodline_id: None,
            bloodline_type: None,
            bloodline_element: None,
            stats: None,
            base_stats: None,
            devolution_chain: Vec::new(),
            stats_provenance: Provenance::Absent,
            skills_provenance: Provenance::Observed,
        };
        let mut replay = SessionReplay::new(
            Meta {
                battle_id: "b1".into(),
                source: "test".into(),
                fidelity: None,
                captured_at: None,
            },
            Measurement {
                stats_injected: false,
                type_chart: TypeChart::Neutral,
                energy_init: EnergyInit::Default10,
                registered_approximations: Vec::new(),
            },
            [
                SideSeed { pets: vec![pet] },
                SideSeed { pets: vec![enemy] },
            ],
        );
        replay.turns.push(TurnRecord {
            turn,
            actions: [
                action,
                Some(ActionRecord {
                    kind: ActionKind::Cast,
                    actor_slot: Some(0),
                    skill_id: Some(2),
                    skill_name: None,
                    counter_variant: false,
                    to_slot: None,
                    swift_skill_id: None,
                    skill_choice: None,
                    source: Provenance::Observed,
                }),
            ],
            observed: TurnObserved {
                my_on_field: Some(0),
                enemy_on_field: Some(0),
                hp: vec![HpObs { side: 0, slot: 0, hp }],
                hp_max: Vec::new(),
                deaths: Vec::new(),
                effects_before_turn: None,
                marks_before_turn: None,
                energy_before_turn: None,
                weather_before_turn: None,
                skill_states_before_turn: None,
                stats_before_turn: None,
                random_stat_rolls: None,
                first_side: None,
            },
            comparable: Comparable::new(true, false, true, Vec::new()),
        });
        replay
    }

    fn action(id: u64) -> ActionRecord {
        ActionRecord {
            kind: ActionKind::Cast,
            actor_slot: Some(0),
            skill_id: Some(id),
            skill_name: None,
            counter_variant: false,
            to_slot: None,
            swift_skill_id: None,
            skill_choice: None,
            source: Provenance::Observed,
        }
    }

    /// ADR-506 §D5 根修：协议 hpMax 权威写入（含下调；旧 grow-only 会让萌化退化后
    /// max_hp 停在种子值）。未采集（空表）= 旧语料，保持引擎自身推导不猜。
    /// current 与 max 冲突时按「哪个事实更晚」分叉（本回合有 HP 行 ⇒ 抬 max；
    /// 无 HP 行 ⇒ 截 current）。
    #[test]
    fn observed_hp_max_is_authoritative() {
        let skills = skills();
        let mut replay = replay(2, Some(action(1)), 180);
        let mut missing = 0u64;
        let mut state = build_state(&replay, &skills, &mut missing);
        assert_eq!(state.sides[0].pets[0].max_hp, 300, "种子 max");

        // 主场景①（萌化退化、本回合无 HP 变化）：仅 hpMax 行 ⇒ 权威下调 +
        // current 截到新 max（current 是种子/旧值——修复本体：max 不再停在种子值）。
        replay.turns[0].observed.hp_max = vec![HpMaxObs { side: 0, slot: 0, hp_max: 200 }];
        replay.turns[0].observed.hp = Vec::new();
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 200);
        assert_eq!(state.sides[0].pets[0].current_hp, 200, "无 HP 行 ⇒ 截 current");

        // 主场景②（回升+治疗、本回合有更晚的 HP 观测）：hp=260 晚于回合帧
        // hpMax=200 ⇒ current 保留，max 抬到 current（并集下界，下回合回合帧收敛）。
        replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 260 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 260, "有 HP 行 ⇒ 抬 max");
        assert_eq!(state.sides[0].pets[0].current_hp, 260, "current 不被陈旧 max 截断");

        // 有 HP 行且 hpMax ≥ current（主写入路径，无冲突不进分叉）⇒ 权威整写。
        replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 240 }];
        replay.turns[0].observed.hp_max = vec![HpMaxObs { side: 0, slot: 0, hp_max: 300 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 300, "hpMax ≥ current ⇒ 权威写");
        assert_eq!(state.sides[0].pets[0].current_hp, 240);

        // 未采集（空表）⇒ hpMax 不写（current 保持本回合 HP 行值）。
        replay.turns[0].observed.hp_max = Vec::new();
        replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 150 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 300);
        assert_eq!(state.sides[0].pets[0].current_hp, 150);

        // 未采集（空表）+ hp 超旧 max ⇒ 原 grow-only 路径直接断言（hp 通道不变量）。
        replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 400 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 400, "无 hpMax ⇒ grow-only 保持");
        assert_eq!(state.sides[0].pets[0].current_hp, 400);

        // 脏值（hpMax = 0 / 负值）⇒ 跳过不写。
        for dirty in [0, -5] {
            replay.turns[0].observed.hp_max = vec![HpMaxObs { side: 0, slot: 0, hp_max: dirty }];
            replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 140 }];
            apply_observed(&mut state, &replay.turns[0].observed);
            assert_eq!(state.sides[0].pets[0].max_hp, 400, "hpMax={dirty} 跳过");
            assert_eq!(state.sides[0].pets[0].current_hp, 140);
        }

        // 种子 current 停在旧 max、且 hpMax 更小（退化后开局未再观测 HP）⇒ 截到新 max
        // 而不是把 max 抬回旧值（反向 wedged 场景回归闸）。
        state.sides[0].pets[0].current_hp = 300;
        replay.turns[0].observed.hp = Vec::new();
        replay.turns[0].observed.hp_max = vec![HpMaxObs { side: 0, slot: 0, hp_max: 200 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert_eq!(state.sides[0].pets[0].max_hp, 200, "不得抬回种子 max");
        assert_eq!(state.sides[0].pets[0].current_hp, 200);
    }

    /// ADR-558：累计阵亡标记不得锁死后续 hp>0 的复活/假死槽。
    #[test]
    fn observed_hp_positive_revives_accumulated_death() {
        let skills = skills();
        let mut replay = replay(1, Some(action(1)), 180);
        replay.turns[0].turn = 2;
        let mut missing = 0u64;
        let mut state = build_state(&replay, &skills, &mut missing);
        state.turn = 2;

        // T2：协议记阵亡 + hp=0 ⇒ 阵亡不变量完整。
        replay.turns[0].observed.deaths = vec![battle_record::session_replay::SlotRef { side: 0, slot: 0 }];
        replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 0 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert!(state.sides[0].pets[0].fainted);
        assert!(state.sides[0].pets[0].faint_accounted);
        assert_eq!(state.sides[0].pets[0].death_round, Some(2));

        // T3：累计 deaths 仍含该槽，但协议实测 hp=153 ⇒ 复活，清阵亡不变量。
        replay.turns[0].observed.deaths = Vec::new();
        replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 153 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert!(!state.sides[0].pets[0].fainted, "协议 hp>0 ⇒ 复活");
        assert!(!state.sides[0].pets[0].faint_accounted);
        assert_eq!(state.sides[0].pets[0].death_round, None);
        assert_eq!(state.sides[0].pets[0].current_hp, 153);

        // 同回合冲突：deaths 与 hp>0 同槽 ⇒ 实测 HP 优先（协议帧真值，不猜）。
        state.sides[0].pets[0].fainted = true;
        replay.turns[0].observed.deaths = vec![battle_record::session_replay::SlotRef { side: 0, slot: 0 }];
        replay.turns[0].observed.hp = vec![HpObs { side: 0, slot: 0, hp: 152 }];
        apply_observed(&mut state, &replay.turns[0].observed);
        assert!(!state.sides[0].pets[0].fainted);
        assert_eq!(state.sides[0].pets[0].current_hp, 152);
    }

    #[test]
    fn pinned_replay_checks_rules_before_decoding_and_driving() {
        use crate::balance::sample;
        use crate::rules_snapshot::PinnedSnapshot;
        use std::sync::Arc;
        let rules = Arc::new(sample("one", 2, "", 0.0, 0));
        let other = Arc::new(sample("two", 2, "", 0.0, 0));
        let run = |bytes, selected| drive_pinned(
            PinnedSnapshot::capture(&rules, bytes).unwrap(),
            &skills(),
            DriveOptions { anchor: Anchor::None, watch_status: true },
            |_, _| 1.0,
            selected,
        );
        let bytes = serde_json::to_vec(&replay(1, Some(action(1)), 250)).unwrap();
        let mismatch = run(bytes.clone(), other.clone()).err().unwrap();
        assert_eq!(run(vec![], other).err(), Some(mismatch));
        assert_ne!(mismatch, "invalid session replay");
        assert_eq!(run(vec![], rules.clone()).err(), Some("invalid session replay"));
        assert_eq!(run(bytes, rules.clone()).unwrap().turns_compared, 1);
    }

    #[test]
    fn observed_action_is_used_and_hp_is_compared() {
        let skills = skills();
        let replay = replay(1, Some(action(1)), 250);
        let result = drive(
            &replay,
            &skills,
            DriveOptions { anchor: Anchor::None, watch_status: false },
            |_, _| 1.0,
        );
        assert_eq!(result.turns_compared, 1);
        assert_eq!(result.fallback_actions, 0);
        assert_eq!(result.hp_total, 1);
        // HP 由引擎算，测试只断言「比较发生了」而不是猜具体数值。
        assert!(result.first_overall.is_some());
    }

    #[test]
    fn missing_skill_falls_back_and_counts() {
        let skills = skills();
        let replay = replay(1, Some(action(999)), 250);
        let result = drive(
            &replay,
            &skills,
            DriveOptions { anchor: Anchor::None, watch_status: false },
            |_, _| 1.0,
        );
        assert_eq!(result.skill_missing, 1);
        assert_eq!(result.fallback_actions, 1);
        assert_eq!(result.turns_compared, 1);
    }

    /// ADR-559：无观测动作 ⇒ Wait，不得兜底成攻击技造伤害。
    #[test]
    fn no_observed_action_waits_without_damage() {
        let skills = skills();
        let mut replay = replay(1, Some(action(1)), 250);
        replay.turns[0].actions = [None, None];
        let result = drive(
            &replay,
            &skills,
            DriveOptions { anchor: Anchor::None, watch_status: false },
            |_, _| 1.0,
        );
        assert_eq!(result.fallback_actions, 2);
        let damage_events: usize = result
            .events
            .iter()
            .flat_map(|td| td.events.iter())
            .filter(|e| matches!(e, crate::models::battle_event::BattleEvent::Damage { .. }))
            .count();
        assert_eq!(damage_events, 0, "空动作必须 Wait，不得兜底攻击技造伤害");
    }

    #[test]
    fn start_anchor_skips_mid_game_first_turn() {
        let skills = skills();
        let replay = replay(13, Some(action(1)), 250);
        let result = drive(
            &replay,
            &skills,
            DriveOptions { anchor: Anchor::Start, watch_status: false },
            |_, _| 1.0,
        );
        assert_eq!(result.initial_anchor, Some(13));
        assert_eq!(result.turns_compared, 0);
        assert_eq!(result.turns.len(), 1);
        assert!(!result.turns[0].compared);
    }

    #[test]
    fn none_anchor_does_not_skip_first_turn() {
        let skills = skills();
        let replay = replay(13, Some(action(1)), 250);
        let result = drive(
            &replay,
            &skills,
            DriveOptions { anchor: Anchor::None, watch_status: false },
            |_, _| 1.0,
        );
        assert_eq!(result.initial_anchor, None);
        assert_eq!(result.turns_compared, 1);
    }

    /// 侧级印记快照重建：多类型共存写入 + 缺席清空（协议权威）。
    #[test]
    fn mark_snapshot_rebuilds_side_marks() {
        // BattleSide::clear_mark(ElectricInduction) 会访问 current_pet；真实引擎侧恒有精灵。
        let mut side = BattleSide { pets: vec![PetBattleState::default()], ..Default::default() };
        let observed = vec![(MarkType::Photo, 2), (MarkType::Slow, 1), (MarkType::Wet, 3)];
        assert_eq!(apply_mark_snapshot(&mut side, &observed), 3);
        assert_eq!(side.stacks_of(MarkType::Photo), 2);
        assert_eq!(side.stacks_of(MarkType::Slow), 1);
        assert_eq!(side.stacks_of(MarkType::Wet), 3);
        // 下一帧快照只剩星陨：其他已知印记应清掉（不允许残留）
        assert_eq!(apply_mark_snapshot(&mut side, &[(MarkType::Meteor, 4)]), 1);
        assert_eq!(side.stacks_of(MarkType::Photo), 0);
        assert_eq!(side.stacks_of(MarkType::Slow), 0);
        assert_eq!(side.stacks_of(MarkType::Wet), 0);
        assert_eq!(side.stacks_of(MarkType::Meteor), 4);
        // 空快照清空
        apply_mark_snapshot(&mut side, &[]);
        assert_eq!(side.stacks_of(MarkType::Meteor), 0);
    }

    #[test]
    fn observed_cast_clears_stale_engine_cooldown() {
        let spec = BattlePetSpec {
            id: "p0".into(),
            name: "甲".into(),
            skills: vec![skill(1)],
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 0, 300, 10, 10);
        pet.skill_cooldowns.insert("技能1".into(), 1);
        pet.cooldowns_applied_this_turn.insert("技能1".into());
        let mut result = DriveResult::default();
        clear_observed_cast_cooldown(&mut pet, 0, &mut result);
        assert!(!pet.skill_cooldowns.contains_key("技能1"));
        assert!(!pet.cooldowns_applied_this_turn.contains("技能1"));
        assert_eq!(result.observed_cast_cleared_cooldown, 1);
    }

    #[test]
    fn swift_order_hint_moves_observed_skill_to_slot_one_and_records_restore() {
        let spec = BattlePetSpec {
            id: "p0".into(),
            name: "甲".into(),
            skills: vec![skill(1), skill(2), skill(3)],
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 0, 300, 10, 10);
        pet.skill_slot_order = vec![0, 1, 2];
        let mut state = BattleState {
            sides: vec![BattleSide {
                pets: vec![pet],
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut skills_map = skills();
        skills_map.insert(3, skill(3));
        let mut restore = Vec::new();
        apply_swift_order_hint(&mut state, 0, 0, 3, &skills_map, &mut restore);
        assert_eq!(state.sides[0].pets[0].skill_slot_order, vec![2, 0, 1]);
        assert_eq!(restore, vec![(0usize, 0usize, vec![0, 1, 2])]);
    }

    #[test]
    fn devolution_chain_stage_bases_keep_protocol_panel_max_hp() {
        use battle_record::session_replay::DevolutionStageSeed;
        let skills = skills();
        let mut replay = replay(1, Some(action(1)), 200);
        replay.sides[0].pets[0].max_hp = Some(200);
        replay.sides[0].pets[0].stats = None;
        replay.sides[0].pets[0].devolution_chain = vec![
            DevolutionStageSeed {
                name: Some("幼".into()),
                trait_name: None,
                hp: 120,
                attack: 20,
                magic_attack: 20,
                defense: 20,
                magic_defense: 20,
                speed: 20,
            },
            DevolutionStageSeed {
                name: Some("成".into()),
                trait_name: None,
                hp: 200,
                attack: 40,
                magic_attack: 40,
                defense: 40,
                magic_defense: 40,
                speed: 40,
            },
        ];
        let mut missing = 0u64;
        let mut state = build_state(&replay, &skills, &mut missing);
        assert_eq!(state.sides[0].pets[0].spec.stage_bases.len(), 2);
        state.sides[0].pets[0].apply_devolution_by(1);
        let pet = &state.sides[0].pets[0];
        assert_eq!(pet.spec.name, "幼");
        assert_eq!(pet.max_hp, 120, "退化后 max_hp 用链阶面板值，不得把面板当种族值二次换算");
        assert_eq!(pet.current_hp, 120);
    }

    #[test]
    fn switch_to_observed_on_field_does_not_skip_engine_switch() {
        // 同回合 on_field 已是换人目标时不得提前把 current_idx 写成目标，
        // 否则引擎 2.3 以「目标==当前」跳过换人（入场特性/迅捷不触发）。
        let skills = skills();
        let mut replay = replay(1, Some(action(1)), 250);
        let pet_b = battle_record::session_replay::PetSeed {
            slot: 1,
            cluster: None,
            name: Some("丙".into()),
            level: Some(60),
            max_hp: Some(300),
            skills: vec![SkillSeed { id: Some(1), name: None }],
            trait_name: None,
            trait_uid: None,
            types: Vec::new(),
            bloodline_id: None,
            bloodline_type: None,
            bloodline_element: None,
            stats: None,
            base_stats: None,
            devolution_chain: Vec::new(),
            stats_provenance: Provenance::Absent,
            skills_provenance: Provenance::Protocol,
        };
        replay.sides[0].pets.push(pet_b);
        replay.turns[0].actions[0] = Some(ActionRecord {
            kind: ActionKind::Switch,
            actor_slot: None,
            skill_id: None,
            skill_name: None,
            counter_variant: false,
            to_slot: Some(1),
            swift_skill_id: None,
            skill_choice: None,
            source: Provenance::Observed,
        });
        replay.turns[0].observed.my_on_field = Some(1);
        replay.initial.my_on_field = Some(0);
        replay.initial.enemy_on_field = Some(0);
        let result = drive(
            &replay,
            &skills,
            DriveOptions { anchor: Anchor::EachTurn, watch_status: true },
            |_, _| 1.0,
        );
        let joined = result
            .logs
            .iter()
            .flat_map(|t| t.lines.iter())
            .cloned()
            .collect::<Vec<_>>()
            .join("\n");
        assert!(joined.contains("换人: 甲 → 丙"), "应实际执行换人，实际日志：{joined}");
        assert!(!joined.contains("换人目标与当前相同"));
    }
}
