use crate::abilities::r#trait::Trait;
use crate::abilities::traits::shen_tou_trait::ShenTouTrait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 御驾亲征 — 首领化形态特性。场下累积与渗透相同，额外阵亡时多扣3魔力
/// （官方文本「力竭时扣除4魔力」⇒ reduction = -3，actual_loss = 1-(-3) = 4；
/// 2026-10-07 用户口径核对修正：旧实现返回 0 = 只扣 1 命，与官方文本不符）。
///
/// 首领化时场下累积的「渗透」层数（trait_buffs["渗透"]）继续生效：每层攻防 +5%；
/// 首领化后己方武/地系技能仍继续累积同一计数（156844 棋绮后→棋契陛下：首领化后
/// 鸣沙陷阱的物防差档位与攻击倍率仍按渗透层数结算，缺失会让伤害整体低 ~1.55×）。
pub struct YuJiaQinZhengTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YuJiaQinZhengTrait);

impl Trait for YuJiaQinZhengTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_ally_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        my_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        type_modifier: f64,
    ) {
        ShenTouTrait.on_ally_after_skill_damage(
            ctx,
            side_idx,
            my_idx,
            defender_idx,
            skill,
            type_modifier,
        );
    }

    fn get_conditional_stat_bonus(&self, pet: &PetBattleState, stat: &str) -> f64 {
        ShenTouTrait.get_conditional_stat_bonus(pet, stat)
    }

    fn get_life_loss_reduction_on_faint(
        &self,
        _state: &crate::models::battle_state::BattleState,
        _side_idx: usize,
    ) -> i32 {
        -self.bound_rules().param_i32(732, 3)
    }
}
