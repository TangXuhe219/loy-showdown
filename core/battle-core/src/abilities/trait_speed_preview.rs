//! 特性速度加成**预览表**（引擎侧单点，2026-09-25 体重/静态表收敛批）。
//!
//! 背景：速度线/排行工具需要「某特性的速度加成档位预览」（非对局态查询——
//! 加成实际生效通道分散在 `effective_stats` 的 trait_buffs 键与入场层数里，
//! 无法免对局直接查询，故以此表为引擎侧单点）。
//!
//! 数值与引擎实现通道一一对应（改动任一侧必须同步另一侧并跑
//! `trait_speed_preview` 测试）：
//! - 哨兵/预警/先知 → `effective_stats` trait_speed_flat「预警」|「先知」|「哨兵」=> 50/层
//! - 契约的形状（绝缘球）→ trait_buffs「契约的形状-speedFlat」+50
//! - 稀兽花宝（电血脉）→ PositiveBuffKey SpeedUp 10 层 ×10 = +100
//! - 虫群鼓舞 10%×5（2026-09-15 按 Bwiki nrc 收敛，原 +15%）
//! - 迪莫家族攻防速 +20%（最好的伙伴/裁决/滋养/点燃/净化）
//!
//! 「变形活画」入表（2026-11-10 修正）：官方文本（种子库 `pets.json`，唯一效果语义真源
//! CORR-BATTLE-003）为「行动时，敌方每有 1 层增益，本次行动技能威力 +10%，**速度 +5**」；
//! 2026-09-28 曾按「无速度效果」判为死通道剔除，系**文本引用不全**（只摘了威力半句）。
//! 现由 `BianXingHuoHuaTrait::on_turn_start` 写 `trait_buffs["变形活画"]`（敌方增益层数）
//! 驱动 `effective_stats` 的 +5/层 通道，层数动态 ⇒ 只出单档，叠加语义写入描述。
use serde::Serialize;

/// 单条速度加成预览（`kind`：
/// `flat` = 固定值 `flat_value` × `stacks`；
/// `multiplier` = 基础速度 × `multiplier` × `stacks`）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TraitSpeedBonusEntry {
    pub trait_name: &'static str,
    pub kind: &'static str,
    pub stacks: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flat_value: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub multiplier: Option<f64>,
    pub description: String,
}

impl TraitSpeedBonusEntry {
    fn describe_bound(&mut self) {
        let amount = if let Some(flat) = self.flat_value {
            format!("{flat:+}")
        } else if let Some(mult) = self.multiplier {
            let value = format!("{:+.6}", mult * 100.0);
            format!("{}%", value.trim_end_matches('0').trim_end_matches('.'))
        } else { return };
        let suffix = match self.trait_name {
            "先知" => "/层（可叠加）".to_string(),
            "变形活画" => "/敌方增益层".to_string(),
            _ if self.stacks != 1 => format!("×{}", self.stacks),
            _ => String::new(),
        };
        self.description = format!("{}{amount}{suffix}", self.trait_name);
    }
}

/// 按咕噜球过滤的速度加成预览（ADR-442：契约的形状的速度项取决于球种）。
///
/// 背景（2026-12-01 实机）：`trait_speed_bonus_preview("契约的形状")` 恒返回「绝缘球+50」，
/// 但游戏规则是**以捕捉时使用的咕噜球为准**——队伍未配置咕噜球时该特性不触发
/// （`qi_yue_de_xing_zhuang_trait.rs` 同口径：`BallType::None` ⇒ return + 日志）。
/// 速度线/排行这类非对局查询必须带球种，否则会把「未配置」显示成 +50。
///
/// - 非球种相关特性：与 [trait_speed_bonus_preview] 完全同表（球种无影响）；
/// - 契约的形状：`ball` = 引擎键（normal/advanced/king/insulated）；
///   未配置/未知/无速度项的球 ⇒ **空**（不猜）；棱镜球实际是随机球减半，预览无法确定 ⇒ 空。
pub fn trait_speed_bonus_preview_for_ball(
    trait_name: &str,
    ball: &str,
) -> Vec<TraitSpeedBonusEntry> {
    trait_speed_bonus_preview_for_ball_with_rules(trait_name, ball, &crate::balance::BattleRules::UPSTREAM)
}

