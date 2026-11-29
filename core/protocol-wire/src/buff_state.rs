//! 协议 buff 状态账（ADR-198）：**协议 = 真值，引擎退化为兜底**。
//!
//! ---------------------------------------------------------------------------
//! 为什么存在
//! ---------------------------------------------------------------------------
//!
//! 状态行（增益 / 减益 / 印记 / 特性）此前完全由引擎影子仿真推算，在「卸下 / 驱散 /
//! 偷取 / 隐藏 / 剩余回合 / 换人清印记」这几类信息上必然落后或出错，且出错时无法区分
//! 「引擎核心错」还是「输入错」。实机帧（76 会话比对，2026-10-26）证明这些信息协议
//! **全部直读可得**：
//!
//! - 全量快照：`battle_inside_pet_info.buffs[]`（`BattleInsidePetInfo.f5`），0x1316 开局 /
//!   0x131A 回合 / 0x1324 的 `data_update`、`change_pet`、`change_model`、`supply_pet` 都带；
//! - 逐动作增量：`perform_info.buff_change`（`BattlePerformInfo.f4`），
//!   `f4 BuffChangeType{1=ADD,2=CHANGE,3=REMOVE}` + `f8 buff_info`（层数 / 剩余回合 / 类型 / 隐藏）；
//! - 特性身份：`battle_inside_pet_info.skill_round_data[]`（`f8`）中 `type=2`
//!   （`SkillActiveType.SAT_FEATURE`）且 `pos=12`（`PET_FEATURE_SKILL_POS`）那一行的
//!   `skill_id`（f39，回落 f1）就是特性 id（实机 6/6 与配置 `petbase.pet_feature` 吻合）。
//!
//! 分类（增益/减益/印记）**不做名称推断**：协议 `BattleBuffInfo.f6 buff_type` 与配置表
//! `type` 列实机 36/36 一致（`add_des='印记'` 的 21 条全部 type=4）⇒ 映射表见
//! [`category_name`]。
//!
//! ---------------------------------------------------------------------------
//! 合并语义（ADR-198 D3）
//! ---------------------------------------------------------------------------
//!
//! 同一帧先应用 `buff_change` 增量、再应用快照：
//! - 快照带 `skill_round_data`（f8）⇒ 视为该精灵**完整信息**，整组替换；
//! - 只有 `buffs`（f5）⇒ 按 buff_id upsert；
//! - 增量 1/2 ⇒ upsert（`stack<=0` 视为删除）、3 ⇒ 删除；
//! - 换人 / 阵亡**不清账**（键 = 本局簇 id，簇 id 不复用），清账只在新局 epoch。
//!
//! 纪律：不猜（配置无命名 ⇒ 省略 name，不填占位名）；字段缺失一律省略（L1-019）。
//!
//! 合规：✅ L1-001（纯逻辑层）、L1-016（唯一账本实现）、L1-019（不猜/显式缺失）、
//! L2-008（单模块专注）、L2-015（零 panic）。

use std::collections::BTreeMap;

use crate::buff_meta_generated::{buff_meta, trait_sources, BuffMeta, StatDelta};
use crate::effect_names_generated::effect_name;
use crate::faint::PerformEvent;
use crate::skill_names_extra_generated::skill_name_extra;
use crate::wire_walk::{walk_proto, WalkResult, WireValue, WIRE_LENGTH_DELIMITED, WIRE_VARINT};

// ---- `BattleInsidePetInfo` 字段号（battle_data.proto；改锚须同步模块头证据表）----

/// `f1`：本局簇 id（与 0x1324 f1/f2、0x132c f39 同空间）。
pub const F_PET_ID: u32 = 1;
/// `f5`：`BattleBuffInfo[]` 当前 buff 全量列表。
pub const F_BUFFS: u32 = 5;
/// `f8`：`PetSkillRoundData[]` 技能栏（含特性行）。
pub const F_SKILL_ROUND: u32 = 8;
/// `f24`：`state_bits`（状态位；原样透传，语义未取证）。
pub const F_STATE_BITS: u32 = 24;

// ---- `BattleBuffInfo` 字段号 ----

pub const F_BUFF_CASTER: u32 = 1;
pub const F_BUFF_ID: u32 = 2;
pub const F_BUFF_APPEND_ROUND: u32 = 3;
pub const F_BUFF_STACK: u32 = 4;
pub const F_BUFF_TYPE: u32 = 6;
pub const F_BUFF_HIDDEN: u32 = 26;
pub const F_BUFF_DEL_FLAG: u32 = 30;
pub const F_BUFF_LEFT_ROUND: u32 = 32;

// ---- `PetSkillRoundData` 字段号 ----

/// `f3`：`SkillActiveType`（2 = SAT_FEATURE = 特性）。
pub const F_SKILL_TYPE: u32 = 3;
/// `f25`：`PetSkillPos`（12 = PET_FEATURE_SKILL_POS = 特性位）。
pub const F_SKILL_POS: u32 = 25;
/// `f39`：技能 id（部分帧只在 f1 携带）。
pub const F_SKILL_ID: u32 = 39;

/// `SkillActiveType.SAT_FEATURE`。
pub const SKILL_TYPE_FEATURE: u64 = 2;
/// `PetSkillPos.PET_FEATURE_SKILL_POS`。
pub const SKILL_POS_FEATURE: u64 = 12;

/// buff id 命名空间（实机全部 ∈ 20_000_000..=29_999_999；`20231140` 等亦然）。
const BUFF_ID_MIN: u64 = 20_000_000;
const BUFF_ID_MAX: u64 = 29_999_999;
/// 技能 / 特性 id 下限（技能 7 位、特性 6 位；×100 编码已归一）。
const SKILL_ID_MIN: u64 = 10_000;

/// `BuffChangeType` 三态（`battle_data.proto`）。
pub const CHANGE_ADD: u64 = 1;
pub const CHANGE_CHANGE: u64 = 2;
pub const CHANGE_REMOVE: u64 = 3;

/// 扫描适用的 msg_type（0x1316 开局 / 0x131a 回合 / 0x1324 表演 / 0x13f3 预演 / 0x13fc PVP 表演）。
/// ADR-423 D1：13f3/13fc 与 0x1324 同容器同语义（`faint::is_perform_family` 单点判定）。
const SCAN_MSG_TYPES: [u16; 5] = [0x1316, 0x131A, 0x1324, 0x13F3, 0x13FC];

/// 递归深度上限（帧内嵌套：帧体 → perform_cmd → perform_info → 容器 → pet_info → inside）。
const MAX_DEPTH: usize = 10;

/// 一条 buff 事实（快照与增量共用同一形状）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BuffEntry {
    /// `f2`：buff id（20xxxxxx 命名空间）。
    pub buff_id: u64,
    /// `f4`：层数（结果值；快照为当前层，增量为变化后层）。
    pub stacks: i64,
    /// `f6`：`buff_type`（1..5；0 = 协议未携带）。
    pub category: u64,
    /// `f32`：剩余回合（999 常见 = 长期；None = 未携带）。
    pub left_round: Option<u64>,
    /// `f26`：隐藏标记（协议明确「不对外展示」）。
    pub hidden: bool,
    /// `f3`：施加回合。
    pub append_round: Option<u64>,
    /// `f1`：施加者簇 id。
    pub caster_id: Option<u64>,
}

