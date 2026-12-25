/// 巧变范围（阶段3.16-23 引入；2026-09-21 补全匹配语义与数据链路）。
///
/// 对应 Dart 端的 [QiaoBianScope]，定义巧变技能变形时的筛选范围。
///
/// 巧变机制（官方术语 desc_id=3011）：
/// 使用后变为指定范围内的**随机技能**，且该技能**能耗-1**；使用变形技能后
/// 变回原技能。数据侧由 `tools/backfill_skill_mechanic_flags.py` 从描述文本解析
/// 写入 `skills.qiao_bian_scope`（JSON），经快照 DTO / FFI / 在线协议送达引擎。
///
/// 范围形态（11 个巧变技能实例）：
/// - 系别+类别：「恶系攻击技能」→ type=dark, category=attack
/// - 纯类别  ：「魔攻技能」    → category=magical
/// - 纯系别  ：「机械系技能」  → type=machine
/// - 特殊    ：「吸血相关技能」/「冻结相关技能」→ special=vampire / freeze
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct QiaoBianScope {
    /// 按系别筛选（英文枚举名，如 "fire"；None = 不限制）。
    #[serde(default)]
    pub r#type: Option<String>,
    /// 按类别筛选（None = 不限制）：
    /// - `"attack"` = 攻击技能统称（物攻 + 魔攻，**非** SkillCategory 的具体值）
    /// - `"physical"` / `"magical"` / `"defense"` / `"status"`
    #[serde(default)]
    pub category: Option<String>,
    /// 特殊筛选（None = 无）：
    /// - `"vampire"` = 吸血相关技能（描述含「吸血」的预定义列表）
    /// - `"freeze"`  = 冻结相关技能（描述含「冻结」的预定义列表）
    /// - `"sameType"` = 与原技能同系别（**需原技能信息**，`matches` 恒真，
    ///   由调用方按 `candidate.type == original.type` 二次筛选）
    #[serde(default)]
    pub special: Option<String>,
}

/// 吸血相关技能（官方规则的预定义集合；原规则 = 描述含「吸血」）。
///
/// 与参考端 `qiao_bian_scope.dart::_vampireSkills` 对齐，并按 2026-09-21
/// dev 库实测更新：参考端清单为 2026-07 快照（缺「困兽」「杂耍」）。
/// 派生口径与 `tools/backfill_skill_mechanic_flags.py` 的「吸血」判定同源。
const VAMPIRE_SKILLS: &[&str] = &[
    "困兽", "撕裂", "暗突袭", "杂耍", "汲取", "等价交换", "虫茧", "蝙蝠", "贪婪", "龙之利爪",
];

/// 冻结相关技能（原规则 = 描述含「冻结」）。
///
/// 与参考端 `_freezeSkills` 对齐并按 2026-09-21 dev 库实测更新：
/// 补「冷凝」「打喷嚏」，移除库内已无「冻结」字样的「冰封」。
const FREEZE_SKILLS: &[&str] = &[
    "冰墙", "冰点", "冷凝", "寒潮", "打喷嚏", "暴风雪", "极寒领域", "滚雪球", "碎冰冰", "霜天",
    "霜降", "严霜", "冷冻",
];

impl QiaoBianScope {
    /// 判断候选技能是否符合本范围（对齐 Dart `QiaoBianScope.matches`）。
    ///
    /// 注意：`special == "sameType"` 在此**恒返回 true**（该筛选需要原技能系别，
    /// 由调用方在候选筛选时附加 `candidate.type == original.type`）。
    pub fn matches(&self, skill: &crate::models::battle_skill_spec::BattleSkillSpec) -> bool {
        if let Some(t) = &self.r#type {
            if &skill.r#type != t {
                return false;
            }
        }
        if let Some(cat) = &self.category {
            let ok = match cat.as_str() {
                // 攻击技能 = 物攻 + 魔攻（非防御、非状态）
                "attack" => !skill.is_defense() && !skill.is_status(),
                "physical" => {
                    skill.category == "physical" && !skill.is_defense() && !skill.is_status()
                }
                "magical" => skill.category == "magical" && !skill.is_defense() && !skill.is_status(),
                "defense" => skill.is_defense(),
                "status" => skill.is_status(),
                // 未知类别值（数据异常）：不通过（宁缺毋滥，L1-019 不静默放行）
                _ => false,
            };
            if !ok {
                return false;
            }
        }
        if let Some(sp) = &self.special {
            let ok = match sp.as_str() {
                "vampire" => VAMPIRE_SKILLS.contains(&skill.name.as_str()),
                "bugSong" => skill.name == "虫鸣",
                "freeze" => FREEZE_SKILLS.contains(&skill.name.as_str()),
                "sameType" => true,
                _ => false,
            };
            if !ok {
                return false;
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_skill_spec::BattleSkillSpec;

    fn skill(name: &str, type_: &str, category: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            r#type: type_.to_string(),
            category: category.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn type_and_category_combined() {
        let scope = QiaoBianScope {
            r#type: Some("dark".to_string()),
            category: Some("attack".to_string()),
            special: None,
        };
        assert!(scope.matches(&skill("恶系物攻", "dark", "physical")));
        assert!(scope.matches(&skill("恶系魔攻", "dark", "magical")));
        assert!(!scope.matches(&skill("火系物攻", "fire", "physical")), "系别不符");
        assert!(!scope.matches(&skill("恶系状态", "dark", "status")), "类别不符");
    }

    #[test]
    fn attack_category_excludes_defense_and_status() {
        let scope = QiaoBianScope {
            r#type: None,
            category: Some("attack".to_string()),
            special: None,
        };
        assert!(scope.matches(&skill("物攻", "normal", "physical")));
        assert!(scope.matches(&skill("魔攻", "normal", "magical")));
        assert!(!scope.matches(&skill("防御", "normal", "defense")));
        assert!(!scope.matches(&skill("状态", "normal", "status")));
    }

    #[test]
    fn special_sets_match_by_name() {
        let vampire = QiaoBianScope {
            r#type: None,
            category: None,
            special: Some("vampire".to_string()),
        };
        assert!(vampire.matches(&skill("龙之利爪", "dragon", "physical")));
        assert!(vampire.matches(&skill("困兽", "normal", "physical")));
        assert!(!vampire.matches(&skill("撞击", "normal", "physical")));

        let freeze = QiaoBianScope {
            r#type: None,
            category: None,
            special: Some("freeze".to_string()),
        };
        assert!(freeze.matches(&skill("寒潮", "ice", "magical")));
        assert!(!freeze.matches(&skill("火焰箭", "fire", "magical")));

        let same_type = QiaoBianScope {
            r#type: None,
            category: None,
            special: Some("sameType".to_string()),
        };
        assert!(same_type.matches(&skill("任意", "fire", "physical")), "sameType 由调用方二次筛选");
    }

    #[test]
    fn unknown_values_reject() {
        let scope = QiaoBianScope {
            r#type: None,
            category: Some("martial".to_string()),
            special: None,
        };
        assert!(!scope.matches(&skill("任意", "normal", "physical")), "未知类别值不放行");
    }

    #[test]
    fn empty_scope_matches_everything() {
        let scope = QiaoBianScope::default();
        assert!(scope.matches(&skill("任意", "normal", "status")));
    }
}
