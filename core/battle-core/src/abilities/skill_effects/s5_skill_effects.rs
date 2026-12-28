//! 合集/机制文件：承载多个技能效果注册；官方名以 skill_effect_registry.rs 与 tools/audit_engine_wiring.py F 反查表为准，勿从文件名/结构体名猜技能名。
//! S5 赛季（2026-10 爆料）技能效果处理器（ADR-202 B2 批，第一子批 18 个）。
//!
//! 描述来源：`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md`（2026-10-27 用户核对定稿，
//! 爆料口径 L1-019，收敛路径 = S5 实装后 pak 逐条校对 DBT-DATA-057）。
//! 与种子库同名复用（仰望夜空/叠浪/水刃/洗礼/溶解等 16 个 S1~S4 既有技能）不在此列，直接复用既有注册。
//! 未落（不确定/依赖 B3）：**重启**（「本回合和下个回合的结束时自己返场」需要引擎级
//! 「预约返场」通道：`pending_switch_out` 在回合末字段清除阶段会被重置，技能效果层无法
//! 可靠投递到下一回合；真值描述已到手，只缺通道，见 DBT-ENGINE-028-②）。
//! 2026-11-10 pak 真值补齐（S5 实装后首次校对）：冥暗诅咒（主语=敌方，先扣5后补3）、
//! 碎银（本技能自身 10 费即满足「消耗至少10」）、地缚灵（双防-70% + 换人时速度-50）已落；
//! 同批校订：热桥由「魔攻-60%」改为真值「**魔防**-60%」。
//! 纯数据技能不在此列：交叉闪电/仙人掌刺击/果粒（威力/连击走通用数据通道）。

use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;
use crate::models::devotion_type::DevotionType;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;
use crate::models::battle_state::Weather;

/// 减伤落点（与 defense_skill_effects::reduce 同式：本回合受伤倍率置为乘余量）。
fn reduce(ctx: &mut dyn EffectContext, side: usize, reduction: f64) {
    let multiplier = ((1.0 - reduction).clamp(0.0, 1.0) * 1000.0).round() / 1000.0;
    ctx.set_damage_multiplier(side, multiplier);
}

// ════════════════════════ 小冥龙家族（幽/龙）════════════════════════

/// 咒火 — 蓄力，自己获得2层龙噬印记。
///
/// 蓄力由数据面 is_charge_skill 承载；效果 = 自身 +2 层龙噬印记
/// （Dragon 印记既有体系：3 费技能触发增益，resolve_dragon_mark_buff）。
pub struct ZhouHuoSkillEffect;
impl SkillEffect for ZhouHuoSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, skill: &BattleSkillSpec) {
        ctx.add_mark(attacker_idx, MarkType::Dragon, ctx.battle_rules().param_i32(449, 2));
        ctx.add_log(format!("    [{}] 自己获得{v0}层龙噬印记", skill.name,
                v0 = ctx.battle_rules().param_i32(449, 2)));
    }
}

/// 深红龙击 — 造成物伤，自己每进入1次蓄力状态，本技能能耗永久-2。
///
/// on_after_skill_used 监听任意已用技能 is_charge_skill → 自身 overrides 累加 -2
/// （能耗下限 0 由引擎保证；换人清空与 overrides 通道语义一致）。
pub struct ShenHongLongJiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShenHongLongJiSkillEffect);
impl SkillEffect for ShenHongLongJiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_cost_delta(&self, state: &crate::models::battle_state::BattleState,
        side: usize, _: &BattleSkillSpec) -> i32 {
        -self.bound_rules().param_i32(275, 2) * state.sides[side].current_pet().charge_starts
    }

    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        if !used_skill.is_charge_skill {
            return;
        }
        ctx.add_skill_cost_delta(side_idx, &skill.name, -ctx.battle_rules().param_i32(276, 2));
        ctx.add_log(format!("    [{}] 进入蓄力状态 → 本技能能耗永久-{v0}（累计{}）",
            skill.name,
            ctx.get_skill_cost_delta(side_idx, &skill.name),
                v0 = ctx.battle_rules().param_i32(276, 2)));
    }
}

// ════════════════════════ 地银链家族（地）══════════════════════════

/// 矿物置换 — 自己获得魔攻+120%和3回合禁足。
pub struct KuangWuZhiHuanSkillEffect;
impl SkillEffect for KuangWuZhiHuanSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, skill: &BattleSkillSpec) {
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(161, 12));
        ctx.set_switch_lock(attacker_idx, ctx.battle_rules().param_i32(162, 3));
        ctx.add_log(format!("    [{}] 魔攻+{v0}%，禁足{v1}回合", skill.name,
                v0 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(161, 12)),
                v1 = ctx.battle_rules().param_i32(162, 3)));
    }
}

/// 过充电 — 造成物伤，聚能至少1次后，本技能威力永久+30。
///
/// 「至少1次」= 首次观测到聚能使用即落 +30（一次性，标记随 overrides 同生命周期）。
pub struct GuoChongDianSkillEffect;
impl SkillEffect for GuoChongDianSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        if used_skill.name != "聚能" {
            return;
        }
        if ctx.get_trait_buff_stacks(side_idx, "过充电_已触发") > 0 {
            return;
        }
        ctx.add_trait_buff(side_idx, "过充电_已触发", 1);
        ctx.add_skill_power_delta(side_idx, &skill.name, ctx.battle_rules().param_i32(111, 30));
        ctx.add_log(format!("    [{}] 聚能过 → 本技能威力永久+{v0}", skill.name,
                v0 = ctx.battle_rules().param_i32(111, 30)));
    }
}

