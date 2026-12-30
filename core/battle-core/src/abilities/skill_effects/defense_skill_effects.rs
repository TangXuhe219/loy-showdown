//! 合集/机制文件：承载多个技能效果注册；官方名以 skill_effect_registry.rs 与 tools/audit_engine_wiring.py F 反查表为准，勿从文件名/结构体名猜技能名。
//! 防御 / 应对类技能效果（官方文本口径，2026-09-21 全量校准）。
//!
//! 数值与语义真源
//! --------------
//! - **效果语义**：种子库 `skills.description` 官方描述文本（L1-018 / CORR-BATTLE-003：
//!   官方文本为唯一语义真源，参考端实现不作基准）。
//! - **减伤数值**：种子库 `skills.defense_damage_reduction`（0.x = 减伤 x0%），
//!   写入 `incoming_damage_multiplier_this_turn = 1 - reduction`。
//!   历史缺陷（DBT-ENGINE-006）：本文件曾把**所有**减伤一律写死 0.50，
//!   且给 status 类技能也赋了 0.50（其数据列为 0.0）——本批按数据列逐条修正。
//!
//! 「基础效果 / 应对效果」的写法
//! ----------------------------
//! 官方文本形如「基础效果，应对攻击/防御：应对效果」，其中应对效果分两类：
//! - **改为**（替换语义）：基础效果照常施加，应对成功时在
//!   [`SkillEffect::apply_on_counter_success`] 里追加**差额**
//!   （如「剧毒」基础 3 层 + 应对追加 5 层 = 8 层，对齐参考端同款实现）；
//!   需要"覆盖"表达时在应对分支里反向抵消（如「暗箱操作」先自减、应对改为敌方时先把自身减益抵消）。
//! - **额外**（追加语义）：基础效果 + 应对分支追加。
//!
//! 应对分支可靠取到被应对技能（[EffectContext::get_countered_skill_spec]）；
//! 需要"敌方本回合所选技能 / 防御技能反击伤害 / 技能复制"等尚无通道的部分，
//! 逐条标注 `[PENDING·DBT-ENGINE-006]` 并在数据债台账登记（L1-019 不静默）。

use crate::abilities::rule_capability::RuleCapability;
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

/// 防御技能减伤：写入受击倍率 `1 - reduction`（reduction 取
/// `skills.defense_damage_reduction`，即官方文本「减伤X%」）。
///
/// 倍率按 3 位小数取整：避免 `1.0 - 0.7` 产生 0.30000000000000004
/// （该值会原样进快照/协议与伤害乘区，测试与展示都不干净）。
fn reduce(ctx: &mut dyn EffectContext, side: usize, reduction: f64) {
    let multiplier = ((1.0 - reduction).clamp(0.0, 1.0) * 1000.0).round() / 1000.0;
    ctx.set_damage_multiplier(side, multiplier);
}

// ══════════════════════════════════════════════════════════════════
// A. 纯减伤（应对攻击，无额外效果）
// ══════════════════════════════════════════════════════════════════

/// 防御 — 减伤70%，应对攻击。
pub struct FangYuSkillEffect;
impl SkillEffect for FangYuSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(37, 0.70);
        reduce(ctx, attacker_idx, amount);
    }
}

/// 风墙 — 减伤50%，迅捷（`skills.is_swift` 由引擎迅捷判定消费），应对攻击。
pub struct FengQiangSkillEffect;
impl SkillEffect for FengQiangSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(39, 0.50);
        reduce(ctx, attacker_idx, amount);
    }
}

/// 守护咒 — 减伤90%，应对攻击（巧变：龙系状态技能，见 `skills.qiao_bian_scope`）。
pub struct ShouHuZhouSkillEffect;
impl SkillEffect for ShouHuZhouSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(80, 0.90);
        reduce(ctx, attacker_idx, amount);
    }
}

/// 毒肽 — 减伤70%，应对攻击（巧变：毒系状态技能）。
pub struct DuTaiSkillEffect;
impl SkillEffect for DuTaiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(33, 0.70);
        reduce(ctx, attacker_idx, amount);
    }
}

/// 遁地 — 减伤50%**并脱离**，应对攻击。
pub struct DunDiSkillEffect;
impl SkillEffect for DunDiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(34, 0.50);
        reduce(ctx, attacker_idx, amount);
        ctx.set_switch_out(attacker_idx);
    }
}

/// 硬化 — 减伤90%；**若上次使用攻击技能则本技能能耗 -2**，应对攻击。
///
/// 条件能耗经 [`SkillEffect::get_conditional_cost_delta`] 查询
/// （`BattleState::last_turn_used_attack_skill` 为上回合快照）。
pub struct YingHuaSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YingHuaSkillEffect);
impl SkillEffect for YingHuaSkillEffect {
    crate::balance::bind_handler!();
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(111, 0.90);
        reduce(ctx, attacker_idx, amount);
    }

    fn get_conditional_cost_delta(
        &self,
        state: &crate::models::battle_state::BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        if state.last_turn_used_attack_skill.contains(&attacker_idx) {
            -self.bound_rules().param_i32(417, 2)
        } else {
            0
        }
    }
}

