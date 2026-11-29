/// 元素属性枚举。
///
/// 完整 18 系枚举，用于伤害计算中描述攻防双方的属性。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ElementType {
    Normal,
    Grass,
    Fire,
    Water,
    Light,
    Ground,
    Ice,
    Dragon,
    Electric,
    Poison,
    Bug,
    Fighting,
    Flying,
    Cute,
    Ghost,
    Dark,
    Machine,
    Phantom,
}

impl ElementType {
    /// 属性英文名解析（如 "bug"、"fire";大小写不敏感,非法名返回 None）。
    ///
    /// 供克制查询等场景统一解析（对齐 Flutter `_tryParseElementType` 语义）,
    /// 各处禁止再写私有解析副本（L2-011）。
    pub fn from_name(name: &str) -> Option<Self> {
        let n = name.trim().to_ascii_lowercase();
        Some(match n.as_str() {
            "normal" => ElementType::Normal,
            "grass" => ElementType::Grass,
            "fire" => ElementType::Fire,
            "water" => ElementType::Water,
            "light" => ElementType::Light,
            "ground" => ElementType::Ground,
            "ice" => ElementType::Ice,
            "dragon" => ElementType::Dragon,
            "electric" => ElementType::Electric,
            "poison" => ElementType::Poison,
            "bug" => ElementType::Bug,
            "fighting" => ElementType::Fighting,
            "flying" => ElementType::Flying,
            "cute" => ElementType::Cute,
            "ghost" => ElementType::Ghost,
            "dark" => ElementType::Dark,
            "machine" => ElementType::Machine,
            "phantom" => ElementType::Phantom,
            _ => return None,
        })
    }

    /// 全量 18 属性（固定序；属性维防守面遍历与超效覆盖统计用，ADR-111）。
    pub const ALL: [ElementType; 18] = [
        ElementType::Normal,
        ElementType::Grass,
        ElementType::Fire,
        ElementType::Water,
        ElementType::Light,
        ElementType::Ground,
        ElementType::Ice,
        ElementType::Dragon,
        ElementType::Electric,
        ElementType::Poison,
        ElementType::Bug,
        ElementType::Fighting,
        ElementType::Flying,
        ElementType::Cute,
        ElementType::Ghost,
        ElementType::Dark,
        ElementType::Machine,
        ElementType::Phantom,
    ];

    /// 中文显示名（单字简称，用于 UI 展示）。
    pub fn label(&self) -> &'static str {
        match self {
            ElementType::Normal => "普通",
            ElementType::Grass => "草",
            ElementType::Fire => "火",
            ElementType::Water => "水",
            ElementType::Light => "光",
            ElementType::Ground => "地",
            ElementType::Ice => "冰",
            ElementType::Dragon => "龙",
            ElementType::Electric => "电",
            ElementType::Poison => "毒",
            ElementType::Bug => "虫",
            ElementType::Fighting => "武",
            ElementType::Flying => "翼",
            ElementType::Cute => "萌",
            ElementType::Ghost => "幽",
            ElementType::Dark => "恶",
            ElementType::Machine => "机械",
            ElementType::Phantom => "幻",
        }
    }

    /// 将属性英文名（如 "bug"、"fire"）转换为中文带"系"后缀的全称。
    ///
    /// 未知属性返回原值（兜底，便于排查数据问题）。
    pub fn label_for_name(name: &str) -> String {
        match name {
            "normal" => "普通系".to_string(),
            "grass" => "草系".to_string(),
            "fire" => "火系".to_string(),
            "water" => "水系".to_string(),
            "light" => "光系".to_string(),
            "ground" => "地系".to_string(),
            "ice" => "冰系".to_string(),
            "dragon" => "龙系".to_string(),
            "electric" => "电系".to_string(),
            "poison" => "毒系".to_string(),
            "bug" => "虫系".to_string(),
            "fighting" => "武系".to_string(),
            "flying" => "翼系".to_string(),
            "cute" => "萌系".to_string(),
            "ghost" => "幽系".to_string(),
            "dark" => "恶系".to_string(),
            "machine" => "机械系".to_string(),
            "phantom" => "幻系".to_string(),
            _ => name.to_string(),
        }
    }

    /// 属性规范英文名（小写，如 "fire"）——[`Self::from_name`] 的逆映射。
    ///
    /// 与 type_chart.json / 各端属性键同口径；ADR-131 属性组合键（字典序 + `+`
    /// 连接）等需要稳定字符串标识的场景一律取此处，禁止另造名字面量（L2-011）。
    pub fn name(&self) -> &'static str {
        match self {
            ElementType::Normal => "normal",
            ElementType::Grass => "grass",
            ElementType::Fire => "fire",
            ElementType::Water => "water",
            ElementType::Light => "light",
            ElementType::Ground => "ground",
            ElementType::Ice => "ice",
            ElementType::Dragon => "dragon",
            ElementType::Electric => "electric",
            ElementType::Poison => "poison",
            ElementType::Bug => "bug",
            ElementType::Fighting => "fighting",
            ElementType::Flying => "flying",
            ElementType::Cute => "cute",
            ElementType::Ghost => "ghost",
            ElementType::Dark => "dark",
            ElementType::Machine => "machine",
            ElementType::Phantom => "phantom",
        }
    }

    /// 所有枚举值的迭代器（替代 Dart 的 `.values`）。
    pub fn all() -> &'static [ElementType] {
        use ElementType::*;
        &[
            Normal, Grass, Fire, Water, Light, Ground, Ice, Dragon, Electric, Poison, Bug,
            Fighting, Flying, Cute, Ghost, Dark, Machine, Phantom,
        ]
    }
}