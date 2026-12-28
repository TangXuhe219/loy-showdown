//! 合集/机制文件：承载多个技能效果注册；官方名以 skill_effect_registry.rs 与 tools/audit_engine_wiring.py F 反查表为准，勿从文件名/结构体名猜技能名。
use crate::abilities::rule_capability::RuleCapability;
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::{BattleState, Weather};
use crate::models::buff::BuffPolarity;
use crate::models::damage_result::DamageResult;
use crate::models::skill_choice::SkillChoice;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;
use super::transmission_skill_effects::slot_position;

/// 属性差分段威力加成（基础威力 60 已扣除，最高 +140 → 最终 200）。
///
/// 分段表（2026-12-26 校正，对齐官服当前 `damage_rule=38` 档位表）：
/// diff <= 0 → 0；1~30 → 20；31~60 → 40；61~90 → 60；91~120 → 80；
/// 121~150 → 90；151~180 → 100；181~210 → 110；211~240 → 120；241~270 → 130；
/// >270 → 140。旧表低档偏高（1~30 给 40、31~60 给 70、61~90 给 80），
/// 使鸣沙陷阱/闪击在中小属性差时系统性多算 10~20 点固定威力。
fn stat_diff_power_bonus(rules: &crate::balance::BattleRules, diff: i32) -> i32 {
    if diff <= 0 {
        return 0;
    }
    if diff <= rules.param_i32(770, 30) {
        return rules.param_i32(781, 20);
    }
    if diff <= rules.param_i32(782, 60) {
        return rules.param_i32(783, 40);
    }
    if diff <= rules.param_i32(784, 90) {
        return rules.param_i32(785, 60);
    }
    if diff <= rules.param_i32(786, 120) {
        return rules.param_i32(787, 80);
    }
    if diff <= rules.param_i32(788, 150) {
        return rules.param_i32(771, 90);
    }
    if diff <= rules.param_i32(772, 180) {
        return rules.param_i32(773, 100);
    }
    if diff <= rules.param_i32(774, 210) {
        return rules.param_i32(775, 110);
    }
    if diff <= rules.param_i32(776, 240) {
        return rules.param_i32(777, 120);
    }
    if diff <= rules.param_i32(778, 270) {
        return rules.param_i32(779, 130);
    }
    rules.param_i32(780, 140)
}

/// 单侧条件属性加成（特性 `get_conditional_stat_bonus*` 通道 + 骰子账本）。
///
/// 与 `trait_aware_hooks::get_conditional_stat_bonus` 同口径；供没有
/// `AbilityHooks` 句柄的技能效果在计算有效属性时复用（不能传全 0 闭包，
/// 否则会漏掉「渗透」等特性对攻防/速度的条件加成）。
fn conditional_stat_bonus_for_side(state: &BattleState, side_idx: usize, stat: &str) -> f64 {
    let Some(side) = state.sides.get(side_idx) else {
        return 0.0;
    };
    let pet = side.current_pet();
    let trait_bonus = pet
        .spec
        .trait_name
        .as_deref()
        .and_then(|name| crate::abilities::trait_registry_singleton().resolve(name))
        .map(|t| {
            use crate::abilities::r#trait::Trait;
            t.get_conditional_stat_bonus_with_state(state, side_idx, pet, stat)
        })
        .unwrap_or(0.0);
    trait_bonus + state.dice_stat_bonus(side_idx, stat)
}
/// 穿膛 — 敌方能量<=2→5倍伤害（+400%）。条件百分比威力。
pub struct ChuanTangSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChuanTangSkillEffect);
impl SkillEffect for ChuanTangSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_power_percent_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        // 敌方能量 <= 2 → +400%（最终 5 倍）
        let enemy = &state.sides[1 - attacker_idx].current_pet();
        if enemy.energy <= self.bound_rules().param_i32(45, 2) {
            self.bound_rules().param_f64(21, 4.0)
        } else {
            0.0
        }
    }
}
/// 背袭 — 敌方能量=0→20倍伤害（+1900%）。条件百分比威力。
pub struct BeiXiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BeiXiSkillEffect);
impl SkillEffect for BeiXiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_power_percent_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        // 敌方能量 == 0 → +1900%（最终 20 倍）
        let enemy = &state.sides[1 - attacker_idx].current_pet();
        if enemy.energy == 0 {
            self.bound_rules().param_f64(169, 19.0)
        } else {
            0.0
        }
    }
}
/// 色散目标是否「混血精灵」。
///
/// 语义真源 = 官方术语表 `desc_3015 混血精灵`：
/// 「非本系血脉的精灵，包括非本系的系别血脉、首领血脉、奇异血脉、污染血脉等。」
/// （**不是**「双属性」；2026-12-15 数据卡 §7.8：28 条色散案按本判定 17 混血≈1.50× /
/// 11 本系≈1.00×，旧 `types.len()>=2` 实现与官方文本冲突）。
///
/// - 系别血脉（`bloodline_type == "type"`）：`bloodline_element` 不在自身 `types` ⇒ 混血；
/// - 首领/非系别血脉类型 ⇒ 混血（奇异/污染等以 `type` + 特殊元素传入时亦因元素不在自身属性命中）；
/// - 血脉字段缺失（旧快照/未注入）⇒ 无法证明非本系，按「不是混血」处理（L1-019 未知不猜；
///   旧 `types.len()>=2` 启发式把双属性本系/无血脉目标误判混血：374887 T17 智辉章脑
///   electric/light 血脉缺失，引擎 161 vs 观测 107 = 无 +50%）。
fn is_mixed_bloodline_target(pet: &crate::models::pet_battle_state::PetBattleState) -> bool {
    let spec = &pet.spec;
    match spec.bloodline_type.as_deref() {
        Some("type") => match spec.bloodline_element.as_deref() {
            Some(element) if !element.is_empty() => !spec.types.iter().any(|t| t == element),
            _ => false,
        },
        Some(_) => true,
        None => false,
    }
}

/// 色散 — 敌方混血（非本系血脉）→+50%伤害。条件百分比威力。
pub struct SeSanSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub SeSanSkillEffect);
impl SkillEffect for SeSanSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_power_percent_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        // 敌方为混血精灵（非本系血脉）→ +50%
        let enemy = &state.sides[1 - attacker_idx].current_pet();
        if is_mixed_bloodline_target(enemy) {
            self.bound_rules().param_f64(74, 0.5)
        } else {
            0.0
        }
    }
}
/// 离子震荡 — 3号位+40威力。条件固定威力。
///
/// 官方文本：本技能位于 3 号位时威力 +40、传动 1。号位按**运行时槽位顺序**
/// `skill_slot_order`（传动后位置，与钢铁洪流/传感器一致；见数据卡 §7.3/§7.8）。
pub struct LiZiZhenDangSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LiZiZhenDangSkillEffect);
impl SkillEffect for LiZiZhenDangSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 3号位（运行时槽位索引 2）→ +40
        if crate::balance::matches_slot(slot_position(state, attacker_idx, skill), self.bound_rules().param_i32(870, 4)) {
            self.bound_rules().param_i32(173, 40)
        } else {
            0
        }
    }
}
/// 砂石冲撞 — 敌方本回合换人→自己物防+100%。攻击后效果。
///
/// 实际实现效果（对齐 Dart `ShaShiChongZhuangSkillEffect`）：
/// - 伤害结算后检查敌方本回合是否换人（[BattleState::switched_in_this_turn] 含敌方索引）
/// - 满足条件则对自己施加物防 +10 层（每层 +10%，共 +100%），写入 buffs（换人清除）
pub struct ShaShiChongZhuangSkillEffect;
impl SkillEffect for ShaShiChongZhuangSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 敌方本回合换人 → 自己物防+100%（+10层）
        if ctx.side_switched_in_this_turn(defender_idx) {
            ctx.apply_buff(attacker_idx, "defense", ctx.battle_rules().param_i32(268, 10));
        }
    }
}
/// 石锁 — 敌方3回合无法主动换人。攻击后效果。
pub struct ShiSuoSkillEffect;
impl SkillEffect for ShiSuoSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.set_switch_lock(ctx.opponent_index(attacker_idx), ctx.battle_rules().param_i32(285, 3));
    }
}
/// 欺诈契约 — 与敌方交换增益和减益。状态技能。
///
/// 实际实现效果（对齐 Dart `QiZhaQiYueSkillEffect`）：
/// - 交换双方当前精灵的 [PetBattleState::buffs]（常规增益/减益）与
///   [PetBattleState::permanent_buffs]（换人不清除的永久增益）
/// - 不交换：trait_buffs（特性增益）、status_effects（异常状态）、skill_overrides 等
pub struct QiZhaQiYueSkillEffect;
impl SkillEffect for QiZhaQiYueSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 与敌方交换常规增益/减益 + 永久增益
        ctx.swap_buffs_with_opponent(attacker_idx);
    }
}
/// 恶念交换 — 与敌方交换生命比例。状态技能。
///
/// 实际实现效果（对齐 Dart `ENianJiaoHuanSkillEffect`）：
/// - 计算双方当前生命比例后互换：新 HP = 对方比例 × 自己 maxHp（向下取整，至少 1）
pub struct ENianJiaoHuanSkillEffect;
impl SkillEffect for ENianJiaoHuanSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 双方生命比例互换
        let def_idx = ctx.opponent_index(attacker_idx);
        let atk_max = ctx.get_max_hp(attacker_idx);
        let def_max = ctx.get_max_hp(def_idx);
        if atk_max <= 0 || def_max <= 0 {
            return;
        }
        let atk_ratio = ctx.get_current_hp(attacker_idx) as f64 / atk_max as f64;
        let def_ratio = ctx.get_current_hp(def_idx) as f64 / def_max as f64;
        ctx.set_hp_to_ratio(attacker_idx, def_ratio);
        ctx.set_hp_to_ratio(def_idx, atk_ratio);
    }
}
/// 冬至 — 天气改为雪天（暴风雪），持续8回合。状态技能。
pub struct DongZhiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DongZhiSkillEffect);
impl SkillEffect for DongZhiSkillEffect {
    crate::balance::bind_handler!();
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_weather(Weather::Snow, ctx.battle_rules().param_i32(66, 8));
    }

    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::Weather {
            weather: "snow".to_string(),
            duration: self.bound_rules().param_i32(66, 8),
            speed_order: "normal".to_string(),
        }]
    }
}
/// 沙涌 — 天气改为沙暴，持续8回合。状态技能。
pub struct ShaYongSkillEffect;
impl SkillEffect for ShaYongSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_weather(Weather::Sandstorm, ctx.battle_rules().param_i32(272, 8));
    }
}
/// 落雨 — 天气改为雨天，持续8回合。状态技能。
pub struct LuoYuSkillEffect;
impl SkillEffect for LuoYuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_weather(Weather::Rain, ctx.battle_rules().param_i32(193, 8));
    }
}
/// 假冒 — 自己生命比例变为敌方比例。状态技能。
pub struct JiaMaoSkillEffect;
impl SkillEffect for JiaMaoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        let def_ratio = ctx.get_current_hp(def_idx) as f64 / ctx.get_max_hp(def_idx) as f64;
        ctx.set_hp_to_ratio(attacker_idx, def_ratio);
    }
}
/// 过载回路 — 自己脱离战场，回合末返场。状态技能。
///
/// 实际实现效果（对齐 Dart `GuoZaiHuiLuSkillEffect`）：
/// - 设置三个标记：pending_detached_switch_out（分离式脱离，由引擎技能阶段末检测）、
///   is_off_field（脱离期间状态 tick/天气跳过 + 供"远程访问"检测）、
///   pending_return_this_turn（回合末返场，turn_end_phase_resolver 已消费）
/// - 附带：下回合所选技能使用次数+1（pending_skill_usage_bonus_next_turn）
/// - TODO: Rust 引擎 skill_phase_resolver 尚未消费 pending_detached_switch_out
///   （完整下场流程未接入）；回合末返场已由 _apply_pending_return 处理
pub struct GuoZaiHuiLuSkillEffect;
impl SkillEffect for GuoZaiHuiLuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.mark_detached_switch_out_return(attacker_idx);
    }
}
/// 远程访问 — 强制敌方脱离中的精灵返场。状态技能。
///
/// 实际实现效果（对齐 Dart `YuanChengFangWenSkillEffect`）：
/// - 敌方处于脱离状态（is_off_field）时，清除 is_off_field 与 pending_return_this_turn，
///   强制立即返场（不等回合末）
/// - 敌方未脱离时无效果
pub struct YuanChengFangWenSkillEffect;
impl SkillEffect for YuanChengFangWenSkillEffect {
    fn forces_enemy_return(&self) -> bool {
        true
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 反脱离：清除敌方脱离/返场标记，强制返场
        ctx.force_return_enemy(attacker_idx);
    }
}
/// 闪击 — 速度差分段加成（基础60，最高200）。条件固定威力。
pub struct ShanJiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShanJiSkillEffect);
impl SkillEffect for ShanJiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        // 自己速度 - 敌方速度（含能力等级、特性条件加成与骰子后的有效值）按分段表加成
        let own = state.sides[attacker_idx]
            .current_pet()
            .effective_stats(&|stat| conditional_stat_bonus_for_side(state, attacker_idx, stat))
            .speed;
        let enemy = state.sides[1 - attacker_idx]
            .current_pet()
            .effective_stats(&|stat| conditional_stat_bonus_for_side(state, 1 - attacker_idx, stat))
            .speed;
        stat_diff_power_bonus(self.bound_rules(), own - enemy)
    }
}
/// 鸣沙陷阱 — 物防差分段加成（基础60，最高200）。条件固定威力。
pub struct MingShaXianJingSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub MingShaXianJingSkillEffect);
impl SkillEffect for MingShaXianJingSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        // 自己物防 - 敌方物防（含能力等级、特性条件加成与骰子后的有效值）按分段表加成。
        // ADR-571 D32：条件比较用线性负向倍率（257586 T18：守方物防 -8 层应按
        // 175×0.2=35 计，倒数口径 97 会使差档偏低 20 固定威力）。
        let own = state.sides[attacker_idx]
            .current_pet()
            .effective_stats_linear_negative(&|stat| {
                conditional_stat_bonus_for_side(state, attacker_idx, stat)
            })
            .defense;
        let enemy = state.sides[1 - attacker_idx]
            .current_pet()
            .effective_stats_linear_negative(&|stat| {
                conditional_stat_bonus_for_side(state, 1 - attacker_idx, stat)
            })
            .defense;
        stat_diff_power_bonus(self.bound_rules(), own - enemy)
    }
}
/// 充分燃烧 — 敌方灼烧层数×2+立即触发1次灼烧伤害。状态技能。
pub struct ChongFenRanShaoSkillEffect;
impl SkillEffect for ChongFenRanShaoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.double_burn_stacks(ctx.opponent_index(attacker_idx));
    }
}
/// 魔能爆：预览读取可用能量，执行按本次实际支付的能量查表。
pub struct MoNengBaoSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub MoNengBaoSkillEffect);
impl SkillEffect for MoNengBaoSkillEffect {
    crate::balance::bind_handler!();
    fn spends_all_energy(&self) -> bool { true }

