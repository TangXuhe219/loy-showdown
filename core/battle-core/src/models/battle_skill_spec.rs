use super::qiao_bian_scope::QiaoBianScope;

/// 技能规格（运行时使用）。
///
/// 对应 Dart 端的 [BattleSkillSpec]，描述一个技能在战斗中的完整属性。
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct BattleSkillSpec {
    /// 技能唯一 ID。
    pub id: String,
    /// 技能名称。
    pub name: String,
    /// 技能威力（0 表示无威力）。
    pub power: i32,
    /// 技能属性（如 "fire"、"water"）。
    pub r#type: String,
    /// 技能分类（physical / magical / defense / status）。
    pub category: String,
    /// 先手值。
    pub priority: i32,
    /// 能量消耗。
    pub energy_cost: i32,
    /// 最大连击数（None = 非连击技能）。
    pub max_hits: Option<i32>,
    /// 是否有附加效果。
    pub has_additional_effects: bool,
    /// 传动值。
    pub transmission: i32,
    /// S5 passive follows current neighbours. Old snapshots keep the activation-only rule.
    #[serde(default)]
    pub dynamic_neighbors: bool,
    #[serde(default)]
    pub legendary_exclusive: bool,
    /// 是否有迸发效果。
    pub has_burst: bool,
    /// 应对变体行是否已在官方表 power 中预乘应对威力（`应对！虫击` 180=90×2 等）。
    ///
    /// 由回放边界 `correct_replay_skill_specs` 按 counterPairs 基础行比较设置；
    /// 消费点：`skill_phase_resolver` 应对成功分支跳过百分比/固定威力再加成，
    /// 但仍执行无视抵抗/打断/连击等非威力语义（防双计）。
    #[serde(default)]
    pub counter_power_preapplied: bool,
    /// 应对类型。
    pub counter_type: String,
    /// 是否为连击技能。
    pub is_combo: bool,
    /// 是否为打断技能。
    pub is_interrupt: bool,
    /// 是否为蓄力技能。
    pub is_charge_skill: bool,
    /// 是否为迅捷技能。
    pub is_swift: bool,
    /// 是否为通用技能。
    pub is_common: bool,
    /// 巧变范围。
    pub qiao_bian_scope: Option<QiaoBianScope>,
    /// 技能自带冷却（面板回合数，0 = 无自带冷却）。
    ///
    /// 语义口径（2026-09-25 与用户裁定一致）：技能在 a 回合使用后，a+1 ~ a+N 回合
    /// 不可用（a+N+1 恢复），与 `add_skill_cooldown` 的施加标记 + 回合末递减同源。
    ///
    /// 数据出处：官方技能表 `SKILL_CONF.cd_round` 存在该字段但**大体未填**
    /// （入梦官方记录 = [0,0]，官方文本却写「冷却2回合」），故种子库改用自建列
    /// `skills.self_cooldown` 承载**面板文本口径**数字，由技能描述文本/游戏内面板取证。
    /// 注意官方 `cd_round` 与文本差 1（愿力冲击族：字段 4 ↔ 文本「冷却3回合」），
    /// 未来若批量导入官方字段须 `cd_round - 1` 换算，见《数据债台账》DBT-ENGINE-012。
    pub self_cooldown: i32,
}

impl BattleSkillSpec {
    /// Source ownership never grants permission to copy a legendary exclusive.
    #[inline]
    pub fn is_morph_target(&self) -> bool {
        // Older snapshots omit the flag. Ownership does not change eligibility.
        !self.is_common && !self.is_legendary_exclusive()
    }

    pub(crate) fn is_legendary_exclusive(&self) -> bool {
        self.legendary_exclusive || matches!(
            self.name.as_str(),
            "过山车" | "疾风连袭" | "恶念交换" | "疾风涡轮" | "做好事"
                | "吃独食" | "月蚀" | "荒芜之噬" | "圣龙狂斩"
        )
    }