/// 惊蛰 — 将天气改为雷鸣，持续8回合。
pub struct JingZheSkillEffect;
impl SkillEffect for JingZheSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, skill: &BattleSkillSpec) {
        ctx.set_weather(crate::models::battle_state::Weather::Thunder, ctx.battle_rules().param_i32(153, 8));
        ctx.add_log(format!("    [{}] 天气变为雷鸣，持续{v0}回合", skill.name,
                v0 = ctx.battle_rules().param_i32(153, 8)));
    }
}

// ════════════════════════ 乐乐鲨家族（水）══════════════════════════

/// 续杯 — 自己获得双攻+50%，本技能能耗每-1，额外获得50%。
///
/// 施放时按当前净减耗层数一次落 buff（读 [EffectContext::get_skill_cost_delta]）。
pub struct XuBeiSkillEffect;
impl SkillEffect for XuBeiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, skill: &BattleSkillSpec) {
        let discount = ctx.get_trait_buff_stacks(attacker_idx, "costReduction")
            + ctx.get_trait_buff_stacks(attacker_idx, "水翼推进")
            + ctx.get_trait_buff_stacks(attacker_idx, "水翼飞升");
        let extra = ctx.active_cost_delta(attacker_idx)
            .map_or_else(|| discount - ctx.get_skill_cost_delta(attacker_idx, &skill.name), |n| -n).max(0);
        let layers = ctx.battle_rules().param_i32(715, 5) + ctx.battle_rules().param_i32(716, 5) * extra;
        ctx.apply_buff(attacker_idx, "attack", layers);
        ctx.apply_buff(attacker_idx, "magicAttack", layers);
        ctx.add_log(format!("    [{}] 双攻+{}%（基础{v0}% + 减耗×{v1}%）",
            skill.name,
            ctx.battle_rules().stat_percent(layers),
                v0 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(715, 5)),
                v1 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(716, 5))));
    }
}

/// 离岸流 — 造成物伤，使用至少2次水系技能后，本技能能耗永久-3。
pub struct LiAnLiuSkillEffect;
impl SkillEffect for LiAnLiuSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
        _used_skill: &BattleSkillSpec,
    ) {
        if ctx.get_skill_type_use_count(side_idx, "water") < ctx.battle_rules().param_i32(646, 2) {
            return;
        }
        if ctx.get_trait_buff_stacks(side_idx, "离岸流_已触发") > 0 {
            return;
        }
        ctx.add_trait_buff(side_idx, "离岸流_已触发", ctx.battle_rules().param_i32(647, 1));
        ctx.add_skill_cost_delta(side_idx, &skill.name, -ctx.battle_rules().param_i32(169, 3));
        ctx.add_log(format!("    [{}] 水系技能≥{v0}次 → 本技能能耗永久-{v1}", skill.name,
                v0 = ctx.battle_rules().param_i32(646, 2),
                v1 = ctx.battle_rules().param_i32(169, 3)));
    }
}

// ════════════════════════ 蛋包蛋家族（普通/萌）═════════════════════

/// 蛋壳 — 减伤60%，应对攻击：驱散对方所有增益。
pub struct DanKeSkillEffect;
impl SkillEffect for DanKeSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(27, 0.60);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let opp = ctx.opponent_index(attacker_idx);
        ctx.remove_positive_buffs(opp, ctx.battle_rules().param_i32(503, 99));
        ctx.add_log(format!("    [{}] 应对攻击：驱散对方所有增益", skill.name));
    }
}

// ════════════════════════ 蛋包蛋家族（普通/萌）═════════════════════

/// 筑梦 — 将天气改为霞光梦境，持续8回合。（天气为霞光梦境时，速度慢的精灵会先行动）
///
/// 慢速先手仅作用于 `skill_phase_resolver::resolve_skill_order` 速度层比较
/// （2026-10-27 用户口径：应对/priority 分支不受影响，DBT-ENGINE-028-⑤）。
pub struct ZhuMengSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhuMengSkillEffect);
impl SkillEffect for ZhuMengSkillEffect {
    crate::balance::bind_handler!();
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        vec![crate::abilities::rule_capability::RuleCapability::Weather {
            weather: "dreamland".to_string(),
            duration: self.bound_rules().param_i32(455, 8),
            speed_order: "inverted".to_string(),
        }]
    }

    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, skill: &BattleSkillSpec) {
        ctx.set_weather(Weather::Dreamland, ctx.battle_rules().param_i32(455, 8));
        ctx.add_log(format!("    [{}] 天气变为霞光梦境，持续{v0}回合（慢速先出手）", skill.name,
                v0 = ctx.battle_rules().param_i32(455, 8)));
    }
}

// ════════════════════════ 蟹蟹椰家族（水/草）═══════════════════════

/// 外附传播 — 减伤80%，应对攻击：敌方获得2层寄生。
pub struct WaiFuChuanBoSkillEffect;
impl SkillEffect for WaiFuChuanBoSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(94, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let opp = ctx.opponent_index(attacker_idx);
        ctx.add_status_with_source(opp, StatusType::Parasite, ctx.battle_rules().param_i32(355, 2), attacker_idx);
        ctx.add_log(format!("    [{}] 应对攻击：敌方获得{v0}层寄生", skill.name,
                v0 = ctx.battle_rules().param_i32(355, 2)));
    }
}

/// 间歇泉 — 造成物伤，自己每有1层减益，本技能能耗-1。
///
/// 「减益」按负面 buff 层数计（对齐清洗口径，不含异常状态）。
pub struct JianXiQuanSkillEffect;
impl SkillEffect for JianXiQuanSkillEffect {
    fn get_conditional_cost_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let debuff_stacks = state.sides[attacker_idx].current_pet().debuff_layers();
        -debuff_stacks
    }
}

