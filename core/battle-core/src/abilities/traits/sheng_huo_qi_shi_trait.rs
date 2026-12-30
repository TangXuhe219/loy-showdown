use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 圣火骑士：应对成功后，下次攻击威力翻倍。
///
/// 实际实现效果：
/// - on_counter_success：应对成功时写入 traitBuffs['圣火骑士'] = 1（翻倍待命标记）
/// - get_power_modifier：标记存在且当前技能为攻击技能时返回 1.0（+100%，即×2）
/// - on_after_skill_damage：攻击技能伤害结算后消耗翻倍标记
/// - 非攻击技能不消耗标记，标记保留至下次攻击技能
pub struct ShengHuoQiShiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShengHuoQiShiTrait);

impl ShengHuoQiShiTrait {
    /// traitBuffs 中存储的 key。
    pub const BUFF_KEY: &'static str = "圣火骑士";
}

impl Trait for ShengHuoQiShiTrait {
    crate::balance::bind_handler!();
    fn on_counter_success(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        // 应对成功时写入翻倍标记
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, 1);
    }

    fn get_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        // 翻倍标记存在且当前技能为攻击技能时返回 +100%（×2）
        let pet = state.sides[side_idx].current_pet();
        if pet.trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0) > 0 && skill.is_attack() {
            self.bound_rules().param_f64(179, 1.0)
        } else {
            0.0
        }
    }

    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 仅攻击技能消耗翻倍标记（非攻击技能保留标记）
        if !skill.is_attack() {
            return;
        }
        ctx.remove_trait_buff(attacker_idx, Self::BUFF_KEY);
    }
}
