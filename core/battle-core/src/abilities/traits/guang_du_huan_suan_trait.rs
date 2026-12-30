use crate::abilities::r#trait::{SkillChoiceGrant, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::skill_choice::SkillChoice;

/// 光度换算 — 携带的火系技能获得选择（A 类授予选择特性）。
///
/// 官方文本：「携带的火系技能获得选择：使用后失去15%生命，光系技能威力永久+30。」
/// （数值真源 = 种子库文本 +30；参考端实现为 +20 属旧口径，按 L1-018 取官方文本。）
///
/// - **明分支**：火系技能原本效果（特性不附加）
/// - **暗分支**：火系技能原本效果 + 使用后失去 15% 最大生命 + 光系技能威力永久 +30
///   （写入 `trait_buffs['光度换算_light_power']`，累积、换人保留、不可驱散）
/// - 光系技能（skill.type == 'light'）威力按累积值走 `get_fixed_power_modifier` 固定值通道
pub struct GuangDuHuanSuanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub GuangDuHuanSuanTrait);

impl GuangDuHuanSuanTrait {
    /// trait_buffs 累积键。
    pub const LIGHT_POWER_KEY: &'static str = "光度换算_light_power";
    /// 每次暗分支光系威力增量。
    pub const LIGHT_POWER_PER_DARK: i32 = 30;
    /// 暗分支生命损失比例（15% 最大生命）。
    pub const DARK_HP_LOSS_RATIO: f64 = 0.15;
}

impl Trait for GuangDuHuanSuanTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    /// 为**火系**技能授予选择（攻击/防御/状态三类均附加）。
    fn get_granted_skill_choice(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<SkillChoiceGrant> {
        if skill.r#type != "fire" {
            return None;
        }
        Some(SkillChoiceGrant {
            light_description: "火系技能原本效果".to_string(),
            dark_description: format!("使用后失去{}%生命，光系技能威力永久+{}",
                (self.bound_rules().param_f64(151, Self::DARK_HP_LOSS_RATIO) * 100.0).round(),
                self.bound_rules().param_i32(526, Self::LIGHT_POWER_PER_DARK)),
            replaces_original_status_effect: false,
            dark_cost_delta: 0,
        })
    }

    /// 状态/防御型火系技能的暗分支附加效果。
    fn apply_granted_choice_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        if choice != SkillChoice::Dark {
            return;
        }
        Self::apply_dark_effect(ctx, side_idx);
    }

    /// 攻击型火系技能的暗分支附加效果（伤害照常结算，此处只附加副作用）。
    fn apply_granted_choice_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &crate::models::damage_result::DamageResult,
        choice: SkillChoice,
    ) {
        if choice != SkillChoice::Dark {
            return;
        }
        Self::apply_dark_effect(ctx, side_idx);
    }

    /// 光系技能威力固定加成（累积值）。
    fn get_fixed_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        if skill.r#type != "light" {
            return 0;
        }
        state.sides[side_idx]
            .current_pet()
            .trait_buffs
            .get(Self::LIGHT_POWER_KEY)
            .copied()
            .unwrap_or(0)
    }
}

impl GuangDuHuanSuanTrait {
    /// 暗分支复合效果：失去 15% 最大生命（可致死，由引擎统一阵亡检查）+
    /// 光系威力永久 +30（累积）。
    fn apply_dark_effect(ctx: &mut dyn EffectContext, side_idx: usize) {
        let loss = ((ctx.get_max_hp(side_idx) as f64) * ctx.battle_rules().param_f64(151, Self::DARK_HP_LOSS_RATIO)).floor() as i32;
        // damage_current_pet 无返回值：按「HP 允许扣多少就扣多少」口径
        // 记录实际损失 = min(loss, 当前 HP)（对齐 takeDamage 截断语义）。
        let hp_before = ctx.get_current_hp(side_idx);
        ctx.damage_current_pet(side_idx, loss);
        let actual = loss.min(hp_before);
        let current = ctx.get_trait_buff_stacks(side_idx, Self::LIGHT_POWER_KEY);
        let new_total = current + ctx.battle_rules().param_i32(526, Self::LIGHT_POWER_PER_DARK);
        ctx.add_trait_buff(side_idx, Self::LIGHT_POWER_KEY, new_total);
        ctx.add_log(format!("    [光度换算] 暗分支：失去{} HP（{v0}%最大生命），光系技能威力永久+{}（累计+{}）",
            actual,
            ctx.battle_rules().param_i32(526, Self::LIGHT_POWER_PER_DARK),
            new_total,
                v0 = ((ctx.battle_rules().param_f64(151, Self::DARK_HP_LOSS_RATIO)) * 100.0).round() as i64));
    }
}
