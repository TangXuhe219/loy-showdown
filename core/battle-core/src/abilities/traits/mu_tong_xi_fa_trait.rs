use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 木桶戏法 — 主动换出时给换入队友施加木桶隐藏状态。
///
/// CORR-BATTLE-012 批E-⑤ 补实（对齐 Dart `93_mutong_xifa_trait.dart`，
/// 此前为空标记——原注释称「由引擎 AbilityHooks 实现」但该逻辑从未存在）：
/// - on_switch_out：给换入队友（new_idx）写入 is_concealed + traitBuffs['木桶戏法']；
///   EffectContext 现已提供 set_pet_concealed / set_trait_buff_by_pet_idx，
///   旧注释所称的写入通道缺失已不存在。
/// - 消费：技能结算前（skill_phase_resolver 主伤害路径）攻击方若处于隐藏
///   状态则解除并清标记（对齐 Dart TraitAwareHooks.getPowerModifier :807）。
pub struct MuTongXiFaTrait;

impl Trait for MuTongXiFaTrait {
    fn on_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _old_idx: usize,
        new_idx: usize,
    ) {
        let new_name = ctx
            .get_pet_name(side_idx, new_idx)
            .unwrap_or_else(|| "换入精灵".to_string());
        ctx.set_pet_concealed(side_idx, new_idx, true);
        ctx.set_trait_buff_by_pet_idx(side_idx, new_idx, "木桶戏法", 1);
        ctx.add_log(format!("  [木桶戏法] {new_name} 获得木桶隐藏状态"));
    }
}
