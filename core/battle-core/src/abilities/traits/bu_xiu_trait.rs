use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 不朽：力竭 4 回合后复活（力竭的那回合不算）。
///
/// 覆写 [onFaint] 记录力竭回合，覆写 [getReviveHp] 判定复活时机。
/// 复活后返回 maxHp（回满血），由引擎统一执行复活流程。
pub struct BuXiuTrait;

impl Trait for BuXiuTrait {
    fn on_faint(&self, ctx: &mut dyn EffectContext, side_idx: usize, _fainted_pet: &PetBattleState) {
        // 记录力竭回合号，供 get_revive_hp 判定复活时机
        ctx.set_fainted_turn(side_idx, ctx.get_turn());
    }

    fn get_life_loss_reduction_on_faint(
        &self,
        _state: &BattleState,
        _side_idx: usize,
    ) -> i32 {
        // 阵亡时减免 1 生命格损失（即不扣生命格）
        1
    }

    fn get_revive_hp(
        &self,
        state: &BattleState,
        _side_idx: usize,
        fainted_pet: &PetBattleState,
    ) -> Option<i32> {
        // 力竭 4 回合后复活（力竭的那回合不算），回满血（ADR-042 补实现：
        // 此前恒 None，骨龙复活从未生效）
        let fainted_turn = fainted_pet.fainted_turn?;
        if state.turn >= fainted_turn + 4 {
            Some(fainted_pet.max_hp)
        } else {
            None
        }
    }
}