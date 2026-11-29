/// 技能伤害结算结果。
///
/// 对应 Dart 端的 [SkillDamageResult]，含多层级伤害值和属性克制倍率。
#[derive(Debug, Clone, Copy)]
pub struct DamageResult {
    /// 减伤前的原始伤害。
    pub raw_damage: i32,
    /// 减伤后的最终伤害。
    pub final_damage: i32,
    /// 实际扣减的 HP（已封顶到防守方当前 HP）。
    pub actual_damage: i32,
    /// 属性克制倍率。
    pub type_modifier: f64,
    /// 连击段数。
    pub hit_count: i32,
    /// 技能最终威力。
    pub final_power: i32,
}

impl DamageResult {
    pub fn new(
        raw_damage: i32,
        final_damage: i32,
        actual_damage: i32,
        type_modifier: f64,
        hit_count: i32,
        final_power: i32,
    ) -> Self {
        Self {
            raw_damage,
            final_damage,
            actual_damage,
            type_modifier,
            hit_count,
            final_power,
        }
    }
}