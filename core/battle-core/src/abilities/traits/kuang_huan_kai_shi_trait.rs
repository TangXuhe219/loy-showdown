//! 身份锚点（勿以拼音文件名猜特性名）：官方名「狂欢开始」，种子库 trait_uid=907b7825d170477d。
use crate::abilities::r#trait::{EntryType, Trait};
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::engine::effect_context::EffectContext;
/// 狂欢开始：首次有效入场取出至多三只随机精灵，被克制时倍率再乘 1.25。
pub struct KuangHuanKaiShiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub KuangHuanKaiShiTrait);
impl Trait for KuangHuanKaiShiTrait {
    crate::balance::bind_handler!();
    /// 从快照提供的池中取用，生成时绑定来源槽位。阵亡换入跳过，返场不重抽。
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        pet_idx: usize,
        entry_type: EntryType,
    ) {
        if entry_type == EntryType::Faint {
            return;
        }
        if ctx.is_random_pets_generated(side_idx, pet_idx) {
            return;
        }
        // 生成端（DBT-ENGINE-008 N 段）：随机精灵池由快照注入（`random_pet_pool`），
        // Web 从图鉴构建（最高阶非首领形态、排除传说家族）。
        // 池空 → 安全降级（仅克制伤害+25%），对齐参考端 generator==null 分支。
        let spawned = ctx.take_carnival_random_pets(side_idx, pet_idx, (ctx.battle_rules().param_i32(476, 3) as usize));
        if spawned > 0 {
            ctx.add_log(format!("    [狂欢开始] 变化出 {} 只随机精灵", spawned));
        }
        ctx.mark_random_pets_generated(side_idx, pet_idx);
    }
    fn get_type_modifier_override(&self, _state: &BattleState, _attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, original_modifier: f64) -> Option<f64> {
        if original_modifier > 1.0 { Some(original_modifier * self.bound_rules().param_f64(131, 1.25)) } else { None }
    }
}
