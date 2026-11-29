use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 最好的伙伴 — 造成克制伤害后获得攻防速+20%（上限50层），并回复 2 能量。
///
/// 数值真源 = 官方描述文本「造成克制伤害后，获得攻防速+20%，并回复2能量」。
/// 属性落点：[Trait::get_conditional_stat_bonus] 的 `attack`（双攻）/
/// `defense`（双防）/ `speed`（速度百分比）三通道；换人清空（非永久）。
pub struct ZuiHaoDeHuoBanTrait;

impl ZuiHaoDeHuoBanTrait {
    pub const MAX_STACKS: i32 = 50;
    /// traitBuffs 中存储层数的 key。
    pub const BUFF_KEY: &'static str = "最好的伙伴";
    /// 每层攻防速加成倍率（0.20 = +20%）。
    pub const BONUS_PER_STACK: f64 = 0.20;
}

impl Trait for ZuiHaoDeHuoBanTrait {
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, type_modifier: f64, _effective_cost: i32, _defender_defeated: bool, _actual_damage: i32) {
        if type_modifier <= 1.0 { return; }
        let current = ctx.get_trait_buff_stacks(attacker_idx, Self::BUFF_KEY);
        if current >= Self::MAX_STACKS { return; }
        ctx.add_trait_buff(attacker_idx, Self::BUFF_KEY, current + 1);
        ctx.gain_energy(attacker_idx, 2);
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
        stacks as f64 * Self::BONUS_PER_STACK
    }
}