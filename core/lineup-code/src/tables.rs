//! 协议枚举表与查询（**阵容码协议用表的唯一真相源**，ADR-064 D1/D3）。
//!
//! 移植来源与语义锚点：
//! - 性格 id↔名↔±修正：Kotlin `LineupCode.kt` `natureIdToName` / `natureIdToModifier` / `parseNatureId`
//!   ＝ TS `lineupCodeCore.ts` `NATURE_ID_TO_NAME` / `NATURE_ID_TO_MODIFIER` /（导出侧 `naturePrefix`）。
//! - 血脉 id↔名：Kotlin `bloodIdToBloodlineName`（中文血脉名）与 TS `bloodIdToBloodline`
//!   （`leader` / `type:xxx` 标识形态）——**同一 id 空间的两套序列化形态**，两套都保留。
//! - 属性两套编码空间：`natureData` 段 = PERCENT（79..=84）、`posAttr`/`negAttr` 段 = 非 PERCENT（1..=6）；
//!   两者不可混用（2026-09-21「IV 段误用 1-6 表 → 个体配置静默丢失」事故根因）。
//! - 共鸣魔法名↔道具 id：TS `MAGIC_ID_TO_NAME` / `MAGIC_NAME_TO_ID`（Kotlin 侧同空间表见
//!   `ResonanceMagic`（itemId 104001/104002/104007），名称为中文展示名，非协议枚举名）。
//! - 随机精灵哨兵：Kotlin `RANDOM_PET_BASE` / `RANDOM_SKILL_GAME_ID` / `RANDOM_IV_SENTINEL`
//!   ＝ TS 同名常量；unit_type↔属性英文枚举名 = 两端 `gameUnitTypeToElementName` /
//!   `GAME_UNIT_TYPE_TO_ELEMENT`（与 `import_bindata_to_db.py` `UNIT_TYPE_MAP` 同源）。
//!
//! 展示层中文属性名（如「地」）不属协议表（ADR-064 §三）：血脉中文名由**属性中文名 + 「系血脉」**
//! 构成（CORR-LINEUP-001），中文属性名的唯一真相源仍是各端令牌/展示表。

// ──────────────────────────────────────────────
// 常量（随机精灵哨兵，2026-08-22 实测用户阵容码）
// ──────────────────────────────────────────────

/// 随机精灵 `baseConfId` 基准：实际值 = `10000 + 游戏 unit_type`（如 10003=草 / 10004=火 / 10008=地）。
pub const RANDOM_PET_BASE: i32 = 10000;

/// 随机技能哨兵 `game_skill_id`（随机精灵 4 个技能槽均为该值，UI 用随机图标展示）。
pub const RANDOM_SKILL_GAME_ID: i32 = 886263092;

/// 随机精灵个体资质哨兵值（`natureData` 每段解码为 3380，UI 展示 `???`）。
pub const RANDOM_IV_SENTINEL: i32 = 3380;

// ──────────────────────────────────────────────
// 性格表（30 项）
// ──────────────────────────────────────────────

/// 性格表 `(id, 中文名, 增益属性 key, 减益属性 key)`，id ∈ `1..=30`。
///
/// 顺序即协议 id 顺序，30 个「增/减」组合互异（反查无歧义，见金标测试）。
pub const NATURE_TABLE: [(i32, &str, &str, &str); 30] = [
    (1, "大胆", "attack", "defense"),
    (2, "固执", "attack", "magicAttack"),
    (3, "调皮", "attack", "magicDefense"),
    (4, "勇敢", "attack", "speed"),
    (5, "逞强", "attack", "hp"),
    (6, "稳重", "defense", "attack"),
    (7, "天真", "defense", "magicAttack"),
    (8, "懒散", "defense", "magicDefense"),
    (9, "悠闲", "defense", "speed"),
    (10, "坦率", "defense", "hp"),
    (11, "聪明", "magicAttack", "attack"),
    (12, "专注", "magicAttack", "defense"),
    (13, "偏执", "magicAttack", "magicDefense"),
    (14, "冷静", "magicAttack", "speed"),
    (15, "理性", "magicAttack", "hp"),
    (16, "警惕", "magicDefense", "attack"),
    (17, "温顺", "magicDefense", "defense"),
    (18, "害羞", "magicDefense", "magicAttack"),
    (19, "慎重", "magicDefense", "speed"),
    (20, "焦虑", "magicDefense", "hp"),
    (21, "胆小", "speed", "attack"),
    (22, "急躁", "speed", "defense"),
    (23, "开朗", "speed", "magicAttack"),
    (24, "莽撞", "speed", "magicDefense"),
    (25, "热情", "speed", "hp"),
    (26, "沉默", "hp", "attack"),
    (27, "忧郁", "hp", "defense"),
    (28, "平和", "hp", "magicAttack"),
    (29, "粗心", "hp", "magicDefense"),
    (30, "踏实", "hp", "speed"),
];

