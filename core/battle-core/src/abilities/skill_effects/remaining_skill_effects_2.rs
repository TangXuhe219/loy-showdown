//! 合集/机制文件：承载多个技能效果注册；官方名以 skill_effect_registry.rs 与 tools/audit_engine_wiring.py F 反查表为准，勿从文件名/结构体名猜技能名。
use crate::abilities::rule_capability::RuleCapability;
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::buff::BuffPolarity;
use crate::models::damage_result::DamageResult;
use crate::models::devotion_type::DevotionType;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

/// 汇总指定方所有印记类型的总层数（对齐 Dart 遍历 MarkType.values 求和）。
fn total_mark_stacks(state: &BattleState, side_idx: usize) -> i32 {
    let types = [
        MarkType::Wet,
        MarkType::Dragon,
        MarkType::Charge,
        MarkType::Wind,
        MarkType::Electric,
        MarkType::Photo,
        MarkType::Attack,
        MarkType::Sprout,
        MarkType::Slow,
        MarkType::Spirit,
        MarkType::Meteor,
        MarkType::Poison,
        MarkType::Thorn,
        MarkType::DarkSurge,
    ];
    types.iter().map(|t| state.sides[side_idx].stacks_of(*t)).sum()
}
/// 垂死反击 — 自己每失去5%生命+5。条件固定威力。
pub struct ChuiSiFanJiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChuiSiFanJiSkillEffect);
impl SkillEffect for ChuiSiFanJiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = &state.sides[attacker_idx].current_pet();
        let lost_hp = pet.max_hp - pet.current_hp;
        if lost_hp <= 0 || pet.max_hp <= 0 {
            return 0;
        }
        let steps = (lost_hp as f64 / (pet.max_hp as f64 * self.bound_rules().param_f64(22, 0.05))).floor() as i32;
        steps * self.bound_rules().param_i32(47, 5)
    }
}
/// 天体吸积 — 敌方每层印记+20。条件固定威力。
pub struct TianTiXiJiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub TianTiXiJiSkillEffect);
impl SkillEffect for TianTiXiJiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        total_mark_stacks(state, 1 - attacker_idx) * self.bound_rules().param_i32(339, 20)
    }
}
/// 彗星 — 每失去5%生命-10+使用后消耗全部生命。条件固定威力。
pub struct HuiXingSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub HuiXingSkillEffect);
impl SkillEffect for HuiXingSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = &state.sides[attacker_idx].current_pet();
        let lost_hp = pet.max_hp - pet.current_hp;
        if lost_hp <= 0 || pet.max_hp <= 0 {
            return 0;
        }
        let steps = (lost_hp as f64 / (pet.max_hp as f64 * self.bound_rules().param_f64(43, 0.05))).floor() as i32;
        steps * (-self.bound_rules().param_i32(127, 10))
    }

    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 使用后消耗全部生命：对自身造成等同于当前生命的伤害，由引擎 processFaints 处理阵亡
        let cur = ctx.get_current_hp(attacker_idx);
        if cur > 0 {
            ctx.damage_current_pet(attacker_idx, cur);
        }
    }
}
/// 碎冰冰 — 敌方每层冻结+20。条件固定威力。
pub struct SuiBingBingSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub SuiBingBingSkillEffect);
impl SkillEffect for SuiBingBingSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let defender = &state.sides[1 - attacker_idx].current_pet();
        defender.status_stacks(StatusType::Freeze) * self.bound_rules().param_i32(330, 20)
    }
}
/// 牵连 — 敌方每只力竭精灵+30。条件固定威力。
pub struct QianLianSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub QianLianSkillEffect);
impl SkillEffect for QianLianSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let fainted = state.sides[1 - attacker_idx]
            .pets
            .iter()
            .filter(|p| p.fainted)
            .count() as i32;
        fainted * self.bound_rules().param_i32(252, 30)
    }
}
/// 燃尽 — 敌方每失去5%生命-5。条件固定威力。
pub struct RanJinSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub RanJinSkillEffect);
impl SkillEffect for RanJinSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let defender = &state.sides[1 - attacker_idx].current_pet();
        let lost_hp = defender.max_hp - defender.current_hp;
        if lost_hp <= 0 || defender.max_hp <= 0 {
            return 0;
        }
        let steps = (lost_hp as f64 / (defender.max_hp as f64 * self.bound_rules().param_f64(67, 0.05))).floor() as i32;
        steps * (-self.bound_rules().param_i32(255, 5))
    }
}
/// 逆袭 — 本技能能耗每+1威力+50。条件固定威力。
pub struct NiXiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub NiXiSkillEffect);
impl SkillEffect for NiXiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 本技能净能耗增量（skillOverrides 永久能耗通道，对齐 Dart skillOverrides costDelta）
        let pet = &state.sides[attacker_idx].current_pet();
        let cost_delta = state.phase_context.active_cost_delta
            .filter(|(side, _)| *side == attacker_idx).map(|(_, delta)| delta)
            .unwrap_or_else(|| pet.skill_overrides.get(&skill.name).map_or(0, |o| o.cost_delta + o.timed_cost_delta));
        if cost_delta > 0 { cost_delta * self.bound_rules().param_i32(211, 50) } else { 0 }
    }
}
/// 涌泉 — 本技能能耗每-1威力+10。条件固定威力。
pub struct YongQuanSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YongQuanSkillEffect);
impl SkillEffect for YongQuanSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 本技能净能耗增量（skillOverrides 永久能耗通道，对齐 Dart skillOverrides costDelta）
        let pet = &state.sides[attacker_idx].current_pet();
        let cost_delta = state.phase_context.active_cost_delta
            .filter(|(side, _)| *side == attacker_idx).map(|(_, delta)| delta)
            .unwrap_or_else(|| pet.skill_overrides.get(&skill.name).map_or(0, |o| o.cost_delta + o.timed_cost_delta));
        if cost_delta < 0 { (-cost_delta) * self.bound_rules().param_i32(420, 10) } else { 0 }
    }
}
/// 冰锋横扫 — 威力=敌方总能耗×10（替换语义）。条件固定威力。
pub struct BingFengHengSaoSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BingFengHengSaoSkillEffect);
impl SkillEffect for BingFengHengSaoSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 替换语义：目标威力 = 敌方技能总能耗 × 10，delta = 目标威力 - 基础威力
        let defender = &state.sides[1 - attacker_idx].current_pet();
        let total_cost: i32 = defender.spec.skills.iter().map(|s| s.energy_cost).sum();
        total_cost * self.bound_rules().param_i32(10, 10) - skill.power
    }
}
/// 坟场搏击 — 敌方每有1能量-10%。条件百分比威力。
pub struct FenChangBoJiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub FenChangBoJiSkillEffect);
impl SkillEffect for FenChangBoJiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_power_percent_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        let defender = &state.sides[1 - attacker_idx].current_pet();
        -self.bound_rules().param_f64(38, 0.10) * defender.energy as f64
    }
}
/// 彼岸之手 — 自己每失去10%生命-1能耗。条件能耗。
pub struct BiAnZhiShouSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BiAnZhiShouSkillEffect);
impl SkillEffect for BiAnZhiShouSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = &state.sides[attacker_idx].current_pet();
        let lost_hp = pet.max_hp - pet.current_hp;
        if lost_hp <= 0 || pet.max_hp <= 0 {
            return 0;
        }
        let steps = (lost_hp as f64 / (pet.max_hp as f64 * self.bound_rules().param_f64(2, 0.10))).floor() as i32;
        -steps
    }
}
/// 四维降解 — 敌方每层印记-1能耗。条件能耗。
pub struct SiWeiJiangJieSkillEffect;
impl SkillEffect for SiWeiJiangJieSkillEffect {
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        -total_mark_stacks(state, 1 - attacker_idx)
    }
}
/// 以毒攻毒 — 敌方每层中毒→自己魔攻+30%。状态技能。
pub struct YiDuGongDuSkillEffect;
impl SkillEffect for YiDuGongDuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        let poison = ctx.get_poison_stacks(def_idx);
        ctx.apply_buff(attacker_idx, "magicAttack", poison * ctx.battle_rules().param_i32(415, 3));
    }
}
/// 伺机而动 — 下次攻击威力+70（一次性）。状态技能。
pub struct SiJiErDongSkillEffect;
impl SkillEffect for SiJiErDongSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_next_attack_power_bonus(attacker_idx, ctx.battle_rules().param_i32(298, 70));
    }
}
/// 退化 — 敌方+1层萌化。
///
/// 实际实现效果（对齐 Dart `TuiHuaSkillEffect`）：
/// - 状态技能，对敌方累加 1 层萌化（[EffectContext::add_moe_stacks]）
/// - Rust 端 `moe_stacks` 为纯计数器，无 Dart 的退化链/`moeCap` 约束
///   （不可退化精灵的拦截、形态变化、maxHp 调整待退化链系统接入），
///   此处统一 +1，与现有赤子之心/超级糖果等萌化技能同通道
pub struct TuiHuaSkillEffect;
impl SkillEffect for TuiHuaSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_moe_stacks(def_idx, ctx.battle_rules().param_i32(353, 1));
    }
}
/// 甜心续航 — 双方+1层萌化+回复40%生命。
///
/// 实际实现效果（对齐 Dart `TianXinXuHangSkillEffect`）：
/// - 状态技能，自己与敌方各 +1 层萌化
/// - 双方回复 40% maxHp（Dart 按萌化后新 maxHp 计算；Rust 无退化链，
///   maxHp 不随萌化变化，故直接按当前 maxHp 计算）
pub struct TianXinXuHangSkillEffect;
impl SkillEffect for TianXinXuHangSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_moe_stacks(attacker_idx, ctx.battle_rules().param_i32(340, 1));
        ctx.add_moe_stacks(def_idx, ctx.battle_rules().param_i32(341, 1));
        let heal_a = (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(91, 0.40)) as i32;
        if heal_a > 0 {
            ctx.heal(attacker_idx, heal_a);
        }
        let heal_d = (ctx.get_max_hp(def_idx) as f64 * ctx.battle_rules().param_f64(92, 0.40)) as i32;
        if heal_d > 0 {
            ctx.heal(def_idx, heal_d);
        }
    }
}
/// 示弱 — 获得一层萌化，永久速度+130。
pub struct ShiRuoSkillEffect;
impl SkillEffect for ShiRuoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_permanent_stat(attacker_idx, crate::models::buff::BuffType::Speed, ctx.battle_rules().param_i32(284, 13));
        ctx.add_moe_stacks(attacker_idx, ctx.battle_rules().param_i32(283, 1));
    }
}
/// 反弹 — 转移自己萌化给敌方。
///
/// 实际实现效果（对齐 Dart `FanTanSkillEffect`）：
/// - 状态技能，读取自己当前萌化层数 N，敌方 +N，自己 -N（清零）
/// - Dart 受双方 `moeCap` 约束（敌方 cap 不足只转部分）；Rust 端 `moe_stacks`
///   为纯计数器无 cap，此处全量转移
pub struct FanTanSkillEffect;
impl SkillEffect for FanTanSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let my_stacks = ctx.get_moe_stacks(attacker_idx);
        if my_stacks <= 0 {
            return;
        }
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_moe_stacks(def_idx, my_stacks);
        ctx.add_moe_stacks(attacker_idx, -my_stacks);
    }
}
/// 超级糖果 — 物伤+本次威力+60+自己+1层萌化。
pub struct ChaoJiTangGuoSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChaoJiTangGuoSkillEffect);
impl SkillEffect for ChaoJiTangGuoSkillEffect {
    crate::balance::bind_handler!();
    // 物伤技能：本次使用固定威力 +60（与 Dart getConditionalFixedPowerBonus 一致）。
    fn get_conditional_fixed_power_bonus(
        &self,
        _state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        self.bound_rules().param_i32(23, 60)
    }

    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_moe_stacks(attacker_idx, ctx.battle_rules().param_i32(22, 1));
    }
}
/// 热身运动 — 自己连击+3。
pub struct ReShenYunDongSkillEffect;
impl SkillEffect for ReShenYunDongSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 自己连击+3：写入 "hitCount" trait_buff（同方向累加，仅连击技能生效，持续到换人）
        let cur = ctx.get_trait_buff_stacks(attacker_idx, "hitCount");
        ctx.add_trait_buff(attacker_idx, "hitCount", cur + ctx.battle_rules().param_i32(257, 3));
    }
}
/// 暴风眼 — 自己连击+100%。
pub struct BaoFengYanSkillEffect;
impl SkillEffect for BaoFengYanSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 自己连击+100%（翻倍）：写入 "hitCountDouble" trait_buff，聚合时 delta = base × stacks
        let cur = ctx.get_trait_buff_stacks(attacker_idx, "hitCountDouble");
        ctx.add_trait_buff(attacker_idx, "hitCountDouble", cur + ctx.battle_rules().param_i32(565, 1));
    }
}
/// 耀眼 — 敌方连击-4。
pub struct YaoYanSkillEffect;
impl SkillEffect for YaoYanSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 敌方连击-4：在敌方 "hitCount" trait_buff 上累加 -4（仅影响敌方连击技能，持续到敌方换人）
        let def = ctx.opponent_index(attacker_idx);
        let cur = ctx.get_trait_buff_stacks(def, "hitCount");
        ctx.add_trait_buff(def, "hitCount", cur - ctx.battle_rules().param_i32(721, 4));
    }
}
/// 震击 — 物伤+敌方连击-3。
pub struct ZhenJiSkillEffect;
impl SkillEffect for ZhenJiSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 敌方连击-3：在敌方 "hitCount" trait_buff 上累加 -3（仅影响敌方连击技能，持续到敌方换人）
        let cur = ctx.get_trait_buff_stacks(defender_idx, "hitCount");
        ctx.add_trait_buff(defender_idx, "hitCount", cur - ctx.battle_rules().param_i32(439, 3));
    }
}
/// 虫鸣 — 队伍每携带1个虫鸣+1连击（**不计施放者自己**）。
pub struct ChongMingSkillEffect;
impl SkillEffect for ChongMingSkillEffect {
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        // 队伍中每携带 1 个虫鸣技能（**不含施放者自己**、含场下），本次连击数 +1。
        // ADR-434 PF-011（2026-12-01 disproved，n=1）：此前含自己——Dart 参考端
        // `hit_count_modifier_skill_effects.dart` 的「设计说明」按字面假定「含自己」，未经
        // 实测。协议 s034 T9：队里唯一携带者风滚暮虫（协议技能栏 skill_bar 确证）施放
        // 虫鸣 = 1 段；含自己应为 2 段。备择解释「加成完全不生效」尚无第二携带者样本
        // 可分，先取最小改动（不计自己），样本补齐后复核。
        let caster = state.sides[attacker_idx].current_idx;
        let mut count = 0;
        for (index, pet) in state.sides[attacker_idx].pets.iter().enumerate() {
            if index == caster {
                continue;
            }
            for s in &pet.spec.skills {
                if s.name == "虫鸣" {
                    count += 1;
                }
            }
        }
        count
    }
}
/// 虫群智慧 — 己方获得2次随机奉献。
///
/// 实际实现效果（对齐 Dart `ChongQunZhiHuiSkillEffect`）：
/// - 状态技能，调用 [EffectContext::grant_random_devotion] 2 次
/// - 奉献存储在 [crate::models::battle_state::BattleSide::devotions]（队伍级，换人不消失，永久生效）
pub struct ChongQunZhiHuiSkillEffect;
impl SkillEffect for ChongQunZhiHuiSkillEffect {
    /// ADR-404 D：奉献相关（2 次随机奉献）。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::random_devotion()]
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.grant_random_devotion(attacker_idx, ctx.battle_rules().param_i32(41, 2));
    }
}
/// 虫茧 — 回复20%生命+己方获得1次虫茧奉献。
///
/// 实际实现效果（对齐 Dart `ChongJianSkillEffect`）：
/// - 状态技能，回复自己 20% maxHp + 己方 [DevotionType::Cocoon] 奉献 +1
/// - 虫茧奉献效果（吸血 +10%/层）由"受奉献影响"的技能触发，非本技能直接生效
pub struct ChongJianSkillEffect;
impl SkillEffect for ChongJianSkillEffect {
    /// ADR-404 D：奉献相关（规则能力声明——推断页奉献面板显隐取引擎事实，不在前端拼名单）。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::devotion(&["lifesteal"], "fixed")]
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let heal_amount = (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(17, 0.20)) as i32;
        if heal_amount > 0 {
            ctx.heal(attacker_idx, heal_amount);
        }
        ctx.add_devotion(attacker_idx, DevotionType::Cocoon, ctx.battle_rules().param_i32(38, 1));
    }
}
/// 飞断 — 物伤+己方获得1次威力奉献。
///
/// 官方文本：「造成物伤，己方队伍获得1次奉献：威力+20。」
/// ADR-389：统一写语义类型 [DevotionType::Power]（旧 `FlyCut` 仅作读取别名）。
/// - 威力奉献效果（威力 +20/层）由"受奉献影响"的技能触发
pub struct FeiDuanSkillEffect;
impl SkillEffect for FeiDuanSkillEffect {
    /// ADR-404 D：奉献相关（规则能力声明——推断页奉献面板显隐取引擎事实，不在前端拼名单）。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::devotion(&["power"], "fixed")]
    }

    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_devotion(attacker_idx, DevotionType::Power, ctx.battle_rules().param_i32(83, 1));
    }
}
/// "受奉献影响"技能的共同条件钩子 — 读取己方奉献层数产生效果（不消耗奉献）。
///
/// ADR-389：奉献唯一真源 = 5 类语义（官方文本）——
/// - doze（能耗）→ 能耗 -2/层（get_conditional_cost_delta 通道）
/// - power（威力）→ 威力 +20/层（get_conditional_fixed_power_bonus 通道）
/// - combo（连击）→ 连击 +1/层（get_conditional_hit_count_delta 通道）
///
/// 历史别名 `FlyCut`/`Swarm` 由 [BattleSide::devotion_stacks] 合并计入（旧状态兼容）。
/// 奉献层数不消耗，一场对局内永久生效，可反复触发。
///
/// 每层规则值（ADR-404 R10：**单点**——条件钩子与 `RuleCapability::DevotionConsumed` 能力声明
/// 共用这三个常量；界面标注「已含奉献加成」时按它们 × 当前层数算，不另抄数值）：
pub const DEVOTION_POWER_PER_STACK: i32 = 20;
pub const DEVOTION_HITS_PER_STACK: i32 = 1;
pub const DEVOTION_COST_PER_STACK: i32 = 2;

