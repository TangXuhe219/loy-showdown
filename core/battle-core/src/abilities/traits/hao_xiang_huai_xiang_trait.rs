use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::counter_type::CounterType;

/// 好象坏象 — 状态技能应对（攻击应对状态）1 次后，回满状态并正向进化为棋绮后
///（2026-09-25 补实，此前为「只计数不转化」的桩）。
///
/// 对齐 Dart 191_haoxiang_huaixiang_trait.dart：
/// - 条件：应对类型 = **攻击应对状态**（`CounterType::AttackVsStatus`）
///   + 未触发过（永久标记兜底）+ 有正向进化目标且未转化
/// - 效果：形态跃迁（maxHp 重算）→ 回满 HP/能量 → `FormTransform` 事件
/// - 与「腾挪/保卫」的区别仅在应对类型（二者为防御应对攻击）
pub struct HaoXiangHuaiXiangTrait;

impl HaoXiangHuaiXiangTrait {
    /// 永久触发标记 key。
    const TRIGGERED_KEY: &'static str = "好象坏象";
}

impl Trait for HaoXiangHuaiXiangTrait {
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_counter_success(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        // 1. 仅「攻击应对状态」场景
        if ctx.get_last_counter_type() != Some(CounterType::AttackVsStatus) {
            return;
        }
        // 2. 每精灵永久 1 次（标记兜底）
        if ctx.get_trait_buff_stacks(side_idx, Self::TRIGGERED_KEY) > 0 {
            return;
        }
        // 3. 需有正向进化目标且未转化
        if !ctx.can_evolve_to_evolution_form(side_idx) {
            return;
        }
        // 4. 原子转化；成功才落兜底标记
        if ctx.apply_evolution_transform(side_idx, "好象坏象") {
            ctx.add_trait_buff(side_idx, Self::TRIGGERED_KEY, 1);
        }
    }
}
