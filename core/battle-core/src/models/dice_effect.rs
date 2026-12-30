//! 「游戏的本质」骰子效果表（S5 滴溜豚/滴廿豚，ADR-303）——**点数 → 效果单一真相源**。
//!
//! 来源与口径（CORR-BATTLE-059）：
//! - **掷骰时机 = 入场时（官方文本）**：「入场时随机获得1~6点（一阶）/1~20点（二阶），
//!   在场时双方根据点数获得不同效果。」（seed_rust `traits` 300083 / 300083001 描述）
//! - **1~20 效果表 = 社区实测二手口径**（2026-11-07 用户转交：武松松视频六点图 +
//!   薄海纸鱼 1~20 表），官方点数对照表未公布（DBT-ENGINE-028-⑥，已由社区表解除阻塞）。
//!   数值收敛路径 = pak 数据提取 / 协议帧 / 官方公告（数据债台账 DBT-DATA-072）。
//!   **引擎常量集中本文件单点**，官方表到位后只改此处（L1-016 / L1-018）。
//! - **归属模型（推定，[TODO·ADR-303] 待实机验证）**：面板/技能修正类 = 双方在场精灵
//!   （依据：官方文本「在场时双方…」+ 一阶六点全部写明「场上所有精灵」）；
//!   异常状态类（灼烧/冻结/毒/星陨）= 对手；大失败/大成功按文本定向（自己↔对手）；
//!   「行动后」推定 = 滴廿豚每次行动后触发。
//!
//! 层级说明：本模块为 models 层叶子（不依赖 abilities），供
//! [`super::battle_state::BattleState`] 查询通道与特性实现双向消费。

/// 骰子效果账本条目（「游戏的本质」S5 滴溜豚/滴廿豚，ADR-303）。
///
/// 入场掷骰生效；**对手切人清空**、holder 离场/阵亡**不清除**（社区口径
/// 「增益只随对手切人才消失，滴廿豚离开不会消失」，[TODO·ADR-303] 待实机对局验证）。
/// 字段级全局容器（Weather 同构模式），与 holder 是否在场解耦。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DiceFieldEffect {
    /// 掷骰 holder 的方索引。
    pub holder_side: usize,
    /// 掷骰 holder 的队伍内索引。
    pub holder_pet_idx: usize,
    /// 掷骰点数（一阶 1~6 / 二阶 1~20）。
    pub roll: i32,
    /// 阶段：1 = 滴溜豚（一阶 d6）；2 = 滴廿豚（二阶 d20）。
    pub stage: u8,
}

/// 阶段枚举值：滴溜豚（一阶 d6）。
pub const STAGE1: u8 = 1;
/// 阶段枚举值：滴廿豚（二阶 d20）。
pub const STAGE2: u8 = 2;

/// 一阶点数上限。
pub const MAX_POINTS_STAGE1: u64 = 6;
/// 二阶（滴廿豚）点数上限。
pub const MAX_POINTS_STAGE2: u64 = 20;

/// 二阶形态派生 trait_uid（ADR-262 拆分行 `300083001`，`id_source='derived'`）。
pub const STAGE2_TRAIT_UID: &str = "derived_youxidebenzhi_diniantun";

/// 按形态判定阶段（二阶 = 滴廿豚）。
///
/// 判据优先级：`trait_uid`（ADR-262 身份口径，权威）→ 形态名含「廿」（骨架期
/// 兜底，旧快照/未注入 uid 的客户端；滴廿豚为当前唯一含「廿」形态）。
pub fn stage_of(pet_name: &str, trait_uid: Option<&str>) -> u8 {
    if trait_uid == Some(STAGE2_TRAIT_UID) || pet_name.contains('廿') {
        STAGE2
    } else {
        STAGE1
    }
}

/// 阶段对应点数上限。
pub fn max_points(stage: u8) -> u64 {
    if stage == STAGE2 {
        MAX_POINTS_STAGE2
    } else {
        MAX_POINTS_STAGE1
    }
}