    fn get_conditional_fixed_power_bonus(
        &self, state: &BattleState, side: usize, skill: &BattleSkillSpec,
    ) -> i32 {
        self.fixed_bonus_after_payment(state, side, skill, state.sides[side].current_pet().energy)
    }

    fn fixed_bonus_after_payment(
        &self, _state: &BattleState, _side: usize, _skill: &BattleSkillSpec, paid: i32,
    ) -> i32 {
        // https://rocoduel.com/zh/skill/mana-burst 表值是**固定威力加成**，与技能基础
        // 威力 1 相加（旧实现多减 skill.power，总额少 1：434203 T3/T4、173209 T16
        // 观测分别需 power156/46/156，引擎155/45/155 → 270/78/474 vs 272/80/477）。
        [self.bound_rules().param_i32(544, 45),self.bound_rules().param_i32(545, 70),self.bound_rules().param_i32(547, 90),self.bound_rules().param_i32(548, 110),self.bound_rules().param_i32(549, 135),self.bound_rules().param_i32(550, 155),self.bound_rules().param_i32(551, 165),self.bound_rules().param_i32(552, 180),self.bound_rules().param_i32(553, 190),self.bound_rules().param_i32(554, 200),self.bound_rules().param_i32(546, 210)][paid.clamp(0, 10) as usize]
    }
}
/// 杠杆置换 — 回复2能量+交换当前槽位左右两侧的技能槽位。状态技能。
///
/// 实际实现效果（对齐 Dart `GangGanZhiHuanSkillEffect`）：
/// - 回复 2 能量（不超过 energy_cap）
/// - 交换 skill_slot_order 中左右两侧槽位：2号位（位置1）交换1号位与3号位；
///   3号位（位置2）交换2号位与4号位；1/4号位无左右两侧，不交换
pub struct GangGanZhiHuanSkillEffect;
impl SkillEffect for GangGanZhiHuanSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        // 1. 回复2能量
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(98, 2));
        // 2. 交换当前技能左右两侧的技能槽位
        ctx.swap_skill_slots_around_skill(attacker_idx, &skill.name);
    }
}
/// 骗局 — 能量不足时消耗5%最大生命代替1能量。能量不足钩子。
///
/// 实际实现效果（对齐 Dart `PianJuSkillEffect`）：
/// - 触发时机：引擎能量不足检查（pet.energy < effective_cost）时，
///   先查特性钩子（AbilityHooks.on_energy_shortfall），未处理再查本技能效果
/// - 替代逻辑：每缺少 1 点能量，消耗 5% 最大 HP（shortfall × 5% × maxHp，
///   基于 maxHp 与"石头大餐"特性一致），仅扣 HP 不修改能量——
///   引擎随后将 effective_cost 调整为当前能量正常扣除
/// - 返回 true 表示已用 HP 替代缺口能量；若 HP 支付致濒死（take_damage
///   将 fainted 置位），引擎检查 pet.fainted 后跳过技能（不释放）
/// - 瞬时效果，无持久状态（不写入 traitBuffs / buffs）
pub struct PianJuSkillEffect;

impl PianJuSkillEffect {
    /// 每点能量对应的最大 HP 消耗比例（对齐 Dart `_hpCostPerEnergy`）。
    const HP_COST_PER_ENERGY: f64 = 0.05;
}

impl SkillEffect for PianJuSkillEffect {
    fn on_energy_shortfall(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
        effective_cost: i32,
        shortfall: i32,
    ) -> bool {
        let max_hp = ctx.get_max_hp(attacker_idx);
        let hp_cost = (max_hp as f64 * ctx.battle_rules().param_f64(203, Self::HP_COST_PER_ENERGY) * shortfall as f64).floor() as i32;
        let hp_before = ctx.get_current_hp(attacker_idx);
        // 仅扣 HP 替代缺口能量，不修改 energy——
        // 引擎后续将 effective_cost 调整为当前能量正常扣除
        ctx.damage_current_pet(attacker_idx, hp_cost);
        let hp_after = ctx.get_current_hp(attacker_idx);
        ctx.add_log(format!(
            "  [{}] 能量不足（当前:{}, 需要:{}, 缺口:{}），消耗 {} 点生命代替能量（{}→{}/{}），技能继续执行",
            skill.name,
            ctx.get_energy(attacker_idx),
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
/// 龙吟 — 蓄力后双攻+150%、速度+80。蓄力技能。
///
/// 实际实现效果（对齐 Dart `LongYinSkillEffect`）：
/// - 蓄力流程（蓄力开始扣能量/释放能耗绝对0）由引擎 is_charge_skill 自动处理
/// - 释放时（apply_status_effect）施加 buff：
///   * 物攻 +150% = +15 层（每层 +10%）
///   * 魔攻 +150% = +15 层（每层 +10%）
///   * 速度 +80 = +8 层（每层 +10 固定值）
/// - buff 写入 buffs，换人时由 clear_default_buffs 清除
pub struct LongYinSkillEffect;
impl SkillEffect for LongYinSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 双攻+150%（+15层）+ 速度+80（+8层）
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(187, 15));
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(188, 15));
        ctx.apply_buff(attacker_idx, "speed", ctx.battle_rules().param_i32(189, 8));
    }
}
/// 怨力打击 — 蓄力期间受击累积敌方最终威力，释放时威力=累积×3-1。蓄力技能。
///
/// 实际实现效果（对齐 Dart `YuanLiDaJiSkillEffect`）：
/// - 蓄力期间（charging_skill_index 指向怨力打击）每次受到攻击技能伤害后，
///   将该技能最终威力（result.final_power）累加到 charged_enemy_power_accumulated
/// - 释放时固定威力加成 = 累积 × 3 - 1（基础威力 1 已含在 skill.power 中，避免重复）
/// - 释放后（apply_after_damage / apply_on_defeat_enemy）清空累积；换人时由
///   clear_trait_buffs 清空
pub struct YuanLiDaJiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YuanLiDaJiSkillEffect);
impl SkillEffect for YuanLiDaJiSkillEffect {
    crate::balance::bind_handler!();
    fn on_after_taken_damage(
        &self,
        ctx: &mut dyn EffectContext,
        defender_idx: usize,
        own_skill: &BattleSkillSpec,
        _attacker_idx: usize,
        _used_skill: &BattleSkillSpec,
        result: &DamageResult,
    ) {
        // 蓄力期间受击 → 累积敌方技能最终威力
        ctx.accumulate_charged_power_if_charging(defender_idx, &own_skill.name, result.final_power);
    }

    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        // 释放时固定威力加成 = 累积 × 3 - 1（累积为 0 或 None 时返回 0，仅基础威力 1）
        let pet = &state.sides[attacker_idx].current_pet();
        match pet.charged_enemy_power_accumulated {
            Some(acc) if acc > 0 => acc * self.bound_rules().param_i32(429, 3) - 1,
            _ => 0,
        }
    }

    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 释放后（防守方存活）清空累积
        ctx.clear_charged_enemy_power_accumulated(attacker_idx);
    }

    fn apply_on_defeat_enemy(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 释放后（击败防守方，apply_after_damage 不调用）清空累积
        ctx.clear_charged_enemy_power_accumulated(attacker_idx);
    }
}
/// 架势 — 回复20%最大生命+设置下次技能免蓄力。蓄力技能。
///
/// 实际实现效果（对齐 Dart `JiaShiSkillEffect`）：
/// - 回复 20% maxHp（由 heal 封顶到 maxHp）
/// - 设置 next_skill_no_charge = true（一次性标志，下次技能释放时由引擎消费，
///   跳过蓄力阶段直接释放）
/// - 架势本身 is_charge_skill=0（无需蓄力，直接释放状态效果）
pub struct JiaShiSkillEffect;
impl SkillEffect for JiaShiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 回复 20% maxHp
        let heal = (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(46, 0.20)) as i32;
        ctx.heal(attacker_idx, heal);
        // 设置下次技能免蓄力
        ctx.set_pending_no_charge_next_skill(attacker_idx);
    }
}
/// 感电 — 每离场1次使用次数永久+1。独立技能。
///
/// 实际实现效果（对齐 Dart `GanDianSkillEffect`）：
/// - on_initial_entry：首次入场（has_initially_entered 未标记）不算离场，仅做标记；
///   离场后再次入场 → 离场次数（gan_dian_leave_count）+1（使用次数永久+1，跨换人保留）
/// - get_extra_use_count：返回离场次数作为额外释放次数（引擎每次独立结算，
///   可逐次触发致命判定）
/// - TODO: Rust 引擎技能阶段尚未调用 get_extra_use_count（额外释放机制未接入）
pub struct GanDianSkillEffect;
impl SkillEffect for GanDianSkillEffect {
    fn on_initial_entry(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _own_skill: &BattleSkillSpec,
        _entry_turn: i32,
    ) {
        // 首次入场不算离场；再次入场离场次数+1
        ctx.on_gan_dian_entry(side_idx);
    }

    fn get_extra_use_count(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        // 额外释放次数 = 离场次数
        state.sides[attacker_idx].current_pet().gan_dian_leave_count
    }
}
/// 漫反射 — 每种系别至多1个技能，威力+35。独立技能。
///
/// 实际实现效果（对齐 Dart `ManFanSheSkillEffect`）：
/// - 释放时遍历携带的攻击技能（is_attack），按系别（r#type）去重，
///   每种系别至多选取 1 个攻击技能（遍历顺序中的第一个）
/// - 为每个选中的攻击技能永久威力 +35（persistent_power_bonuses，按技能名存储，
///   下场不清除；多次使用可叠加）
/// - 漫反射自身是状态技能，不参与增益
pub struct ManFanSheSkillEffect;
impl SkillEffect for ManFanSheSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        // 每种系别至多 1 个攻击技能，永久威力+35
        ctx.add_persistent_power_to_attack_skills_by_type(attacker_idx, ctx.battle_rules().param_i32(200, 35));
    }
}
/// 隐藏条款 — 与敌方交换携带的技能。独立技能。
///
/// 官方文本（种子库）：「与敌方交换携带的技能。」
///
/// 实现（DBT-ENGINE-015；2026-09-25 首版 / 2026-11-07·09 二轮号位修订）：
/// **整份携带列表逐号位互换**（含「隐藏条款」自身；读取双方**当前**列表 ⇒ 基准 = 当前
/// 号位排布，含传动/既有覆写结果），**双方槽数可不等**（「只带一个隐藏条款、其余槽位留空」
/// 是实机玩法——交换后敌方只剩「隐藏条款」）。
/// **位置锁定技能（锁芯/主轴「此技能位置不会改变」）**：锁定方保留自己的技能，**对方该
/// 号位变空**；**接收方该号位锁定 ⇒ 换来的技能直接丢弃、不顺延**（用户 2026-11-09 确认，
/// 例：敌方只带隐藏条款 + 我方 0 号位主轴 ⇒ 隐藏条款双方都拿不到）。
/// 整场持续（pet 级，换人后新精灵不继承）；传动（1.8）读 `carried_skills()`（覆写感知）。
/// 已知近似：号位中段「变空」以紧凑列表表达，后续技能序号前移（DBT-ENGINE-042）。
/// 此前实现的槽位键 `permanent_skill_replacements` 写入**无消费方**（净效果为零）。
pub struct YinCangTiaoKuanSkillEffect;
impl SkillEffect for YinCangTiaoKuanSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        if ctx.swap_carried_skills_with_opponent(attacker_idx) {
            ctx.add_log(
                "    [隐藏条款] 双方携带技能已按号位交换（位置锁定技能保留，整场）"
                    .to_string(),
            );
        }
    }
}
/// Turn-scoped replacement: even overhealing is converted to damage.
pub struct WeiZaoZhangDanSkillEffect;
impl SkillEffect for WeiZaoZhangDanSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker: usize, _: &BattleSkillSpec) {
        let target = ctx.opponent_index(attacker);
        ctx.add_trait_buff(target, "伪造账单", ctx.battle_rules().param_i32(710, 1));
    }
}
/// 借用 — 回合开始时变形为随机技能。技能复制。
///
/// 实际实现效果（对齐 Dart `JieYongSkillEffect`）：
/// - on_turn_start：从己方队伍其他精灵的技能（含阵亡，排除通用技能与自身）中
///   随机选一个，写入 skill_morphs（key = spec.skills 索引）
/// - 本回合生效，回合末清空，下回合重新变形；1/12 概率判定避免连续变形为同一技能
pub struct JieYongSkillEffect;
impl SkillEffect for JieYongSkillEffect {
    fn on_turn_start(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _turn: i32,
    ) {
        // 回合开始变形为随机己方其他精灵的技能
        ctx.morph_skill_from_teammates(side_idx, &own_skill.name);
    }
}
/// 取念 — 回合开始时变形为随机技能。技能复制。
///
/// 实际实现效果（对齐 Dart `QuNianSkillEffect`）：
/// - on_turn_start：先从敌方精灵中按 1/N 概率随机选一只（概率均等），
///   再从该精灵技能中随机选一个（排除通用技能与自身），写入 skill_morphs
/// - 同时写入 skill_overrides.cost_delta = -2（本次使用能耗-2）
/// - 本回合生效，回合末清空；1/12 概率判定避免连续变形为同一技能
pub struct QuNianSkillEffect;
impl SkillEffect for QuNianSkillEffect {
    fn on_turn_start(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _turn: i32,
    ) {
        // 回合开始变形为随机敌方精灵的技能（能耗-2）
        ctx.morph_skill_from_enemy_team(side_idx, &own_skill.name);
    }
}
/// 复写 — 回合开始时变形为随机技能。技能复制。
///
/// 实际实现效果（对齐 Dart `FuXieSkillEffect`）：
/// - on_turn_start：从当前精灵技能池（state.skill_pools[spec.id]）中随机选一个
///   未携带的技能（按 name 去重，排除通用技能与自身），写入 skill_morphs
/// - 同时写入 skill_overrides.cost_delta = -2（本次使用能耗-2）
/// - 本回合生效，回合末清空；1/12 概率判定避免连续变形为同一技能
pub struct FuXieSkillEffect;
impl SkillEffect for FuXieSkillEffect {
    fn on_turn_start(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _turn: i32,
    ) {
        // 回合开始变形为技能池中随机未携带技能（能耗-2）
        ctx.morph_skill_from_skill_pool(side_idx, &own_skill.name);
    }
}
/// 体重挡位（对齐 Dart _weightTier）。
/// <4→0, 4~13→1, 14~29→2, 30~59→3, 60~119→4, 120~→5
fn weight_tier(rules: &crate::balance::BattleRules, weight: f64) -> usize {
    if weight < rules.param_f64(194, 4.0) {
        0
    } else if weight < rules.param_f64(195, 14.0) {
        1
    } else if weight < rules.param_f64(196, 30.0) {
        2
    } else if weight < rules.param_f64(197, 60.0) {
        3
    } else if weight < rules.param_f64(198, 120.0) {
        4
    } else {
        5
    }
}

