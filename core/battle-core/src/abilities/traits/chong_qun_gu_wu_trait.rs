use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::pet_battle_state::PetBattleState;

/// 虫群鼓舞：入场时按「队伍中其他虫系精灵数」获得攻防速加成。
///
/// 数值真源 = 官方描述文本「队伍中每有1只其他的虫系精灵，自己入场时获得
/// 攻防速+10%」（种子库 `traits.description`；同名重名结构见数据债台账
/// DBT-DATA-007，两行统一为 +10%）。层数 = 虫系队友数。
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `attack`/`defense`/`speed` 三通道。
pub struct ChongQunGuWuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChongQunGuWuTrait);

impl ChongQunGuWuTrait {
    /// traitBuffs 中存储层数（虫系队友数）的 key。
    pub const BUFF_KEY: &'static str = "虫群鼓舞";
    /// 每层攻防速加成倍率（0.10 = +10%）。
    pub const BONUS_PER_STACK: f64 = 0.10;
}

impl Trait for ChongQunGuWuTrait {
    crate::balance::bind_handler!();
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        let count = ctx.count_teammates_with_type(side_idx, _pet_idx, "bug");
        if count > 0 {
            ctx.add_trait_buff(side_idx, Self::BUFF_KEY, count);
        }
    }

    /// 攻防速三通道（`attack` 双攻 / `defense` 双防 / `speed` 速度百分比）。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if !matches!(stat, "attack" | "defense" | "speed") {
            return 0.0;
        }
        let stacks = pet
            .trait_buffs
            .get(Self::BUFF_KEY)
            .copied()
            .unwrap_or(0)
            .max(0);
        stacks as f64 * self.bound_rules().param_f64(134, Self::BONUS_PER_STACK)
    }
}
