use crate::abilities::ability_hooks::SwiftResult;
use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 快锤：主动换人入场当回合自动使用第一个能耗<3且能量足够的技能。
///
/// 通知+查询型特性：引擎在入场/技能阶段调用本钩子。
pub struct KuaiChuiTrait;

impl KuaiChuiTrait {
    /// traitBuffs 中存储入场标记的 key。
    pub const ENTRY_MARK_KEY: &'static str = "_快锤_入场标记";

    /// 触发迅捷的技能能耗上限（不包含此值，即 energyCost < 3）。
    pub const MAX_ENERGY_COST: i32 = 3;
}

impl Trait for KuaiChuiTrait {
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
        let face = pet.carried_skills_override.as_deref().unwrap_or(&pet.spec.skills);
        face.iter().enumerate().find_map(|(i, skill)| {
            (!skill.is_common && skill.energy_cost < Self::MAX_ENERGY_COST && skill.energy_cost <= pet.energy
                && !pet.skill_cooldowns.contains_key(&skill.name))
                .then_some(SwiftResult { skill_index: i as i32 })
        })
    }
}