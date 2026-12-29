use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 盛宴 — 能量不足时消耗5%HP代替1能量，HP<50%时吸血100%。
///
/// 实际实现效果（对齐 Dart `ShengYanTrait`，仅本文件范围）：
/// - on_energy_shortfall：能量不足以支付技能时，消耗 shortfall × 5% maxHp
///   代替缺口能量（hp_cost <= 0 时不处理返回 false）；仅扣 HP 不修改能量，
///   引擎随后将 effective_cost 调整为当前能量正常扣除
/// - HP 支付致濒死：take_damage 将 fainted 置位，引擎检测到后跳过技能
/// - 吸血 100%（HP < 50% 时 on_after_skill_damage）未在 Rust 端接入，见 TODO
pub struct ShengYanTrait;

impl ShengYanTrait {
    /// 每点能量对应的最大 HP 消耗比例（对齐 Dart `hpCostPerEnergy`）。
    const HP_COST_PER_ENERGY: f64 = 0.05;
}

impl Trait for ShengYanTrait {
    fn on_energy_shortfall(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _effective_cost: i32,
        shortfall: i32,
    ) -> bool {
        let max_hp = ctx.get_max_hp(side_idx);
        let hp_cost = (max_hp as f64 * ctx.battle_rules().param_f64(212, Self::HP_COST_PER_ENERGY) * shortfall as f64).floor() as i32;
        if hp_cost <= 0 {
            return false;
        }
        // 仅扣 HP 替代缺口能量，不修改 energy——
        // 引擎后续将 effective_cost 调整为当前能量正常扣除
        ctx.damage_current_pet(side_idx, hp_cost);
        ctx.add_log(format!(
            "  [盛宴] 能量不足，消耗 {} 点生命代替 {} 点能量（HP:{}）",
            hp_cost,
            shortfall,
            ctx.get_current_hp(side_idx)
        ));
        true
    }
}