pub fn trait_speed_bonus_preview_for_ball_with_rules(trait_name: &str, ball: &str, rules: &crate::balance::BattleRules) -> Vec<TraitSpeedBonusEntry> {
    let mut entries = trait_speed_bonus_preview_for_ball_inner(trait_name, ball, rules);
    if rules.has_parameters() {
        for entry in &mut entries { entry.describe_bound(); }
    }
    entries
}

fn trait_speed_bonus_preview_for_ball_inner(trait_name: &str, ball: &str, rules: &crate::balance::BattleRules) -> Vec<TraitSpeedBonusEntry> {
    if trait_name != "契约的形状" {
        return trait_speed_bonus_preview_with_rules(trait_name, rules);
    }
    use crate::models::ball_type::BallType;
    let entry = |kind: &'static str, flat: Option<i32>, mult: Option<f64>, desc: &'static str| {
        TraitSpeedBonusEntry {
            trait_name: "契约的形状",
            kind,
            stacks: 1,
            flat_value: flat,
            multiplier: mult,
            description: desc.to_owned(),
        }
    };
    match BallType::from(ball) {
        BallType::Normal => vec![entry("multiplier", None, Some(rules.param_f64(241, 0.05)), "普通球+5%")],
        BallType::Advanced => vec![entry("multiplier", None, Some(rules.param_f64(242, 0.10)), "高级球+10%")],
        BallType::King => vec![entry("multiplier", None, Some(rules.param_f64(243, 0.15)), "国王球+15%")],
        BallType::Insulated => vec![entry("flat", Some(rules.param_i32(245, 50)), None, "绝缘球+50")],
        _ => Vec::new(),
    }
}

/// 查询特性速度加成预览条目（顺序即 UI 展示顺序，通常从低到高）。
/// 空数组 = 该特性无速度加成。
pub fn trait_speed_bonus_preview(trait_name: &str) -> Vec<TraitSpeedBonusEntry> {
    trait_speed_bonus_preview_with_rules(trait_name, &crate::balance::BattleRules::UPSTREAM)
}

pub fn trait_speed_bonus_preview_with_rules(trait_name: &str, rules: &crate::balance::BattleRules) -> Vec<TraitSpeedBonusEntry> {
    let mut entries = trait_speed_bonus_preview_inner(trait_name, rules);
    if rules.has_parameters() {
        for entry in &mut entries { entry.describe_bound(); }
    }
    entries
}