/// 性格表原表（`id / 中文名 / 增益 / 减益`），供表数据导出与跨端生成消费。
pub fn nature_table() -> &'static [(i32, &'static str, &'static str, &'static str)] {
    &NATURE_TABLE
}

/// 游戏性格 ID → 性格中文名（`1..=30`；表外 → `None`）。
pub fn nature_id_to_name(id: i32) -> Option<String> {
    NATURE_TABLE
        .iter()
        .find(|entry| entry.0 == id)
        .map(|entry| entry.1.to_string())
}

/// 游戏性格 ID → `(增益属性, 减益属性)` 英文 stat key 对（表外 → `None`）。
pub fn nature_id_to_modifier(id: i32) -> Option<(String, String)> {
    NATURE_TABLE
        .iter()
        .find(|entry| entry.0 == id)
        .map(|entry| (entry.2.to_string(), entry.3.to_string()))
}

/// 性格中文名 → 游戏性格 ID（由 [`NATURE_TABLE`] 反推，单一数据源；表外 → `None`）。
pub fn nature_name_to_id(name: &str) -> Option<i32> {
    NATURE_TABLE
        .iter()
        .find(|entry| entry.1 == name)
        .map(|entry| entry.0)
}

/// 性格名（含加减项完整名，如「固执 物攻+ 魔攻-」）→ 游戏性格 ID。
///
/// 取空格前的性格短名（如「固执」）匹配；未知性格兜底 `1`（两端 `parseNatureId` 口径）。
///
/// # 与 Kotlin 的一致性说明（ADR-064 报告「语义分歧 #5」）
///
/// Kotlin 为 `nature.substringBefore(' ').trim()`（先取空格前、再 trim）；TS 导出侧
/// `naturePrefix` 为 `nature.trim().split(' ')[0]`（先 trim、再取空格前）。二者仅对**前导空白**
/// 输入不同：Kotlin 会得到空串 → 兜底 `1`（静默给出错误性格），TS 得到正确短名。
/// 本 crate 取 **trim-first（= TS 口径）**：不产生静默错误性格（L1-019），
/// 且对「名字 主+ 副-」规范输入与 Kotlin 完全等价。
pub fn parse_nature_id(nature: &str) -> i32 {
    let short = nature.trim().split(' ').next().unwrap_or("").trim();
    nature_name_to_id(short).unwrap_or(1)
}

/// 阵容码 `natureId` + `posAttr`/`negAttr` 段 → **实际生效**性格 ID（TS `resolveEffectiveNatureId`）。
///
/// 游戏 Lua 语义（`GetRealNatureName`）：`natureId` 为创建时随机到的原始性格，`posAttr`/`negAttr`
/// 为性格修改道具改后的 ±属性类型——**分别判断**：`posAttrType > 0` 覆盖 +属性、`negAttrType > 0`
/// 覆盖 -属性（道具可单独改一侧），最后按覆盖后的 (增, 减) 组合反查性格。
///
/// 返回 `None` = 无法组合出合法性格（`natureId` 无效且 pos/neg 残缺）。
pub fn resolve_effective_nature_id(
    nature_id: i32,
    pos_attr_type: i32,
    neg_attr_type: i32,
) -> Option<i32> {
    let mut increase = nature_id_to_modifier(nature_id).map(|m| m.0);
    let mut decrease = nature_id_to_modifier(nature_id).map(|m| m.1);
    if pos_attr_type > 0 {
        if let Some(stat) = non_percent_attr_to_stat(pos_attr_type) {
            increase = Some(stat.to_string());
        }
    }
    if neg_attr_type > 0 {
        if let Some(stat) = non_percent_attr_to_stat(neg_attr_type) {
            decrease = Some(stat.to_string());
        }
    }
    let increase = increase?;
    let decrease = decrease?;
    NATURE_TABLE
        .iter()
        .find(|entry| entry.2 == increase && entry.3 == decrease)
        .map(|entry| entry.0)
}