/// 体重差挡位（对齐 Dart _weightDiffTier）。
/// 0~10→0, 11~20→1, 21~30→2, 31~60→3, 61~100→4, 101~→5
fn weight_diff_tier(rules: &crate::balance::BattleRules, diff: f64) -> usize {
    if diff <= rules.param_f64(204, 10.0) {
        0
    } else if diff <= rules.param_f64(190, 20.0) {
        1
    } else if diff <= rules.param_f64(191, 30.0) {
        2
    } else if diff <= rules.param_f64(192, 60.0) {
        3
    } else if diff <= rules.param_f64(193, 100.0) {
        4
    } else {
        5
    }
}
/// 以重制重 — 基于精灵体重计算威力（6挡位）。体重批次。
pub struct YiZhongZhiZhongSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YiZhongZhiZhongSkillEffect);
impl SkillEffect for YiZhongZhiZhongSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 敌方体重越高威力越高（替换语义：delta = 挡位威力 - 基础威力）。
        // 挡位威力表（敌方体重）：<4→80, 4~13→90, 14~29→100, 30~59→120, 60~119→140, 120~→160。
        let tier_powers = [self.bound_rules().param_i32(723, 80), self.bound_rules().param_i32(724, 90), self.bound_rules().param_i32(725, 100), self.bound_rules().param_i32(726, 120), self.bound_rules().param_i32(727, 140), self.bound_rules().param_i32(728, 160)];
        let defender = state.sides[1 - attacker_idx].current_pet();
        match defender.spec.weight {
            None => 0, // 数据未注入，降级使用基础威力（对齐 Dart）
            Some(w) => {
                let tier = weight_tier(self.bound_rules(), w);
                tier_powers[tier] - skill.power
            }
        }
    }
}
/// 吨位压制 — 基于精灵体重计算威力（6挡位）。体重批次。
pub struct DunWeiYaZhiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DunWeiYaZhiSkillEffect);
impl SkillEffect for DunWeiYaZhiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 敌方体重越低威力越高（与以重制重相反）。
        // 挡位威力表（敌方体重）：<4→160, 4~13→140, 14~29→120, 30~59→100, 60~119→90, 120~→80。
        let tier_powers = [self.bound_rules().param_i32(599, 160), self.bound_rules().param_i32(600, 140), self.bound_rules().param_i32(601, 120), self.bound_rules().param_i32(602, 100), self.bound_rules().param_i32(603, 90), self.bound_rules().param_i32(604, 80)];
        let defender = state.sides[1 - attacker_idx].current_pet();
        match defender.spec.weight {
            None => 0, // 数据未注入，降级使用基础威力（对齐 Dart）
            Some(w) => {
                let tier = weight_tier(self.bound_rules(), w);
                tier_powers[tier] - skill.power
            }
        }
    }
}
/// 砂糖弹球 — 基于精灵体重计算威力（6挡位）。体重批次。
pub struct ShaTangTanQiuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShaTangTanQiuSkillEffect);
impl SkillEffect for ShaTangTanQiuSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 双方体重差越大威力越高。
        // 挡位威力表（|己方-敌方|）：0~10→20, 11~20→40, 21~30→60, 31~60→80, 61~100→100, 101~→120。
        let tier_powers = [self.bound_rules().param_i32(667, 20), self.bound_rules().param_i32(668, 40), self.bound_rules().param_i32(669, 60), self.bound_rules().param_i32(670, 80), self.bound_rules().param_i32(671, 100), self.bound_rules().param_i32(672, 120)];
        let attacker = state.sides[attacker_idx].current_pet();
        let defender = state.sides[1 - attacker_idx].current_pet();
        match (attacker.spec.weight, defender.spec.weight) {
            (Some(mw), Some(ew)) => {
                let diff = (mw - ew).abs();
                let tier = weight_diff_tier(self.bound_rules(), diff);
                tier_powers[tier] - skill.power
            }
            _ => 0, // 任一方未注入，降级
        }
    }
}
/// 疾风连袭 — 释放所有已释放过的迅捷技能，动态能耗。迅捷批次。
///
/// 实际实现效果（对齐 Dart）：
/// - 动态能耗：get_conditional_cost_delta 返回
///   （已释放迅捷技能能耗和 / 2 + 使用次数）
/// - 额外释放：get_extra_skill_releases 返回 released_swift_skill_names
///   中记录的迅捷技能索引（排除自身避免递归），并递增使用次数
/// - 引擎逐个递归释放（不扣能量，is_extra_swift_release 标志）
pub struct JiFengLianXiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JiFengLianXiSkillEffect);
impl SkillEffect for JiFengLianXiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = &state.sides[attacker_idx].current_pet();
        let swift_cost_sum: i32 = pet.swift_history().map(|(_, s)| s.energy_cost).sum();
        // 额外能耗 = 迅捷技能能耗和 / 2（向下取整）+ 使用次数
        let extra_cost = swift_cost_sum / self.bound_rules().param_i32(131, 2) + pet.ji_feng_lian_xi_use_count;
        if extra_cost > 0 {
            crate::engine::skill_phase_resolver::log_swift_dynamic_cost(extra_cost, swift_cost_sum, pet.ji_feng_lian_xi_use_count);
        }
        extra_cost
    }

    // Replay is resolved by skill identity, not the current occupants of old slots.
}
/// 叠加态 — 随机16层属性增益。巧变批次。
///
/// 实际实现效果（ADR-571 D31）：16 层各自在 5 项属性（物攻/魔攻/物防/魔防/速度）
/// 中独立随机 +1，可重复。回放若带有协议观测结果（`_obs_roll_*` 覆盖键，值为
/// 本回合该项最终带符号层数），优先精确消费观测值并移除键；无观测才回退
/// 引擎伪随机 16 次独立 5 选 1（仅结构一致，实际随机结果不保证与对局一致）。
pub struct DieJiaTaiSkillEffect;
impl SkillEffect for DieJiaTaiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let stats = ["attack", "magicAttack", "defense", "magicDefense", "speed"];
        let mut observed_applied = false;
        for stat in stats {
            let key = format!(
                "{}{}",
                crate::protocol_effects::OBS_RANDOM_STAT_ROLL_PREFIX,
                stat
            );
            let delta = ctx.get_trait_buff_stacks(attacker_idx, &key);
            if delta != 0 {
                ctx.apply_buff(attacker_idx, stat, delta);
                ctx.remove_trait_buff(attacker_idx, &key);
                observed_applied = true;
            }
        }
        if observed_applied {
            return;
        }
        for i in 0..ctx.battle_rules().param_i32(589, 16) {
            let idx = (ctx.pseudo_seed(0x51A0_000B ^ i as u64) % 5) as usize;
            ctx.apply_buff(attacker_idx, stats[idx], ctx.battle_rules().param_i32(590, 1));
        }
    }
}
/// 过山车：按队伍顺序将携带技能循环后移一格，保留每只精灵的携带数量。
pub struct GuoShanCheSkillEffect;
impl SkillEffect for GuoShanCheSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let mut team: Vec<_> = (0..ctx.get_side_pet_count(attacker_idx))
            .map(|i| ctx.transmission_loadout(attacker_idx, i))
            .collect();
        // 以首格为交换点，逐格交换即可右移一格，无需复制每个技能两次。
        let mut slots = team.iter_mut().flat_map(|moves| moves.iter_mut().take(4))
            .filter(|s| !s.is_common && s.name != "聚能");
        let Some(first) = slots.next() else { return };
        for next in slots {
            std::mem::swap(first, next);
        }
        for (i, moves) in team.into_iter().enumerate() {
            if !moves.is_empty() {
                ctx.set_carried_skills_override(attacker_idx, i, moves);
            }
        }
    }
}
/// 天光 — 系别随天气变化。天气批次。
///
/// 实际实现效果（对齐 Dart `TianGuangSkillEffect`）：
/// - [get_conditional_type] 按当前天气返回覆盖系别，用于属性克制判定：
///   无天气 → 返回 None（保持原始光系）；雪天 → 冰系；沙暴 → 地系；
///   雨天 → 水系；雷鸣 → 电系。
/// - 仅影响 typeModifier，不改变技能威力/能耗/类别等属性。
pub struct TianGuangSkillEffect;
impl SkillEffect for TianGuangSkillEffect {
    fn get_conditional_type(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> Option<String> {
        match state.weather {
            Weather::None => None,        // 无天气：保持光系（原始系别）
            Weather::Snow => Some("ice".to_string()),        // 雪天 → 冰系
            Weather::Sandstorm => Some("ground".to_string()), // 沙暴 → 地系
            Weather::Rain => Some("water".to_string()),      // 雨天 → 水系
            Weather::Thunder => Some("electric".to_string()), // 雷鸣 → 电系
            Weather::Dreamland => None,  // 霞光梦境（S5）：无系别加成，保持光系
        }
    }
}
/// 折射 — 造成魔伤后，遍历攻击者携带技能的系别，对每种系别施加对应效果。
///
/// 实际实现效果（对齐 Dart `ZheSheSkillEffect`）：
/// - 攻击后按攻击者当前精灵携带技能的不同系别各触发 1 次对应效果（同系别不叠加）：
///   我方增益 9 种（光→魔攻+30%、水→全技能能耗-1、电→速度+20、草→回复15%、
///   普通→威力+10、翼→连击+1、武→物攻+30%、机械→物防+30%、恶→吸血+30%），
///   对手效果 9 种（火→4层灼烧、幻→1层星陨、冰→2层冻结、虫→物防-40%、
///   龙→魔防-40%、幽→能量-2、萌→双攻-30%、毒→2层中毒、地→速度-40+连击-2）。
/// - 携带技能来源：`carried_skills_override ?? spec.skills`（对齐 Dart runtimeSkills，
///   经 [EffectContext::get_carried_skills] 读取）。
/// - 通道说明：
///   * 能力等级类（光/电/草/普通/武/机械/虫/龙/萌/地）走 [EffectContext::apply_buff]；
///   * 能耗/连击类（水/翼/地）写入 trait_buff "costReduction"/"hitCount"，
///     已被引擎聚合消费（skill_phase_resolver 能耗修正 / 连击数修正）；
///   * 吸血（恶）走正类 typed buff 通道 `apply_buff("vampirism")`，
///     life_steal_rate 的 Typed Vampirism 臂直接消费（+10%/层；
///     对齐 Dart refraction_skill_effect.dart:159-162，CORR-BATTLE-012 修正：
///     原写 trait_buffs["vampirism"] 无任何消费方）。
pub struct ZheSheSkillEffect;
impl SkillEffect for ZheSheSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 收集攻击者当前精灵携带技能的所有不同系别（同系别只触发 1 次，不叠加）
        let pet_idx = ctx.get_current_pet_idx(attacker_idx);
        let carried_types: std::collections::HashSet<String> = ctx
            .get_carried_skills(attacker_idx, pet_idx)
            .iter()
            .map(|s| s.r#type.clone())
            .collect();

        for ty in carried_types {
            apply_zhe_she_effect_for_type(ctx, attacker_idx, defender_idx, &ty);
        }
    }
}

