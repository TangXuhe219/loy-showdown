//! `transmission` —— 传动（技能槽轮换）模拟的**单点实现**（ADR-335）。
//!
//! ## 为什么需要这一层
//!
//! 传动模拟（工具页 `TransmissionPage` / Android 工具页）此前各持一份本地实现：
//! `web-app/src/data/transmissionEngine.ts` 与
//! `android/core/data/.../engine/TransmissionEngine.kt`。两份都硬编码 4 槽、无锁定槽、
//! 无特性覆写，且**边界行为与引擎不一致**：4 个槽位传动值全部 > 0 时，
//! - 引擎：块一直延伸到末槽，`below` 环绕回块首 ⇒ 整体轮换一格（`[3,0,1,2]`）；
//! - 两份本地实现：判「下方槽传动值 > 0 ⇒ 块不能移动」⇒ 原地不动。
//!
//! 2026-11-10 用户裁定**以 Rust 引擎为准**（ADR-335）。本模块因此：
//! 1. 直接复用 `battle_core::engine::transmission_calculator::apply_transmission`
//!    （**不复制算法**，引擎改规则时工具页自动跟随，L1-016）；
//! 2. 只补工具页需要的一层「多回合模拟 + 每回合传动值重置」语义；
//! 3. wasm / FFI 只做序列化薄壳（与 `skill_board` 同一形态）。
//!
//! ## 回合语义（逐条保留自引擎与既有工具页，勿顺手改）
//!
//! - **技能固有传动值随技能移动**：位置 i 的传动值 = 当前坐在该位置的技能的固有值
//!   （按技能身份追踪，不按槽位追踪）；
//! - **每回合开始重置**：本回合继续传动前，传动值回到各技能的固有值；
//! - **位置跨回合滚动继承**：第 N 回合从第 N−1 回合传动后的排列开始；
//! - **锁定槽**：该槽传动值强制 0（不参与块），且块被锁**卡住**时整块归零（不穿锁）；
//! - **覆写按位置生效**（key = 槽位 0 基），锁定优先于覆写。
//!
//! ## 展示口径
//!
//! `round_states` 里每回合的 `transmission` 显示的是**各技能固有值**（既有工具页口径：
//! 模拟的是「位置怎么变」，不是「传动值消耗过程」）。`last_changed_round` 记最后一次
//! 排列发生变化的回合（0 = 全程无变化）。
//!
//! ## 合规
//!
//! ✅ L1-003（计算下沉）/ L1-016（单一实现）/ L1-018（规则不复制到客户端）/
//! L1-019（未知显式）/ L2-004（可脱离平台单测）

use std::collections::{HashMap, HashSet};

use battle_core::engine::transmission_calculator::apply_transmission;
use serde::{Deserialize, Serialize};

/// 模拟输入（JSON 契约；wasm / FFI 同名同义）。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransmissionSimulateInput {
    /// 各技能初始传动值（按初始槽位顺序，0 基）。
    pub initial_values: Vec<i32>,
    /// 技能名（与 `initial_values` 等长；**仅用于展示**，不参与计算）。
    #[serde(default)]
    pub skill_names: Vec<String>,
    /// 模拟的自然回合数（默认 5，与既有工具页一致）。
    #[serde(default = "default_max_rounds")]
    pub max_rounds: u32,
    /// 锁定槽位置（0 基）。空 = 无锁定。
    #[serde(default)]
    pub locked_slots: Vec<i32>,
    /// 按位置索引的传动值覆写（key = 槽位 0 基）。空 = 无覆写。
    #[serde(default)]
    pub overrides: HashMap<i32, i32>,
}

fn default_max_rounds() -> u32 {
    5
}

impl Default for TransmissionSimulateInput {
    fn default() -> Self {
        Self {
            initial_values: Vec::new(),
            skill_names: Vec::new(),
            max_rounds: default_max_rounds(),
            locked_slots: Vec::new(),
            overrides: HashMap::new(),
        }
    }
}

/// 单槽展示行。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransmissionSlotView {
    /// 技能名（缺省由调用方补；空串代表未命名）。
    pub skill_name: String,
    /// 该技能固有传动值（展示用）。
    pub transmission: i32,
}

/// 模拟结果。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransmissionSimulation {
    /// 初始状态（位置 = 初始顺序）。
    pub initial_state: Vec<TransmissionSlotView>,
    /// 每回合传动后的状态（共 `max_rounds` 个）。
    pub round_states: Vec<Vec<TransmissionSlotView>>,
    /// 最后一次排列发生变化的回合（0 = 全程无变化）。
    pub last_changed_round: u32,
}

/// 单回合传动：给定各槽位传动值（已含锁定/覆写口径）+ 当前排列，返回传动后排列。
///
/// 引擎与工具页共用同一实现（转调 `battle_core`）。
pub fn calculate_turn(transmissions: &[i32], initial_order: &[i32], locked_slots: &[i32]) -> Vec<i32> {
    let locked: HashSet<i32> = locked_slots.iter().copied().collect();
    apply_transmission(transmissions, initial_order, &locked)
}