    /// 是否为攻击技能。
    pub fn is_attack(&self) -> bool {
        self.category == "physical" || self.category == "magical"
    }

    /// 是否为防御技能。
    pub fn is_defense(&self) -> bool {
        self.category == "defense"
    }

    /// 是否为状态技能。
    pub fn is_status(&self) -> bool {
        self.category == "status"
    }

    /// 应对变体技能名的前缀（协议施放观测里的写法，如「应对！毒囊」）。
    ///
    /// 应对变体与基础技是**同一技能的两种形态**（同一 `game_skill_id`、同一效果；
    /// 协议侧变体 id = 基础 id + 1，见 CORR-BATTLE-015 / ADR-369）。
    /// 携带表里只有基础名，观测来的却常是变体名 ⇒ 按名匹配必须先归一。
    /// 单点常量：wasm / ffi 的信念观测、TS 敌方面锚定都用同一字面，禁各处另写。
    pub const COUNTER_SKILL_PREFIX: &'static str = "应对！";

    /// 该名字是否为**应对变体**（协议施放观测里带「应对！」前缀）。
    ///
    /// 前缀 = 协议层的游戏原名写法（`skill_id_alias.json` `_policy` ④：显示按游戏原名
    /// 含「应对！X」，归属按 `counterPairs` 归一到基础技能）。变体 id = 基础 id + 1
    /// 是**应对触发通道** ⇒ 「这次施放按应对成功结算」的协议事实，不是推断。
    /// 消费方：wasm / ffi 信念正向模型的应对分支判据（观测自带的事实，优先于瞬时相位）。
    pub fn is_counter_variant_name(name: &str) -> bool {
        name.trim_start().starts_with(Self::COUNTER_SKILL_PREFIX)
    }

    /// 协议观测名归一后的引擎技能名（非变体原样返回）。
    ///
    /// 剥两类**纯展示**修饰（引擎技能面里都没有）：
    /// - 「应对！」前缀 —— 应对触发通道（变体 id = 基础 id + 1）；
    /// - 「（X系）」后缀 —— 愿力冲击变体族的系别标注（77000xx，id 即系别；如
    ///   `愿力冲击（武系）` / `应对！愿力冲击（武系）`）。
    ///
    /// 只剥**首尾**的规范修饰，中间同名片段不动。引擎级单点：wasm / ffi 信念观测、
    /// Android `BeliefObservationFeeder`（直送协议行原始名）都经此归一——后缀此前只在
    /// TS 入口侧剥，FFI 路径的愿力观测会漏（L2-010 同类缺陷三端核查）。
    /// TS `protocolSkillNameToEngine` 为同口径镜像（供本地预览按名查找），向量须一致。
    ///
    /// ```
    /// use battle_core::BattleSkillSpec;
    /// assert_eq!(BattleSkillSpec::base_skill_name("应对！毒囊"), "毒囊");
    /// assert_eq!(BattleSkillSpec::base_skill_name("毒囊"), "毒囊");
    /// assert_eq!(BattleSkillSpec::base_skill_name("愿力冲击（武系）"), "愿力冲击");
    /// assert_eq!(BattleSkillSpec::base_skill_name("应对！愿力冲击（武系）"), "愿力冲击");
    /// // 真名自带的括号后缀不动（技能真源仅「大闹（Boss）」「呵气（Boss）」「愿力冲击（废弃）」）。
    /// assert_eq!(BattleSkillSpec::base_skill_name("大闹（Boss）"), "大闹（Boss）");
    /// ```
    pub fn base_skill_name(name: &str) -> &str {
        let name = name.trim();
        let name = name.strip_prefix(Self::COUNTER_SKILL_PREFIX).unwrap_or(name);
        strip_wish_element_suffix(name)
    }

