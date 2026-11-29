//! 速度线数据单点（E8 · ADR-206 D3/D8）。
//!
//! 背景：速度区间此前有三份实现——Web `speedLineCore`（本地阵容、无引擎会话）、
//! 桌面 `assistantBattleMirror.beliefSpeedRangeFor`（图鉴区间 + 引擎信念二选窄）、
//! Android `SpeedLineAnalyzer`（Kotlin 直接重算 `calculate_pet_stats`，等于在客户端
//! 复制了引擎公式）。本模块把**对局内**（有引擎会话的）区间收敛为单一实现：
//!
//! - **已知侧**（home，我方）：精确速度取引擎 `spec.stats.speed`（含性格/个体/培养）；
//! - **未知侧**（敌方）：理论区间 = `enumerate_defender_stat_variants`（IV×性格全枚举）
//!   的 speed 极值；观测收窄 = 信念解集的 speed 极值（`belief_stat_extremes`）。
//!
//! 客户端只做「取数 + 排序 + 渲染」，禁止自行乘 1.1/0.55/1.2 或补常数（L1-018）。
//! 未上场的占位槽（种族值全 0）不出区间（`None`），由 UI 显示「?」。
//!
//! ✅ 符合 L1-016（单点）、L1-018（规则数值单源）、L1-019（无近似静默）
//! ✅ 无平台依赖，可脱离 wasm/ffi 单测（L2-004）

use battle_core::models::battle_state::BattleState;
use damage_core::stat_reverse::NatureSolution;

/// 单槽速度点。
#[derive(Debug, Clone, PartialEq)]
pub struct SpeedPoint {
    pub slot: usize,
    pub name: String,
    /// 已知侧精确速度；未知侧为 `None`。
    pub speed: Option<i32>,
    /// 理论区间（IV×性格全枚举）；已知侧与占位槽为 `None`。
    pub theory_min: Option<i32>,
    pub theory_max: Option<i32>,
    /// 信念收窄后的区间（观测生效时）；无信念为 `None`。
    pub belief_min: Option<i32>,
    pub belief_max: Option<i32>,
}

impl SpeedPoint {
    /// 展示用最终区间：信念优先（更窄且含观测），否则理论区间。
    pub fn effective_range(&self) -> Option<(i32, i32)> {
        match (self.belief_min, self.belief_max) {
            (Some(min), Some(max)) => Some((min, max)),
            _ => match (self.theory_min, self.theory_max) {
                (Some(min), Some(max)) => Some((min, max)),
                _ => None,
            },
        }
    }

    /// 区间是否被观测收窄过（UI 标「已收窄」）。
    pub fn narrowed(&self) -> bool {
        self.belief_min.is_some() && self.belief_max.is_some()
    }
}

/// 理论速度区间：**用引擎公式**枚举「速度 IV 0..=60 × 三种速度性格方向」取极值。
///
/// 为什么不用 `enumerate_defender_stat_variants`：那个枚举把 `speed` 取模板值
/// （它服务伤害公式，速度不参与），拿来算速度区间会恒为单点。
///
/// 速度加成（特性档位、天气等）**不计入主值**——它们是条件触发，主值口径为
/// 「性格 + 个体 + 培养」，与 Web `speedLineCore` 的 bonusScenarios 分离口径一致。
fn theory_speed_range(base: &damage_core::PetBaseStats) -> Option<(i32, i32)> {
    use damage_core::{calculate_pet_stats, IndividualValues, NatureModifier, RoundingMode, StatType};
    if base.speed <= 0 {
        return None;
    }
    // 30 种性格对速度只有三档：+10% / 0 / −10%。
    let directions = [
        NatureModifier::new(Some(StatType::Speed), Some(StatType::Attack)),
        NatureModifier::new(Some(StatType::Attack), Some(StatType::Defense)),
        NatureModifier::new(Some(StatType::Attack), Some(StatType::Speed)),
    ];
    let mut mn = i32::MAX;
    let mut mx = i32::MIN;
    for speed_iv in 0..=60 {
        for nature in &directions {
            let ivs = IndividualValues::new(0, 0, 0, 0, 0, speed_iv);
            let stats = calculate_pet_stats(base, &ivs, nature, RoundingMode::Normal);
            mn = mn.min(stats.speed);
            mx = mx.max(stats.speed);
        }
    }
    if mx <= 0 {
        None
    } else {
        Some((mn, mx))
    }
}