/// 虚假破产 — 减伤80%，能量不足时以 5% 生命代替 1 能量，应对攻击。
pub struct XuJiaPoChanSkillEffect;
impl SkillEffect for XuJiaPoChanSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(103, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn on_energy_shortfall(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _effective_cost: i32,
        shortfall: i32,
    ) -> bool {
        if shortfall <= 0 {
            return false;
        }
        // 每缺 1 能量消耗 5% 生命（官方文本「消耗5%生命代替1能量」）
        let cost_hp = ((ctx.get_max_hp(attacker_idx) as f64) * ctx.battle_rules().param_f64(104, 0.05) * shortfall as f64).floor() as i32;
        ctx.damage_current_pet(attacker_idx, cost_hp);
        true
    }
}

/// 不可接触 — 减伤50%，敌方每有 1 层中毒效果本技能减伤 +10%，应对攻击。
///
/// 官方配置口径（SKILL_CONF 7120250 / 应对！7120251，2026-12-25 资产解析验证）：
/// - 减伤层数 = 5（基础 50%）+ 敌方「中毒效果」层数（`20070010` 中毒状态 +
///   `20070011/20070012` 中毒印记，三者同属 BGS_POISON；应对！变体 `20400160`
///   的 order-40 源 buff 列表显式包含三者）× 每层 10%（`20110390`，上限 99 层；
///   最终减伤由 [`reduce`] 钳在 100%）。
/// - 动态加伤只在**应对成功**时成立：只有应对！变体带 `20400160`；本体 7120250
///   协议实测固定 5 层（50%），非应对施放不按毒层加成。
/// - 顺序：先手使用技能 → 深层侵蚀「使用技能后」附毒（印记×2 层的中毒状态）
///   → order-40 动态 buff 重算减伤层数 → 对手攻击结算。故动态重算放在
///   [`SkillEffect::refresh_after_status_skill_used`]（特性广播之后、对手伤害前）。
pub struct BuKeJieChuSkillEffect;
impl SkillEffect for BuKeJieChuSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        // 本体基础减伤 50%（固定 5 层）；动态部分在行动尾部按应对成功 + 实时中毒层数重算。
        let base = ctx.battle_rules().param_f64(10, 0.50);
        reduce(ctx, attacker_idx, base);
    }

    fn refresh_after_status_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        counter_success: bool,
    ) {
        let base = ctx.battle_rules().param_f64(10, 0.50);
        let per_layer = ctx.battle_rules().param_f64(11, 0.10);
        let (layers, reduction) = if counter_success {
            let opp = ctx.opponent_index(attacker_idx);
            let poison_status = ctx.get_poison_stacks(opp);
            let poison_marks = ctx.get_mark_stacks(opp, MarkType::Poison);
            let layers = (poison_status + poison_marks).max(0) as f64;
            (layers, base + per_layer * layers)
        } else {
            (0.0, base)
        };
        reduce(ctx, attacker_idx, reduction);
        ctx.add_log(format!(
            "    [不可接触] 应对成功={} 减伤→{:.0}%（基础{}% + {}%×中毒效果{}层）",
            counter_success,
            reduction.clamp(0.0, 1.0) * 100.0,
            base * 100.0, per_layer * 100.0, layers as i32
        ));
    }
}

// ══════════════════════════════════════════════════════════════════
// B. 减伤 + 应对效果（属性变化）
// ══════════════════════════════════════════════════════════════════

/// 不动如山 — 减伤90%，应对攻击：自己获得物攻+50%。
pub struct BuDongRuShanSkillEffect;
impl SkillEffect for BuDongRuShanSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(8, 0.90);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(15, 5));
    }
}

/// 刺盾 — 减伤70%，应对攻击：敌方获得物攻-70%。
pub struct CiDunSkillEffect;
impl SkillEffect for CiDunSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(23, 0.70);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(defender_idx, "attack", -ctx.battle_rules().param_i32(49, 7));
    }
}

/// 纤维化 — 减伤80%，应对攻击：自己获得物防+70%。
pub struct XianWeiHuaSkillEffect;
impl SkillEffect for XianWeiHuaSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(100, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(attacker_idx, "defense", ctx.battle_rules().param_i32(385, 7));
    }
}

/// 虚化 — 减伤80%，应对攻击：自己获得魔防+70%。
pub struct XuHuaSkillEffect;
impl SkillEffect for XuHuaSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(102, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(attacker_idx, "magicDefense", ctx.battle_rules().param_i32(396, 7));
    }
}

/// 水泡盾 — 减伤80%，应对攻击：自己获得魔攻+70%。
pub struct ShuiPaoDunSkillEffect;
impl SkillEffect for ShuiPaoDunSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(82, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(294, 7));
    }
}

/// 防反 — 减伤70%，应对攻击：自己获得物攻和魔攻+70%。
pub struct FangFanSkillEffect;
impl SkillEffect for FangFanSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(36, 0.70);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(74, 7));
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(75, 7));
    }
}

// ══════════════════════════════════════════════════════════════════
// C. 减伤 + 应对效果（异常状态 / 印记）
// ══════════════════════════════════════════════════════════════════

/// 冰墙 — 减伤80%，应对攻击：敌方获得2层冻结。
pub struct BingQiangSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BingQiangSkillEffect);
impl SkillEffect for BingQiangSkillEffect {
    crate::balance::bind_handler!();
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(6, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_status(defender_idx, StatusType::Freeze, ctx.battle_rules().param_i32(13, 2));
    }

    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::EnemyMark {
            mark: "freeze".to_string(),
            stacks: self.bound_rules().param_i32(571, 2),
            per_stack: 0,
            timing: "on_counter".to_string(),
        }]
    }
}