fn devotion_cost_delta(rules: &crate::balance::BattleRules, state: &BattleState, attacker_idx: usize) -> i32 {
    let doze = state.sides[attacker_idx].devotion_stacks(DevotionType::Doze);
    if doze > 0 {
        -rules.param_i32(754, DEVOTION_COST_PER_STACK) * doze
    } else {
        0
    }
}
fn devotion_fixed_power_bonus(rules: &crate::balance::BattleRules, state: &BattleState, attacker_idx: usize) -> i32 {
    let power = state.sides[attacker_idx].devotion_stacks(DevotionType::Power);
    if power > 0 {
        rules.param_i32(756, DEVOTION_POWER_PER_STACK) * power
    } else {
        0
    }
}
fn devotion_hit_count_delta(rules: &crate::balance::BattleRules, state: &BattleState, attacker_idx: usize) -> i32 {
    rules.param_i32(755, DEVOTION_HITS_PER_STACK) * state.sides[attacker_idx].devotion_stacks(DevotionType::Combo)
}
/// 受奉献影响技能共用的规则能力声明（每层值 = 上方三个常量）。
fn devotion_consumed_capability(rules: &crate::balance::BattleRules) -> RuleCapability {
    RuleCapability::DevotionConsumed {
        power_per_stack: rules.param_i32(756, DEVOTION_POWER_PER_STACK),
        hits_per_stack: rules.param_i32(755, DEVOTION_HITS_PER_STACK),
        cost_per_stack: rules.param_i32(754, DEVOTION_COST_PER_STACK),
    }
}
/// "受奉献影响"技能的伤害后共同效果 — 结算 cocoon 吸血 + bind 中毒，返回奉献总层数。
///
/// 对齐 Dart `DevotionConsumingSkillEffect.applyAfterDamage`：
/// - cocoon（虫茧）→ 吸血 +10%/层（按实际伤害回复）
/// - bind（捆缚）→ 敌方中毒 +2 层/层
/// 奉献层数不消耗（永久生效）。返回当前所有奉献类型总层数，供子类副作用使用。
fn apply_devotion_consumption(
    ctx: &mut dyn EffectContext,
    attacker_idx: usize,
    defender_idx: usize,
    result: &DamageResult,
) -> i32 {
    // cocoon 吸血 +10%/层
    let cocoon = ctx.get_devotion_stacks(attacker_idx, DevotionType::Cocoon);
    if cocoon > 0 && result.actual_damage > 0 {
        let heal_amount = (result.actual_damage as f64 * ctx.battle_rules().param_f64(202, 0.10) * cocoon as f64) as i32;
        if heal_amount > 0 {
            ctx.heal(attacker_idx, heal_amount);
        }
    }
    // bind 中毒 +2 层/层
    let bind = ctx.get_devotion_stacks(attacker_idx, DevotionType::Bind);
    if bind > 0 {
        ctx.add_status(defender_idx, StatusType::Poison, ctx.battle_rules().param_i32(757, 2) * bind);
    }
    // 奉献总层数（所有类型合计）
    let mut total = 0;
    for dt in DevotionType::all() {
        total += ctx.get_devotion_stacks(attacker_idx, *dt);
    }
    total
}
/// 虫群 — 物伤+受奉献影响。
///
/// 实际实现效果（对齐 Dart `ChongQunSkillEffect`）：
/// - 按当前奉献层数产生效果（doze/power/combo 条件钩子 + cocoon/bind 伤害后效果）
/// - 奉献层数不消耗，无额外副作用
pub struct ChongQunSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChongQunSkillEffect);
impl SkillEffect for ChongQunSkillEffect {
    crate::balance::bind_handler!();
    /// ADR-404 R10：受奉献影响（消费方）——每层规则值的能力声明，供界面标注「已含奉献加成」。
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![devotion_consumed_capability(self.bound_rules())]
    }
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        devotion_cost_delta(self.bound_rules(), state, attacker_idx)
    }
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        devotion_fixed_power_bonus(self.bound_rules(), state, attacker_idx)
    }
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        devotion_hit_count_delta(self.bound_rules(), state, attacker_idx)
    }
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        result: &DamageResult,
    ) {
        apply_devotion_consumption(ctx, attacker_idx, defender_idx, result);
    }
}
/// 啃咬 — 物伤+受奉献影响+每被影响1次能耗永久+1。
///
/// 实际实现效果（对齐 Dart `KenYaoSkillEffect`）：
/// - 与虫群相同的奉献效果（doze/power/combo + cocoon/bind）
/// - 额外：每次使用后按当前奉献总层数 N，本技能能耗永久 +N
///   （累加到 skill_overrides.cost_delta，与 Dart 一致）
pub struct KenYaoSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub KenYaoSkillEffect);
impl SkillEffect for KenYaoSkillEffect {
    crate::balance::bind_handler!();
    /// ADR-404 R10：受奉献影响（消费方）——同虫群。
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![devotion_consumed_capability(self.bound_rules())]
    }
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        devotion_cost_delta(self.bound_rules(), state, attacker_idx)
    }
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        devotion_fixed_power_bonus(self.bound_rules(), state, attacker_idx)
    }
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        devotion_hit_count_delta(self.bound_rules(), state, attacker_idx)
    }
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        result: &DamageResult,
    ) {
        let total = apply_devotion_consumption(ctx, attacker_idx, defender_idx, result);
        if total > 0 {
            ctx.add_skill_cost_delta(attacker_idx, &skill.name, total);
        }
    }
}
/// 移花接木 — 回复15%生命+脱离。
///
/// 实际实现效果（对齐 Dart `YiHuaJieMuSkillEffect`）：
/// - 状态技能，回复自身 15% 最大生命，随后标记脱离（pending_switch_out = true）
/// - 脱离的实际换人动作由技能阶段解析器消费标记后执行（见
///   [crate::engine::skill_phase_resolver::SkillPhaseResolver::consume_pending_switch_out]）
pub struct YiHuaJieMuSkillEffect;
impl SkillEffect for YiHuaJieMuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 回复 15% 最大生命（对齐 Dart healAmount = (maxHp * 0.15).round()，
        // Rust 侧沿用既有 `as i32` 截断约定，见 报复/雪替身 实现）
        let heal = (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(109, 0.15)) as i32;
        ctx.heal(attacker_idx, heal);
        // 脱离战场
        ctx.set_switch_out(attacker_idx);
    }
}
/// 击鼓传花 — 脱离+增益继承。
///
/// 实际实现效果（对齐 Dart `JiGuChuanHuaSkillEffect`）：
/// - 状态技能，先快照当前精灵的正向增益到继承槽位（buffs → inherited_stat_buffs、
///   permanentBuffs → inherited_permanent_buffs，均排除 polarity == Negative 条目）
/// - 随后标记脱离（pending_switch_out = true）
/// - 下个入场精灵由引擎 apply_inherited_stat_buffs 一次性继承快照的增益
pub struct JiGuChuanHuaSkillEffect;
impl SkillEffect for JiGuChuanHuaSkillEffect {
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        vec![crate::abilities::rule_capability::RuleCapability::BuffTransfer {
            trigger: "on_use".to_string(),
            mode: "next_entrant_inherits".to_string(),
        }]
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 先快照正向增益到继承槽位，再触发脱离（顺序对齐 Dart，避免引擎清 buffs 后快照为空）
        ctx.snapshot_positive_buffs_to_inherited(attacker_idx);
        ctx.set_switch_out(attacker_idx);
    }
}
/// 加大功率 — 脱离+新精灵+8能量。
///
/// 实际实现效果（对齐 Dart `JiaDaGongLvSkillEffect`）：
/// - 状态技能，先设置新精灵入场能量回复（inherited_switch_in_buff.energyRecovery = 8）
/// - 随后标记脱离（pending_switch_out = true）
/// - 下个入场精灵由引擎 apply_inherited_switch_in_buff 一次性回复 8 能量
pub struct JiaDaGongLvSkillEffect;
impl SkillEffect for JiaDaGongLvSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 设置新精灵入场能量回复 +8，再触发脱离
        ctx.set_inherited_switch_in_energy_recovery(attacker_idx, ctx.battle_rules().param_i32(138, 8));
        ctx.set_switch_out(attacker_idx);
    }
}
/// 闪击折返 — 物伤2连击+脱离。
pub struct ShanJiZheFanSkillEffect;
impl SkillEffect for ShanJiZheFanSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.set_switch_out(attacker_idx);
    }
}
/// 高温回火 — 魔伤+脱离。
pub struct GaoWenHuiHuoSkillEffect;
impl SkillEffect for GaoWenHuiHuoSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.set_switch_out(attacker_idx);
    }
}
/// 风隐 — 双方脱离。
///
/// 实际实现效果（2026-08-23）：
/// - 状态技能，使用后**使用方与敌方场上精灵均被标记脱离**（pending_switch_out = true）
/// - 脱离的实际换人动作由技能阶段解析器消费标记后执行（见
///   [crate::engine::skill_phase_resolver::SkillPhaseResolver::consume_pending_switch_out]）
/// - "先手-1"由技能数据的 priority = -1 驱动（技能阶段比较 priority 决定先后手），
///   本效果无需处理
pub struct FengYinSkillEffect;
impl SkillEffect for FengYinSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 双方脱离：使用方（attacker_idx）与敌方（1 - attacker_idx）都标记脱离
        ctx.set_switch_out(attacker_idx);
        ctx.set_switch_out(1 - attacker_idx);
    }
}
/// 倾泻 — 魔伤+驱散双方所有印记。
pub struct QingXieSkillEffect;
impl SkillEffect for QingXieSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.clear_all_marks_both();
    }

    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::MarkClear {
            scope: "both".to_string(),
            timing: "on_hit".to_string(),
        }]
    }
}
/// 焚毁 — 魔伤+驱散敌方印记，每层+魔攻20%。
///
/// 口径（1.112.0.179 / 2026.10 公告：每驱散 1 层 物攻+20%→魔攻+20%，DBT-ENGINE-055）。
pub struct FenHuiSkillEffect;
impl SkillEffect for FenHuiSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        let cleared = ctx.clear_all_marks(def_idx);
        ctx.apply_buff(attacker_idx, "magicAttack", cleared * ctx.battle_rules().param_i32(85, 2));
    }
}
/// 焚烧烙印 — 驱散双方印记，每层敌方+5层灼烧。
///
/// 状态技能（`category = status`，无伤害）：引擎对状态技能只派发
/// `apply_status_effect`（`SkillEffectHandler::handle_status_effect`），
/// 旧实现写在 `apply_after_damage` ⇒ 真实回合内从不触发（2026-11-30 修正）。
pub struct FenShaoLaoYinSkillEffect;
impl SkillEffect for FenShaoLaoYinSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let cleared = ctx.clear_all_marks_both();
        ctx.add_status(ctx.opponent_index(attacker_idx), StatusType::Burn, cleared * ctx.battle_rules().param_i32(87, 5));
    }
}
/// 食腐 — 驱散敌方印记，每层回复10%生命。
pub struct ShiFuSkillEffect;
impl SkillEffect for ShiFuSkillEffect {
    /// 状态技能：钩子归属见 [FenShaoLaoYinSkillEffect] 同注
    /// （旧实现写在 `apply_after_damage` ⇒ 真实回合内从不触发，2026-11-30 修正）。
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        let cleared = ctx.clear_all_marks(def_idx);
        ctx.heal(attacker_idx, (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(78, 0.10) * cleared as f64) as i32);
    }
}
/// 焚尽 — 驱散自己印记，每层+物攻50%。
pub struct FenJinSkillEffect;
impl SkillEffect for FenJinSkillEffect {
    /// 状态技能：钩子归属见 [FenShaoLaoYinSkillEffect] 同注
    /// （旧实现写在 `apply_after_damage` ⇒ 真实回合内从不触发，2026-11-30 修正）。
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let cleared = ctx.clear_all_marks(attacker_idx);
        ctx.apply_buff(attacker_idx, "attack", cleared * ctx.battle_rules().param_i32(86, 5));
    }
}
/// 晒太阳 — 驱散敌方所有增益。
///
/// 实际实现效果（对齐 Dart `ShaiTaiYangSkillEffect`）：
/// - 状态技能，清除敌方当前精灵的所有正面 buff（[EffectContext::remove_all_positive_buffs]）
/// - 与 [keep_only_positive_buffs]（移除减益）对称，本技能移除全部增益
pub struct ShaiTaiYangSkillEffect;
impl SkillEffect for ShaiTaiYangSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.remove_all_positive_buffs(def_idx);
    }
}
/// 消毒法 — 魔伤+驱散敌方5层增益。
pub struct XiaoDuFaSkillEffect;
impl SkillEffect for XiaoDuFaSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.remove_positive_buffs(ctx.opponent_index(attacker_idx), ctx.battle_rules().param_i32(387, 5));
    }
}
/// 飞羽 — 迅捷+驱散敌方1种增益。
pub struct FeiYuSkillEffect;
impl SkillEffect for FeiYuSkillEffect {
    /// 状态技能：钩子归属见 [FenShaoLaoYinSkillEffect] 同注
    /// （旧实现写在 `apply_after_damage` ⇒ 真实回合内从不触发，2026-11-30 修正）。
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.remove_one_positive_buff(ctx.opponent_index(attacker_idx));
    }
}
/// 洗礼 — 驱散自己减益+全技能能耗-1。
///
/// 实际实现效果（对齐 Dart `XiLiSkillEffect`）：
/// - 状态技能，清除自己所有负面 buff **及全部异常状态**（[EffectContext::keep_only_positive_buffs]，
///   2026-10-17 CORR-BATTLE-021：实机洗礼可主动清除冻结，补齐状态清除）
/// - 全技能能耗 -1：累加 trait_buff "costReduction"（与赤子之心同通道，每层 -1）
/// - 注意：Dart 通过 skillOverrides.costDelta = -1（赋值，非累加）；Rust 端
///   trait_buff 通道为累加语义，多次使用会叠加（与赤子之心一致），能耗消费通道
///   待引擎接入
pub struct XiLiSkillEffect;
impl SkillEffect for XiLiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.keep_only_positive_buffs(attacker_idx);
        let cur = ctx.get_trait_buff_stacks(attacker_idx, "costReduction");
        ctx.add_trait_buff(attacker_idx, "costReduction", cur + ctx.battle_rules().param_i32(711, 1));
    }
}
/// 清洗 — 驱散自己减益，每层减益能耗-1。
///
/// 实际实现效果（对齐 Dart `QingXiSkillEffect`）：
/// - get_conditional_cost_delta：统计自己负面 buff 层数 N，返回 -N（能耗减免）
/// - apply_status_effect：清除自己所有负面 buff
/// - 限制：Rust 端 [keep_only_positive_buffs] 仅清除 buff 减益，不清除异常状态
///   （与现有除厄一致），Dart 的 clearAllDebuffs 含异常状态，差异留待后续对齐
///   → **已对齐（2026-10-17 CORR-BATTLE-021）**：keep_only_positive_buffs 现含
///   异常状态清除（洗礼/清洗/除厄/生日蛋糕四技能同通道生效）
pub struct QingXiSkillEffect;
impl SkillEffect for QingXiSkillEffect {
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = state.sides[attacker_idx].current_pet();
        let debuff_stacks = pet.debuff_layers();
        -debuff_stacks
    }
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.keep_only_positive_buffs(attacker_idx);
    }
}
/// 除厄 — 魔伤+驱散自己减益。
pub struct ChuESkillEffect;
impl SkillEffect for ChuESkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.keep_only_positive_buffs(attacker_idx);
    }
}
/// 生日蛋糕 — 驱散自己减益+增益翻倍。
///
/// 实际实现效果（对齐 Dart `ShengRiDanGaoSkillEffect`）：
/// - 状态技能，先清除自己所有负面 buff，再将剩余正面 buff 层数翻倍
/// - 顺序：先 keep_only_positive_buffs（移除减益），再 double_positive_buffs（增益翻倍）
pub struct ShengRiDanGaoSkillEffect;
impl SkillEffect for ShengRiDanGaoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.keep_only_positive_buffs(attacker_idx);
        ctx.double_positive_buffs(attacker_idx);
    }
}
/// 冰冻光线 — 魔伤+敌方全技能能耗+2。
///
/// 实际实现效果（对齐 Dart `BingDongGuangXianSkillEffect`）：
/// - 在 [apply_after_damage] 中对防守方累加 trait_buff "costIncrease" 2 层
/// - Dart 端使用 `NegativeBuffKey(NegativeBuffType.costUp)` 存入 buffs，
///   Rust 端通过 trait_buffs 标记（引擎待扩展 totalCostIncrease 消费通道）
/// - 换人时由 [clear_trait_buffs] 清除
pub struct BingDongGuangXianSkillEffect;
impl SkillEffect for BingDongGuangXianSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let current = ctx.get_trait_buff_stacks(defender_idx, "costIncrease");
        ctx.add_trait_buff(defender_idx, "costIncrease", current + ctx.battle_rules().param_i32(9, 2));
    }
}
/// 冰晶坠 — 物伤+敌方全技能能耗+1。
///
/// 实际实现效果（对齐 Dart `BingJingZhuiSkillEffect`）：
/// - 在 [apply_after_damage] 中对防守方累加 trait_buff "costIncrease" 1 层
/// - 与冰冻光线共用同一 key，层数自动累加
pub struct BingJingZhuiSkillEffect;
impl SkillEffect for BingJingZhuiSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let current = ctx.get_trait_buff_stacks(defender_idx, "costIncrease");
        ctx.add_trait_buff(defender_idx, "costIncrease", current + ctx.battle_rules().param_i32(569, 1));
    }
}
/// 聒噪 — 敌方全攻击技能能耗+2。
///
/// 实际实现效果（对齐 Dart `GuoZaoSkillEffect`）：
/// - 在 [apply_status_effect] 中对敌方累加 trait_buff "attackCostIncrease" 2 层
/// - Dart 端使用 `NegativeBuffKey(NegativeBuffType.costUp, onlyAttack: true)`
///   + `negativeTimed` duration=3，Rust 端通过 trait_buffs 标记
///   （duration/timed 通道待后续扩展）
pub struct GuoZaoSkillEffect;
impl SkillEffect for GuoZaoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let enemy_idx = ctx.opponent_index(attacker_idx);
        ctx.timed_cost_on_slots(enemy_idx, None, ctx.battle_rules().param_i32(113, 2));
    }
}
/// 霜天 — 冻结1层+全技能能耗=冻结层数。
///
/// 实际实现效果（对齐 Dart `ShuangTianSkillEffect`）：
/// - 在 [apply_status_effect] 中先对敌方施加 1 层冻结
/// - 再统计敌方当前冻结总层数 N（含刚施加的 1 层）
/// - 累加 trait_buff "costIncrease" N 层（全技能能耗+N）
/// - 能耗增加量在施法时固定为当时的冻结层数，不随后续变化自动调整
///   （与 Dart TODO 一致：动态更新未实现）
pub struct ShuangTianSkillEffect;
impl SkillEffect for ShuangTianSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let enemy_idx = ctx.opponent_index(attacker_idx);
        ctx.add_status(enemy_idx, StatusType::Freeze, ctx.battle_rules().param_i32(291, 1));
        let freeze_stacks = ctx.get_freeze_stacks(enemy_idx);
        if freeze_stacks > 0 {
            let current = ctx.get_trait_buff_stacks(enemy_idx, "costIncrease");
            // CORR-BATTLE-011:能耗减益按冻结总层数 +1/层,写入封顶 10
            ctx.add_trait_buff(
                enemy_idx,
                "costIncrease",
                (current + freeze_stacks).min(ctx.battle_rules().param_i32(680, 10)),
            );
        }
    }
}
/// 操控 — 敌方本回合技能能耗+7。
///
/// 实际实现效果（对齐 Dart `CaoKongSkillEffect`）：
/// - Dart 在 [apply_status_effect] 中通过 `phaseContext.selectedSkillsThisTurn`
///   查询敌方本回合选择的技能，对其设置 `SkillOverride.timedCostDelta += 7`
///   + `duration = 3`（3回合后自动清除）
/// - Rust 使用 trait_buff "selectedSkillCostIncrease" 7 层标记
///   （引擎待扩展 selected_skills_this_turn 查询 + skill_overrides 消费通道）
/// - 换人时由 [clear_trait_buffs] 清除
pub struct CaoKongSkillEffect;
impl SkillEffect for CaoKongSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let enemy_idx = ctx.opponent_index(attacker_idx);
        ctx.timed_cost_on_slots(enemy_idx, Some(true), ctx.battle_rules().param_i32(19, 7));
    }
}
/// 激怒 — 敌方其他技能能耗+3。
///
/// 实际实现效果（对齐 Dart `JiNuSkillEffect`）：
/// - Dart 在 [apply_status_effect] 中遍历敌方所有技能，对除本回合选中技能
///   外的所有技能设置 `SkillOverride.timedCostDelta += 3` + `duration = 3`
/// - Rust 使用 trait_buff "otherSkillCostIncrease" 3 层标记
///   （引擎待扩展 selected_skills_this_turn 查询 + skill_overrides 消费通道）
pub struct JiNuSkillEffect;
impl SkillEffect for JiNuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let enemy_idx = ctx.opponent_index(attacker_idx);
        ctx.timed_cost_on_slots(enemy_idx, Some(false), ctx.battle_rules().param_i32(133, 3));
    }
}
/// 蓄水 — 下次技能能耗-6。
///
/// 实际实现效果（对齐 Dart `XuShuiSkillEffect`）：
/// - Dart 在 [apply_status_effect] 中设置 `nextSkillCostDelta = -6`，
///   引擎在下次技能释放时读取并累加到 effectiveCost，读取后立即清除
/// - Rust 使用 trait_buff "nextSkillCostDelta" = -6 标记
///   （引擎待扩展 next_skill_cost_delta 消费通道）
/// - 语义：下次使用任意技能时能耗-6，用完即止（一次性）
pub struct XuShuiSkillEffect;
impl SkillEffect for XuShuiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_trait_buff(attacker_idx, "nextSkillCostDelta", -ctx.battle_rules().param_i32(399, 6));
    }
}
/// 赤子之心 — 萌化1层+全技能能耗-2。
///
/// 实际实现效果（对齐 Dart `ChiZiZhiXinSkillEffect`）：
/// - 在 [apply_status_effect] 中：
///   1. 施加 1 层萌化（触发退化）
///   2. 累加 trait_buff **"permanentCostReduction"** 2 层（全技能能耗-2；2026-09-02 官方调整 -3→-2）
/// - 2026-10-19（用户实机：永久减能耗换人/击鼓传花后消失）：改用永久键——换人保留、
///   击鼓传花继承；普通 `costReduction` 仍用于防御技等瞬态减耗（换人清除）。
/// - 萌化失败（不可退化）时能耗减免仍生效（与 Dart 一致）
pub struct ChiZiZhiXinSkillEffect;
impl SkillEffect for ChiZiZhiXinSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_moe_stacks(attacker_idx, ctx.battle_rules().param_i32(36, 1));
        let current = ctx.get_trait_buff_stacks(attacker_idx, "permanentCostReduction");
        ctx.add_trait_buff(attacker_idx, "permanentCostReduction", current + ctx.battle_rules().param_i32(37, 2));
    }
}
/// 岩脉崩毁 — 能耗固定为4。
///
/// 实际实现效果（对齐 Dart `YanMaiBengHuiSkillEffect`）：
/// - Dart 在 [apply_after_damage] 中设置 `SkillOverride.costImmune = true`，
///   引擎在能耗计算块开头检查，若为 true 则跳过所有能耗修正，
///   直接使用 `skill.energyCost`（基础能耗=4）作为有效能耗
/// - Rust 使用 `active_skill_mark` "costImmune:{技能名}" 标记
///   （引擎待扩展 cost_immune 消费通道）
/// - 首次使用正常扣能耗，此后永久固定（与 Dart 一致）
pub struct YanMaiBengHuiSkillEffect;
impl SkillEffect for YanMaiBengHuiSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let mark = format!("costImmune:{}", skill.name);
        ctx.add_active_skill_mark(attacker_idx, &mark);
    }
}
/// 入梦 — 敌方下回合能量回复-5。
///
/// 实际实现效果（对齐用户确认语义"所有能量回复入口都减 5"）：
/// - 释放时对敌方当前精灵写入待生效的"下回合能量回复减少量" 5
///   （[EffectContext::set_next_turn_energy_recovery_delta]）；
/// - 回合末全局清理将其提升为生效值，敌方下回合内所有 gain_energy
///   入口（技能即时回复 / 聚能 / 光合印记等）统一扣减 5，最小到 0；
/// - 下回合结束回合末清理自动清除（一次性）；换人时由 clear_default_buffs 重置。
pub struct RuMengSkillEffect;
impl SkillEffect for RuMengSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 对敌方设置下回合能量回复减少 5（待生效，回合末提升，下回合生效）
        ctx.set_next_turn_energy_recovery_delta(ctx.opponent_index(attacker_idx), ctx.battle_rules().param_i32(258, 5));
    }
}
/// 贪婪 — 自己100%吸血。
pub struct TanLanSkillEffect;
impl SkillEffect for TanLanSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // CORR-BATTLE-011:贪婪 = 自身 100% 吸血 = 10 层 × 10%/层
        // (原实现仅写 1 层无消费的「贪婪」私有键,效果从未生效——2026-09-24 修复)
        ctx.add_trait_buff(attacker_idx, "贪婪", ctx.battle_rules().param_i32(331, 10));
    }
}
/// 落井下毒 — 敌方减益层数翻倍。
pub struct LuoJingXiaDuSkillEffect;
impl SkillEffect for LuoJingXiaDuSkillEffect {
    /// 状态技能：钩子归属见 [FenShaoLaoYinSkillEffect] 同注
    /// （旧实现写在 `apply_after_damage` ⇒ 真实回合内从不触发，2026-11-30 修正）。
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.double_negative_buffs(ctx.opponent_index(attacker_idx));
    }
}
/// 毒雾 — 敌方增益层数N→清除增益→施加N层中毒。
pub struct DuWuSkillEffect;
impl SkillEffect for DuWuSkillEffect {
    /// 状态技能：钩子归属见 [FenShaoLaoYinSkillEffect] 同注
    /// （旧实现写在 `apply_after_damage` ⇒ 真实回合内从不触发，2026-11-30 修正）。
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.convert_positive_buffs_to_poison(ctx.opponent_index(attacker_idx));
    }
}