// ──────────────────────────────────────────────
// 血脉表（id ∈ 1..=19；0 = 未设置/随机槽）
// ──────────────────────────────────────────────

/// 血脉表 `(id, 中文血脉名, 属性英文枚举名)`；`19` = 首领血脉（无属性，元素名 `leader`）。
///
/// 中文名 = **属性中文名 + 「系血脉」**（CORR-LINEUP-001）；表外 id → `None`。
///
/// **`1` = 普通系血脉**（proto `PetBloodType.PBT_COMMON=1`，2026-11-20 用户口径：
/// 「游戏中不存在无血脉，默认的血脉应当是首个系别」）。`0` 只用于随机精灵/未设置，
/// 不是「无血脉」这一可选状态；阵容码导出遇到空血脉时必须先按形态主系（首个系别）兜底，
/// 不得把空值直接写成 `1`（否则非普通系精灵会被游戏读成普通系血脉）。
pub const BLOOD_TABLE: [(i32, &str, &str); 24] = [
    (1, "普通系血脉", "normal"),
    (2, "草系血脉", "grass"),
    (3, "火系血脉", "fire"),
    (4, "水系血脉", "water"),
    (5, "光系血脉", "light"),
    (6, "地系血脉", "ground"),
    (7, "冰系血脉", "ice"),
    (8, "龙系血脉", "dragon"),
    (9, "电系血脉", "electric"),
    (10, "毒系血脉", "poison"),
    (11, "虫系血脉", "bug"),
    (12, "武系血脉", "fighting"),
    (13, "翼系血脉", "flying"),
    (14, "萌系血脉", "cute"),
    (15, "幽系血脉", "ghost"),
    (16, "恶系血脉", "dark"),
    (17, "机械系血脉", "machine"),
    (18, "幻系血脉", "phantom"),
    (19, "首领血脉", "leader"),
    // 20~24：奇遇/变异血脉（2026-11-06 同类工具实机卡对照补齐：用户实机截图显示「血脉 奇异」，
    // 与同类工具拆包 `Qf` 表一致）。数值口径由本表统一，禁止各端另写。
    (20, "巨兽血脉", "giant"),
    (21, "黑魔法血脉", "black_magic"),
    (22, "异核血脉", "alien_core"),
    (23, "污染血脉", "polluted"),
    (24, "奇异血脉", "strange"),
];

/// 血脉表原表 `(id, 中文名, 属性/标识名)`，供表数据导出与跨端生成消费。
pub fn bloodline_table() -> &'static [(i32, &'static str, &'static str)] {
    &BLOOD_TABLE
}

/// 游戏血脉 ID → 本地属性英文枚举名（`leader` = 首领血脉）；`0`/表外 → `None`。
pub fn blood_id_to_element(blood_id: i32) -> Option<&'static str> {
    BLOOD_TABLE
        .iter()
        .find(|entry| entry.0 == blood_id)
        .map(|entry| entry.2)
}

/// 游戏血脉 ID → 本地血脉名称（中文，Kotlin `bloodIdToBloodlineName`）。
///
/// 查 [`BLOOD_TABLE`]：表外 → `None`，`1` = 「普通系血脉」，`2..=18` = 具名系别血脉，
/// `19` = 首领血脉，`20..=24` = 奇遇/变异血脉。
pub fn blood_id_to_bloodline_name(blood_id: i32) -> Option<String> {
    BLOOD_TABLE
        .iter()
        .find(|entry| entry.0 == blood_id)
        .map(|entry| entry.1.to_string())
}

