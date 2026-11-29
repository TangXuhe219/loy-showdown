//! 身份锚点（勿以拼音文件名猜特性名）：官方名「狂欢开始」，种子库 trait_uid=907b7825d170477d。
use crate::abilities::r#trait::{EntryType, Trait};
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::engine::effect_context::EffectContext;
/// 狂欢开??入场时生?只随机精灵，克制伤害+25%?
pub struct KuangHuanKaiShiTrait;
impl Trait for KuangHuanKaiShiTrait {
    /// 入场触发（对齐参考端 `KuangHuanKaiShiTrait.onSwitchIn`）：
    /// - 阵亡换入不触发（项目硬规则：阵亡换入是被动事件）；
    /// - 幂等：`random_pets_generated` 已置位则跳过（换下再换上不重复生成）；
    /// - 随机精灵生成需要注入生成器（Dart `state.randomPetGenerator` 回调）——
    ///   Rust 引擎无注入通道且随机池未定义 → **安全降级**：仅生效
    ///   「受到的克制伤害+25%」（`get_type_modifier_override`，已实现），
    ///   置幂等标记并记录日志。生成器注入后在此处补 3 只随机精灵入队 +
    ///   `is_random_pet`/`random_pet_source_idx` 标记。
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
        let spawned = ctx.take_carnival_random_pets(side_idx, pet_idx, 3);
        if spawned > 0 {
            ctx.add_log(format!("    [狂欢开始] 变化出 {} 只随机精灵", spawned));
        }
        ctx.mark_random_pets_generated(side_idx, pet_idx);
    }
    fn get_type_modifier_override(&self, _state: &BattleState, _attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, original_modifier: f64) -> Option<f64> {
        if original_modifier > 1.0 { Some(original_modifier * 1.25) } else { None }
    }
}
