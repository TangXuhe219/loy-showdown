//! 伤害推演（ADR-334）：一次伤害「怎么算出来的」的结构化记录。
//!
//! ## 为什么需要
//!
//! damage-core 早已产出 7 字段 `DamageBreakdown`（基础威力区/有效威力/显示威力/攻防值/
//! 等级系数/未取整伤害），但引擎实战路径 `BattleEngine::calculate_skill_damage` 只返回
//! `i32`，明细在 `battle_engine.rs` 里算完即丢；通道归因（天气/应对/印记/迸发/特性三通道/
//! 减伤）只在 resolver 局部变量里累加后合并。于是战报只能显示「造成 N 伤害」，用户无法对账。
//!
//! 本模块把「公式输入 + 公式分步 + 通道归因」收敛为一个可序列化结构，由引擎在**需要时**
//! 采集（`capture=true`），随 `Damage` 事件/PVE 预览导出。UI 只渲染，不算数（L1-003/L1-018）。
//!
//! ## 采集成本
//!
//! 采集走「可选出参」：AI 搜索/rollout 等热路径传 `None`，不产生任何分配（L1-015）。
//! 只有真正要上屏的结算（主伤害、PVE 预览）才采集。
//!
//! ## 呈现边界（CORR-BATTLE-062）
//!
//! 推演只描述「本次伤害由哪些**已发生**的因素构成」。敌方不可观测信息（隐藏特性、
//! 对方面板值）不得因此进入呈现面；调用方按可见性分级脱敏后再上屏。
//!
//! ## 合规
//!
//! ✅ L1-003（计算在引擎）/ L1-018（数值单点）/ L1-019（未知留空不猜）/ L2-004（可单测）

use serde::{Deserialize, Serialize};

/// 公式输入（引擎侧口径，均为本次结算**实际使用**的值）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DamageInputsView {
    /// 战斗内等级（含运行时等级覆写，ADR-202 B3）。
    pub battle_level: i32,
    /// 送算的基础威力 = floor(技能原始威力 × 技能威力倍率)。
    ///
    /// 注意：与事件里的 `final_power`（四舍五入口径，供展示/反击配置）不同源，
    /// 两者取整差异为既有事实，ADR-334 §5 已登记待实机裁定。
    pub base_power: i32,
    /// 固定威力增减区合计（特性/位置/持久/一次性/能力等级/骰子）。
    pub fixed_power_delta: i32,
    /// 常规威力百分比增减**合计**（天气/常驻/条件/印记/技能条件/**特性百分比**/
    /// **特性修正**；ADR-561 起统一加法进第一乘区 `(1 + power_percent_delta)`）。
    ///
    /// 与 [`Self::trait_power_percent_delta`] / [`Self::trait_power_modifier_delta`]
    /// 是「全体 ⊃ 其中特性部分」关系；应对成功百分比在第二乘区单独相加相乘。
    pub power_percent_delta: f64,
    /// 特性威力**百分比**部分（`get_power_percent_delta`）的合计，仅用于通道归属
    /// （已包含在 [`Self::power_percent_delta`] 内，不再单独乘算）。
    pub trait_power_percent_delta: f64,
    /// 特性威力**修正**通道（`get_power_modifier`）的合计，仅用于通道归属
    /// （ADR-561 起并入 [`Self::power_percent_delta`] 加法，不再独立乘区）。
    pub trait_power_modifier_delta: f64,
    /// 应对成功威力百分比（`get_counter_success_power_percent_delta`；ADR-561 独立
    /// 第二乘区 `× (1 + counter_power_percent_delta)`）；旧载荷缺省 0。
    #[serde(default)]
    pub counter_power_percent_delta: f64,
    /// 本系加成（1.25 / 1.0）。
    pub same_type_modifier: f64,
    /// 克制倍率（含 override）。
    pub type_modifier: f64,
    /// 攻防倍率修正（`BattleContext.attack_defense_rank_modifier`）：攻方通道倍率 ÷ 守方通道倍率
    /// （能力等级 / 条件加成；DBT-ENGINE-052 起为**不取整**倍率之比，`display_power` 已含该因子）。
    /// 旧数据 / 缺省 = 1.0（不加成）。
    #[serde(default = "default_rank_modifier")]
    pub attack_defense_rank_modifier: f64,
    /// 承伤修正（减伤）倍率。
    pub incoming_damage_modifier: f64,
}

/// `attack_defense_rank_modifier` 的 serde 缺省值（旧载荷无该字段 ⇒ 1.0 不加成）。
fn default_rank_modifier() -> f64 {
    1.0
}

/// 缺省语义与 serde 缺省保持一致：乘区字段（本系 / 克制 / 攻防倍率 / 承伤）缺省为 1.0
/// （不加成）。`derive(Default)` 会给 0.0——`attack_defense_rank_modifier = 0.0` 会把
/// 整段伤害乘成 0，与 `serde(default)` 的 1.0 相反（DBT-ENGINE-052 复核返修）。
impl Default for DamageInputsView {
    fn default() -> Self {
        Self {
            battle_level: 0,
            base_power: 0,
            fixed_power_delta: 0,
            power_percent_delta: 0.0,
            trait_power_percent_delta: 0.0,
            trait_power_modifier_delta: 0.0,
            counter_power_percent_delta: 0.0,
            same_type_modifier: 1.0,
            type_modifier: 1.0,
            attack_defense_rank_modifier: default_rank_modifier(),
            incoming_damage_modifier: 1.0,
        }
    }
}