/// 点数效果描述文本（日志 / TraitTriggered 事件 / UI 展示用，图 1/图 2 原文）。
pub fn effect_brief(stage: u8, roll: i32) -> &'static str {
    if stage == STAGE2 {
        match roll {
            1 => "大失败：回合结束自己减20%血2能量，对手回10%血1能量",
            2 => "普通：技能威力+20",
            3 => "火：行动后6灼烧",
            4 => "水：技能能耗-1",
            5 => "地：连击-2",
            6 => "冰：回合结束2冻结",
            7 => "毒：行动后2毒",
            8 => "翼：连击+2",
            9 => "萌：双攻-50%",
            10 => "幽：回合结束失去2能量",
            11 => "草：回合结束回10%血",
            12 => "武：物攻+50%",
            13 => "光：魔攻+50%",
            14 => "虫：物防-80%",
            15 => "龙：魔防-80%",
            16 => "电：速度+50",
            17 => "恶：吸血+50%",
            18 => "机械：双防+50%",
            19 => "幻：回合结束2层星陨",
            20 => "大成功：回合结束回复自己20%血2能量，对手扣10%血1能量",
            _ => "未知点数",
        }
    } else {
        match roll {
            1 => "回合结束场上所有精灵回复10%生命",
            2 => "场上所有精灵物攻+50%",
            3 => "场上所有精灵魔攻+50%",
            4 => "场上所有精灵物防-80%",
            5 => "场上所有精灵魔防-80%",
            6 => "场上所有精灵速度+50",
            _ => "未知点数",
        }
    }
}

pub fn effect_brief_with_rules(rules: &crate::balance::BattleRules, stage: u8, roll: i32) -> String {
    if stage == STAGE2 {
        match roll {
            1 => format!("大失败：回合结束自己减{}%血{}能量，对手回{}%血{}能量", (rules.param_f64(115, 0.2) * 100.0).round(), rules.param_i32(421, 2), (rules.param_f64(116, 0.1) * 100.0).round(), rules.param_i32(501, 1)),
            2 => format!("普通：技能威力+{}", rules.param_i32(899, 20)),
            3 => format!("火：行动后{}灼烧", rules.param_i32(915, 6)),
            4 => format!("水：技能能耗-{}", rules.param_i32(896, 1)),
            5 => format!("地：连击-{}", rules.param_i32(897, 2)),
            6 => format!("冰：回合结束{}冻结", rules.param_i32(729, 2)),
            7 => format!("毒：行动后{}毒", rules.param_i32(916, 2)),
            8 => format!("翼：连击+{}", rules.param_i32(898, 2)),
            9 => format!("萌：双攻-{}%", (rules.param_f64(273, 0.5) * 100.0).round()),
            10 => format!("幽：回合结束失去{}能量", rules.param_i32(422, 2)),
            11 => format!("草：回合结束回{}%血", (rules.param_f64(114, 0.1) * 100.0).round()),
            12 => format!("武：物攻+{}%", (rules.param_f64(269, 0.5) * 100.0).round()),
            13 => format!("光：魔攻+{}%", (rules.param_f64(270, 0.5) * 100.0).round()),
            14 => format!("虫：物防-{}%", (rules.param_f64(271, 0.8) * 100.0).round()),
            15 => format!("龙：魔防-{}%", (rules.param_f64(272, 0.8) * 100.0).round()),
            16 => format!("电：速度+{}", rules.param_i32(900, 50)),
            17 => format!("恶：吸血+{}%", (rules.param_f64(268, 0.5) * 100.0).round()),
            18 => format!("机械：双防+{}%", (rules.param_f64(274, 0.5) * 100.0).round()),
            19 => format!("幻：回合结束{}层星陨", rules.param_i32(730, 2)),
            20 => format!("大成功：回合结束回复自己{}%血{}能量，对手扣{}%血{}能量", (rules.param_f64(117, 0.2) * 100.0).round(), rules.param_i32(423, 2), (rules.param_f64(118, 0.1) * 100.0).round(), rules.param_i32(502, 1)),
            _ => "未知点数".to_string(),
        }
    } else {
        match roll {
            1 => format!("回合结束场上所有精灵回复{}%生命", (rules.param_f64(114, 0.1) * 100.0).round()),
            2 => format!("场上所有精灵物攻+{}%", (rules.param_f64(269, 0.5) * 100.0).round()),
            3 => format!("场上所有精灵魔攻+{}%", (rules.param_f64(270, 0.5) * 100.0).round()),
            4 => format!("场上所有精灵物防-{}%", (rules.param_f64(271, 0.8) * 100.0).round()),
            5 => format!("场上所有精灵魔防-{}%", (rules.param_f64(272, 0.8) * 100.0).round()),
            6 => format!("场上所有精灵速度+{}", rules.param_i32(900, 50)),
            _ => "未知点数".to_string(),
        }
    }
}