/// 一只精灵的协议状态（buff 集合 + 特性 + 状态位）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PetBuffs {
    pub pet_id: u64,
    pub entries: BTreeMap<u64, BuffEntry>,
    /// `f8` type=2/pos=12 行的 `skill_id`（特性 id）。
    pub trait_id: Option<u64>,
    /// `f24` 状态位原值（语义未取证，不解释）。
    pub state_bits: Vec<u64>,
}

/// 一帧扫描出的一只精灵快照。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PetBuffSnapshot {
    pub pet_id: u64,
    /// 该消息是否带技能栏（f8）——带则视为**完整信息**，账本整组替换。
    pub full: bool,
    pub entries: Vec<BuffEntry>,
    pub trait_id: Option<u64>,
    pub state_bits: Vec<u64>,
}

/// 帧扫描结果。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BuffScan {
    /// 载荷是否属于可扫描的帧型；`false` 时 `pets` 恒空（不适用是事实，不报错）。
    pub applicable: bool,
    /// 按 pet_id 去重（同帧多次出现取**最后一条**——后出现的容器更新）。
    pub pets: Vec<PetBuffSnapshot>,
    /// 本帧携带的天气（仅 0x1316 的 `f13/f19` 初始化通道；ADR-199 §3）。
    pub weather: Option<WeatherState>,
    /// 机械说明（不命中原因 / 丢弃计数），供诊断。
    pub note: String,
}

/// 天气真值（协议原始 id + 映射到引擎 `Weather` 的键 + 剩余回合）。
///
/// 来源二通道（ADR-199 §3）：`0x1316 f13 weather_id / f19 weather_expire_round`（开局），
/// `perform_info.f29 BattleWeatherChange{f2 weather_id, f5 weather_expire_round}`（变化）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WeatherState {
    /// `WeatherType` 原值（0 NONE / 1 SUNNY / 3 LIGHTRAIN / 4 HEAVYRAIN / 5 SNOWSTORM /
    /// 6 SANDSTORM / 14 THUNDER / 7..13 其它）。
    pub weather_id: u64,
    /// 映射到引擎 `Weather` 的键（`none|rain|snow|sandstorm|thunder`）；未建模的值省略为 None。
    pub key: Option<&'static str>,
    pub expire_round: Option<u64>,
    /// `init`（0x1316）或 `change`（perform f29）。
    pub source: &'static str,
}

/// `WeatherType` → 引擎 `Weather` 键（ADR-199 §3；仅 1 个值有实机见证，其余为名称推断——
/// 因此保留 `weather_id` 原值，映射不上就 `None`，不猜）。
pub fn weather_key(weather_id: u64) -> Option<&'static str> {
    match weather_id {
        0 | 1 | 2 | 7 | 8 | 9 | 10 | 11 | 12 | 13 => Some("none"),
        3 | 4 => Some("rain"),
        5 => Some("snow"),
        6 => Some("sandstorm"),
        14 => Some("thunder"),
        _ => None,
    }
}

/// `buff_type` → 跨端展示桶名（ADR-198 §2.1；与参考项目同名字，避免第三套词汇）。
///
/// 1 属性等级 / 2 减益 / 3 增益 / 4 印记·场地 / 5 特殊叠加。
pub fn category_name(category: u64) -> &'static str {
    match category {
        1 => "stat_buff",
        2 => "debuff",
        3 => "buff",
        4 => "mark",
        5 => "special_stack",
        _ => "unknown",
    }
}

// ---- 状态栏显示策略（ADR-243 / ADR-255 D3；单源，跨端同名单）----

/// 机制内部跟踪器名（**永不上屏**）。
///
/// 单源 = 桌面 `protocolTruthFeed.ts::INTERNAL_EFFECT_NAME_DENYLIST`（2026-11-02 实机逐条裁定）；
/// 改名单必须两端同批（L1-016 / L1-019），禁止单端增补。
pub const INTERNAL_EFFECT_NAME_DENYLIST: &[&str] = &[
    "光",
    "草",
    "折射",
    "冰钻0",
    "窃光蚊",
    "切光蚊标记",
    "萌化用",
    "效果",
    "印记碎片",
    "Watcher",
    "watcher",
];

/// 持续影响机制的特性效果白名单（2026-10-31 用户逐条裁定：「除了浸润其他都不应该显示」）。
///
/// **2026-11-04 起不再参与显示判定**：新口径按族判定，白名单条目本身就是 `buff` 族，
/// 自然放行。常量保留仅作语义存档（改动前请先读 [`is_displayable_status`] 的口径）。
pub const TRAIT_EFFECT_ALLOWLIST: &[&str] = &["浸润", "最好的伙伴"];

/// 内部跟踪器判定：空名 / 单字名 / 命中黑名单。
pub fn is_internal_effect_name(name: &str) -> bool {
    let n = name.trim();
    n.is_empty() || n.chars().count() <= 1 || INTERNAL_EFFECT_NAME_DENYLIST.contains(&n)
}

/// 噪音族判定（属性标记 / 免疫计数）——2026-11-04 用户第二轮澄清。
///
/// 用户原话：「印记是需要上屏的，比如湿润印记、毒印记、光合印记；不上屏的是那种
/// **属性标记、免疫**什么的乱七八糟的东西。」⇒ 判定从「按 category 一刀切」改为**按族**：
/// ① 属性标记族（`火系标记` / `水系标记` / `翼系标记` …，至少一个前缀字 +「系标记」）⇒ 噪音；
/// ② 免疫计数（`免疫` 前缀，一闪即逝的计数、非持续状态）⇒ 噪音。
///
/// **单源约束**：桌面 `protocolTruthFeed.ts::isNoiseStatusName` 为同一规则的 TS 实现
/// （`8ede23528` 先落）。两端必须同批改，禁止单端增补（L1-016 / L1-019）；
/// 本函数是 Rust 镜像，语义差异视为缺陷。
pub fn is_noise_status_name(name: &str) -> bool {
    let n = name.trim();
    if n.is_empty() {
        return true;
    }
    // 属性标记族：`^.+系标记$`（桌面同一条正则；「系标记」本身不算）。
    if let Some(prefix) = n.strip_suffix("系标记") {
        if !prefix.is_empty() {
            return true;
        }
    }
    n == "免疫" || n.starts_with("免疫")
}

/// **状态栏显示策略**（按族判定；2026-11-04 修订，取代原白名单制）。
///
/// 规则（与桌面 `isDisplayableStatus` 同义，两端必须同批改）：
/// 1. 内部跟踪器（空名 / 单字 / 黑名单）⇒ **不上屏**；
/// 2. 噪音族（属性标记 `…系标记` / 免疫计数）⇒ **不上屏**；
/// 3. 能力等级（`category == 1` = `stat_buff`）⇒ **不上屏**（由净层数 `±N` 单列，避免重复）；
/// 4. 其余**有名字**的条目（增益 `buff` / 减益 `debuff` / 印记 `mark` / 特殊叠加
///    `special_stack`）⇒ **上屏**。
///
/// 为什么改（CORR-BATTLE-052 ①/续）：旧实现只放行 `category == 2`（debuff）+ 特性白名单，
/// 结果「我方伊兰亚龙吃到的增益一个都没上屏，而引擎推演的假增益却挂在敌方身上」——
/// 真值缺席 + 推演冒充真值的双重错误。用户口径：**协议能给的增益一律取协议真值上屏**；
/// 印记（湿润/中毒/光合…）同样要上屏，只有属性标记与免疫是噪音族。
///
/// **当前实际实现效果**：Android 消费本函数产出的 `displayable` 字段（`buff_state::to_json`），
/// 改这里即三端同口径；桌面仍用自己的 TS 实现（历史原因），故**改规则必须两端同批**，
/// 否则会再次分叉（本批即为修正该分叉）。
pub fn is_displayable_status(name: &str, category: u64) -> bool {
    let n = name.trim();
    if is_internal_effect_name(n) {
        return false;
    }
    if is_noise_status_name(n) {
        return false;
    }
    // 能力等级由「净层数 ±N」单列（上方渲染路径），此处再上一份会与「物攻3」重复。
    if category == 1 {
        return false;
    }
    true
}

