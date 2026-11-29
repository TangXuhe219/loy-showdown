use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::counter_type::CounterType;

/// 腾挪 — 应对攻击技能（防御应对攻击）1 次后，回满状态并正向进化为棋绮后
///（**非首领形态**；2026-09-25 补实，此前为「只计数不转化」的桩）。
///
/// 对齐 Dart 188_tengnuo_trait.dart：
/// - 触发钩子 [`Trait::on_counter_success`]（出战精灵自身视角，引擎在技能阶段
///   双方技能结算完毕后派发）
/// - 条件：应对类型 = 防御应对攻击 + 未触发过（永久标记兜底）+ 有正向进化目标且未转化
/// - 效果：形态跃迁（maxHp 按目标形态种族值重算）→ 回满 HP/能量 →
///   `FormTransform` 事件（UI 形态转化动画）
/// - **不触发** `on_leader_transform`（用户确认：正向进化 ≠ 首领化）
///
/// 转化后特性由「腾挪」切换为目标形态特性（如「渗透」），引擎不再查询本特性；
/// 永久标记（[`Trait::is_permanent`]）作为 `evolution_form` 缺失等边界场景的兜底。
///
/// 持有者：棋棋（黑子/白子）Ⅰ 阶形态；进化目标：棋绮后（非首领），特性「渗透」。
pub struct TengNuoTrait;

impl TengNuoTrait {
    /// 永久触发标记 key（换人保留，防重复触发兜底）。
    const TRIGGERED_KEY: &'static str = "腾挪";
}

impl Trait for TengNuoTrait {
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_counter_success(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        // 1. 仅「防御应对攻击」场景
        if ctx.get_last_counter_type() != Some(CounterType::DefenseVsAttack) {
            return;
        }
        // 2. 每精灵永久 1 次（标记兜底）
        if ctx.get_trait_buff_stacks(side_idx, Self::TRIGGERED_KEY) > 0 {
            return;
        }
        // 3. 需有正向进化目标且未转化（对齐 Dart 前置判定顺序）
        if !ctx.can_evolve_to_evolution_form(side_idx) {
            return;
        }
        // 4. 原子转化（形态跃迁 + 回满 + FormTransform 事件）；成功才落兜底标记
        if ctx.apply_evolution_transform(side_idx, "腾挪") {
            ctx.add_trait_buff(side_idx, Self::TRIGGERED_KEY, 1);
        }
    }
}
