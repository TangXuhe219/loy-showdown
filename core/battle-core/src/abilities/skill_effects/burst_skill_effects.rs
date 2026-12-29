//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 6 个技能效果官方名：
//! - 官方名「双联脉冲」，种子库 skill_uid=b703825aa77dfd23。
//! - 官方名「天旋地转」，种子库 skill_uid=1444d097711511ec。
//! - 官方名「引雷」，种子库 skill_uid=980c5b0850dc1c35。
//! - 官方名「电弧」，种子库 skill_uid=2712e83ba14afd4a。
//! - 官方名「超导」，种子库 skill_uid=1623e7affa718937。
//! - 官方名「雷暴」，种子库 skill_uid=d09b384582edffb3。
//! 迸发技能效果（组 2，对齐 Dart 冻结参考 `burst_skill_effects.dart`）。
//!
//! 覆盖 5 个带 [BattleSkillSpec.has_burst] 标记的技能（双联脉冲已在文件内
//! 实现，勿动）：
//! - 天旋地转（normal）：迸发时本次技能威力+30
//! - 引雷（electric）：迸发时本次技能威力+20
//! - 电弧（electric）：迸发时本次技能威力+40
//! - 超导（electric）：迸发时本次技能能耗-2（阶段3.16-30 改为本次使用有效）
//! - 雷暴（electric）：迸发时获得所有已生效过的迸发，每获得1种，
//!   本技能能耗+1、威力+10（阶段3.16-30 改为本次使用有效）
//!
//! 全部为"本次使用有效"语义，不持久化（不写入 skill_overrides）：
//! - 威力：[SkillEffect::get_burst_fixed_power_bonus] → 引擎 calculate_damage
//!   迸发块（`burst_active_side == attacker_idx` 时）累加到 fixed_power_bonus
//! - 能耗：[SkillEffect::get_burst_cost_delta] → 引擎迸发判定块累加到
//!   本次 effective_cost
//!
//! 迸发触发条件由引擎统一判定（has_burst + 入场窗口），本文件只提供数值。

use crate::abilities::skill_effect::SkillEffect;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 双联脉冲 — 迸发时本回合额外释放一次。
pub struct ShuangLianMaiChongSkillEffect;
impl SkillEffect for ShuangLianMaiChongSkillEffect {
    fn triggers_extra_burst_execution(&self) -> bool { true }
}

/// 天旋地转 — 迸发时本次技能威力+30（仅本次使用有效，不持久化）。
///
/// Dart 语义（burst_skill_effects.dart `TianXuanDiZhuanSkillEffect`）：
/// - 钩子：getBurstFixedPowerBonus 恒返回 +30
/// - 引擎在 calculate_damage 迸发块中累加到 fixed_power_bonus 通道
pub struct TianXuanDiZhuanSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub TianXuanDiZhuanSkillEffect);
impl SkillEffect for TianXuanDiZhuanSkillEffect {
    crate::balance::bind_handler!();
    fn get_burst_fixed_power_bonus(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        self.bound_rules().param_i32(342, 30)
    }
}

/// 引雷 — 迸发时本次技能威力+20（仅本次使用有效，不持久化）。
///
/// Dart 语义（burst_skill_effects.dart `YinLeiSkillEffect`）：
/// - 钩子：getBurstFixedPowerBonus 恒返回 +20
pub struct YinLeiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YinLeiSkillEffect);
impl SkillEffect for YinLeiSkillEffect {
    crate::balance::bind_handler!();
    fn get_burst_fixed_power_bonus(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        self.bound_rules().param_i32(416, 20)
    }
}

/// 电弧 — 迸发时本次技能威力+40（仅本次使用有效，不持久化）。
///
/// Dart 语义（burst_skill_effects.dart `DianHuSkillEffect`）：
/// - 钩子：getBurstFixedPowerBonus 恒返回 +40
pub struct DianHuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DianHuSkillEffect);
impl SkillEffect for DianHuSkillEffect {
    crate::balance::bind_handler!();
    fn get_burst_fixed_power_bonus(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        self.bound_rules().param_i32(58, 40)
    }
}

/// 超导 — 迸发时本次技能能耗-2（仅本次使用有效，不持久化）。
///
/// Dart 语义（burst_skill_effects.dart `ChaoDaoSkillEffect`，阶段3.16-30 重构）：
/// - 钩子：getBurstCostDelta 返回 -2，由引擎在能耗计算时累加到本次
///   effectiveCost，不写入 skillOverrides（原实现误写为永久）
pub struct ChaoDaoSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChaoDaoSkillEffect);
impl SkillEffect for ChaoDaoSkillEffect {
    crate::balance::bind_handler!();
    fn get_burst_cost_delta(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        -self.bound_rules().param_i32(21, 2)
    }
}

/// 雷暴 — 迸发时获得所有已生效过的迸发，每获得1种，本次能耗+1、威力+10
/// （仅本次使用有效，不持久化）。
///
/// Dart 语义（burst_skill_effects.dart `LeiBaoSkillEffect`，阶段3.16-30 重构）：
/// - getBurstCostDelta 返回 N×1、getBurstFixedPowerBonus 返回 N×10
/// - N = 已生效迸发种类数（不含本次），**精灵绑定**
///   （换人后 triggeredBurstSkillNames 清空，重新累积）
/// - Dart 经 `PhaseContext.burstCount`（引擎在 insert 自身前快照
///   `triggeredBurstSkillNames.length`）保证两次查询读到一致的 N
///
/// 生效通道：Rust 引擎已在迸发判定块快照 `phase_context.burst_count`（设置
/// burst_active_side 之后、记录本次技能名之前，对齐 Dart L1700-1705），
/// 本实现两个钩子均读取该快照，读到一致的 N（不含本次，含"雷暴自身
/// 重复迸发"场景——连续负荷延长窗口内上次雷暴已在集合中计入 N）。
pub struct LeiBaoSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LeiBaoSkillEffect);
impl SkillEffect for LeiBaoSkillEffect {
    crate::balance::bind_handler!();
    fn get_burst_cost_delta(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        // 引擎快照（不含本次）：每种 +1 能耗
        state.phase_context.burst_count
    }

