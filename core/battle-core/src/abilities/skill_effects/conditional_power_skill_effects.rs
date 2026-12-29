//! 合集/机制文件：承载多个技能效果注册；官方名以 skill_effect_registry.rs 与 tools/audit_engine_wiring.py F 反查表为准，勿从文件名/结构体名猜技能名。
//! 条件威力技能效果（阶段 3.9 · 本次使用型，9 个）。
//!
//! 对齐 Dart 冻结基准：`packages/battle_core/lib/src/abilities/skill_effects/
//! conditional_power_skill_effects.dart` 中"本次使用型"9 个（通过 getConditional*
//! 方法在伤害计算时查询；同文件另有 3 个"永久型"走被动钩子 + skillOverrides
//! powerDelta 通道，不在本批次）。
//!
//! 通道映射（对齐 Dart 伤害链路）：
//! - 本次固定加成 `getConditionalFixedPowerBonus` → traitFixedPowerDelta 通道
//! - 本次百分比修正 `getConditionalPowerPercentDelta` → powerPercentDelta 通道
//! - 本次无视抵抗 `conditionalIgnoresResistance` → typeModifier 下限提升至 1.0
//!
//! 引擎消费点：`skill_phase_resolver.rs` 的 `calculate_damage`
//! （固定威力加成 → 百分比修正 → 动态系别 → 无视抵抗，同一技能实例同一调用链）。

use crate::abilities::skill_effect::SkillEffect;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::buff::BuffPolarity;