/// 火焰护盾 — 减伤70%，应对攻击：敌方获得6层灼烧。
pub struct HuoYanHuDunSkillEffect;
impl SkillEffect for HuoYanHuDunSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(44, 0.70);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_status(defender_idx, StatusType::Burn, ctx.battle_rules().param_i32(128, 6));
    }
}

/// 冥想 — 减伤80%，应对攻击：敌方获得2层星陨印记。
pub struct MingXiangSkillEffect;
impl SkillEffect for MingXiangSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(59, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_mark(defender_idx, MarkType::Meteor, ctx.battle_rules().param_i32(203, 2));
    }
}

/// 冰蛋壳 — 减伤70%，应对攻击：敌方获得2层减速印记。
pub struct BingDanKeSkillEffect;
impl SkillEffect for BingDanKeSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(5, 0.70);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_mark(defender_idx, MarkType::Slow, ctx.battle_rules().param_i32(8, 2));
    }
}

/// 潮汐 — 减伤60%，应对攻击：自己获得1层湿润印记。
pub struct ChaoXiSkillEffect;
impl SkillEffect for ChaoXiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(15, 0.60);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_mark(attacker_idx, MarkType::Wet, ctx.battle_rules().param_i32(28, 1));
    }
}

/// 淤泥表皮 — 减伤80%，应对攻击：敌方获得连击数-3。
pub struct YuNiBiaoPiSkillEffect;
impl SkillEffect for YuNiBiaoPiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(120, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_trait_buff(defender_idx, "hitCount", -ctx.battle_rules().param_i32(735, 3));
    }
}

/// 捧杀 — 减伤90%，应对攻击：敌方获得1层萌化。
pub struct PengShaSkillEffect;
impl SkillEffect for PengShaSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(63, 0.90);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        // ADR-571 D32：应对成功触发的萌化在**承伤结算之后**才进入攻击方形态
        // （119706 T27：404 趁火打劫按承伤前物攻 181 结算每段 10，随后才萌化；
        // 旧实现防御技先手执行时立即换形态 → 按 163 算每段 9）。先挂待结算键，
        // 攻击方本次伤害结算完（或回合末兜底）再真正 add_moe_stacks。
        ctx.add_trait_buff(defender_idx, "_pengsha_pending_moe", ctx.battle_rules().param_i32(884, 1));
    }
}

// ══════════════════════════════════════════════════════════════════
// D. 减伤 + 应对效果（能量 / 回复 / 属性继承）
// ══════════════════════════════════════════════════════════════════

/// 报复 — 减伤70%，应对攻击：敌方失去3能量。
pub struct BaoFuSkillEffect;
impl SkillEffect for BaoFuSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(1, 0.70);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.lose_energy(defender_idx, ctx.battle_rules().param_i32(4, 3));
    }
}

/// 蜡质膜 — 减伤80%，应对攻击：回复3能量。
pub struct LaZhiMoSkillEffect;
impl SkillEffect for LaZhiMoSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(52, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(165, 3));
    }
}

/// 酶浓度调整 — 减伤80%，应对攻击：自己回复20%生命。
pub struct MeiNongDuTiaoZhengSkillEffect;
impl SkillEffect for MeiNongDuTiaoZhengSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(58, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        let heal = (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(57, 0.20)).floor() as i32;
        ctx.heal(attacker_idx, heal);
    }
}

/// 雪替身 — 减伤70%，应对攻击：回复能量 = 被应对技能能耗 ×2。
pub struct XueTiShenSkillEffect;
impl SkillEffect for XueTiShenSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(106, 0.70);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        let gain = ctx
            .get_countered_skill_spec(attacker_idx)
            .map(|s| s.energy_cost.max(0) * ctx.battle_rules().param_i32(718, 2))
            .unwrap_or(0);
        if gain > 0 {
            ctx.gain_energy(attacker_idx, gain);
        }
    }
}

/// 掩护 — 减伤70%，**紧急脱离**；应对攻击：下个入场精灵获得减伤。
///
/// 「紧急脱离」语义（对齐 Dart `pendingSwitchOutIsEmergency`）：换人走 faint
/// 入场（trigger_full_entry=false，不触发完整入场链），区别于普通脱离。
pub struct YanHuSkillEffect;
impl SkillEffect for YanHuSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(108, 0.70);
        reduce(ctx, attacker_idx, amount);
        ctx.set_emergency_switch_out(attacker_idx);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        // 下个入场精灵获得减伤70%（受击倍率 0.3），换人时由
        // BattleSide::apply_inherited_damage_reduction 应用到新精灵
        ctx.set_inherited_damage_reduction(attacker_idx, ctx.battle_rules().param_f64(107, 0.30));
    }
}

/// 等价交换 — 减伤90%，应对攻击：自己获得50%吸血。
pub struct DengJiaJiaoHuanSkillEffect;
impl SkillEffect for DengJiaJiaoHuanSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(28, 0.90);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        // 50% 吸血 = 能力等级「吸血」buff 5 层 × 10%（消费点 life_steal_rate）
        ctx.apply_buff(attacker_idx, "vampirism", ctx.battle_rules().param_i32(55, 5));
    }
}

