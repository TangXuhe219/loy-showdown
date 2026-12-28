//! 合集/机制文件：承载多个技能效果注册；官方名以 skill_effect_registry.rs 与 tools/audit_engine_wiring.py F 反查表为准，勿从文件名/结构体名猜技能名。
//! S4 赛季（2026-09）技能效果处理器（ADR-042 批次 3，第一子批 15 个）。
//!
//! 描述来源：seed.db `skills` 表 `season='S4'`（与 Bwiki 同步）。
//! 纯伤害技能（广播/暴打）不在此列——通用数据通道已覆盖；
//! 引力偏转/无风（应对分支）、重组（幻系附加）、观测者效应（月陨星状态）、
//! 掉包（增益反转）、暖阳（威力成长）语义需机制研究/实测校正，留批次 3 后续
//! （见 ADR-042 D5/D6 显式登记，禁止静默缺席）。
//!
//! 2026-09-21 修正：「惊鸿一瞥」的迅捷语义按官方描述文本改判为**技能自带**
//! （原「授予全部携带技能迅捷」为 ADR-042 推断，已按 CORR-BATTLE-003 回落文本）。
//!
//! 依赖 ADR-042 基建 ctx 方法：`last_turn_skill_types_contain` /
//! `has_switched_in_this_turn` / `count_team_distinct_types` / `lose_energy_all_pets`。

use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

// ── 星陨组（攻击后条件施加星陨印记）──

/// 奇点 — 造成魔伤；若上回合双方有精灵使用水系技能，敌方获得 4 层星陨印记。
pub struct QiDianSkillEffect;
impl SkillEffect for QiDianSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        if ctx.last_turn_skill_types_contain("water") {
            ctx.add_mark(defender_idx, MarkType::Meteor, ctx.battle_rules().param_i32(235, 4));
            ctx.add_log(format!("    [{}] 上回合有水系技能，敌方获得 {v0} 层星陨印记", skill.name,
                v0 = ctx.battle_rules().param_i32(235, 4)));
        }
    }
}

/// 量子涨落 — 造成物伤；若敌方没有星陨印记，则敌方获得 3 层星陨印记。
pub struct LiangZiZhangLuoSkillEffect;
impl SkillEffect for LiangZiZhangLuoSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        if ctx.get_mark_stacks(defender_idx, MarkType::Meteor) == 0 {
            ctx.add_mark(defender_idx, MarkType::Meteor, ctx.battle_rules().param_i32(179, 3));
            ctx.add_log(format!("    [{}] 敌方无星陨印记，获得 {v0} 层", skill.name,
                v0 = ctx.battle_rules().param_i32(179, 3)));
        }
    }
}

// ── 增益组（状态技能）──

/// 仰望夜空 — 自己获得魔攻和魔防 +70%。
pub struct YangWangYeKongSkillEffect;
impl SkillEffect for YangWangYeKongSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(408, 7));
        ctx.apply_buff(attacker_idx, "magicDefense", ctx.battle_rules().param_i32(409, 7));
        ctx.add_log(format!("    [仰望夜空] 魔攻+{v0}%、魔防+{v1}%",
                v0 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(408, 7)),
                v1 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(409, 7))));
    }
}

/// 星火 — 敌方获得 8 层灼烧；若上回合双方有精灵使用光系技能，额外获得 12 层灼烧。
pub struct XingHuoSkillEffect;
impl SkillEffect for XingHuoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        let defender_idx = ctx.opponent_index(attacker_idx);
        ctx.add_status(defender_idx, StatusType::Burn, ctx.battle_rules().param_i32(393, 8));
        if ctx.last_turn_skill_types_contain("light") {
            ctx.add_status(defender_idx, StatusType::Burn, ctx.battle_rules().param_i32(394, 12));
            ctx.add_log(format!("    [{}] 上回合有光系技能，额外 {v0} 层灼烧", skill.name,
                v0 = ctx.battle_rules().param_i32(394, 12)));
        }
    }
}

/// 分光 — 自己获得魔攻 +20%；己方队伍中精灵每有 1 个不同的系别，额外获得魔攻 +10%。
pub struct FenGuangSkillEffect;
impl SkillEffect for FenGuangSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let distinct = ctx.count_team_distinct_types(attacker_idx);
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(84, 2) + distinct);
        ctx.add_log(format!("    [分光] 魔攻+{v0}%，队伍 {} 个不同系别，共+{}%",
            distinct,
            ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(84, 2) + distinct),
                v0 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(84, 2))));
    }
}