// ════════════════════════ 鲸羽家族（幻/冰）═════════════════════════

/// 严霜 — 敌方获得8层冻结。
pub struct YanShuangSkillEffect;
impl SkillEffect for YanShuangSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, skill: &BattleSkillSpec) {
        let opp = ctx.opponent_index(attacker_idx);
        ctx.add_status(opp, StatusType::Freeze, ctx.battle_rules().param_i32(404, 8));
        ctx.add_log(format!("    [{}] 敌方获得{v0}层冻结", skill.name,
                v0 = ctx.battle_rules().param_i32(404, 8)));
    }
}

/// 蓝移 — 造成魔伤，使敌方获得至少4层星陨后，每次使用本技能可使敌方获得1层星陨。
///
/// 首次补足至 4 层，之后每次使用 +1（层级口径见定稿 §7）。
pub struct LanYiSkillEffect;
impl SkillEffect for LanYiSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let cur = ctx.get_mark_stacks(defender_idx, MarkType::Meteor);
        let add = if cur < ctx.battle_rules().param_i32(166, 4) { ctx.battle_rules().param_i32(166, 4) - cur } else { ctx.battle_rules().param_i32(642, 1) };
        ctx.add_mark(defender_idx, MarkType::Meteor, add);
        ctx.add_log(format!("    [{}] 敌方星陨 +{}（当前{}层）", skill.name, add, cur + add));
    }
}

// ════════════════════════ 豆粒鹅家族（冰）══════════════════════════

/// 热桥 — 减伤80%，应对攻击：敌方获得魔防-60%。
///
/// 真值校订（2026-11-10，pak SKILL_CONF 7090490）：爆料稿写「魔攻-60%」，官方描述是
/// **魔防**-60% ⇒ 落点 buff 由 `magicAttack` 改为 `magicDefense`。
pub struct ReQiaoSkillEffect;
impl SkillEffect for ReQiaoSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        let amount = ctx.battle_rules().param_f64(68, 0.80);
        reduce(ctx, attacker_idx, amount);
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let opp = ctx.opponent_index(attacker_idx);
        ctx.apply_buff(opp, "magicDefense", -ctx.battle_rules().param_i32(256, 6));
        ctx.add_log(format!("    [{}] 应对攻击：敌方魔防-{v0}%", skill.name,
                v0 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(256, 6))));
    }
}

/// 冷冻 — 造成物伤，使敌方获得至少2次冻结后，每次使用本技能可使敌方能耗+1。
///
/// 敌方冻结 ≥2 层后每次命中累加敌方 costIncrease（全技能能耗 +1/次，±10 封顶）。
pub struct LengDongSkillEffect;
impl SkillEffect for LengDongSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        if ctx.get_freeze_stacks(defender_idx) < ctx.battle_rules().param_i32(167, 2) {
            return;
        }
        let cur = ctx.get_trait_buff_stacks(defender_idx, "costIncrease");
        if cur >= ctx.battle_rules().param_i32(168, 10) {
            return;
        }
        ctx.add_trait_buff(defender_idx, "costIncrease", cur + ctx.battle_rules().param_i32(645, 1));
        ctx.add_log(format!("    [{}] 敌方冻结≥{v0}层 → 敌方全技能能耗+{v1}（累计+{}）", skill.name, cur + ctx.battle_rules().param_i32(645, 1),
                v0 = ctx.battle_rules().param_i32(167, 2),
                v1 = ctx.battle_rules().param_i32(645, 1)));
    }
}

// ════════════════════════ 西瓜虫家族（虫/草）═══════════════════════

/// 夏蛰 — 己方队伍获得2次随机奉献，应对防御：获得所有种类的奉献各1次。
pub struct XiaZheSkillEffect;
impl SkillEffect for XiaZheSkillEffect {
    /// ADR-404 D：奉献相关（规则能力声明——推断页奉献面板显隐取引擎事实，不在前端拼名单）。
    /// `grant = random`：2 次随机奉献，类型不确定 ⇒ 声明全部 5 类。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::random_devotion()]
    }

    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, skill: &BattleSkillSpec) {
        ctx.grant_random_devotion(attacker_idx, ctx.battle_rules().param_i32(381, 2));
        ctx.add_log(format!("    [{}] 己方队伍获得{v0}次随机奉献", skill.name,
                v0 = ctx.battle_rules().param_i32(381, 2)));
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        for t in DevotionType::all() {
            ctx.add_devotion(attacker_idx, *t, ctx.battle_rules().param_i32(380, 1));
        }
        ctx.add_log(format!("    [{}] 应对防御：获得所有种类的奉献各{v0}次", skill.name,
                v0 = ctx.battle_rules().param_i32(380, 1)));
    }
}

// ════════════════════════ 小剪影家族（幽）══════════════════════════

/// 灵扰 — 造成物伤，3连击，偷取敌方能量至少1次后，本技能连击数永久+1。
///
/// 首次成功偷取（敌方有能量可偷）置标记 +1 连击；标记与 overrides 同为
/// 换人清空生命周期。
pub struct LingRaoSkillEffect;
impl SkillEffect for LingRaoSkillEffect {}

