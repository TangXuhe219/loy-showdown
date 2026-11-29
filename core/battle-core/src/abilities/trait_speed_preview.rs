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
#[derive(Debug, Clone, Serialize)]
pub struct TraitSpeedBonusEntry {
    pub trait_name: &'static str,
    pub kind: &'static str,
    pub stacks: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flat_value: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub multiplier: Option<f64>,
    pub description: &'static str,
}

/// 查询特性速度加成预览条目（顺序即 UI 展示顺序，通常从低到高）。
/// 空数组 = 该特性无速度加成。
pub fn trait_speed_bonus_preview(trait_name: &str) -> Vec<TraitSpeedBonusEntry> {
    match trait_name {
        // 稀兽花宝（#59 兽花蕾）：电血脉 speedUp 10 层 = +100
        "稀兽花宝" => vec![TraitSpeedBonusEntry {
            trait_name: "稀兽花宝",
            kind: "flat",
            stacks: 1,
            flat_value: Some(100),
            multiplier: None,
            description: "电血脉+100",
        }],
        // 哨兵（#271 绒光优优）：+50
        "哨兵" => vec![TraitSpeedBonusEntry {
            trait_name: "哨兵",
            kind: "flat",
            stacks: 1,
            flat_value: Some(50),
            multiplier: None,
            description: "特性+50",
        }],
        // 契约的形状（#319 陨星虫）：绝缘球 +50
        "契约的形状" => vec![TraitSpeedBonusEntry {
            trait_name: "契约的形状",
            kind: "flat",
            stacks: 1,
            flat_value: Some(50),
            multiplier: None,
            description: "绝缘球+50",
        }],
        // 虫群鼓舞（#84 女王蜂首领）：虫系队友 ×10%，至多 5 只 = +50%
        "虫群鼓舞" => vec![TraitSpeedBonusEntry {
            trait_name: "虫群鼓舞",
            kind: "multiplier",
            stacks: 5,
            flat_value: None,
            multiplier: Some(0.1),
            description: "特性+50%（5只虫系队友×10%）",
        }],
        // 迪莫家族：攻防速 +20%（速度部分）
        "最好的伙伴" | "裁决" | "滋养" | "点燃" | "净化" => vec![TraitSpeedBonusEntry {
            trait_name: "最好的伙伴",
            kind: "multiplier",
            stacks: 1,
            flat_value: None,
            multiplier: Some(0.2),
            description: "特性+20%",
        }],
        // 先知（黑猫巫师）：回合开始若敌方技能可击败自己 +50/层，逐回合可叠加
        // （YuJingTrait 式条件触发但引擎无层数上限，故只出单档，叠加语义写入描述）
        "先知" => vec![TraitSpeedBonusEntry {
            trait_name: "先知",
            kind: "flat",
            stacks: 1,
            flat_value: Some(50),
            multiplier: None,
            description: "特性+50/层（可叠加）",
        }],
        // 变形活画（画间沉铁兽）：敌方每 1 层增益 +5（层数动态，单档 + 描述说明叠加）
        "变形活画" => vec![TraitSpeedBonusEntry {
            trait_name: "变形活画",
            kind: "flat",
            stacks: 1,
            flat_value: Some(5),
            multiplier: None,
            description: "敌方每1层增益+5（可叠加）",
        }],
        // 预警（#122 黑猫巫师）：+50/层，可累加至 2 层（两档展示）
        "预警" => vec![
            TraitSpeedBonusEntry {
                trait_name: "预警",
                kind: "flat",
                stacks: 1,
                flat_value: Some(50),
                multiplier: None,
                description: "特性+50",
            },
            TraitSpeedBonusEntry {
                trait_name: "预警",
                kind: "flat",
                stacks: 2,
                flat_value: Some(50),
                multiplier: None,
                description: "特性+50×2",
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
}
