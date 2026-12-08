/// 咕噜球类型枚举。
///
/// 对应"契约的形状"特性中使用的各种咕噜球类型。
/// 取值与 Flutter `BallType` 对齐（14 种 + None）：
/// - 普通球/高级球/国王球：攻防速 +5%/+10%/+15%（特性增益通道）
/// - 其他球：标准增益 / 对手 debuff / 状态 / 印记 / 能量 / 回血
/// - 棱镜球：从其他 13 种球效果中随机选一种，所有数值减半
///
/// 触发时机：onSwitchIn（全部入场时机：主动/阵亡/首回合初始）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum BallType {
    /// 未指定咕噜球（默认值，无效果）。
    None,
    /// 普通球：攻防速 +5%。
    Normal,
    /// 高级球：攻防速 +10%。
    Advanced,
    /// 国王球：攻防速 +15%。
    King,
    /// 美妙球：降低对手 30% 双攻，自身技能威力提升 20 点。
    Beautiful,
    /// 调温球：对手获得 4 层灼烧 + 1 层冻结。
    Thermo,
    /// 光合球：入场恢复 10% 生命 + 增加 40% 魔攻。
    Photo,
    /// 网兜球：能耗 -1，连击数 +1。
    Net,
    /// 绝缘球：入场提升 50 点速度，对手获得 1 层中毒。
    Insulated,
    /// 淘沙球：对手速度 -40，物防降低 40%，连击数 -2。
    SandWashing,
    /// 变幻球：增加自身 30% 双防，对手获得 1 层星陨。
    Transform,
    /// 暗星球：获得 30% 吸血，扣除对面 1 点能量。
    DarkStar,
    /// 好战球：降低对手 40% 魔防，增加自身 40% 物攻。
    Bellicose,
    /// 捕光球/织梦棱镜球：无效果。
    LightCatching,
    /// 棱镜球：从其他 13 种球效果中随机选一种，所有数值减半。
    Prism,
}

impl BallType {
    /// 是否为有效果的咕噜球（非 None 且非 LightCatching）。
    ///
    /// 用于棱镜球随机选球时排除 None 和 LightCatching。
    pub fn has_effect(self) -> bool {
        !matches!(self, BallType::None | BallType::LightCatching)
    }

    /// 中文名称（日志与调试用）。
    pub fn label(self) -> &'static str {
        match self {
            BallType::None => "未指定",
            BallType::Normal => "普通球",
            BallType::Advanced => "高级球",
            BallType::King => "国王球",
            BallType::Beautiful => "美妙球",
            BallType::Thermo => "调温球",
            BallType::Photo => "光合球",
            BallType::Net => "网兜球",
            BallType::Insulated => "绝缘球",
            BallType::SandWashing => "淘沙球",
            BallType::Transform => "变幻球",
            BallType::DarkStar => "暗星球",
            BallType::Bellicose => "好战球",
            BallType::LightCatching => "捕光球",
            BallType::Prism => "棱镜球",
        }
    }
}

impl Default for BallType {
    fn default() -> Self {
        BallType::None
    }
}

impl BallType {
    /// 引擎键（与 `From<&str>` 同一词表；快照导出 / 预览入参用，2026-12-01 ADR-442）。
    pub fn key(self) -> &'static str {
        match self {
            BallType::None => "none",
            BallType::Normal => "normal",
            BallType::Advanced => "advanced",
            BallType::King => "king",
            BallType::Beautiful => "beautiful",
            BallType::Thermo => "thermo",
            BallType::Photo => "photo",
            BallType::Net => "net",
            BallType::Insulated => "insulated",
            BallType::SandWashing => "sandWashing",
            BallType::Transform => "transform",
            BallType::DarkStar => "darkStar",
            BallType::Bellicose => "bellicose",
            BallType::LightCatching => "lightCatching",
            BallType::Prism => "prism",
        }
    }
}

impl From<&str> for BallType {
    /// 从字符串解析（前端/FFI 快照传入，取值与 Flutter `BallType.parse` 等价）：
    /// - null/空 → None
    /// - 非法值 → None（兜底，防止脏数据导致崩溃）
    fn from(value: &str) -> Self {
        // 2026-12-03：Android 旧实现落库 `BallType.name`（PascalCase，如 Insulated），
        // Web/Rust 词表为小写 camelCase ⇒ 旧数据被解析成 None（速度 +50 丢失）。
        // 读边界大小写不敏感，兼容两代写入；canonical 写仍走 key() 小写。
        match value.trim().to_ascii_lowercase().as_str() {
            "normal" => BallType::Normal,
            "advanced" => BallType::Advanced,
            "king" => BallType::King,
            "beautiful" => BallType::Beautiful,
            "thermo" => BallType::Thermo,
            "photo" => BallType::Photo,
            "net" => BallType::Net,
            "insulated" => BallType::Insulated,
            "sandwashing" => BallType::SandWashing,
            "transform" => BallType::Transform,
            "darkstar" => BallType::DarkStar,
            "bellicose" => BallType::Bellicose,
            "lightcatching" => BallType::LightCatching,
            "prism" => BallType::Prism,
            _ => BallType::None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::BallType;

    /// 2026-12-03：Android 旧数据 PascalCase 必须仍能解析（否则旧队速度 +50 永久丢失）。
    #[test]
    fn parses_canonical_and_legacy_pascal_case() {
        assert_eq!(BallType::from("insulated"), BallType::Insulated);
        assert_eq!(BallType::from("Insulated"), BallType::Insulated);
        assert_eq!(BallType::from("sandWashing"), BallType::SandWashing);
        assert_eq!(BallType::from("SandWashing"), BallType::SandWashing);
        assert_eq!(BallType::from("darkStar"), BallType::DarkStar);
        assert_eq!(BallType::from("LightCatching"), BallType::LightCatching);
        assert_eq!(BallType::from("none"), BallType::None);
        assert_eq!(BallType::from(""), BallType::None);
        assert_eq!(BallType::from("garbage"), BallType::None);
    }
}