/// 面板百分比加成（条件被动通道语义，供 `effective_stats` 经
/// `get_conditional_stat_bonus` 聚合；未命中返回 0.0）。
///
/// 通道语义与 [crate::models::pet_battle_state::PetBattleState::effective_stats] 一致：
/// `'attack'`=双攻、`'defense'`=双防、单侧通道仅影响对应属性。
pub fn stat_bonus(stage: u8, roll: i32, stat: &str) -> f64 {
    stat_bonus_with_rules(&crate::balance::BattleRules::UPSTREAM, stage, roll, stat)
}

pub(crate) fn stat_bonus_with_rules(rules: &crate::balance::BattleRules, stage: u8, roll: i32, stat: &str) -> f64 {
    match (stage, roll) {
        // 一阶 2/3 点 与 二阶 12/13 点同义（物攻/魔攻 +50%，场上所有精灵）
        (STAGE1, 2) | (STAGE2, 12) => match stat {
            "physicalAttack" => rules.param_f64(269, 0.5),
            _ => 0.0,
        },
        (STAGE1, 3) | (STAGE2, 13) => match stat {
            "magicAttack" => rules.param_f64(270, 0.5),
            _ => 0.0,
        },
        // 一阶 4/5 点 与 二阶 14/15 点同义（物防/魔防 -80%）
        (STAGE1, 4) | (STAGE2, 14) => match stat {
            "physicalDefense" => -rules.param_f64(271, 0.8),
            _ => 0.0,
        },
        (STAGE1, 5) | (STAGE2, 15) => match stat {
            "magicDefense" => -rules.param_f64(272, 0.8),
            _ => 0.0,
        },
        // 二阶 9 点：双攻-50%（'attack' 通道同时进物攻/魔攻乘区）
        (STAGE2, 9) => match stat {
            "attack" => -rules.param_f64(273, 0.5),
            _ => 0.0,
        },
        // 二阶 18 点：双防+50%（'defense' 通道）
        (STAGE2, 18) => match stat {
            "defense" => rules.param_f64(274, 0.5),
            _ => 0.0,
        },
        _ => 0.0,
    }
}

/// 速度固定值增量（+50；速度不走百分比通道，对齐「速度能力等级 ±10/层」
/// 固定值语义，图 1 六点/图 2 十六点原文均为「速度+50」非「+50%」）。
pub fn speed_flat(stage: u8, roll: i32) -> i64 {
    speed_flat_with_rules(&crate::balance::BattleRules::UPSTREAM, stage, roll)
}

pub(crate) fn speed_flat_with_rules(rules: &crate::balance::BattleRules, stage: u8, roll: i32) -> i64 {
    match (stage, roll) {
        (STAGE1, 6) | (STAGE2, 16) => rules.param_i32(900, 50) as i64,
        _ => 0,
    }
}

/// 技能固定威力增量（+20，二阶 2 点「普通」）。
pub fn power_flat(stage: u8, roll: i32) -> i32 {
    power_flat_with_rules(&crate::balance::BattleRules::UPSTREAM, stage, roll)
}

pub(crate) fn power_flat_with_rules(rules: &crate::balance::BattleRules, stage: u8, roll: i32) -> i32 {
    match (stage, roll) {
        (STAGE2, 2) => rules.param_i32(899, 20),
        _ => 0,
    }
}

/// 技能能耗增量（-1，二阶 4 点「水」）。
pub fn cost_delta(stage: u8, roll: i32) -> i32 {
    cost_delta_with_rules(&crate::balance::BattleRules::UPSTREAM, stage, roll)
}

pub(crate) fn cost_delta_with_rules(rules: &crate::balance::BattleRules, stage: u8, roll: i32) -> i32 {
    match (stage, roll) {
        (STAGE2, 4) => -rules.param_i32(896, 1),
        _ => 0,
    }
}

/// 连击段数增量（±2，二阶 5/8 点；仅连击技能消费，与 hitCount trait_buff 同门槛）。
pub fn hit_delta(stage: u8, roll: i32) -> i32 {
    hit_delta_with_rules(&crate::balance::BattleRules::UPSTREAM, stage, roll)
}

pub(crate) fn hit_delta_with_rules(rules: &crate::balance::BattleRules, stage: u8, roll: i32) -> i32 {
    match (stage, roll) {
        (STAGE2, 5) => -rules.param_i32(897, 2),
        (STAGE2, 8) => rules.param_i32(898, 2),
        _ => 0,
    }
}

