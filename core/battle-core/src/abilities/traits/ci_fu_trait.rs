use crate::abilities::ability_hooks::CounterAttack;
use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 刺肤 — 每受到 1 次攻击（含每段连击），对攻击方造成 50 威力无属性物理伤害。
///
/// 无状态、无字段结构体。反击配置固定（power=50 / 无属性 / physical），
/// 不依赖 traitBuffs 层数存储；反击**伤害**不固定，由引擎走完整公式计算。
///
/// ⚠️ "50" 是**威力**（basePower）而非固定伤害值：
/// 反击是一次 50 威力、**无属性**、物理类别的攻击，最终伤害走完整伤害公式。
pub struct CiFuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub CiFuTrait);

impl CiFuTrait {
    /// 反击威力（固定为 50，作为 basePower 参与伤害公式）。
        const COUNTER_POWER: i32 = 50;

    /// 反击属性：无属性（'none'）。
        const COUNTER_TYPE: &'static str = "none";
}

impl Trait for CiFuTrait {
    crate::balance::bind_handler!();
    fn on_after_damage_taken(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        damage: i32,
        _type_modifier: f64,
        _hit_count: i32,
    ) -> Option<CounterAttack> {
        // 仅在受到实际伤害时触发（damage > 0）
        if damage <= 0 {
            return None;
        }

        // 返回固定反击配置（无属性/物理/50 威力），引擎按此计算反击伤害并应用到攻击方。
        // repeatPerHit=true：引擎循环 hitCount 次，每次独立计算并应用一次反击。
        Some(CounterAttack {
            power: self.bound_rules().param_i32(484, Self::COUNTER_POWER),
            r#type: Self::COUNTER_TYPE.to_string(),
            category: "physical".to_string(),
            repeat_per_hit: true,
        })
    }
}