/// 能力等级族标签前缀（`物攻/魔攻/物防/魔防/速度/命中/闪避/暴击`）。
///
/// `+/-` 表示**净层数差**，只有这一族有意义；其余 buff/debuff 的 `stacks` 是**层数**。
pub fn is_stat_level_label(name: &str) -> bool {
    const PREFIXES: &[&str] = &["物攻", "魔攻", "物防", "魔防", "速度", "命中", "闪避", "暴击"];
    let n = name.trim();
    PREFIXES.iter().any(|p| n.starts_with(p))
}

/// 状态层数显示样式：`stat_level`（±净层数差）/ `stack`（层数 `×N`）。
///
/// **按「标签族 + 类别」判定，不按 `buff_type` 单一维度**：属性下降系是 `buff_type=2`（debuff），
/// 只看类别会把「物攻等级降低」错判成普通减益 ⇒ 面板显示成 `x1` 并丢掉减号
/// （2026-11-01 实机「萌化-2」；ADR-255 D3）。
pub fn status_display_style(name: &str, category: u64) -> &'static str {
    let ability_stage = category == 1 || category == 2;
    if ability_stage && is_stat_level_label(name) {
        "stat_level"
    } else {
        "stack"
    }
}

// ---- 协议 → 引擎效果归一（ADR-199）----

/// 引擎属性码（与 `buff_meta_generated::StatDelta::stat` 同源；跨端同义）。
pub const STAT_ATTACK: u8 = 1;
pub const STAT_MAGIC_ATTACK: u8 = 2;
pub const STAT_DEFENSE: u8 = 3;
pub const STAT_MAGIC_DEFENSE: u8 = 4;
pub const STAT_SPEED: u8 = 5;
pub const STAT_CRIT: u8 = 6;
pub const STAT_CRIT_RESIST: u8 = 7;

/// 属性码 → 跨端键（与引擎 `stat_name` / 前端 label 表同义）。
pub fn stat_key(stat: u8) -> &'static str {
    match stat {
        STAT_ATTACK => "attack",
        STAT_MAGIC_ATTACK => "magic_attack",
        STAT_DEFENSE => "defense",
        STAT_MAGIC_DEFENSE => "magic_defense",
        STAT_SPEED => "speed",
        STAT_CRIT => "crit",
        STAT_CRIT_RESIST => "crit_resist",
        _ => "unknown",
    }
}

/// 一条 buff 的属性增量（配置事实，非推断）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StatEffect {
    pub stat: u8,
    /// true ⇒ `value` 为万分位（1000 = 10%）；false ⇒ 原始值（速度 +10）。
    pub percent: bool,
    pub value: i32,
    /// 折算到引擎层数（能力等级每层 ±10%；速度每层 ±10）——仅供对账，不改引擎。
    pub stacks: f32,
}

/// 归一结果：主分类 + 可用的引擎对应物（缺失即 None，**不猜**）。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NormalizedBuff {
    /// `stat_stage | status | mark | trait_grant | other`。
    pub kind: &'static str,
    pub stat_effects: Vec<StatEffect>,
    /// 引擎 `StatusType` 键（poison/burn/freeze/parasite/stun/paralysis）。
    pub status: Option<&'static str>,
    /// 引擎 `MarkType` 键（wet/dragon/.../dark_surge；未识别 = "unknown"）。
    pub mark: Option<&'static str>,
    /// 可授予该 buff 的特性 id（配置 `type=2` 链路）。
    pub trait_ids: Vec<u32>,
}

/// 引擎印记键（与 `battle-core::MarkType` 同名；`unknown` = 协议是第四类但引擎无此印记）。
const MARK_KEYS: &[(&str, &str)] = &[
    ("中毒印记", "poison"),
    ("减速印记", "slow"),
    ("星陨印记", "meteor"),
    ("棘刺印记", "thorn"),
    ("湿润印记", "wet"),
    ("龙噬印记", "dragon"),
    ("蓄势印记", "charge"),
    ("风起印记", "wind"),
    ("蓄电印记", "electric"),
    ("光合印记", "photo"),
    ("攻击印记", "attack"),
    ("萌芽印记", "sprout"),
    ("降灵印记", "spirit"),
    ("暗涌印记", "dark_surge"),
    ("引电", "electric_induction"),
];

/// 引擎状态键（与 `battle-core::StatusType` 同名）。
const STATUS_KEYS: &[(&str, &str)] = &[
    ("中毒", "poison"),
    ("灼烧", "burn"),
    ("冻结", "freeze"),
    ("寄生", "parasite"),
    ("眩晕", "stun"),
    ("麻痹", "paralysis"),
];

fn match_key(name: &str, table: &[(&'static str, &'static str)]) -> Option<&'static str> {
    table
        .iter()
        .find(|(needle, _)| name.contains(needle))
        .map(|(_, key)| *key)
}

fn stat_effects_of(meta: Option<&BuffMeta>) -> Vec<StatEffect> {
    let Some(meta) = meta else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for StatDelta { stat, percent, value } in meta.deltas {
        let stacks = if *percent {
            *value as f32 / 1000.0
        } else if *stat == STAT_SPEED {
            *value as f32 / 10.0
        } else {
            0.0
        };
        out.push(StatEffect {
            stat: *stat,
            percent: *percent,
            value: *value,
            stacks,
        });
    }
    out
}

/// 协议 buff → 引擎效果（ADR-199 规则序，**首个命中即主分类**）。
///
/// 1. 名称命中印记词表 ⇒ `mark`（第四类含场地/道具，不能只靠 `buff_type=4`）；
/// 2. `buff_type=2` 且名称命中状态词表 ⇒ `status`；
/// 3. 配置带可解属性增量 ⇒ `stat_stage`；
/// 4. `buff_type=4` 或 `groupsigns` 含 26 ⇒ `mark`（引擎无对应，`mark="unknown"`）；
/// 5. 配置存在特性授予链 ⇒ `trait_grant`；
/// 6. 其余 ⇒ `other`（客户端**只记日志**，不上屏）。
///
/// `stat_effects` 恒按配置填充（即使主分类是印记/状态），供「协议 vs 引擎」对账。
pub fn normalize(buff_id: u32, category: u64) -> NormalizedBuff {
    let meta = buff_meta(buff_id);
    let name = effect_name(buff_id).unwrap_or("");
    let effective_type = if category > 0 {
        category
    } else {
        meta.map(|m| u64::from(m.buff_type)).unwrap_or(0)
    };
    let mut out = NormalizedBuff {
        kind: "other",
        stat_effects: stat_effects_of(meta),
        status: None,
        mark: None,
        trait_ids: trait_sources(buff_id).collect(),
    };
    if let Some(key) = match_key(name, MARK_KEYS) {
        out.kind = "mark";
        out.mark = Some(key);
        return out;
    }
    if effective_type == 2 {
        if let Some(key) = match_key(name, STATUS_KEYS) {
            out.kind = "status";
            out.status = Some(key);
            return out;
        }
    }
    if !out.stat_effects.is_empty() {
        out.kind = "stat_stage";
        return out;
    }
    let is_mark_bucket = effective_type == 4
        || meta
            .map(|m| m.groupsigns.contains(&26) || m.add_des == Some("印记"))
            .unwrap_or(false);
    if is_mark_bucket {
        out.kind = "mark";
        out.mark = Some("unknown");
        return out;
    }
    if !out.trait_ids.is_empty() {
        out.kind = "trait_grant";
        return out;
    }
    out
}


