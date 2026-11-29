//! `skill_board` —— 号位与传动面板的单点实现（E10）。
//!
//! ## 为什么需要这一层
//!
//! 2026-10-19 起桌面浮窗有「号位与传动」区（`TransmissionBoard`），数据来自 wasm
//! `battle_skill_board`——**该实现只存在于 wasm 边界**（`core/wasm/src/lib.rs`），
//! FFI 侧没有同名导出 ⇒ Android 面板完全没有「号位/传动」这一块内容（不是没渲染，
//! 是拿不到数据）。这正是 L1-016 要治的「同一能力只在一个边界实现」。
//!
//! 本模块把 wasm 内的内联实现搬成共享纯函数，两边界只做会话锁 + 序列化薄壳。
//!
//! ## 口径（逐条保留原实现，勿顺手改）
//!
//! - 通过**克隆状态并把 `current_idx` 指向目标宠**实现替补查询（只读，不改会话）；
//! - `order` = `skill_slot_order`（长度不匹配则回落自然序 0..n）；
//! - 行内 `effectivePower = floor(power × mult) + 永久威力修正 + 位置条件威力`；
//!   `effectiveEnergyCost = max(0, energyCost + 永久能耗 + 位置条件能耗 − 特性减耗)`；
//!   **不含特性/能力等级的威力乘区**（UI 需标注）；
//! - `previewOrders/Names` = 按基础传动算法推演第 1..3 回合（含特性锁定/覆写）；
//! - `lastTransmissionChanges` **只对在场宠**给（场下不参与传动阶段，不能把当前
//!   出战宠的本回合变化挂到替补头上）；
//! - `slotOrderFrozen = !isActive`：场下号位冻结，这是引擎事实不是 UI 推断。
//!
//! ✅ 符合 L1-003（推理下沉）、L1-016（单一实现）、L2-004（可脱离平台单测）。

use battle_core::engine::battle_engine::BattleEngine;
use battle_core::models::battle_state::BattleState;
use serde::Serialize;

/// 单技能号位行。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillBoardRow {
    /// 号位（1 基，按 `order` 排列后的显示位）。
    pub slot: i32,
    /// 技能下标（0 基，指向 `pet.spec.skills`）。
    pub skill_index: i32,
    /// 技能 id（引擎 spec 的 id；2026-11-14 局12 新增）。
    ///
    /// 为什么需要：名字是**显示值**，图鉴/pak 名与时序会漂（7070290 图鉴叫「相位移动」、
    /// 当前 pak 叫「过山车」）。消费端（TS）用 id 走权威名表正名即可，不必依赖名字字符串。
    #[serde(rename = "skillId")]
    pub skill_id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub type_name: String,
    pub category: String,
    pub power: i32,
    pub energy_cost: i32,
    pub transmission: i32,
    /// 位置条件威力加成（特性/天气等条件通道）。
    pub position_power_bonus: i32,
    /// 永久威力修正（累计，如落雷）。
    pub permanent_power_delta: i32,
    /// 号位预估威力（不含特性/能力等级乘区）。
    pub effective_power: i32,
    /// 位置条件能耗修正。
    pub position_cost_delta: i32,
    /// 永久能耗修正。
    pub permanent_cost_delta: i32,
    /// 号位预估能耗（已扣特性减耗，不小于 0）。
    pub effective_energy_cost: i32,
}

/// 某侧某只精灵的号位/传动面板。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillBoardView {
    /// `my` / `enemy`（home 侧口径）。
    pub side: String,
    pub pet_index: usize,
    pub pet_name: String,
    /// 该宠是否当前在场（场下号位冻结）。
    pub is_active: bool,
    /// 场下号位冻结（引擎只对 current_pet 执行传动）。
    pub slot_order_frozen: bool,
    /// 引擎回合号（`BattleState::turn` 为 i32，原样透出）。
    pub turn: i32,
    /// 当前号位顺序（0 基技能下标）。
    ///
    /// turn 0 且引擎尚未跑传动（顺序仍为自然序）时，这里是**补演一次传动后**的顺序
    /// （见 `order_preview_applied`），与真游戏「选第一手时传动已结算」一致。
    pub order: Vec<i32>,
    /// `order` 是否为「面板只读推演补出的传动后顺序」（true 时引擎 state 尚未写回）。
    ///
    /// 2026-11-10 用户实机反馈「第 0 回合传动没生效」后新增：让消费方能区分
    /// 「引擎已结算」与「面板补演」，也便于排障（不要把补演值当成引擎真值）。
    pub order_preview_applied: bool,
    pub skills: Vec<SkillBoardRow>,
    /// 第 1..3 回合的号位推演（0 基技能下标）。
    pub preview_orders: Vec<Vec<i32>>,
    /// 同上，按号位给技能名（避免 UI 再查表）。
    pub preview_names: Vec<Vec<String>>,
    /// 本回合已发生的传动变化（仅在场宠）。
    pub last_transmission_changes: Vec<String>,
    pub transmission_consumed: i32,
    pub extra_transmission_this_turn: i32,
    pub extra_transmission_position: i32,
}

