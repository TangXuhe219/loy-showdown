use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;

/// 溶解扩散 — 官方文本（CORR-BATTLE-003 语义真源）：
/// 「每携带 1 个毒系技能进入战斗，**水系技能**使敌方获得 1 层中毒。」
///
/// 当前实际实现效果：
/// - 入场（首发/换人/首领化入场均触发 on_switch_in）：只**统计并记录**携带的毒系
///   技能数 N 到 trait_buffs（`add_trait_buff` 为 HashMap insert = 覆写语义，重复
///   入场不叠加）；**入场不施加中毒**。
/// - 水系技能命中结算后（on_after_skill_damage，防守方未阵亡）：读取记录的 N，
///   给防守方施加 N 层中毒。
///
/// 2026-10-14 修复（用户实机报「甩水没挂毒」）：旧实现两处与官方文本相悖——
/// ①入场立即给敌方挂毒（文本限定水系技能才触发）；②水系命中时读的
/// `get_trait_buff_stacks` 从未被写入（恒 0）→ 水系技能永不挂毒。
pub struct RongJieKuoSanTrait;

impl RongJieKuoSanTrait {
    /// 特性在 traitBuffs 中的 key。
    pub const BUFF_KEY: &'static str = "溶解扩散";
    /// 每个毒系技能对应的中毒层数（溶解腐蚀=2 与本特性=1 的唯一差异）。
    pub const POISON_STACKS_PER_SKILL: i32 = 1;
}

impl RongJieKuoSanTrait {
    /// 水系命中时施加的中毒层数（溶解腐蚀复用：N×2）。
    fn stored_poison_layers(ctx: &dyn EffectContext, attacker_idx: usize) -> i32 {
        let skills = ctx.get_trait_buff_stacks(attacker_idx, Self::BUFF_KEY);
        if skills <= 0 { return 0; }
        skills * ctx.battle_rules().param_i32(791, Self::POISON_STACKS_PER_SKILL)
    }
}

impl Trait for RongJieKuoSanTrait {
    fn on_switch_in(&self, ctx: &mut dyn EffectContext, side_idx: usize, pet_idx: usize, _entry_type: EntryType) {
        // 官方文本：入场只统计「携带的毒系技能数」，不施加任何效果
        let poison_count = ctx.count_skills_of_type(side_idx, pet_idx, "poison");
        if poison_count > 0 {
            ctx.add_trait_buff(side_idx, Self::BUFF_KEY, poison_count);
        }
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        defender_defeated: bool,
        _actual_damage: i32,
    ) {
        // 仅水系技能触发（官方文本）
        if skill.r#type != "water" { return; }
        // 防守方阵亡时不施加中毒
        if defender_defeated { return; }
        let layers = Self::stored_poison_layers(ctx, attacker_idx);
        if layers <= 0 { return; }
        ctx.add_status(defender_idx, StatusType::Poison, layers);
    }
}
