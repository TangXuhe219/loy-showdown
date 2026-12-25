use crate::abilities::ability_hooks::SwiftResult;
use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;

/// 暴食：主动换人入场回合自动使用第一个能量足够的龙系技能。
///
/// 与"快锤"同型，区别为筛选条件（龙系 vs 能耗<3）。
pub struct BaoShiTrait;

impl BaoShiTrait {
    /// traitBuffs 中存储入场标记的 key。
    pub const ENTRY_MARK_KEY: &'static str = "_暴食_入场标记";
}

impl Trait for BaoShiTrait {
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _pet_idx: usize,
        entry_type: EntryType,
    ) {
        // 仅主动换人入场时写入标记（阵亡换人/首回合首发不触发）
        if entry_type != EntryType::Active {
            return;
        }
        ctx.add_trait_buff(_side_idx, Self::ENTRY_MARK_KEY, 1);
    }

    fn check_swift(&self, state: &BattleState, side_idx: usize) -> Option<SwiftResult> {
        let pet = state.sides[side_idx].current_pet();
        if pet.burst_entry_turn != state.turn || !pet.trait_buffs.contains_key(Self::ENTRY_MARK_KEY) {
            return None;
        }
        let face = pet.carried_skills_override.as_deref().unwrap_or(&pet.spec.skills);
        face.iter().enumerate().find_map(|(i, skill)| {
            (!skill.is_common && skill.r#type == "dragon" && skill.energy_cost <= pet.energy
                && !pet.skill_cooldowns.contains_key(&skill.name))
                .then_some(SwiftResult { skill_index: i as i32 })
        })
    }
}