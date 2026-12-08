/// 选择技能的分支（明/暗）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum SkillChoice {
    /// 明分支（技能原本效果）。
    Light,
    /// 暗分支（技能原本效果 + 特性附加效果）。
    Dark,
}

impl SkillChoice {
    /// 从字符串解析（'dark' → Dark，其余默认 Light）。
    pub fn parse(value: &str) -> Self {
        match value.trim().to_lowercase().as_str() {
            "dark" => SkillChoice::Dark,
            _ => SkillChoice::Light,
        }
    }
}

impl std::fmt::Display for SkillChoice {
    /// 序列化为字符串（'light' / 'dark'），与 [`SkillChoice::parse`] 互逆。
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SkillChoice::Light => write!(f, "light"),
            SkillChoice::Dark => write!(f, "dark"),
        }
    }
}