/// 虫结阵 — 减伤80%，应对攻击：己方队伍获得1次随机奉献。
pub struct ChongJieZhenSkillEffect;
impl SkillEffect for ChongJieZhenSkillEffect {
    /// ADR-404 D：奉献相关（应对成功 ⇒ 1 次随机奉献）。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::random_devotion()]
    }

    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(18, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.grant_random_devotion(attacker_idx, ctx.battle_rules().param_i32(39, 1));
    }
}

// ══════════════════════════════════════════════════════════════════
// E. 减伤 + 应对效果（威力 / 能耗 / 冷却 / 先手 / 生存）
// ══════════════════════════════════════════════════════════════════

/// 防御反击 — 减伤80%，应对攻击：自己获得全技能威力+40。
pub struct FangFanFanJiSkillEffect;
impl SkillEffect for FangFanFanJiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(35, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_skill_power_delta_to_all(attacker_idx, ctx.battle_rules().param_i32(73, 40));
    }
}

/// 淬火 — 减伤80%，应对攻击：下次攻击技能威力翻倍。
pub struct CuiHuoSkillEffect;
impl SkillEffect for CuiHuoSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(25, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.set_next_attack_power_multiplier(attacker_idx, ctx.battle_rules().param_f64(24, 2.0));
    }
}

/// 能量守恒 — 减伤80%，应对攻击：两侧技能能耗永久-1。
pub struct NengLiangShouHengSkillEffect;
impl SkillEffect for NengLiangShouHengSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(60, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        // 两侧（自己 + 敌方）全技能能耗 -1：`costReduction` 为全技能能耗减免通道
        ctx.add_trait_buff(attacker_idx, "costReduction", ctx.battle_rules().param_i32(658, 1));
        ctx.add_trait_buff(ctx.opponent_index(attacker_idx), "costReduction", ctx.battle_rules().param_i32(659, 1));
    }
}

/// 冰天雪地 — 减伤80%，应对攻击：被应对技能能耗+3。
pub struct BingTianXueDiSkillEffect;
impl SkillEffect for BingTianXueDiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(7, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        let countered_name = ctx.get_countered_skill_spec(attacker_idx).map(|s| s.name);
        if let Some(name) = countered_name {
            ctx.add_skill_cost_delta(ctx.opponent_index(attacker_idx), &name, ctx.battle_rules().param_i32(14, 3));
        }
    }
}

/// 水环 — 减伤60%，应对攻击：自己获得全技能能耗-2。
pub struct ShuiHuanSkillEffect;
impl SkillEffect for ShuiHuanSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(81, 0.60);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_trait_buff(attacker_idx, "costReduction", ctx.battle_rules().param_i32(293, 2));
    }
}

/// 壁垒 — 减伤90%，应对攻击：防御技能冷却-1。
///
/// 参考端同源语义：壁垒应对成功还会置 `defenseOverrideNextTurn = true`
/// （豁免"上回合用过防御技能 ⇒ 本回合防御技能锁定"的限制）；该锁定/豁免的
/// **消费端在合法动作生成器**（Rust 端未实现防御锁定，见 DBT-ENGINE-008 ②），
/// 本批先把写侧对齐，读侧随合法动作生成器补齐时接通。
pub struct BiLeiSkillEffect;
impl SkillEffect for BiLeiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(3, 0.90);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.reduce_defense_skill_cooldowns(attacker_idx, ctx.battle_rules().param_i32(568, 1));
        ctx.set_defense_override_next_turn(attacker_idx);
    }
}

/// 有效预防 — 减伤50%，应对攻击：下一次行动获得先手+1。
pub struct YouXiaoYuFangSkillEffect;
impl SkillEffect for YouXiaoYuFangSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(119, 0.50);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.set_priority_delta(attacker_idx, ctx.battle_rules().param_i32(731, 1));
    }
}

/// 血气 — 减伤60%，应对攻击：本回合零血不力竭，回合末回到1。
pub struct XueQiSkillEffect;
impl SkillEffect for XueQiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(105, 0.60);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.enable_blood_guard(attacker_idx);
    }
}

/// 集中 — 减伤80%，应对攻击：自己回合结束返场。
pub struct JiZhongSkillEffect;
impl SkillEffect for JiZhongSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(45, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.mark_detached_switch_out_return(attacker_idx);
    }
}

/// 羽翼庇护 — 减伤70%，应对攻击：自己获得连击数+2。
pub struct YuYiBiHuSkillEffect;
impl SkillEffect for YuYiBiHuSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(121, 0.70);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_trait_buff(attacker_idx, "hitCount", ctx.battle_rules().param_i32(428, 2));
    }
}

/// 电磁偏转 — 减伤70%，应对攻击：下回合所选技能使用次数+1。
///
/// [PENDING·DBT-ENGINE-006] 计数写入已完成；引擎消费端（技能阶段按该计数
/// 额外释放）仍是既有 TODO（`mark_detached_switch_out_return` 注释同款），
/// 未接入前该加成不产生第二次释放。
pub struct DianCiPianZhuanSkillEffect;
impl SkillEffect for DianCiPianZhuanSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(29, 0.70);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_skill_usage_bonus_next_turn(attacker_idx, ctx.battle_rules().param_i32(587, 1));
    }
}

/// 龙血 — 减伤70%，本技能可在蓄力状态下使用，应对攻击：下次技能无需蓄力。
///
/// 「蓄力状态下可用」经 [`SkillEffect::can_be_used_while_charging`] 落引擎
/// 蓄力锁定判定（技能级例外，与「嫉妒/游弋」的特性级例外并存）。
pub struct LongXueSkillEffect;
impl SkillEffect for LongXueSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(53, 0.70);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.set_pending_no_charge_next_skill(attacker_idx);
    }

    fn can_be_used_while_charging(&self) -> bool {
        true
    }
}

