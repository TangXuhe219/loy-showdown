use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::counter_type::CounterType;

/// 保卫 — 防御技能应对（防御应对攻击）2 次后，回满状态并正向进化为棋绮后
///（2026-09-25 补实，此前为「只计数不转化」的桩）。
///
/// 对齐 Dart 190_baowei_trait.dart：
/// - 每次「防御应对攻击」应对成功：计数 key [`BaoWeiTrait::COUNTER_KEY`] +1
/// - 第 1 次（未达阈值）：仅日志
/// - 第 2 次（达阈值）：形态跃迁（maxHp 重算）+ 回满 HP/能量 + `FormTransform` 事件
/// - 转化后特性切换为目标形态特性，引擎不再查询本特性 ⇒ 计数自然停止
/// - 已转化 / 无目标形态时不计数（对齐 Dart 前置判定顺序）
pub struct BaoWeiTrait;

impl BaoWeiTrait {
    /// 应对计数 key。
    const COUNTER_KEY: &'static str = "保卫";
    /// 转化阈值（Dart `_triggerThreshold`）。
    const TRIGGER_THRESHOLD: i32 = 2;
}

impl Trait for BaoWeiTrait {
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_counter_success(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        // 1. 仅「防御应对攻击」场景计数
        if ctx.get_last_counter_type() != Some(CounterType::DefenseVsAttack) {
            return;
        }
        // 2. 已转化 / 无目标形态 → 不计数（对齐 Dart 前置判定）
        if !ctx.can_evolve_to_evolution_form(side_idx) {
            return;
        }
        // 3. 累计计数
        let count = ctx.get_trait_buff_stacks(side_idx, Self::COUNTER_KEY) + 1;
        ctx.add_trait_buff(side_idx, Self::COUNTER_KEY, count);
        // 4. 未达阈值：仅日志
        if count < ctx.battle_rules().param_i32(470, Self::TRIGGER_THRESHOLD) {
            let name = ctx.get_current_pet_name(side_idx).unwrap_or_default();
            ctx.add_log(format!(
                "  [保卫] {name} 防御应对成功（{count}/{threshold}）",
                threshold = ctx.battle_rules().param_i32(470, Self::TRIGGER_THRESHOLD)
            ));
            return;
        }
        // 5. 达阈值：原子转化（形态跃迁 + 回满 + 事件）
        ctx.apply_evolution_transform(side_idx, "保卫");
    }
}
