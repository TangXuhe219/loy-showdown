//! 引擎规则能力消费层（ADR-368 批 1.2）。
//!
//! 数据来源：`core/battle-core/src/bin/dump_rule_capabilities.rs` 从
//! `TraitRegistry` / `SkillEffectRegistry` 的实际实现导出，**不是**描述文本解析。
//!
//! 当前覆盖：3 技能（速冻/筑梦/击鼓传花）+ 8 特性（悲悯/悼亡/侵蚀/蚀刻/扩散侵蚀/
//! 洁癖/虫群突袭/护犊）。未导出的技能/特性不在此臆造，由 `data_quality` 说明。

use std::collections::HashMap;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RuleCapability {
    StatScaling {
        resource: String,
        per_stack: f64,
        #[serde(default)]
        channels: Vec<String>,
        at_start: String,
    },
    HitCountFromStatus {
        status: String,
        combo_only: bool,
    },
    StatusConversion {
        from: String,
        to: String,
        ratio: f64,
    },
    BuffTransfer {
        trigger: String,
        mode: String,
    },
    TeamTypeScaling {
        element: String,
        per_ally: f64,
        #[serde(default)]
        channels: Vec<String>,
    },
    EnemyMark {
        mark: String,
        stacks: i32,
        #[serde(default)]
        per_stack: i32,
        timing: String,
    },
    SelfMark {
        mark: String,
        stacks: i32,
        timing: String,
    },
    MarkClear {
        scope: String,
        timing: String,
    },
    Weather {
        weather: String,
        duration: i32,
        speed_order: String,
    },
    Devotion {
        #[serde(default)]
        types: Vec<String>,
        grant: String,
    },
}

impl RuleCapability {
    pub fn kind(&self) -> &'static str {
        match self {
            RuleCapability::StatScaling { .. } => "stat_scaling",
            RuleCapability::HitCountFromStatus { .. } => "hit_count_from_status",
            RuleCapability::StatusConversion { .. } => "status_conversion",
            RuleCapability::BuffTransfer { .. } => "buff_transfer",
            RuleCapability::TeamTypeScaling { .. } => "team_type_scaling",
            RuleCapability::EnemyMark { .. } => "enemy_mark",
            RuleCapability::SelfMark { .. } => "self_mark",
            RuleCapability::MarkClear { .. } => "mark_clear",
            RuleCapability::Weather { .. } => "weather",
            RuleCapability::Devotion { .. } => "devotion",
        }
    }
}

#[derive(Debug, Default, Deserialize)]
struct RuleFile {
    #[serde(default)]
    traits: HashMap<String, Vec<RuleCapability>>,
    #[serde(default)]
    skills: HashMap<String, Vec<RuleCapability>>,
}

static RULES: OnceLock<RuleFile> = OnceLock::new();

const RULES_JSON: &str = include_str!("../data/rule_capabilities.json");

fn table() -> &'static RuleFile {
    RULES.get_or_init(|| serde_json::from_str(RULES_JSON).unwrap_or_default())
}

pub fn trait_caps(name: &str) -> &'static [RuleCapability] {
    table()
        .traits
        .get(name)
        .map(|v| v.as_slice())
        .unwrap_or(&[])
}

pub fn skill_caps(name: &str) -> &'static [RuleCapability] {
    table()
        .skills
        .get(name)
        .map(|v| v.as_slice())
        .unwrap_or(&[])
}

pub fn table_sizes() -> (usize, usize) {
    (table().traits.len(), table().skills.len())
}

/// 人类可读说明（报告/理由用；数字来自能力描述，不是推测）。
pub fn detail(cap: &RuleCapability) -> String {
    match cap {
        RuleCapability::StatScaling {
            resource,
            per_stack,
            channels,
            at_start,
        } => {
            // `team_moe` 是布尔条件（队伍存在萌化），不是层数 —— 不能套「每层 +N%」模板。
            if resource == "team_moe" {
                return format!(
                    "己方队伍存在萌化精灵时防御（双防）+{:.0}%（需先铺垫）",
                    per_stack * 100.0
                );
            }
            let resource_zh = match resource.as_str() {
                "ally_fainted" => "己方力竭精灵数",
                "any_fainted" => "双方力竭精灵数",
                other => other,
            };
            format!(
                "{resource_zh}每层 +{:.0}% 到 {}（开局 {}）",
                per_stack * 100.0,
                channels.join("/"),
                match at_start.as_str() {
                    "late_game" => "后期成型",
                    "needs_setup" => "需先铺垫",
                    _ => "开局成型",
                }
            )
        }
        RuleCapability::HitCountFromStatus { status, combo_only } => format!(
            "敌方{}每层 +1 连击{}",
            status,
            if *combo_only { "（仅连击技能）" } else { "" }
        ),
        RuleCapability::StatusConversion { from, to, ratio } => {
            format!("{from} → {to}（每 1 单位产出 {ratio}）")
        }
        RuleCapability::BuffTransfer { trigger, mode } => {
            format!("{trigger} 时增益继承（{mode}）")
        }
        RuleCapability::TeamTypeScaling {
            element,
            per_ally,
            channels,
        } => format!(
            "队伍每有 1 只{element}系 +{:.0}% 到 {}",
            per_ally * 100.0,
            channels.join("/")
        ),
        RuleCapability::EnemyMark {
            mark,
            stacks,
            per_stack,
            timing,
        } => format!(
            "{timing} 给敌方 {stacks} 层 {mark} 印记（每层 {per_stack}）"
        ),
        RuleCapability::SelfMark {
            mark,
            stacks,
            timing,
        } => format!("{timing} 给自己 {stacks} 层 {mark} 印记"),
        RuleCapability::MarkClear { scope, timing } => format!(
            "{timing} 清除{}印记",
            match scope.as_str() {
                "both" => "双方",
                "enemy" => "敌方",
                _ => scope.as_str(),
            }
        ),
        RuleCapability::Weather {
            weather,
            duration,
            speed_order,
        } => format!(
            "天气变为 {weather}，持续 {duration} 回合（速度顺序：{speed_order}）"
        ),
        RuleCapability::Devotion { types, grant } => {
            format!("团队奉献资源（{grant}）：{}", types.join("/"))
        }
    }
}

/// 该能力是否改变速度比较规则（报告需要显式提示）。
pub fn changes_speed_order(cap: &RuleCapability) -> bool {
    matches!(
        cap,
        RuleCapability::Weather {
            speed_order,
            ..
        } if speed_order == "inverted"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_rule_table_is_loaded() {
        let (traits, skills) = table_sizes();
        assert!(traits >= 8, "traits={traits}");
        assert!(skills >= 3, "skills={skills}");
        assert!(!trait_caps("悲悯").is_empty());
        assert!(!trait_caps("护犊").is_empty());
        assert!(!skill_caps("筑梦").is_empty());
    }

    #[test]
    fn hudu_capability_is_team_condition_defense_bonus() {
        let caps = trait_caps("护犊");
        assert_eq!(caps.len(), 1);
        assert!(matches!(
            &caps[0],
            RuleCapability::StatScaling { resource, per_stack, .. }
                if resource.as_str() == "team_moe" && (*per_stack - 0.5).abs() < 1e-9
        ));
        assert!(detail(&caps[0]).contains("存在萌化"));
    }

    #[test]
    fn dreamland_marks_speed_inversion() {
        let caps = skill_caps("筑梦");
        assert!(caps.iter().any(changes_speed_order));
    }
}
