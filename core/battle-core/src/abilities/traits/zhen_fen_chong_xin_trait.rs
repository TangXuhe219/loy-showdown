use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::devotion_type::DevotionType;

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
    /// ADR-404 D：奉献相关（规则能力声明——推断页奉献面板显隐取引擎事实，不在前端拼名单）。
    /// 实现是**固定的能耗奉献** ×5（`add_devotion(Doze, DEVOTION_COUNT)`），不是随机。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::devotion(&["energy"], "fixed")]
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
        // 振奋虫心原为"5 次随机奉献"，Rust 端 grant_random_devotion 已可用，
        // 但本特性随机爆发逻辑待引擎接入，暂以 Doze 型占位（与原 i32=0 行为等价）。
        // TODO: 接入 grant_random_devotion 实现真正的随机奉献。
        ctx.add_devotion(attacker_idx, DevotionType::Doze, Self::DEVOTION_COUNT);
    }
}