/// 吓退 — 减伤60%，应对攻击：敌方脱离。
pub struct XiaTuiSkillEffect;
impl SkillEffect for XiaTuiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(98, 0.60);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.set_switch_out(defender_idx);
    }
}

/// 泡沫幻影 — 减伤80%，应对攻击：自己脱离。
pub struct PaoMoHuanYingSkillEffect;
impl SkillEffect for PaoMoHuanYingSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(62, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.set_switch_out(attacker_idx);
    }
}

/// 无畏之心 — 减伤100%，应对攻击：减免的伤害变为回复自己生命，且本技能能耗永久+2。
///
/// 「减免的伤害变为回复」经 `reduction_to_heal_this_turn` 落**主伤害应用处**
/// （被减免部分 = 减伤前伤害 − 实际伤害，回合级）：防御技能先于被应对攻击结算，
/// 应对回调里拿不到"被应对伤害"（参考端同款回调取到的也是自身技能伤害，属机制缺口），
/// 改为受击结算时精确换算，无需预测。
pub struct WuWeiZhiXinSkillEffect;
impl SkillEffect for WuWeiZhiXinSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(187, 1.0);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_skill_cost_delta(attacker_idx, &skill.name, ctx.battle_rules().param_i32(360, 2));
        ctx.set_reduction_to_heal(attacker_idx);
    }
}

/// 镜像反射 — 减伤70%，应对攻击：本技能变为被应对的技能。
///
/// 官方文本：「减伤70%,应对攻击:本技能变为被应对的技能。」
/// 用户口径（2026-09-25 更正）：**本局持续,仅应对成功时变**——应对成功当次即变,
/// 不是「下回合生效/持续一回合」（旧读法已废弃）。
/// 实现 = **身份键整场替换**（`replace_skill_with_spec`）:把本技能（镜像反射）
/// 替换为被应对技能 spec;随技能身份走（传动不漂移）,替换后按被应对技能结算。
/// DBT-ENGINE-006 残留项 c 收敛。
pub struct JingXiangFanSheSkillEffect;
impl SkillEffect for JingXiangFanSheSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(48, 0.70);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        let Some(countered) = ctx.get_countered_skill_spec(attacker_idx) else {
            return;
        };
        // 本技能（skill = 镜像反射）变为被应对的技能（本局,身份键）
        let countered_name = countered.name.clone();
        if ctx.replace_skill_with_spec(attacker_idx, &skill.name, countered) {
            ctx.add_log(format!(
                "    [镜像反射] 本技能变为被应对的技能「{}」（本局）",
                countered_name
            ));
        }
    }
}

/// 听桥 — 减伤60%；应对攻击：对敌方造成武系物理伤害，威力与被应对技能相等。
///
/// 反击伤害经 `counter_damage_on_hit` 落**受击结算处**（独立伤害实例，
/// 不触发反击/特性链以免递归）。
/// 注：`skills.counter_power_bonus` 等数据列全库均为默认值（无一行非默认），
/// 当前无法作为数值真源；威力=被应对技能威力的语义只能动态计算，硬编码于效果
/// 即为收敛态（数据化无收益，见 DBT-ENGINE-008 C 段定性）。
pub struct TingQiaoSkillEffect;
impl SkillEffect for TingQiaoSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(93, 0.60);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        let power = ctx
            .get_countered_skill_spec(attacker_idx)
            .map(|s| s.power.max(0))
            .unwrap_or(0);
        if power > 0 {
            ctx.set_counter_damage_on_hit(attacker_idx, power, "fighting", "physical");
        }
    }
}

/// 硬门 — 应对攻击：打断被应对技能，并造成90威力物伤。
///
/// 打断经 [`SkillEffect::counter_success_interrupts`] 落引擎打断判定；
/// 90 威力物伤经 `counter_damage_on_hit` 落受击结算处。
pub struct YingMenSkillEffect;
impl SkillEffect for YingMenSkillEffect {
    fn apply_status_effect(&self, _ctx: &mut dyn EffectContext, _attacker_idx: usize, _skill: &BattleSkillSpec) {}

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.set_counter_damage_on_hit(attacker_idx, ctx.battle_rules().param_i32(418, 90), "fighting", "physical");
    }

    fn counter_success_interrupts(&self) -> bool {
        true
    }
}

/// 嗜痛 — 减伤80%，应对攻击：期间自己每受到1次攻击伤害，获得双攻+40%。
///
/// - 减伤 80%（受击倍率 0.2）
/// - 激活标记「嗜痛」（仅存在性判断）
/// - 被动监听：受击（[SkillEffect::on_after_taken_damage]）且标记存在时双攻 +4 层
///   （每层 10%，连击逐段实时生效）
pub struct ShiTongSkillEffect;
impl SkillEffect for ShiTongSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(79, 0.80);
        reduce(ctx, attacker_idx, amount);
        ctx.add_active_skill_mark(attacker_idx, "嗜痛");
    }

    fn on_after_taken_damage(
        &self,
        ctx: &mut dyn EffectContext,
        defender_idx: usize,
        _own_skill: &BattleSkillSpec,
        _attacker_idx: usize,
        _used_skill: &BattleSkillSpec,
        result: &crate::models::damage_result::DamageResult,
    ) {
        if result.actual_damage <= 0 {
            return;
        }
        if !ctx.has_active_skill_mark(defender_idx, "嗜痛") {
            return;
        }
        let gain = ctx.battle_rules().param_i32(677, 4) * result.hit_count.max(ctx.battle_rules().param_i32(678, 1));
        ctx.apply_buff(defender_idx, "attack", gain);
        ctx.apply_buff(defender_idx, "magicAttack", gain);
    }
}

