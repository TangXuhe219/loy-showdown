//! 身份锚点（勿以拼音文件名猜特性名）：官方名「吉利丁片」。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::InheritedSwitchInBuff;
use crate::models::buff::{BuffKey, BuffType};
use crate::models::status_effect::StatusType;

/// 吉利丁片 — 离场后新精灵双防+20%且免疫冻结。
///
/// 对齐 Dart 315_ji_li_ding_pian_trait.dart：on_switch_out 写入完整
/// InheritedSwitchInBuff（双防各 2 层 Typed 增益 + 冻结免疫），
/// 换入时经 apply_inherited_switch_in_buff 一次性消费。
/// 此前为空桩 ⇒ 离场继承通道对该特性完全不生效（审计 P1）。
pub struct JiLiDingPianTrait;
impl Trait for JiLiDingPianTrait {
    fn on_switch_out(&self, ctx: &mut dyn EffectContext, side_idx: usize, old_idx: usize, _new_idx: usize) {
        ctx.set_inherited_switch_in_buff(
            side_idx,
            InheritedSwitchInBuff {
                heal_ratio: 0.0,
                buff_key: None,
                buff_stacks: 0,
                default_buff_entries: Some(vec![
                    (
                        BuffKey::Typed {
                            buff_type: BuffType::Defense,
                            halved: false,
                            source: Some("吉利丁片".to_string()),
                            from_trait: true,
                        },
                        ctx.battle_rules().param_i32(631, 2),
                    ),
                    (
                        BuffKey::Typed {
                            buff_type: BuffType::MagicDefense,
                            halved: false,
                            source: Some("吉利丁片".to_string()),
                            from_trait: true,
                        },
                        ctx.battle_rules().param_i32(632, 2),
                    ),
                ]),
                immune_statuses: [StatusType::Freeze].into_iter().collect(),
                energy_recovery: 0,
            },
        );
        let old_name = ctx.get_pet_name(side_idx, old_idx).unwrap_or_default();
        ctx.add_log(format!(
            "  [吉利丁片] {old_name} 离场，新入场精灵获得物防 +{}%、魔防 +{}% 且免疫冻结",
            ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(631, 2)),
            ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(632, 2))
        ));
    }
}
