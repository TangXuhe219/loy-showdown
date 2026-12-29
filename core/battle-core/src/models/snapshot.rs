//! 战场快照共享序列化函数（L1-012 跨语言契约统一）。
//!
//! 原分散在 `core/wasm`（state_to_json）与 `core/battle-server`（wire.rs buff_to_wire）的
//! 枚举→标识串 / Buff→中文标签逻辑，收敛到 battle-core 单一真相源（L2-011 禁止复制粘贴），
//! WASM（Web 本地对战）、FFI（Android 本地对战）、battle-server（在线对战）三端共用。

use battle_protocol::StatBuffKind;

use super::battle_state::Weather;
use super::buff::{BuffEntry, BuffKey, BuffPolarity, BuffType, NegativeBuffType, PositiveBuffType};
use super::devotion_type::DevotionType;
use super::status_effect::{StatusEffect, StatusType};
use super::team_mark::{MarkType, TeamMark};

/// 天气 → 英文标识（WASM / FFI 契约，Web battleView 按此取值）。
pub fn weather_str(w: Weather) -> &'static str {
    match w {
        Weather::None => "none",
        Weather::Snow => "snow",
        Weather::Sandstorm => "sandstorm",
        Weather::Rain => "rain",
        Weather::Thunder => "thunder",
        Weather::Dreamland => "dreamland",
    }
}

/// 印记类型 → 英文标识。
pub fn mark_type_str(t: MarkType) -> &'static str {
    match t {
        MarkType::Wet => "wet",
        MarkType::Dragon => "dragon",
        MarkType::Charge => "charge",
        MarkType::Wind => "wind",
        MarkType::Electric => "electric",
        MarkType::Photo => "photo",
        MarkType::Attack => "attack",
        MarkType::Sprout => "sprout",
        MarkType::Spirit => "spirit",
        MarkType::Slow => "slow",
        MarkType::Meteor => "meteor",
        MarkType::Poison => "poison",
        MarkType::Thorn => "thorn",
        MarkType::ElectricInduction => "electric_induction",
        MarkType::DarkSurge => "dark_surge",
    }
}

/// 状态效果类型 → 英文标识。
pub fn status_type_str(t: StatusType) -> &'static str {
    match t {
        StatusType::Poison => "poison",
        StatusType::Burn => "burn",
        StatusType::Freeze => "freeze",
        StatusType::Parasite => "parasite",
        StatusType::Stun => "stun",
        StatusType::Paralysis => "paralysis",
    }
}

/// Buff 极性 → 英文标识。
pub fn polarity_str(p: BuffPolarity) -> &'static str {
    match p {
        BuffPolarity::Positive => "positive",
        BuffPolarity::Negative => "negative",
        BuffPolarity::Permanent => "permanent",
        BuffPolarity::Neutral => "neutral",
    }
}

/// 奉献类型 → snake_case 标识（WASM / FFI 契约；battle-server 在线契约用 camelCase 见 devotion_key）。
///
/// ADR-389：历史别名归一到语义键（`FlyCut → "power"`、`Swarm → "combo"`），
/// 新帧不会再出现两套键；旧回放帧的 `fly_cut`/`swarm` 由消费端标签兼容。
pub fn devotion_str(d: DevotionType) -> &'static str {
    match d {
        DevotionType::Doze => "doze",
        DevotionType::FlyCut => "power",
        DevotionType::Cocoon => "cocoon",
        DevotionType::Bind => "bind",
        DevotionType::Swarm => "combo",
        DevotionType::Combo => "combo",
        DevotionType::Power => "power",
    }
}