/// 破罐破摔 — 自己有减益时，本次技能威力 +60。
///
/// Dart 基准：`PoGuanPoShuaiSkillEffect.getConditionalFixedPowerBonus`
/// （conditional_power_skill_effects.dart）。
/// 行为要点：
/// - 遍历自己 [PetBattleState::buffs]，存在任一 `polarity == negative` 条目即触发
/// - 与"急中生智"（`countAllDebuffStacks() > 0`，含层数与非零判定）不同，
///   Dart 破罐破摔只检查极性标签：不含 `stacks != 0` 判定，也不含
///   permanent_debuffs / status_effects（异常状态不算减益）——按 Dart 逐行为对齐
pub struct PoGuanPoShuaiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub PoGuanPoShuaiSkillEffect);
impl SkillEffect for PoGuanPoShuaiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        // 自己 buffs 中存在任一减益条目（仅极性判定，对齐 Dart）
        let pet = &state.sides[attacker_idx].current_pet();
        let has_debuff = pet.debuff_layers() > 0;
        if has_debuff {
            self.bound_rules().param_i32(227, 60)
        } else {
            0
        }
    }
}
/// 筛管奔流 — 自己生命 > 80% 时，本次技能威力 +75。
///
/// Dart 基准：`ShaiGuanBenLiuSkillEffect.getConditionalFixedPowerBonus`。
/// 行为要点：`currentHp > maxHp × 0.8`（严格大于，80% 整点不触发），
/// 双方字段经 f64 比较对齐 Dart 的 int > double 提升语义。
pub struct ShaiGuanBenLiuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShaiGuanBenLiuSkillEffect);
impl SkillEffect for ShaiGuanBenLiuSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = &state.sides[attacker_idx].current_pet();
        if pet.current_hp as f64 > pet.max_hp as f64 * self.bound_rules().param_f64(75, 0.8) {
            self.bound_rules().param_i32(273, 75)
        } else {
            0
        }
    }
}
/// 触底强击 — 使用后能量耗尽时，本次技能威力 +120。
///
/// Dart 基准：`ChuDiQiangJiSkillEffect.getConditionalFixedPowerBonus`。
/// 行为要点："使用后能量耗尽" = 扣能量后 `energy == 0`。Dart 引擎在
/// _resolveSkill 前已扣能量（L565 loseEnergy）；Rust 引擎同序——
/// `execute_skill_for_side` 在扣能量（skill_phase_resolver.rs:817 lose_energy）
/// 之后才调用 `calculate_damage`（:999），故此处查询到的 energy 即"使用后能量"。
pub struct ChuDiQiangJiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChuDiQiangJiSkillEffect);
impl SkillEffect for ChuDiQiangJiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = &state.sides[attacker_idx].current_pet();
        if pet.energy == 0 {
            self.bound_rules().param_i32(44, 120)
        } else {
            0
        }
    }
}
/// 当头棒喝 — 敌方本回合换人时，本次技能威力 +100。
///
/// Dart 基准：`DangTouBangHeSkillEffect.getConditionalFixedPowerBonus`。
/// 行为要点：`switchedInThisTurn` 包含对手索引即触发；
/// Rust 对应 [BattleState::switched_in_this_turn]（本回合发生过主动换人的方索引集合）。
pub struct DangTouBangHeSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DangTouBangHeSkillEffect);
impl SkillEffect for DangTouBangHeSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let opponent_idx = state.opponent_index(attacker_idx);
        if state.switched_in_this_turn.contains(&opponent_idx) {
            self.bound_rules().param_i32(54, 100)
        } else {
            0
        }
    }
}
/// 气势一击 — 上回合应对成功时，本次技能威力 +180。
///
/// Dart 基准：`QiShiYiJiSkillEffect.getConditionalFixedPowerBonus`。
/// 行为要点：`lastTurnCounterSuccessSide == attackerIdx` 即触发；该字段由回合末
/// snapshotAndResetTurnHistory 从 counterSuccessSideThisTurn 复制，首回合为 null
/// （无上回合，不触发）。Rust 对应 [BattleState::last_turn_counter_success_side]。
pub struct QiShiYiJiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub QiShiYiJiSkillEffect);
impl SkillEffect for QiShiYiJiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        if state.last_turn_counter_success_side == Some(attacker_idx) {
            self.bound_rules().param_i32(237, 180)
        } else {
            0
        }
    }
}
/// 见招拆招 — 上回合使用状态技能时，本次技能威力 +55。
///
/// Dart 基准：`JianZhaoChaiZhaoSkillEffect.getConditionalFixedPowerBonus`。
/// 行为要点：`lastTurnUsedStatusSkill` 包含自己索引即触发；该字段由回合末
/// snapshotAndResetTurnHistory 从 usedStatusSkillThisTurn 复制，首回合为空集
/// （无上回合，不触发）。Rust 对应 [BattleState::last_turn_used_status_skill]。
pub struct JianZhaoChaiZhaoSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JianZhaoChaiZhaoSkillEffect);
impl SkillEffect for JianZhaoChaiZhaoSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        if state.last_turn_used_status_skill.contains(&attacker_idx) {
            self.bound_rules().param_i32(146, 55)
        } else {
            0
        }
    }
}
/// 扇风 — 先于敌方攻击时，本次技能威力 +50%（百分比通道）。
///
/// Dart 基准：`ShanFengSkillEffect.getConditionalPowerPercentDelta`。
/// 行为要点：`phaseContext.currentSkillFirstIdx == attackerIdx` 即触发（+0.5）。
/// Rust 对应 [crate::models::phase_context::PhaseContext::current_skill_first_idx]，
/// 引擎在技能阶段先手判定后写入（skill_phase_resolver.rs:270），先手/后手双方
/// 结算期间均可查询；非技能阶段为 None（不触发）。与"顺风"特性对称，
/// 区别是扇风走 powerPercentDelta 通道。
pub struct ShanFengSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShanFengSkillEffect);
impl SkillEffect for ShanFengSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_power_percent_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        if state.phase_context.current_skill_first_idx == Some(attacker_idx) {
            self.bound_rules().param_f64(76, 0.5)
        } else {
            0.0
        }
    }
}
/// 回旋踢 — 敌方本回合换人时，本次技能威力翻倍（百分比通道，+100%）。
///
/// Dart 基准：`HuiXuanTiSkillEffect.getConditionalPowerPercentDelta`。
/// 行为要点：`switchedInThisTurn` 包含对手索引时返回 +1.0（最终威力 ×2）。
pub struct HuiXuanTiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub HuiXuanTiSkillEffect);
impl SkillEffect for HuiXuanTiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_power_percent_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        let opponent_idx = state.opponent_index(attacker_idx);
        if state.switched_in_this_turn.contains(&opponent_idx) {
            self.bound_rules().param_f64(175, 1.0)
        } else {
            0.0
        }
    }
}
/// 草虫冲击条件查询结果（进程级原子标记，见 [CaoChongChongJiSkillEffect]）。
///
/// Dart 基准中 `conditionalIgnoresResistance` 是无 state 的 getter，条件性由
/// 引擎侧守卫保证（skill_phase_resolver.dart L3549-3554：仅当
/// `conditionalFixedPowerBonus > 0 || conditionalPowerPercentDelta != 0` 且
/// `typeModifier < 1.0` 时才应用无视抵抗）。
///
/// Rust 引擎消费点（skill_phase_resolver.rs calculate_damage L1942）直接消费
/// getter 返回值、无上述守卫；且本效果在注册表中以单元结构值注册
/// （`Box::new(CaoChongChongJiSkillEffect)`），无法追加实例字段，
/// 故用模块级原子标记在两次钩子调用间传递条件结果：
/// 引擎固定先调 [SkillEffect::get_conditional_fixed_power_bonus]（写入
/// 条件判定）再调 [SkillEffect::conditional_ignores_resistance]（读取）。
/// 两钩子均从 state 独立推导同一条件（本回合对手换人过），单引擎顺序结算下
/// 语义与 Dart 引擎守卫等价（条件不满足 → 加成为 0 → 不无视抵抗），
/// 且无进程级共享状态（多线程自对弈安全）。

