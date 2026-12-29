use crate::abilities::ability_hooks::SwiftResult;
use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;

/// 翼轴：1号位技能获得迅捷和传动1。
///
/// 实际实现效果（滚动式累积传动，用户确认 2026-07-17）：
/// - 传动覆写（get_transmission_overrides）：每回合传动阶段查询，当前1号位（位置0）传动值=1
/// - 迅捷（on_switch_in + check_swift）：
///   * 仅主动换人入场（EntryType::Active）时写入入场标记
///   * check_swift 检查标记存在、burst_entry_turn 匹配、当前1号位技能能量足够
///   * 返回 SwiftResult(skill_index: 0) 或 None
pub struct YiZhouTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YiZhouTrait);

impl YiZhouTrait {
    /// traitBuffs 中存储入场标记的 key。
    pub const ENTRY_MARK_KEY: &'static str = "_翼轴_入场标记";
}

impl Trait for YiZhouTrait {
    crate::balance::bind_handler!();
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        entry_type: EntryType,
    ) {
        // 仅在主动换人阶段触发（首回合初始补调/阵亡换人跳过）
        if entry_type != EntryType::Active {
            return;
        }
        ctx.add_trait_buff(side_idx, Self::ENTRY_MARK_KEY, 1);
    }

    fn check_swift(&self, state: &BattleState, side_idx: usize) -> Option<SwiftResult> {
        let pet = state.sides[side_idx].current_pet();

        // 检查入场标记：仅主动换人入场当回合触发迅捷
        if !pet.trait_buffs.contains_key(Self::ENTRY_MARK_KEY) {
            return None;
        }

        // burst_entry_turn 检查：仅入场当回合触发迅捷
        // 风隐脱离后新精灵入场，on_switch_in 写入标记但本回合 check_swift 已过，
        // 下一回合发现标记但 burst_entry_turn != turn，不误触发
        if pet.burst_entry_turn != state.turn {
            return None;
        }

        // ADR-560：1 号位 = `skill_slot_order[0]`（协议 skillState 槽位重锚后
        // 的实际 1 号位）；旧实现固定取 spec.skills[0]，技能面序≠号位序时选错。
        let slot = (self.bound_rules().param_i32(879, 1) - 1) as usize;
        let skill_index = if self.bound_rules().has_parameters() {
            usize::try_from(*pet.skill_slot_order.get(slot)?).ok()?
        } else {
            pet.skill_slot_order.first().copied().unwrap_or(0).max(0) as usize
        };
        let Some(skill) = pet.action_skill_ref(skill_index) else {
            return None;
        };

        // 能量不足则不触发迅捷
        if pet.energy < skill.energy_cost {
            return None;
        }

        Some(SwiftResult { skill_index: skill_index as i32 })
    }

    fn get_transmission_overrides(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> Option<std::collections::HashMap<i32, i32>> {
        // 1号位技能获得传动1。
        let mut map = std::collections::HashMap::new();
        map.insert(self.bound_rules().param_i32(879, 1) - 1, self.bound_rules().param_i32(880, 1));
        Some(map)
    }
}
