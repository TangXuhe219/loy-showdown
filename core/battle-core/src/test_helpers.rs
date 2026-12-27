/// 测试辅助函数 — 创建合法的 BattleState 用于测试。
#[cfg(test)]
pub(crate) mod test_helpers {
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::{BattleSide, BattleState, Weather};
    use crate::models::pet_battle_state::PetBattleState;

    /// 创建包含 2 个 side 的测试 BattleState。
    /// 每个 side 有 1 只在场精灵（含 1 个默认技能）。
    pub fn create_test_battle_state() -> BattleState {
        let mut sides = Vec::with_capacity(2);
        for side_idx in 0..2 {
            let spec = BattlePetSpec {
                id: format!("pet_{}", side_idx),
                name: format!("测试精灵{}", side_idx),
                types: vec!["normal".to_string()],
                skills: vec![BattleSkillSpec {
                    id: format!("skill_{}", side_idx),
                    name: "测试技能".to_string(),
                    power: 40,
                    r#type: "normal".to_string(),
                    category: "physical".to_string(),
                    priority: 0,
                    energy_cost: 2,
                    max_hits: None,
                    has_additional_effects: false, dynamic_neighbors: false, legendary_exclusive: false,
                    transmission: 0,
                    has_burst: false,
                    counter_power_preapplied: false,
                    counter_type: "none".to_string(),
                    is_combo: false,
                    is_interrupt: false,
                    is_charge_skill: false,
                    is_swift: false,
                    is_common: false,
                    qiao_bian_scope: None,
                    self_cooldown: 0,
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
            weather: Weather::None,
            ..Default::default()
        }
    }
}