use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 搜刮 — 场下监听：敌方每使用 1 次「聚能」技能或更换精灵，自己（场下）累积 1 层；
/// 入场时按层数获得魔攻 +20%/层。
///
/// 官方文本（`assets/seed_data/pets.json` id=200160）：「敌方每使用1次『聚能』
/// 技能或更换精灵，自己入场时获得魔攻+20%。」
/// 旧实现按参考端误把「敌方每次使用任意技能」都计数（123387 T9 引擎 6 层 rank2.2
/// vs 协议 20011524:3 rank1.6：敌方 T1-T8 用 6 个技能但仅 2 次聚能/换人+1 次阵亡换人
/// =3）。现改为只计聚能 + 敌方换入（含主动/阵亡强制换人），并按协议层数 max 同步。
/// 加成通道：[Trait::get_conditional_stat_bonus]（`magicAttack`，0.20 × 层数）。
pub struct SouGuaTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub SouGuaTrait);

impl SouGuaTrait {
    /// 每层魔攻加成倍率（0.20 = +20%）。
    pub const BONUS_PER_STACK: f64 = 0.20;
}

impl Trait for SouGuaTrait {
    crate::balance::bind_handler!();
    fn on_opponent_skill_used_from_bench(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        my_pet_idx: usize,
        _opponent_side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        if skill.name != "聚能" {
            return;
        }
        let stacks = ctx.get_sao_gua_stacks(my_side_idx, my_pet_idx);
        ctx.set_sao_gua_stacks(my_side_idx, my_pet_idx, stacks + ctx.battle_rules().param_i32(885, 1));
    }

    fn on_opponent_switch_in_from_bench(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        my_pet_idx: usize,
        _opponent_side_idx: usize,
    ) {
        let stacks = ctx.get_sao_gua_stacks(my_side_idx, my_pet_idx);
        ctx.set_sao_gua_stacks(my_side_idx, my_pet_idx, stacks + ctx.battle_rules().param_i32(700, 1));
    }

    /// 入场魔攻加成：`magicAttack` 通道，0.20 × sao_gua_stacks（换人不消除，
    /// 阵亡换人后该精灵的 stacks 保留——字段为精灵绑定，参考端口径）。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "magicAttack" {
            return 0.0;
        }
        pet.sao_gua_stacks.max(0) as f64 * self.bound_rules().param_f64(218, Self::BONUS_PER_STACK)
    }
}
