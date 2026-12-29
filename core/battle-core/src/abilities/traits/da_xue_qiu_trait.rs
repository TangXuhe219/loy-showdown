use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;

/// 大雪球 — 自己使用 2 次**不同**的冰系技能后，敌方获得 4 层冻结，随后特性重置。
///
/// 官方文本：「自己使用2次不同的冰系技能后，敌方获得4层冻结，随后特性重置。」
/// 计数与重置口径（对齐参考端）：满足 2 种后**先清空集合**（计数已消耗），
/// 防守方阵亡时仅跳过状态施加。
pub struct DaXueQiuTrait;

impl DaXueQiuTrait {
    /// 需要的不同冰系技能数。
    pub const REQUIRED_DISTINCT: usize = 2;
    /// 触发时施加的冻结层数。
    pub const FREEZE_STACKS: i32 = 4;
}

impl Trait for DaXueQiuTrait {
    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        if skill.r#type != "ice" {
            return;
        }
        let distinct = ctx.record_ice_skill_usage(attacker_idx, &skill.id);
        if distinct < (ctx.battle_rules().param_i32(492, Self::REQUIRED_DISTINCT as i32) as usize) {
            ctx.add_log(format!(
                "    [大雪球] 使用冰系技能 {}，已记录 {}/{} 种不同冰系技能",
                skill.name, distinct, (ctx.battle_rules().param_i32(492, Self::REQUIRED_DISTINCT as i32) as usize)
            ));
            return;
        }
        // 特性重置：先清空集合（计数已消耗）
        ctx.clear_ice_skill_usage(attacker_idx);
        // 阵亡约束：防守方阵亡则跳过状态施加
        if ctx.get_current_hp(defender_idx) <= 0 {
            return;
        }
        ctx.add_status(defender_idx, StatusType::Freeze, ctx.battle_rules().param_i32(491, Self::FREEZE_STACKS));
        ctx.add_log(format!(
            "    [大雪球] 已使用 {} 种不同冰系技能，敌方获得 {} 层冻结",
            (ctx.battle_rules().param_i32(492, Self::REQUIRED_DISTINCT as i32) as usize),
            ctx.battle_rules().param_i32(491, Self::FREEZE_STACKS)
        ));
    }
}