/// 从一帧（已解密的 proto 区）扫描全部 `BattleInsidePetInfo`。
///
/// 定位方式 = **结构判定**（非语义猜测）：某条子消息同时满足
/// ① `f1` 为本局簇 id（1..=9999）；② 含 `f5` 且子项 `f2` 落在 buff id 命名空间，
/// 或含 `f8` 且子项 `f25` ∈ 技能位枚举、`f1|f39` ≥ 技能 id 下限。
/// 命中即按 `BattleInsidePetInfo` 解析，且**不再向下递归**（其子消息无需再找）。
pub fn extract_pet_buffs(payload: &[u8], msg_type: Option<u16>) -> BuffScan {
    let Some(msg_type) = msg_type else {
        return BuffScan {
            applicable: false,
            pets: Vec::new(),
            weather: None,
            note: "msg_type 缺失".to_string(),
        };
    };
    if !SCAN_MSG_TYPES.contains(&msg_type) {
        return BuffScan {
            applicable: false,
            pets: Vec::new(),
            weather: None,
            note: format!("非扫描帧型（msg_type=0x{msg_type:x}）"),
        };
    }
    // 天气初始化只在开局帧（0x1316 f13/f19）；变化帧由 perform f29 走 `apply_perform`。
    let weather = if msg_type == 0x1316 {
        parse_init_weather(payload)
    } else {
        None
    };
    let mut found: Vec<PetBuffSnapshot> = Vec::new();
    scan_block(payload, 0, &mut found);
    if found.is_empty() {
        return BuffScan {
            applicable: true,
            pets: Vec::new(),
            weather,
            note: "本帧无 battle_inside_pet_info（正常：并非每帧都带状态）".to_string(),
        };
    }
    // 同帧去重：后出现的容器更新（data_update 通常在变化事件之后）。
    let mut by_pet: BTreeMap<u64, PetBuffSnapshot> = BTreeMap::new();
    for snap in found {
        by_pet.insert(snap.pet_id, snap);
    }
    BuffScan {
        applicable: true,
        pets: by_pet.into_values().collect(),
        weather,
        note: String::new(),
    }
}

/// `0x1316` 顶层天气（`f13 weather_id` / `f19 weather_expire_round`；ADR-199 §3）。
fn parse_init_weather(payload: &[u8]) -> Option<WeatherState> {
    let w = walk_proto(payload, 0, payload.len()).ok()?;
    let weather_id = first_varint(&w, 13)?;
    let expire_round = first_varint(&w, 19);
    Some(WeatherState {
        weather_id,
        key: weather_key(weather_id),
        expire_round,
        source: "init",
    })
}

fn scan_block(block: &[u8], depth: usize, out: &mut Vec<PetBuffSnapshot>) {
    if depth > MAX_DEPTH || block.is_empty() {
        return;
    }
    let Ok(w) = walk_proto(block, 0, block.len()) else {
        return;
    };
    if looks_like_inside_pet_info(&w) {
        out.push(parse_inside_pet_info(&w));
        return;
    }
    for value in &w.values {
        if let WireValue::Bytes(child) = value {
            scan_block(child, depth + 1, out);
        }
    }
}

fn looks_like_inside_pet_info(w: &WalkResult) -> bool {
    let Some(pet_id) = first_varint(w, F_PET_ID) else {
        return false;
    };
    if pet_id == 0 || pet_id > 9_999 {
        return false;
    }
    has_buff_children(w) || has_skill_rows(w)
}

fn has_buff_children(w: &WalkResult) -> bool {
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.0 != F_BUFFS || field.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(child) = value else { continue };
        let Ok(cw) = walk_proto(child, 0, child.len()) else {
            continue;
        };
        if let Some(id) = first_varint(&cw, F_BUFF_ID) {
            if (BUFF_ID_MIN..=BUFF_ID_MAX).contains(&id) {
                return true;
            }
        }
    }
    false
}

fn has_skill_rows(w: &WalkResult) -> bool {
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.0 != F_SKILL_ROUND || field.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(child) = value else { continue };
        let Ok(cw) = walk_proto(child, 0, child.len()) else {
            continue;
        };
        let pos = first_varint(&cw, F_SKILL_POS);
        let id = first_varint(&cw, F_SKILL_ID).or_else(|| first_varint(&cw, 1));
        let pos_ok = matches!(pos, Some(p) if matches!(p, 1 | 2 | 3 | 4 | 10 | 11 | 12 | 13));
        if pos_ok && matches!(id, Some(v) if v >= SKILL_ID_MIN) {
            return true;
        }
    }
    false
}

fn parse_inside_pet_info(w: &WalkResult) -> PetBuffSnapshot {
    let pet_id = first_varint(w, F_PET_ID).unwrap_or(0);
    let full = has_skill_rows(w);
    let mut entries = Vec::new();
    let mut trait_id = None;
    let mut state_bits = Vec::new();
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        match (*field, value) {
            (f, WireValue::Bytes(child)) if f.0 == F_BUFFS && f.1 == WIRE_LENGTH_DELIMITED => {
                if let Some(entry) = parse_buff_entry(child) {
                    entries.push(entry);
                }
            }
            (f, WireValue::Bytes(child)) if f.0 == F_SKILL_ROUND && f.1 == WIRE_LENGTH_DELIMITED => {
                if trait_id.is_none() {
                    trait_id = parse_trait_id(child);
                }
            }
            (f, WireValue::Varint(v)) if f.0 == F_STATE_BITS && f.1 == WIRE_VARINT => {
                state_bits.push(u64::try_from(*v).unwrap_or(0));
            }
            _ => {}
        }
    }
    PetBuffSnapshot {
        pet_id,
        full,
        entries,
        trait_id,
        state_bits,
    }
}

/// 解析一条 `BattleBuffInfo`；无 buff_id ⇒ `None`（条目不完整不猜）。
///
/// `del_flag`（f30）= true 表示该条已删除：快照里直接跳过（删除由增量事件负责）。
pub fn parse_buff_entry(block: &[u8]) -> Option<BuffEntry> {
    let w = walk_proto(block, 0, block.len()).ok()?;
    let mut entry = BuffEntry {
        stacks: 1,
        ..BuffEntry::default()
    };
    let mut has_id = false;
    let mut deleted = false;
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        let WireValue::Varint(raw) = value else {
            continue;
        };
        if field.1 != WIRE_VARINT {
            continue;
        }
        let v = u64::try_from(*raw).unwrap_or(0);
        match field.0 {
            F_BUFF_CASTER => entry.caster_id = Some(v),
            F_BUFF_ID => {
                entry.buff_id = v;
                has_id = true;
            }
            F_BUFF_APPEND_ROUND => entry.append_round = Some(v),
            F_BUFF_STACK => entry.stacks = i64::try_from(v).unwrap_or(i64::MAX),
            F_BUFF_TYPE => entry.category = v,
            F_BUFF_HIDDEN => entry.hidden = v != 0,
            F_BUFF_DEL_FLAG => deleted = v != 0,
            F_BUFF_LEFT_ROUND => entry.left_round = Some(v),
            _ => {}
        }
    }
    if !has_id || entry.buff_id == 0 || deleted {
        return None;
    }
    Some(entry)
}

