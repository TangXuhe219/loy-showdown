use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 大火球 — 自己使用 2 次**不同**的火系技能后，下次技能无需蓄力，随后特性重置。
///
/// 官方文本：「自己使用2次不同的火系技能后，下次技能无需蓄力，随后特性重置。」
/// 计数：`used_fire_skill_ids`（Set 去重，同技能重复使用不增计数）；
/// 满足后置 `pending_no_charge_next_skill`（**持久标志**，不受回合末清空影响——
/// 直接置 `next_skill_no_charge` 会被回合末 tick 清掉），引擎在下次技能执行开头
/// 转移为 `next_skill_no_charge`（对齐 Dart `_executeSkillForSide` 开头的转移）。
pub struct DaHuoQiuTrait;

impl DaHuoQiuTrait {
    /// 需要的不同火系技能数。
    pub const REQUIRED_DISTINCT: usize = 2;
}

impl Trait for DaHuoQiuTrait {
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
        if skill.r#type != "fire" {
            return;
        }
        let distinct = ctx.record_fire_skill_usage(attacker_idx, &skill.id);
        if distinct >= (ctx.battle_rules().param_i32(489, Self::REQUIRED_DISTINCT as i32) as usize) {
            ctx.clear_fire_skill_usage(attacker_idx);
            ctx.set_pending_no_charge_next_skill(attacker_idx);
            ctx.add_log(format!(
                "    [大火球] 已使用 {} 种不同火系技能，下次技能无需蓄力",
                (ctx.battle_rules().param_i32(489, Self::REQUIRED_DISTINCT as i32) as usize)
            ));
        } else {
            ctx.add_log(format!(
                "    [大火球] 使用火系技能 {}，已记录 {}/{} 种不同火系技能",
                skill.name, distinct, (ctx.battle_rules().param_i32(489, Self::REQUIRED_DISTINCT as i32) as usize)
            ));
        }
    }
}
