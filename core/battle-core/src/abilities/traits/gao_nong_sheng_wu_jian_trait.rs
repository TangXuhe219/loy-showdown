use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;

/// 高浓生物碱 — 使用草系技能时，敌方获得 3 层中毒。
///
/// 「生物碱」的增强版本。2026-09-02 官方调整：由"使用任意技能时→2 层中毒"
/// 改回草系限定并提升至 3 层，触发模式与 [super::ShengWuJianTrait] 一致。
pub struct GaoNongShengWuJianTrait;

impl GaoNongShengWuJianTrait {
    /// 施加的中毒层数。
    pub const POISON_STACKS: i32 = 3;
}

impl Trait for GaoNongShengWuJianTrait {
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 仅在使用草系技能时触发
        if skill.r#type != "grass" { return; }

        // 防守方阵亡时不施加中毒
        if defender_defeated { return; }

        // 施加 3 层中毒
        ctx.add_status(defender_idx, StatusType::Poison, ctx.battle_rules().param_i32(522, Self::POISON_STACKS));
    }
}