// ══════════════════════════════════════════════════════════════════
// F. 状态类（无减伤；官方数据列 defense_damage_reduction = 0）
// ══════════════════════════════════════════════════════════════════

/// 剧毒 — 敌方获得3层中毒；应对防御：改为获得8层（基础 3 + 应对追加 5）。
pub struct JuDuSkillEffect;
impl SkillEffect for JuDuSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.add_status(ctx.opponent_index(attacker_idx), StatusType::Poison, ctx.battle_rules().param_i32(155, 3));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_status(defender_idx, StatusType::Poison, ctx.battle_rules().param_i32(154, 5));
    }
}

/// 冰点 — 敌方获得5层冻结；应对防御：额外获得5层。
pub struct BingDianSkillEffect;
impl SkillEffect for BingDianSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().status_amount(crate::balance::StatusAmount::IcePoint);
        ctx.add_status(ctx.opponent_index(attacker_idx), StatusType::Freeze, amount);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        let amount = ctx.battle_rules().status_amount(crate::balance::StatusAmount::IcePointCounter);
        ctx.add_status(defender_idx, StatusType::Freeze, amount);
    }
}

/// 天火 — 敌方获得10层灼烧；应对防御：改为获得30层（基础 10 + 应对追加 20）。
pub struct TianHuoSkillEffect;
impl SkillEffect for TianHuoSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.add_status(ctx.opponent_index(attacker_idx), StatusType::Burn, ctx.battle_rules().param_i32(337, 10));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_status(defender_idx, StatusType::Burn, ctx.battle_rules().param_i32(336, 20));
    }
}

/// 二律背反 — 敌方获得3层星陨印记；应对防御：额外使敌方星陨印记层数翻倍。
pub struct ErLvBeiFanSkillEffect;
impl SkillEffect for ErLvBeiFanSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.add_mark(ctx.opponent_index(attacker_idx), MarkType::Meteor, ctx.battle_rules().param_i32(72, 3));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        // 翻倍 = 再追加当前层数
        let current = ctx.get_mark_stacks(defender_idx, MarkType::Meteor);
        if current > 0 {
            ctx.add_mark(defender_idx, MarkType::Meteor, current);
        }
    }
}

/// 应激反应 — 自己回复25%生命；应对防御：改为回复50%生命（应对追加 25%）。
pub struct YingJiFanYingSkillEffect;
impl SkillEffect for YingJiFanYingSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let heal = (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(113, 0.25)).floor() as i32;
        ctx.heal(attacker_idx, heal);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        let heal = (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(112, 0.25)).floor() as i32;
        ctx.heal(attacker_idx, heal);
    }
}

/// 快速移动 — 自己获得速度+80（8 层 × 10）；应对防御：改为速度+160（追加 8 层）。
pub struct KuaiSuYiDongSkillEffect;
impl SkillEffect for KuaiSuYiDongSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.apply_buff(attacker_idx, "speed", ctx.battle_rules().param_i32(160, 8));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(attacker_idx, "speed", ctx.battle_rules().param_i32(159, 8));
    }
}

/// 恶作剧 — 敌方失去3能量；应对防御：改为失去6能量（应对追加 3）。
pub struct EZuoJuSkillEffect;
impl SkillEffect for EZuoJuSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.lose_energy(ctx.opponent_index(attacker_idx), ctx.battle_rules().param_i32(71, 3));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.lose_energy(defender_idx, ctx.battle_rules().param_i32(70, 3));
    }
}

/// 恶意逃离 — 脱离；应对防御：额外使敌方攻击技能能耗+4。
///
/// 能耗通道：`attackCostIncrease`（引擎「敌方全**攻击**技能能耗+N」，仅攻击技能命中时生效）。
pub struct EYiLiKaiSkillEffect;
impl SkillEffect for EYiLiKaiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.set_switch_out(attacker_idx);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_trait_buff(ctx.opponent_index(attacker_idx), "attackCostIncrease", ctx.battle_rules().param_i32(69, 4));
    }
}

/// 摇篮曲 — 敌方获得全技能能耗+3；应对防御：额外造成打断，且敌方下回合获得眩晕。
pub struct YaoLanQuSkillEffect;
impl SkillEffect for YaoLanQuSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.add_trait_buff(ctx.opponent_index(attacker_idx), "costIncrease", ctx.battle_rules().param_i32(411, 3));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        // 打断经 counter_success_interrupts；此处补「下回合眩晕」
        ctx.add_status(defender_idx, StatusType::Stun, ctx.battle_rules().param_i32(410, 1));
    }

    fn counter_success_interrupts(&self) -> bool {
        true
    }
}

