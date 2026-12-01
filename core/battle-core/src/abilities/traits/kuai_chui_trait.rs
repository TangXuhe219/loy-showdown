use crate::abilities::ability_hooks::SwiftResult;
use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 快锤：主动换人入场当回合自动使用第一个能量≤3且能量足够的技能。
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
    fn on_switch_in(
        &self,
        _ctx: &mut dyn EffectContext,
        _side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        // 通知钩子：实际入场标记写入逻辑由引擎 AbilityHooks 执行。
        // EffectContext 缺乏非当前精灵的 trait_buffs 写入方法
        // （set_trait_buff_by_pet_idx 仅在特定场景可用），
        // 因此本 trait 仅作为标记，引擎在 AbilityHooks 中根据特性名
        // 执行完整的入场标记逻辑（检查 inActiveSwitchPhase →
        // 写入 traitBuffs['_快锤_入场标记'] = 1）。
    }

    // 注：**不实现 `get_hit_count`**。快锤只有迅捷语义，没有连击加成——
    // ADR-434 PF-007（2026-12-01 disproved）：此前本类有 `max_hits + 2` 的覆写，
    // 与官方文本不符、与协议实测不符（持有者 52 次施放 Δ=0）、Dart 参考端
    // （92_kuaichui_trait.dart）亦无此钩子——属 Rust 迁移期多写，已删除。
    // 段数一律回落 `AbilityHooks::get_hit_count` 默认值（skill.max_hits）。

    fn check_swift(&self, state: &BattleState, side_idx: usize) -> Option<SwiftResult> {
        let pet = &state.sides[side_idx].current_pet();

        // 检查入场标记：仅主动换人入场当回合触发迅捷
        if !pet.trait_buffs.contains_key(Self::ENTRY_MARK_KEY) {
            return None;
        }

        // burstEntryTurn 检查：仅入场当回合触发迅捷
        // 场景：风隐脱离后新精灵入场，onSwitchIn 写入标记，但本回合 checkSwift 已过
        // （风隐在技能阶段使用），标记保留到下一回合。下一回合 checkSwift 发现标记，
        // 但 burstEntryTurn != state.turn，不应触发迅捷。
        if pet.burst_entry_turn != state.turn {
            return None;
        }

        // 按技能栏索引 0→3 遍历，找第一个能耗 < 3 且能量足够的技能
        for (i, skill) in pet.spec.skills.iter().enumerate() {
            if skill.energy_cost >= Self::MAX_ENERGY_COST {
                continue;
            }
            // 有效能耗 = 原始能耗（暂不考虑特性减免，因为 PetBattleState
            // 未暴露 totalCostReduction 方法）
            if pet.energy < skill.energy_cost {
                continue;
            }
            return Some(SwiftResult {
                skill_index: i as i32,
            });
        }

        // 无符合条件的技能：不触发迅捷
        None
    }
}