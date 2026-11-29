use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 搜刮 — 场下监听：敌方每使用 1 次技能，自己（场下）累积 1 层；入场时按层数获得魔攻+20%/层。
///
/// 官方文本（种子库）：「己方精灵每应对1次，自己入场时水系和武系技能威力+20%」为「身经百练」；
/// 「搜刮」的现行语义沿用参考端实现（用户确认口径，见
/// `PetBattleState.sao_gua_stacks` 字段注释与参考端 3148_sou_gua_trait.dart）：
/// 敌方每次使用技能 → 场下持有者 `sao_gua_stacks += 1`（精灵绑定，永久保留）。
/// 加成通道：[Trait::get_conditional_stat_bonus]（`magicAttack`，0.20 × 层数）。
pub struct SouGuaTrait;

impl SouGuaTrait {
    /// 每层魔攻加成倍率（0.20 = +20%）。
    pub const BONUS_PER_STACK: f64 = 0.20;
}

impl Trait for SouGuaTrait {
    fn on_opponent_skill_used_from_bench(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        my_pet_idx: usize,
        _opponent_side_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let stacks = ctx.get_sao_gua_stacks(my_side_idx, my_pet_idx);
        ctx.set_sao_gua_stacks(my_side_idx, my_pet_idx, stacks + 1);
    }

    /// 入场魔攻加成：`magicAttack` 通道，0.20 × sao_gua_stacks（换人不消除，
    /// 阵亡换人后该精灵的 stacks 保留——字段为精灵绑定，参考端口径）。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "magicAttack" {
            return 0.0;
        }
        pet.sao_gua_stacks.max(0) as f64 * Self::BONUS_PER_STACK
    }
}