/// 投毒 — 造成物伤，使敌方获得至少2次中毒后，每次使用本技能攻击中毒目标威力+25。
///
/// 命中后确保敌方中毒 ≥2 层；条件固定威力对中毒目标（≥2 层）生效。
pub struct TouDuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub TouDuSkillEffect);
impl SkillEffect for TouDuSkillEffect {
    crate::balance::bind_handler!();
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let cur = ctx.get_poison_stacks(defender_idx);
        if cur < ctx.battle_rules().param_i32(344, 2) {
            ctx.add_status(defender_idx, StatusType::Poison, ctx.battle_rules().param_i32(344, 2) - cur);
            ctx.add_log(format!("    [{}] 敌方中毒补至{v0}层", skill.name,
                v0 = ctx.battle_rules().param_i32(344, 2)));
        }
    }

    fn get_conditional_fixed_power_bonus(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let opp = state.opponent_index(attacker_idx);
        let poison = state.sides[opp].current_pet().status_stacks(StatusType::Poison);
        if poison >= self.bound_rules().param_i32(345, 2) {
            self.bound_rules().param_i32(346, 25)
        } else {
            0
        }
    }
}

/// 混合态 — 敌方获得随机10层属性减益。
///
/// 确定性伪随机（CORR-BATTLE-001）：盐混入循环序号逐层分流五维。
pub struct HunHeTaiSkillEffect;
impl HunHeTaiSkillEffect {
    /// 五维减益通道（与 effective_stats 条件通道同键）。
    const DEBUFF_KEYS: [&'static str; 5] = ["attack", "magicAttack", "defense", "magicDefense", "speed"];
    /// 伪随机盐。
    const SEED_SALT: u64 = 0x4845_4241;

    fn pick_key(&self, ctx: &dyn EffectContext, i: u64) -> &'static str {
        let idx = (ctx.pseudo_seed(Self::SEED_SALT ^ i) % Self::DEBUFF_KEYS.len() as u64) as usize;
        Self::DEBUFF_KEYS[idx]
    }
}
impl SkillEffect for HunHeTaiSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, skill: &BattleSkillSpec) {
        let opp = ctx.opponent_index(attacker_idx);
        let mut counts = [0i32; 5];
        for i in 0..(ctx.battle_rules().param_i32(628, 10u64 as i32) as u64) {
            let key = self.pick_key(ctx, i);
            ctx.apply_buff(opp, key, -ctx.battle_rules().param_i32(629, 1));
            if let Some(pos) = Self::DEBUFF_KEYS.iter().position(|k| *k == key) {
                counts[pos] += ctx.battle_rules().param_i32(629, 1);
            }
        }
        ctx.add_log(format!("    [{}] 敌方随机{v0}层属性减益（攻{}/魔攻{}/防{}/魔防{}/速{}）",
            skill.name, counts[0], counts[1], counts[2], counts[3], counts[4],
                v0 = ctx.battle_rules().param_i32(628, 10u64 as i32) * ctx.battle_rules().param_i32(629, 1)));
    }
}

// ════════════════════════ 小冥龙家族（幽/龙·等级系）════════════════

/// 荒芜之噬 — 造成物伤，若击败对方，自己等级+20。
///
/// 等级走战斗内等级通道（[EffectContext::add_level]，写 `level_override`，
/// 伤害入口 `battle_level()` 消费；恶龙的奢望的衰减在其上继续）。
pub struct HuangWuZhiShiSkillEffect;
impl SkillEffect for HuangWuZhiShiSkillEffect {
    fn apply_on_defeat_enemy(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_level(attacker_idx, ctx.battle_rules().param_i32(125, 20));
        ctx.add_log(format!("    [{}] 击败对方 → 等级+{v0}（当前{}级）",
            skill.name,
            ctx.get_battle_level(attacker_idx),
                v0 = ctx.battle_rules().param_i32(125, 20)));
    }
}

// ════════════════════════ 冥古龙 / 影子剪纸（幽）════════════════════════

/// 冥暗诅咒 — 敌方失去5能量，且下回合末回复3能量；应对防御：下回合不回复能量。
///
/// **口径（用户 2026-11-10 裁定收敛 DBT-ENGINE-028-⑧）**：「下回合末回复3能量
/// 指的是**敌方**；应对防御：下回合敌方不回复那3点能量。」
/// - 即时段：敌方 `lose_energy(5)`（下限 0，实际扣除计入全场 total_energy_spent）；
/// - 延迟段：写敌方 `delayed_gain_energy = 3`（[PetBattleState] 字段），由回合末
///   全局步骤**一次性** `gain_energy(3)` 消费并清零（钳 energy_cap）=
///   「下回合末回 3 点」。旧实现走 `set_next_turn_energy_recovery_delta(opp, -3)`
///   （「下回合每笔回复 +3」的减益通道）语义偏宽，已按裁定替换。
/// - 应对防御成功 ⇒ 敌方 `delayed_gain_energy` 清 0（那 3 点不回复；即时 -5 不受影响）。
/// [TODO·ADR-305] 若敌方换人，延迟回能随个体保留（换回场仍会回）——实机确认是否应清除。
pub struct MingAnZuZhouSkillEffect;
impl MingAnZuZhouSkillEffect {
    /// 敌方即时失去能量。
    pub const LOSE: i32 = 5;
    /// 敌方下回合末回复能量。
    pub const DELAYED_GAIN: i32 = 3;
}
impl SkillEffect for MingAnZuZhouSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, skill: &BattleSkillSpec) {
        let opp = ctx.opponent_index(attacker_idx);
        ctx.lose_energy(opp, ctx.battle_rules().param_i32(795, Self::LOSE));
        ctx.set_delayed_gain_energy(opp, ctx.battle_rules().param_i32(794, Self::DELAYED_GAIN));
        ctx.add_trait_buff(opp, "冥暗诅咒到期", ctx.get_turn() + ctx.battle_rules().param_i32(657, 1));
        ctx.add_log(format!(
            "    [{}] 敌方失去{}能量，下回合末回复{}能量",
            skill.name,
            ctx.battle_rules().param_i32(795, Self::LOSE),
            ctx.battle_rules().param_i32(794, Self::DELAYED_GAIN)
        ));
    }

    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        let opp = ctx.opponent_index(attacker_idx);
        ctx.set_delayed_gain_energy(opp, 0);
        ctx.remove_trait_buff(opp, "冥暗诅咒到期");
        ctx.add_log(format!(
            "    [{}] 应对防御成功 → 敌方下回合不回复{}能量",
            skill.name,
            ctx.battle_rules().param_i32(794, Self::DELAYED_GAIN)
        ));
    }
}

