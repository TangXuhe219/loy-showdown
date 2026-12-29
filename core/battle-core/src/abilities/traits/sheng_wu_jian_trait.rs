use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;

/// 生物碱 — 使用草系技能后，敌方当前精灵获得 2 层中毒。
///
/// 瞬时效果，不写入 traitBuffs，不需要覆写 is_permanent。
pub struct ShengWuJianTrait;

impl ShengWuJianTrait {
    /// 每次施加的中毒层数。
    pub const POISON_STACKS: i32 = 2;
}

impl Trait for ShengWuJianTrait {
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 仅在使用草系技能时触发
        if skill.r#type != "grass" { return; }

        // 防守方阵亡时不施加中毒（引擎已保证攻击方存活）
        if _defender_defeated { return; }

        // 施加 2 层中毒
        ctx.add_status(defender_idx, StatusType::Poison, ctx.battle_rules().param_i32(807, Self::POISON_STACKS));
    }
}