/// 公式分步（`damage_core::DamageBreakdown` 的镜像 + 最终伤害）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DamageFormulaView {
    /// 基础威力区 = 原始威力 + 固定威力增减区。
    pub base_power_zone: i32,
    /// 有效威力 = 基础威力区 ×(1+常规威力%合计)×(1+应对成功威力%)。
    pub effective_power: i32,
    /// 显示威力 = 有效威力 × 本系 × 克制 × 攻防等级（保留小数，不取整）。
    pub display_power: f64,
    pub attack_value: i32,
    pub defense_value: i32,
    pub level_coefficient: f64,
    /// floor 前的最终伤害。
    pub raw_damage: f64,
    /// 最终伤害（floor 后）。
    pub damage: i32,
}

/// 通道归因一条（每个非零贡献一条）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DerivationChannel {
    /// 稳定机读键（如 `weather_rain` / `buff_power_percent` / `counter_success` /
    /// `mark` / `burst` / `trait_power_percent` / `trait_fixed_power` / `dice` /
    /// `skill_power_percent` / `damage_reduction`）。**不产中文**（L1-007：文案归消费层）。
    pub channel: String,
    /// 该通道对威力百分比的贡献（带符号；0 表示该通道走固定威力）。
    pub percent_delta: f64,
    /// 该通道对固定威力的贡献（带符号）。
    pub flat_delta: i32,
    /// 归因来源（buffId / 印记名 / 特性名；无来源为空串）。
    pub source: String,
}

/// 一次伤害的完整推演。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DamageDerivation {
    pub inputs: DamageInputsView,
    pub formula: DamageFormulaView,
    /// 通道归因（按引擎累加顺序；零贡献通道不记录）。
    pub channels: Vec<DerivationChannel>,
}

impl DamageDerivation {
    /// 追加一条通道；`percent_delta == 0 && flat_delta == 0` 时忽略（不记噪音）。
    pub fn push_channel(&mut self, channel: &str, percent_delta: f64, flat_delta: i32, source: &str) {
        if percent_delta == 0.0 && flat_delta == 0 {
            return;
        }
        self.channels.push(DerivationChannel {
            channel: channel.to_string(),
            percent_delta,
            flat_delta,
            source: source.to_string(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_contribution_channels_are_not_recorded() {
        let mut d = DamageDerivation::default();
        d.push_channel("weather_rain", 0.0, 0, "");
        assert!(d.channels.is_empty(), "零贡献不该记录");
        d.push_channel("weather_rain", 0.75, 0, "");
        assert_eq!(d.channels.len(), 1);
        assert_eq!(d.channels[0].channel, "weather_rain");
        assert_eq!(d.channels[0].percent_delta, 0.75);
    }

    #[test]
    fn serializes_camel_case_and_keeps_signed_values() {
        let mut d = DamageDerivation::default();
        d.inputs.base_power = 120;
        d.inputs.type_modifier = 2.0;
        d.push_channel("trait_fixed_power", 0.0, -30, "200096");
        let json = serde_json::to_string(&d).expect("应可序列化");
        assert!(json.contains("\"basePower\":120"), "{json}");
        assert!(json.contains("\"typeModifier\":2.0"), "{json}");
        assert!(json.contains("\"flatDelta\":-30"), "负值必须保留符号: {json}");
        assert!(json.contains("\"source\":\"200096\""), "{json}");
    }

    /// DBT-ENGINE-052 复核返修：`Default` 与 serde 缺省同义——乘区类字段为 1.0（不加成），
    /// 不是 `derive(Default)` 的 0.0（0.0 攻防倍率会把伤害乘成 0，与 serde default 的 1.0 相反）。
    #[test]
    fn default_uses_neutral_multipliers() {
        let d = DamageInputsView::default();
        assert_eq!(d.same_type_modifier, 1.0);
        assert_eq!(d.type_modifier, 1.0);
        assert_eq!(d.attack_defense_rank_modifier, 1.0);
        assert_eq!(d.incoming_damage_modifier, 1.0);
        assert_eq!(d.power_percent_delta, 0.0);
        // 旧载荷（无 attackDefenseRankModifier 字段）反序列化也必须是 1.0（serde default 同口径）。
        let legacy: DamageDerivation = serde_json::from_str(
            r#"{"inputs":{"battleLevel":60,"basePower":90,"fixedPowerDelta":0,"powerPercentDelta":0.0,"traitPowerPercentDelta":0.0,"traitPowerModifierDelta":0.0,"sameTypeModifier":1.0,"typeModifier":1.0,"incomingDamageModifier":1.0},"formula":{"basePowerZone":90,"effectivePower":90,"displayPower":90.0,"attackValue":80,"defenseValue":80,"levelCoefficient":0.9,"rawDamage":72.0,"damage":72},"channels":[]}"#,
        )
        .expect("旧载荷应可反序列化");
        assert_eq!(legacy.inputs.attack_defense_rank_modifier, 1.0);
        assert_eq!(legacy.inputs, DamageInputsView {
            battle_level: 60,
            base_power: 90,
            fixed_power_delta: 0,
            power_percent_delta: 0.0,
            trait_power_percent_delta: 0.0,
            trait_power_modifier_delta: 0.0,
            counter_power_percent_delta: 0.0,
            same_type_modifier: 1.0,
            type_modifier: 1.0,
            attack_defense_rank_modifier: 1.0,
            incoming_damage_modifier: 1.0,
        });
    }
}
