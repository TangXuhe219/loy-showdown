use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::pet_battle_state::PetBattleState;

/// 虚假宝箱：自己力竭时，敌方获得攻防+20%（普通增益，可叠加）。
///
/// 实际实现效果：
/// - 触发时机：on_faint（自己阵亡时）
/// - 效果：敌方当前场上精灵双攻双防各 +2 层（2层 × +10%/层 = +20%）
/// - 增益存入 buffs（TypedBuffKey），换人清空，可被清除增益技能清除
pub struct XuJiaBaoXiangTrait;

impl XuJiaBaoXiangTrait {
    /// 每次触发施加的各属性增益层数（2 层 × +10%/层 = +20%）。
    pub const STACKS_PER_TRIGGER: i32 = 2;
}

impl Trait for XuJiaBaoXiangTrait {
    fn on_faint(&self, ctx: &mut dyn EffectContext, side_idx: usize, _fainted_pet: &PetBattleState) {
        let opponent = ctx.opponent_index(side_idx);
        ctx.apply_buff(opponent, "attack", ctx.battle_rules().param_i32(827, Self::STACKS_PER_TRIGGER));
        ctx.apply_buff(opponent, "magicAttack", ctx.battle_rules().param_i32(827, Self::STACKS_PER_TRIGGER));
        ctx.apply_buff(opponent, "defense", ctx.battle_rules().param_i32(827, Self::STACKS_PER_TRIGGER));
        ctx.apply_buff(opponent, "magicDefense", ctx.battle_rules().param_i32(827, Self::STACKS_PER_TRIGGER));
    }
}