/// 对指定系别施加折射效果（对齐 Dart `_applyEffectForType` 的 18 种系别效果）。
fn apply_zhe_she_effect_for_type(
    ctx: &mut dyn EffectContext,
    attacker_idx: usize,
    defender_idx: usize,
    r#type: &str,
) {
    match r#type {
        // ── 我方增益（9 种）──
        "light" => ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(744, 3)), // 光系：魔攻+30%（3层）
        "water" => {
            // 水系：全技能能耗-1（写入 "costReduction"，每层 -1，引擎能耗计算已消费）
            let amount = ctx.battle_rules().param_i32(745, 1);
            accumulate_trait_buff(ctx, attacker_idx, "costReduction", amount);
        }
        "electric" => ctx.apply_buff(attacker_idx, "speed", ctx.battle_rules().param_i32(763, 2)), // 电系：速度+20（2层）
        "grass" => {
            // 草系：回复15%最大生命（Dart 为 maxHp * 15 ~/ 100，整数截断）
            let heal = (ctx.get_max_hp(attacker_idx) * ctx.battle_rules().param_i32(762, 15)) / 100;
            ctx.heal(attacker_idx, heal);
        }
        "normal" => ctx.apply_buff(attacker_idx, "power", ctx.battle_rules().param_i32(764, 1)), // 普通系：威力+10（1层）
        "flying" => {
            // 翼系：连击技能连击+1（写入 "hitCount"，每层 +1，引擎连击计算已消费，仅连击技能生效）
            let amount = ctx.battle_rules().param_i32(746, 1);
            accumulate_trait_buff(ctx, attacker_idx, "hitCount", amount);
        }
        "fighting" => ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(747, 3)), // 武系：物攻+30%（3层）
        "machine" => ctx.apply_buff(attacker_idx, "defense", ctx.battle_rules().param_i32(748, 3)), // 机械系：物防+30%（3层）
        "dark" => {
            // 恶系：吸血+30%（对齐 Dart refraction_skill_effect.dart:159-162：
            // 走 TypedBuffKey vampirism 正类通道，apply_buff 即 life_steal_rate
            // 的 +10%/层 消费通道；原写 trait_buffs["vampirism"] 无人消费系半接线）
            ctx.apply_buff(attacker_idx, "vampirism", ctx.battle_rules().param_i32(765, 3));
        }

        // ── 对手效果（9 种）──
        "fire" => ctx.add_status(defender_idx, StatusType::Burn, ctx.battle_rules().param_i32(759, 4)), // 火系：4层灼烧
        "phantom" => ctx.add_mark(defender_idx, MarkType::Meteor, ctx.battle_rules().param_i32(758, 1)), // 幻系：1层星陨印记
        "ice" => ctx.add_status(defender_idx, StatusType::Freeze, ctx.battle_rules().param_i32(760, 2)), // 冰系：2层冻结
        "bug" => ctx.apply_buff(defender_idx, "defense", -ctx.battle_rules().param_i32(749, 4)), // 虫系：物防-40%（-4层）
        "dragon" => ctx.apply_buff(defender_idx, "magicDefense", -ctx.battle_rules().param_i32(750, 4)), // 龙系：魔防-40%（-4层）
        "ghost" => ctx.lose_energy(defender_idx, ctx.battle_rules().param_i32(769, 2)), // 幽系：能量-2（不低于 0）
        "cute" => {
            // 萌系：双攻-30%（各-3层）
            ctx.apply_buff(defender_idx, "attack", -ctx.battle_rules().param_i32(766, 3));
            ctx.apply_buff(defender_idx, "magicAttack", -ctx.battle_rules().param_i32(767, 3));
        }
        "poison" => ctx.add_status(defender_idx, StatusType::Poison, ctx.battle_rules().param_i32(761, 2)), // 毒系：2层中毒
        "ground" => {
            // 地系：速度-40（-4层）+ 连击技能连击-2（写入敌方 "hitCount" -2）
            ctx.apply_buff(defender_idx, "speed", -ctx.battle_rules().param_i32(768, 4));
            let amount = ctx.battle_rules().param_i32(751, 2);
            accumulate_trait_buff(ctx, defender_idx, "hitCount", -amount);
        }

        _ => {} // 未知系别，不触发效果
    }
}

