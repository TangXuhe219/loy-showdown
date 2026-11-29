use crate::abilities::ability_hooks::CounterAttack;
use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 坚韧铠甲：每受到1次攻击伤害，己方队伍获得1次随机奉献。
///
/// 通知+查询型特性：引擎在受到伤害时调用本钩子。
/// 实际奉献授予逻辑由引擎的 AbilityHooks 实现，因为 BattleState 暂未暴露
/// 随机奉献方法（grantRandomDevotion 在 Dart 的 BattleSide 中，Rust 中无对应方法）。
pub struct JianRenKaiJiaTrait;

impl Trait for JianRenKaiJiaTrait {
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
        // 仅在受到实际伤害时触发（damage > 0）。
        // 引擎保证：仅主技能攻击路径调用本方法（DamageSource::MainSkill），
        // 反击/星陨引爆/状态 tick 均不经过此 hook。
        if damage <= 0 {
            return None;
        }

        // 通知钩子：实际奉献授予逻辑由引擎 AbilityHooks 执行。
        // BattleState 缺乏随机奉献方法（grantRandomDevotion 在 Dart 的 BattleSide 中，
        // Rust 中无对应方法），因此本 trait 仅做伤害 > 0 过滤，
        // 引擎在 AbilityHooks 中根据特性名执行完整的奉献授予逻辑
        // （每段连击独立随机奉献 → 日志）。

        None
    }
}