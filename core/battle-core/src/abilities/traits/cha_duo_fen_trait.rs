//! 身份锚点（勿以拼音文件名猜特性名）：官方名「茶多酚」，种子库 trait_uid=3c06a9ae7ad8f582。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::InheritedSwitchInBuff;
use crate::models::status_effect::StatusType;

/// 茶多酚 — 离场后新精灵回复20%生命且免疫寄生。
///
/// 对齐 Dart 313_cha_duo_fen_trait.dart：on_switch_out 写入完整
/// InheritedSwitchInBuff（heal_ratio 0.2 + 寄生免疫），
/// 换入时经 apply_inherited_switch_in_buff 一次性消费。
/// 此前为空桩 ⇒ 离场继承通道对该特性完全不生效（审计 P1）。
pub struct ChaDuoFenTrait;
impl Trait for ChaDuoFenTrait {
    fn on_switch_out(&self, ctx: &mut dyn EffectContext, side_idx: usize, old_idx: usize, _new_idx: usize) {
        ctx.set_inherited_switch_in_buff(
            side_idx,
            InheritedSwitchInBuff {
                heal_ratio: ctx.battle_rules().param_f64(14, 0.2),
                buff_key: None,
                buff_stacks: 0,
                default_buff_entries: None,
                immune_statuses: [StatusType::Parasite].into_iter().collect(),
                energy_recovery: 0,
            },
        );
        let old_name = ctx.get_pet_name(side_idx, old_idx).unwrap_or_default();
        ctx.add_log(format!("  [茶多酚] {old_name} 离场，新入场精灵将回复 {v0}% 生命且免疫寄生",
                v0 = ((ctx.battle_rules().param_f64(14, 0.2)) * 100.0).round() as i64));
    }
}
