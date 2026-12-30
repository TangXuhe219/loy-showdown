//! 身份锚点（勿以拼音文件名猜特性名）：官方名「美拉德反应」，种子库 trait_uid=c5b765c4fb8365be。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::InheritedSwitchInBuff;
use crate::models::buff::{BuffKey, BuffType};
use crate::models::status_effect::StatusType;

/// 美拉德反应 — 离场后新精灵双攻+20%且免疫灼烧。
///
/// 对齐 Dart 316_mei_la_de_fan_ying_trait.dart：on_switch_out 写入完整
/// InheritedSwitchInBuff（双攻各 2 层 Typed 增益 + 灼烧免疫），
/// 换入时经 apply_inherited_switch_in_buff 一次性消费。
/// 此前为空桩 ⇒ 离场继承通道对该特性完全不生效（审计 P1）。
pub struct MeiLaDeFanYingTrait;
impl Trait for MeiLaDeFanYingTrait {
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
                            buff_type: BuffType::Attack,
                            halved: false,
                            source: Some("美拉德反应".to_string()),
                            from_trait: true,
                        },
                        ctx.battle_rules().param_i32(655, 2),
                    ),
                    (
                        BuffKey::Typed {
                            buff_type: BuffType::MagicAttack,
                            halved: false,
                            source: Some("美拉德反应".to_string()),
                            from_trait: true,
                        },
                        ctx.battle_rules().param_i32(656, 2),
                    ),
                ]),
                immune_statuses: [StatusType::Burn].into_iter().collect(),
                energy_recovery: 0,
            },
        );
        let old_name = ctx.get_pet_name(side_idx, old_idx).unwrap_or_default();
        ctx.add_log(format!(
            "  [美拉德反应] {old_name} 离场，新入场精灵获得物攻 +{}%、魔攻 +{}% 且免疫灼烧",
            ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(655, 2)),
            ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(656, 2))
        ));
    }
}
