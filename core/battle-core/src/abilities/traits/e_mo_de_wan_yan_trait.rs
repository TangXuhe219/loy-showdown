use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 恶魔的晚宴 — 主动击败敌方精灵时，自己获得双攻+50%（可叠加）。
///
/// 数值真源 = 官方描述文本「主动击败敌方精灵时，自己永久获得双攻+50%」：
/// - 每层 +50%（`attack` 双攻通道）；
/// - **永久**：与同样写「永久获得」的「爆燃」/「蓄电池」同口径 → 换人保留
///   （参考端把本特性写成非永久，属实现与官方文本不一致，本批按官方文本裁定；
///   如后续需回退请走用户裁决 + ADR）。
pub struct EMoDeWanYanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub EMoDeWanYanTrait);

impl EMoDeWanYanTrait {
    /// 每层双攻加成倍率（0.50 = +50%）。
    pub const BONUS_PER_STACK: f64 = 0.50;
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "恶魔的晚宴";
}

impl Trait for EMoDeWanYanTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 仅当本次技能击败防守方时触发
        if !defender_defeated {
            return;
        }

        let current = ctx.get_trait_buff_stacks(attacker_idx, Self::BUFF_KEY);
        ctx.add_trait_buff(attacker_idx, Self::BUFF_KEY, current + ctx.battle_rules().param_i32(606, 1));
    }

    /// 双攻加成通道（`attack`）：每层 +50%（永久累积）。
    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        if stat != "attack" {
            return 0.0;
        }
        let stacks = pet
            .trait_buffs
            .get(Self::BUFF_KEY)
            .copied()
            .unwrap_or(0)
            .max(0);
        stacks as f64 * self.bound_rules().param_f64(145, Self::BONUS_PER_STACK)
    }
}