/// 组装某侧某只精灵的号位/传动面板；槽位越界或无技能 ⇒ `None`（不造空面板）。

/// 引擎权威 effective 能耗（唯一实现 = `SkillPhaseResolver::preview_effective_energy_cost`）。
///
/// 2026-11-13 局9：号位板此前自算能耗子集，缺多条通道 ⇒ 显示值与引擎判定不一致
/// （实机：减到 0 的技能仍显示 7）。此处转调引擎单点，失败返回 None 由调用方兜底。
fn authoritative_effective_cost(
    state: &BattleState,
    engine: &BattleEngine,
    side_idx: usize,
    skill_index: usize,
) -> Option<i32> {
    Some(
        battle_core::engine::skill_phase_resolver::SkillPhaseResolver::preview_effective_energy_cost(
            state, engine, side_idx, skill_index,
        ),
    )
}

pub fn skill_board(
    state: &BattleState,
    engine: &BattleEngine,
    side_idx: usize,
    pet_idx: usize,
) -> Option<SkillBoardView> {
    let home = state.home_side_idx.unwrap_or(0).min(1);
    let side_idx = side_idx.min(1);
    let side_state = state.sides.get(side_idx)?;
    if pet_idx >= side_state.pets.len() {
        return None;
    }
    let real_current = side_state.current_idx;

    // 替补查询：克隆状态并把 current_idx 指向目标宠（只读，不改会话）。
    let mut probe = state.clone();
    {
        let s = probe.sides.get_mut(side_idx)?;
        s.current_idx = pet_idx;
    }
    let pet = &probe.sides[side_idx].pets[pet_idx];
    // ★ 2026-11-13 局7 P1-2：板面用**携带面** `carried_skills()`（= carried_skills_override
    // ∪ spec.skills），而不是 `spec.skills`，也不是 `runtime_skills()`。
    //
    // 为什么不用 spec.skills：过山车/隐藏条款等只写 `carried_skills_override` ⇒ 旧实现板子
    // 永远显示开局那张表（用户：「过山车已经把这个技能传走了，号位板里还在」）。
    // 为什么不用 runtime_skills()：它还会并入聚能/授予技等**额外技**，而号位（1..N）只对
    // 携带技有意义；引擎 1.8 传动用的正是 `carried_skills()` ⇒ 板与传动同源。
    let skills = pet.carried_skills();
    if skills.is_empty() {
        return None;
    }
    // ★ 2026-11-13 局9：**占位/内部技能不上号位板**。
    // 占位槽（敌方未揭示）的 `carried_skills` 就是引擎默认的「撞击/聚能」——
    // 旧实现原样渲染 ⇒ 面板出现游戏里根本没有的「撞击」（用户实机反馈）。
    // 过滤规则与显示层同一份口径（mirror `HIDDEN_DISPLAY_SKILL_NAMES` + `效果#` 前缀）。
    const HIDDEN: [&str; 4] = ["聚能", "撞击", "赋予效果用技能", "文本待补充"];
    let skills: Vec<_> = skills
        .into_iter()
        .filter(|s| !HIDDEN.contains(&s.name.as_str()) && !s.name.starts_with("效果#"))
        .collect();
    if skills.is_empty() {
        return None;
    }
    let natural: Vec<i32> = (0..skills.len() as i32).collect();
    let mut order: Vec<i32> = if pet.skill_slot_order.len() == skills.len() {
        pet.skill_slot_order.clone()
    } else {
        natural.clone()
    };

    // 基础传动预览（当前序 → 第 1..3 回合）：按当前状态算锁定/覆写，回合开始以引擎实际校准。
    let is_active = real_current == pet_idx;
    let registry = &engine.skill_effect_registry;
    let calc = battle_core::engine::transmission_calculator::TransmissionCalculator;
    let calc_next = |cur: &Vec<i32>| -> Vec<i32> {
        let mut locked = std::collections::HashSet::new();
        for (slot, &order_idx) in cur.iter().enumerate() {
            let idx = order_idx.max(0) as usize;
            if let Some(skill) = skills.get(idx) {
                if registry
                    .resolve(&skill.name)
                    .map_or(false, |e| e.is_position_locked(&probe, side_idx, skill))
                {
                    locked.insert(slot as i32);
                }
            }
        }
        let overrides = engine
            .ability_hooks
            .get_transmission_overrides(&probe, side_idx)
            .unwrap_or_default();
        calc.calculate(&skills, cur, &locked, &overrides)
    };

    // 2026-11-10 用户实机反馈「第 0 回合传动没生效」：
    // 引擎的传动写回发生在回合开始 1.8 阶段（`phase_transmission`）；会话刚建立、尚未
    // `execute_pre_action` 时 `skill_slot_order` 仍是自然序 ⇒ 板面显示的是**传动前**顺序，
    // 与真游戏「选第一手时传动已结算」不符。
    // 这里在**首回合**（引擎 `BattleState::new` 初值 turn=1，即用户口中的「第 0 回合」）
    // 且顺序仍为自然序时补一次**只读推演**（不写回 state，避免与引擎双写）；
    // 引擎一旦跑过 1.8，顺序不再等于自然序 ⇒ 本分支自然失效（幂等，不会重复传动）。
    let order_preview_applied = state.turn <= 1 && is_active && order == natural;
    if order_preview_applied {
        order = calc_next(&order);
    }

    let mut rows: Vec<SkillBoardRow> = Vec::with_capacity(order.len());
    for (pos, &idx) in order.iter().enumerate() {
        let Some(skill) = skills.get(idx.max(0) as usize) else {
            continue;
        };
        let effect = engine.skill_effect_registry.resolve(&skill.name);
        let cond_power = effect
            .map(|e| e.get_conditional_fixed_power_bonus(&probe, side_idx, skill))
            .unwrap_or(0);
        let cond_cost = effect
            .map(|e| e.get_conditional_cost_delta(&probe, side_idx, skill))
            .unwrap_or(0);
        let perm_power = pet.skill_power_delta(skill);
        let mult = pet.skill_power_multiplier(skill);
        let perm_cost = pet
            .skill_overrides
            .get(&skill.name)
            .map(|o| o.cost_delta)
            .unwrap_or(0);
        let eff_power = ((skill.power as f64 * mult).floor() as i32) + perm_power + cond_power;
        // ★ 2026-11-13 局9：能耗改为**引擎权威单点**（与合法性闸/执行同一实现）。
        // 旧实现自算一个子集（只算 overrides + 条件 + 两层 trait_buffs），缺敌方增耗、
        // 冻结/骰子、乘区、印记、沙暴、costImmune 等通道 ⇒ 面板显示「冲撞 7 能耗」而
        // 引擎实际判 0（用户实机）。单点调用后，显示与判定不可能再不一致。
        let _ = (perm_cost, cond_cost);
        let eff_cost = crate::skill_board::authoritative_effective_cost(&probe, engine, side_idx, idx.max(0) as usize)
            .unwrap_or_else(|| {
                (skill.energy_cost + perm_cost + cond_cost).max(0)
            });
        rows.push(SkillBoardRow {
            slot: pos as i32 + 1,
            skill_index: idx,
            skill_id: skill.id.clone(),
            name: skill.name.clone(),
            type_name: skill.r#type.clone(),
            category: skill.category.clone(),
            power: skill.power,
            energy_cost: skill.energy_cost,
            transmission: skill.transmission,
            position_power_bonus: cond_power,
            permanent_power_delta: perm_power,
            effective_power: eff_power,
            position_cost_delta: cond_cost,
            permanent_cost_delta: perm_cost,
            effective_energy_cost: eff_cost,
        });
    }

    let mut cur = order.clone();
    let mut preview_orders: Vec<Vec<i32>> = Vec::new();
    let mut preview_names: Vec<Vec<String>> = Vec::new();
    for _ in 0..3 {
        cur = calc_next(&cur);
        preview_orders.push(cur.clone());
        preview_names.push(
            cur.iter()
                .map(|&i| {
                    skills
                        .get(i.max(0) as usize)
                        .map(|s| s.name.clone())
                        .unwrap_or_default()
                })
                .collect(),
        );
    }

    let last_changes: Vec<String> = if is_active {
        state.phase_context.last_transmission_changes[side_idx]
            .iter()
            .cloned()
            .collect()
    } else {
        Vec::new()
    };

    Some(SkillBoardView {
        side: if side_idx == home { "my" } else { "enemy" }.to_string(),
        pet_index: pet_idx,
        pet_name: pet.spec.name.clone(),
        is_active,
        slot_order_frozen: !is_active,
        turn: state.turn,
        order,
        order_preview_applied,
        skills: rows,
        preview_orders,
        preview_names,
        last_transmission_changes: last_changes,
        transmission_consumed: pet.transmission_consumed,
        extra_transmission_this_turn: pet.extra_transmission_this_turn,
        extra_transmission_position: pet.extra_transmission_position,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::PetStatsSpec;
    use battle_core::{
        BattlePetSpec, BattleSide, BattleSkillSpec, BattleTeamSpec, PetBattleState,
    };

    fn skill(name: &str, transmission: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            id: name.to_string(),
            name: name.to_string(),
            power: 50,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            transmission,
            ..Default::default()
        }
    }

    fn stats() -> PetStatsSpec {
        PetStatsSpec {
            hp: 100,
            attack: 100,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        }
    }

    fn state_with(skills: Vec<BattleSkillSpec>) -> BattleState {
        let spec = BattlePetSpec {
            id: "雷伊_0".to_string(),
            name: "雷伊".to_string(),
            types: vec!["normal".to_string()],
            level: 50,
            skills,
            stats: stats(),
            base_stats: stats(),
            ..Default::default()
        };
        let pet = PetBattleState::new(spec.clone(), 1, 100, 10, 10);
        let enemy_spec = BattlePetSpec {
            id: "敌_0".to_string(),
            name: "敌".to_string(),
            types: vec!["normal".to_string()],
            level: 50,
            skills: vec![skill("撞击", 0)],
            stats: stats(),
            base_stats: stats(),
            ..Default::default()
        };
        let enemy = PetBattleState::new(enemy_spec.clone(), 1, 100, 10, 10);
        let side0 = BattleSide::new(
            BattleTeamSpec {
                player_id: "p1".into(),
                player_name: "p1".into(),
                pets: vec![spec],
                ..Default::default()
            },
            vec![pet],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec {
                player_id: "p2".into(),
                player_name: "p2".into(),
                pets: vec![enemy_spec],
                ..Default::default()
            },
            vec![enemy],
        );
        BattleState::new(vec![side0, side1])
    }

    /// 2026-11-10 用户实机反馈「第 0 回合传动没生效」的回归锁：
    /// 会话刚建立（turn 0、引擎 1.8 阶段尚未跑）时，板面 order 必须是**传动后**顺序，
    /// 并标记 `order_preview_applied = true`。
    #[test]
    fn turn_zero_order_includes_transmission_once() {
        let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
        // 0 号位技能传动 1 ⇒ 传动后应为 [1,0,2,3]
        let state = state_with(vec![skill("甲", 1), skill("乙", 0), skill("丙", 0), skill("丁", 0)]);
        let board = skill_board(&state, &engine, 0, 0).expect("应有面板");
        assert_eq!(board.turn, 1, "引擎初始回合为 1（用户口径的「第 0 回合」）");
        assert!(board.order_preview_applied, "首回合未结算时应标记为面板补演");
        assert_eq!(board.order, vec![1, 0, 2, 3], "第 0 回合板面应已含一次传动");
        assert_eq!(board.skills[0].name, "乙", "技能行应按传动后顺序重排");
    }

    /// 引擎已结算过传动（order 非自然序）时，不得二次补演。
    #[test]
    fn already_transmitted_order_is_used_as_is() {
        let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
        let mut state = state_with(vec![skill("甲", 1), skill("乙", 0), skill("丙", 0), skill("丁", 0)]);
        // 模拟引擎 1.8 已写回：上回合结果 [1,0,2,3]
        state.sides[0].pets[0].skill_slot_order = vec![1, 0, 2, 3];
        let board = skill_board(&state, &engine, 0, 0).expect("应有面板");
        assert!(!board.order_preview_applied, "已是引擎写回值，不应再补演");
        assert_eq!(board.order, vec![1, 0, 2, 3]);
    }

    /// 全部传动值为 0 ⇒ 补演不改变顺序（幂等）。
    #[test]
    fn zero_transmission_preview_is_identity() {
        let engine = BattleEngine::new(None, None, |_a, _b| 1.0);
        let state = state_with(vec![skill("甲", 0), skill("乙", 0), skill("丙", 0), skill("丁", 0)]);
        let board = skill_board(&state, &engine, 0, 0).expect("应有面板");
        assert_eq!(board.order, vec![0, 1, 2, 3]);
    }
}