/// 累加 trait_buff 层数。
///
/// [EffectContext::add_trait_buff] 为覆盖写（insert），需先读当前层数再累加写入，
/// 对齐既有约定（remaining_skill_effects_2 的 hitCount/costReduction 累加写法）。
fn accumulate_trait_buff(ctx: &mut dyn EffectContext, side: usize, name: &str, delta: i32) {
    let cur = ctx.get_trait_buff_stacks(side, name);
    ctx.add_trait_buff(side, name, cur + delta);
}
/// 疾风涡轮 — 每次使用翼系技能时递增，达到3时额外释放。
///
/// 实际实现效果（对齐 Dart）：
/// - on_after_skill_used 被动监听：每次使用翼系（flying）技能时递增
///   wing_skill_use_count（精灵绑定，换人不清除）
/// - 引擎在技能阶段末检查 wing_skill_use_count >= 3 时清零并额外释放
pub struct JiFengWoLunSkillEffect;
impl SkillEffect for JiFengWoLunSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        // 仅翼系技能递增计数
        if used_skill.r#type != "flying" {
            return;
        }
        ctx.increment_wing_skill_count(side_idx);
        let count = ctx.get_wing_skill_count(side_idx);
        crate::engine::skill_phase_resolver::log_wing_skill_count(side_idx, count);
    }
}
/// 丰收 — 物伤后回复20%生命。
pub struct FengShouSkillEffect;
impl SkillEffect for FengShouSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.heal(attacker_idx, (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(40, 0.20)) as i32);
    }
}
/// 花火（物理） — 物伤后敌方获得4层灼烧。
pub struct HuaHuoPhysicalSkillEffect;
impl SkillEffect for HuaHuoPhysicalSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_status(ctx.opponent_index(attacker_idx), StatusType::Burn, ctx.battle_rules().param_i32(116, 4));
    }
}
/// 冷凝 — 物伤后按敌方冻结层数回复能量。
pub struct LengNingSkillEffect;
impl SkillEffect for LengNingSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let freeze = ctx.get_freeze_stacks(ctx.opponent_index(attacker_idx));
        ctx.gain_energy(attacker_idx, freeze);
    }
}
/// 焚身 — 物伤后自己获得眩晕。
///
/// 实际实现效果（对齐 Dart `FenShenSkillEffect`）：
/// - 攻击技能，伤害结算后对自己施加 1 层眩晕（[StatusType::Stun]）
/// - 眩晕由引擎在下一回合技能阶段检查并清除（允许换人）
pub struct FenShenSkillEffect;
impl SkillEffect for FenShenSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_status(attacker_idx, StatusType::Stun, ctx.battle_rules().param_i32(88, 1));
    }
}
/// 拟寄生 — 魔伤后偷取敌方1层印记。
///
/// 实际实现效果（对齐 Dart `NiJiShengSkillEffect`）：
/// - 攻击技能，伤害结算后遍历所有印记类型（对齐 Dart MarkType.values 枚举序），
///   找到敌方第一个层数 > 0 的印记，敌方减 1 层、己方对应印记 +1 层；
///   敌方无印记时不生效。
pub struct NiJiShengSkillEffect;
impl SkillEffect for NiJiShengSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        // 遍历顺序对齐 Dart MarkType.values（正面 8 种 → 负面 6 种）
        const ALL_MARK_TYPES: [MarkType; 14] = [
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
        for mark_type in ALL_MARK_TYPES {
            if ctx.get_mark_stacks(def_idx, mark_type) > 0 {
                // 敌方减 1 层，己方对应印记 +1 层
                ctx.reduce_mark(def_idx, mark_type, ctx.battle_rules().param_i32(208, 1));
                ctx.add_mark(attacker_idx, mark_type, ctx.battle_rules().param_i32(207, 1));
                return;
            }
        }
    }
}
/// 许愿池 — 魔伤后双方已有印记层数+1。
///
/// 实际实现效果（对齐 Dart `XuYuanChiSkillEffect`）：
/// - 攻击技能，伤害结算后遍历双方所有印记类型，已有层数 > 0 的印记各 +1 层。
pub struct XuYuanChiSkillEffect;
impl SkillEffect for XuYuanChiSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        // 遍历顺序对齐 Dart MarkType.values
        const ALL_MARK_TYPES: [MarkType; 14] = [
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
        for side_idx in [attacker_idx, def_idx] {
            for mark_type in ALL_MARK_TYPES {
                if ctx.get_mark_stacks(side_idx, mark_type) > 0 {
                    ctx.add_mark(side_idx, mark_type, ctx.battle_rules().param_i32(400, 1));
                }
            }
        }
    }
}
/// 转圈圈 — 魔伤后若敌方本回合换人则施加萌化。
///
/// 实际实现效果（对齐 Dart `ZhuanQuanQuanSkillEffect`）：
/// - 攻击技能，伤害结算后查询 [EffectContext::has_switched_in_this_turn]，
///   敌方本回合更换过精灵时对其施加 1 层萌化。
pub struct ZhuanQuanQuanSkillEffect;
impl SkillEffect for ZhuanQuanQuanSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        if !ctx.has_switched_in_this_turn(def_idx) {
            return;
        }
        ctx.add_moe_stacks(def_idx, ctx.battle_rules().param_i32(456, 1));
    }
}
/// 困兽 — 物伤后生命低于50%时吸血50%。
///
/// 实际实现效果（对齐 Dart `KunShouSkillEffect`）：
/// - 攻击技能，伤害结算后若自己当前 HP < 50% maxHp，按实际伤害 50% 回复
/// - 吸血量 = result.actual_damage × 0.5（向下取整），由 [EffectContext::heal] 封顶
/// - HP >= 50% 时不吸血
pub struct KunShouSkillEffect;
impl SkillEffect for KunShouSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        result: &DamageResult,
    ) {
        if result.actual_damage <= 0 {
            return;
        }
        let max_hp = ctx.get_max_hp(attacker_idx);
        let cur_hp = ctx.get_current_hp(attacker_idx);
        if max_hp <= 0 {
            return;
        }
        if (cur_hp as f64) >= (max_hp as f64) * ctx.battle_rules().param_f64(50, 0.5) {
            return;
        }
        let heal_amount = (result.actual_damage as f64 * ctx.battle_rules().param_f64(51, 0.5)) as i32;
        if heal_amount > 0 {
            ctx.heal(attacker_idx, heal_amount);
        }
    }
}
/// 养分回流 — 魔伤后场下精灵各+1能量。
pub struct YangFenHuiLiuSkillEffect;
impl SkillEffect for YangFenHuiLiuSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.gain_energy_backup(attacker_idx, ctx.battle_rules().param_i32(407, 1));
    }
}
/// 急中生智 — 自己有减益时威力+40。
pub struct JiZhongShengZhiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JiZhongShengZhiSkillEffect);
impl SkillEffect for JiZhongShengZhiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        // 自己有减益 → +40。对齐 Dart countAllDebuffStacks>0：
        // 负面 buffs + 永久表负面条目（Rust 以 polarity 承载，恒空的
        // permanent_debuffs 通道不使用）+ 全部异常状态层（审计 P1）。
        let pet = &state.sides[attacker_idx].current_pet();
        let has_debuff = pet.debuff_layers() > 0;
        if has_debuff {
            self.bound_rules().param_i32(137, 40)
        } else {
            0
        }
    }
}
/// 拆礼物 — 敌方有萌化时威力+100。
///
/// 实际实现效果（对齐 Dart `ChaiLiWuSkillEffect`）：
/// - 条件固定威力：敌方当前精灵萌化层数 > 0 时返回 +100，否则 0。
pub struct ChaiLiWuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChaiLiWuSkillEffect);
impl SkillEffect for ChaiLiWuSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let enemy = &state.sides[1 - attacker_idx].current_pet();
        if enemy.moe_stacks > 0 {
            self.bound_rules().param_i32(20, 100)
        } else {
            0
        }
    }
}
/// 星痕 — 敌方有印记时威力+40。
///
/// 实际实现效果（对齐 Dart `XingHenSkillEffect`）：
/// - 条件固定威力：敌方队伍印记总层数（正/负面主印记 + 额外印记）> 0 时返回 +40。
pub struct XingHenSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub XingHenSkillEffect);
impl SkillEffect for XingHenSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let side = &state.sides[1 - attacker_idx];
        let total_stacks: i32 = side.pos_mark.as_ref().map(|m| m.stacks).unwrap_or(0)
            + side.neg_mark.as_ref().map(|m| m.stacks).unwrap_or(0)
            + side.extra_pos_marks.iter().map(|m| m.stacks).sum::<i32>()
            + side.extra_neg_marks.iter().map(|m| m.stacks).sum::<i32>();
        if total_stacks > 0 {
            self.bound_rules().param_i32(392, 40)
        } else {
            0
        }
    }
}
/// 甜蜜陷阱 — 每有1能量威力+10。
///
/// 实际实现效果（对齐 Dart `TianMiXianJingSkillEffect`）：
/// - 条件固定威力：自己当前能量 × 10（动态值，无上限）。
pub struct TianMiXianJingSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub TianMiXianJingSkillEffect);
impl SkillEffect for TianMiXianJingSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = &state.sides[attacker_idx].current_pet();
        pet.energy * self.bound_rules().param_i32(338, 10)
    }
}
/// 血契 — 每失去10%生命威力+15。
///
/// 实际实现效果（对齐 Dart `XueQiAttackSkillEffect`）：
/// - 条件固定威力：失去生命百分比 = (1 - current_hp / max_hp) × 100 向下取整，
///   加成 = (失去百分比 / 10) × 10（每失去 10% 生命 +10 威力）。
pub struct XueQiAttackSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub XueQiAttackSkillEffect);
impl SkillEffect for XueQiAttackSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = &state.sides[attacker_idx].current_pet();
        if pet.max_hp <= 0 {
            return 0;
        }
        ((pet.max_hp - pet.current_hp).max(0) * self.bound_rules().param_i32(473, 10) / pet.max_hp) * self.bound_rules().param_i32(474, 15)
    }
}
/// 叠浪 — 能耗每-1威力+10。
///
/// 实际实现效果（对齐 Dart `DieLangSkillEffect`）：
/// - 条件固定威力：读取本技能 skillOverrides 的永久能耗变化量（负值=减免），
///   加成 = (-cost_delta) × 10（每减免 1 能耗 +10 威力）；无减免时为 0。
/// - 3 连击由数据库 maxHits=3 驱动，此处仅实现条件威力。
pub struct DieLangSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DieLangSkillEffect);
impl SkillEffect for DieLangSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        // 本技能净能耗增量（skillOverrides 永久能耗通道，对齐 Dart skillOverrides costDelta）
        let pet = &state.sides[attacker_idx].current_pet();
        let cost_delta = pet.skill_overrides.get(&skill.name).map_or(0, |o| o.cost_delta);
        let reduction = pet.trait_buffs.get("costReduction").copied().unwrap_or(0) + pet.water_wing_discount();
        let delta = state.phase_context.active_cost_delta.filter(|(i,_)| *i == attacker_idx)
            .map_or(cost_delta - reduction, |(_, n)| n);
        (-delta).clamp(0, skill.energy_cost) * self.bound_rules().param_i32(591, 10)
    }
}
/// 雪原狩猎 — 雪天威力+50（2026-09-02 官方调整：原 +50% 改为固定 +50）。
///
/// 实际实现效果（对齐 Dart `XueYuanShouLieSkillEffect`）：
/// - 条件固定威力：当前天气为雪天（[Weather::Snow]）时返回 +50，否则 0
///   （原为条件百分比通道 +0.5，随官方调整换至固定威力通道）。
pub struct XueYuanShouLieSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub XueYuanShouLieSkillEffect);
impl SkillEffect for XueYuanShouLieSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        if state.weather == Weather::Snow {
            self.bound_rules().param_i32(403, 50)
        } else {
            0
        }
    }
}
/// 惊雷 — 天气改为雷鸣8回合。
pub struct JingLeiSkillEffect;
impl SkillEffect for JingLeiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_weather(Weather::Thunder, ctx.battle_rules().param_i32(150, 8));
    }
}
/// 纺纱 — 敌方获得暗涌印记。
///
/// 实际实现效果（对齐 Dart `FangShaSkillEffect`）：
/// - 状态技能，对敌方施加 1 层暗涌印记（[MarkType::DarkSurge]，负面印记）。
/// - 暗涌印记为离场触发型（更换入场的精灵获得随机 5 层属性减益），
///   施加时不立即生效；离场爆发逻辑由引擎在换人阶段统一处理。
pub struct FangShaSkillEffect;
impl SkillEffect for FangShaSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_mark(ctx.opponent_index(attacker_idx), MarkType::DarkSurge, ctx.battle_rules().param_i32(80, 1));
    }
}
/// 缓一缓 — 回复1能量+10%生命+双攻速度增益。
pub struct HuanYiHuanSkillEffect;
impl SkillEffect for HuanYiHuanSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(124, 1));
        ctx.heal(attacker_idx, (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(42, 0.10)) as i32);
        ctx.apply_buff(attacker_idx, "magicDefense", ctx.battle_rules().param_i32(121, 1));
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(122, 1));
        ctx.apply_buff(attacker_idx, "speed", ctx.battle_rules().param_i32(123, 1));
    }
}
/// 耍赖 — 双攻永久+10%+条件连击。
pub struct ShuaLaiSkillEffect;
impl SkillEffect for ShuaLaiSkillEffect {
    fn get_conditional_hit_count_delta(&self, state: &BattleState, side: usize, _: &BattleSkillSpec, _: i32) -> i32 {
        let pet = state.sides[side].current_pet();
        let debuffed = pet.debuff_layers() > 0;
        i32::from(debuffed)
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(287, 1));
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(288, 1));
    }
}
/// 魔镜 — 敌方魔防-50%且失去3能量。
pub struct MoJingSkillEffect;
impl SkillEffect for MoJingSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.apply_buff(def_idx, "magicDefense", -ctx.battle_rules().param_i32(204, 5));
        ctx.lose_energy(def_idx, ctx.battle_rules().param_i32(205, 3));
    }
}
/// 通电 — 物伤+敌方获得1层引电。
///
/// 实际实现效果（对齐 Dart `TongDianSkillEffect`）：
/// - 攻击技能，伤害结算后对敌方施加 1 层引电印记（[MarkType::ElectricInduction]）
/// - Dart 端引电累积到 2 层时立即爆发（25% maxHp 电系伤害 + 消耗 2 层），
///   Rust 端引电爆发逻辑待引擎接入（与电子音乐特性同标记通道）
pub struct TongDianSkillEffect;
impl SkillEffect for TongDianSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_mark(def_idx, MarkType::ElectricInduction, ctx.battle_rules().param_i32(343, 1));
    }
}
/// 委屈 — 减伤70%+应对获萌芽印记。
pub struct WeiQuSkillEffect;
impl SkillEffect for WeiQuSkillEffect {
    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, side: usize, _target: usize,
        _: &BattleSkillSpec, _: &DamageResult) {
        ctx.add_mark(side, MarkType::Sprout, ctx.battle_rules().param_i32(356, 1));
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_damage_multiplier(attacker_idx, ctx.battle_rules().param_f64(95, 0.30));
    }
}
/// 暖气 — 减伤80%（乘区 0.20）+应对下次攻击威力+50。
///
/// 口径（1.112.0.179 / 2026.10 公告：减伤 70%→80%，DBT-ENGINE-055）。
pub struct NuanQiSkillEffect;
impl SkillEffect for NuanQiSkillEffect {
    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, side: usize, _target: usize,
        _: &BattleSkillSpec, _: &DamageResult) {
        ctx.set_next_attack_power_bonus(side, ctx.battle_rules().param_i32(214, 50));
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_damage_multiplier(attacker_idx, ctx.battle_rules().param_f64(61, 0.20));
    }
}
/// 溶解 — 减伤90%+应对驱散敌方1种增益。
pub struct RongJieSkillEffect;
impl SkillEffect for RongJieSkillEffect {
    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _side: usize, target: usize,
        _: &BattleSkillSpec, _: &DamageResult) {
        ctx.remove_one_positive_buff(target);
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_damage_multiplier(attacker_idx, ctx.battle_rules().param_f64(71, 0.10));
    }
}
/// 点亮 — 减伤90%+应对光系技能威力永久+50%。
pub struct DianLiangSkillEffect;
impl SkillEffect for DianLiangSkillEffect {
    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, side: usize, _target: usize,
        _: &BattleSkillSpec, _: &DamageResult) {
        ctx.apply_power_percent_buff(side, ctx.battle_rules().param_i32(61, 10), Some("light"), ctx.battle_rules().param_i32(62, 5), true);
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_damage_multiplier(attacker_idx, ctx.battle_rules().param_f64(30, 0.10));
    }
}
/// 沉溺 — 雨天能耗-2。
///
/// 实际实现效果（对齐 Dart `ChenNiSkillEffect`）：
/// - 走 get_conditional_cost_delta 通道（本次使用临时修正）
/// - 天气为雨天（[Weather::Rain]）时本技能能耗 -2
pub struct ChenNiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChenNiSkillEffect);
impl SkillEffect for ChenNiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        if state.weather == Weather::Rain { -self.bound_rules().param_i32(31, 2) } else { 0 }
    }
}
/// 限时特惠 — 敌方每力竭1只精灵能耗-1。
///
/// 实际实现效果（对齐 Dart `XianShiTeHuiSkillEffect`）：
/// - 走 get_conditional_cost_delta 通道（本次使用临时修正）
/// - 敌方队伍每有 1 只力竭精灵（!is_alive），本次技能能耗 -1
pub struct XianShiTeHuiSkillEffect;
impl SkillEffect for XianShiTeHuiSkillEffect {
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let exhausted = state.sides[1 - attacker_idx]
            .pets
            .iter()
            .filter(|p| !p.is_alive())
            .count() as i32;
        -exhausted
    }
}
/// 过敏原 — 敌方有中毒时连击+2。
///
/// 实际实现效果（对齐 Dart `GuoMinYuanSkillEffect`）：
/// - 走 get_conditional_hit_count_delta 通道（本次使用临时修正）
/// - 敌方当前精灵有中毒效果（[StatusType::Poison] 层数 > 0）时连击 +2
pub struct GuoMinYuanSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub GuoMinYuanSkillEffect);
impl SkillEffect for GuoMinYuanSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        let enemy = state.sides[1 - attacker_idx].current_pet();
        if enemy.status_stacks(StatusType::Poison) > 0 { self.bound_rules().param_i32(112, 2) } else { 0 }
    }
}
/// 远行 — 先手时威力永久+25。
///
/// 实际实现效果（对齐 Dart `YuanXingSkillEffect`）：
/// - 被动监听钩子（on_after_skill_used，已注册 passive_watcher）
/// - 触发条件：本回合己方先手（phase_context.current_skill_first_idx == side_idx）
/// - 效果：skill_overrides[远行].power_delta += 25（永久：2026-10-13 起换人**存续**，
///   见 `clear_trait_buffs` 的永久字段保留，CORR-BATTLE-003 双查裁决）
///
/// 注意：引擎当前未在技能阶段写入 `phase_context.current_skill_first_idx`
/// （顺风/破空/卡卡虫刺等特性同样依赖该字段），字段补齐后本效果自动生效。
pub struct YuanXingSkillEffect;
impl SkillEffect for YuanXingSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _used_skill: &BattleSkillSpec,
    ) {
        // 本回合己方先手时，本技能威力永久+25
        if ctx.get_current_skill_first_idx() == Some(side_idx) {
            ctx.add_skill_power_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(430, 25));
        }
    }
}
/// 绞轮 — 受到抵抗攻击时能耗永久-1。
///
/// 实际实现效果（对齐 Dart `JiaoLunSkillEffect`）：
/// - 被动监听钩子（on_after_taken_damage，已注册 passive_watcher）
/// - 触发条件：result.type_modifier < 1.0（抵抗 = 属性克制倍率 < 1.0）
/// - 效果：skill_overrides[绞轮].cost_delta -= 1（永久：2026-10-13 起换人**存续**，
///   见 `clear_trait_buffs` 的永久字段保留）
///
/// 注意：Rust 引擎按连击段逐段调用 invoke_after_taken_damage（见
/// skill_phase_resolver 段间触发 1），与 Dart"每次技能一次"不同；多次连击
/// 的抵抗攻击可能触发多次减免，属可接受近似（Dart 注释声明引擎合并调用）。
pub struct JiaoLunSkillEffect;
impl SkillEffect for JiaoLunSkillEffect {
    fn on_after_taken_damage(
        &self,
        ctx: &mut dyn EffectContext,
        defender_idx: usize,
        own_skill: &BattleSkillSpec,
        _attacker_idx: usize,
        _used_skill: &BattleSkillSpec,
        result: &DamageResult,
    ) {
        // 抵抗 = 属性克制倍率 < 1.0
        if result.type_modifier < 1.0 {
            ctx.add_skill_cost_delta(defender_idx, &own_skill.name, -ctx.battle_rules().param_i32(148, 1));
        }
    }
}
/// 花火（魔法） — 击败敌方时威力永久翻倍。
///
/// 实际实现效果（对齐 Dart `HuaHuoMagicalSkillEffect`）：
/// - 击败触发钩子（apply_on_defeat_enemy，经 handle_defeat_enemy 调度）
/// - 效果：skill_overrides[花火（魔法）].power_multiplier × 2（文本「永久」，但
///   `power_multiplier` 属瞬态字段、**随换人清除**——与文本冲突，属 G1 待裁决项，
///   见 `docs/reviews/职业选手视角_战斗机制对照审计表_20261109.md`），
///   通过 [EffectContext::double_skill_power_multiplier] 实现
pub struct HuaHuoMagicalSkillEffect;
impl SkillEffect for HuaHuoMagicalSkillEffect {
    fn apply_on_defeat_enemy(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 每次击败敌方，本技能威力永久翻倍
        ctx.double_skill_power_multiplier(attacker_idx, &skill.name);
    }
}
/// 打喷嚏 — 3连击每段1层冻结。
pub struct DaPenTiSkillEffect;
impl SkillEffect for DaPenTiSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let amount = ctx.battle_rules().status_amount(crate::balance::StatusAmount::Sneeze);
        ctx.add_status(ctx.opponent_index(attacker_idx), StatusType::Freeze, amount);
    }
}
// ════════════════════════════════════════════════════════════════
// A. 纯状态选择技能（9 个，apply_status_effect_with_choice）
// ════════════════════════════════════════════════════════════════