fn trait_speed_bonus_preview_inner(trait_name: &str, rules: &crate::balance::BattleRules) -> Vec<TraitSpeedBonusEntry> {
    match trait_name {
        // 稀兽花宝（#59 兽花蕾）：电血脉 speedUp 10 层 = +100
        "稀兽花宝" => vec![TraitSpeedBonusEntry {
            trait_name: "稀兽花宝",
            kind: "flat",
            stacks: 1,
            flat_value: Some(rules.param_i32(366, 10) * rules.param_i32(846, 10)),
            multiplier: None,
            description: "电血脉+100".to_owned(),
        }],
        // 哨兵（#271 绒光优优）：+50
        "哨兵" => vec![TraitSpeedBonusEntry {
            trait_name: "哨兵",
            kind: "flat",
            stacks: 1,
            flat_value: Some(rules.param_i32(460, 50)),
            multiplier: None,
            description: "特性+50".to_owned(),
        }],
        // 契约的形状（#319 陨星虫）：绝缘球 +50
        "契约的形状" => vec![TraitSpeedBonusEntry {
            trait_name: "契约的形状",
            kind: "flat",
            stacks: 1,
            flat_value: Some(rules.param_i32(245, 50)),
            multiplier: None,
            description: "绝缘球+50".to_owned(),
        }],
        // 虫群鼓舞（#84 女王蜂首领）：虫系队友 ×10%，至多 5 只 = +50%
        "虫群鼓舞" => vec![TraitSpeedBonusEntry {
            trait_name: "虫群鼓舞",
            kind: "multiplier",
            stacks: rules.param_i32(858, 5),
            flat_value: None,
            multiplier: Some(rules.param_f64(134, 0.1)),
            description: "特性+50%（5只虫系队友×10%）".to_owned(),
        }],
        // 迪莫家族：攻防速 +20%（速度部分）
        "最好的伙伴" | "裁决" | "滋养" | "点燃" | "净化" => vec![TraitSpeedBonusEntry {
            trait_name: "最好的伙伴",
            kind: "multiplier",
            stacks: 1,
            flat_value: None,
            multiplier: Some(rules.param_f64(240, 0.2)),
            description: "特性+20%".to_owned(),
        }],
        // 先知（黑猫巫师）：回合开始若敌方技能可击败自己 +50/层，逐回合可叠加
        // （YuJingTrait 式条件触发但引擎无层数上限，故只出单档，叠加语义写入描述）
        "先知" => vec![TraitSpeedBonusEntry {
            trait_name: "先知",
            kind: "flat",
            stacks: 1,
            flat_value: Some(rules.param_i32(460, 50)),
            multiplier: None,
            description: "特性+50/层（可叠加）".to_owned(),
        }],
        // 变形活画（画间沉铁兽）：敌方每 1 层增益 +5（层数动态，单档 + 描述说明叠加）
        "变形活画" => vec![TraitSpeedBonusEntry {
            trait_name: "变形活画",
            kind: "flat",
            stacks: 1,
            flat_value: Some(rules.param_i32(850, 5)),
            multiplier: None,
            description: "敌方每1层增益+5（可叠加）".to_owned(),
        }],
        // 预警（#122 黑猫巫师）：+50/层，可累加至 2 层（两档展示）
        "预警" => vec![
            TraitSpeedBonusEntry {
                trait_name: "预警",
                kind: "flat",
                stacks: 1,
                flat_value: Some(rules.param_i32(460, 50)),
                multiplier: None,
                description: "特性+50".to_owned(),
            },
            TraitSpeedBonusEntry {
                trait_name: "预警",
                kind: "flat",
                stacks: rules.param_i32(733, 2),
                flat_value: Some(rules.param_i32(460, 50)),
                multiplier: None,
                description: "特性+50×2".to_owned(),
            },
        ],
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 表值与引擎通道一致性抽检（哨兵 +50 / 预警两档 / 先知单档 / 变形活画 +5 档 /
    /// 未知名空数组）。
    #[test]
    fn preview_table_shape_and_values() {
        assert_eq!(trait_speed_bonus_preview("哨兵")[0].flat_value, Some(50));
        let yu = trait_speed_bonus_preview("预警");
        assert_eq!(yu.len(), 2);
        assert_eq!(yu[1].stacks, 2);
        assert_eq!(trait_speed_bonus_preview("先知")[0].flat_value, Some(50));
        assert!(trait_speed_bonus_preview("不存在的特性").is_empty());
        // 变形活画：官方文本含速度 +5/层（on_turn_start 写入层数）⇒ 入表
        let bian = trait_speed_bonus_preview("变形活画");
        assert_eq!(bian.len(), 1);
        assert_eq!(bian[0].flat_value, Some(5));
        // 迪莫家族 5 特性同构 +20%
        for name in ["最好的伙伴", "裁决", "滋养", "点燃", "净化"] {
            assert_eq!(trait_speed_bonus_preview(name)[0].multiplier, Some(0.2));
        }
    }

    /// ADR-442：契约的形状按球种取速度项；未配置/未知球 ⇒ 空（不猜）。
    #[test]
    fn contract_trait_speed_depends_on_ball() {
        let ins = trait_speed_bonus_preview_for_ball("契约的形状", "insulated");
        assert_eq!(ins.len(), 1);
        assert_eq!(ins[0].flat_value, Some(50));
        assert_eq!(ins[0].description, "绝缘球+50");
        for (ball, mult) in [("normal", 0.05), ("advanced", 0.10), ("king", 0.15)] {
            let v = trait_speed_bonus_preview_for_ball("契约的形状", ball);
            assert_eq!(v.len(), 1, "{ball} 应有一档");
            assert_eq!(v[0].multiplier, Some(mult), "{ball}");
        }
        for ball in ["", "none", "beautiful", "prism", "unknown-ball"] {
            assert!(
                trait_speed_bonus_preview_for_ball("契约的形状", ball).is_empty(),
                "{ball} 无速度项 / 未配置 ⇒ 不猜"
            );
        }
        // 非球种相关特性不受球种影响。
        assert_eq!(
            trait_speed_bonus_preview_for_ball("哨兵", ""),
            trait_speed_bonus_preview("哨兵")
        );
    }
}