// ── 能量组 ──

/// 掠影 — 造成物伤；若上回合双方有精灵使用火系技能，偷取敌方 3 能量。
pub struct LueYingSkillEffect;
impl SkillEffect for LueYingSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        if ctx.last_turn_skill_types_contain("fire") {
            ctx.steal_energy_from(attacker_idx, defender_idx, ctx.battle_rules().param_i32(190, 3));
            ctx.add_log(format!("    [{}] 上回合有火系技能，偷取敌方 {v0} 能量", skill.name,
                v0 = ctx.battle_rules().param_i32(190, 3)));
        }
    }
}

/// 回收 — 造成魔伤；若敌方本回合更换精灵，敌方失去 4 能量。
pub struct HuiShouSkillEffect;
impl SkillEffect for HuiShouSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        if ctx.has_switched_in_this_turn(defender_idx) {
            ctx.lose_energy(defender_idx, ctx.battle_rules().param_i32(126, 4));
            ctx.add_log(format!("    [{}] 敌方本回合更换过精灵，失去 {v0} 能量", skill.name,
                v0 = ctx.battle_rules().param_i32(126, 4)));
        }
    }
}

/// 麦芒 — 造成物伤；若上回合双方有精灵使用萌系技能，自己回复 7 能量。
pub struct MaiMangSkillEffect;
impl SkillEffect for MaiMangSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        if ctx.last_turn_skill_types_contain("cute") {
            ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(199, 7));
            ctx.add_log(format!("    [{}] 上回合有萌系技能，回复 {v0} 能量", skill.name,
                v0 = ctx.battle_rules().param_i32(199, 7)));
        }
    }
}

/// 小型打劫 — 敌方队伍中所有精灵失去 1 能量。
pub struct XiaoXingDaJieSkillEffect;
impl SkillEffect for XiaoXingDaJieSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.lose_energy_all_pets(ctx.opponent_index(attacker_idx), ctx.battle_rules().param_i32(714, 1));
        ctx.add_log(format!("    [小型打劫] 敌方队伍所有精灵失去 {v0} 能量",
                v0 = ctx.battle_rules().param_i32(714, 1)));
    }
}

/// 离魂术 — 偷取敌方 2 能量，脱离。
pub struct LiHunShuSkillEffect;
impl SkillEffect for LiHunShuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let defender_idx = ctx.opponent_index(attacker_idx);
        ctx.steal_energy_from(attacker_idx, defender_idx, ctx.battle_rules().param_i32(170, 2));
        ctx.set_switch_out(attacker_idx);
        ctx.add_log(format!("    [离魂术] 偷取敌方 {v0} 能量，脱离",
                v0 = ctx.battle_rules().param_i32(170, 2)));
    }
}

/// 闪光弹 — 造成物伤，自己脱离。
pub struct ShanGuangDanSkillEffect;
impl SkillEffect for ShanGuangDanSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.set_switch_out(attacker_idx);
        ctx.add_log("    [闪光弹] 使用后脱离".to_string());
    }
}

// ── 条件修正组 ──

/// 月蚀 — 造成物伤；若敌方生命低于 50%，本次技能能耗 -3。
pub struct YueShiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YueShiSkillEffect);
impl SkillEffect for YueShiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let defender_idx = 1 - attacker_idx;
        let pet = state.sides[defender_idx].current_pet();
        if pet.max_hp > 0 && pet.current_hp * self.bound_rules().param_i32(431, 2) < pet.max_hp {
            -self.bound_rules().param_i32(432, 3)
        } else {
            0
        }
    }
}

/// 拖拉机 — 造成物伤；位于 1 号位时，先手 +1。（传动 1 由技能数据 transmission 字段承载）
pub struct TuoLaJiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub TuoLaJiSkillEffect);
impl SkillEffect for TuoLaJiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_priority_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let side = &state.sides[attacker_idx];
        match side.pets.first() {
            Some(lead) if lead.instance_id == side.current_pet().instance_id => self.bound_rules().param_i32(816, 1),
            _ => 0,
        }
    }
}

// ── 奉献组 ──

