use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use std::collections::HashMap;

/// 向心力 — 1号位和2号位技能获得传动1和威力+30。
pub struct XiangXinLiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub XiangXinLiTrait);

impl Trait for XiangXinLiTrait {
    crate::balance::bind_handler!();
    fn get_transmission_overrides(&self, _state: &BattleState, _side_idx: usize) -> Option<HashMap<i32, i32>> {
        let mut map = std::collections::HashMap::new();
        let mask = self.bound_rules().param_i32(874, 3);
        let amount = self.bound_rules().param_i32(875, 1);
        for pos in 0..4 {
            if mask & (1 << pos) != 0 { map.insert(pos, amount); }
        }
        Some(map)
    }

    fn get_fixed_power_modifier(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> i32 {
        let pet = state.sides[side_idx].current_pet();
        let skills = &pet.spec.skills;
        let mut spec_idx = None;
        for (i, s) in skills.iter().enumerate() {
            if s.id == skill.id {
                spec_idx = Some(i);
                break;
            }
        }
        let spec_idx = match spec_idx { Some(i) => i, None => return 0 };
        let slot_order = &pet.skill_slot_order;
        for (pos, &slot_spec_idx) in slot_order.iter().enumerate() {
            if slot_spec_idx as usize == spec_idx {
                if crate::balance::matches_slot(Some(pos), self.bound_rules().param_i32(874, 3)) {
                    return self.bound_rules().param_i32(386, 30);
                }
                return 0;
            }
        }
        0
    }
}
