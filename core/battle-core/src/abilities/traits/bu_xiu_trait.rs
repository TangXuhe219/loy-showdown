use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 不朽：力竭 4 回合后复活（力竭的那回合不算）。
///
/// 官方描述文本（种子库 `traits.description` = CORR-BATTLE-003 语义真源）：
/// 「力竭4回合后复活。」——**只授予复活，不含生命格减免**。
/// 力竭照常扣 1 魔力（基线扣 1，规则卡 `rule-faint-life-loss`），复活不
/// 返还已扣生命格（CORR-BATTLE-024）；正模标本复活链用户口径 2026-09-16 同源：
/// 「复活时点与骨龙一致、力竭正常消耗生命格」（`pre_turn_phase_resolver`
/// 注释锚点）。文本明写减免的（诈死「少损失1点魔力」等）才允许走
/// `get_life_loss_reduction_on_faint`，本特性禁止借用。
///
/// 覆写 [onFaint] 记录力竭回合，覆写 [getReviveHp] 判定复活时机。
/// 复活后返回 maxHp（回满血），由引擎统一执行复活流程。
pub struct BuXiuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BuXiuTrait);

impl Trait for BuXiuTrait {
    crate::balance::bind_handler!();
    fn on_faint(&self, ctx: &mut dyn EffectContext, side_idx: usize, _fainted_pet: &PetBattleState) {
        // 记录力竭回合号，供 get_revive_hp 判定复活时机
        ctx.set_fainted_turn(side_idx, ctx.get_turn());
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
        if state.turn >= fainted_turn + self.bound_rules().param_i32(532, 4) {
            Some(fainted_pet.max_hp)
        } else {
            None
        }
    }
}