/// 多回合传动模拟（工具页主入口）。
///
/// 语义见模块文档「回合语义」。实现要点：
/// - 以**技能下标**追踪固有传动值（等价于按唯一的技能身份追踪，且不受同名影响）；
/// - 每回合先按当前排列重置传动值（`locked` 优先于 `overrides`），再交给引擎核心；
/// - 排列比较用技能下标序列，不用名字。
pub fn simulate(input: &TransmissionSimulateInput) -> TransmissionSimulation {
    let n = input.initial_values.len();
    let locked: HashSet<i32> = input.locked_slots.iter().copied().collect();

    // 初始排列 = 自然序；技能身份用下标表示。
    let mut order: Vec<i32> = (0..n as i32).collect();
    // 每个技能（按下标）的固有传动值。
    let inherent: Vec<i32> = input.initial_values.clone();

    let name_of = |skill_idx: i32| -> String {
        input
            .skill_names
            .get(skill_idx.max(0) as usize)
            .cloned()
            .unwrap_or_default()
    };

    let state_of = |order: &[i32]| -> Vec<TransmissionSlotView> {
        order
            .iter()
            .map(|&skill_idx| TransmissionSlotView {
                skill_name: name_of(skill_idx),
                transmission: inherent.get(skill_idx.max(0) as usize).copied().unwrap_or(0),
            })
            .collect()
    };

    let initial_state = state_of(&order);
    let mut round_states: Vec<Vec<TransmissionSlotView>> = Vec::new();
    let mut last_changed_round: u32 = 0;

    for round in 1..=input.max_rounds {
        let before = order.clone();

        // 1) 回合开始：按当前排列重置各位置传动值（锁定 > 覆写 > 固有）。
        let transmissions: Vec<i32> = (0..n)
            .map(|i| {
                if locked.contains(&(i as i32)) {
                    return 0;
                }
                if let Some(&v) = input.overrides.get(&(i as i32)) {
                    return v;
                }
                inherent.get(order[i].max(0) as usize).copied().unwrap_or(0)
            })
            .collect();

        // 2) 交给引擎核心（唯一实现）。
        order = apply_transmission(&transmissions, &order, &locked);

        // 3) 记录本回合展示状态（传动值回到固有值）。
        round_states.push(state_of(&order));
        if order != before {
            last_changed_round = round;
        }
    }

    TransmissionSimulation {
        initial_state,
        round_states,
        last_changed_round,
    }
}