    /// 在携带面里按技能名找技能，**应对变体 / 愿力系别后缀自动归一到基础技**（单点实现）。
    ///
    /// 命中顺序：原名精确匹配 → [Self::base_skill_name] 归一后匹配。找不到返回 `None`
    /// （调用方自行决定报错口径，不在这里猜）。
    ///
    /// 为什么需要（2026-11-24 实机「敌方一直没有推断信息」定因①）：协议施放观测给的是
    /// 「应对！毒囊」，携带表里是「毒囊」；旧精确匹配恒 miss ⇒ 该次伤害被
    /// `rejected skill not carried by attacker` 拒收 ⇒ 永不进信念链。
    pub fn find_carried_by_name<'a>(
        carried: &'a [BattleSkillSpec],
        skill_name: &str,
    ) -> Option<&'a BattleSkillSpec> {
        carried
            .iter()
            .find(|s| s.name == skill_name)
            .or_else(|| {
                let base = Self::base_skill_name(skill_name);
                carried.iter().find(|s| s.name == base)
            })
    }

    /// 愿力冲击构造原语（ADR-108 P0-3：共鸣魔法「愿力强化」与迪莫家族特性
    /// 「裁决/滋养/点燃/净化」共用的单一构造点，禁各处复制参数）。
    ///
    /// 官方文本（ADR-108 附录 B + 用户 2026-10-13 终裁）：
    /// 「造成伤害，伤害类型取决于精灵双攻更高的一项，应对状态：本次威力+150%。」
    /// - 威力 80 / 能耗 2（用户终裁；rkpp 库 dam_para/energy_cost 为建档未填不作源）
    /// - counter_type = counterStatus（应对状态技能，应对成功威力 +150% 由
    ///   `CounterPowerPercentSkillEffect(1.5)` 注册承载）
    /// - `element`：共鸣路径 = 精灵血脉属性；迪莫路径 = 特性对应系（光/草/火/水）
    /// - `id`：保留原首技能 id（UI 层按 id 匹配玩家技能选择）
    pub fn willpower_strike(id: String, element: &str, attack: i32, magic_attack: i32) -> Self {
        Self {
            id,
            name: "愿力冲击".to_string(),
            power: 80,
            r#type: element.to_string(),
            // 双攻相等时按魔攻结算（2026-12-26 语料实机：156/156 尖嘴狐仙
            // 应对！愿力冲击观测 256 = 魔攻分支 156/137 × 200 × 1.25 精确命中，
            // 物理分支 156/166 只给 212；旧 `attack >= magic_attack` 在平局时
            // 误选物理）。
            category: if attack > magic_attack {
                "physical".to_string()
            } else {
                "magical".to_string()
            },
            energy_cost: 2,
            counter_type: "counterStatus".to_string(),
            ..Default::default()
        }
    }

    /// 是否为「携带战斗技能」（4 格有效主动技）：排除通用聚能（`is_common`）与
    /// 特性伪技（200xxx/280xxx，回放 bundle 会一并放入技能面）。
    ///
    /// 血型吸引 / 偏振 / 完全偏振 / 翼系队友同名技等「按携带技能统计」的特性用此过滤；
    /// 正式技能 id 均为 7xxxxxx（非数字 id 的测试桩按携带技处理，不误杀）。
    pub fn is_carried_combat_skill(&self) -> bool {
        if self.is_common {
            return false;
        }
        let raw = self.id.strip_prefix("skill_").unwrap_or(&self.id);
        match raw.parse::<u64>() {
            Ok(id) => id >= 7_000_000,
            Err(_) => true,
        }
    }

    /// 愿力冲击技能显示名（含 `应对！愿力冲击` 变体）。
    pub fn is_willpower_strike_display_name(name: &str) -> bool {
        let base = name.strip_prefix(Self::COUNTER_SKILL_PREFIX).unwrap_or(name);
        base == "愿力冲击"
    }

    /// 愿力冲击协议 id 族（`7700001..=7700019` / `7700101..=7700119`）。
    pub fn is_willpower_strike_id(id: u64) -> bool {
        matches!(id, 7_700_001..=7_700_019 | 7_700_101..=7_700_119)
    }

    /// 协议技能 id → 愿力冲击系别（表字段缺失时的兜底；按官方 id 族顺序）。
    pub fn willpower_element_from_id(id: u64) -> Option<&'static str> {
        let slot = match id {
            7_700_001..=7_700_019 => id - 7_700_000,
            7_700_101..=7_700_119 => id - 7_700_100,
            _ => return None,
        };
        Some(match slot {
            1 => "normal",
            2 => "grass",
            3 => "fire",
            4 => "water",
            5 => "light",
            7 => "ground",
            8 => "ice",
            9 => "dragon",
            10 => "electric",
            11 => "poison",
            12 => "bug",
            13 => "fighting",
            14 => "flying",
            15 => "cute",
            16 => "ghost",
            17 => "dark",
            18 => "machine",
            19 => "phantom",
            _ => return None,
        })
    }

    /// 协议表里的愿力冲击行（官方表把 category 标成 status）→ 引擎可结算的技能构造。
    pub fn hydrate_willpower_strike(&self, attack: i32, magic_attack: i32) -> Option<Self> {
        if !Self::is_willpower_strike_display_name(&self.name) {
            return None;
        }
        let element = if self.r#type.trim().is_empty() {
            Self::willpower_element_from_id(
                self.id.strip_prefix("skill_").and_then(|s| s.parse::<u64>().ok()).unwrap_or(0),
            )?
        } else {
            self.r#type.as_str()
        };
        Some(Self::willpower_strike(
            self.id.clone(),
            element,
            attack,
            magic_attack,
        ))
    }
}