/// 振翅 — 纯状态选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：己方获得1次奉献·连击+1（DevotionType::Combo）
/// - 暗：己方获得1次奉献·威力+20（DevotionType::Power）
pub struct ZhenChiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhenChiSkillEffect);
impl SkillEffect for ZhenChiSkillEffect {
    crate::balance::bind_handler!();
    /// ADR-404 D：奉献相关（规则能力声明——推断页奉献面板显隐取引擎事实，不在前端拼名单）。
    /// 明/暗两个分支各授予一类（连击 / 威力）⇒ 两类都声明。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::devotion(&["combo", "power"], "fixed")]
    }

    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("己方获得{}次奉献：连击+{}", self.bound_rules().param_i32(436, 1), self.bound_rules().param_i32(755, 1))),
            SkillChoice::Dark => Some(format!("己方获得{}次奉献：威力+{}", self.bound_rules().param_i32(437, 1), self.bound_rules().param_i32(756, 20))),
        }
    }

    fn apply_status_effect_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        match choice {
            SkillChoice::Light => {
                // 明：奉献·连击+1
                ctx.add_devotion(attacker_idx, crate::models::devotion_type::DevotionType::Combo, ctx.battle_rules().param_i32(436, 1));
            }
            SkillChoice::Dark => {
                // 暗：奉献·威力+20
                ctx.add_devotion(attacker_idx, crate::models::devotion_type::DevotionType::Power, ctx.battle_rules().param_i32(437, 1));
            }
        }
    }
}

/// 沙石阵 — 纯状态选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 通用：速度-20（speed 每层 -10 固定值，-2 层 = -20）
/// - 明：物防+90%（defense +9 层，每层 +10%）
/// - 暗：魔防+90%（magicDefense +9 层，每层 +10%）
pub struct ShaShiZhenSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShaShiZhenSkillEffect);
impl SkillEffect for ShaShiZhenSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("自己速度-{}，且物防+{}%", self.bound_rules().param_i32(269, 2) * self.bound_rules().param_i32(846, 10), choice_percent(self.bound_rules().param_f64(177, 0.10) * f64::from(self.bound_rules().param_i32(270, 9))))),
            SkillChoice::Dark => Some(format!("自己速度-{}，且魔防+{}%", self.bound_rules().param_i32(269, 2) * self.bound_rules().param_i32(846, 10), choice_percent(self.bound_rules().param_f64(177, 0.10) * f64::from(self.bound_rules().param_i32(271, 9))))),
        }
    }

    fn apply_status_effect_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        // 通用：速度-20
        ctx.apply_buff(attacker_idx, "speed", -ctx.battle_rules().param_i32(269, 2));
        match choice {
            SkillChoice::Light => {
                // 明：物防+90%
                ctx.apply_buff(attacker_idx, "defense", ctx.battle_rules().param_i32(270, 9));
            }
            SkillChoice::Dark => {
                // 暗：魔防+90%
                ctx.apply_buff(attacker_idx, "magicDefense", ctx.battle_rules().param_i32(271, 9));
            }
        }
    }
}

/// 蒸汽进行曲 — 纯状态选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：速度+60（speed +6 层，每层 +10 固定值）
/// - 暗：物攻+90%（attack +9 层，每层 +10%）
pub struct ZhengQiJinXingQuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhengQiJinXingQuSkillEffect);
impl SkillEffect for ZhengQiJinXingQuSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("自己速度+{}", self.bound_rules().param_i32(440, 6) * self.bound_rules().param_i32(846, 10))),
            SkillChoice::Dark => Some(format!("自己物攻+{}%", choice_percent(self.bound_rules().param_f64(177, 0.10) * f64::from(self.bound_rules().param_i32(441, 9))))),
        }
    }

    fn apply_status_effect_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        match choice {
            SkillChoice::Light => {
                // 明：速度+60
                ctx.apply_buff(attacker_idx, "speed", ctx.battle_rules().param_i32(440, 6));
            }
            SkillChoice::Dark => {
                // 暗：物攻+90%
                ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(441, 9));
            }
        }
    }
}

/// 薄纱环 — 纯状态选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：对手随机负面印记（从 6 种负面印记中随机选取 1 种，1 层）
/// - 暗：自己随机正面印记（从 9 种正面印记中随机选取 1 种，1 层）
/// - 随机源：就地 SystemTime 纳秒（与"叠加态"同模式）
pub struct BoShaHuanSkillEffect;
impl SkillEffect for BoShaHuanSkillEffect {
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some("对手随机负面印记".to_string()),
            SkillChoice::Dark => Some("自己随机正面印记".to_string()),
        }
    }

    fn apply_status_effect_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        match choice {
            SkillChoice::Light => {
                // 明：对手随机负面印记
                let neg_marks = [
                    MarkType::Slow,
                    MarkType::Meteor,
                    MarkType::Poison,
                    MarkType::Thorn,
                    MarkType::DarkSurge,
                ];
                let idx = (ctx.pseudo_seed(0x51A0_000E) % neg_marks.len() as u64) as usize;
                ctx.add_mark(ctx.opponent_index(attacker_idx), neg_marks[idx], ctx.battle_rules().param_i32(574, 1));
            }
            SkillChoice::Dark => {
                // 暗：自己随机正面印记
                let pos_marks = [
                    MarkType::Wet,
                    MarkType::Dragon,
                    MarkType::Charge,
                    MarkType::Wind,
                    MarkType::Electric,
                    MarkType::Photo,
                    MarkType::Attack,
                    MarkType::Sprout,
                    MarkType::Spirit,
                ];
                let idx = (ctx.pseudo_seed(0x51A0_000F) % pos_marks.len() as u64) as usize;
                ctx.add_mark(attacker_idx, pos_marks[idx], ctx.battle_rules().param_i32(575, 1));
            }
        }
    }
}

/// 补觉 — 纯状态选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：回复25%生命（maxHp × 25%，由 heal 自动封顶）
/// - 暗：回复8能量（由 gain_energy 自动封顶到 energy_cap）
pub struct BuJueSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BuJueSkillEffect);
impl SkillEffect for BuJueSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("回复{}%生命", choice_percent(self.bound_rules().param_f64(9, 0.25)))),
            SkillChoice::Dark => Some(format!("回复{}能量", self.bound_rules().param_i32(16, 8))),
        }
    }

    fn apply_status_effect_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        match choice {
            SkillChoice::Light => {
                // 明：回复25%生命
                let heal_amount = (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(9, 0.25)) as i32;
                ctx.heal(attacker_idx, heal_amount);
            }
            SkillChoice::Dark => {
                // 暗：回复8能量
                ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(16, 8));
            }
        }
    }
}

/// 超声波 — 应对技能选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明分支（查询型钩子）：本次能耗-1（get_conditional_cost_delta
///   读取 phase_context.current_skill_choice，light 时返回 -1）
/// - 暗分支（应对成功钩子）：应对防御成功时全技能威力永久+20
///   （apply_on_counter_success_with_choice dark 时对所有技能 powerDelta += 20；
///   2026-09-02 官方调整 +50→+20）
/// - Versioned rules also support temporary power. A successful dark counter
///   substitutes permanent power and must not grant both effects.
pub struct ChaoShengBoSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChaoShengBoSkillEffect);
impl SkillEffect for ChaoShengBoSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("本次能耗-{}", self.bound_rules().choice_discount("超声波"))),
            SkillChoice::Dark => Some(format!("应对防御时全技能威力永久+{}", self.bound_rules().param_i32(26, 20))),
        }
    }

    fn apply_status_effect_with_choice(
        &self, ctx: &mut dyn EffectContext, side: usize, _skill: &BattleSkillSpec, choice: SkillChoice,
    ) {
        if choice == SkillChoice::Dark && ctx.get_countered_skill_spec(side).is_some() {
            return;
        }
        let rules = ctx.battle_rules();
        let stages = rules.param_i32(924, 0) / rules.param_i32(845, 10);
        if stages > 0 { ctx.apply_buff(side, "power", stages); }
    }

    /// 明分支：本次能耗-1。
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let choice = state
            .phase_context
            .current_skill_choice
            .as_ref()
            .map(|s| SkillChoice::parse(s))
            .unwrap_or(SkillChoice::Light);
        if choice == SkillChoice::Light { -self.bound_rules().choice_discount("超声波") } else { 0 }
    }

    /// 暗分支：应对防御成功时全技能威力永久+20。
    fn apply_on_counter_success_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
        choice: SkillChoice,
    ) {
        if choice != SkillChoice::Dark { return; }
        ctx.add_skill_power_delta_to_all(attacker_idx, ctx.battle_rules().param_i32(26, 20));
    }
}

/// 野火 — 纯状态选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：敌方7层灼烧（add_status Burn 7，回合末按层数扣血）
/// - 暗：敌方物防-90%（defense -9 层，每层 -10%）
pub struct YeHuoSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YeHuoSkillEffect);
impl SkillEffect for YeHuoSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("敌方{}层灼烧", self.bound_rules().param_i32(412, 7))),
            SkillChoice::Dark => Some(format!("敌方物防-{}%", choice_percent(self.bound_rules().param_f64(177, 0.10) * f64::from(self.bound_rules().param_i32(413, 9))))),
        }
    }

    fn apply_status_effect_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        match choice {
            SkillChoice::Light => {
                // 明：敌方7层灼烧
                ctx.add_status(def_idx, StatusType::Burn, ctx.battle_rules().param_i32(412, 7));
            }
            SkillChoice::Dark => {
                // 暗：敌方物防-90%
                ctx.apply_buff(def_idx, "defense", -ctx.battle_rules().param_i32(413, 9));
            }
        }
    }
}

/// 马步 — 纯状态选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：自己生命<20%时回复60%生命（条件不满足时无效果）
/// - 暗：自己生命>80%时物攻+150%（attack +15 层，每层 +10%）
pub struct MaBuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub MaBuSkillEffect);
impl SkillEffect for MaBuSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("生命<{}%时回复{}%生命", choice_percent(self.bound_rules().param_f64(54, 0.2)), choice_percent(self.bound_rules().param_f64(55, 0.6)))),
            SkillChoice::Dark => Some(format!("生命>{}%时物攻+{}%", choice_percent(self.bound_rules().param_f64(56, 0.8)), choice_percent(self.bound_rules().param_f64(177, 0.10) * f64::from(self.bound_rules().param_i32(196, 15))))),
        }
    }

    fn apply_status_effect_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        let current_hp = ctx.get_current_hp(attacker_idx);
        let max_hp = ctx.get_max_hp(attacker_idx);
        let hp_ratio = current_hp as f64 / max_hp as f64;
        match choice {
            SkillChoice::Light => {
                // 明：生命<20%时回复60%生命
                if hp_ratio < ctx.battle_rules().param_f64(54, 0.2) {
                    let heal_amount = (max_hp as f64 * ctx.battle_rules().param_f64(55, 0.60)) as i32;
                    ctx.heal(attacker_idx, heal_amount);
                }
            }
            SkillChoice::Dark => {
                // 暗：生命>80%时物攻+150%
                if hp_ratio > ctx.battle_rules().param_f64(56, 0.8) {
                    ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(196, 15));
                }
            }
        }
    }
}

/// 龙守望 — 应对技能选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明分支（查询型钩子）：本次能耗-1（get_conditional_cost_delta
///   读取 phase_context.current_skill_choice，light 时返回 -1）
/// - 暗分支：应对防御成功时打断被应对技能 + 敌方下回合眩晕
///   （counter_success_interrupts_for_choice dark 返回 true → 引擎打断；
///    apply_on_counter_success_with_choice dark 时施加 Stun 1 层）
pub struct LongShouWangSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LongShouWangSkillEffect);
impl SkillEffect for LongShouWangSkillEffect {
    crate::balance::bind_handler!();
    fn can_be_used_while_charging(&self) -> bool { true }

    fn apply_status_effect_with_choice(
        &self, ctx: &mut dyn EffectContext, side: usize, _: &BattleSkillSpec, _: SkillChoice,
    ) {
        ctx.set_pending_no_charge_next_skill(side);
    }

    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("本次能耗-{}", self.bound_rules().choice_discount("龙守望"))),
            SkillChoice::Dark => Some("应对防御时打断+敌方下回合眩晕".to_string()),
        }
    }

    /// 明分支：本次能耗-1。
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let choice = state
            .phase_context
            .current_skill_choice
            .as_ref()
            .map(|s| SkillChoice::parse(s))
            .unwrap_or(SkillChoice::Light);
        if choice == SkillChoice::Light { -self.bound_rules().choice_discount("龙守望") } else { 0 }
    }

    /// 暗分支：应对防御成功时打断被应对技能。
    fn counter_success_interrupts_for_choice(&self, choice: SkillChoice) -> bool {
        choice == SkillChoice::Dark
    }

    /// 暗分支：应对防御成功时，敌方下回合眩晕。
    fn apply_on_counter_success_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
        choice: SkillChoice,
    ) {
        if choice != SkillChoice::Dark { return; }
        ctx.add_status(defender_idx, StatusType::Stun, ctx.battle_rules().param_i32(185, 1));
    }
}

// ════════════════════════════════════════════════════════════════
// B. 伤害+选择技能（10 个，apply_after_damage_with_choice / getConditional*）
// ════════════════════════════════════════════════════════════════