/// 心灵洞悉 — 敌方星陨N层→再施加N层。
///
/// 实际实现效果（对齐 Dart `XinLingDongXiSkillEffect`）：
/// - 状态技能，读取敌方当前星陨印记层数 N，若 N > 0 则对敌方再施加 N 层星陨
/// - 星陨印记为负面印记（队伍级），施加后层数变为 2N
pub struct XinLingDongXiSkillEffect;
impl SkillEffect for XinLingDongXiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        let current = ctx.get_mark_stacks(def_idx, MarkType::Meteor);
        if current > 0 {
            ctx.add_mark(def_idx, MarkType::Meteor, current);
        }
    }
}
/// 超新星馈赠 — 2+useCount层星陨。
///
/// 实际实现效果（对齐 Dart `ChaoXinXingKuiZengSkillEffect`）：
/// - 状态技能，读取本技能累计使用次数 N，对敌方施加 `2 + N` 层星陨印记
/// - 递增使用次数（精灵绑定，换人保留）
/// - 使用次数：第1次 2 层，第2次 3 层，第3次 4 层，以此类推
pub struct ChaoXinXingKuiZengSkillEffect;
impl SkillEffect for ChaoXinXingKuiZengSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        let use_count = ctx.get_skill_use_count(attacker_idx, &skill.name);
        let stacks = ctx.battle_rules().param_i32(29, 2) + use_count;
        ctx.add_mark(def_idx, MarkType::Meteor, stacks);
        ctx.increment_skill_use_count(attacker_idx, &skill.name);
    }
}
/// 捆缚 — 敌方获得2层中毒，另授予己方1次中毒奉献。
pub struct KunFuSkillEffect;
impl SkillEffect for KunFuSkillEffect {
    /// ADR-404 D：奉献相关（规则能力声明——推断页奉献面板显隐取引擎事实，不在前端拼名单）。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::devotion(&["poison"], "fixed")]
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_status(ctx.opponent_index(attacker_idx), crate::models::status_effect::StatusType::Poison, ctx.battle_rules().param_i32(164, 2));
        ctx.add_devotion(attacker_idx, DevotionType::Bind, ctx.battle_rules().param_i32(163, 1));
    }
}