/// 从 `PetSkillRoundData` 判特性行（`f3=2` 且 `f25=12`）⇒ 返回特性 id。
fn parse_trait_id(block: &[u8]) -> Option<u64> {
    let w = walk_proto(block, 0, block.len()).ok()?;
    let mut skill_type: Option<u64> = None;
    let mut pos: Option<u64> = None;
    let mut id: Option<u64> = None;
    let mut alt: Option<u64> = None;
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        let WireValue::Varint(raw) = value else {
            continue;
        };
        if field.1 != WIRE_VARINT {
            continue;
        }
        let v = u64::try_from(*raw).unwrap_or(0);
        match field.0 {
            1 => id = Some(v),
            F_SKILL_TYPE => skill_type = Some(v),
            F_SKILL_POS => pos = Some(v),
            F_SKILL_ID => alt = Some(v),
            _ => {}
        }
    }
    if skill_type != Some(SKILL_TYPE_FEATURE) || pos != Some(SKILL_POS_FEATURE) {
        return None;
    }
    let raw = alt.or(id)?;
    // 与 `faint::parse_pet_skill_round` 同口径：×100 编码归一。
    Some(if raw >= 100_000_000 { raw / 100 } else { raw })
}

fn first_varint(w: &WalkResult, field_no: u32) -> Option<u64> {
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.0 != field_no || field.1 != WIRE_VARINT {
            continue;
        }
        if let WireValue::Varint(v) = value {
            return Some(u64::try_from(*v).unwrap_or(0));
        }
    }
    None
}

// ---- 账本 ----

/// 跨帧 buff 账本（键 = 本局簇 id）。ADR-198 D1：三端共用这一份实现。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BuffLedger {
    pets: BTreeMap<u64, PetBuffs>,
    /// ADR-199：天气真值（0x1316 初始化 / perform f29 变化；**不是 buff**）。
    weather: Option<WeatherState>,
}

impl BuffLedger {
    pub fn new() -> Self {
        Self::default()
    }

    /// 新局 epoch：清空全部（换钥 / 0x3bc 新局边界调用）。
    pub fn reset(&mut self) {
        self.pets.clear();
        self.weather = None;
    }

    pub fn is_empty(&self) -> bool {
        self.pets.is_empty()
    }

    /// 应用天气真值（ADR-199；来源 `init`/`change` 由调用方给）。
    pub fn apply_weather(&mut self, weather: WeatherState) {
        self.weather = Some(weather);
    }

    /// 当前天气（None = 尚未观测）。
    pub fn weather(&self) -> Option<&WeatherState> {
        self.weather.as_ref()
    }

    pub fn pet(&self, pet_id: u64) -> Option<&PetBuffs> {
        self.pets.get(&pet_id)
    }

    pub fn pets(&self) -> impl Iterator<Item = &PetBuffs> {
        self.pets.values()
    }

    /// 应用一帧快照：`full` ⇒ 整组替换；否则按 buff_id upsert。
    pub fn apply_snapshot(&mut self, snap: &PetBuffSnapshot) -> usize {
        if snap.pet_id == 0 {
            return 0;
        }
        let pet = self.pets.entry(snap.pet_id).or_default();
        pet.pet_id = snap.pet_id;
        if snap.full {
            pet.entries.clear();
        }
        let mut touched = 0usize;
        for entry in &snap.entries {
            if entry.stacks <= 0 {
                pet.entries.remove(&entry.buff_id);
            } else {
                pet.entries.insert(entry.buff_id, entry.clone());
            }
            touched += 1;
        }
        if let Some(trait_id) = snap.trait_id {
            pet.trait_id = Some(trait_id);
        }
        if !snap.state_bits.is_empty() {
            pet.state_bits = snap.state_bits.clone();
        }
        touched
    }

    /// 应用一条增量（`BuffChangeType` 三态）。返回是否真的改动了账本。
    pub fn apply_change(
        &mut self,
        pet_id: u64,
        buff_id: u64,
        op: u64,
        info: Option<&BuffEntry>,
    ) -> bool {
        if pet_id == 0 || buff_id == 0 {
            return false;
        }
        let pet = self.pets.entry(pet_id).or_default();
        pet.pet_id = pet_id;
        match op {
            CHANGE_REMOVE => pet.entries.remove(&buff_id).is_some(),
            CHANGE_ADD | CHANGE_CHANGE => {
                let mut entry = info.cloned().unwrap_or(BuffEntry {
                    buff_id,
                    stacks: 1,
                    ..BuffEntry::default()
                });
                if entry.buff_id == 0 {
                    entry.buff_id = buff_id;
                }
                if entry.stacks <= 0 {
                    return pet.entries.remove(&buff_id).is_some();
                }
                pet.entries.insert(buff_id, entry);
                true
            }
            // 未知 op：不动账本、不猜（调用方以计数观测）。
            _ => false,
        }
    }

    /// 应用一帧表演事件里的 `et=2` 增量（`buff_change`）。
    ///
    /// 只处理 `change_type` 明确的事件；`buff_info` 缺失时按「层数 1」记入（协议未给层数，
    /// 属既有近似，见 ADR-198 §6）。
    pub fn apply_perform(&mut self, events: &[PerformEvent]) -> usize {
        let mut applied = 0usize;
        for event in events {
            // ADR-199：天气变化（f29）→ 账本天气（任意 et；同帧多条取最后一条）。
            if let Some(w) = event.weather.as_ref() {
                self.weather = Some(WeatherState {
                    weather_id: w.weather_id,
                    key: weather_key(w.weather_id),
                    expire_round: w.expire_round.filter(|round| *round > 0),
                    source: "change",
                });
            }
            if event.event_type != 2 {
                continue;
            }
            let Some(effect) = event.effect.as_ref() else {
                continue;
            };
            let Some(op) = effect.change_type else {
                continue;
            };
            let Some(target) = effect.target else {
                continue;
            };
            let info = effect.buff.as_ref().map(|b| BuffEntry {
                buff_id: b.buff_id,
                stacks: b.stacks,
                category: b.category.unwrap_or(0),
                left_round: b.left_round,
                hidden: b.hidden,
                append_round: b.append_round,
                caster_id: effect.actor,
            });
            // 键以 `buff_info.buff_id` 为准（协议同源；若两者不一致，以携带层数/分类的
            // 那份为准，避免同一条 buff 出现两个键），缺失时回落 effect_id。
            let key = info
                .as_ref()
                .map(|i| i.buff_id)
                .filter(|id| *id > 0)
                .unwrap_or(effect.effect_id);
            if self.apply_change(target, key, op, info.as_ref()) {
                applied += 1;
            }
        }
        applied
    }