/// 吸血率增量（+0.5，二阶 17 点「恶」）。
pub fn life_steal(stage: u8, roll: i32) -> f64 {
    life_steal_with_rules(&crate::balance::BattleRules::UPSTREAM, stage, roll)
}

pub(crate) fn life_steal_with_rules(rules: &crate::balance::BattleRules, stage: u8, roll: i32) -> f64 {
    match (stage, roll) {
        (STAGE2, 17) => rules.param_f64(268, 0.5),
        _ => 0.0,
    }
}

/// 是否回合结束类效果（一阶 1 点；二阶 1/6/10/11/19/20 点）。
pub fn is_turn_end_effect(stage: u8, roll: i32) -> bool {
    match (stage, roll) {
        (STAGE1, 1) => true,
        (STAGE2, 1 | 6 | 10 | 11 | 19 | 20) => true,
        _ => false,
    }
}

/// 是否行动后类效果（二阶 3/7 点；推定触发主体 = holder 每次行动，
/// [TODO·ADR-303] 待实机验证）。
pub fn is_action_after_effect(stage: u8, roll: i32) -> bool {
    matches!((stage, roll), (STAGE2, 3) | (STAGE2, 7))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stage_detection_prefers_uid_over_name() {
        // uid 权威：名字不含「廿」但 uid 为派生段 → 二阶
        assert_eq!(stage_of("未知形态", Some(STAGE2_TRAIT_UID)), STAGE2);
        // 名字兜底：uid 缺省（旧快照）→ 按「廿」判定
        assert_eq!(stage_of("滴廿豚", None), STAGE2);
        assert_eq!(stage_of("滴溜豚", None), STAGE1);
        assert_eq!(stage_of("滴溜豚", Some("97e386d9f2183862")), STAGE1);
    }

    #[test]
    fn stat_field_wide_channels_cover_all_rolls() {
        // 归属模型抽查：一阶六点全部命中（图 1 原文「场上所有精灵」）
        assert_eq!(stat_bonus(STAGE1, 2, "physicalAttack"), 0.5);
        assert_eq!(stat_bonus(STAGE1, 3, "magicAttack"), 0.5);
        assert_eq!(stat_bonus(STAGE1, 4, "physicalDefense"), -0.8);
        assert_eq!(stat_bonus(STAGE1, 5, "magicDefense"), -0.8);
        // 二阶对应点同义
        assert_eq!(stat_bonus(STAGE2, 12, "physicalAttack"), 0.5);
        assert_eq!(stat_bonus(STAGE2, 14, "physicalDefense"), -0.8);
        // 二阶 9 双攻 -50% 走 'attack' 双通道；18 双防 +50% 走 'defense'
        assert_eq!(stat_bonus(STAGE2, 9, "attack"), -0.5);
        assert_eq!(stat_bonus(STAGE2, 9, "physicalAttack"), 0.0);
        assert_eq!(stat_bonus(STAGE2, 18, "defense"), 0.5);
        // 状态类点数不产面板加成
        assert_eq!(stat_bonus(STAGE2, 3, "attack"), 0.0);
        assert_eq!(stat_bonus(STAGE2, 19, "defense"), 0.0);
    }

    #[test]
    fn skill_channels_match_table() {
        assert_eq!(speed_flat(STAGE1, 6), 50);
        assert_eq!(speed_flat(STAGE2, 16), 50);
        assert_eq!(power_flat(STAGE2, 2), 20);
        assert_eq!(cost_delta(STAGE2, 4), -1);
        assert_eq!(hit_delta(STAGE2, 5), -2);
        assert_eq!(hit_delta(STAGE2, 8), 2);
        assert_eq!(life_steal(STAGE2, 17), 0.5);
        // 一阶无技能类点数（仅面板族）
        assert_eq!(power_flat(STAGE1, 2), 0);
        assert_eq!(hit_delta(STAGE1, 8), 0);
    }

    #[test]
    fn turn_end_and_action_after_partition() {
        // 回合末族：一阶 1 + 二阶 1/6/10/11/19/20
        for r in [1i32, 6, 10, 11, 19, 20] {
            assert!(is_turn_end_effect(STAGE2, r), "二阶 {r} 应为回合末效果");
        }
        assert!(is_turn_end_effect(STAGE1, 1));
        assert!(!is_turn_end_effect(STAGE2, 2));
        // 行动后族：二阶 3/7
        assert!(is_action_after_effect(STAGE2, 3));
        assert!(is_action_after_effect(STAGE2, 7));
        assert!(!is_action_after_effect(STAGE1, 3));
    }
}
