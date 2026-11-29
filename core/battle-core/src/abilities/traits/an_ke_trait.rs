use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 安可 — 使用光系技能后脱离战场，立即返场。
///
/// CORR-BATTLE-012 批E-① 补实（对齐 Dart `3736_an_ke_trait.dart`，
/// 用户确认 2026-07-15 修订）：一次安可触发 = 一次「下场再上场」完整周期。
///
/// - 触发：[Trait::on_after_skill_damage]（技能结算完毕后，状态技能也触发），
///   条件 `skill.r#type == "light"`；只写 `pending_an_ke_switch` 标记 + 日志；
/// - 执行：引擎步骤 9.5 检测标记 →
///   [crate::engine::switch_phase_resolver::SwitchPhaseResolver::
///   perform_instant_switch_out_and_in] 完整下场+入场（清除非永久 buff、
///   保留 skillOverrides——落雷等永久技能累积不丢）。
pub struct AnKeTrait;

impl Trait for AnKeTrait {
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
        if skill.r#type != "light" {
            return;
        }
        let name = ctx
            .get_pet_name(attacker_idx, ctx.get_current_pet_idx(attacker_idx))
            .unwrap_or_else(|| "精灵".to_string());
        ctx.add_log(format!("    [安可] {name} 使用光系技能后脱离战场"));
        ctx.set_pending_an_ke_switch(attacker_idx, true);
    }
}
