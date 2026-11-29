//! 身份锚点（勿以拼音文件名猜技能名）：官方名「滚雪球」，种子库 skill_uid=e5dfc68a80bb1829。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::status_effect::StatusType;
/// 滚雪球 — 基础 2 层冻结 + 应对成功时额外 2 层 + 威力翻倍。
pub struct GunXueQiuSkillEffect;
impl SkillEffect for GunXueQiuSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.add_status(ctx.opponent_index(attacker_idx), StatusType::Freeze, 2);
    }

    /// 官方文本（种子库 description）：「应对状态：额外获得2层，本次技能威力翻倍。」
    /// 2026-10-19 实机修正：此前只实现冻结层数、未实现威力翻倍 ⇒ 引擎 preview 的
    /// `counter_damage` 与正常伤害相同，面板无法呈现「应对成功翻倍」。按引擎既有
    /// `CounterPowerPercentSkillEffect` 口径返回 **1.0 = +100%**（`calculate_skill_damage`
    /// 的 power_percent_delta 通道），实时结算与 WASM preview 同源生效（L1-018）。
    fn get_counter_success_power_percent_delta(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        1.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counter_success_doubles_power() {
        let effect = GunXueQiuSkillEffect;
        let delta = effect.get_counter_success_power_percent_delta(
            &BattleState::default(),
            0,
            &BattleSkillSpec::default(),
        );
        assert_eq!(delta, 1.0, "滚雪球应对成功威力 +100%（翻倍）");
    }
}