/// 游戏血脉 ID → 本地血脉**标识**（TS `bloodIdToBloodline`）：`19` → `leader`、
/// `1..=24`（除 19）→ `type:<属性>`；`0`/表外 → `None`。
///
/// 与 [`blood_id_to_bloodline_name`] 是同一 id 空间的两套消费形态（Web 队伍槽位用标识、Android
/// 展示用中文名），非口径分叉。
pub fn blood_id_to_bloodline(blood_id: i32) -> Option<String> {
    match blood_id_to_element(blood_id) {
        Some("leader") => Some("leader".to_string()),
        Some(element) => Some(format!("type:{element}")),
        None => None,
    }
}

/// 本地血脉标识（`leader` / `type:<属性>`）→ 游戏血脉 ID（TS `bloodlineToBloodId`）。
///
/// **调用方必须先按形态主系兜底空值**（游戏不存在「无血脉」，默认取首个系别）：
/// `None` 在无形态上下文时退回 `1`（普通系血脉），仅作结构性兜底，不得用于非普通系精灵。
pub fn bloodline_to_blood_id(bloodline: Option<&str>) -> i32 {
    let Some(bloodline) = bloodline else {
        return 1;
    };
    if bloodline == "leader" {
        return 19;
    }
    if let Some(element) = bloodline.strip_prefix("type:") {
        return element_to_blood_id(element).unwrap_or(1);
    }
    1
}

/// 属性英文枚举名 → 血脉 id（`leader` → 19）；表外 → `None`。
fn element_to_blood_id(element: &str) -> Option<i32> {
    BLOOD_TABLE
        .iter()
        .find(|entry| entry.2 == element)
        .map(|entry| entry.0)
}

/// 血脉中文名（如「草系血脉」「首领血脉」）→ 游戏血脉 ID（Kotlin `parseBloodlineId`）。
///
/// 关键词 `contains()` 反查；「地/幽/恶」为规范名（= 属性中文名），旧存档可能仍含「石/幽灵/恶魔」，
/// 故二者均接受以保阵容码往返不断链（CORR-LINEUP-001）。表外/空串兜底 `1`（普通系血脉，
/// proto `PBT_COMMON`；游戏不存在「无血脉」，空值由调用方按形态主系兜底）。
/// 同时接受 `type:<英文属性名>` 标识（如 `type:normal`），与 [`bloodline_to_blood_id`] 同口径。
///
/// **顺序敏感**：`首领` 必须最先判定（其余为 `contains` 关键词，检查顺序照抄 Kotlin）。
pub fn parse_bloodline_id(bloodline: &str) -> i32 {
    if bloodline.contains("首领") {
        19
    } else if bloodline.contains("普通") || bloodline.contains("normal") {
        1
    } else if bloodline.contains("草") {
        2
    } else if bloodline.contains("火") {
        3
    } else if bloodline.contains("水") {
        4
    } else if bloodline.contains("光") {
        5
    } else if bloodline.contains("地") || bloodline.contains("石") {
        // 「地」= 规范名；「石」= 历史兼容（旧存档「石系血脉」），缺失会使 ground 往返断链
        6
    } else if bloodline.contains("冰") {
        7
    } else if bloodline.contains("龙") {
        8
    } else if bloodline.contains("电") {
        9
    } else if bloodline.contains("毒") {
        10
    } else if bloodline.contains("虫") {
        11
    } else if bloodline.contains("武") {
        12
    } else if bloodline.contains("翼") {
        13
    } else if bloodline.contains("萌") {
        14
    } else if bloodline.contains("幽") {
        15
    } else if bloodline.contains("恶") {
        16
    } else if bloodline.contains("机械") {
        17
    } else if bloodline.contains("幻") {
        18
    // 20~24：奇遇 / 变异血脉（与 BLOOD_TABLE 同源同覆盖）。缺这些分支会让 UI 能选、
    // 保存后却落回普通系血脉（1）——表与解析器必须同时覆盖（2026-11-08 ADR-317）。
    // 「奇异」先于「异核」判定（两者关键字互不包含，此处仅固定顺序避免将来加词冲突）。
    } else if bloodline.contains("奇异") {
        24
    } else if bloodline.contains("异核") {
        22
    } else if bloodline.contains("巨兽") {
        20
    } else if bloodline.contains("黑魔法") {
        21
    } else if bloodline.contains("污染") {
        23
    } else {
        1
    }
}