/// 地缚灵 — 敌方获得双防-70%；若敌方本回合更换精灵，敌方额外获得速度-50。
///
/// **口径（用户 2026-11-10 裁定收敛 DBT-ENGINE-028-⑨）**：「游戏中换人是在技能使用
/// 之前的，时序上，B方a精灵换上b精灵，A方此回合使用地缚灵，那么b精灵就会被附加
/// 双防-70%和速度-50的debuff……可以类比为『应对换人』效果。」
/// - 换人阶段（2.3）先于技能阶段（2.4）结算 ⇒ 技能施放时敌方当前战宠**就是**换入者；
/// - 判据 = `BattleState::switched_in_this_turn` 含敌方 side（与「当头棒喝」
///   同一通道，即应对换人语义），**技能施放时立即判定**；
/// - 旧实现延迟到回合末判定（`地缚灵_待判定` + `on_turn_end`）会在「敌人在技能后/
///   回合末才换人」时误判，且加速时机拖到回合末——已按裁定改即时判定。
pub struct DiFuLingSkillEffect;
impl DiFuLingSkillEffect {
    /// 双防减益层数（每层 -10% ⇒ -7 层 = -70%）。
    pub const DEF_DOWN_STACKS: i32 = 7;
    /// 速度减益层数（每层 -10 固定值 ⇒ -5 层 = -50）。
    pub const SPEED_DOWN_STACKS: i32 = 5;
}
impl SkillEffect for DiFuLingSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, skill: &BattleSkillSpec) {
        let opp = ctx.opponent_index(attacker_idx);
        // 双防 -70%（物防 + 魔防两通道，各 -7 层）——总是施加
        ctx.apply_buff(opp, "defense", -ctx.battle_rules().param_i32(792, Self::DEF_DOWN_STACKS));
        ctx.apply_buff(opp, "magicDefense", -ctx.battle_rules().param_i32(792, Self::DEF_DOWN_STACKS));
        ctx.add_log(format!("    [{}] 敌方双防-{v0}%", skill.name,
                v0 = ctx.battle_rules().stat_percent(ctx.battle_rules().param_i32(792, Self::DEF_DOWN_STACKS))));
        // 「应对换人」：敌方本回合换过精灵 → 额外速度-50（技能施放时判定）
        if ctx.side_switched_in_this_turn(opp) {
            ctx.apply_buff(opp, "speed", -ctx.battle_rules().param_i32(793, Self::SPEED_DOWN_STACKS));
            ctx.add_log(format!("    [{}] 敌方本回合换人（应对换人）→ 额外速度-{v0}",
                skill.name,
                v0 = ctx.battle_rules().param_i32(846, 10) * ctx.battle_rules().param_i32(793, Self::SPEED_DOWN_STACKS)));
        }
    }
}

