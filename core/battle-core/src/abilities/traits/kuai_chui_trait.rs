use crate::abilities::ability_hooks::SwiftResult;
use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 快锤：主动换人入场当回合自动使用第一个能耗<3且能量足够的技能。
///
/// 通知+查询型特性：引擎在入场/技能阶段调用本钩子。
pub struct KuaiChuiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub KuaiChuiTrait);

impl KuaiChuiTrait {
    /// traitBuffs 中存储入场标记的 key。
    pub const ENTRY_MARK_KEY: &'static str = "_快锤_入场标记";

    /// 触发迅捷的技能能耗上限（不包含此值，即 energyCost < 3）。
    pub const MAX_ENERGY_COST: i32 = 3;
}

impl Trait for KuaiChuiTrait {
    crate::balance::bind_handler!();
    fn on_switch_in(&self, ctx: &mut dyn EffectContext, side: usize, _: usize, entry: EntryType) {
        if entry == EntryType::Active { ctx.add_trait_buff(side, Self::ENTRY_MARK_KEY, 1); }
    }

    // 注：**不实现 `get_hit_count`**。快锤只有迅捷语义，没有连击加成——
    // ADR-434 PF-007（2026-12-01 disproved）：此前本类有 `max_hits + 2` 的覆写，
    // 与官方文本不符、与协议实测不符（持有者 52 次施放 Δ=0）、Dart 参考端
    // （92_kuaichui_trait.dart）亦无此钩子——属 Rust 迁移期多写，已删除。
    // 段数一律回落 `AbilityHooks::get_hit_count` 默认值（skill.max_hits）。

    fn check_swift(&self, state: &BattleState, side_idx: usize) -> Option<SwiftResult> {
        let pet = state.sides[side_idx].current_pet();
        if pet.burst_entry_turn != state.turn || !pet.trait_buffs.contains_key(Self::ENTRY_MARK_KEY) {
            return None;
        }

        // ADR-560：按真实槽位序（`skill_slot_order`，协议 skillState 重锚）遍历，
        // 找第一个能耗 < 3 且冷却就绪 + 能量足够的技能；旧实现按技能面数组序，
        // 传动/号位旋转后选错。
        let defense_locked = pet.used_defense_last_turn && !pet.defense_override_next_turn;
        let order: Vec<i32> = if pet.skill_slot_order.is_empty() {
            (0..pet.spec.skills.len() as i32).collect()
        } else {
            pet.skill_slot_order.clone()
        };
        for idx in order {
            let Some(skill) = pet.action_skill_ref(idx.max(0) as usize) else { continue };
            if skill.is_common || skill.energy_cost >= self.bound_rules().param_i32(883, Self::MAX_ENERGY_COST) {
                continue;
            }
            if pet.skill_cooldowns.contains_key(&skill.name) {
                continue;
            }
            if skill.is_defense() && defense_locked {
                continue;
            }
            // 有效能耗 = 原始能耗（暂不考虑特性减免，因为 PetBattleState
            // 未暴露 totalCostReduction 方法）
            if pet.energy < skill.energy_cost {
                continue;
            }
            return Some(SwiftResult { skill_index: idx.max(0) });
        }

        // 无符合条件的技能：不触发迅捷
        None
    }
}