// 测试模块必须放在文件**末尾**：`rule_export::every_devotion_granting_effect_declares_capability`
// 用 `split("#[cfg(test)]").next()` 截掉测试代码后扫描 `add_devotion(` 调用点，放在中段会把
// 其后的奉献授予点一并挡掉（2026-12-01 实测：应 ≥15，插在中段时实际 11）。
#[cfg(test)]
mod chong_ming_tests {
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::BattleSide;
    use crate::models::pet_battle_state::PetBattleState;

    fn pet(name: &str, skills: &[&str]) -> PetBattleState {
        PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                skills: skills
                    .iter()
                    .map(|n| BattleSkillSpec { name: n.to_string(), ..Default::default() })
                    .collect(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        }
    }

    fn state(caster_skills: &[&str], bench_skills: &[&[&str]]) -> BattleState {
        let mut pets = vec![pet("施放者", caster_skills)];
        for (i, skills) in bench_skills.iter().enumerate() {
            pets.push(pet(&format!("替补{i}"), skills));
        }
        BattleState {
            sides: vec![
                BattleSide { pets, current_idx: 0, lives: 4, ..Default::default() },
                BattleSide { pets: vec![pet("敌方", &["撞击"])], current_idx: 0, lives: 4, ..Default::default() },
            ],
            ..Default::default()
        }
    }

    /// 协议 s034 T9：队里唯一携带者自己施放虫鸣 ⇒ +0（1 段）。
    #[test]
    fn caster_itself_is_not_counted() {
        let s = state(&["虫鸣", "大爆炸"], &[&["聚能"], &["撞击"]]);
        assert_eq!(ChongMingSkillEffect.get_conditional_hit_count_delta(&s, 0, &BattleSkillSpec::default(), 1), 0);
    }

    /// 场下队友每携带 1 个虫鸣 +1（含未上场者）。
    #[test]
    fn bench_carriers_are_counted() {
        let s = state(&["虫鸣"], &[&["虫鸣", "聚能"], &["撞击"], &["虫鸣"]]);
        assert_eq!(ChongMingSkillEffect.get_conditional_hit_count_delta(&s, 0, &BattleSkillSpec::default(), 1), 2);
    }
}