/// 信息素 — 己方队伍获得 1 次随机奉献；若上回合双方有精灵使用地系技能，额外获得 3 次随机奉献。
pub struct XinSuSkillEffect;
impl SkillEffect for XinSuSkillEffect {
    /// ADR-404 D：奉献相关（1 次随机奉献；地系条件追加 3 次）。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::random_devotion()]
    }

    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        ctx.grant_random_devotion(attacker_idx, ctx.battle_rules().param_i32(389, 1));
        if ctx.last_turn_skill_types_contain("ground") {
            ctx.grant_random_devotion(attacker_idx, ctx.battle_rules().param_i32(390, 3));
            ctx.add_log(format!("    [{}] 上回合有地系技能，额外 {v0} 次随机奉献", skill.name,
                v0 = ctx.battle_rules().param_i32(390, 3)));
        }
    }
}

/// 迁飞扩散 — 造成物伤；若敌方本回合更换精灵，己方队伍获得 3 次随机奉献。
pub struct QianFeiKuoSanSkillEffect;
impl SkillEffect for QianFeiKuoSanSkillEffect {
    /// ADR-404 D：奉献相关（敌方换人 ⇒ 3 次随机奉献）。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::random_devotion()]
    }

    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        if ctx.has_switched_in_this_turn(defender_idx) {
            ctx.grant_random_devotion(attacker_idx, ctx.battle_rules().param_i32(251, 3));
            ctx.add_log(format!("    [{}] 敌方本回合更换过精灵，己方获得 {v0} 次随机奉献", skill.name,
                v0 = ctx.battle_rules().param_i32(251, 3)));
        }
    }
}

/// 暖阳 — 造成物伤；每使用 1 次其他火系技能，威力永久 +60，使用本技能后重置。
///
/// 实现：注册为被动监听（仅持有者出技能时派发）——
/// - 使用其他火系技能 → `add_skill_power_delta(本技能, +60)`（线性累积，生效于后续使用）；
/// - 使用暖阳本技能 → 本次的累计威力已在上文结算生效，随后 `reset_skill_power_delta` 清零。
/// 口径（1.112.0.179 / 2026.10 公告：每火系技能 +40→+60，DBT-ENGINE-055）。
pub struct NuanYangSkillEffect;
impl SkillEffect for NuanYangSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        if used_skill.name == own_skill.name {
            ctx.reset_skill_power_delta(side_idx, &own_skill.name);
            ctx.add_log(format!("    [{}] 累计威力加成已重置", own_skill.name));
        } else if used_skill.r#type == "fire" {
            ctx.add_skill_power_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(215, 60));
            ctx.add_log(format!("    [{}] 其他火系技能使用，威力永久+{v0}", own_skill.name,
                v0 = ctx.battle_rules().param_i32(215, 60)));
        }
    }
}

/// 掉包 — 敌方的属性增益变为对应的属性减益。
///
/// 实现：`invert_positive_stat_buffs` 把敌方 Typed 能力阶段正档（攻击/魔攻/物防/魔防/
/// 速度/威力）原地取反（+N 档 → -N 档，极性同步翻负）；Positive{} 特殊增益
/// （吸血/连击/能耗类）不属于「属性增益」，不处理（口径登记 ADR-042 D6）。
pub struct DiaoBaoSkillEffect;
impl SkillEffect for DiaoBaoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let defender_idx = ctx.opponent_index(attacker_idx);
        let inverted = ctx.invert_positive_stat_buffs(defender_idx);
        ctx.add_log(format!(
            "    [掉包] 敌方 {} 条属性增益变为对应减益",
            inverted
        ));
    }
}

// ── 批次 3 第二子批（2026-09-16，应对分支/迅捷/幻系附加/登场状态）──

/// 引力偏转 — 减伤 80%，应对攻击：以魔法伤害触发敌方的星陨效果（正常消耗层数）。
///
/// 基础减伤走本效果；应对分支的星陨引爆走引擎统一引爆漏斗
/// （`trigger_starfall_explosion`，魔法乘区 + 正常消耗），由
/// skill_phase_resolver 防御路径按技能名接线（效果层无 engine 访问）。
pub struct YinLiPianZhuanSkillEffect;
impl SkillEffect for YinLiPianZhuanSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_damage_multiplier(attacker_idx, ctx.battle_rules().param_f64(110, 0.2));
        ctx.add_log(format!("    [引力偏转] 减伤 {v0}%",
                v0 = ((1.0 - ctx.battle_rules().param_f64(110, 0.2)) * 100.0).round() as i64));
    }
}

