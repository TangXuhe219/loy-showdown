use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 石头大餐 — 能量不足时用5%最大HP代替1能量。
///
/// 实际实现效果（对齐 Dart `ShiTouDaCanTrait`）：
/// - 触发时机：技能执行阶段，引擎计算有效能耗（effective_cost）后，
///   发现 pet.energy < effective_cost 时调用本钩子
/// - 替代逻辑：每缺少 1 点能量，消耗 5% 最大 HP（shortfall × 5% × maxHp）。
///   仅扣 HP，不修改能量——引擎后续将 effective_cost 调整为当前能量
///   正常扣除（如 5 费技能、4 能量、缺口 1 → 扣 5% HP，后扣 4 能量 → 能量归 0）
/// - HP 支付致濒死：take_damage 将 fainted 置位，引擎检测到后跳过技能
///   （不释放）。费用已消耗（HP 已扣、能量已扣），不可撤销
/// - 瞬时效果，不写入 traitBuffs（与"碰瓷"/"小偷小摸"风格一致）
pub struct ShiTouDaCanTrait;

impl ShiTouDaCanTrait {
    /// 每点能量对应的最大 HP 消耗比例（对齐 Dart `hpCostPerEnergy`）。
    const HP_COST_PER_ENERGY: f64 = 0.05;
}

impl Trait for ShiTouDaCanTrait {
    fn on_energy_shortfall(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        effective_cost: i32,
        shortfall: i32,
    ) -> bool {
        let max_hp = ctx.get_max_hp(side_idx);
        let hp_cost = (max_hp as f64 * ctx.battle_rules().param_f64(214, Self::HP_COST_PER_ENERGY) * shortfall as f64).floor() as i32;
        let hp_before = ctx.get_current_hp(side_idx);
        // 仅扣 HP 替代缺口能量，不修改 energy——
        // 引擎后续将 effective_cost 调整为当前能量正常扣除
        ctx.damage_current_pet(side_idx, hp_cost);
        let hp_after = ctx.get_current_hp(side_idx);
        ctx.add_log(format!(
            "  [石头大餐] 能量不足（当前:{}, 需要:{}, 缺口:{}），消耗 {} 点生命代替能量（{}→{}/{}），技能继续执行",
            ctx.get_energy(side_idx),
            effective_cost,
            shortfall,
            hp_before - hp_after,
            hp_before,
            hp_after,
            max_hp
        ));
        true
    }
}