/// 下注 — 伤害+选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：本次威力+40（get_conditional_fixed_power_bonus light 时返回 +40）
///   + 伤害后自己生命-10%（apply_after_damage_with_choice light 时扣血）
/// - 暗：自己生命<50%时本次威力固定+100。
pub struct XiaZhuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub XiaZhuSkillEffect);
impl SkillEffect for XiaZhuSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("威力+{}，自己生命-{}%", self.bound_rules().param_i32(382, 40), choice_percent(self.bound_rules().param_f64(99, 0.1)))),
            SkillChoice::Dark => Some(format!("自己生命<{}%时威力+{}", choice_percent(1.0 / f64::from(self.bound_rules().param_i32(383, 2))), self.bound_rules().param_i32(384, 100))),
        }
    }

    fn get_conditional_fixed_power_bonus(
        &self, state: &BattleState, side: usize, _: &BattleSkillSpec,
    ) -> i32 {
        if state.phase_context.current_skill_choice.as_deref() != Some("dark") {
            return self.bound_rules().param_i32(382, 40);
        }
        let pet = state.sides[side].current_pet();
        if pet.current_hp * self.bound_rules().param_i32(383, 2) < pet.max_hp { self.bound_rules().param_i32(384, 100) } else { 0 }
    }

    /// 明分支：伤害后自己生命-10%。
    fn apply_after_damage_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
        choice: SkillChoice,
    ) {
        if choice != SkillChoice::Light { return; }
        let max_hp = ctx.get_max_hp(attacker_idx);
        let current_hp = ctx.get_current_hp(attacker_idx);
        let loss_amount = (max_hp as f64 * ctx.battle_rules().param_f64(99, 0.10)) as i32;
        // 直接扣血（非伤害），clamp 到 1HP（不会自杀）
        let actual_loss = loss_amount.min(current_hp - 1).max(0);
        ctx.damage_current_pet(attacker_idx, actual_loss);
    }
}

/// 冰裂 — 伤害+选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：敌方物防-30%（defense -3 层，每层 -10%）
/// - 暗：敌方速度-20（speed -2 层，每层 -10 固定值）
pub struct BingLieSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BingLieSkillEffect);
impl SkillEffect for BingLieSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("敌方物防-{}%", choice_percent(self.bound_rules().param_f64(177, 0.10) * f64::from(self.bound_rules().param_i32(11, 3))))),
            SkillChoice::Dark => Some(format!("敌方速度-{}", self.bound_rules().param_i32(12, 2) * self.bound_rules().param_i32(846, 10))),
        }
    }

    fn apply_after_damage_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
        choice: SkillChoice,
    ) {
        match choice {
            SkillChoice::Light => {
                // 明：敌方物防-30%
                ctx.apply_buff(defender_idx, "defense", -ctx.battle_rules().param_i32(11, 3));
            }
            SkillChoice::Dark => {
                // 暗：敌方速度-20
                ctx.apply_buff(defender_idx, "speed", -ctx.battle_rules().param_i32(12, 2));
            }
        }
    }
}

/// 友谊满溢 — 伤害+选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：每次使用本技能后，本技能威力永久+20（on_after_skill_used
///   仅 ownSkill==usedSkill 且 choice==light 时触发）
/// - 暗：应对状态成功时本次威力+100%（get_counter_success_power_percent_delta
///   dark 时返回 +1.0）
pub struct YouYiManYiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YouYiManYiSkillEffect);
impl SkillEffect for YouYiManYiSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("每次使用威力永久+{}", self.bound_rules().param_i32(424, 20))),
            SkillChoice::Dark => Some(format!("应对状态时威力+{}%", choice_percent(self.bound_rules().param_f64(188, 1.0)))),
        }
    }

    /// 明分支：每次使用本技能后，本技能威力永久+20。
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        if own_skill.name != used_skill.name { return; }
        let choice = ctx.get_current_skill_choice().unwrap_or(SkillChoice::Light);
        if choice != SkillChoice::Light { return; }
        ctx.add_skill_power_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(424, 20));
    }

    /// 暗分支：应对状态成功时本次威力+100%。
    fn get_counter_success_power_percent_delta(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        let choice = state
            .phase_context
            .current_skill_choice
            .as_ref()
            .map(|s| SkillChoice::parse(s))
            .unwrap_or(SkillChoice::Light);
        if choice == SkillChoice::Dark { self.bound_rules().param_f64(188, 1.0) } else { 0.0 }
    }
}

/// 吹散 — 伤害+选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：驱散敌方所有增益（移除防守方全部正面 buff）
/// - 暗：驱散双方各1层印记（双方各自随机选1种存在的印记类型减1层）
pub struct ChuiSanSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChuiSanSkillEffect);
impl SkillEffect for ChuiSanSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some("驱散敌方增益".to_string()),
            SkillChoice::Dark => Some(format!("驱散双方{}层印记", self.bound_rules().param_i32(583, 1))),
        }
    }

    fn apply_after_damage_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
        choice: SkillChoice,
    ) {
        match choice {
            SkillChoice::Light => {
                // 明：驱散敌方所有增益（移除大量正面 buff 以模拟"全部清除"）
                ctx.remove_positive_buffs(defender_idx, i32::MAX);
            }
            SkillChoice::Dark => {
                for side in 0..2 {
                    let marks = ctx.marks_on(side);
                    if !marks.is_empty() {
                        let index = (ctx.pseudo_seed(0x51A0_0010 ^ side as u64) % marks.len() as u64) as usize;
                        ctx.reduce_mark(side, marks[index].0, ctx.battle_rules().param_i32(583, 1));
                    }
                }
            }
        }
    }
}

/// 撒花 — 伤害+选择技能。
///
/// 实际实现效果（协议实测，2026-12-27 校正分支对应）：
/// - 暗：生命>80%时本次威力+50（100368 T5 观测 skillChoice=dark、满血 411，
///   95→145 威力，462 vs 引擎302；旧实现把 +50 挂明分支导致该轮少 50 威力）
/// - 明：应对状态成功时回复35%生命（对应官方文本另一分支）。
pub struct SaHuaSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub SaHuaSkillEffect);
impl SkillEffect for SaHuaSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("应对状态时回复{}%生命", choice_percent(self.bound_rules().param_f64(72, 0.35)))),
            SkillChoice::Dark => Some(format!("自己生命>{}%时威力+{}", choice_percent(self.bound_rules().param_f64(73, 0.8)), self.bound_rules().param_i32(262, 50))),
        }
    }

    /// 暗分支：生命>80%时本次威力+50。
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let choice = state
            .phase_context
            .current_skill_choice
            .as_ref()
            .map(|s| SkillChoice::parse(s))
            .unwrap_or(SkillChoice::Light);
        if choice != SkillChoice::Dark { return 0; }
        let pet = &state.sides[attacker_idx].current_pet();
        let hp_ratio = pet.current_hp as f64 / pet.max_hp as f64;
        if hp_ratio > self.bound_rules().param_f64(73, 0.8) { self.bound_rules().param_i32(262, 50) } else { 0 }
    }

    /// 明分支：应对状态成功时回复35%生命。
    fn apply_on_counter_success_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
        choice: SkillChoice,
    ) {
        if choice != SkillChoice::Light { return; }
        let heal_amount = (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(72, 0.35)) as i32;
        ctx.heal(attacker_idx, heal_amount);
    }
}

/// 试飞 — 伤害+选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：每次使用本技能后，本技能威力永久+10（on_after_skill_used light 时 powerDelta += 10）
/// - 暗：每次使用本技能后，本技能连击数永久+1（on_after_skill_used dark 时 hitCountDelta += 1）
pub struct ShiFeiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShiFeiSkillEffect);
impl SkillEffect for ShiFeiSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("每次使用威力永久+{}", self.bound_rules().param_i32(280, 10))),
            SkillChoice::Dark => Some(format!("连击数永久+{}", self.bound_rules().param_i32(279, 1))),
        }
    }

    /// 明暗分支：每次使用本技能后，按 choice 累积永久效果。
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        if own_skill.name != used_skill.name { return; }
        let choice = ctx.get_current_skill_choice().unwrap_or(SkillChoice::Light);
        match choice {
            SkillChoice::Light => {
                // 明：本技能威力永久+10
                ctx.add_skill_power_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(280, 10));
            }
            SkillChoice::Dark => {
                // 暗：本技能连击数永久+1
                ctx.add_skill_hit_count_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(279, 1));
            }
        }
    }
}

/// 蹦跶 — 伤害+选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 基础效果（不分明暗）：自己有减益时本次能耗-1
/// - 明：自己获得1层萌化
/// - 暗：解除自己所有萌化
pub struct BengDaSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BengDaSkillEffect);
impl SkillEffect for BengDaSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some("获得萌化".to_string()),
            SkillChoice::Dark => Some("解除萌化".to_string()),
        }
    }

    /// 基础效果：自己有减益时本次能耗-1。
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        // 查询减益总层数（含负面 buff）；状态效果（中毒/灼烧等）也视为减益
        let pet = &state.sides[attacker_idx].current_pet();
        let has_debuff = pet.debuff_layers() > 0;
        if has_debuff { -self.bound_rules().param_i32(567, 1) } else { 0 }
    }

    fn apply_after_damage_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
        choice: SkillChoice,
    ) {
        match choice {
            SkillChoice::Light => {
                // 明：获得1层萌化
                ctx.add_moe_stacks(attacker_idx, ctx.battle_rules().param_i32(6, 1));
            }
            SkillChoice::Dark => {
                // 暗：解除所有萌化（add 负值到 0）
                let current_moe = ctx.get_moe_stacks(attacker_idx);
                if current_moe > 0 {
                    ctx.add_moe_stacks(attacker_idx, -current_moe);
                }
            }
        }
    }
}

/// 轮班 — 伤害+选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：1号位（技能索引 0）时本次威力+65
/// - 暗：本回合额外传动1（设置 extra_transmission_this_turn += 1，
///   引擎在技能阶段末统一触发额外传动）
pub struct LunBanSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LunBanSkillEffect);
impl SkillEffect for LunBanSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => {
                let rules = self.bound_rules();
                let mask = rules.param_i32(871, 1);
                let slots = (0..4).filter(|&n| crate::balance::matches_slot(Some(n), mask))
                    .map(|n| (n + 1).to_string()).collect::<Vec<_>>();
                Some(if slots.is_empty() { "无生效号位".to_string() } else {
                    format!("{}号位威力+{}", slots.join("、"), rules.param_i32(191, 65))
                })
            },
            SkillChoice::Dark => Some(format!("本回合额外传动{}", self.bound_rules().param_i32(652, 1))),
        }
    }

    /// 明分支：1号位时本次威力+65（号位按运行时槽位 `skill_slot_order`，传动后位置）。
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        let choice = state
            .phase_context
            .current_skill_choice
            .as_ref()
            .map(|s| SkillChoice::parse(s))
            .unwrap_or(SkillChoice::Light);
        if choice != SkillChoice::Light { return 0; }
        if crate::balance::matches_slot(slot_position(state, attacker_idx, skill), self.bound_rules().param_i32(871, 1)) {
            self.bound_rules().param_i32(191, 65)
        } else {
            0
        }
    }

    /// 暗分支：设置本回合额外传动标记（P1-10 F7：记录触发技能号位，供技能末消费）。
    fn apply_after_damage_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
        choice: SkillChoice,
    ) {
        if choice != SkillChoice::Dark { return; }
        ctx.set_extra_transmission(attacker_idx, skill, ctx.battle_rules().param_i32(652, 1));
    }
}

/// 透镜实验 — 伤害+选择技能。
///
/// 官方文本（种子库，唯一语义真源，CORR-BATTLE-003）：造成物伤，选择：
/// 敌方携带光系技能时威力+50 **或** 应对状态时被应对的技能变为透射。
///
/// 实现现状：
/// - 明：敌方携光系时本次威力+50（get_conditional_fixed_power_bonus，
///   敌方携带任一光技能时返回 +50）——✅ 与文本一致。
/// - 暗：**已按文本修正（DBT-ENGINE-016 收敛，2026-09-25）**——应对状态成功时把
///   被应对方该技能**整场替换为「透射」技能**（光系物攻、能耗 1）。此前为移植期
///   误读实现（`set_skill_pierce_this_turn` + 抬克制下限 = 无视抵抗），已废弃；
///   替换走 `EffectContext::replace_skill_permanently`（**身份键**：随技能位移
///   传动不漂移；用户 2026-09-25 口径），消费点 = `PetBattleState::runtime_skills`。
pub struct TouJingShiYanSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub TouJingShiYanSkillEffect);
impl SkillEffect for TouJingShiYanSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("敌方携光系时威力+{}", self.bound_rules().param_i32(347, 50))),
            SkillChoice::Dark => Some("应对状态时被应对技能变透射".to_string()),
        }
    }

    /// 明分支：敌方携光系时本次威力+50。
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let choice = state
            .phase_context
            .current_skill_choice
            .as_ref()
            .map(|s| SkillChoice::parse(s))
            .unwrap_or(SkillChoice::Light);
        if choice != SkillChoice::Light { return 0; }
        let defender = &state.sides[1 - attacker_idx].current_pet();
        if defender.carried_skills().iter().take(4).any(|s| s.r#type == "light") {
            self.bound_rules().param_i32(347, 50)
        } else {
            0
        }
    }

    /// 暗分支：应对状态成功时，被应对技能变透射。
    fn apply_on_counter_success_with_choice(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
        choice: SkillChoice,
    ) {
        if choice != SkillChoice::Dark { return; }
        // 从 phase_context 取被应对技能 spec（key = 应对方 side_idx，即本技能的释放方，
        // 应对检测时按 counter_side 填充；打断场景下技能已无效不在此处理）
        let Some(countered) = ctx.get_countered_skill_spec(attacker_idx) else {
            return;
        };
        // 官方文本：「被应对的技能变为透射」。实现 = **整场身份键替换**（DBT-ENGINE-016
        // 收敛,2026-09-25）：被应对方（defender_idx）的这个技能替换为「透射」
        // （光系物攻、能耗 1）——替换随技能身份走（传动移位不漂移）、整场持续。
        if ctx.replace_skill_permanently(defender_idx, &countered.name, "透射") {
            ctx.add_log(format!(
                "    [透镜实验·暗] 敌方技能「{}」变为「透射」（整场）",
                countered.name
            ));
        }
    }
}