/// 无风 — 减伤 50%，应对攻击：敌方和自己均脱离。
pub struct WuFengSkillEffect;
impl SkillEffect for WuFengSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_damage_multiplier(attacker_idx, ctx.battle_rules().param_f64(96, 0.5));
        ctx.add_log(format!("    [无风] 减伤 {v0}%",
                v0 = ((1.0 - ctx.battle_rules().param_f64(96, 0.5)) * 100.0).round() as i64));
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        // 应对成功：双方（防御持有者 + 攻击方）均脱离
        // CORR-BATTLE-011:新上场精灵免疫脱离(当回合换入即攻的迅捷精灵用例:
        // 敌方迅捷换入攻击无风使用者 → 敌方免疫,仅无风使用者被换下)。
        if ctx.has_switched_in_this_turn(attacker_idx) {
            ctx.add_log("    [无风] 自身本回合换入,免疫脱离".to_string());
        } else {
            ctx.set_switch_out(attacker_idx);
        }
        if ctx.has_switched_in_this_turn(defender_idx) {
            ctx.add_log("    [无风] 攻击方为本回合新上场,免疫脱离".to_string());
        } else {
            ctx.set_switch_out(defender_idx);
        }
        ctx.add_log("    [无风] 应对攻击：脱离结算(新上场精灵除外)".to_string());
    }
}

/// 汇流 — 雨天的回合数延长 4 回合，应对防御：改为延长 8 回合。
///
/// 依赖数据侧 counter_type='counter_defense'（应对防御标记）+
/// `get_countered_skill_spec` 分支判定。
pub struct HuiLiuSkillEffect;
impl SkillEffect for HuiLiuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        let countered = ctx.get_countered_skill_spec(attacker_idx).is_some();
        let extra = if countered { ctx.battle_rules().param_i32(624, 8) } else { ctx.battle_rules().param_i32(625, 4) };
        ctx.extend_weather(crate::models::battle_state::Weather::Rain, extra);
        ctx.add_log(format!(
            "    [{}] 雨天延长 {} 回合（当前剩余 {}）",
            skill.name,
            extra,
            ctx.get_weather_turns()
        ));
    }
}

/// 惊鸿一瞥 — 自己获得连击数 +1，迅捷。
///
/// - 连击数 +1：trait_buffs["hitCount"] +1（引擎连击派生规则：仅连击技能生效）；
/// - 迅捷：**本技能自带**（`skills.is_swift=1`）。描述末尾「迅捷。」与「羽化加速」
///   「翼击」同形，均为官方术语 desc_id=1005「并带有迅捷的技能」所指的**技能属性**，
///   由引擎 `check_swift` 在主动换人入场时自动释放；**本效果不授予其他技能迅捷**。
///
/// 2026-09-21 修正（CORR-BATTLE-003：官方描述文本为唯一效果语义真源）
/// ---------------------------------------------------------------
/// 原实现调用 `set_all_skills_swift_granted`（把迅捷授予自身**全部**携带技能），
/// 属 ADR-042 落地时的推断（该 ADR 自身已登记「语义需机制研究/实测校正」）。官方文本
/// 只说本技能「迅捷」，未用「获得迅捷」措辞——对照「月影交错」的
/// 「本技能获得迅捷」才是授予语义 → 按文本改为「本技能自带迅捷」。
/// 数据侧同步置 `skills.is_swift=1`（tools/backfill_skill_mechanic_flags.py）。
pub struct JingHongYiPieSkillEffect;
impl SkillEffect for JingHongYiPieSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.add_trait_buff(attacker_idx, "hitCount", ctx.battle_rules().param_i32(637, 1));
        ctx.add_log(format!("    [惊鸿一瞥] 连击数+{v0}（本技能自带迅捷）",
                v0 = ctx.battle_rules().param_i32(637, 1)));
    }
}

/// 月影交错 — 造成物伤，2 连击（数据 max_hits=2）；
/// 若上回合双方有精灵使用幻系技能，本技能获得迅捷。
///
/// 注册为被动监听：自身使用时判定条件并授予迅捷（跨回合顺延，
/// 主动换人入场时经 check_swift 释放并消费）。
pub struct YueYingJiaoCuoSkillEffect;
impl SkillEffect for YueYingJiaoCuoSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        if used_skill.name != own_skill.name {
            return;
        }
        if ctx.last_turn_skill_types_contain("phantom") {
            ctx.set_skill_swift_granted(side_idx, &own_skill.name);
            ctx.add_log(format!(
                "    [{}] 上回合有幻系技能，本技能获得迅捷",
                own_skill.name
            ));
        }
    }
}

