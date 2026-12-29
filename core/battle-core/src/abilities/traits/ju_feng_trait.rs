use crate::abilities::ability_hooks::SwiftResult;
use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;

/// 飓风 — 翼系队友携带同名技能时获得迅捷；被击败时额外损失 1 魔力。
///
/// 复合型：on_switch_in（写入场标记）+ check_swift（同名技能迅捷）
/// + get_life_loss_reduction_on_faint（阵亡额外损失 1 魔力）。
pub struct JuFengTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JuFengTrait);

impl JuFengTrait {
    /// traitBuffs 中存储入场标记的 key。
    ///
    /// on_switch_in 写入，check_swift 读取，确保仅主动换人入场当回合触发一次迅捷。
    pub const ENTRY_MARK_KEY: &'static str = "_飓风_入场标记";

    /// 触发迅捷的队友系别（翼系）。
    pub const TRIGGER_TYPE: &str = "flying";
}

impl Trait for JuFengTrait {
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

        // 收集己方其他翼系队友（不含自己，不区分存活）的技能名集合。
        // 队友为场下精灵，读 spec.skills；翼系判定用 spec.types（静态）。
        let mut wing_ally_skill_names = std::collections::HashSet::new();
        let side = &state.sides[side_idx];
        for (i, ally) in side.pets.iter().enumerate() {
            if i == side.current_idx {
                continue;
            }
            if !ally.spec.types.iter().any(|t| t == Self::TRIGGER_TYPE) {
                continue;
            }
            for skill in &ally.spec.skills {
                wing_ally_skill_names.insert(skill.name.clone());
            }
        }

        // 无翼系队友或翼系队友无技能：不可能触发迅捷
        if wing_ally_skill_names.is_empty() {
            return None;
        }

        // ADR-560：按真实槽位序（`skill_slot_order`）遍历，找第一个「同名 + 冷却就绪
        // + 能量足够」的技能；旧实现按技能面数组序，传动/号位旋转后选错。
        let defense_locked = pet.used_defense_last_turn && !pet.defense_override_next_turn;
        let order: Vec<i32> = if pet.skill_slot_order.is_empty() {
            (0..pet.spec.skills.len() as i32).collect()
        } else {
            pet.skill_slot_order.clone()
        };
        for idx in order {
            let Some(skill) = pet.action_skill_ref(idx.max(0) as usize) else { continue };
            if skill.is_common || !wing_ally_skill_names.contains(&skill.name) {
                continue;
            }
            if pet.skill_cooldowns.contains_key(&skill.name) {
                continue;
            }
            if skill.is_defense() && defense_locked {
                continue;
            }
            // 有效能耗 = 原始能耗（PetBattleState 未暴露 totalCostReduction，与"快锤"一致）
            let effective_cost = skill.energy_cost.max(0);
            if pet.energy < effective_cost {
                continue;
            }
            return Some(SwiftResult { skill_index: idx.max(0) });
        }

        // 无符合条件的技能：不触发迅捷
        None
    }

    fn get_life_loss_reduction_on_faint(&self, _state: &BattleState, _side_idx: usize) -> i32 {
        // 被击败时额外损失 1 点魔力（返回负值 = 额外损失，与"诈死"减免方向相反）。
        // 无条件生效：lives == 1（最后一命）时仍返回 -1。
        -self.bound_rules().param_i32(640, 1)
    }
}
