use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 振奋虫心：主动击败敌方后，己方队伍获得 5 次随机奉献。
///
/// 实际实现效果：
/// - 触发时机：on_after_skill_damage，defender_defeated == true 时触发
/// - 效果：己方队伍获得 5 次随机奉献（从 DevotionType 中随机选取，可重复）
/// - 奉献为队伍级资源，换人不消失
pub struct ZhenFenChongXinTrait;

impl ZhenFenChongXinTrait {
    /// 获得的随机奉献次数。
    pub const DEVOTION_COUNT: i32 = 5;
}

impl Trait for ZhenFenChongXinTrait {
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::random_devotion()]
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
        if !defender_defeated { return; }
        ctx.grant_random_devotion(attacker_idx, ctx.battle_rules().param_i32(834, Self::DEVOTION_COUNT));
    }
}