/// JSON 薄壳（wasm / FFI 共用）：输入 [`TransmissionSimulateInput`] JSON，输出
/// `{"ok":true,"simulation":{…}}` 或 `{"ok":false,"error":"…"}`。
///
/// 错误一律结构化返回（不 panic），客户端据此显式降级（L1-019：不静默）。
pub fn simulate_json(input_json: &str) -> String {
    let parsed: Result<TransmissionSimulateInput, _> = serde_json::from_str(input_json);
    match parsed {
        Ok(input) => {
            if input.initial_values.is_empty() {
                return "{\"ok\":false,\"error\":\"initialValues 不能为空\"}".to_string();
            }
            let sim = simulate(&input);
            match serde_json::to_value(&sim) {
                Ok(v) => serde_json::json!({ "ok": true, "simulation": v }).to_string(),
                Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }).to_string(),
            }
        }
        Err(e) => serde_json::json!({ "ok": false, "error": format!("输入解析失败: {e}") }).to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(values: Vec<i32>, rounds: u32) -> TransmissionSimulateInput {
        TransmissionSimulateInput {
            initial_values: values,
            skill_names: (0..4).map(|i| format!("技能{}", i + 1)).collect(),
            max_rounds: rounds,
            locked_slots: Vec::new(),
            overrides: HashMap::new(),
        }
    }

    #[test]
    fn no_transmission_keeps_order() {
        let sim = simulate(&input(vec![0, 0, 0, 0], 3));
        assert_eq!(sim.last_changed_round, 0);
        assert_eq!(sim.round_states.len(), 3);
        for state in &sim.round_states {
            let names: Vec<&str> = state.iter().map(|s| s.skill_name.as_str()).collect();
            assert_eq!(names, vec!["技能1", "技能2", "技能3", "技能4"]);
        }
    }

    /// ADR-335 边界裁定：全槽传动值 > 0 ⇒ 整体轮换一格（工具页旧实现判「不动」）。
    #[test]
    fn all_slots_transmitting_rotates_like_engine() {
        let sim = simulate(&input(vec![1, 1, 1, 1], 1));
        let names: Vec<&str> = sim.round_states[0].iter().map(|s| s.skill_name.as_str()).collect();
        assert_eq!(names, vec!["技能4", "技能1", "技能2", "技能3"]);
        assert_eq!(sim.last_changed_round, 1);
    }

    /// 位置跨回合滚动继承：单槽传动值 1 时逐回合下移。
    #[test]
    fn rolling_inherits_position_across_rounds() {
        let sim = simulate(&input(vec![1, 0, 0, 0], 4));
        let names: Vec<Vec<&str>> = sim
            .round_states
            .iter()
            .map(|s| s.iter().map(|x| x.skill_name.as_str()).collect())
            .collect();
        assert_eq!(names[0], vec!["技能2", "技能1", "技能3", "技能4"]);
        assert_eq!(names[1], vec!["技能2", "技能3", "技能1", "技能4"]);
        assert_eq!(names[2], vec!["技能2", "技能3", "技能4", "技能1"]);
        assert_eq!(names[3], vec!["技能1", "技能3", "技能4", "技能2"]);
        assert_eq!(sim.last_changed_round, 4);
    }

    /// 锁定槽：传动值强制 0，块被锁卡住时归零（不穿锁）。
    #[test]
    fn locked_slot_blocks_movement() {
        let mut inp = input(vec![1, 0, 0, 0], 2);
        inp.locked_slots = vec![1];
        let sim = simulate(&inp);
        let names: Vec<&str> = sim.round_states[0].iter().map(|s| s.skill_name.as_str()).collect();
        assert_eq!(names, vec!["技能1", "技能2", "技能3", "技能4"]);
        assert_eq!(sim.last_changed_round, 0);
    }

    /// 覆写按位置生效（key = 槽位），锁定优先于覆写。
    #[test]
    fn override_is_positional_and_locked_wins() {
        let mut inp = input(vec![0, 0, 0, 0], 1);
        inp.overrides = HashMap::from([(0, 1)]);
        let sim = simulate(&inp);
        let names: Vec<&str> = sim.round_states[0].iter().map(|s| s.skill_name.as_str()).collect();
        assert_eq!(names, vec!["技能2", "技能1", "技能3", "技能4"]);

        let mut locked_inp = inp.clone();
        locked_inp.locked_slots = vec![0];
        let sim_locked = simulate(&locked_inp);
        let names_locked: Vec<&str> =
            sim_locked.round_states[0].iter().map(|s| s.skill_name.as_str()).collect();
        assert_eq!(names_locked, vec!["技能1", "技能2", "技能3", "技能4"]);
    }

    /// 槽数不硬编码：3 槽与 5 槽都必须工作（旧实现硬编码 4）。
    #[test]
    fn slot_count_is_not_hardcoded() {
        let three = TransmissionSimulateInput {
            initial_values: vec![1, 1, 1],
            skill_names: vec!["a".into(), "b".into(), "c".into()],
            max_rounds: 1,
            locked_slots: Vec::new(),
            overrides: HashMap::new(),
        };
        let sim = simulate(&three);
        let names: Vec<&str> = sim.round_states[0].iter().map(|s| s.skill_name.as_str()).collect();
        assert_eq!(names, vec!["c", "a", "b"]);

        let five = TransmissionSimulateInput {
            initial_values: vec![0, 0, 0, 0, 1],
            skill_names: vec!["a".into(), "b".into(), "c".into(), "d".into(), "e".into()],
            max_rounds: 1,
            locked_slots: Vec::new(),
            overrides: HashMap::new(),
        };
        let sim5 = simulate(&five);
        let names5: Vec<&str> = sim5.round_states[0].iter().map(|s| s.skill_name.as_str()).collect();
        assert_eq!(names5, vec!["e", "b", "c", "d", "a"]);
    }

    #[test]
    fn json_shell_reports_errors_instead_of_panicking() {
        let bad = simulate_json("{\"initialValues\":[]}");
        assert!(bad.contains("\"ok\":false"), "空输入应结构化报错: {bad}");
        let broken = simulate_json("not json");
        assert!(broken.contains("\"ok\":false"), "坏 JSON 应结构化报错: {broken}");

        let ok = simulate_json(
            "{\"initialValues\":[1,1,1,1],\"skillNames\":[\"A\",\"B\",\"C\",\"D\"],\"maxRounds\":1}",
        );
        assert!(ok.contains("\"ok\":true"), "正常输入应成功: {ok}");
        assert!(ok.contains("\"skillName\":\"D\""), "应含首槽为 D 的轮换结果: {ok}");
    }

    #[test]
    fn calculate_turn_matches_engine_core() {
        // 单回合：与引擎 apply_transmission 直接调用一致（同一实现）。
        let order = [0, 1, 2, 3];
        assert_eq!(calculate_turn(&[0, 0, 0, 1], &order, &[]), vec![3, 1, 2, 0]);
        assert_eq!(calculate_turn(&[1, 1, 1, 1], &order, &[]), vec![3, 0, 1, 2]);
    }
}
