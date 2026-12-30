use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 贪得无厌 — 入场 50% 吸血 + 过量回复转化物攻。
///
/// 持有精灵：恶魔男爵（图鉴编号 31）
/// 描述："入场时获得 50% 吸血，每过量回复 5% 生命转化为 10% 物攻。"
///
/// 实际实现效果（对齐 Dart 端）：
/// - **入场吸血**：[on_switch_in] 写入 `trait_buffs['贪得无厌'] = 1`，
///   [PetBattleState::life_steal_rate] 聚合为 50% 吸血率
/// - **过量回复转化**：[on_healed] 检测回复溢出（requested > actual），
///   每 5% maxHp 溢出转化为 10% 物攻，累加至
///   `trait_buffs['贪得无厌_attack_bonus']`（百分比整数，10 = 10%）
/// - **物攻加成应用**：[get_conditional_stat_bonus_with_state] 在
///   'physicalAttack' 通道返回 `bonus / 100.0`，由
///   [PetBattleState::effective_stats] 实时聚合到物攻
///   —— 连击逐段结算下，每段吸血溢出转化都会实时提高下一段伤害
/// - **非永久增益**：换人时 trait_buffs 清除，入场时重新触发（与描述一致）
pub struct TanDeWuYanTrait;

impl TanDeWuYanTrait {
    /// 每层吸血率（0.5 = 50%）。
    pub const LIFE_STEAL_RATE_PER_STACK: f64 = 0.5;
    /// 过量回复转化步长：每 5% maxHp 溢出。
    pub const OVERFLOW_STEP_PERCENT: f64 = 0.05;
    /// 每步转化物攻百分比（10 = 10%）。
    pub const ATTACK_BONUS_PER_STEP: i32 = 10;
    /// 物攻加成 trait_buff key。
    pub const ATTACK_BONUS_KEY: &'static str = "贪得无厌_attack_bonus";
}

impl Trait for TanDeWuYanTrait {
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        // 写入吸血标记：引擎吸血结算时按 0.5/层聚合（life_steal_rate）
        ctx.add_trait_buff(side_idx, "贪得无厌", 1);
    }

    fn on_healed(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        requested: i32,
        actual: i32,
    ) {
        // 过量回复检测：overflow = requested - actual > 0 才转化
        let overflow = requested - actual;
        if overflow <= 0 {
            return;
        }
        let max_hp = ctx.get_max_hp(side_idx);
        // 每 5% maxHp 为一步（防御性兜底：maxHp 过小时跳过）
        let step_size = (max_hp as f64 * ctx.battle_rules().param_f64(220, Self::OVERFLOW_STEP_PERCENT)).floor() as i32;
        if step_size <= 0 {
            return;
        }
        let steps = overflow / step_size;
        if steps <= 0 {
            return;
        }
        // 累加到物攻加成（百分比整数）：每步 +10（10% 物攻）
        let current = ctx.get_trait_buff_stacks(side_idx, Self::ATTACK_BONUS_KEY);
        let added = steps * ctx.battle_rules().param_i32(814, Self::ATTACK_BONUS_PER_STEP);
        ctx.add_trait_buff(side_idx, Self::ATTACK_BONUS_KEY, current + added);
    }

    /// 物攻增量倍率查询（仅响应 'physicalAttack' 通道，不影响魔攻）。
    fn get_conditional_stat_bonus_with_state(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "physicalAttack" {
            return 0.0;
        }
        let bonus_percent = pet.trait_buffs.get(Self::ATTACK_BONUS_KEY).copied().unwrap_or(0);
        if bonus_percent <= 0 {
            return 0.0;
        }
        bonus_percent as f64 / 100.0
    }

    /// 被动数值描述（UI 显示用）：物攻+{N}%。
    fn get_passive_bonus_label(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
    ) -> Option<String> {
        let bonus_percent = pet.trait_buffs.get(Self::ATTACK_BONUS_KEY).copied().unwrap_or(0);
        if bonus_percent <= 0 {
            return None;
        }
        Some(format!("物攻+{}%", bonus_percent))
    }
}