/// BuffKey → 紧凑 snake_case 标识（供前端展示/排序，避免 Rust Debug 冗长输出）。
pub fn buff_key_str(k: &BuffKey) -> String {
    let typ = |t: &BuffType| match t {
        BuffType::Attack => "attack",
        BuffType::MagicAttack => "magic_attack",
        BuffType::Defense => "defense",
        BuffType::MagicDefense => "magic_defense",
        BuffType::Speed => "speed",
        BuffType::Power => "power",
        BuffType::Vampirism => "vampirism",
        BuffType::CostReduction => "cost_reduction",
        BuffType::CostIncrease => "cost_increase",
        BuffType::HitCount => "hit_count",
        BuffType::HitCountDouble => "hit_count_double",
    };
    let pty = |t: &PositiveBuffType| match t {
        PositiveBuffType::AttackUp => "attack_up",
        PositiveBuffType::MagicAttackUp => "magic_attack_up",
        PositiveBuffType::DefenseUp => "defense_up",
        PositiveBuffType::MagicDefenseUp => "magic_defense_up",
        PositiveBuffType::SpeedUp => "speed_up",
        PositiveBuffType::PowerUp => "power_up",
        PositiveBuffType::PowerUpPercent => "power_up_percent",
        PositiveBuffType::Vampirism => "vampirism",
        PositiveBuffType::CostDown => "cost_down",
        PositiveBuffType::HitCountUp => "hit_count_up",
        PositiveBuffType::HitCountDouble => "hit_count_double",
    };
    let nty = |t: &NegativeBuffType| match t {
        NegativeBuffType::AttackDown => "attack_down",
        NegativeBuffType::MagicAttackDown => "magic_attack_down",
        NegativeBuffType::DefenseDown => "defense_down",
        NegativeBuffType::MagicDefenseDown => "magic_defense_down",
        NegativeBuffType::SpeedDown => "speed_down",
        NegativeBuffType::PowerDown => "power_down",
        NegativeBuffType::CostUp => "cost_up",
        NegativeBuffType::HitCountDown => "hit_count_down",
        NegativeBuffType::Poison => "poison",
        NegativeBuffType::Burn => "burn",
        NegativeBuffType::Freeze => "freeze",
        NegativeBuffType::Parasite => "parasite",
        NegativeBuffType::Stun => "stun",
    };
    match k {
        BuffKey::Typed { buff_type, halved, source, from_trait } => {
            let mut s = format!("typed_{}", typ(buff_type));
            if *halved {
                s.push_str("_halved");
            }
            if *from_trait {
                s.push_str("_trait");
            }
            if let Some(src) = source {
                s.push_str(&format!("_src_{src}"));
            }
            s
        }
        BuffKey::Positive { positive_type, halved, per_stack_value, element_type, only_attack, source, from_trait } => {
            let mut s = format!("pos_{}", pty(positive_type));
            if *halved {
                s.push_str("_halved");
            }
            if *only_attack {
                s.push_str("_only_attack");
            }
            if *from_trait {
                s.push_str("_trait");
            }
            if let Some(e) = element_type {
                s.push_str(&format!("_{e}"));
            }
            if let Some(src) = source {
                s.push_str(&format!("_src_{src}"));
            }
            s.push_str(&format!("_v{per_stack_value}"));
            s
        }
        BuffKey::Negative { negative_type, per_stack_value, only_attack } => {
            let mut s = format!("neg_{}", nty(negative_type));
            if *only_attack {
                s.push_str("_only_attack");
            }
            s.push_str(&format!("_v{per_stack_value}"));
            s
        }
        BuffKey::Trait { effect_name, variant } => {
            let mut s = format!("trait_{effect_name}");
            if let Some(v) = variant {
                s.push_str(&format!("_{v}"));
            }
            s
        }
        BuffKey::Permanent { effect_name } => format!("permanent_{effect_name}"),
    }
}