/// 驱赶 — 伤害+选择技能。
///
/// 实际实现效果（对齐 Dart）：
/// - 明：本次威力+20（get_conditional_fixed_power_bonus light 时返回 +20）
/// - 暗：应对状态成功时本次威力+140（get_counter_success_fixed_power_bonus
///   dark 时返回 +140）
pub struct QuGanSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub QuGanSkillEffect);
impl SkillEffect for QuGanSkillEffect {
    crate::balance::bind_handler!();
    fn is_choice_skill(&self) -> bool { true }

    fn get_choice_description(&self, choice: SkillChoice) -> Option<String> {
        match choice {
            SkillChoice::Light => Some(format!("威力+{}", self.bound_rules().param_i32(253, 20))),
            SkillChoice::Dark => Some(format!("应对状态时威力+{}", self.bound_rules().param_i32(254, 140))),
        }
    }

    /// 明分支：本次威力+20。
    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let choice = state
            .phase_context
            .current_skill_choice
            .as_ref()
            .map(|s| SkillChoice::parse(s))
            .unwrap_or(SkillChoice::Light);
        if choice == SkillChoice::Light { self.bound_rules().param_i32(253, 20) } else { 0 }
    }

    /// 暗分支：应对状态成功时本次威力+140。
    fn get_counter_success_fixed_power_bonus(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let choice = state
            .phase_context
            .current_skill_choice
            .as_ref()
            .map(|s| SkillChoice::parse(s))
            .unwrap_or(SkillChoice::Light);
        if choice == SkillChoice::Dark { self.bound_rules().param_i32(254, 140) } else { 0 }
    }
}
/// 做好事 — 选择计数类，计数×3层随机永久增益。
pub struct ZuoHaoShiSkillEffect;
impl SkillEffect for ZuoHaoShiSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let count = ctx.get_choice_skill_use_count(attacker_idx);
        let stats = ["attack", "magicAttack", "defense", "magicDefense", "speed"];
        for i in 0..(count * ctx.battle_rules().param_i32(742, 3)) {
            let idx = (ctx.pseudo_seed(0x51A0_000C ^ i as u64) % 5) as usize;
            ctx.apply_buff(attacker_idx, stats[idx], ctx.battle_rules().param_i32(743, 1));
        }
        ctx.reset_choice_skill_use_count(attacker_idx);
    }
}
/// 吃独食 — 选择计数类，计数×3层随机永久减益。
pub struct ChiDuShiSkillEffect;
impl SkillEffect for ChiDuShiSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let count = ctx.get_choice_skill_use_count(attacker_idx);
        let stats = ["attack", "magicAttack", "defense", "magicDefense", "speed"];
        for i in 0..(count * ctx.battle_rules().param_i32(579, 3)) {
            let idx = (ctx.pseudo_seed(0x51A0_000D ^ i as u64) % 5) as usize;
            ctx.apply_buff(defender_idx, stats[idx], -ctx.battle_rules().param_i32(580, 1));
        }
        ctx.reset_choice_skill_use_count(attacker_idx);
    }
}
/// 扬尘 — 造成魔伤，天气为沙暴时本次先手+1。
///
/// 实际实现效果（对齐 Dart `YangChenSkillEffect`）：
/// - 条件优先度：沙暴天气（[Weather::Sandstorm]）时本次先手 +1
/// - 引擎在技能阶段先手判定时查询 [get_conditional_priority_delta]
pub struct YangChenSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YangChenSkillEffect);
impl SkillEffect for YangChenSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_priority_delta(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        if state.weather == Weather::Sandstorm {
            self.bound_rules().param_i32(720, 1)
        } else {
            0
        }
    }
}


#[cfg(test)]
mod weight_skill_tests {
    //! 体重挡位管线验证（2026-09-25 体重管线：weight 经 SnapPet/协议方言注入后生效）。
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::pet_battle_state::PetBattleState;
    use crate::models::battle_state::{BattleSide, BattleState};

    fn skill(power: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            id: format!("skill_{}", power),
            name: "测试攻击".to_string(),
            power,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 2,
            ..Default::default()
        }
    }

    fn state_with_weights(attacker_weight: Option<f64>, defender_weight: Option<f64>) -> BattleState {
        let mut sides = Vec::with_capacity(2);
        for (idx, w) in [attacker_weight, defender_weight].into_iter().enumerate() {
            let spec = BattlePetSpec {
                id: format!("pet_{}", idx),
                name: format!("测试精灵{}", idx),
                types: vec!["normal".to_string()],
                skills: vec![skill(40)],
                weight: w,
                ..Default::default()
            };
            let pet = PetBattleState {
                spec,
                instance_id: idx as i32,
                max_hp: 100,
                current_hp: 100,
                energy: 10,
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

    /// 以重制重：敌方体重越高威力越高（5kg→挡1=90 / 200kg→挡5=160；挡位威力替换基础 40）
    #[test]
    fn yi_zhong_zhi_zong_tiers() {
        let s = state_with_weights(None, Some(5.0));
        assert_eq!(YiZhongZhiZhongSkillEffect.get_conditional_fixed_power_bonus(&s, 0, &skill(40)), 50);
        let s = state_with_weights(None, Some(200.0));
        assert_eq!(YiZhongZhiZhongSkillEffect.get_conditional_fixed_power_bonus(&s, 0, &skill(40)), 120);
    }

    /// 吨位压制：敌方体重越低威力越高（5kg→140 / 200kg→80）
    #[test]
    fn dun_wei_ya_zhi_tiers() {
        let s = state_with_weights(None, Some(5.0));
        assert_eq!(DunWeiYaZhiSkillEffect.get_conditional_fixed_power_bonus(&s, 0, &skill(40)), 100);
        let s = state_with_weights(None, Some(200.0));
        assert_eq!(DunWeiYaZhiSkillEffect.get_conditional_fixed_power_bonus(&s, 0, &skill(40)), 40);
    }

    /// 砂糖弹球：体重差挡位（30-5=25→挡2=60）；任一方未注入降级 0
    #[test]
    fn sha_tang_tan_qiu_diff_and_fallback() {
        let s = state_with_weights(Some(30.0), Some(5.0));
        assert_eq!(ShaTangTanQiuSkillEffect.get_conditional_fixed_power_bonus(&s, 0, &skill(40)), 20);
        let s = state_with_weights(None, Some(5.0));
        assert_eq!(ShaTangTanQiuSkillEffect.get_conditional_fixed_power_bonus(&s, 0, &skill(40)), 0);
    }
}

#[cfg(test)]
mod sesan_mixed_bloodline_tests {
    //! 色散混血判定（官方术语表 desc_3015 = 非本系血脉；见数据卡 §7.8）。
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn state_with_target(
        target_types: &[&str],
        bloodline_type: Option<&str>,
        bloodline_element: Option<&str>,
    ) -> BattleState {
        let mk_pet = |idx: usize, types: Vec<String>, bt: Option<String>, be: Option<String>| {
            let spec = BattlePetSpec {
                id: format!("pet_{idx}"),
                name: format!("测试精灵{idx}"),
                types,
                bloodline_type: bt,
                bloodline_element: be,
                ..Default::default()
            };
            PetBattleState {
                spec,
                instance_id: idx as i32,
                max_hp: 100,
                current_hp: 100,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            }
        };
        let sides = vec![
            BattleSide {
                pets: vec![mk_pet(0, vec!["fire".to_string()], Some("type".to_string()), Some("fire".to_string()))],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![mk_pet(
                    1,
                    target_types.iter().map(|s| s.to_string()).collect(),
                    bloodline_type.map(str::to_string),
                    bloodline_element.map(str::to_string),
                )],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ];
        BattleState { sides, turn: 1, ..Default::default() }
    }

    fn sesan_delta(
        target_types: &[&str],
        bloodline_type: Option<&str>,
        bloodline_element: Option<&str>,
    ) -> f64 {
        let s = state_with_target(target_types, bloodline_type, bloodline_element);
        SeSanSkillEffect.get_conditional_power_percent_delta(&s, 0, &BattleSkillSpec::default())
    }

    #[test]
    fn native_type_bloodline_is_not_mixed_even_with_two_types() {
        // 尖嘴狐仙 fire/ice + 火血脉（本系）⇒ 不加成（旧实现误判 +50%）
        assert_eq!(sesan_delta(&["fire", "ice"], Some("type"), Some("fire")), 0.0);
        // 双属性匹配第二属性同样算本系
        assert_eq!(sesan_delta(&["fire", "ice"], Some("type"), Some("ice")), 0.0);
    }

    #[test]
    fn single_type_non_native_bloodline_is_mixed() {
        // 雪灵 ice + 草血脉（非本系）⇒ +50%（旧实现漏加）
        assert_eq!(sesan_delta(&["ice"], Some("type"), Some("grass")), 0.5);
        // 特殊血脉（奇异/污染等以 type+特殊元素传入）⇒ 混血
        assert_eq!(sesan_delta(&["ice"], Some("type"), Some("strange")), 0.5);
        assert_eq!(sesan_delta(&["ice"], Some("type"), Some("polluted")), 0.5);
    }

    #[test]
    fn leader_bloodline_is_mixed() {
        // 黑猫巫师 normal + 首领血脉 ⇒ +50%
        assert_eq!(sesan_delta(&["normal"], Some("leader"), None), 0.5);
        assert_eq!(sesan_delta(&["fire", "ice"], Some("leader"), None), 0.5);
    }

    #[test]
    fn missing_bloodline_is_not_treated_as_mixed() {
        // 血脉缺失无法证明「非本系」：不猜测 +50%（374887 T17 王辉章脑双属性无血脉实证）
        assert_eq!(sesan_delta(&["fire", "ice"], None, None), 0.0);
        assert_eq!(sesan_delta(&["ice"], None, None), 0.0);
        // 畸形空串元素视同缺失，同样按非混血（不对未知猜测）
        assert_eq!(sesan_delta(&["fire", "ice"], Some("type"), Some("")), 0.0);
        assert_eq!(sesan_delta(&["ice"], Some("type"), Some("")), 0.0);
    }
}

#[cfg(test)]
mod conditional_slot_tests {
    //! 条件号位技能按运行时 `skill_slot_order` 判定（传动后位置，数据卡 §7.3/§7.8）。
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn mk_skill(id: &str, name: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            id: id.to_string(),
            name: name.to_string(),
            power: 90,
            r#type: "electric".to_string(),
            category: "magical".to_string(),
            ..Default::default()
        }
    }

    fn state_with_order(order: Vec<i32>, skills: Vec<BattleSkillSpec>) -> BattleState {
        let mk_pet = |idx: usize, skills: Vec<BattleSkillSpec>, order: Vec<i32>| {
            let spec = BattlePetSpec {
                id: format!("pet_{idx}"),
                name: format!("测试精灵{idx}"),
                types: vec!["electric".to_string()],
                skills,
                ..Default::default()
            };
            PetBattleState {
                spec,
                instance_id: idx as i32,
                max_hp: 100,
                current_hp: 100,
                energy: 10,
                energy_cap: 10,
                skill_slot_order: order,
                ..Default::default()
            }
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![mk_pet(0, skills, order)],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![mk_pet(1, vec![], vec![])],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    #[test]
    fn li_zi_zhen_dang_uses_runtime_slot_order() {
        let lz = mk_skill("7070110", "离子震荡");
        let other = mk_skill("7070040", "钢铁洪流");
        let other2 = mk_skill("7070210", "其他");
        // spec index 0 经传动后到 3 号位（order 末位 0）⇒ +40（旧静态索引判 0）
        let s = state_with_order(vec![1, 2, 0], vec![lz.clone(), other.clone(), other2.clone()]);
        assert_eq!(
            LiZiZhenDangSkillEffect.get_conditional_fixed_power_bonus(&s, 0, &lz),
            40
        );
        // spec index 2 经传动后到 1 号位（order 首位 2）⇒ 不加（旧静态索引误判 +40）
        let s = state_with_order(vec![2, 0, 1], vec![lz, other, other2]);
        let lz_spec2 = s.sides[0].current_pet().spec.skills[2].clone();
        assert_eq!(
            LiZiZhenDangSkillEffect.get_conditional_fixed_power_bonus(&s, 0, &lz_spec2),
            0
        );
    }

    #[test]
    fn lun_ban_uses_runtime_slot_order() {
        let lb = mk_skill("7070220", "轮班");
        let other = mk_skill("7070040", "钢铁洪流");
        let other2 = mk_skill("7070210", "其他");
        // spec index 0 经传动后在 2 号位（order 位置 1）⇒ 明分支 1 号位不成立（旧静态索引误判 +65）
        let s = state_with_order(vec![1, 0, 2], vec![lb.clone(), other.clone(), other2.clone()]);
        assert_eq!(
            LunBanSkillEffect.get_conditional_fixed_power_bonus(&s, 0, &lb),
            0
        );
        // spec index 2 经传动后到 1 号位（order 首位 2）⇒ +65（旧静态索引判 0）
        let s = state_with_order(vec![2, 0, 1], vec![lb, other, other2]);
        let lb_spec2 = s.sides[0].current_pet().spec.skills[2].clone();
        assert_eq!(
            LunBanSkillEffect.get_conditional_fixed_power_bonus(&s, 0, &lb_spec2),
            65
        );
    }
}

// Display percentages without exposing floating point multiplication noise.
fn choice_percent(rate: f64) -> String {
    let raw = format!("{:.6}", rate * 100.0);
    raw.trim_end_matches('0').trim_end_matches('.').to_owned()
}
