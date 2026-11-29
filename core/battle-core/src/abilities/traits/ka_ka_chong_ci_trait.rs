use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 咔咔冲刺 — 先于敌方行动后获得连击数+1（累积型，离场清除）。
///
/// 连击加成仅对连击技能（[BattleSkillSpec.is_combo]）生效。
/// 通过 get_current_skill_first_idx 判断是否先手，先手时累积连击层数。
pub struct KaKaChongCiTrait;

impl KaKaChongCiTrait {
    /// traitBuffs 中存储本特性累积连击层数的 key。
    pub const BUFF_KEY: &'static str = "咔咔冲刺";

    /// 每次先手行动增加的连击数。
    pub const COMBO_PER_ACTION: i32 = 1;
}

impl Trait for KaKaChongCiTrait {
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        let first_idx = ctx.get_current_skill_first_idx();
        if first_idx != Some(attacker_idx) { return; }
        let current = ctx.get_trait_buff_stacks(attacker_idx, Self::BUFF_KEY);
        ctx.add_trait_buff(attacker_idx, Self::BUFF_KEY, current + 1);
    }

    fn get_hit_count(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 技能基础连击数（默认为 1）
        let base = skill.max_hits.unwrap_or(1).max(1);

        // 连击加成仅对连击技能生效
        if !skill.is_combo {
            return base;
        }

        let pet = &state.sides[side_idx].current_pet();
        let bonus = pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0);

        base + bonus
    }
}