// ──────────────────────────────────────────────
// 属性编码空间（两套，不可混用）
// ──────────────────────────────────────────────

/// 非 PERCENT 属性表 `(游戏属性类型, 本地属性名)`：`AT_HPMAX=1 ... AT_SPEED=6`。
///
/// 用于 **`posAttr`/`negAttr` 段（性格 ±属性）** 解码。
pub const NON_PERCENT_ATTR_TABLE: [(i32, &str); 6] = [
    (1, "hp"),
    (2, "attack"),
    (3, "magicAttack"),
    (4, "defense"),
    (5, "magicDefense"),
    (6, "speed"),
];

/// PERCENT 属性表 `(游戏属性类型, 本地属性名)`：`AT_HPMAX_PERCENT=79 ... AT_SPEED_PERCENT=84`。
///
/// 用于 **`natureData` 段（IV 个体值加点）** 解码——与 `posAttr`/`negAttr` 段（1..=6）
/// 是两个不同编码空间；用 1-6 表解 79-84 会全部 miss（2026-09-21 三缺陷事故根因）。
pub const PERCENT_ATTR_TABLE: [(i32, &str); 6] = [
    (79, "hp"),
    (80, "attack"),
    (81, "magicAttack"),
    (82, "defense"),
    (83, "magicDefense"),
    (84, "speed"),
];

/// 非 PERCENT 属性表原表，供表数据导出与跨端生成消费。
pub fn non_percent_attr_table() -> &'static [(i32, &'static str)] {
    &NON_PERCENT_ATTR_TABLE
}

/// PERCENT 属性表原表，供表数据导出与跨端生成消费。
pub fn percent_attr_table() -> &'static [(i32, &'static str)] {
    &PERCENT_ATTR_TABLE
}

/// 游戏属性类型（PERCENT，79..=84）→ 本地属性名；表外 → `None`。
pub fn percent_attr_to_stat(attr: i32) -> Option<&'static str> {
    PERCENT_ATTR_TABLE
        .iter()
        .find(|entry| entry.0 == attr)
        .map(|entry| entry.1)
}

/// 游戏属性类型（非 PERCENT，1..=6）→ 本地属性名；表外 → `None`。
pub fn non_percent_attr_to_stat(attr: i32) -> Option<&'static str> {
    NON_PERCENT_ATTR_TABLE
        .iter()
        .find(|entry| entry.0 == attr)
        .map(|entry| entry.1)
}

/// 本地属性名 → 游戏属性类型（PERCENT；`natureData` 段编码用）；表外 → `None`。
pub fn stat_to_percent_attr(stat: &str) -> Option<i32> {
    PERCENT_ATTR_TABLE
        .iter()
        .find(|entry| entry.1 == stat)
        .map(|entry| entry.0)
}

/// 本地属性名 → 游戏属性类型（非 PERCENT；`posAttr`/`negAttr` 段编码用）；表外 → `None`。
pub fn stat_to_non_percent_attr(stat: &str) -> Option<i32> {
    NON_PERCENT_ATTR_TABLE
        .iter()
        .find(|entry| entry.1 == stat)
        .map(|entry| entry.0)
}

// ──────────────────────────────────────────────
// 共鸣魔法表
// ──────────────────────────────────────────────

/// 共鸣魔法 `(本地枚举名, 道具 itemId)`（TS `MAGIC_NAME_TO_ID` / `MAGIC_ID_TO_NAME`）。
///
/// `itemId` 即阵容码 `magicId` 段引用的值（`BAG_ITEM_CONF.id`，104001~104007 空间）。
pub const MAGIC_TABLE: [(&str, i32); 3] = [
    ("photosynthesisHeal", 104001),
    ("willpowerEnhance", 104002),
    ("evolutionPower", 104007),
];