/// 愿力系别后缀「（X系）」：全角左括号 + 1~4 个非括号字符 + 「系」+ 全角右括号，且在末尾。
///
/// 与 TS `protocolSkillNameToEngine` 的 `/（[^（）]{1,4}系）$/` 同口径（两语言各一份，
/// 向量由两侧测试钉死）。不匹配原样返回。技能真源 `assets/seed_data/skills.json` 无任何
/// 真名以此形态结尾（带括号的真名仅「大闹（Boss）」「呵气（Boss）」「愿力冲击（废弃）」）
/// ⇒ 零误伤（2026-11-24 全表核对）。
fn strip_wish_element_suffix(name: &str) -> &str {
    const CLOSE: &str = "系）";
    if !name.ends_with(CLOSE) {
        return name;
    }
    let Some(open) = name.rfind('（') else {
        return name;
    };
    let inner = &name[open + '（'.len_utf8()..name.len() - CLOSE.len()];
    let len = inner.chars().count();
    if (1..=4).contains(&len) && !inner.contains('）') {
        &name[..open]
    } else {
        name
    }
}

#[cfg(test)]
mod counter_name_tests {
    use super::BattleSkillSpec;

    fn named(name: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            category: "physical".to_string(),
            ..Default::default()
        }
    }

    /// 实机向量（2026-11-24 账本，敌方「壳栗丝鼠」）：携带表 = 基础名「毒囊」，
    /// 协议施放观测 = 变体名「应对！毒囊」。旧精确匹配恒 miss ⇒ 信念观测被
    /// `rejected skill not carried by attacker` 拒收（「敌方一直没有推断信息」定因①）。
    #[test]
    fn counter_variant_resolves_to_base_skill() {
        let carried = vec![named("聚能"), named("毒囊"), named("先发制人")];
        let hit = BattleSkillSpec::find_carried_by_name(&carried, "应对！毒囊")
            .expect("应对变体必须归一到基础技");
        assert_eq!(hit.name, "毒囊", "命中的是基础技，不是变体名");
    }

    #[test]
    fn base_name_still_matches_directly() {
        let carried = vec![named("毒囊")];
        let hit = BattleSkillSpec::find_carried_by_name(&carried, "毒囊").expect("基础名直接命中");
        assert_eq!(hit.name, "毒囊");
    }

    /// 不在携带面 ⇒ None（调用方决定报错口径；不在这里猜）。
    /// 含：变体去掉前缀后仍不在携带表（敌方真没带这个技）。
    #[test]
    fn unknown_or_un_carried_returns_none() {
        let carried = vec![named("聚能")];
        assert!(BattleSkillSpec::find_carried_by_name(&carried, "应对！虫群").is_none());
        assert!(BattleSkillSpec::find_carried_by_name(&carried, "虫群").is_none());
        assert!(BattleSkillSpec::find_carried_by_name(&[], "应对！毒囊").is_none());
    }

    /// 旧精确匹配 vs 新归一：同一输入下旧逻辑必 miss —— 锁住「这个修复确实改变了行为」，
    /// 防止日后有人把 `or_else` 分支删掉后测试仍绿。
    #[test]
    fn legacy_exact_match_would_have_missed_the_variant() {
        let carried = vec![named("毒囊")];
        let legacy = carried.iter().find(|s| s.name == "应对！毒囊");
        assert!(legacy.is_none(), "若旧逻辑也能命中，说明前缀口径变了，需复核本测试前提");
        assert!(BattleSkillSpec::find_carried_by_name(&carried, "应对！毒囊").is_some());
    }

    #[test]
    fn base_skill_name_strips_prefix_and_wish_suffix_only() {
        assert_eq!(BattleSkillSpec::base_skill_name("应对！毒囊"), "毒囊");
        assert_eq!(BattleSkillSpec::base_skill_name("毒囊"), "毒囊");
        // 前缀在中间不算（不是变体写法），原样返回。
        assert_eq!(BattleSkillSpec::base_skill_name("XX应对！毒囊"), "XX应对！毒囊");
        assert_eq!(BattleSkillSpec::base_skill_name(""), "");
        assert_eq!(BattleSkillSpec::base_skill_name("  毒囊  "), "毒囊");
    }

    /// 愿力系别后缀（ADR-404 · 2026-11-24 实机「敌方愿力冲击（武系）」）：
    /// 两类修饰叠加时**先去前缀、再去后缀**，结果 = 引擎基础名。
    #[test]
    fn base_skill_name_strips_wish_element_suffix() {
        assert_eq!(BattleSkillSpec::base_skill_name("愿力冲击（武系）"), "愿力冲击");
        assert_eq!(BattleSkillSpec::base_skill_name("愿力冲击（普通系）"), "愿力冲击");
        assert_eq!(BattleSkillSpec::base_skill_name("应对！愿力冲击（武系）"), "愿力冲击");
        assert_eq!(BattleSkillSpec::base_skill_name("应对！愿力冲击"), "愿力冲击");
        // 未知系别槽回落裸名（dam_type 1/7）——本就不带后缀，原样。
        assert_eq!(BattleSkillSpec::base_skill_name("愿力冲击"), "愿力冲击");
    }

    /// 协议表愿力冲击行 category=status → hydrate 成自适应物理/魔法攻击技。
    #[test]
    fn hydrate_willpower_strike_from_table_row() {
        let row = BattleSkillSpec {
            id: "skill_7700002".into(),
            name: "愿力冲击".into(),
            power: 80,
            r#type: "grass".into(),
            category: "status".into(),
            ..Default::default()
        };
        let phys = row.hydrate_willpower_strike(200, 100).expect("wish row");
        assert_eq!(phys.category, "physical");
        assert_eq!(phys.r#type, "grass");
        assert_eq!(phys.power, 80);
        assert_eq!(phys.counter_type, "counterStatus");
        let magic = row.hydrate_willpower_strike(100, 200).expect("wish row");
        assert_eq!(magic.category, "magical");
        let tie = row.hydrate_willpower_strike(156, 156).expect("wish row");
        assert_eq!(tie.category, "magical");
        // 表内 type 为空时按 id 族兜底
        let empty_type = BattleSkillSpec {
            id: "skill_7700008".into(),
            name: "应对！愿力冲击".into(),
            r#type: String::new(),
            ..Default::default()
        };
        let hydrated = empty_type.hydrate_willpower_strike(1, 2).expect("wish row");
        assert_eq!(hydrated.r#type, "ice");
        assert_eq!(hydrated.name, "愿力冲击");
    }

    /// 后缀剥离**只认「（X系）」**：真名自带的括号后缀、中间片段、超长内容一律不动。
    #[test]
    fn wish_suffix_strip_does_not_touch_real_names() {
        // 技能真源里真实存在的带括号名。
        assert_eq!(BattleSkillSpec::base_skill_name("大闹（Boss）"), "大闹（Boss）");
        assert_eq!(BattleSkillSpec::base_skill_name("愿力冲击（废弃）"), "愿力冲击（废弃）");
        // 以「系）」结尾但不是规范写法：空内容 / 超 4 字 / 内含右括号 / 缺左括号。
        assert_eq!(BattleSkillSpec::base_skill_name("某技（系）"), "某技（系）");
        // 4 字系别名是合法上限（如「机械幻影」）。
        assert_eq!(BattleSkillSpec::base_skill_name("某技（机械幻影系）"), "某技");
        assert_eq!(BattleSkillSpec::base_skill_name("某技（机械幻影光系）"), "某技（机械幻影光系）");
        assert_eq!(BattleSkillSpec::base_skill_name("某技（武）（火系）"), "某技（武）");
        assert_eq!(BattleSkillSpec::base_skill_name("某技武系）"), "某技武系）");
        // 后缀在中间不算。
        assert_eq!(BattleSkillSpec::base_skill_name("某技（火系）·强化"), "某技（火系）·强化");
    }

    /// 应对变体判定 = 协议原名带「应对！」前缀（应对触发通道事实）。
    #[test]
    fn counter_variant_name_detection() {
        assert!(BattleSkillSpec::is_counter_variant_name("应对！闪燃"));
        assert!(BattleSkillSpec::is_counter_variant_name("应对！愿力冲击（武系）"));
        assert!(BattleSkillSpec::is_counter_variant_name(" 应对！闪燃"));
        assert!(!BattleSkillSpec::is_counter_variant_name("闪燃"));
        assert!(!BattleSkillSpec::is_counter_variant_name("XX应对！闪燃"));
        assert!(!BattleSkillSpec::is_counter_variant_name(""));
    }

    /// 归一后的基础名可按携带面命中愿力冲击（迪莫四特性整场替换的技能面场景）。
    #[test]
    fn wish_variant_resolves_to_base_skill() {
        let carried = vec![named("愿力冲击"), named("聚能")];
        assert_eq!(
            BattleSkillSpec::find_carried_by_name(&carried, "愿力冲击（武系）").map(|s| s.name.as_str()),
            Some("愿力冲击")
        );
        assert_eq!(
            BattleSkillSpec::find_carried_by_name(&carried, "应对！愿力冲击（武系）").map(|s| s.name.as_str()),
            Some("愿力冲击")
        );
    }

    #[test]
    fn carried_combat_skill_excludes_common_and_trait_pseudo_skills() {
        let mut s = BattleSkillSpec {
            id: "skill_7000010".into(),
            ..Default::default()
        };
        assert!(s.is_carried_combat_skill(), "7xxxxxx 正式技能算携带战斗技");
        s.id = "7000010".into();
        assert!(s.is_carried_combat_skill(), "裸数字 id 同判");
        s.id = "skill_200191".into();
        assert!(!s.is_carried_combat_skill(), "特性伪技 200xxx 不算");
        s.id = "skill_280001".into();
        assert!(!s.is_carried_combat_skill(), "特性伪技 280xxx 不算");
        s.id = "skill_7000010".into();
        s.is_common = true;
        assert!(!s.is_carried_combat_skill(), "通用聚能不计入携带战斗技");
        s.id = "s0".into();
        s.is_common = false;
        assert!(s.is_carried_combat_skill(), "非数字测试桩按携带技处理");
    }
}