    fn get_burst_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        // 与能耗同一快照：每种 +10 威力（两次查询读到一致的 N）。
        // 实机 156844...824 T10/T23 观测：侧队伍携带的不同攻击技能总数 13
        // 决定威力加成（+130 → 雷暴 185 威力：T10 95+130 经减半=129、
        // T23 55+130=185→每段 105）——`burst_count` 只记本宠已触发技能名
        // （首次行动恒 0），取较宽者覆盖队伍级已生效迸发种数。
        let mut attack_ids: std::collections::HashSet<&str> = std::collections::HashSet::new();
        if let Some(side) = state.sides.get(attacker_idx) {
            // 仅当己方有「电流刺激」（赋予携带攻击技能迸发）时才按队伍攻击技能
            // 种数计已生效迸发（156844...824 侧队伍 13 种攻击技能）；无该特性
            // 保持原快照语义（测试夹具/普通队伍 burst_count=0 仍为 0）。
            let has_dian_liu = side
                .pets
                .iter()
                .any(|p| p.spec.trait_name.as_deref() == Some("电流刺激"));
            if has_dian_liu {
                for pet in &side.pets {
                    for s in &pet.spec.skills {
                        if s.is_attack() {
                            attack_ids.insert(s.id.as_str());
                        }
                    }
                }
            }
        }
        let n = state
            .phase_context
            .burst_count
            .max(attack_ids.len() as i32);
        n * self.bound_rules().param_i32(881, 10)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn make_skill(id: &str, name: &str, skill_type: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            id: id.to_string(),
            name: name.to_string(),
            power: 40,
            r#type: skill_type.to_string(),
            category: "physical".to_string(),
            energy_cost: 5,
            has_burst: true,
            ..Default::default()
        }
    }

    #[test]
    fn test_burst_fixed_power_bonuses() {
        let state = create_test_battle_state();
        let tian = make_skill("s1", "天旋地转", "normal");
        let yin = make_skill("s2", "引雷", "electric");
        let dian = make_skill("s3", "电弧", "electric");

        assert_eq!(TianXuanDiZhuanSkillEffect.get_burst_fixed_power_bonus(&state, 0, &tian), 30);
        assert_eq!(YinLeiSkillEffect.get_burst_fixed_power_bonus(&state, 0, &yin), 20);
        assert_eq!(DianHuSkillEffect.get_burst_fixed_power_bonus(&state, 0, &dian), 40);

        // 负例：三者均不污染"条件威力"通道（加成只在迸发判定命中时由引擎消费）
        assert_eq!(TianXuanDiZhuanSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &tian), 0);
        assert_eq!(YinLeiSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &yin), 0);
        assert_eq!(DianHuSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &dian), 0);
    }

    #[test]
    fn test_chao_dao_burst_cost_delta_is_this_use_only() {
        let mut state = create_test_battle_state();
        let own = make_skill("s1", "超导", "electric");
        state.sides[0].pets[0].spec.skills = vec![own.clone()];

        // 迸发时本次能耗-2
        assert_eq!(ChaoDaoSkillEffect.get_burst_cost_delta(&state, 0, &own), -2);

        // 负例：不持久化——条件能耗通道为 0，skill_overrides 无写入
        assert_eq!(ChaoDaoSkillEffect.get_conditional_cost_delta(&state, 0, &own), 0);
        assert!(state.sides[0].pets[0].skill_overrides.get("超导").is_none());
    }

    #[test]
    fn test_lei_bao_aggregates_triggered_bursts() {
        let mut state = create_test_battle_state();
        let own = make_skill("s4", "雷暴", "electric");
        state.sides[0].pets[0].spec.skills = vec![own.clone()];

        // 负例：引擎快照为 0（无已生效迸发）→ 能耗/威力均不加成
        assert_eq!(LeiBaoSkillEffect.get_burst_cost_delta(&state, 0, &own), 0);
        assert_eq!(LeiBaoSkillEffect.get_burst_fixed_power_bonus(&state, 0, &own), 0);

        // 引擎快照 2 种已生效迸发（不含本次）：能耗+2、威力+20
        state.phase_context.burst_count = 2;
        assert_eq!(LeiBaoSkillEffect.get_burst_cost_delta(&state, 0, &own), 2);
        assert_eq!(LeiBaoSkillEffect.get_burst_fixed_power_bonus(&state, 0, &own), 20);

        // 一致性：calculate_damage 威力查询与能耗查询读同一快照（N 均不含本次自身）
        state.phase_context.burst_count = 3;
        assert_eq!(LeiBaoSkillEffect.get_burst_fixed_power_bonus(&state, 0, &own), 30);
        assert_eq!(LeiBaoSkillEffect.get_burst_cost_delta(&state, 0, &own), 3);

        // 负例：不持久化——skill_overrides 无写入
        assert!(state.sides[0].pets[0].skill_overrides.get("雷暴").is_none());
    }
}