/// 共鸣魔法 `名 → id` 表（稳定表序，供表数据导出与跨端生成消费）。
pub fn magic_name_to_id() -> &'static [(&'static str, i32)] {
    &MAGIC_TABLE
}

/// 共鸣魔法道具 id → 本地枚举名；表外 → `None`。
pub fn magic_id_to_name(id: i32) -> Option<&'static str> {
    MAGIC_TABLE
        .iter()
        .find(|entry| entry.1 == id)
        .map(|entry| entry.0)
}

/// 共鸣魔法本地枚举名 → 道具 id；表外 → `None`。
pub fn magic_id_by_name(name: &str) -> Option<i32> {
    MAGIC_TABLE
        .iter()
        .find(|entry| entry.0 == name)
        .map(|entry| entry.1)
}

/// 是否表内共鸣魔法（`magicId` 是否可被游戏识别）。
///
/// 注意：[`crate::encode_lineup_code`] **不做**该校验（保 `decode → encode` 逐字符往返，见
/// ADR-064 报告「语义分歧 #1」）；导出侧如需「未知魔法不编码」的 Web 既有策略（W-P1-14），
/// 在调用点用本函数过滤。
pub fn is_known_magic_id(id: i32) -> bool {
    magic_id_to_name(id).is_some()
}

// ──────────────────────────────────────────────
// 游戏 unit_type ↔ 属性英文枚举名（随机精灵槽位）
// ──────────────────────────────────────────────

/// 游戏 `unit_type` 表 `(unit_type, 属性英文枚举名)`。
///
/// 与 `import_bindata_to_db.py` `UNIT_TYPE_MAP` / 两端 `gameUnitTypeToElementName` 同源；
/// 占位 `unit_type`（0/1/7/21/22）无属性语义 → 不收录（兜底 `None`）。
/// 注意：`unit_type` 编号与技能 `dam_type` 是两套体系，此处只用 `unit_type` 体系。
pub const GAME_UNIT_TYPE_TABLE: [(i32, &str); 18] = [
    (2, "normal"),
    (3, "grass"),
    (4, "fire"),
    (5, "water"),
    (6, "light"),
    (8, "ground"),
    (9, "ice"),
    (10, "dragon"),
    (11, "electric"),
    (12, "poison"),
    (13, "bug"),
    (14, "fighting"),
    (15, "flying"),
    (16, "cute"),
    (17, "ghost"),
    (18, "dark"),
    (19, "machine"),
    (20, "phantom"),
];

/// 游戏 `unit_type` 表原表，供表数据导出与跨端生成消费。
pub fn game_unit_type_table() -> &'static [(i32, &'static str)] {
    &GAME_UNIT_TYPE_TABLE
}

/// 游戏 `unit_type` → 本地属性英文枚举名；占位 / 表外 → `None`。
pub fn game_unit_type_to_element(unit_type: i32) -> Option<&'static str> {
    GAME_UNIT_TYPE_TABLE
        .iter()
        .find(|entry| entry.0 == unit_type)
        .map(|entry| entry.1)
}

/// 本地属性英文枚举名 → 游戏 `unit_type`（导出随机槽位编码用）；表外 → `None`。
pub fn element_to_game_unit_type(element: &str) -> Option<i32> {
    GAME_UNIT_TYPE_TABLE
        .iter()
        .find(|entry| entry.1 == element)
        .map(|entry| entry.0)
}

/// 是否随机精灵位（`baseConfId ∈ [10000, 10100)` 哨兵区；Kotlin `isRandom` / TS `isRandomPet`）。
pub fn is_random_pet(base_conf_id: i32) -> bool {
    (RANDOM_PET_BASE..RANDOM_PET_BASE + 100).contains(&base_conf_id)
}

/// 随机精灵指定属性（英文枚举名）；非随机位或占位 `unit_type` → `None`。
pub fn random_pet_random_type(base_conf_id: i32) -> Option<String> {
    if !is_random_pet(base_conf_id) {
        return None;
    }
    game_unit_type_to_element(base_conf_id - RANDOM_PET_BASE).map(|element| element.to_string())
}
