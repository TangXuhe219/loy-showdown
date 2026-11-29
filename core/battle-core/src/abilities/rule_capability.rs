//! 引擎规则能力描述（ADR-368 批 1.2）。
//!
//! 目的：把「技能/特性实际实现」里会影响**配队与对局分析规则**的部分，导出成
//! 结构化能力，而不是让分析层去读中文描述猜。
//!
//! 只描述**引擎已实现且可判定的规则**；事件型/未验证语义不在此臆造。
//!
//! ✅ 符合 L1-016（单一描述源）、L1-018（数值/规则以引擎为准）、L1-019（不猜）

use serde::{Deserialize, Serialize};

/// 一条引擎规则能力。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RuleCapability {
    /// 按某个队伍资源层数线性缩放（如悲悯按己方力竭数）。
    StatScaling {
        /// `ally_fainted` / `any_fainted` / `team_type:<element>` 等
        resource: String,
        /// 每层/每只的加成（0.3 = +30%）
        per_stack: f64,
        /// 作用通道：`attack` / `defense` / `magic_defense` / `speed` ...
        channels: Vec<String>,
        /// `ready` / `needs_setup` / `late_game`
        at_start: String,
    },
    /// 连击数按敌方状态/印记层数增加（侵蚀）。
    HitCountFromStatus {
        /// `poison` / `burn` ...
        status: String,
        /// 仅连击技能生效
        combo_only: bool,
    },
    /// 状态与印记之间的转化（蚀刻 2 毒→1 毒印；扩散侵蚀 1 毒印→2 毒）。
    StatusConversion {
        from: String,
        to: String,
        /// 每 1 单位 `from` 产出多少 `to`
        ratio: f64,
    },
    /// 换人/离场时增益继承（击鼓传花 / 洁癖）。
    BuffTransfer {
        /// `on_use` / `on_switch_out`
        trigger: String,
        /// `next_entrant_inherits` / `replacement_inherits`
        mode: String,
    },
    /// 队伍中某属性数量线性缩放（虫群突袭）。
    TeamTypeScaling {
        element: String,
        per_ally: f64,
        channels: Vec<String>,
    },
    /// 对敌方施加印记（速冻：2 层减速印记）。
    EnemyMark {
        mark: String,
        stacks: i32,
        /// 每层印记的数值修正（如减速印记 -10 速度/层）
        per_stack: i32,
        /// `on_use` / `on_hit` / `on_counter`
        timing: String,
    },
    /// 对己方施加印记（龙威：1 层龙噬；咒火：2 层龙噬）。
    SelfMark {
        mark: String,
        stacks: i32,
        /// `on_use`
        timing: String,
    },
    /// 清除场上印记（倾泻：驱散双方；焚毁：清敌方）。
    MarkClear {
        /// `both` / `enemy`
        scope: String,
        /// `on_hit`
        timing: String,
    },
    /// 改变天气/速度排序规则（筑梦：霞光梦境，慢速先手，仅速度层）。
    Weather {
        weather: String,
        duration: i32,
        /// `normal` / `inverted`
        speed_order: String,
    },
    /// 团队级奉献资源（层数由协议 buff 或引擎状态提供）。
    ///
    /// ADR-404 D：由授予奉献的技能 / 特性效果实现声明；`rule_export::devotion_related_names`
    /// 据此导出名单——推断页奉献面板「该侧是否与奉献相关」的引擎事实源。
    Devotion {
        /// 协议奉献键（`DevotionType::from_protocol_key` 可解析）：
        /// `power` / `combo` / `poison` / `energy` / `lifesteal`
        types: Vec<String>,
        /// 获取方式：`random` / `fixed`
        grant: String,
    },
    /// **受奉献加成**的技能（消费方，如虫群 / 啃咬；ADR-404 R10）。
    ///
    /// 按该方当前奉献层数线性加成。伤害预估本就含威力与连击两部分（走同一组条件钩子）；
    /// 界面据这些**每层规则值 × 当前层数**标注「该数字已含奉献加成」——规则数值的真源在这里，
    /// 目标端不得自行抄写（L1-018）。
    DevotionConsumed {
        /// 威力奉献每层 +N 威力。
        power_per_stack: i32,
        /// 连击奉献每层 +N 段。
        hits_per_stack: i32,
        /// 能耗奉献每层 −N 能耗。
        cost_per_stack: i32,
    },
}

impl RuleCapability {
    /// 全部 5 类奉献的协议键（ADR-389 语义真源；顺序同 `devotion_type.rs` 文档）。
    pub const ALL_DEVOTION_KEYS: [&'static str; 5] =
        ["power", "combo", "poison", "energy", "lifesteal"];

    /// 固定类型的奉献授予。
    pub fn devotion(keys: &[&str], grant: &str) -> Self {
        RuleCapability::Devotion {
            types: keys.iter().map(|k| k.to_string()).collect(),
            grant: grant.to_string(),
        }
    }

    /// 随机奉献（`grant_random_devotion`）：类型不确定 ⇒ 声明全部 5 类。
    pub fn random_devotion() -> Self {
        Self::devotion(&Self::ALL_DEVOTION_KEYS, "random")
    }
}

#[cfg(test)]
mod tests {
    use super::super::skill_effect_registry::SkillEffectRegistry;
    use super::super::trait_registry::TraitRegistry;
    use super::RuleCapability;

    #[test]
    fn registries_expose_rule_capabilities() {
        let traits = TraitRegistry::default_registry();
        assert!(matches!(
            traits.rule_capabilities("悲悯").first(),
            Some(RuleCapability::StatScaling { .. })
        ));
        assert!(matches!(
            traits.rule_capabilities("侵蚀").first(),
            Some(RuleCapability::HitCountFromStatus { .. })
        ));

        let skills = SkillEffectRegistry::default_registry();
        assert!(matches!(
            skills.rule_capabilities("速冻").first(),
            Some(RuleCapability::EnemyMark { .. })
        ));
        assert!(matches!(
            skills.rule_capabilities("筑梦").first(),
            Some(RuleCapability::Weather { .. })
        ));
        assert!(matches!(
            skills.rule_capabilities("龙威").first(),
            Some(RuleCapability::SelfMark { mark, stacks: 1, .. }) if mark == "dragon"
        ));
        assert!(matches!(
            skills.rule_capabilities("冬至").first(),
            Some(RuleCapability::Weather { weather, duration: 8, .. }) if weather == "snow"
        ));
        assert!(matches!(
            skills.rule_capabilities("倾泻").first(),
            Some(RuleCapability::MarkClear { scope, .. }) if scope == "both"
        ));
    }
}