/// 草虫冲击 — 敌方本回合换人时，本次威力 +90 且无视敌方系别抵抗。
///
/// Dart 基准：`CaoChongChongJiSkillEffect`（conditional_power_skill_effects.dart）。
/// 行为要点：
/// - `switchedInThisTurn` 包含对手索引时固定威力 +90（traitFixedPowerDelta 通道）
/// - 无视抵抗（typeModifier 下限提升至 1.0）仅在条件满足时生效：
///   [Self::conditional_ignores_resistance] 直接从 state 重查同一条件
///   （对齐 Dart 引擎侧 "修正值非零才应用 conditionalIgnoresResistance" 的组合设计）。
///   此前经进程级 AtomicBool 在两个钩子间传递 ⇒ self-play 多线程分片下存在
///   跨线程竞窗（审计 P1-确定性），已改为 state 推导、无共享可变状态。
pub struct CaoChongChongJiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub CaoChongChongJiSkillEffect);
impl SkillEffect for CaoChongChongJiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let opponent_idx = state.opponent_index(attacker_idx);
        if state.switched_in_this_turn.contains(&opponent_idx) {
            self.bound_rules().param_i32(18, 90)
        } else {
            0
        }
    }

    fn conditional_ignores_resistance(&self, state: &BattleState, attacker_idx: usize) -> bool {
        let opponent_idx = state.opponent_index(attacker_idx);
        state.switched_in_this_turn.contains(&opponent_idx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::buff::{BuffEntry, BuffKey, NegativeBuffType, PositiveBuffType};
    use crate::models::pet_battle_state::PetBattleState;

    /// 构造最小对战状态：双方各 1 只精灵（满血 100 / 能量 10），
    /// 可指定攻击方（side 0）当前生命与能量。
    fn make_state(attacker_hp: i32, attacker_energy: i32) -> BattleState {
        let make_spec = |id: &str| BattlePetSpec {
            id: id.to_string(),
            name: format!("精灵{id}"),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: None,
            skills: vec![],
            stats: PetStatsSpec {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            ..Default::default()
        };
        let mut sides = Vec::with_capacity(2);
        for (side_idx, (hp, energy)) in [(attacker_hp, attacker_energy), (100, 10)]
            .into_iter()
            .enumerate()
        {
            let pet = PetBattleState {
                spec: make_spec(&format!("pet_{side_idx}")),
                instance_id: side_idx as i32,
                max_hp: 100,
                current_hp: hp,
                energy,
                energy_cap: 10,
                ..Default::default()
            };
            sides.push(BattleSide {
                pets: vec![pet],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            });
        }
        BattleState {
            sides,
            turn: 1,
            ..Default::default()
        }
    }

    fn skill() -> BattleSkillSpec {
        BattleSkillSpec::default()
    }

    #[test]
    fn po_guan_po_shuai_bonus_with_negative_buff_only() {
        let effect = PoGuanPoShuaiSkillEffect;
        // 无 buff → 0
        let mut state = make_state(100, 10);
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&state, 0, &skill()),
            0
        );
        // 仅有正面 buff → 0
        state.sides[0].current_pet_mut().buffs.insert(
            BuffKey::Positive {
                positive_type: PositiveBuffType::AttackUp,
                halved: false,
                per_stack_value: 10,
                element_type: None,
                only_attack: false,
                source: None,
                from_trait: false,
            },
            BuffEntry::positive(2),
        );
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&state, 0, &skill()),
            0
        );
        // 存在减益条目 → +60（对齐 Dart：仅极性判定，不看层数）
        state.sides[0].current_pet_mut().buffs.insert(
            BuffKey::Negative {
                negative_type: NegativeBuffType::AttackDown,
                per_stack_value: 10,
                only_attack: false,
            },
            BuffEntry::negative(-2),
        );
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&state, 0, &skill()),
            60
        );
        // 敌方有减益不影响自己 → 0
        let mut enemy_state = make_state(100, 10);
        enemy_state.sides[1].current_pet_mut().buffs.insert(
            BuffKey::Negative {
                negative_type: NegativeBuffType::DefenseDown,
                per_stack_value: 10,
                only_attack: false,
            },
            BuffEntry::negative(-2),
        );
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&enemy_state, 0, &skill()),
            0
        );
    }

    #[test]
    fn shai_guan_ben_liu_hp_above_80_percent() {
        let effect = ShaiGuanBenLiuSkillEffect;
        // 生命 81%（> 80）→ +75
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&make_state(81, 10), 0, &skill()),
            75
        );
        // 满血 → +75
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&make_state(100, 10), 0, &skill()),
            75
        );
        // 80% 整点（严格大于不成立）→ 0
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&make_state(80, 10), 0, &skill()),
            0
        );
        // 低于阈值 → 0
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&make_state(50, 10), 0, &skill()),
            0
        );
    }

    #[test]
    fn chu_di_qiang_ji_energy_exhausted() {
        let effect = ChuDiQiangJiSkillEffect;
        // 扣能量后能量为 0 → +120
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&make_state(100, 0), 0, &skill()),
            120
        );
        // 能量未耗尽 → 0
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&make_state(100, 3), 0, &skill()),
            0
        );
    }

    #[test]
    fn dang_tou_bang_he_enemy_switched_this_turn() {
        let effect = DangTouBangHeSkillEffect;
        // 敌方（side 1）本回合换人 → +100
        let mut state = make_state(100, 10);
        state.switched_in_this_turn.insert(1);
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&state, 0, &skill()),
            100
        );
        // 自己换人（集合含 0 不含 1）→ 0
        let mut own_state = make_state(100, 10);
        own_state.switched_in_this_turn.insert(0);
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&own_state, 0, &skill()),
            0
        );
        // 无换人 → 0
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&make_state(100, 10), 0, &skill()),
            0
        );
    }

    #[test]
    fn qi_shi_yi_ji_last_turn_counter_success() {
        let effect = QiShiYiJiSkillEffect;
        // 上回合己方应对成功 → +180
        let mut state = make_state(100, 10);
        state.last_turn_counter_success_side = Some(0);
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&state, 0, &skill()),
            180
        );
        // 上回合敌方应对成功 → 0
        let mut enemy_state = make_state(100, 10);
        enemy_state.last_turn_counter_success_side = Some(1);
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&enemy_state, 0, &skill()),
            0
        );
        // 首回合（无上回合记录）→ 0
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&make_state(100, 10), 0, &skill()),
            0
        );
    }

    #[test]
    fn jian_zhao_chai_zhao_last_turn_used_status_skill() {
        let effect = JianZhaoChaiZhaoSkillEffect;
        // 上回合己方使用过状态技能 → +55
        let mut state = make_state(100, 10);
        state.last_turn_used_status_skill.insert(0);
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&state, 0, &skill()),
            55
        );
        // 仅敌方使用过 → 0
        let mut enemy_state = make_state(100, 10);
        enemy_state.last_turn_used_status_skill.insert(1);
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&enemy_state, 0, &skill()),
            0
        );
        // 空集 → 0
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&make_state(100, 10), 0, &skill()),
            0
        );
    }

    #[test]
    fn shan_feng_first_idx_matches_attacker() {
        let effect = ShanFengSkillEffect;
        // 己方先手 → +50%
        let mut state = make_state(100, 10);
        state.phase_context.current_skill_first_idx = Some(0);
        assert_eq!(
            effect.get_conditional_power_percent_delta(&state, 0, &skill()),
            0.5
        );
        // 敌方先手 → 0
        let mut enemy_first = make_state(100, 10);
        enemy_first.phase_context.current_skill_first_idx = Some(1);
        assert_eq!(
            effect.get_conditional_power_percent_delta(&enemy_first, 0, &skill()),
            0.0
        );
        // 非技能阶段（None）→ 0
        assert_eq!(
            effect.get_conditional_power_percent_delta(&make_state(100, 10), 0, &skill()),
            0.0
        );
    }

    #[test]
    fn hui_xuan_ti_enemy_switched_doubles_power() {
        let effect = HuiXuanTiSkillEffect;
        // 敌方本回合换人 → +100%（威力翻倍）
        let mut state = make_state(100, 10);
        state.switched_in_this_turn.insert(1);
        assert_eq!(
            effect.get_conditional_power_percent_delta(&state, 0, &skill()),
            1.0
        );
        // 无换人 → 0
        assert_eq!(
            effect.get_conditional_power_percent_delta(&make_state(100, 10), 0, &skill()),
            0.0
        );
    }

    #[test]
    fn cao_chong_chong_ji_bonus_and_conditional_ignore_resistance() {
        let effect = CaoChongChongJiSkillEffect;
        // 场景一：敌方未换人 → 加成 0，且不无视抵抗
        //（按引擎调用序：先查加成再查 getter，同一测试内顺序执行避免静态标记竞态）
        let no_switch = make_state(100, 10);
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&no_switch, 0, &skill()),
            0
        );
        assert!(!effect.conditional_ignores_resistance(&no_switch, 0));

        // 场景二：敌方本回合换人 → +90，且无视抵抗生效
        let mut switched = make_state(100, 10);
        switched.switched_in_this_turn.insert(1);
        assert_eq!(
            effect.get_conditional_fixed_power_bonus(&switched, 0, &skill()),
            90
        );
        assert!(effect.conditional_ignores_resistance(&switched, 0));
    }
}
