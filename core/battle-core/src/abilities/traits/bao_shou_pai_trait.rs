use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 保守派 — 总技能能耗 < 4 时，双防 +80%（条件型被动）。
///
/// 效果由 [Trait.getConditionalStatBonus] 实时查询，本类不实现任何触发逻辑。
/// 仅 defense 通道返回 0.8，toPetStats 中 defense 通道同时应用到双防。
///
/// 注意：Rust 版暂使用原始能耗之和（不含减免），与 Flutter 版使用有效能耗不同。
/// 待引擎 cost reduction 通道就绪后对齐。
pub struct BaoShouPaiTrait;

impl BaoShouPaiTrait {
    /// 双防加成倍率（0.8 = +80%）。
        const DEFENSE_BONUS_RATE: f64 = 0.8;

    /// 总能耗阈值（"小于"此值时触发，即 < 4）。
        const TOTAL_ENERGY_THRESHOLD: i32 = 4;
}

impl Trait for BaoShouPaiTrait {
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        // (trait condition)
        if stat != "defense" {
            return 0.0;
        }

        // 计算当前所有携带技能的原始能耗之和
        // TODO: 待引擎 cost reduction 通道就绪后改用有效能耗
        let total_cost: i32 = pet.spec.skills.iter().map(|s| s.energy_cost).sum();

        if total_cost < Self::TOTAL_ENERGY_THRESHOLD {
            Self::DEFENSE_BONUS_RATE
        } else {
            0.0
        }
    }

    fn get_passive_bonus_label(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
    ) -> Option<String> {
        if self.get_conditional_stat_bonus(pet, "defense") > 0.0 {
            Some("双防+80%".to_string())
        } else {
            None
        }
    }
}