/// 重组 — 下一次攻击时，额外造成 100% 幻系伤害，应对防御：改为额外造成 300% 幻系伤害。
///
/// 用户口径（2026-09-16）：下一次攻击可顺延，只要在场可跨回合。
/// 基 = 主段实际伤害（口径登记 ADR-042 D6）；消费在 skill_phase_resolver
/// 主伤害结算后（`pending_phantom_rider`）。
pub struct ChongZuSkillEffect;
impl SkillEffect for ChongZuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let countered = ctx.get_countered_skill_spec(attacker_idx).is_some();
        let multiplier = if countered { ctx.battle_rules().param_f64(19, 3.0) } else { 1.0 };
        ctx.set_pending_phantom_rider(attacker_idx, multiplier);
        ctx.add_log(format!(
            "    [重组] 下一次攻击额外造成 {}% 幻系伤害（可跨回合顺延）",
            (multiplier * 100.0) as i32
        ));
    }
}

/// 观测者效应 — 自己脱离，更换入场的精灵以月陨星状态登场。
///
/// 「月陨星状态」= 登场具名标记（trait_buffs["月陨星状态"]，同木桶戏法模式，
/// 用户口径 2026-09-16：与木桶/狂欢的惊喜同实现，仅名词不同）。
pub struct GuanCeZheXiaoYingSkillEffect;
impl SkillEffect for GuanCeZheXiaoYingSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.set_switch_out(attacker_idx);
        ctx.set_pending_entry_state(attacker_idx, "月陨星状态".to_string());
        ctx.add_log("    [观测者效应] 脱离，换入场精灵将以「月陨星状态」登场".to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::pet_battle_state::PetBattleState;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn meteor(state: &BattleState, side: usize) -> i32 {
        state.sides[side].stacks_of(MarkType::Meteor)
    }

    /// 惊鸿一瞥（2026-09-21 改判）：只加连击数 buff，**不**把迅捷授予其他技能
    /// ——官方文本「自己获得连击数+1，迅捷。」中的「迅捷」是技能自身属性
    /// （术语 desc_id=1005），由 `skills.is_swift=1` 驱动 `check_swift`，
    /// 而非「获得迅捷」式的授予通道（对照月影交错）。
    #[test]
    fn jing_hong_yi_pie_grants_hit_count_but_not_swift() {
        let mut state = create_test_battle_state();
        let effect = JingHongYiPieSkillEffect;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_status_effect(&mut ctx, 0, &BattleSkillSpec::default());
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(
            pet.trait_buffs.get("hitCount").copied(),
            Some(1),
            "应获得连击数 +1"
        );
        assert!(
            pet.skill_overrides
                .values()
                .all(|o| !o.is_swift_granted),
            "不得授予任何技能迅捷（迅捷为本技能自带属性，见函数注释）"
        );
    }

    #[test]
    fn qi_dian_grants_meteor_when_water_used_last_turn() {
        let mut state = create_test_battle_state();
        state.last_turn_used_skill_types.insert("water".to_string());
        let effect = QiDianSkillEffect;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(
                &mut ctx, 0, 1, &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        assert_eq!(meteor(&state, 1), 4, "上回合有水系 → 敌方 4 层星陨");
    }

    #[test]
    fn qi_dian_no_meteor_without_water() {
        let mut state = create_test_battle_state();
        let effect = QiDianSkillEffect;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(
                &mut ctx, 0, 1, &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        assert_eq!(meteor(&state, 1), 0, "上回合无水系 → 不施加");
    }

    #[test]
    fn liang_zi_zhang_luo_only_when_no_existing_meteor() {
        let mut state = create_test_battle_state();
        let effect = LiangZiZhangLuoSkillEffect;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(
                &mut ctx, 0, 1, &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        assert_eq!(meteor(&state, 1), 3, "无星陨 → 获得 3 层");
        // 已有星陨时不再施加
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(
                &mut ctx, 0, 1, &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        assert_eq!(meteor(&state, 1), 3, "已有星陨 → 不重复施加");
    }

    #[test]
    fn yang_wang_ye_kong_buffs_both_magic_stats() {
        let mut state = create_test_battle_state();
        let effect = YangWangYeKongSkillEffect;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &BattleSkillSpec::default());
        }
        let pet = state.sides[0].current_pet();
        let positive: i32 = pet
            .buffs
            .values()
            .filter(|e| e.polarity != crate::models::buff::BuffPolarity::Negative)
            .map(|e| e.stacks)
            .sum();
        let negative: i32 = pet
            .buffs
            .values()
            .filter(|e| e.polarity == crate::models::buff::BuffPolarity::Negative)
            .map(|e| e.stacks)
            .sum();
        assert_eq!(positive, 14, "魔攻+魔防共 +14 档（70%+70%）");
        assert_eq!(negative, 0, "无负向条目");
    }

    #[test]
    fn xing_huo_applies_burn_with_light_bonus() {
        let mut state = create_test_battle_state();
        state.last_turn_used_skill_types.insert("light".to_string());
        let effect = XingHuoSkillEffect;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &BattleSkillSpec::default());
        }
        let burn: i32 = state.sides[1]
            .current_pet()
            .status_effects
            .iter()
            .filter(|s| s.r#type == StatusType::Burn)
            .map(|s| s.stacks)
            .sum();
        assert_eq!(burn, 20, "8 + 12（上回合有光系）= 20 层灼烧");
    }

    #[test]
    fn fen_guang_scales_with_team_distinct_types() {
        let mut state = create_test_battle_state();
        // 己方在场精灵带 2 个不同属性 → distinct = 2
        state.sides[0].current_pet_mut().spec.types =
            vec!["fire".to_string(), "water".to_string()];
        let effect = FenGuangSkillEffect;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &BattleSkillSpec::default());
        }
        let pet = state.sides[0].current_pet();
        let positive: i32 = pet
            .buffs
            .values()
            .filter(|e| e.polarity != crate::models::buff::BuffPolarity::Negative)
            .map(|e| e.stacks)
            .sum();
        assert_eq!(positive, 4, "魔攻 = 2 + 2 系别 = +40%");
    }

    #[test]
    fn lve_ying_steals_energy_on_fire_history() {
        let mut state = create_test_battle_state();
        state.last_turn_used_skill_types.insert("fire".to_string());
        // 攻击方降能量，避免 +3 被上限（10）钳制
        state.sides[0].current_pet_mut().energy = 5;
        let before_def = state.sides[1].current_pet().energy;
        let effect = LueYingSkillEffect;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(
                &mut ctx, 0, 1, &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        assert_eq!(state.sides[1].current_pet().energy, before_def - 3, "敌方 -3 能量");
        assert_eq!(state.sides[0].current_pet().energy, 8, "自己 +3 能量（5→8）");
    }

    #[test]
    fn hui_shou_drains_energy_only_if_enemy_switched_in() {
        let mut state = create_test_battle_state();
        let effect = HuiShouSkillEffect;
        let before = state.sides[1].current_pet().energy;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(
                &mut ctx, 0, 1, &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        assert_eq!(state.sides[1].current_pet().energy, before, "敌方未换人 → 不触发");
        state.switched_in_this_turn.insert(1);
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(
                &mut ctx, 0, 1, &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        assert_eq!(state.sides[1].current_pet().energy, before - 4, "敌方换过人 → -4 能量");
    }

    #[test]
    fn xiao_xing_da_jie_drains_all_enemy_pets() {
        use crate::models::battle_pet_spec::BattlePetSpec;
        use crate::models::pet_battle_state::PetBattleState;
        let mut state = create_test_battle_state();
        // 给敌方加一只场下精灵，验证全员扣能
        state.sides[1].pets.push(PetBattleState {
            spec: BattlePetSpec {
                id: "bench".to_string(),
                name: "场下".to_string(),
                ..Default::default()
            },
            instance_id: 99,
            max_hp: 100,
            current_hp: 100,
            energy: 5,
            energy_cap: 10,
            ..Default::default()
        });
        let effect = XiaoXingDaJieSkillEffect;
        let before: Vec<i32> = state.sides[1].pets.iter().map(|p| p.energy).collect();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &BattleSkillSpec::default());
        }
        for (pet, b) in state.sides[1].pets.iter().zip(&before) {
            assert_eq!(pet.energy, b - 1, "敌方全员（{}）各 -1 能量", pet.spec.name);
        }
    }

    #[test]
    fn li_hun_shu_steals_and_switches_out() {
        let mut state = create_test_battle_state();
        // 攻击方降能量，避免 +2 被上限（10）钳制
        state.sides[0].current_pet_mut().energy = 5;
        let before_def = state.sides[1].current_pet().energy;
        let effect = LiHunShuSkillEffect;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &BattleSkillSpec::default());
        }
        assert_eq!(state.sides[1].current_pet().energy, before_def - 2);
        assert_eq!(state.sides[0].current_pet().energy, 7, "自己 +2 能量（5→7）");
        assert!(
            state.sides[0].current_pet().pending_switch_out,
            "使用后脱离"
        );
    }

    #[test]
    fn yue_shi_cost_discount_below_half_hp() {
        let mut state = create_test_battle_state();
        state.sides[1].current_pet_mut().current_hp = 40; // 40%
        state.sides[1].current_pet_mut().max_hp = 100;
        let effect = YueShiSkillEffect;
        assert_eq!(
            effect.get_conditional_cost_delta(&state, 0, &BattleSkillSpec::default()),
            -3,
            "敌方生命 <50% → 能耗 -3"
        );
        state.sides[1].current_pet_mut().current_hp = 60;
        assert_eq!(
            effect.get_conditional_cost_delta(&state, 0, &BattleSkillSpec::default()),
            0,
            "敌方生命 ≥50% → 无折扣"
        );
    }

    #[test]
    fn tuo_la_ji_priority_only_in_lead_slot() {
        let mut state = create_test_battle_state();
        let effect = TuoLaJiSkillEffect;
        assert_eq!(
            effect.get_conditional_priority_delta(&state, 0, &BattleSkillSpec::default()),
            1,
            "1 号位（pets[0] 在场）→ 先手 +1"
        );
    }

    #[test]
    fn xin_su_grants_devotion_with_ground_bonus() {
        let mut state = create_test_battle_state();
        state.last_turn_used_skill_types.insert("ground".to_string());
        let before: i32 = state.sides[0].devotions.values().sum();
        let effect = XinSuSkillEffect;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &BattleSkillSpec::default());
        }
        let gained: i32 = state.sides[0].devotions.values().sum::<i32>() - before;
        assert_eq!(gained, 4, "1 + 3（上回合有地系）= 4 次随机奉献");
    }

    #[test]
    fn qian_fei_kuo_san_grants_devotion_on_enemy_switch() {
        let mut state = create_test_battle_state();
        state.switched_in_this_turn.insert(1);
        let before: i32 = state.sides[0].devotions.values().sum();
        let effect = QianFeiKuoSanSkillEffect;
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            effect.apply_after_damage(
                &mut ctx, 0, 1, &BattleSkillSpec::default(),
                &DamageResult::new(100, 80, 80, 1.0, 1, 100),
            );
        }
        let gained: i32 = state.sides[0].devotions.values().sum::<i32>() - before;
        assert_eq!(gained, 3, "敌方换过人 → 3 次奉献");
    }

    #[test]
    fn nuan_yang_accumulates_and_resets() {
        let mut state = create_test_battle_state();
        let nuan_yang = BattleSkillSpec {
            name: "暖阳".to_string(),
            r#type: "fire".to_string(),
            ..Default::default()
        };
        let other_fire = BattleSkillSpec {
            name: "火花".to_string(),
            r#type: "fire".to_string(),
            ..Default::default()
        };
        let effect = NuanYangSkillEffect;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            // 使用 2 次其他火系技能 → 累计 +120（2026.10 公告 +60/次）
            effect.on_after_skill_used(&mut ctx, 0, &nuan_yang, &other_fire);
            effect.on_after_skill_used(&mut ctx, 0, &nuan_yang, &other_fire);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(
            pet.skill_overrides.get("暖阳").map(|o| o.power_delta),
            Some(120),
            "2 次其他火系 → 威力永久 +120（每次 +60）"
        );
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            // 使用暖阳本身 → 重置
            effect.on_after_skill_used(&mut ctx, 0, &nuan_yang, &nuan_yang);
        }
        let pet = state.sides[0].current_pet();
        assert_eq!(
            pet.skill_overrides.get("暖阳").map(|o| o.power_delta),
            Some(0),
            "使用后重置"
        );
    }

    #[test]
    fn nuan_yang_ignores_non_fire() {
        let mut state = create_test_battle_state();
        let nuan_yang = BattleSkillSpec {
            name: "暖阳".to_string(),
            r#type: "fire".to_string(),
            ..Default::default()
        };
        let water_skill = BattleSkillSpec {
            name: "水枪".to_string(),
            r#type: "water".to_string(),
            ..Default::default()
        };
        let effect = NuanYangSkillEffect;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &nuan_yang, &water_skill);
        }
        let pet = state.sides[0].current_pet();
        assert!(
            pet.skill_overrides.get("暖阳").map(|o| o.power_delta).unwrap_or(0) == 0,
            "非火系技能不累计"
        );
    }

    #[test]
    fn hui_liu_extends_rain_counter_branch() {
        let mut state = create_test_battle_state();
        state.weather = crate::models::battle_state::Weather::Rain;
        state.weather_turns = 2;
        let effect = HuiLiuSkillEffect;
        let skill = BattleSkillSpec {
            name: "汇流".to_string(),
            ..Default::default()
        };
        // 非应对：+4
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &skill);
        }
        assert_eq!(state.weather_turns, 6, "雨天延长 4 回合");
        // 应对防御：+8
        state
            .phase_context
            .countered_skill_specs
            .insert(0, BattleSkillSpec::default());
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &skill);
        }
        assert_eq!(state.weather_turns, 14, "应对防御分支延长 8 回合");
    }

    #[test]
    fn guan_ce_zhe_sets_switch_out_and_entry_state() {
        let mut state = create_test_battle_state();
        let effect = GuanCeZheXiaoYingSkillEffect;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &BattleSkillSpec::default());
        }
        assert!(state.sides[0].current_pet().pending_switch_out, "使用后脱离");
        assert_eq!(
            state.pending_entry_state_by_side[0].as_deref(),
            Some("月陨星状态"),
            "下次入场携带月陨星状态"
        );
    }

    #[test]
    fn chong_zu_sets_rider_counter_branch_x3() {
        let mut state = create_test_battle_state();
        let effect = ChongZuSkillEffect;
        let skill = BattleSkillSpec {
            name: "重组".to_string(),
            ..Default::default()
        };
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &skill);
        }
        assert_eq!(
            state.sides[0].current_pet().pending_phantom_rider,
            Some(1.0),
            "非应对 → 100%"
        );
        state
            .phase_context
            .countered_skill_specs
            .insert(0, BattleSkillSpec::default());
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &skill);
        }
        assert_eq!(
            state.sides[0].current_pet().pending_phantom_rider,
            Some(3.0),
            "应对防御 → 300%（覆盖语义）"
        );
    }

    #[test]
    fn yue_ying_jiao_cuo_grants_swift_on_phantom_history() {
        let mut state = create_test_battle_state();
        let own = BattleSkillSpec {
            name: "月影交错".to_string(),
            ..Default::default()
        };
        let effect = YueYingJiaoCuoSkillEffect;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
        }
        let granted = state.sides[0]
            .current_pet()
            .skill_overrides
            .get("月影交错")
            .map(|o| o.is_swift_granted)
            .unwrap_or(false);
        assert!(!granted, "上回合无幻系 → 不授予");
        state.last_turn_used_skill_types.insert("phantom".to_string());
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
        }
        let granted = state.sides[0]
            .current_pet()
            .skill_overrides
            .get("月影交错")
            .map(|o| o.is_swift_granted)
            .unwrap_or(false);
        assert!(granted, "上回合有幻系 → 授予迅捷");
    }

    #[test]
    fn diao_bao_inverts_positive_stat_buffs() {
        let mut state = create_test_battle_state();
        // 敌方：魔攻 +7 / 物攻 +3（Typed 正档）→ 掉包后应变负档
        let effect = DiaoBaoSkillEffect;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ctx.apply_buff(1, "magicAttack", 7);
            ctx.apply_buff(1, "attack", 3);
        }
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &BattleSkillSpec::default());
        }
        let pet = state.sides[1].current_pet();
        let positives = pet
            .buffs
            .values()
            .filter(|e| e.stacks > 0)
            .count();
        let negatives: i32 = pet
            .buffs
            .values()
            .filter(|e| e.stacks < 0)
            .map(|e| e.stacks)
            .sum();
        assert_eq!(positives, 0, "无残留正档");
        assert_eq!(negatives, -10, "全部取反（-7 与 -3）");
    }
}