/// 放晴 — 光系技能威力永久+50%（5 层 × 10%，`PowerUpPercent` + element='light'）；
/// 应对防御：改为永久+100%（应对追加 5 层）。
pub struct FangQingSkillEffect;
impl SkillEffect for FangQingSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.apply_power_percent_buff(attacker_idx, ctx.battle_rules().param_i32(78, 10), Some("light"), ctx.battle_rules().param_i32(79, 5), true);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_power_percent_buff(attacker_idx, ctx.battle_rules().param_i32(76, 10), Some("light"), ctx.battle_rules().param_i32(77, 5), true);
    }
}

/// 盛开 — 自己获得全技能威力+30（威力 buff 3 层 × 10）；应对防御：改为威力+60（追加 3 层）。
pub struct ShengKaiSkillEffect;
impl SkillEffect for ShengKaiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.apply_buff(attacker_idx, "power", ctx.battle_rules().param_i32(278, 3));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(attacker_idx, "power", ctx.battle_rules().param_i32(277, 3));
    }
}

/// 热身 — 下一次攻击时技能威力翻倍；应对防御：改为威力变为4倍。
pub struct ReShenSkillEffect;
impl SkillEffect for ReShenSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.set_next_attack_power_multiplier(attacker_idx, ctx.battle_rules().param_f64(70, 2.0));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.set_next_attack_power_multiplier(attacker_idx, ctx.battle_rules().param_f64(69, 4.0));
    }
}

/// 泥浆铠甲 — 自己获得物攻和物防+60%（各 6 层）；应对防御：额外使自己的增益翻倍。
pub struct NiJiangKaiJiaSkillEffect;
impl SkillEffect for NiJiangKaiJiaSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(209, 6));
        ctx.apply_buff(attacker_idx, "defense", ctx.battle_rules().param_i32(210, 6));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.double_positive_buffs(attacker_idx);
    }
}

/// 盐水浴 — 自己获得全技能能耗-2；应对防御：改为技能能耗-3（应对追加 1）。
pub struct YanShuiYuSkillEffect;
impl SkillEffect for YanShuiYuSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let prior = ctx.get_trait_buff_stacks(attacker_idx, "costReduction");
        ctx.add_trait_buff(attacker_idx, "costReduction", prior + ctx.battle_rules().param_i32(405, 2));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        let prior = ctx.get_trait_buff_stacks(attacker_idx, "costReduction");
        ctx.add_trait_buff(attacker_idx, "costReduction", prior + ctx.battle_rules().param_i32(719, 1));
    }
}

/// 精神扰乱 — 敌方获得全技能能耗+1；应对防御：改为能耗+3（应对追加 2）。
pub struct JingShenRaoLuanSkillEffect;
impl SkillEffect for JingShenRaoLuanSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let prior = ctx.get_trait_buff_stacks(ctx.opponent_index(attacker_idx), "costIncrease");
        ctx.add_trait_buff(ctx.opponent_index(attacker_idx), "costIncrease", prior + ctx.battle_rules().param_i32(639, 1));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        let prior = ctx.get_trait_buff_stacks(defender_idx, "costIncrease");
        ctx.add_trait_buff(defender_idx, "costIncrease", prior + ctx.battle_rules().param_i32(151, 2));
    }
}

/// 瞬间零度 — 本回合敌方使用的技能能耗+3；应对防御：改为全技能能耗+3。
///
/// 两条能耗通道均为引擎既有消费点（技能阶段能耗段）：
/// - 基础：`selectedSkillCostIncrease`（敌方**本回合选中**技能能耗+N）
/// - 应对：`costIncrease`（敌方**全技能**能耗+N）
pub struct ShunJianLingDuSkillEffect;
impl SkillEffect for ShunJianLingDuSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let enemy = ctx.opponent_index(attacker_idx);
        if ctx.get_countered_skill_spec(attacker_idx).is_some() {
            ctx.add_trait_buff(enemy, "costIncrease", ctx.battle_rules().param_i32(296, 3));
        } else {
            ctx.add_trait_buff(enemy, "selectedSkillCostIncrease", ctx.battle_rules().param_i32(297, 3));
        }
    }
}

/// 破绽 — 敌方获得双防-70%（各 -7 层）；应对防御：自己额外获得物攻+70%。
pub struct PoZhanSkillEffect;
impl SkillEffect for PoZhanSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let enemy = ctx.opponent_index(attacker_idx);
        ctx.apply_buff(enemy, "defense", -ctx.battle_rules().param_i32(230, 7));
        ctx.apply_buff(enemy, "magicDefense", -ctx.battle_rules().param_i32(231, 7));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(229, 7));
    }
}

/// 破防 — 敌方获得双防-80%（各 -8 层）；应对防御：额外使被应对技能冷却2回合。
///
/// 口径（1.112.0.179 / 2026.10 公告：双防 -70%→-80%，DBT-ENGINE-055）：每 10% = 1 层 ⇒ -8 层。
pub struct PoFangSkillEffect;
impl SkillEffect for PoFangSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let enemy = ctx.opponent_index(attacker_idx);
        ctx.apply_buff(enemy, "defense", -ctx.battle_rules().param_i32(225, 8));
        ctx.apply_buff(enemy, "magicDefense", -ctx.battle_rules().param_i32(226, 8));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.set_countered_skill_cooldown(attacker_idx, ctx.battle_rules().param_i32(224, 2));
    }
}