    /// 跨端 JSON 契约（ADR-198 §4）。字段缺失一律省略；无命名的 buff 不填占位名。
    pub fn to_json(&self) -> String {
        let pets: Vec<serde_json::Value> = self
            .pets
            .values()
            .filter(|pet| !pet.entries.is_empty() || pet.trait_id.is_some())
            .map(|pet| {
                let buffs: Vec<serde_json::Value> = pet
                    .entries
                    .values()
                    .map(|entry| {
                        let mut row = serde_json::json!({
                            "buffId": entry.buff_id,
                            "category": category_name(entry.category),
                            "categoryCode": entry.category,
                            "stacks": entry.stacks,
                            "hidden": entry.hidden,
                        });
                        let map = row.as_object_mut();
                        if let Some(map) = map {
                            // ADR-255 D3：显示策略与显示样式随行下发（单源，跨端同名同义）。
                            // `displayable=false` 的条目由消费端整条丢弃（含道具/内部跟踪器）。
                            let display_name = effect_name(u32::try_from(entry.buff_id).unwrap_or(0))
                                .unwrap_or_default();
                            map.insert(
                                "displayable".to_string(),
                                serde_json::Value::from(is_displayable_status(
                                    &display_name,
                                    entry.category,
                                )),
                            );
                            map.insert(
                                "displayStyle".to_string(),
                                serde_json::Value::from(status_display_style(
                                    &display_name,
                                    entry.category,
                                )),
                            );
                            if !display_name.is_empty() {
                                map.insert("name".to_string(), serde_json::Value::from(display_name));
                            }
                            if let Some(left) = entry.left_round {
                                map.insert("leftRound".to_string(), serde_json::Value::from(left));
                            }
                            if let Some(append) = entry.append_round {
                                map.insert("appendRound".to_string(), serde_json::Value::from(append));
                            }
                            if let Some(caster) = entry.caster_id {
                                map.insert("casterId".to_string(), serde_json::Value::from(caster));
                            }
                            // ADR-199：协议 → 引擎效果归一（分类 + 属性增量 + 特性授予链）。
                            let norm = normalize(
                                u32::try_from(entry.buff_id).unwrap_or(0),
                                entry.category,
                            );
                            map.insert(
                                "kind".to_string(),
                                serde_json::Value::from(norm.kind),
                            );
                            if !norm.stat_effects.is_empty() {
                                let effects: Vec<serde_json::Value> = norm
                                    .stat_effects
                                    .iter()
                                    .map(|effect| {
                                        serde_json::json!({
                                            "stat": stat_key(effect.stat),
                                            "percent": effect.percent,
                                            "value": effect.value,
                                            "stacks": effect.stacks,
                                        })
                                    })
                                    .collect();
                                map.insert(
                                    "statEffects".to_string(),
                                    serde_json::Value::from(effects),
                                );
                            }
                            if let Some(status) = norm.status {
                                map.insert(
                                    "status".to_string(),
                                    serde_json::Value::from(status),
                                );
                            }
                            if let Some(mark) = norm.mark {
                                map.insert("mark".to_string(), serde_json::Value::from(mark));
                            }
                            if !norm.trait_ids.is_empty() {
                                let traits: Vec<serde_json::Value> = norm
                                    .trait_ids
                                    .iter()
                                    .map(|trait_id| {
                                        let id32 = *trait_id;
                                        let name = skill_name_extra(id32)
                                            .or_else(|| effect_name(id32))
                                            .unwrap_or("");
                                        serde_json::json!({ "id": trait_id, "name": name })
                                    })
                                    .collect();
                                map.insert(
                                    "traitSources".to_string(),
                                    serde_json::Value::from(traits),
                                );
                            }
                        }
                        row
                    })
                    .collect();
                let mut row = serde_json::json!({
                    "petId": pet.pet_id,
                    "buffs": buffs,
                });
                if let Some(map) = row.as_object_mut() {
                    if let Some(trait_id) = pet.trait_id {
                        map.insert("traitId".to_string(), serde_json::Value::from(trait_id));
                        let id32 = u32::try_from(trait_id).unwrap_or(0);
                        if let Some(name) =
                            skill_name_extra(id32).or_else(|| effect_name(id32))
                        {
                            map.insert(
                                "traitName".to_string(),
                                serde_json::Value::from(name),
                            );
                        }
                    }
                    if !pet.state_bits.is_empty() {
                        map.insert(
                            "stateBits".to_string(),
                            serde_json::Value::from(pet.state_bits.clone()),
                        );
                    }
                }
                row
            })
            .collect();
        // ADR-199：诊断面（**只进日志，不上屏**）——引擎无法对应的 buff id 汇总给客户端记录。
        let unmapped: Vec<u64> = self
            .pets
            .values()
            .flat_map(|pet| pet.entries.values())
            .filter(|entry| {
                let id = u32::try_from(entry.buff_id).unwrap_or(0);
                effect_name(id).is_none() || normalize(id, entry.category).kind == "other"
            })
            .map(|entry| entry.buff_id)
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        let mut out = serde_json::json!({
            "rev": 1,
            "pets": pets,
            "diagnostics": {
                "unmappedCount": unmapped.len(),
                // 日志用途只带前 20 个 id；完整集合按需扩展（避免大包）。
                "unmappedIds": unmapped.iter().take(20).copied().collect::<Vec<_>>(),
            },
        });
        if let Some(map) = out.as_object_mut() {
            if let Some(weather) = self.weather.as_ref() {
                map.insert(
                    "weather".to_string(),
                    serde_json::json!({
                        "id": weather.weather_id,
                        "key": weather.key,
                        "expireRound": weather.expire_round,
                        "source": weather.source,
                    }),
                );
            }
        }
        out.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::faint::{PerformBuffInfo, PerformEffect};

    // ---- 最小 protobuf 编码器（测试专用）----

    fn enc_varint(mut v: u64) -> Vec<u8> {
        let mut out = Vec::new();
        loop {
            let mut byte = (v & 0x7f) as u8;
            v >>= 7;
            if v != 0 {
                byte |= 0x80;
            }
            out.push(byte);
            if v == 0 {
                break;
            }
        }
        out
    }

    fn tag(field: u32, wire: u8) -> Vec<u8> {
        enc_varint(((field as u64) << 3) | u64::from(wire))
    }

    fn vi(field: u32, v: u64) -> Vec<u8> {
        let mut out = tag(field, WIRE_VARINT);
        out.extend(enc_varint(v));
        out
    }

    fn ld(field: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = tag(field, WIRE_LENGTH_DELIMITED);
        out.extend(enc_varint(payload.len() as u64));
        out.extend_from_slice(payload);
        out
    }

    fn buff_block(id: u64, stack: u64, category: u64, left: u64) -> Vec<u8> {
        let mut b = vi(F_BUFF_ID, id);
        b.extend(vi(F_BUFF_STACK, stack));
        b.extend(vi(F_BUFF_TYPE, category));
        b.extend(vi(F_BUFF_LEFT_ROUND, left));
        b
    }

    fn skill_row(id: u64, skill_type: u64, pos: u64) -> Vec<u8> {
        let mut b = vi(F_SKILL_ID, id);
        b.extend(vi(F_SKILL_TYPE, skill_type));
        b.extend(vi(F_SKILL_POS, pos));
        b
    }

    fn inside_pet(pet_id: u64, buffs: &[Vec<u8>], rows: &[Vec<u8>], state_bits: &[u64]) -> Vec<u8> {
        let mut b = vi(F_PET_ID, pet_id);
        for buff in buffs {
            b.extend(ld(F_BUFFS, buff));
        }
        for row in rows {
            b.extend(ld(F_SKILL_ROUND, row));
        }
        for bit in state_bits {
            b.extend(vi(F_STATE_BITS, *bit));
        }
        b
    }

    /// 帧体 = f1.cmd{ f2.perform_info[] } 的简化：直接包两层，验证递归扫描。
    fn frame_with(pets: &[Vec<u8>]) -> Vec<u8> {
        let mut info = Vec::new();
        for pet in pets {
            // 模拟 data_update → pet → battle_inside_pet_info 三层嵌套
            let pet_info = ld(1, pet);
            let update = ld(3, &pet_info);
            info.extend(ld(44, &update));
        }
        ld(2, &info)
    }

    #[test]
    fn scan_finds_pet_buffs_and_trait() {
        let pet = inside_pet(
            1,
            &[buff_block(20_011_528, 5, 3, 999)],
            &[skill_row(200_257, SKILL_TYPE_FEATURE, SKILL_POS_FEATURE)],
            &[4_196_641, 1024],
        );
        let frame = frame_with(&[pet]);
        let scan = extract_pet_buffs(&frame, Some(0x1324));
        assert!(scan.applicable);
        assert_eq!(scan.pets.len(), 1);
        let snap = &scan.pets[0];
        assert_eq!(snap.pet_id, 1);
        assert!(snap.full, "带技能栏 ⇒ 完整信息");
        assert_eq!(snap.trait_id, Some(200_257));
        assert_eq!(snap.state_bits, vec![4_196_641, 1024]);
        assert_eq!(snap.entries.len(), 1);
        assert_eq!(snap.entries[0].stacks, 5);
        assert_eq!(snap.entries[0].category, 3);
        assert_eq!(snap.entries[0].left_round, Some(999));
    }

    #[test]
    fn scan_skips_non_scan_msg_type() {
        let scan = extract_pet_buffs(&frame_with(&[]), Some(0x132c));
        assert!(!scan.applicable);
        assert!(scan.pets.is_empty());
    }

    #[test]
    fn snapshot_full_replaces_entries() {
        let mut ledger = BuffLedger::new();
        ledger.apply_snapshot(&PetBuffSnapshot {
            pet_id: 1,
            full: true,
            entries: vec![
                BuffEntry { buff_id: 20_010_010, stacks: 1, category: 1, ..Default::default() },
                BuffEntry { buff_id: 20_010_011, stacks: 2, category: 1, ..Default::default() },
            ],
            trait_id: Some(200_257),
            state_bits: vec![],
        });
        assert_eq!(ledger.pet(1).map(|p| p.entries.len()), Some(2));
        // 完整快照只带一条 ⇒ 另一条被替换掉（卸下/驱散的真值）
        ledger.apply_snapshot(&PetBuffSnapshot {
            pet_id: 1,
            full: true,
            entries: vec![BuffEntry { buff_id: 20_010_010, stacks: 1, category: 1, ..Default::default() }],
            trait_id: None,
            state_bits: vec![],
        });
        assert_eq!(ledger.pet(1).map(|p| p.entries.len()), Some(1));
        assert_eq!(ledger.pet(1).and_then(|p| p.trait_id), Some(200_257), "无特性行不覆盖已得特性");
    }

    #[test]
    fn change_add_remove_and_zero_stack() {
        let mut ledger = BuffLedger::new();
        let info = BuffEntry {
            buff_id: 20_070_011,
            stacks: 3,
            category: 4,
            left_round: Some(12),
            ..Default::default()
        };
        assert!(ledger.apply_change(401, 20_070_011, CHANGE_ADD, Some(&info)));
        assert_eq!(ledger.pet(401).map(|p| p.entries.len()), Some(1));
        // REMOVE 三态
        assert!(ledger.apply_change(401, 20_070_011, CHANGE_REMOVE, None));
        assert_eq!(ledger.pet(401).map(|p| p.entries.len()), Some(0));
        // 层数归零 = 删除
        let zero = BuffEntry { stacks: 0, ..info.clone() };
        ledger.apply_change(401, 20_070_011, CHANGE_ADD, Some(&info));
        assert!(ledger.apply_change(401, 20_070_011, CHANGE_CHANGE, Some(&zero)));
        assert_eq!(ledger.pet(401).map(|p| p.entries.len()), Some(0));
        // 未知 op 不改账本
        assert!(!ledger.apply_change(401, 20_070_011, 9, Some(&info)));
    }

    #[test]
    fn apply_perform_reads_buff_info() {
        let mut ledger = BuffLedger::new();
        let events = vec![PerformEvent {
            event_type: 2,
            index: 1,
            ordinal: 1,
            packet_index: 7,
            skill_id: None,
            actor_slot: None,
            actor_side: None,
            actor_player_id: None,
            target_side: None,
            target_cluster: None,
            dead: None,
            sync: Vec::new(),
            effect: Some(PerformEffect {
                effect_id: 20_011_528,
                change_type: Some(CHANGE_ADD),
                effect_base: None,
                actor: Some(4),
                target: Some(4),
                buff: Some(PerformBuffInfo {
                    buff_id: 20_011_528,
                    stacks: 5,
                    category: Some(3),
                    left_round: Some(999),
                    hidden: false,
                    append_round: Some(2),
                }),
                perform_type: None,
            }),
            change: None,
            pet_id: None,
            skill_bar: Vec::new(),
            weather: None,
            revive: None,
            supply: None,
            resonance: None,
        }];
        assert_eq!(ledger.apply_perform(&events), 1);
        let entry = ledger.pet(4).and_then(|p| p.entries.get(&20_011_528)).cloned();
        let entry = entry.expect("et=2 buff_info 应入账");
        assert_eq!(entry.stacks, 5);
        assert_eq!(entry.caster_id, Some(4));
        assert_eq!(entry.append_round, Some(2));
    }

    #[test]
    fn to_json_contract() {
        let mut ledger = BuffLedger::new();
        ledger.apply_snapshot(&PetBuffSnapshot {
            pet_id: 4,
            full: true,
            entries: vec![BuffEntry {
                buff_id: 20_070_011,
                stacks: 2,
                category: 4,
                left_round: Some(999),
                hidden: false,
                append_round: Some(1),
                caster_id: Some(4),
            }],
            trait_id: Some(200_257),
            state_bits: vec![1024],
        });
        let json: serde_json::Value = serde_json::from_str(&ledger.to_json()).expect("合法 JSON");
        assert_eq!(json["rev"], 1);
        let pet = &json["pets"][0];
        assert_eq!(pet["petId"], 4);
        assert_eq!(pet["traitId"], 200_257);
        assert_eq!(pet["traitName"], "恶魔的晚宴");
        assert_eq!(pet["buffs"][0]["buffId"], 20_070_011);
        assert_eq!(pet["buffs"][0]["name"], "中毒印记");
        assert_eq!(pet["buffs"][0]["category"], "mark");
        assert_eq!(pet["buffs"][0]["stacks"], 2);
        assert_eq!(pet["buffs"][0]["leftRound"], 999);
    }

    /// ADR-199：能力等级 buff → 引擎 StatStage（配置 buffbase 属性增量，非名称推断）。
    #[test]
    fn normalize_stat_stage_from_buffbase() {
        let norm = normalize(20_010_010, 1); // 物攻等级提升
        assert_eq!(norm.kind, "stat_stage");
        let effect = norm.stat_effects.first().expect("应带属性增量");
        assert_eq!(effect.stat, STAT_ATTACK);
        assert!(effect.percent);
        assert_eq!(effect.value, 1000); // 万分位 1000 = 10%
        assert!((effect.stacks - 1.0).abs() < f32::EPSILON, "10% = 1 层");
    }

    /// 印记优先于属性增量（减速印记既有速度-10 也属第四类）。
    #[test]
    fn normalize_mark_wins_and_status_maps() {
        let mark = normalize(20_070_011, 4); // 中毒印记
        assert_eq!(mark.kind, "mark");
        assert_eq!(mark.mark, Some("poison"));
        let status = normalize(20_070_010, 2); // 中毒（非印记）
        assert_eq!(status.kind, "status");
        assert_eq!(status.status, Some("poison"));
    }

    /// 特性授予链（配置 `type=2 skill_result.effect_id` → 运行时 buff）。
    #[test]
    fn normalize_trait_grant_chain() {
        let norm = normalize(20_460_040, 3); // 恶魔的晚宴（特性 200257 的授予 buff）
        assert!(
            norm.trait_ids.contains(&200_257),
            "应能从配置反查出授予特性：{:?}",
            norm.trait_ids
        );
    }

    #[test]
    fn weather_key_mapping_keeps_unknown_raw() {
        assert_eq!(weather_key(1), Some("none")); // 晴天
        assert_eq!(weather_key(4), Some("rain")); // 大雨
        assert_eq!(weather_key(6), Some("sandstorm"));
        assert_eq!(weather_key(14), Some("thunder"));
        assert_eq!(weather_key(99), None, "未建模值不猜");
    }

    #[test]
    fn ledger_json_carries_normalized_and_weather() {
        let mut ledger = BuffLedger::new();
        ledger.apply_snapshot(&PetBuffSnapshot {
            pet_id: 1,
            full: true,
            entries: vec![BuffEntry {
                buff_id: 20_010_010,
                stacks: 2,
                category: 1,
                ..Default::default()
            }],
            trait_id: None,
            state_bits: vec![],
        });
        ledger.apply_weather(WeatherState {
            weather_id: 4,
            key: weather_key(4),
            expire_round: Some(50),
            source: "init",
        });
        let json: serde_json::Value = serde_json::from_str(&ledger.to_json()).expect("合法 JSON");
        assert_eq!(json["weather"]["id"], 4);
        assert_eq!(json["weather"]["key"], "rain");
        assert_eq!(json["weather"]["expireRound"], 50);
        let buff = &json["pets"][0]["buffs"][0];
        assert_eq!(buff["kind"], "stat_stage");
        assert_eq!(buff["statEffects"][0]["stat"], "attack");
        assert_eq!(buff["statEffects"][0]["stacks"], 1.0);
        assert_eq!(json["diagnostics"]["unmappedCount"], 0);
    }

    #[test]
    fn init_weather_fields_are_anchored() {
        // 0x1316 顶层：f13 weather_id / f19 weather_expire_round（ADR-199 §2.4）。
        let mut frame = vi(13, 4);
        frame.extend(vi(19, 50));
        let scan = extract_pet_buffs(&frame, Some(0x1316));
        let weather = scan.weather.expect("应解出天气");
        assert_eq!(weather.weather_id, 4);
        assert_eq!(weather.key, Some("rain"));
        assert_eq!(weather.expire_round, Some(50));
        assert_eq!(weather.source, "init");
    }

    #[test]
    fn perform_weather_change_updates_ledger() {
        let events = vec![PerformEvent {
            event_type: 29,
            index: 1,
            ordinal: 1,
            packet_index: 3,
            skill_id: Some(7_010_060),
            actor_slot: None,
            actor_side: None,
            actor_player_id: None,
            target_side: None,
            target_cluster: None,
            dead: None,
            sync: Vec::new(),
            effect: None,
            change: None,
            pet_id: None,
            skill_bar: Vec::new(),
            weather: Some(crate::faint::PerfWeather {
                weather_id: 14,
                expire_round: Some(8),
            }),
            revive: None,
            supply: None,
            resonance: None,
        }];
        let mut ledger = BuffLedger::new();
        ledger.apply_perform(&events);
        let weather = ledger.weather().expect("变化帧应落账");
        assert_eq!(weather.key, Some("thunder"));
        assert_eq!(weather.expire_round, Some(8));
        assert_eq!(weather.source, "change");
    }

    #[test]
    fn category_names_are_stable() {        assert_eq!(category_name(1), "stat_buff");
        assert_eq!(category_name(2), "debuff");
        assert_eq!(category_name(3), "buff");
        assert_eq!(category_name(4), "mark");
        assert_eq!(category_name(5), "special_stack");
        assert_eq!(category_name(0), "unknown");
    }

    /// 2026-11-04（CORR-BATTLE-052 续）：显示口径按族判定——增益 / 印记 / 特殊叠加
    /// **有名字就上屏**，只有内部跟踪器 / 属性标记 / 免疫 / 能力等级不上屏。
    /// 用户第二轮澄清：「印记是需要上屏的（湿润/毒/光合印记）；不上屏的是属性标记、免疫。」
    #[test]
    fn displayable_status_follows_family_rules() {
        // 增益（伊兰亚龙实机报障：吃到的增益一个都没上屏）⇒ 上屏。
        assert!(is_displayable_status("助燃", 3));
        // 印记（用户原话要上屏）⇒ 上屏。
        assert!(is_displayable_status("火系印记", 4));
        assert!(is_displayable_status("湿润印记", 4));
        assert!(is_displayable_status("毒印记", 4));
        assert!(is_displayable_status("光合印记", 4));
        // 特殊叠加有名字 ⇒ 上屏。
        assert!(is_displayable_status("浪潮", 5));
        // debuff 仍上屏（含属性下降，category=2 属减益桶）。
        assert!(is_displayable_status("中毒", 2));
        assert!(is_displayable_status("物攻等级降低", 2));
        // 白名单特性（category=3 属增益桶）⇒ 自然放行。
        assert!(is_displayable_status("浸润", 3));
        assert!(is_displayable_status("最好的伙伴", 3));
        // 噪音族：属性标记 `…系标记` / 免疫计数 ⇒ 不上屏。
        assert!(!is_displayable_status("火系标记", 4));
        assert!(!is_displayable_status("翼系标记", 4));
        assert!(!is_displayable_status("免疫", 3));
        assert!(!is_displayable_status("免疫次数", 3));
        // 能力等级（category=1 = stat_buff）⇒ 不上屏（由净层数 ±N 单列，避免重复）。
        assert!(!is_displayable_status("物攻", 1));
        // 内部跟踪器 / 空名 / 单字名 ⇒ 不上屏。
        assert!(!is_displayable_status("光", 3));
        assert!(!is_displayable_status("Watcher", 3));
        assert!(!is_displayable_status("印记碎片", 4));
        assert!(!is_displayable_status("", 2));
    }

    /// ADR-255 D3：显示样式按「标签族 + 类别」，不按 `buff_type` 单一维度。
    #[test]
    fn display_style_splits_stat_level_from_stack() {
        // 属性下降是 buff_type=2（debuff），仍须判为能力等级族（旧实现此处丢减号）。
        assert_eq!(status_display_style("物攻等级降低", 2), "stat_level");
        assert_eq!(status_display_style("物攻等级提升", 1), "stat_level");
        assert_eq!(status_display_style("速度等级降低", 2), "stat_level");
        // 非能力等级族 ⇒ 层数。
        assert_eq!(status_display_style("萌化", 2), "stack");
        assert_eq!(status_display_style("中毒", 2), "stack");
        assert_eq!(status_display_style("浸润", 3), "stack");
        // 印记/特殊叠加即使名字像能力等级，也不走 ±（类别闸）。
        assert_eq!(status_display_style("物攻印记", 4), "stack");
    }

    #[test]
    fn internal_effect_names_are_recognised() {
        assert!(is_internal_effect_name("光"));
        assert!(is_internal_effect_name("  "));
        assert!(is_internal_effect_name("Watcher"));
        assert!(!is_internal_effect_name("浸润"));
        assert!(!is_internal_effect_name("中毒"));
    }
}
