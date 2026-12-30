use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 威慑：打断敌方时，获得双攻+30%，被打断的技能进入 2 回合冷却。
///
/// 实际实现效果（2026-09-02 官方调整：追加"获得双攻+30%"）：
/// - 触发时机：on_interrupt_enemy（引擎在应对成功+打断后调用）
/// - 效果 1：自己获得物攻+魔攻各 +3 层（每层 +10% ⇒ 双攻 +30%）
/// - 效果 2：被打断的敌方技能进入 2 回合冷却
/// - 冷却写入敌方精灵的 skill_cooldowns，回合末递减，归零自动移除
/// - 换人时冷却清除
pub struct WeiSheTrait;

impl WeiSheTrait {
    /// 冷却回合数。
    pub const COOLDOWN_TURNS: i32 = 2;
    /// 双攻增益层数（每层 +10% ⇒ 3 层 = +30%）。
    pub const ATK_BUFF_STACKS: i32 = 3;
}

impl Trait for WeiSheTrait {
    fn on_interrupt_enemy(&self, ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        enemy_side_idx: usize,
        enemy_skill_index: i32,
    ) {
        // 打断敌方技能时：自己获得双攻+30%（物攻/魔攻各 +3 层，通用增益通道）
        ctx.apply_buff(my_side_idx, "attack", ctx.battle_rules().param_i32(820, Self::ATK_BUFF_STACKS));
        ctx.apply_buff(my_side_idx, "magicAttack", ctx.battle_rules().param_i32(820, Self::ATK_BUFF_STACKS));
        // 被打断的敌方技能进入 2 回合冷却
        // 按技能名施加冷却（统一漏斗：累加 + 施加回合标记）
        if let Some(name) = ctx.get_skill_name_at(enemy_side_idx, enemy_skill_index) {
            ctx.add_skill_cooldown(enemy_side_idx, &name, ctx.battle_rules().param_i32(821, Self::COOLDOWN_TURNS));
        }
    }
}
