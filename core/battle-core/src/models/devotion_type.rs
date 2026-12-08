/// 奉献类型枚举（ADR-389：5 类语义真源 + 旧类型别名）。
///
/// 游戏内只有 5 类奉献（官方 SKILL_CONF 文本）：
/// 能耗（假寐）/ 威力（飞断、振翅暗）/ 吸血（虫茧）/ 中毒（捆缚）/ 连击（虫群过境、振翅明）。
///
/// `FlyCut` / `Swarm` 是 S4 时代按技能名命名的旧类型，语义分别等价于
/// `Power`（威力+20/层）与 `Combo`（连击+1/层）。为避免旧回放/旧在线消息失配，
/// 枚举保留这两个变体，但：
/// - **新授予一律写 `Power` / `Combo`**（[`DevotionType::canonical`] 归一化）；
/// - **读取按 `BattleSide::devotion_stacks` 合并别名**（旧状态仍能正确结算）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum DevotionType {
    /// 能耗减免（假寐）。
    Doze,
    /// 飞断——**历史别名**，等价 [`DevotionType::Power`]（威力+20/层）。
    FlyCut,
    /// 吸血（虫茧）。
    Cocoon,
    /// 中毒（捆缚）。
    Bind,
    /// 虫群——**历史别名**，等价 [`DevotionType::Combo`]（连击+1/层）。
    Swarm,
    /// 连击奉献（受奉献影响技能连击+1/层）。
    Combo,
    /// 威力奉献（受奉献影响技能威力+20/层）。
    Power,
}

impl DevotionType {
    /// 规范 5 类（顺序 = 状态编码器维度顺序，禁止重排）。
    pub const CANONICAL: [DevotionType; 5] = [
        DevotionType::Doze,
        DevotionType::Power,
        DevotionType::Cocoon,
        DevotionType::Bind,
        DevotionType::Combo,
    ];

    /// 所有奉献类型（规范 5 类；随机奉献只从这里抽取）。
    pub fn all() -> &'static [DevotionType] {
        &Self::CANONICAL
    }

    /// 统一到语义类型：`FlyCut → Power`、`Swarm → Combo`，其余原样。
    pub fn canonical(self) -> Self {
        match self {
            DevotionType::FlyCut => DevotionType::Power,
            DevotionType::Swarm => DevotionType::Combo,
            other => other,
        }
    }

    /// 是否历史别名（仅为兼容旧数据保留，禁止用于新授予）。
    pub fn is_legacy_alias(self) -> bool {
        matches!(self, DevotionType::FlyCut | DevotionType::Swarm)
    }

    /// 语义类型对应的历史别名（读取时合并；无别名返回 `None`）。
    pub fn legacy_alias(self) -> Option<Self> {
        match self {
            DevotionType::Power => Some(DevotionType::FlyCut),
            DevotionType::Combo => Some(DevotionType::Swarm),
            _ => None,
        }
    }

    /// 协议奉献键 → 引擎语义类型（ADR-390：`0x1324 buff_change` 的五类键）。
    ///
    /// 协议键 = `protocol_wire::devotion_buff::DevotionBuffKind::as_str()`：
    /// `power` / `combo` / `poison` / `energy` / `lifesteal`。
    /// 未知键返回 `None`（L1-019 不猜）。
    pub fn from_protocol_key(key: &str) -> Option<Self> {
        match key {
            "power" => Some(DevotionType::Power),
            "combo" => Some(DevotionType::Combo),
            "poison" => Some(DevotionType::Bind),
            "energy" => Some(DevotionType::Doze),
            "lifesteal" => Some(DevotionType::Cocoon),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::DevotionType;

    #[test]
    fn all_is_five_canonical_types() {
        assert_eq!(DevotionType::all().len(), 5);
        assert_eq!(DevotionType::all(), &DevotionType::CANONICAL);
        assert!(DevotionType::all().iter().all(|t| !t.is_legacy_alias()));
    }

    #[test]
    fn legacy_aliases_normalize() {
        assert_eq!(DevotionType::FlyCut.canonical(), DevotionType::Power);
        assert_eq!(DevotionType::Swarm.canonical(), DevotionType::Combo);
        assert_eq!(DevotionType::Doze.canonical(), DevotionType::Doze);
        assert_eq!(DevotionType::Cocoon.canonical(), DevotionType::Cocoon);
        assert_eq!(DevotionType::Bind.canonical(), DevotionType::Bind);
    }

    #[test]
    fn legacy_alias_lookup_is_inverse_of_canonical() {
        for t in DevotionType::all() {
            if let Some(alias) = t.legacy_alias() {
                assert_eq!(alias.canonical(), *t);
                assert!(alias.is_legacy_alias());
            }
        }
    }

    #[test]
    fn protocol_keys_map_to_semantic_types() {
        assert_eq!(
            DevotionType::from_protocol_key("power"),
            Some(DevotionType::Power)
        );
        assert_eq!(
            DevotionType::from_protocol_key("combo"),
            Some(DevotionType::Combo)
        );
        assert_eq!(
            DevotionType::from_protocol_key("poison"),
            Some(DevotionType::Bind)
        );
        assert_eq!(
            DevotionType::from_protocol_key("energy"),
            Some(DevotionType::Doze)
        );
        assert_eq!(
            DevotionType::from_protocol_key("lifesteal"),
            Some(DevotionType::Cocoon)
        );
        assert_eq!(DevotionType::from_protocol_key("unknown"), None);
    }
}