/// 单一印记 → JSON（`{type, stacks}`；null 兜底由调用方处理）。
pub fn mark_to_json(mark: &TeamMark) -> serde_json::Value {
    serde_json::json!({
        "type": mark_type_str(mark.r#type),
        "stacks": mark.stacks,
    })
}

/// 状态效果 → 线缆 JSON（`{status_type, stacks}`，FFI / battle-server 契约）。
pub fn status_effect_to_json(se: &StatusEffect) -> serde_json::Value {
    serde_json::json!({
        "status_type": status_type_str(se.r#type),
        "stacks": se.stacks,
    })
}

/// BuffKey + BuffEntry → **展示文本**（能力等级 chip 的规范写法，对齐参考端
/// `positiveBuffLabel` / `negativeBuffLabel` 的口径，见 `debug_battle_labels.dart`）。
///
/// 与 [stat_buff_label_and_kind] 的区别：后者给的是**属性名**（"物攻"），
/// 该函数给的是**可直接展示的数值文本**，把「每层 ±10%」等换算完成，
/// 三端 UI 直接消费本字段即可，禁止各端自行换算（L1-016 / L1-018）。
///
/// 口径（参考端原文）：
/// - 物攻/魔攻/物防/魔防 → 实际百分比：`物攻+30%` / `物攻-30%`（每层 ±10%）
/// - 速度 → 实际固定值：`速度+50`（每层 ±10）
/// - 威力 → 实际固定值：`威力+20`
/// - 吸血 → 实际百分比：`吸血+50%`
/// - 连击 → 层数：`连击+3` / `连击翻倍1`
/// - 能耗 → 实际值：`能耗-3` / `能耗+3`
/// - 异常状态（中毒/灼烧/冻结/眩晕/寄生）→ `中毒3`（不带符号）
/// - 特性/常驻复合 key → `特性·X` / `常驻·X`（与原 label 同口径）
pub fn stat_buff_display_text(key: &BuffKey, entry: &BuffEntry) -> String {
    stat_buff_display_text_with_rules(key, entry, &crate::balance::BattleRules::UPSTREAM)
}

pub fn stat_buff_display_text_with_rules(key: &BuffKey, entry: &BuffEntry, rules: &crate::balance::BattleRules) -> String {
    use super::buff::*;
    // 百分比类（每层 ±10%）：attributes、吸血
    let pct = |name: &str, stacks: i32| format!("{name}{:+}%", rules.stat_percent(stacks));
    // 固定值类（每层 ±10）：速度、威力
    let flat = |name: &str, stacks: i32, unit: i32| {
        let mut delta = i64::from(stacks) * i64::from(unit);
        if matches!(key,
            BuffKey::Typed { buff_type: BuffType::Speed, halved: true, .. }
            | BuffKey::Positive { positive_type: PositiveBuffType::SpeedUp, halved: true, .. }
        ) {
            delta /= i64::from(rules.param_i32(856, 2));
        }
        format!("{name}{delta:+}")
    };
    match key {
        BuffKey::Typed { buff_type, .. } => match buff_type {
            BuffType::Attack => pct("物攻", entry.stacks),
            BuffType::MagicAttack => pct("魔攻", entry.stacks),
            BuffType::Defense => pct("物防", entry.stacks),
            BuffType::MagicDefense => pct("魔防", entry.stacks),
            BuffType::Speed => flat("速度", entry.stacks, rules.param_i32(846, 10)),
            BuffType::Power => flat("威力", entry.stacks, rules.param_i32(845, 10)),
            BuffType::Vampirism => format!("吸血{:+}%", (rules.param_f64(254, 0.10) * f64::from(entry.stacks) * 100.0).round()),
            BuffType::CostReduction => format!("能耗-{}", entry.stacks.abs()),
            BuffType::CostIncrease => format!("能耗+{}", entry.stacks.abs()),
            BuffType::HitCount => format!("连击{:+}", entry.stacks),
            BuffType::HitCountDouble => format!("连击翻倍{}", entry.stacks),
        },
        BuffKey::Positive { positive_type, .. } => match positive_type {
            PositiveBuffType::AttackUp => pct("物攻", entry.stacks),
            PositiveBuffType::MagicAttackUp => pct("魔攻", entry.stacks),
            PositiveBuffType::DefenseUp => pct("物防", entry.stacks),
            PositiveBuffType::MagicDefenseUp => pct("魔防", entry.stacks),
            PositiveBuffType::SpeedUp => flat("速度", entry.stacks, rules.param_i32(846, 10)),
            PositiveBuffType::PowerUp => flat("威力", entry.stacks, rules.param_i32(845, 10)),
            PositiveBuffType::PowerUpPercent => {
                format!("威力{:+}%", entry.stacks * 100)
            }
            PositiveBuffType::Vampirism => format!("吸血{:+}%", (rules.param_f64(254, 0.10) * f64::from(entry.stacks) * 100.0).round()),
            PositiveBuffType::CostDown => format!("能耗-{}", entry.stacks.abs()),
            PositiveBuffType::HitCountUp => format!("连击{:+}", entry.stacks),
            PositiveBuffType::HitCountDouble => format!("连击翻倍{}", entry.stacks),
        },
        BuffKey::Negative { negative_type, .. } => match negative_type {
            NegativeBuffType::AttackDown => pct("物攻", entry.stacks),
            NegativeBuffType::MagicAttackDown => pct("魔攻", entry.stacks),
            NegativeBuffType::DefenseDown => pct("物防", entry.stacks),
            NegativeBuffType::MagicDefenseDown => pct("魔防", entry.stacks),
            NegativeBuffType::SpeedDown => flat("速度", entry.stacks, rules.param_i32(846, 10)),
            NegativeBuffType::PowerDown => flat("威力", entry.stacks, rules.param_i32(845, 10)),
            NegativeBuffType::CostUp => format!("能耗+{}", entry.stacks.abs()),
            NegativeBuffType::HitCountDown => format!("连击{:+}", entry.stacks),
            NegativeBuffType::Poison => format!("中毒{}", entry.stacks.abs()),
            NegativeBuffType::Burn => format!("灼烧{}", entry.stacks.abs()),
            NegativeBuffType::Freeze => format!("冻结{}", entry.stacks.abs()),
            NegativeBuffType::Parasite => format!("寄生{}", entry.stacks.abs()),
            NegativeBuffType::Stun => format!("眩晕{}", entry.stacks.abs()),
        },
        BuffKey::Trait { effect_name, .. } => format!("特性·{effect_name}"),
        BuffKey::Permanent { effect_name } => format!("常驻·{effect_name}"),
    }
}

/// 特性增益（`trait_buffs`）→ 展示文本：把「层数」换算成该特性能给的实际数值。
///
/// 只覆盖「`trait_buffs` 层数 × 每层倍率」型特性（覆盖范围与
/// `TraitRegistry` 内实现 `get_conditional_stat_bonus` 的那批一致）；
/// 其余键（如 `hitCount` / 内部 `_` 前缀标记）返回 `None`，
/// 由 UI 回退为「名称+层数」原始写法。
///
/// 每层倍率**取自各特性自身常量**（单一真相源，禁止在本函数里另写一份数字）。
/// 参考端对应实现：`debug_battle_effects_summary.dart` 的 `TraitBuffsChip`
/// （专注力/全神贯注 `stacks × 20%`），新架构统一收敛到本函数。
pub fn trait_buff_display_text(name: &str, stacks: i32) -> Option<String> {
    trait_buff_display_text_with_rules(name, stacks, &crate::balance::BattleRules::UPSTREAM)
}

pub fn trait_buff_display_text_with_rules(name: &str, stacks: i32, rules: &crate::balance::BattleRules) -> Option<String> {
    use crate::abilities::traits::*;
    if stacks <= 0 {
        // 0 层/负层无展示语义（正常路径上层数归零即删条目）
        return None;
    }
    let n = stacks;
    let pct = |label: &str, per_stack: f64| {
        Some(format!("{label}+{}%", (n as f64 * per_stack * 100.0).round() as i32))
    };
    match name {
        // 2026-10-19（用户实机：赤子之心永久减能/萌化副作用不可见）：
        // trait_buffs 数值键 → 展示文本，供 InfoPanel / 状态栏直接消费。
        "costReduction" => Some(format!("全技能能耗-{n}")),
        "permanentCostReduction" => Some(format!("全技能永久能耗-{n}")),
        // 变形活画速度部分：协议 20630080（`buff_type=3` 普通增益），每层 +5 速度
        //（用户 2026-11-10 口径；ADR-339 D2）。
        "变形活画" => Some(format!("速度+{}", n.min(999) * rules.param_i32(850, 5))),
        "化茧" => Some(format!("化茧已触发 {}/{}", n.min(rules.param_i32(529, 2)), rules.param_i32(529, 2))),
        "专注力" => pct("物攻", rules.param_f64(237, ZhuanZhuLiTrait::BONUS_PER_STACK)),
        "全神贯注" => pct("物攻", rules.param_f64(200, QuanShenGuanZhuTrait::BONUS_PER_STACK)),
        "助燃" => pct("双攻", rules.param_f64(236, ZhuRanTrait::BONUS_PER_STACK)),
        "爆燃" => pct("双攻", rules.param_f64(126, BaoRanTrait::BONUS_PER_STACK)),
        "蓄电池" => pct("双攻", rules.param_f64(228, XuDianChiTrait::BONUS_PER_STACK)),
        "指挥家" => pct("双攻", rules.param_f64(235, ZhiHuiJiaTrait::BONUS_PER_STACK)),
        "超级电池" => pct("双攻", rules.param_f64(132, ChaoJiDianChiTrait::BONUS_PER_STACK)),
        "渗透" => pct("攻防", rules.param_f64(208, ShenTouTrait::BONUS_PER_STACK)),
        "恶魔的晚宴" => pct("双攻", rules.param_f64(145, EMoDeWanYanTrait::BONUS_PER_STACK)),
        "最好的伙伴" => pct("攻防速", rules.param_f64(240, ZuiHaoDeHuoBanTrait::BONUS_PER_STACK)),
        "鼓气" => pct("攻防", rules.param_f64(149, GuQiTrait::BONUS_PER_STACK)),
        "三鼓作气" => pct("攻防", rules.param_f64(205, SanGuZuoQiTrait::BONUS_PER_STACK)),
        "虫群鼓舞" => pct("攻防速", rules.param_f64(134, ChongQunGuWuTrait::BONUS_PER_STACK)),
        "先知" => pct("双攻", rules.param_f64(227, XianZhiTrait::BONUS_PER_STACK)),
        "图书守卫者" => pct("双攻", rules.param_f64(222, TuShuShouWeiZheTrait::BONUS_PER_STACK)),
        _ => None,
    }
}

/// BuffKey + BuffEntry → 中文标签 + 协议极性（battle-server wire.rs 与 FFI 共用，单一真相源）。
pub fn stat_buff_label_and_kind(key: &BuffKey, entry: &BuffEntry) -> Option<(String, StatBuffKind)> {
    use super::buff::*;

    let label = match key {
        BuffKey::Typed { buff_type, .. } => match buff_type {
            BuffType::Attack => "物攻",
            BuffType::MagicAttack => "魔攻",
            BuffType::Defense => "物防",
            BuffType::MagicDefense => "魔防",
            BuffType::Speed => "速度",
            BuffType::Power => "威力",
            BuffType::Vampirism => "吸血",
            BuffType::CostReduction => "能耗降低",
            BuffType::CostIncrease => "能耗增加",
            BuffType::HitCount => "命中次数",
            BuffType::HitCountDouble => "命中翻倍",
        },
        BuffKey::Positive { positive_type, .. } => match positive_type {
            PositiveBuffType::AttackUp => "攻击上升",
            PositiveBuffType::MagicAttackUp => "魔攻上升",
            PositiveBuffType::DefenseUp => "防御上升",
            PositiveBuffType::MagicDefenseUp => "魔防上升",
            PositiveBuffType::SpeedUp => "速度上升",
            PositiveBuffType::PowerUp => "威力上升",
            PositiveBuffType::PowerUpPercent => "威力百分比上升",
            PositiveBuffType::Vampirism => "吸血",
            PositiveBuffType::CostDown => "能耗降低",
            PositiveBuffType::HitCountUp => "命中次数上升",
            PositiveBuffType::HitCountDouble => "命中翻倍",
        },
        BuffKey::Negative { negative_type, .. } => match negative_type {
            NegativeBuffType::AttackDown => "攻击下降",
            NegativeBuffType::MagicAttackDown => "魔攻下降",
            NegativeBuffType::DefenseDown => "防御下降",
            NegativeBuffType::MagicDefenseDown => "魔防下降",
            NegativeBuffType::SpeedDown => "速度下降",
            NegativeBuffType::PowerDown => "威力下降",
            NegativeBuffType::CostUp => "能耗增加",
            NegativeBuffType::HitCountDown => "命中次数下降",
            NegativeBuffType::Poison => "中毒",
            NegativeBuffType::Burn => "灼烧",
            NegativeBuffType::Freeze => "冻结",
            NegativeBuffType::Parasite => "寄生",
            NegativeBuffType::Stun => "眩晕",
        },
        BuffKey::Trait { effect_name, .. } => {
            return Some((
                format!("特性·{}", effect_name),
                StatBuffKind::Buff,
            ));
        }
        BuffKey::Permanent { effect_name } => {
            return Some((
                format!("常驻·{}", effect_name),
                StatBuffKind::Other,
            ));
        }
    };

    let kind = match entry.polarity {
        BuffPolarity::Positive => StatBuffKind::Buff,
        BuffPolarity::Negative => StatBuffKind::Debuff,
        BuffPolarity::Permanent | BuffPolarity::Neutral => StatBuffKind::Other,
    };

    Some((label.into(), kind))
}

/// BuffKey + BuffEntry → 线缆 JSON（`{label, stacks, kind, permanent, positive}`，
/// FFI 本地对战契约；Android 效果总览 DebugBattleEffectsSummary 按此区分
/// 永久（加「（永久）」后缀）与正负极性，对齐 Flutter effects_summary）。
pub fn stat_buff_to_json(key: &BuffKey, entry: &BuffEntry) -> Option<serde_json::Value> {
    stat_buff_to_json_with_rules(key, entry, &crate::balance::BattleRules::UPSTREAM)
}

pub fn stat_buff_to_json_with_rules(key: &BuffKey, entry: &BuffEntry, rules: &crate::balance::BattleRules) -> Option<serde_json::Value> {
    stat_buff_label_and_kind(key, entry).map(|(label, kind)| {
        // 永久性：来源表 permanent_buffs/permanent_debuffs 的条目 polarity=Permanent，
        // 或 key 本身就是常驻效果（BuffKey::Permanent）。
        let permanent = matches!(entry.polarity, BuffPolarity::Permanent)
            || matches!(key, BuffKey::Permanent { .. });
        // 正负极性按 key 类型推断（与 Flutter PositiveBuffKey/NegativeBuffKey 一致）：
        // Negative → 负；其余（Positive/Typed/Trait/Permanent）视为正/中性，
        // 效果总览按 positive 着色（buff 绿 / debuff 红）。
        let positive = !matches!(key, BuffKey::Negative { .. });
        serde_json::json!({
            "label": label,
            "display": stat_buff_display_text_with_rules(key, entry, rules),
            "stacks": entry.stacks,
            "kind": match kind {
                StatBuffKind::Buff => "buff",
                StatBuffKind::Debuff => "debuff",
                StatBuffKind::Other => "other",
            },
            "permanent": permanent,
            "positive": positive,
        })
    })
}