/// 暗箱操作 — 自己获得双攻和双防-50%（各 -5 层）；应对防御：改为敌方获得双攻和双防-120%（各 -12 层）。
///
/// 替换语义：应对成功时先抵消自身 -5 层（回到 0），再给敌方 -12 层。
pub struct AnXiangCaoZuoSkillEffect;
impl SkillEffect for AnXiangCaoZuoSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        if ctx.get_countered_skill_spec(attacker_idx).is_some() {
            // 应对分支：改为敌方 -120%
            let enemy = ctx.opponent_index(attacker_idx);
            for stat in ["attack", "magicAttack", "defense", "magicDefense"] {
                ctx.apply_buff(enemy, stat, -ctx.battle_rules().param_i32(2, 12));
            }
            return;
        }
        for stat in ["attack", "magicAttack", "defense", "magicDefense"] {
            ctx.apply_buff(attacker_idx, stat, -ctx.battle_rules().param_i32(3, 5));
        }
    }
}

/// 预备势 — 自己获得物攻+80%（8 层）；应对防御：额外使敌方获得物防-80%。
pub struct YuBeiShiSkillEffect;
impl SkillEffect for YuBeiShiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(426, 8));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(defender_idx, "defense", -ctx.battle_rules().param_i32(425, 8));
    }
}

/// 麻痹 — 敌方先手-1；应对防御：额外使敌方获得双攻-70%。
pub struct MaBiSkillEffect;
impl SkillEffect for MaBiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.set_priority_delta(ctx.opponent_index(attacker_idx), -ctx.battle_rules().param_i32(653, 1));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(defender_idx, "attack", -ctx.battle_rules().param_i32(194, 7));
        ctx.apply_buff(defender_idx, "magicAttack", -ctx.battle_rules().param_i32(195, 7));
    }
}

/// 流沙 — 敌方获得3回合禁足；应对防御：敌方获得双防-60%。
pub struct LiuShaSkillEffect;
impl SkillEffect for LiuShaSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.set_switch_lock(ctx.opponent_index(attacker_idx), ctx.battle_rules().param_i32(182, 3));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.apply_buff(defender_idx, "defense", -ctx.battle_rules().param_i32(180, 6));
        ctx.apply_buff(defender_idx, "magicDefense", -ctx.battle_rules().param_i32(181, 6));
    }
}

/// 联动装置 — 使用后两侧技能威力永久+20；应对防御：变为威力永久+30（应对追加 10）。
pub struct LianDongZhuangZhiSkillEffect;
impl SkillEffect for LianDongZhuangZhiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let enemy = ctx.opponent_index(attacker_idx);
        ctx.add_skill_power_delta_to_all(attacker_idx, ctx.battle_rules().param_i32(176, 20));
        ctx.add_skill_power_delta_to_all(enemy, ctx.battle_rules().param_i32(177, 20));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        let enemy = ctx.opponent_index(attacker_idx);
        ctx.add_skill_power_delta_to_all(attacker_idx, ctx.battle_rules().param_i32(174, 10));
        ctx.add_skill_power_delta_to_all(enemy, ctx.battle_rules().param_i32(175, 10));
    }
}

// ══════════════════════════════════════════════════════════════════
// G. 应对攻击类防御（攻击技能 + 返场 + 蓄力）
// ══════════════════════════════════════════════════════════════════

/// 火焰护盾/冰墙等已在上方 D~E 段落位。
/// 以下为带"攻击技能附加 / 返场 / 迸发"语义的状态技能。

/// 芳香诱引 — 自己获得连击数+2；应对防御：额外造成打断，且敌方下回合获得眩晕。
pub struct FangXiangYouYinSkillEffect;
impl SkillEffect for FangXiangYouYinSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.add_trait_buff(attacker_idx, "hitCount", ctx.battle_rules().param_i32(82, 2));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.add_status(defender_idx, StatusType::Stun, ctx.battle_rules().param_i32(81, 1));
    }

    fn counter_success_interrupts(&self) -> bool {
        true
    }
}

/// 重金属粉尘 — 携带的攻击技能获得附加中毒3；应对防御：改为获得附加中毒6。
///
/// 附加异常写入 `SkillOverride.additional_status_on_hit`（攻击技能命中时由
/// 技能阶段消费，换人随 skill_overrides 清除）。
pub struct ZhongJinShuFenChenSkillEffect;
impl SkillEffect for ZhongJinShuFenChenSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        // 应对分支单独在 apply_on_counter_success 追加到 6 层（此处先写 3）
        ctx.set_additional_status_on_hit_for_attack_skills(attacker_idx, "poison", ctx.battle_rules().param_i32(446, 3));
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.set_additional_status_on_hit_for_attack_skills(attacker_idx, "poison", ctx.battle_rules().param_i32(445, 6));
    }
}

/// 踏雷 — 自己回合结束时返场，携带的攻击技能下回合获得 1 个已触发过的迸发效果；
/// 应对防御：改为获得**所有**触发过的迸发效果。
///
/// 返场经 `mark_detached_switch_out_return`；迸发复制经 `copy_triggered_bursts_to_next_attack`
/// 四通道映射到一次性 next-attack 字段（威力/能耗/额外释放，下次攻击后清除）。
pub struct TaLeiSkillEffect;
impl SkillEffect for TaLeiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.mark_detached_switch_out_return(attacker_idx);
        ctx.copy_triggered_bursts_to_next_attack(attacker_idx, false);
    }

    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &crate::models::damage_result::DamageResult) {
        ctx.mark_detached_switch_out_return(attacker_idx);
        ctx.copy_triggered_bursts_to_next_attack(attacker_idx, true);
    }
}