/// 某侧 6 槽速度点（`belief_solutions(slot)` 由边界层按其信念存储提供）。
///
/// `home_side`：已知侧（我方）；其对立侧走理论区间 + 信念收窄。
pub fn speed_points<'a>(
    state: &BattleState,
    side: usize,
    belief_solutions: &dyn Fn(usize) -> Option<&'a [NatureSolution]>,
) -> Vec<SpeedPoint> {
    let side = side.min(1);
    let home = state.home_side_idx.unwrap_or(0);
    let Some(s) = state.sides.get(side) else {
        return Vec::new();
    };
    s.pets
        .iter()
        .enumerate()
        .map(|(slot, pet)| {
            let name = pet.spec.name.clone();
            if side == home {
                return SpeedPoint {
                    slot,
                    name,
                    speed: Some(pet.spec.stats.speed),
                    theory_min: None,
                    theory_max: None,
                    belief_min: None,
                    belief_max: None,
                };
            }
            let base = damage_core::PetBaseStats::new(
                pet.spec.base_stats.hp,
                pet.spec.base_stats.attack,
                pet.spec.base_stats.magic_attack,
                pet.spec.base_stats.defense,
                pet.spec.base_stats.magic_defense,
                pet.spec.base_stats.speed,
            );
            // 占位槽（未揭示/随机槽）：种族值全 0，不出区间（禁止 0~0 冒充已知）。
            let has_base = pet.spec.base_stats.hp > 0 && pet.spec.base_stats.speed > 0;
            let (theory_min, theory_max) = if has_base {
                match theory_speed_range(&base) {
                    Some((mn, mx)) => (Some(mn), Some(mx)),
                    None => (None, None),
                }
            } else {
                (None, None)
            };
            let (belief_min, belief_max) = belief_solutions(slot)
                .and_then(|sols| {
                    damage_core::stat_reverse::belief_stat_extremes(
                        &base,
                        sols,
                        damage_core::RoundingMode::Normal,
                    )
                })
                .map(|(min, max)| (Some(min.speed), Some(max.speed)))
                .unwrap_or((None, None));
            SpeedPoint {
                slot,
                name,
                speed: None,
                theory_min,
                theory_max,
                belief_min,
                belief_max,
            }
        })
        .collect()
}

/// 契约 JSON（wasm `battle_speed_line` 与 FFI `speed_line_json` 逐字同形）。
pub fn speed_points_json(points: &[SpeedPoint]) -> String {
    let rows: Vec<serde_json::Value> = points
        .iter()
        .map(|p| {
            serde_json::json!({
                "slot": p.slot,
                "name": p.name,
                "speed": p.speed,
                "theory_min": p.theory_min,
                "theory_max": p.theory_max,
                "belief_min": p.belief_min,
                "belief_max": p.belief_max,
                "narrowed": p.narrowed(),
            })
        })
        .collect();
    serde_json::Value::Array(rows).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::{build_state, SnapBattle};
    use battle_core::engine::battle_engine::BattleEngine;
    use battle_core::models::battle_state::BattleState;

    fn snap(enemy_speed: i32) -> BattleState {
        let json = format!(
            r#"{{
                "my": {{"pets": [{{
                    "name": "白金独角兽", "types": ["ice"], "hp": 379,
                    "attack": 120, "magic_attack": 80, "defense": 100, "magic_defense": 90, "speed": 168,
                    "base_stats": {{"hp": 80, "attack": 90, "magic_attack": 70, "defense": 80, "magic_defense": 80, "speed": 100}},
                    "skills": [{{"name": "极寒冲击", "power": 90, "type": "ice", "category": "physical", "energy_cost": 4}}]
                }}]}},
                "enemy": {{"pets": [{{
                    "name": "石刺蜥", "types": ["ground"], "hp": 300,
                    "attack": 130, "magic_attack": 60, "defense": 110, "magic_defense": 70, "speed": {enemy_speed},
                    "base_stats": {{"hp": 70, "attack": 95, "magic_attack": 60, "defense": 85, "magic_defense": 70, "speed": 85}},
                    "skills": [{{"name": "岩崩", "power": 75, "type": "ground", "category": "physical", "energy_cost": 4}}]
                }}]}}
            }}"#
        );
        let sb: SnapBattle = serde_json::from_str(&json).unwrap();
        build_state(&sb)
    }

    #[test]
    fn known_side_uses_exact_stats_speed() {
        let state = snap(110);
        let points = speed_points(&state, 0, &|_| None);
        assert_eq!(points.len(), 1);
        assert_eq!(points[0].speed, Some(168));
        assert!(points[0].theory_min.is_none(), "已知侧不出区间");
        assert!(points[0].effective_range().is_none());
    }

    #[test]
    fn unknown_side_has_theory_range_without_belief() {
        let state = snap(110);
        let points = speed_points(&state, 1, &|_| None);
        assert_eq!(points.len(), 1);
        assert!(points[0].speed.is_none(), "未知侧不给单值");
        let (min, max) = points[0].effective_range().expect("应有理论区间");
        assert!(min < max, "理论区间应非退化: {min}~{max}");
        assert!(!points[0].narrowed());
    }

    #[test]
    fn placeholders_do_not_fake_zero_range() {
        let json = r#"{
            "my": {"pets": [{"name": "随机", "is_placeholder": true}]},
            "enemy": {"pets": [{"name": "随机", "is_placeholder": true}]}
        }"#;
        let sb: SnapBattle = serde_json::from_str(json).unwrap();
        let state = build_state(&sb);
        for side in [0usize, 1usize] {
            let points = speed_points(&state, side, &|_| None);
            for p in &points {
                if side == 1 {
                    assert!(p.effective_range().is_none(), "占位槽不得出 0~0 区间");
                }
            }
        }
        // 未被测试字段使用，避免警告：引擎构造一次（与其它单测同口径）
        let _engine = BattleEngine::new(None, None, crate::parse::type_multiplier);
    }
}