/// 碎银 — 造成魔伤，消耗至少10能量后，本技能能耗永久-5。
///
/// **口径（用户 2026-11-10 裁定收敛 DBT-ENGINE-028-①）**：「碎银计数主体数的是
/// 这只精灵，换下场后再上场消耗能量继续计数。」
/// - 计数 = **逐宠累计消耗能量**（`PetBattleState::cumulative_energy_spent`，
///   技能施放实际扣除量累加），**换人不重置**；
/// - 触发 = 每累计满 10 点消耗一次（`已触发次数 = 累计/10`，从 `cost_delta` 反推
///   幂等），每次给本技能 `cost_delta -= 5`（永久）；
/// - 下限 `-10`（本技能 10 费 → 0 费）为止（[TODO·ADR-305] 实机确认是否允许更低）。
/// - 旧实现「一次释放即降一次、标记防重复且换人清零」与裁定不符，已替换；
///   ⚠️ 旧实现另有dead-wiring缺陷：碎银未注册 passive watcher ⇒ `on_after_skill_used`
///   从未被派发（降耗在实战中**完全不生效**），本次一并修复（注册见 registry）。
/// - 挂点 = 被动监听 `on_after_skill_used`（步骤9 之后无条件触发，覆盖攻击技能路径；
///   `apply_status_effect` 只覆盖状态/防御技能，攻击技能不走）。
pub struct SuiYinSkillEffect;
impl SuiYinSkillEffect {
    /// 技能名（官方名）。
    pub const SKILL_NAME: &'static str = "碎银";
    /// 触发阈值：每累计消耗多少点能量触发一次。
    pub const COST_THRESHOLD: i32 = 10;
    /// 每次触发的能耗永久减免量。
    pub const COST_REDUCTION: i32 = 5;
    /// 能耗减免下限（累计 -10 = 本技能 0 费；[TODO·ADR-305] 实机确认）。
    pub const COST_DELTA_FLOOR: i32 = -10;
}
impl SkillEffect for SuiYinSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _skill: &BattleSkillSpec,
        _used_skill: &BattleSkillSpec,
    ) {
        let spent = ctx.get_cumulative_energy_spent(side_idx);
        let current_delta = ctx.get_skill_cost_delta(side_idx, Self::SKILL_NAME);
        // 已触发次数从 cost_delta 反推（幂等：同累计值重复调用不重复扣减）
        let triggered = (-current_delta / ctx.battle_rules().param_i32(797, Self::COST_REDUCTION)).max(0);
        let max_triggered = -ctx.battle_rules().param_i32(796, Self::COST_DELTA_FLOOR) / ctx.battle_rules().param_i32(797, Self::COST_REDUCTION);
        let should = (spent / ctx.battle_rules().param_i32(798, Self::COST_THRESHOLD)).clamp(0, max_triggered);
        if should <= triggered {
            return;
        }
        let times = should - triggered;
        let delta = -(times * ctx.battle_rules().param_i32(797, Self::COST_REDUCTION));
        ctx.add_skill_cost_delta(side_idx, Self::SKILL_NAME, delta);
        ctx.add_log(format!(
            "    [{}] 累计消耗 {} 点能量 → 本技能能耗永久{}（当前修正 {}）",
            Self::SKILL_NAME,
            spent,
            delta,
            current_delta + delta
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn make_skill(name: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            ..Default::default()
        }
    }

    fn damage_result() -> DamageResult {
        DamageResult::new(100, 80, 80, 1.0, 1, 100)
    }

    #[test]
    fn zhou_huo_grants_two_dragon_marks() {
        let mut state = create_test_battle_state();
        let skill = make_skill("咒火");
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ZhouHuoSkillEffect.apply_status_effect(&mut ctx, 0, &skill);
            assert_eq!(
                ctx.get_mark_stacks(0, MarkType::Dragon),
                2,
                "自身应获得2层龙噬印记"
            );
        }
    }

    #[test]
    fn shen_hong_long_ji_discounts_per_charge_entry() {
        let mut state = create_test_battle_state();
        let skill = make_skill("深红龙击");
        let mut charge = make_skill("聚能");
        charge.is_charge_skill = true;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ShenHongLongJiSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &charge);
            ShenHongLongJiSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &charge);
            // 非蓄力技能不计数
            ShenHongLongJiSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &make_skill("撞击"));
        }
        assert_eq!(state.sides[0].pets[0].skill_overrides["深红龙击"].cost_delta, -4);
    }

    #[test]
    fn kuang_wu_zhi_huan_buff_and_lock() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            KuangWuZhiHuanSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("矿物置换"));
        }
        let pet = state.sides[0].current_pet();
        assert!(pet.buffs.values().any(|e| e.polarity == crate::models::buff::BuffPolarity::Positive),
            "应有正向魔攻 buff");
        assert_eq!(state.sides[0].current_pet().switch_lock_turns, 3, "禁足3回合");
    }

    #[test]
    fn guo_chong_dian_power_once_only() {
        let mut state = create_test_battle_state();
        let skill = make_skill("过充电");
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            GuoChongDianSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &make_skill("聚能"));
            GuoChongDianSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &make_skill("聚能"));
            GuoChongDianSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &make_skill("撞击"));
        }
        assert_eq!(state.sides[0].pets[0].skill_overrides["过充电"].power_delta, 30, "仅首次落 +30");
    }

    #[test]
    fn jing_zhe_sets_thunder() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            JingZheSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("惊蛰"));
        }
        assert_eq!(state.weather, crate::models::battle_state::Weather::Thunder);
        assert_eq!(state.weather_turns, 8);
    }

    #[test]
    fn xu_beis_bonus_scales_with_own_cost_reduction() {
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![make_skill("续杯")];
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            // 预置自身 -2 能耗（其他效果累积），续杯应额外 +2 层。
            ctx.add_skill_cost_delta(0, "续杯", -2);
            XuBeiSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("续杯"));
        }
        let layers: i32 = state.sides[0].pets[0].buffs
            .iter()
            .filter(|(_, e)| e.polarity == crate::models::buff::BuffPolarity::Positive)
            .map(|(_, e)| e.stacks)
            .sum();
        assert_eq!(layers, 30, "双攻各 15 层");
    }

    #[test]
    fn li_an_liu_requires_two_water_skills() {
        let mut state = create_test_battle_state();
        let skill = make_skill("离岸流");
        let bump = |s: &mut BattleState, n: i32| *s.skill_type_use_counts[0].entry("water".to_string()).or_insert(0) += n;
        bump(&mut state, 1);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            LiAnLiuSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &make_skill("任意"));
            assert!(state.sides[0].pets[0].skill_overrides.get("离岸流").is_none(), "不足2次不触发");
        }
        bump(&mut state, 1);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            LiAnLiuSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &make_skill("任意"));
            LiAnLiuSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &make_skill("任意"));
        }
        assert_eq!(state.sides[0].pets[0].skill_overrides["离岸流"].cost_delta, -3, "仅首次 -3");
    }

    #[test]
    fn dan_ke_reduces_and_dispel_all_on_counter() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            ctx.apply_buff(1, "attack", 3);
            assert_eq!(ctx.get_positive_buff_stacks(1), 3, "前置：敌方3层正buff");
            DanKeSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("蛋壳"));
            assert_eq!(ctx.get_damage_multiplier(0), Some(0.4));
            DanKeSkillEffect.apply_on_counter_success(&mut ctx, 0, 1, &make_skill("蛋壳"), &damage_result());
            assert_eq!(ctx.get_positive_buff_stacks(1), 0, "应对攻击驱散对方所有增益");
        }
    }

    #[test]
    fn wai_fu_chuan_bo_parasite_on_counter() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            WaiFuChuanBoSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("外附传播"));
            assert_eq!(ctx.get_damage_multiplier(0), Some(0.2));
            WaiFuChuanBoSkillEffect.apply_on_counter_success(&mut ctx, 0, 1, &make_skill("外附传播"), &damage_result());
        }
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Parasite), 2);
    }

    #[test]
    fn jian_xi_quan_cost_minus_per_debuff_layer() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            ctx.apply_buff(0, "attack", -3);
        }
        let delta = JianXiQuanSkillEffect.get_conditional_cost_delta(&state, 0, &make_skill("间歇泉"));
        assert_eq!(delta, -3, "每层减益 -1 能耗");
    }

    #[test]
    fn yan_shuang_freeze_8() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            YanShuangSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("严霜"));
        }
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Freeze), 8);
    }

    #[test]
    fn lan_yi_first_to_4_then_plus_1() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            LanYiSkillEffect.apply_after_damage(&mut ctx, 0, 1, &make_skill("蓝移"), &damage_result());
            assert_eq!(ctx.get_mark_stacks(1, MarkType::Meteor), 4, "首次补足至4层");
            LanYiSkillEffect.apply_after_damage(&mut ctx, 0, 1, &make_skill("蓝移"), &damage_result());
            assert_eq!(ctx.get_mark_stacks(1, MarkType::Meteor), 5, "此后每次+1");
        }
    }

    #[test]
    fn re_qiao_magic_attack_down_on_counter() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            ReQiaoSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("热桥"));
            ReQiaoSkillEffect.apply_on_counter_success(&mut ctx, 0, 1, &make_skill("热桥"), &damage_result());
        }
        let neg: i32 = state.sides[1].pets[0].buffs
            .iter()
            .filter(|(_, e)| e.polarity == crate::models::buff::BuffPolarity::Negative)
            .map(|(_, e)| e.stacks)
            .sum();
        assert_eq!(neg, -6, "敌方魔攻-60%");
    }

    #[test]
    fn leng_dong_cost_up_after_2_freeze() {
        let mut state = create_test_battle_state();
        state.sides[1].pets[0].add_status(StatusType::Freeze, 2);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            LengDongSkillEffect.apply_after_damage(&mut ctx, 0, 1, &make_skill("冷冻"), &damage_result());
            LengDongSkillEffect.apply_after_damage(&mut ctx, 0, 1, &make_skill("冷冻"), &damage_result());
        }
        assert_eq!(
            state.sides[1].pets[0].trait_buffs.get("costIncrease"),
            Some(&2),
            "冻结≥2层后每次 +1"
        );
    }

    #[test]
    fn xia_zhe_random_devotion_and_all_on_counter() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            XiaZheSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("夏蛰"));
        }
        assert_eq!(state.sides[0].devotions.values().sum::<i32>(), 2);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            XiaZheSkillEffect.apply_on_counter_success(&mut ctx, 0, 1, &make_skill("夏蛰"), &damage_result());
        }
        assert_eq!(state.sides[0].devotions.values().sum::<i32>(), 2 + DevotionType::all().len() as i32);
        assert_eq!(
            state.sides[0].devotions.len(),
            DevotionType::all().len(),
            "应对防御后应集齐所有种类"
        );
    }

    #[test]
    fn ling_rao_steal_once_hit_plus_1() {
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![make_skill("灵扰")];
        state.sides[1].pets[0].energy = 2;
        let mut ctx = EngineContext::new(&mut state, 0, 1);
        ctx.lose_energy(0, 5);
        let before = ctx.get_energy(0);
        assert_eq!(ctx.steal_energy_from(0, 1, 1), 1);
        assert_eq!(ctx.steal_energy_from(0, 1, 3), 1);
        assert_eq!(ctx.steal_energy_from(0, 1, 1), 0);
        assert_eq!(ctx.get_energy(0), before + 2);
        assert_eq!(ctx.get_energy(1), 0);
        assert_eq!(state.sides[0].pets[0].skill_overrides["灵扰"].hit_count_delta, 1);
    }

    #[test]
    fn tou_du_poison_floor_and_power_bonus() {
        let mut state = create_test_battle_state();
        let skill = make_skill("投毒");
        assert_eq!(TouDuSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &skill), 0);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            TouDuSkillEffect.apply_after_damage(&mut ctx, 0, 1, &skill, &damage_result());
        }
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Poison), 2, "补至2层");
        assert_eq!(TouDuSkillEffect.get_conditional_fixed_power_bonus(&state, 0, &skill), 25);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            TouDuSkillEffect.apply_after_damage(&mut ctx, 0, 1, &skill, &damage_result());
        }
        assert_eq!(state.sides[1].current_pet().status_stacks(StatusType::Poison), 2, "已≥2不再补");
    }

    #[test]
    fn zhu_meng_sets_dreamland_8_turns() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ZhuMengSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("筑梦"));
        }
        assert_eq!(state.weather, Weather::Dreamland);
        assert_eq!(state.weather_turns, 8);
    }

    #[test]
    fn huang_wu_zhi_shi_grants_20_levels_on_defeat() {
        let mut state = create_test_battle_state();
        let base = state.sides[0].pets[0].battle_level();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            HuangWuZhiShiSkillEffect.apply_on_defeat_enemy(&mut ctx, 0, 1, &make_skill("荒芜之噬"), &damage_result());
        }
        assert_eq!(state.sides[0].pets[0].level_override, Some(base + 20), "击败+20 走 level_override");
    }

    #[test]
    fn hun_he_tai_ten_negative_layers_deterministic() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            HunHeTaiSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("混合态"));
        }
        let neg: i32 = state.sides[1].pets[0].buffs
            .iter()
            .filter(|(_, e)| e.polarity == crate::models::buff::BuffPolarity::Negative)
            .map(|(_, e)| e.stacks)
            .sum();
        assert_eq!(neg, -10, "敌方获得随机10层属性减益");
        // 确定性：同状态重放同分布
        let mut state2 = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state2, 0);
            HunHeTaiSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("混合态"));
        }
        let dist = |s: &BattleState| {
            let mut v: Vec<(String, i32)> = s.sides[1].pets[0].buffs
                .iter()
                .filter(|(_, e)| e.polarity == crate::models::buff::BuffPolarity::Negative)
                .map(|(k, e)| (format!("{k:?}"), e.stacks))
                .collect();
            v.sort();
            v
        };
        assert_eq!(dist(&state), dist(&state2), "伪随机须可复现");
    }

    // ── 2026-11-10 pak 真值补齐 ──

    #[test]
    fn ming_an_zu_zhou_drains_five_and_arms_delayed_three() {
        // ADR-305 用户裁定：下回合末回复 3 点的是**敌方**（一次性回合末回能，
        // 挂 `delayed_gain_energy`，不是「下回合每笔回复 +3」的减益通道）。
        let mut state = create_test_battle_state();
        let before = state.sides[1].pets[0].energy;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            MingAnZuZhouSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("冥暗诅咒"));
        }
        assert_eq!(state.sides[1].pets[0].energy, before - 5, "敌方失去5能量");
        assert_eq!(
            state.sides[1].pets[0].delayed_gain_energy, 3,
            "敌方下回合末回3能量（延迟字段挂在敌方）"
        );
        assert_eq!(
            state.sides[1].pets[0].pending_energy_recovery_delta_next_turn, 0,
            "旧口径（回复减益通道）不再写"
        );
    }

    #[test]
    fn ming_an_zu_zhou_counter_cancels_refund() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            MingAnZuZhouSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("冥暗诅咒"));
            MingAnZuZhouSkillEffect.apply_on_counter_success(
                &mut ctx, 0, 1, &make_skill("冥暗诅咒"), &damage_result(),
            );
        }
        assert_eq!(
            state.sides[1].pets[0].delayed_gain_energy, 0,
            "应对防御成功 ⇒ 敌方下回合不回复那3点能量"
        );
    }

    #[test]
    fn sui_yin_discounts_by_cumulative_spent() {
        // ADR-305 用户裁定：计数主体 = 这只精灵（逐宠累计消耗），
        // 换下场再上场继续计数；每满 10 点触发一次 -5（下限 -10）。
        let mut state = create_test_battle_state();
        let skill = make_skill("碎银");
        // 累计 10 点 → -5（别的技能不触发；同累计值重复调用幂等）
        state.sides[0].pets[0].cumulative_energy_spent = 10;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            SuiYinSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &make_skill("诡刺"));
            SuiYinSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &skill);
            SuiYinSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &skill);
        }
        assert_eq!(
            state.sides[0].pets[0].skill_overrides["碎银"].cost_delta, -5,
            "累计 10 → -5"
        );
        // 累计 20（换场续计）→ 再 -5，触底 -10
        state.sides[0].pets[0].cumulative_energy_spent = 20;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            SuiYinSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &skill);
        }
        assert_eq!(
            state.sides[0].pets[0].skill_overrides["碎银"].cost_delta, -10,
            "累计 20 → 累计 -10（下限）"
        );
        // 累计 50 仍钳在 -10
        state.sides[0].pets[0].cumulative_energy_spent = 50;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            SuiYinSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &skill);
        }
        assert_eq!(
            state.sides[0].pets[0].skill_overrides["碎银"].cost_delta, -10,
            "超过下限不再继续减"
        );
    }

    #[test]
    fn sui_yin_below_threshold_no_discount() {
        let mut state = create_test_battle_state();
        let skill = make_skill("碎银");
        state.sides[0].pets[0].cumulative_energy_spent = 9;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            SuiYinSkillEffect.on_after_skill_used(&mut ctx, 0, &skill, &skill);
        }
        assert!(
            !state.sides[0].pets[0].skill_overrides.contains_key("碎银"),
            "不足 10 点不降耗"
        );
    }

    #[test]
    fn di_fu_ling_applies_defense_debuff_and_punishes_switch() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            DiFuLingSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("地缚灵"));
        }
        let neg = |s: &BattleState| -> i32 {
            s.sides[1].pets[0].buffs.values()
                .filter(|e| e.polarity == crate::models::buff::BuffPolarity::Negative)
                .map(|e| e.stacks)
                .sum()
        };
        assert_eq!(neg(&state), -14, "双防-70% = 两条 -7；未换人 ⇒ 不加速度减益");
    }

    #[test]
    fn di_fu_ling_extra_speed_on_counter_switch() {
        // ADR-305 用户裁定：换人在技能之前结算 ⇒ 技能施放时敌方当前战宠即换入者，
        // 判据 = switched_in_this_turn 含敌方 side（「应对换人」，同当头棒喝），
        // 技能施放时**立即**判定并施加额外速度 -50。
        let mut state = create_test_battle_state();
        state.switched_in_this_turn.insert(1);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            DiFuLingSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("地缚灵"));
        }
        let neg: i32 = state.sides[1].pets[0]
            .buffs
            .values()
            .filter(|e| e.polarity == crate::models::buff::BuffPolarity::Negative)
            .map(|e| e.stacks)
            .sum();
        assert_eq!(neg, -19, "双防 -14 + 速度 -5（-50）");
    }

    #[test]
    fn di_fu_ling_own_switch_does_not_trigger() {
        // 自己换人不该算「应对换人」（判据只看敌方 side）
        let mut state = create_test_battle_state();
        state.switched_in_this_turn.insert(0);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            DiFuLingSkillEffect.apply_status_effect(&mut ctx, 0, &make_skill("地缚灵"));
        }
        let neg: i32 = state.sides[1].pets[0]
            .buffs
            .values()
            .filter(|e| e.polarity == crate::models::buff::BuffPolarity::Negative)
            .map(|e| e.stacks)
            .sum();
        assert_eq!(neg, -14, "仅双防减益");
    }
}
