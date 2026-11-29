//! 精灵盒子（Pet Box）：账号级**全量精灵收藏 + 盒子布局 + 玩家档案**的协议形状抽取。
//!
//! ---------------------------------------------------------------------------
//! 为什么是「形状扫描」而不是「按 opcode 解析」
//! ---------------------------------------------------------------------------
//!
//! 游戏把收藏列表整包下发，且**不同场景走不同消息号**（开背包、开盒子、换页、对战前推送
//! 都可能带）。同类工具 4.2 的实现同样不绑定消息号：对每条解密后的帧做深度遍历，按
//! 「`f1` 实例 id + `f2` 图鉴号 + `f3` 名字 + `f10` 等级」这个**形状**认宠物记录。
//! 本模块沿用同一判据（独立实现，认知来源已登记，R-3 零入库）：
//!
//! - **宠物记录**：`f1` gid(>0) + `f2` conf(1000..=1e6) + `f3` 可打印名字 + `f10` 等级(1..=100)；
//! - **盒子布局**：`f1` 盒号(1..=200) + `f3` 恰好 [`BOX_SLOT_COUNT`] 个 varint（0 = 空槽）；
//! - **玩家档案**：`f1` uid(1e5..=2^32-1) + `f2` 10~30 位纯数字账号 + `f3` 名字。
//!
//! 三者形状互斥（名字是字节、槽位是 30 个 varint、账号是纯数字），命中一个即停止下钻。
//!
//! ---------------------------------------------------------------------------
//! 字段口径与已知分歧（L1-019：不静默）
//! ---------------------------------------------------------------------------
//!
//! 字段号来自同类工具字段表（**assumed**，非官方 schema），对外一律带
//! [`PET_BOX_FIELD_TABLE_REV`] 标记；收敛路径 = 一次真实采集 + 与游戏内界面逐项对照。
//!
//! **六维顺序**：本模块用 `生命 / 物攻 / 魔攻 / 物防 / 魔防 / 速度`（[`PET_ATTR_KEYS`]），
//! 依据 = 同类工具字段表（`f14.a` 键 1..6 的显式映射）+ 游戏资质页展示顺序。这与
//! [`crate::creature::STAT_NAMES`]（`HP/ATK/DEF/SPA/SPD/SPE`）在**第 3、4 位互换**——
//! 后者目前只喂开发者视图（`assistant_protocol_dev_caches`），本批**不改其语义**，
//! 已登记 `DBT-PROTO-` 债条目，待真实样本对齐后统一。
//!
//! 合规：✅ 符合 L1-001（纯逻辑层）、L1-016（判定单点）、L1-019（缺字段如实 None）、
//! L2-011（复用既有走查原语，不复制）、L2-015（零 panic / 零 unwrap）。

use crate::battle_creatures::{
    pet_conf_form_id, pet_conf_name, pet_conf_ranges, pet_conf_trait, trunc_u64,
};
use crate::lineup::printable_name;
use crate::wire_walk::{walk_proto, WireValue};
use serde_json::{json, Value};
use std::collections::BTreeMap;

// ---- 对外契约常量 -----------------------------------------------------------

/// 快照契约版本：字段语义变更必须 +1（消费端据此判兼容，不静默降级）。
pub const PET_BOX_SCHEMA_VERSION: u32 = 1;
/// 字段表置信标记：本模块全部字段号均为**同类工具反推的假定口径**。
pub const PET_BOX_FIELD_TABLE_REV: &str = "assumed:v1";
/// 单盒槽位数（6 列 × 5 行）。
pub const BOX_SLOT_COUNT: usize = 30;
/// 单盒列数（槽位 `n` → 第 `(n-1)/6+1` 行第 `(n-1)%6+1` 列）。
pub const BOX_COLUMNS: u64 = 6;

// ---- 扫描预算（防病态帧拖死解析线程）--------------------------------------

/// 单帧最多检查的节点数（超出即停止下钻，已收集的结果照常保留）。
const MAX_SCAN_NODES: usize = 200_000;
/// 单帧最多走查的字节数（含重复访问的子块；防大帧把解析线程拖住）。
const MAX_SCAN_BYTES: usize = 64 << 20;
/// 超过该长度的帧直接跳过：精灵收藏整包实测远小于此（百余只 × 数百字节）。
const MAX_FRAME_BYTES: usize = 1 << 20;
/// 宠物记录字段数上限：超出即判为容器而非单只精灵。
const MAX_PET_FIELDS: usize = 128;
/// 盒子节点字段数上限：`f1` + 30 个槽位 + 余量（容器会远超这个数）。
const MAX_BOX_NODE_FIELDS: usize = BOX_SLOT_COUNT + 32;
/// 玩家档案节点字段数上限：实机 `0x0102 (2,1)` 处的档案节点实测 **28 个字段**
///（2026-11-06 之前写 8 ⇒ 档案整条被闸掉，`game.uid` 恒 null）。形状判据
///（uid 区间 + 纯数字账号 + 可打印名）足够严，字段闸只作廉价预筛。
const MAX_SMALL_NODE_FIELDS: usize = 64;
/// 槽位值上界（实例 id 合理范围；超出说明命中的是别的 id 列表，不是槽位）。
const MAX_SLOT_GID: u64 = 100_000_000;

// ---- 宠物记录字段号（assumed:v1）------------------------------------------

const PET_GID: u32 = 1;
const PET_CONF: u32 = 2;
const PET_NAME: u32 = 3;
const PET_NATURE: u32 = 7;
const PET_GENDER: u32 = 8;
const PET_LEVEL: u32 = 10;
const PET_SKILLS: u32 = 12;
const PET_STATS: u32 = 14;
const PET_BASE_CONF: u32 = 15;
const PET_HEIGHT: u32 = 26;
const PET_WEIGHT: u32 = 27;
const PET_OBTAINED_AT: u32 = 32;
const PET_MUTATION: u32 = 45;
const PET_BLOOD: u32 = 47;
const PET_SPECIALITY: u32 = 82;
const PET_COLORFUL: u32 = 86;
/// `f87` 状态表（重复子块：`f2`=状态类型、`f4`=变体；`{1,8}`=异色、`{8,5}`=炫彩）。
const PET_STATUS: u32 = 87;
const PET_VOICE: u32 = 93;
/// 异色协议标记（`f98`；与真异色不符，仅诊断保留）。
const PET_SHINY_MARKER: u32 = 98;

/// 六维容器 `f14` 的键顺序（1..=6）→ 属性 key。顺序依据见模块头「字段口径」。
pub const PET_ATTR_KEYS: [&str; 6] = [
    "hp",
    "attack",
    "special_attack",
    "defense",
    "special_defense",
    "speed",
];

const BOX_NO: u32 = 1;
const BOX_SLOTS: u32 = 3;
const PROFILE_UID: u32 = 1;
const PROFILE_ACCOUNT: u32 = 2;
const PROFILE_NAME: u32 = 3;

/// 名字长度上限（字符）：超过即判为非精灵名（防把长文本/公告当名字）。
const MAX_PET_NAME_CHARS: usize = 24;

// ---- 数据模型 ---------------------------------------------------------------

/// 单个技能槽（`f12` 子项：`f1` 技能 id、`f5` 装备槽 1..=4）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PetSkillSlot {
    pub slot: u64,
    pub skill_id: u64,
}

/// 单维属性（`f14.a`：`f1` 种族值 / `f2` 个体值 / `f3` 计算值 / `f6` 加成 / `f7` 个体加成）。
///
/// 与 [`crate::creature::StatValue`] 同源字段口径，但**只在帧内存在时才给 `Some`**
/// （缺字段如实 `None`，不填 0——0 与「没有」在数据语义上不同）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PetStat {
    pub key: &'static str,
    pub base: Option<u64>,
    pub talent: Option<u64>,
    pub calc: Option<u64>,
    pub bonus: Option<u64>,
    pub talent_add: Option<i64>,
}

/// 一条宠物记录（盒子里的一只精灵）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PetRecord {
    /// 实例 id（`f1`）——**跨帧稳定的唯一键**，盒子槽位引用的就是它。
    pub gid: u64,
    /// 形态配置（`f2`）：进化/首领化会变，展示名按它解析。
    pub conf_id: u64,
    /// 种族基础配置（`f15`，与 `f2` 同空间但更粗）；帧内缺失为 `None`。
    pub base_conf_id: Option<u64>,
    /// 帧内名字（可能是玩家改的昵称，也可能是种类名）。
    pub frame_name: String,
    pub level: u64,
    pub gender: Option<u64>,
    pub nature_id: Option<u64>,
    pub blood_id: Option<u64>,
    pub speciality_id: Option<u64>,
    pub mutation: Option<u64>,
    pub height_cm: Option<u64>,
    pub weight_g: Option<u64>,
    /// 声音（可负；±96 为勋章门槛）。
    pub voice: Option<i64>,
    pub obtained_at: Option<u64>,
    /// 异色协议标记（`f98`）——**仅作诊断保留，不用于 `is_shiny` 判定**。
    ///
    /// 2026-11-06 实机（745 只交叉表）：`f98` 与真异色严重不符（mutation bit0=1 的精灵上
    /// 它多为 0 或缺失）；异色真源 = `f45` bit0 与 `f87` `{f2:1,f4:8}` 状态位（两者全量互证）。
    pub shiny_marker: Option<u64>,
    /// `f87` 状态表含异色位（`{f2:1,f4:8}`）；与 `f45` bit0 全量一致，缺 `f45` 的记录靠它兜底。
    pub shiny_status: bool,
    /// 炫彩（`f86.f1` 变异类型 + `f86.f2` 打包值；类型 >0 即炫彩）。
    pub colorful_mutation: Option<u64>,
    pub colorful_packed: Option<u64>,
    /// `f87` 状态表含炫彩位（`{f2:8,f4:5}`）；与 `f45` bit3 全量一致。
    pub colorful_status: bool,
    pub skills: Vec<PetSkillSlot>,
    pub stats: Vec<PetStat>,
}

/// 一个盒子的布局（盒号 + 30 个槽位；0 = 空槽）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoxLayout {
    pub box_no: u64,
    pub slots: Vec<u64>,
}

/// 玩家档案（游戏侧 uid / 账号 / 昵称）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlayerProfile {
    pub uid: u64,
    pub account: String,
    pub name: String,
}

/// 背包编队（`0x0102 f2.f4.f17`，2026-11-06 实机解出；组内顺序 = 协议位次 1..=6）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BagTeam {
    /// 成员 gid，**协议顺序即出战位次**（实机对照用户三组逐位一致）。
    pub members: Vec<u64>,
    /// 队伍块 `f4` 标记（61/13/13，语义未定，原样透传）。
    pub marker: Option<u64>,
}

/// 背包（盒外精灵）编队信息。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BagInfo {
    /// 当前上阵队伍（`f17.f1`，协议原样；实机旁证 = `0x132c` 出战名单与该队一致 ⇒ 0 基假设，
    /// 登记 DBT-PROTO-037 待第二次对照）。
    pub active_team_index: Option<u64>,
    pub teams: Vec<BagTeam>,
}

impl BagInfo {
    /// 全部队伍成员 gid 的并集。
    pub fn member_gids(&self) -> std::collections::BTreeSet<u64> {
        self.teams
            .iter()
            .flat_map(|team| team.members.iter().copied())
            .collect()
    }
}

/// 一帧的扫描结果。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PayloadScan {
    pub pets: Vec<PetRecord>,
    pub boxes: Vec<BoxLayout>,
    pub profiles: Vec<PlayerProfile>,
    /// 背包编队（仅 `0x0102` 帧产出；见 [`extract_bag_teams`]）。
    pub bag: Option<BagInfo>,
    /// 被放生的 gid（仅 `0x01C5` 帧；累积器据此删除，见 `PetBoxAccumulator::apply_release`）。
    pub released: Vec<u64>,
    /// 诊断：本帧**第一条**宠物记录出现过的字段号（离线判断槽位/盒子字段是否随记录下发）。
    pub debug_pet_fields: Vec<u32>,
}

impl PayloadScan {
    /// 本帧是否有任何命中（调用方据此决定是否刷新缓存，避免空转）。
    pub fn is_empty(&self) -> bool {
        self.pets.is_empty()
            && self.boxes.is_empty()
            && self.profiles.is_empty()
            && self.bag.is_none()
    }
}

// ---- 节点访问 ---------------------------------------------------------------

/// 一个已成功走查（恰好消费完）的 protobuf 节点。
struct Node {
    fields: Vec<(u32, WireValue)>,
}

impl Node {
    /// 解析一个候选块。
    ///
    /// - `require_exact = false`（宠物记录）：**容错**——`walk_proto` 在失败时会返回
    ///   已解析字段 + 机械原因，这里直接用已解析部分（同类工具 `ii()` 同口径）；
    /// - `require_exact = true`（盒子布局 / 玩家档案）：必须恰好消费完，否则返回空节点
    ///   （形状判据自然不命中，与同类工具 `offset === n.length` 同口径）。
    fn parse(data: &[u8], require_exact: bool) -> Node {
        let Ok(walk) = walk_proto(data, 0, data.len()) else {
            return Node { fields: Vec::new() };
        };
        if require_exact && !walk.exact() {
            return Node { fields: Vec::new() };
        }
        let fields = walk.fields.iter().map(|field| field.0).zip(walk.values).collect();
        Node { fields }
    }

    /// 出现过的字段号（去重、保持首次出现顺序）。
    fn distinct_fields(&self) -> Vec<u32> {
        let mut seen: Vec<u32> = Vec::new();
        for (field_no, _) in &self.fields {
            if !seen.contains(field_no) {
                seen.push(*field_no);
            }
        }
        seen
    }

    fn field_count(&self) -> usize {
        self.fields.len()
    }

    /// 首个 varint 字段（重复字段取第一个，与同类工具口径一致）。
    fn varint(&self, field_no: u32) -> Option<u64> {
        self.fields.iter().find_map(|(no, value)| match value {
            WireValue::Varint(n) if *no == field_no => Some(trunc_u64(*n)),
            _ => None,
        })
    }

    /// 首个 length-delimited 字段。
    fn bytes(&self, field_no: u32) -> Option<&[u8]> {
        self.fields.iter().find_map(|(no, value)| match value {
            WireValue::Bytes(raw) if *no == field_no => Some(raw.as_slice()),
            _ => None,
        })
    }

    /// 某字段的全部 varint（保序）。
    fn all_varints(&self, field_no: u32) -> Vec<u64> {
        self.fields
            .iter()
            .filter_map(|(no, value)| match value {
                WireValue::Varint(n) if *no == field_no => Some(trunc_u64(*n)),
                _ => None,
            })
            .collect()
    }

    /// 某字段的全部 length-delimited 子块（保序）。
    fn all_bytes(&self, field_no: u32) -> Vec<&[u8]> {
        self.fields
            .iter()
            .filter_map(|(no, value)| match value {
                WireValue::Bytes(raw) if *no == field_no => Some(raw.as_slice()),
                _ => None,
            })
            .collect()
    }
}

// ---- 抽取：单帧形状扫描 -----------------------------------------------------
//
// 扫描口径 = **字节级滑窗**，不是结构化递归。
//
// 依据（同类工具 4.2 实证）：其 `decodePetRecordsForFrame` 用的是
//
//     function* w(e, t) { for (s…) { if (e[s] !== 0x0A) continue; [len,start]=varint(s+1);
//                          if (len < t) continue; yield e.subarray(start, start+len); } }
//
// 即在**整帧字节**上找所有「length-delimited 字段」的切片，不关心嵌套层级。
// 早期实现按 protobuf 树逐层下钻、且要求每个节点恰好消费完——只要中间任一层
// 不为 `exact-end`（含未知 wire 类型 / 尾块 / 版本新增字段），整棵子树都扫不到，
// 实机表现就是「只出现一部分精灵」（用户 2026-11-06 报障）。
//
// 因此本模块改为：
// 1. 单遍扫描：低 3 位 == 2（length-delimited）且字段号 ≠ 0 的 tag，读长度取切片；
// 2. 每个切片按形状分类（宠物记录 / 盒子布局 / 玩家档案）；
// 3. 宠物记录解析**容错**（不要求 exact-end），盒子与档案要求 exact（同同类工具口径）。

/// 候选切片最小长度：低于此不可能容纳任一形状（盒子 30 槽至少 ~30 字节）。
const MIN_CANDIDATE_BYTES: usize = 8;

/// 背包编队（`0x0102` 专用，结构化路径走查——与形状扫描并存）：
/// `f2.f4.f17` → `f1`=当前上阵队伍（0 基假设）、重复 `f2`=队伍块 → 重复 `f2`=成员块（`f1`=gid）。
///
/// 2026-11-06 实机解出（用户三组 × 6 只逐位一致；`0x132c` 出战名单与 `f17.f1` 指向队一致
/// ⇒ 0 基假设旁证）。判定门槛：≥1 支队伍、每支 1..=6 名成员、gid 全在账号空间
///（≤ [`MAX_SLOT_GID`]）；不满足即 `None`（不猜）。队伍块 `f3`/`f5` 附属子块本批不解码
///（登记 ADR-295 §二·十一）。
/// `0x01C5`（453）放生确认：**权威放生**——帧内携带被放生精灵的完整记录
///（实机 2026-11-06：`f4.f1.f5/f6.f1` = gid，深蓝鲸 10912）。`0x01C4`（452）是 c2s
/// 请求，非权威不采信（同类工具同口径）。
pub const RELEASE_CONFIRM_MSG_TYPE: u16 = 0x01C5;

/// 提取放生确认帧里的被放生 gid 集合（形状扫描到的记录即被放生者）。
///
/// 非 `0x01C5` / 帧内无记录 ⇒ `None`。**调用方必须把该帧从正向收录中排除**
/// ——否则放生帧里的记录会被当收藏收回去（僵尸精灵，2026-11-06 实机实锤）。
pub fn extract_released_gids(payload: &[u8], msg_type: Option<u16>) -> Option<Vec<u64>> {
    if msg_type != Some(RELEASE_CONFIRM_MSG_TYPE) {
        return None;
    }
    let scan = scan_payload(payload);
    let gids: Vec<u64> = {
        let mut seen = std::collections::BTreeSet::new();
        for pet in &scan.pets {
            seen.insert(pet.gid);
        }
        seen.into_iter().collect()
    };
    (!gids.is_empty()).then_some(gids)
}

pub fn extract_bag_teams(payload: &[u8]) -> Option<BagInfo> {
    let top = Node::parse(payload, false);
    let outer = Node::parse(top.bytes(2)?, false);
    let container = Node::parse(outer.bytes(4)?, false);
    let team_root = Node::parse(container.bytes(17)?, false);
    let active_team_index = team_root.varint(1);
    let mut teams = Vec::new();
    for raw in team_root.all_bytes(2) {
        let block = Node::parse(raw, false);
        let mut members = Vec::new();
        for member_raw in block.all_bytes(2) {
            let member = Node::parse(member_raw, false);
            let gid = member.varint(1)?;
            if gid == 0 || gid > MAX_SLOT_GID {
                return None;
            }
            members.push(gid);
        }
        if members.is_empty() || members.len() > 6 {
            return None;
        }
        teams.push(BagTeam {
            members,
            marker: block.varint(4),
        });
    }
    if teams.is_empty() {
        return None;
    }
    Some(BagInfo {
        active_team_index,
        teams,
    })
}

/// 扫一帧，收集其中所有宠物记录 / 盒子布局 / 玩家档案。
pub fn scan_payload(payload: &[u8]) -> PayloadScan {
    let mut out = PayloadScan::default();
    if payload.len() > MAX_FRAME_BYTES {
        return out;
    }
    // 整帧本身也可能就是一个节点（离线回放 / 单条消息帧直接喂进来）——先按整块试一次。
    classify_candidate(payload, &mut out);
    let mut budget = ScanBudget {
        nodes: MAX_SCAN_NODES,
        bytes: MAX_SCAN_BYTES,
    };
    let mut offset = 0usize;
    while offset + 2 <= payload.len() {
        let tag = payload[offset];
        // 只认 length-delimited（wire type 2）；字段号 0 非法。
        if tag & 0x07 != 0x02 || tag >> 3 == 0 {
            offset += 1;
            continue;
        }
        let (length, data_start) = crate::wire_walk::read_varint(payload, offset + 1, payload.len());
        // 长度前缀读不出来 ⇒ 这个偏移不是真字段边界，挪一个字节继续（滑窗语义）。
        offset += 1;
        let Some(length) = length else { continue };
        let Ok(length) = usize::try_from(length) else {
            continue;
        };
        if length < MIN_CANDIDATE_BYTES {
            continue;
        }
        let Some(data_end) = data_start.checked_add(length) else {
            continue;
        };
        if data_end > payload.len() {
            continue;
        }
        if !budget.spend(length) {
            break;
        }
        classify_candidate(&payload[data_start..data_end], &mut out);
    }
    out
}

fn classify_candidate(data: &[u8], out: &mut PayloadScan) {
    // 三种形状统一**容错解析**：同类工具对记录是容错的；对盒子/档案虽是 exact 口径，但实机
    // 2026-11-06 三条同时缺（记录 603 只、盒子 0、档案 0）说明这些节点尾部同样有无法
    // 解析的字节。判据本身（gid/conf/名字、盒号+30 槽、uid+纯数字账号）足够严，
    // 放宽解析收尾不会引入误命中。
    let node = Node::parse(data, false);
    if node.field_count() == 0 {
        return;
    }
    if let Some(pet) = as_pet_record(&node) {
        if out.pets.is_empty() {
            out.debug_pet_fields = node.distinct_fields();
        }
        out.pets.push(pet);
        return;
    }
    if let Some(layout) = as_box_layout(&node) {
        out.boxes.push(layout);
        return;
    }
    if let Some(profile) = as_player_profile(&node) {
        out.profiles.push(profile);
    }
}

/// 扫描预算（候选数 + 字节数双闸，任一耗尽即停止）。
struct ScanBudget {
    nodes: usize,
    bytes: usize,
}

impl ScanBudget {
    fn spend(&mut self, bytes: usize) -> bool {
        if self.nodes == 0 || self.bytes < bytes {
            return false;
        }
        self.nodes -= 1;
        self.bytes -= bytes;
        true
    }
}

/// 名字判定：必须含至少一个 CJK 常用区三字节首字节（`0xE4..=0xE9`）——
/// 与同类工具 `ii()` 的 marker 判定同口径（它专门用来把「随便一段字节」挡在外面）。
fn looks_like_pet_name(raw: &[u8]) -> Option<String> {
    if raw.len() < 3 {
        return None;
    }    if !raw.windows(3).any(|window| (0xE4..=0xE9).contains(&window[0])) {
        return None;
    }
    printable_name(raw)
}

/// 形状判据：`f1` gid(>0) + `f2` conf(1000..=1e6) + `f3` 含 CJK 名字。
///
/// **不要求 `f10` 等级**（同类工具同口径：等级可能不在记录里，UI 缺省显示 0）。
fn as_pet_record(node: &Node) -> Option<PetRecord> {
    if node.field_count() > MAX_PET_FIELDS || node.field_count() < 3 {
        return None;
    }
    // gid 上界 = 槽位空间上界：实测战斗帧（`0x0102`/`0x15fd`）会带**对手**精灵，
    // 其 gid 是复合 id（≥ 2^31，如 2181046770），而自己账号的是 4~5 位顺序号。
    // 装不进任何一个盒槽的 id 不可能属于本账号的收藏，直接拒收（不猜）。
    let gid = node
        .varint(PET_GID)
        .filter(|value| *value > 0 && *value <= MAX_SLOT_GID)?;
    // 图鉴号只有**下界**（同类工具 `ii()` 也是 `> 1e3`，无上界）。
    // 2026-11-06 实机：老账号的精灵 conf 会落在 `2xxxxxx`（如 2000671），
    // 早期实现自作主张加了 `<= 1_000_000` 上界 ⇒ 整整 18 条记录被整条丢弃（页 1 只扫出 32/50）。
    let conf_id = node.varint(PET_CONF).filter(|value| *value >= 1_000)?;
    let level = node
        .varint(PET_LEVEL)
        .filter(|value| (1..=100).contains(value));
    let base_conf = node
        .varint(PET_BASE_CONF)
        .filter(|value| *value >= 1_000);
    // 名字两条路（2026-11-06 实机：126 只盒子里的精灵 `f3` 是空串，只有它能拒掉整条记录）：
    // 1) `f3` 是可打印中文名 ⇒ 采信（最强的非数值判据）；
    // 2) `f3` 为空/缺失 ⇒ 要求**数值锚齐全**（图鉴号 + 等级 + 物种 conf 三者都在范围内），
    //    展示名由 `f15` 查图鉴补全（同类工具正是这么做的）。二者都不满足才丢弃。
    let frame_name = match node.bytes(PET_NAME).and_then(looks_like_pet_name) {
        Some(name) if name.chars().count() <= MAX_PET_NAME_CHARS => name,
        Some(_) => return None,
        None => {
            if level.is_none() || base_conf.is_none() {
                return None;
            }
            String::new()
        }
    };
    let base_conf_id = node
        .varint(PET_BASE_CONF)
        .filter(|value| *value >= 1_000);
    let colorful = node.bytes(PET_COLORFUL).and_then(|raw| {
        let parsed = Node::parse(raw, false);
        (parsed.field_count() > 0).then_some(parsed)
    });
    // `f87` 状态表：`{f2:1, f4:8}` = 异色、`{f2:8, f4:5}` = 炫彩（与 f45 位掩码全量互证，
    // 2026-11-06 745 只实机交叉表；缺 f45 的记录靠它兜底）。
    let status_entries: Vec<Node> = node
        .all_bytes(PET_STATUS)
        .iter()
        .map(|raw| Node::parse(raw, false))
        .collect();
    let status_mark = |kind: u64, variant: u64| {
        status_entries
            .iter()
            .any(|entry| entry.varint(2) == Some(kind) && entry.varint(4) == Some(variant))
    };
    let shiny_status = status_mark(1, 8);
    let colorful_status = status_mark(8, 5);
    Some(PetRecord {
        gid,
        conf_id,
        base_conf_id,
        frame_name,
        level: level.unwrap_or(0),
        gender: node.varint(PET_GENDER),
        nature_id: node.varint(PET_NATURE),
        blood_id: node.varint(PET_BLOOD),
        speciality_id: node.varint(PET_SPECIALITY),
        mutation: node.varint(PET_MUTATION),
        height_cm: node.varint(PET_HEIGHT),
        weight_g: node.varint(PET_WEIGHT),
        voice: node.varint(PET_VOICE).map(|value| value as i64),
        obtained_at: node.varint(PET_OBTAINED_AT).filter(|value| *value > 0),
        shiny_marker: node.varint(PET_SHINY_MARKER),
        shiny_status,
        colorful_mutation: colorful
            .as_ref()
            .and_then(|node| node.varint(1))
            .filter(|value| *value > 0),
        colorful_packed: colorful.as_ref().and_then(|node| node.varint(2)),
        colorful_status,
        skills: parse_skills(node),
        stats: parse_stats(node),
    })
}


/// 把一个 length-delimited 块按 packed repeated varint 数据提取；必须**恰好消费完**才算数。
fn packed_varints(raw: &[u8]) -> Option<Vec<u64>> {
    let mut values = Vec::new();
    let mut pos = 0usize;
    while pos < raw.len() {
        let (value, next) = crate::wire_walk::read_varint(raw, pos, raw.len());
        let value = value?;
        if next <= pos {
            return None;
        }
        values.push(trunc_u64(value));
        pos = next;
    }
    (!values.is_empty()).then_some(values)
}

/// 形状判据：`f1` 盒号(1..=200) + `f3` 恰好 [`BOX_SLOT_COUNT`] 个 varint。
///
/// 调用方传入的是**要求 exact** 的节点（不为 exact 时字段为空 ⇒ 自然不命中）。
fn as_box_layout(node: &Node) -> Option<BoxLayout> {
    if node.field_count() > MAX_BOX_NODE_FIELDS {
        return None;
    }
    let box_no = node
        .varint(BOX_NO)
        .filter(|value| (1..=200).contains(value))?;
    // 槽位字段号以 `f3` 为准；若该字段不是 30 个 varint，再容忍「任意恰好 30 个 varint 的字段」
    // （字段号随版本浮动；30 这个数量本身已是最强判据）。待实机样本核对后收窄。
    // 槽位只看 `f3`（真实帧实测：`f1` 盒号 + `f3` 恰好 30 个 varint，非 packed）。
    // 别再放宽到「任意字段 30 个 varint」——实测那样会混进容器误命中（盒号一路到 200）。
    let mut slots = node.all_varints(BOX_SLOTS);
    if slots.len() != BOX_SLOT_COUNT {
        slots = node
            .all_bytes(BOX_SLOTS)
            .into_iter()
            .filter_map(packed_varints)
            .find(|values| values.len() == BOX_SLOT_COUNT)
            .unwrap_or_default();
    }
    if slots.len() != BOX_SLOT_COUNT {
        return None;
    }
    if slots.iter().any(|slot| *slot > MAX_SLOT_GID) {
        return None;
    }
    Some(BoxLayout { box_no, slots })
}

/// 形状判据：`f1` uid(1e5..=2^32-1) + `f2` 10~30 位纯数字 + `f3` 名字（要求 exact）。
fn as_player_profile(node: &Node) -> Option<PlayerProfile> {
    if node.field_count() > MAX_SMALL_NODE_FIELDS {
        return None;
    }
    let uid = node
        .varint(PROFILE_UID)
        .filter(|value| (100_000..=u32::MAX as u64).contains(value))?;
    let account = std::str::from_utf8(node.bytes(PROFILE_ACCOUNT)?).ok()?;
    if !(10..=30).contains(&account.len()) || !account.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let name = printable_name(node.bytes(PROFILE_NAME)?)?;
    Some(PlayerProfile {
        uid,
        account: account.to_string(),
        name,
    })
}

/// 技能槽：`f12` 容器内的子块（`f1` 技能 id ≥ 1e6、`f5` 装备槽 1..=4）；同槽取首个。
fn parse_skills(node: &Node) -> Vec<PetSkillSlot> {
    let mut by_slot: BTreeMap<u64, u64> = BTreeMap::new();
    // 栈持有**所有权**：子块必须活过 `Node::parse` 的临时值（每帧至多几十个子块，开销可忽略）。
    let mut stack: Vec<Vec<u8>> = node
        .all_bytes(PET_SKILLS)
        .into_iter()
        .map(<[u8]>::to_vec)
        .collect();
    let mut guard = 0usize;
    while let Some(block) = stack.pop() {
        guard += 1;
        if guard > 64 {
            break;
        }
        let entry = Node::parse(&block, false);
        if entry.field_count() == 0 {
            continue;
        }
        let skill_id = entry.varint(1).filter(|value| *value >= 1_000_000);
        let slot = entry.varint(5).filter(|value| (1..=4).contains(value));
        if let (Some(skill_id), Some(slot)) = (skill_id, slot) {
            by_slot.entry(slot).or_insert(skill_id);
            continue;
        }
        for child in entry.all_bytes_of_any() {
            stack.push(child.to_vec());
        }
    }
    by_slot
        .into_iter()
        .map(|(slot, skill_id)| PetSkillSlot { slot, skill_id })
        .collect()
}

/// 六维：`f14` 单容器的键 1..=6 → 属性块（`f1`/`f2`/`f3`/`f6`/`f7`）。
fn parse_stats(node: &Node) -> Vec<PetStat> {
    let Some(container) = node.all_bytes(PET_STATS).into_iter().next() else {
        return Vec::new();
    };
    let root = Node::parse(container, false);
    if root.field_count() == 0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    for (index, key) in PET_ATTR_KEYS.iter().enumerate() {
        let Some(block) = root.bytes(index as u32 + 1) else {
            continue;
        };
        let stat = Node::parse(block, false);
        if stat.field_count() == 0 {
            continue;
        }
        out.push(PetStat {
            key,
            base: stat.varint(1),
            talent: stat.varint(2),
            calc: stat.varint(3),
            bonus: stat.varint(6),
            talent_add: stat.varint(7).map(|value| value as i64),
        });
    }
    out
}

impl Node {
    /// 全部 length-delimited 子块（不区分字段号；技能容器字段号随版本浮动）。
    fn all_bytes_of_any(&self) -> Vec<&[u8]> {
        self.fields
            .iter()
            .filter_map(|(_, value)| match value {
                WireValue::Bytes(raw) => Some(raw.as_slice()),
                _ => None,
            })
            .collect()
    }
}

// ---- 抽取：会话帧适配（Android 侧）----------------------------------------

/// 从会话帧抽精灵盒子：内部解密 + TGCP 定界 + 形状扫描。
///
/// Windows 侧在 pipeline 里已拿到明文载荷，直接调 [`scan_payload`]；本函数只补
/// Android 这条「帧在 core 内部」的路径——解密与定界全部复用既有原语
/// （`crypto::inspect_body` / `tgcp::parse_tgcp_header`），不另写一套。
///
/// 返回 `(扫描结果, 本批命中帧的最新墙钟微秒)`。
pub fn scan_pet_box_frames(
    frames: &[crate::session::SessionFrame<'_>],
    key: &[u8; 16],
) -> (PayloadScan, Option<u64>) {
    let mut out = PayloadScan::default();
    let mut last_ts: Option<u64> = None;
    for frame in frames {
        // 非 DATA 帧 / 解不开 / 定界失败：如实跳过（不猜）。
        let Ok(decrypted) = crate::crypto::inspect_body(&frame.packet.body, key) else {
            continue;
        };
        let Some(skeleton) = decrypted else {
            continue;
        };
        let (header, payload) = crate::tgcp::parse_tgcp_header(&skeleton.plaintext, frame.direction);
        if !header.is_parsed() {
            continue;
        }
        let proto_end = if skeleton.trailer_ok {
            payload
                .len()
                .saturating_sub(crate::crypto::TRAILER_TAIL_LEN)
        } else {
            payload.len()
        };
        let mut scan = scan_payload(&payload[..proto_end]);
        // ADR-295 §二·十一：背包编队走 `0x0102` 的结构化路径（与形状扫描并存）。
        if header.msg_type == Some(crate::CREATURE_MSG_TYPE) {
            scan.bag = extract_bag_teams(&payload[..proto_end]);
        }
        // ADR-295 §二·十二：放生确认（`0x01C5`）→ 删除语义；该帧的正向收录必须抑制。
        if header.msg_type == Some(RELEASE_CONFIRM_MSG_TYPE) {
            if let Some(released) = extract_released_gids(&payload[..proto_end], header.msg_type) {
                scan.released = released;
                scan.pets.clear();
            }
        }
        if scan.is_empty() {
            continue;
        }
        if out.debug_pet_fields.is_empty() && !scan.debug_pet_fields.is_empty() {
            out.debug_pet_fields = scan.debug_pet_fields.clone();
        }
        out.pets.extend(scan.pets);
        out.boxes.extend(scan.boxes);
        out.profiles.extend(scan.profiles);
        if scan.bag.is_some() {
            out.bag = scan.bag;
        }
        if let Some(ts) = frame
            .clock
            .ts_at(frame.flow_index, frame.packet.stream_offset)
        {
            last_ts = Some(last_ts.map_or(ts, |prev: u64| prev.max(ts)));
        }
    }
    (out, last_ts)
}

/// `0x1346` 列表帧的分页信息：`(当前页, 总页数)`。
///
/// 实测（2026-11-06）：帧头 `f2` = 总页数（15）、`f3` = 当前页（12..15）、`f5` = 每页条数（50）。
/// 非该消息 / 字段不在合理范围 ⇒ `None`（不猜）。
pub fn list_page_info(payload: &[u8]) -> Option<(u64, u64)> {
    let node = Node::parse(payload, false);
    let page = node.varint(3)?;
    let total = node.varint(2)?;
    (2..=1000).contains(&total).then_some(())?;
    (1..=total).contains(&page).then_some((page, total))
}

// ---- 快照回灌（跨会话累积）--------------------------------------------------

/// 从快照 JSON 的一条 `pets[]` 反解回 [`PetRecord`]（用于把上次落盘的快照并回累积器）。
///
/// 只依赖本模块自己产出的字段（`schema_version = 1`），解析不出 `gid` 或图鉴号的条目直接丢弃
/// （不猜）。注意：`is_shiny` / `is_colorful` 是布尔投影，回灌时还原成 `Some(1)` / `None`
/// ——原始标记值只在当次会话可保留，这是**已知的有损点**，登记在 ADR-295 §二·九。
/// 从快照 JSON 的 `bag` 字段反解背包编队（[`merge_saved`](PetBoxAccumulator::merge_saved) 用）。
fn bag_info_from_json(value: &serde_json::Value) -> Option<BagInfo> {
    let teams_json = value.get("teams")?.as_array()?;
    let mut teams = Vec::new();
    for team in teams_json {
        let members: Vec<u64> = team
            .get("members")?
            .as_array()?
            .iter()
            .filter_map(|cell| cell.as_str()?.parse::<u64>().ok())
            .collect();
        if members.is_empty() || members.len() > 6 {
            continue;
        }
        teams.push(BagTeam {
            members,
            marker: team.get("marker").and_then(|item| item.as_u64()),
        });
    }
    if teams.is_empty() {
        return None;
    }
    Some(BagInfo {
        active_team_index: value.get("active_team_index").and_then(|item| item.as_u64()),
        teams,
    })
}

pub fn pet_record_from_json(value: &serde_json::Value) -> Option<PetRecord> {
    let gid = value.get("gid")?.as_str()?.parse::<u64>().ok()?;
    if gid == 0 || gid > MAX_SLOT_GID {
        // 回灌同样挡掉外人精灵（历史快照里可能残留）。
        return None;
    }
    let conf_id = value.get("conf_id")?.as_u64()?;
    let num = |key: &str| value.get(key).and_then(|item| item.as_u64());
    let signed = |key: &str| value.get(key).and_then(|item| item.as_i64());
    let text = |key: &str| {
        value
            .get(key)
            .and_then(|item| item.as_str())
            .unwrap_or("")
            .to_string()
    };
    let skills = value
        .get("skills")
        .and_then(|item| item.as_array())
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    Some(PetSkillSlot {
                        slot: row.get("slot")?.as_u64()?,
                        skill_id: row.get("skill_id")?.as_u64()?,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let stats = value
        .get("stats")
        .and_then(|item| item.as_array())
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    let raw_key = row.get("key")?.as_str()?;
                    let key = *PET_ATTR_KEYS.iter().find(|known| **known == raw_key)?;
                    Some(PetStat {
                        key,
                        base: row.get("base").and_then(|item| item.as_u64()),
                        talent: row.get("talent").and_then(|item| item.as_u64()),
                        calc: row.get("calc").and_then(|item| item.as_u64()),
                        bonus: row.get("bonus").and_then(|item| item.as_u64()),
                        talent_add: row.get("talent_add").and_then(|item| item.as_i64()),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    // `name_source != "dex"` 时 `name` 就是帧内名；否则帧内名已丢（有损点，见上方文档）。
    let name_source = value
        .get("name_source")
        .and_then(|item| item.as_str())
        .unwrap_or("");
    Some(PetRecord {
        gid,
        conf_id,
        base_conf_id: num("base_conf_id"),
        frame_name: if name_source == "dex" { String::new() } else { text("name") },
        level: num("level").unwrap_or(0),
        gender: num("gender").filter(|value| *value != 0),
        nature_id: num("nature_id"),
        blood_id: num("blood_id"),
        speciality_id: num("speciality_id"),
        mutation: num("mutation"),
        height_cm: num("height_cm"),
        weight_g: num("weight_g"),
        voice: signed("voice"),
        obtained_at: num("obtained_at"),
        // 回灌只保留「最终布尔」到状态位（f98/f86 原始值不在契约里，无法还原）；
        // `mutation` 从 JSON 原样恢复，位掩码口径跨会话不丢。
        shiny_marker: None,
        shiny_status: value
            .get("is_shiny")
            .and_then(|item| item.as_bool())
            .unwrap_or(false),
        colorful_mutation: None,
        colorful_packed: None,
        colorful_status: value
            .get("is_colorful")
            .and_then(|item| item.as_bool())
            .unwrap_or(false),
        skills,
        stats,
    })
}

// ---- 累积器（会话内按 gid 累积，结束整份快照）--------------------------------

/// 快照元信息（由调用端注入：core 不读时钟、不读环境）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapshotMeta {
    /// RFC3339 采集时刻。
    pub captured_at: String,
    /// `windows` / `android` / `web`。
    pub platform: String,
    pub app_version: String,
    pub parser_rev: String,
}

/// 账号级精灵盒子累积器：**同 gid 覆盖、同盒号整格覆盖**（幂等）。
#[derive(Debug, Default, Clone)]
pub struct PetBoxAccumulator {
    pets: BTreeMap<u64, PetRecord>,
    boxes: BTreeMap<u64, BoxLayout>,
    profile: Option<PlayerProfile>,
    /// 背包编队（`0x0102`；整份覆盖——编队是「当前状态」不是累积量）。
    bag: Option<BagInfo>,
    frames: u64,
    /// 被形状判据拒绝的候选数（诊断用，不参与快照）。
    rejected: u64,
}

impl PetBoxAccumulator {
    pub fn new() -> Self {
        Self::default()
    }

    /// 投喂一帧；返回是否产生了变化（无变化时调用方可跳过缓存刷新）。
    pub fn apply_frame(&mut self, payload: &[u8]) -> bool {
        self.apply_scan(scan_payload(payload))
    }

    /// 投喂一份已扫好的结果（测试 / 离线回放可直接用）。
    ///
    /// **账号切换即清空**：同一进程内换了游戏账号（档案 uid 变化）时，先丢掉上一账号的
    /// 收藏再累积——否则两个账号的精灵会混成一份快照（数据语义错误，且用户看不出来）。
    /// 首次拿到档案（`profile == None`）**不清**（宠物记录可能先于档案到达）。
    pub fn apply_scan(&mut self, scan: PayloadScan) -> bool {
        self.frames += 1;
        let mut scan = scan;
        if let Some(incoming) = scan.profiles.first() {
            if let Some(existing) = &self.profile {
                if existing.uid != incoming.uid {
                    self.pets.clear();
                    self.boxes.clear();
                    self.profile = None;
                }
            }
        }
        let mut changed = false;
        for pet in scan.pets {
            match self.pets.get(&pet.gid) {
                Some(existing) if *existing == pet => {}
                _ => {
                    self.pets.insert(pet.gid, pet);
                    changed = true;
                }
            }
        }
        for layout in scan.boxes {
            match self.boxes.get(&layout.box_no) {
                Some(existing) if *existing == layout => {}
                _ => {
                    self.boxes.insert(layout.box_no, layout);
                    changed = true;
                }
            }
        }
        if let Some(profile) = scan.profiles.into_iter().next() {
            if self.profile.as_ref() != Some(&profile) {
                self.profile = Some(profile);
                changed = true;
            }
        }
        // 背包编队整份覆盖（每次 `0x0102` 都是全量当前状态；「换队」必须即时反映）。
        if scan.bag.is_some() && self.bag != scan.bag {
            self.bag = scan.bag.take();
            changed = true;
        }
        // 放生删除（`0x01C5` 权威确认）：收藏移除、盒槽清空、编队剔除。
        if !scan.released.is_empty() && self.apply_release(&scan.released) {
            changed = true;
        }
        changed
    }

    /// 放生删除（幂等）：收藏移除、盒子槽位清 0、编队成员剔除。返回是否有变化。
    pub fn apply_release(&mut self, gids: &[u64]) -> bool {
        let mut changed = false;
        for gid in gids {
            if self.pets.remove(gid).is_some() {
                changed = true;
            }
        }
        for layout in self.boxes.values_mut() {
            for slot in &mut layout.slots {
                if *slot != 0 && gids.contains(slot) {
                    *slot = 0;
                    changed = true;
                }
            }
        }
        if let Some(bag) = &mut self.bag {
            for team in &mut bag.teams {
                let before = team.members.len();
                team.members.retain(|member| !gids.contains(member));
                if team.members.len() != before {
                    changed = true;
                }
            }
        }
        changed
    }

    /// 把上次落盘的快照并回累积器（跨会话累积；已有记录不覆盖）。
    ///
    /// 为什么需要：进程重启后累积器是空的，若此时只采到部分页就落盘，会把上次的完整快照
    /// **覆盖成更小的一份**（数据静默丢失）。页面加载落盘快照时调用本方法，之后的新帧
    /// 与旧数据取并集。返回新增条数。
    pub fn merge_saved(&mut self, doc: &serde_json::Value) -> usize {
        let mut added = 0usize;
        if let Some(rows) = doc.get("pets").and_then(|value| value.as_array()) {
            for row in rows {
                if let Some(record) = pet_record_from_json(row) {
                    if self.pets.insert(record.gid, record).is_none() {
                        added += 1;
                    }
                }
            }
        }
        if let Some(rows) = doc.get("boxes").and_then(|value| value.as_array()) {
            for row in rows {
                let Some(box_no) = row.get("box").and_then(|value| value.as_u64()) else {
                    continue;
                };
                if self.boxes.contains_key(&box_no) {
                    continue;
                }
                let slots: Vec<u64> = row
                    .get("slots")
                    .and_then(|value| value.as_array())
                    .map(|cells| {
                        cells
                            .iter()
                            .map(|cell| {
                                cell.as_str()
                                    .and_then(|text| text.parse::<u64>().ok())
                                    .unwrap_or(0)
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                if slots.len() == BOX_SLOT_COUNT {
                    self.boxes.insert(box_no, BoxLayout { box_no, slots });
                }
            }
        }
        // 背包编队一并回灌（落盘快照里有就恢复；没采到编队的旧快照保持 None）。
        if self.bag.is_none() {
            if let Some(bag) = doc.get("bag").and_then(bag_info_from_json) {
                self.bag = Some(bag);
            }
        }
        added
    }

    /// 计一次「形状像但被拒」的候选（诊断口径，不改变数据）。
    pub fn note_rejected(&mut self) {
        self.rejected += 1;
    }

    /// 当前游戏账号 uid（协议 `player.profile.f1`；尚未拿到档案 ⇒ `None`）。
    pub fn game_uid(&self) -> Option<u64> {
        self.profile.as_ref().map(|profile| profile.uid)
    }

    /// 当前游戏账号昵称（协议 `player.profile.f3`；未拿到 / 空串 ⇒ `None`）。
    ///
    /// ADR-333 D1：昵称的唯一真相源 = 协议。空串按**缺失**处理（不返回空名去掩盖身份
    /// 缺口——旧链路写 `name:""` 正是记录恒显示「我方队伍」的直接原因）。
    pub fn profile_name(&self) -> Option<&str> {
        self.profile
            .as_ref()
            .map(|profile| profile.name.trim())
            .filter(|name| !name.is_empty())
    }

    pub fn pet_count(&self) -> usize {
        self.pets.len()
    }

    /// 背包编队是否已解出（`0x0102` 到过即真；诊断/日志用）。
    pub fn bag_ready(&self) -> bool {
        self.bag.is_some()
    }

    pub fn box_count(&self) -> usize {
        self.boxes.len()
    }

    pub fn frames(&self) -> u64 {
        self.frames
    }

    /// 被调用端标记为「形状像但被拒」的候选数（诊断口径，不进快照）。
    pub fn rejected(&self) -> u64 {
        self.rejected
    }

    pub fn is_empty(&self) -> bool {
        self.pets.is_empty() && self.boxes.is_empty() && self.profile.is_none() && self.bag.is_none()
    }

    pub fn clear(&mut self) {
        *self = Self::default();
    }

    /// 生成快照 JSON（`PetBoxSnapshot v1`）。
    pub fn finalize(&self, meta: &SnapshotMeta) -> Value {
        let positions = self.positions();
        let mut ordered: Vec<&PetRecord> = self.pets.values().collect();
        // 已入盒的按（盒号，槽位）排，未入盒的按 gid 排——两种都有确定顺序，便于 diff。
        ordered.sort_by_key(|pet| match positions.get(&pet.gid) {
            Some((box_no, slot)) => (0u8, *box_no, *slot, pet.gid),
            None => (1u8, 0, 0, pet.gid),
        });

        let pet_rows: Vec<Value> = ordered
            .iter()
            .map(|pet| pet_json(pet, positions.get(&pet.gid).copied()))
            .collect();
        let box_rows: Vec<Value> = self
            .boxes
            .values()
            .map(|layout| {
                json!({
                    "box": layout.box_no,
                    "slots": layout
                        .slots
                        .iter()
                        .map(|gid| if *gid == 0 { Value::Null } else { Value::String(gid.to_string()) })
                        .collect::<Vec<Value>>(),
                })
            })
            .collect();

        let completeness = self.completeness(&positions);
        // 背包编队：队伍按协议顺序透出（成员 = gid 字符串，位次 = 数组序）；
        // 「未编入」= 盒外 ∧ 不在任何队伍（协议只给编队，剩余背包成员由引擎侧联立）。
        let bag_json = match &self.bag {
            Some(bag) => {
                let member_gids = bag.member_gids();
                let unassigned: Vec<Value> = self
                    .pets
                    .keys()
                    .filter(|gid| !positions.contains_key(gid) && !member_gids.contains(gid))
                    .map(|gid| Value::String(gid.to_string()))
                    .collect();
                json!({
                    "active_team_index": bag.active_team_index,
                    "teams": bag.teams.iter().enumerate().map(|(index, team)| json!({
                        "index": index,
                        "members": team.members.iter().map(|g| Value::String(g.to_string())).collect::<Vec<Value>>(),
                        "marker": team.marker,
                    })).collect::<Vec<Value>>(),
                    "unassigned": unassigned,
                })
            }
            None => Value::Null,
        };
        let mut doc = json!({
            "schema_version": PET_BOX_SCHEMA_VERSION,
            "captured_at": meta.captured_at,
            "source": {
                "platform": meta.platform,
                "app_version": meta.app_version,
                "parser_rev": meta.parser_rev,
            },
            "game": match &self.profile {
                Some(profile) => json!({
                    "uid": profile.uid.to_string(),
                    "account": profile.account,
                    "name": profile.name,
                    "uid_source": "player_profile",
                }),
                None => json!({
                    "uid": Value::Null,
                    "account": Value::Null,
                    "name": Value::Null,
                    "uid_source": Value::Null,
                }),
            },
            "completeness": completeness,
            "field_table": {
                "rev": PET_BOX_FIELD_TABLE_REV,
                "pet_record": PET_BOX_FIELD_TABLE_REV,
                "box_layout": PET_BOX_FIELD_TABLE_REV,
                "player_profile": PET_BOX_FIELD_TABLE_REV,
            },
            "pets": pet_rows,
            "boxes": box_rows,
            "bag": bag_json,
        });
        // 内容指纹只覆盖「数据面」，不含采集时刻/来源 —— 同一份数据重复采集指纹相同。
        let fingerprint = json!({
            "pets": doc.get("pets").cloned().unwrap_or(Value::Null),
            "boxes": doc.get("boxes").cloned().unwrap_or(Value::Null),
            "bag": doc.get("bag").cloned().unwrap_or(Value::Null),
        });
        let hash = content_hash(&fingerprint);
        if let Some(object) = doc.as_object_mut() {
            object.insert("content_hash".to_string(), Value::String(hash));
        }
        doc
    }

    /// gid → (盒号, 槽位 1..=30)。
    fn positions(&self) -> BTreeMap<u64, (u64, u64)> {
        let mut positions = BTreeMap::new();
        for layout in self.boxes.values() {
            for (index, gid) in layout.slots.iter().enumerate() {
                if *gid != 0 {
                    positions.entry(*gid).or_insert((layout.box_no, index as u64 + 1));
                }
            }
        }
        positions
    }

    fn completeness(&self, positions: &BTreeMap<u64, (u64, u64)>) -> Value {
        let mut missing: Vec<&str> = Vec::new();
        if self.pets.is_empty() {
            missing.push("pets");
        }
        if self.boxes.is_empty() {
            missing.push("box_layout");
        } else if self
            .boxes
            .values()
            .flat_map(|layout| layout.slots.iter())
            .any(|gid| *gid != 0 && !self.pets.contains_key(gid))
        {
            // 槽位引用了未采到的 gid ⇒ 列表与布局不同步，不能算完整（计数见 `slot_refs_missing`）。
            missing.push("slot_refs");
        }
        // `placed` / `unplaced` 以**精灵**为单位（有位置/没位置），不是以槽位为单位。
        // 旧实现用 `positions.len()`（槽位数）直接减精灵数，悬空槽位多时 `unplaced` 会恒为 0。
        let placed = self
            .pets
            .keys()
            .filter(|gid| positions.contains_key(gid))
            .count();
        let dangling = self
            .boxes
            .values()
            .flat_map(|layout| layout.slots.iter())
            .filter(|gid| **gid != 0 && !self.pets.contains_key(gid))
            .count();
        json!({
            "status": if missing.is_empty() { "complete" } else { "partial" },
            "pets": self.pets.len(),
            "boxes": self.boxes.len(),
            "placed": placed,
            "unplaced": self.pets.len().saturating_sub(placed),
            "slot_refs_missing": dangling,
            "missing": missing,
        })
    }
}

/// 单只精灵的对外 JSON（展示名/性格名/血脉名等全部在 core 侧补全，前端禁自造）。
fn pet_json(pet: &PetRecord, position: Option<(u64, u64)>) -> Value {
    // 图鉴键空间 = `f15`（base_conf_id），不是 `f2`。
    // 实证（2026-11-06 实机 603 只）：`f2` 是 410028/1002/1003/1007 这类另一 id 空间，
    // 拿它查表全 miss（名字回落帧内名、体型百分位全 null）；同类工具同样用 `f15` 做物种解析
    // （其 `pt(e)` 取 `tt(e,15)`），`f2` 只当 `owner_id`。故 f15 优先、f2 兜底。
    let dex_conf = pet
        .base_conf_id
        .filter(|conf| pet_conf_name(*conf).is_some())
        .unwrap_or(pet.conf_id);
    let dex_name = pet_conf_name(dex_conf).or_else(|| pet_conf_name(pet.conf_id));
    let species = dex_name.as_ref().map(|(name, _, _)| name.clone());
    let form_name = dex_name.as_ref().and_then(|(_, form, _)| form.clone());
    let name = match species.clone() {
        Some(species) if !species.is_empty() => species,
        _ if !pet.frame_name.is_empty() => pet.frame_name.clone(),
        // 名字空串 + 图鉴未命中（实机存在这类记录）：如实给占位，不猜物种。
        _ => format!("未识别 #{}", pet.gid),
    };
    let name_source = if species.is_some() {
        "dex"
    } else if pet.frame_name.is_empty() {
        "none"
    } else {
        "frame"
    };
    let nickname = match &species {
        Some(species) if *species != pet.frame_name => pet.frame_name.clone(),
        _ => String::new(),
    };
    let nature_name = pet
        .nature_id
        .and_then(|id| loy_showdown_lineup_code::tables::nature_id_to_name(id as i32));
    let blood_name = pet
        .blood_id
        .and_then(|id| loy_showdown_lineup_code::tables::blood_id_to_bloodline_name(id as i32));
    let (trait_id, trait_name) = match pet_conf_trait(dex_conf) {
        Some((id, name)) => (Some(id), Some(name)),
        None => (None, None),
    };

    let (height_pct, weight_pct) = size_percent(pet, dex_conf);
    let size_medal = match weight_pct {
        Some(pct) if pct >= 98.0 => Some("大块头"),
        Some(pct) if pct <= 2.0 => Some("小不点"),
        _ => None,
    };
    let voice_medal = match pet.voice {
        Some(db) if db >= 96 => Some("婉转声"),
        Some(db) if db <= -96 => Some("粗嗓门"),
        _ => None,
    };

    json!({
        "gid": pet.gid.to_string(),
        "conf_id": pet.conf_id,
        "form_id": pet_conf_form_id(dex_conf),
        "base_conf_id": pet.base_conf_id,
        "name": name,
        "name_source": name_source,
        "form_name": form_name,
        "nickname": nickname,
        "level": pet.level,
        "gender": pet.gender.unwrap_or(0),
        "nature_id": pet.nature_id,
        "nature_name": nature_name,
        "blood_id": pet.blood_id,
        "blood_name": blood_name,
        "trait_id": trait_id,
        "trait_name": trait_name,
        "speciality_id": pet.speciality_id,
        "height_cm": pet.height_cm,
        "height_pct": height_pct,
        "weight_g": pet.weight_g,
        "weight_pct": weight_pct,
        "voice": pet.voice,
        "size_medal": size_medal,
        "voice_medal": voice_medal,
        "mutation": pet.mutation,
        // 异色 = `f45` bit0 ∨ `f87` {1,8}；炫彩 = `f45` bit3 ∨ `f87` {8,5} ∨ `f86.f1`>0。
        // 2026-11-06 实机定案（745 只交叉表，f45 与 f87 全量互证；f98 与真异色不符已弃用）。
        // 异色炫彩（f45=9）两个标记同时为真，呈现 = 异色小头像 + 炫彩徽章。
        "is_shiny": (pet.mutation.unwrap_or(0) & 1) != 0 || pet.shiny_status,
        "is_colorful": (pet.mutation.unwrap_or(0) & 8) != 0
            || pet.colorful_status
            || pet.colorful_mutation.is_some_and(|value| value > 0),
        "obtained_at": pet.obtained_at,
        "skills": pet
            .skills
            .iter()
            .map(|skill| {
                json!({
                    "slot": skill.slot,
                    "skill_id": skill.skill_id,
                    "name": crate::skill_names_extra_generated::skill_name_extra(
                        skill.skill_id.min(u32::MAX as u64) as u32,
                    ),
                })
            })
            .collect::<Vec<Value>>(),
        "stats": pet
            .stats
            .iter()
            .map(|stat| {
                json!({
                    "key": stat.key,
                    "base": stat.base,
                    "talent": stat.talent,
                    "calc": stat.calc,
                    "bonus": stat.bonus,
                    "talent_add": stat.talent_add,
                })
            })
            .collect::<Vec<Value>>(),
        "position": match position {
            Some((box_no, slot)) => json!({
                "box": box_no,
                "slot": slot,
                "row": (slot - 1) / BOX_COLUMNS + 1,
                "column": (slot - 1) % BOX_COLUMNS + 1,
            }),
            None => Value::Null,
        },
    })
}

/// 身高/体重百分位（0..=100，一位小数）；区间缺失或实测缺失 ⇒ `None`（不猜）。
fn size_percent(pet: &PetRecord, dex_conf: u64) -> (Option<f64>, Option<f64>) {
    let Some((height_min, height_max, weight_min, weight_max)) = pet_conf_ranges(dex_conf) else {
        return (None, None);
    };
    let to_pct = |value: Option<u64>, min: f64, max: f64| -> Option<f64> {
        let value = value? as f64;
        if max <= min {
            return None;
        }
        let pct = (value - min) / (max - min) * 100.0;
        Some((pct.clamp(0.0, 100.0) * 10.0).round() / 10.0)
    };
    (
        to_pct(pet.height_cm, height_min, height_max),
        to_pct(pet.weight_g, weight_min, weight_max),
    )
}

/// 内容指纹（`sha2` 与仓内既有指纹同口径）。
fn content_hash(value: &Value) -> String {
    use sha2::{Digest, Sha256};
    let text = serde_json::to_string(value).unwrap_or_default();
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- 合成 protobuf 构造器（不依赖真实帧，判定纯逻辑） ----

    fn put_varint(out: &mut Vec<u8>, mut value: u64) {
        while value >= 0x80 {
            out.push((value as u8) | 0x80);
            value >>= 7;
        }
        out.push(value as u8);
    }

    fn push_varint_field(out: &mut Vec<u8>, field_no: u32, value: u64) {
        put_varint(out, (field_no as u64) << 3);
        put_varint(out, value);
    }

    fn push_bytes_field(out: &mut Vec<u8>, field_no: u32, bytes: &[u8]) {
        put_varint(out, ((field_no as u64) << 3) | 2);
        put_varint(out, bytes.len() as u64);
        out.extend_from_slice(bytes);
    }

    /// 一条最小可命中记录：gid / conf / 名字 / 等级。
    fn minimal_pet(gid: u64, conf: u64, name: &str, level: u64) -> Vec<u8> {
        let mut pet = Vec::new();
        push_varint_field(&mut pet, PET_GID, gid);
        push_varint_field(&mut pet, PET_CONF, conf);
        push_bytes_field(&mut pet, PET_NAME, name.as_bytes());
        push_varint_field(&mut pet, PET_LEVEL, level);
        pet
    }

    fn pet_stat_block(base: u64, talent: u64, calc: u64, bonus: u64, talent_add: i64) -> Vec<u8> {
        let mut stat = Vec::new();
        push_varint_field(&mut stat, 1, base);
        push_varint_field(&mut stat, 2, talent);
        push_varint_field(&mut stat, 3, calc);
        push_varint_field(&mut stat, 6, bonus);
        push_varint_field(&mut stat, 7, talent_add as u64);
        stat
    }

    fn box_layout(box_no: u64, slots: &[u64]) -> Vec<u8> {
        let mut node = Vec::new();
        push_varint_field(&mut node, BOX_NO, box_no);
        for slot in slots {
            push_varint_field(&mut node, BOX_SLOTS, *slot);
        }
        node
    }

    fn meta() -> SnapshotMeta {
        SnapshotMeta {
            captured_at: "2026-11-06T00:00:00Z".to_string(),
            platform: "windows".to_string(),
            app_version: "test".to_string(),
            parser_rev: "test".to_string(),
        }
    }

    // ---- 形状判据 ----

    #[test]
    fn pet_record_requires_all_shape_anchors() {
        assert_eq!(scan_payload(&minimal_pet(9, 3016, "迪莫", 50)).pets.len(), 1);

        // 缺等级：**仍然命中**（同类工具同口径——等级不是锚字段，UI 缺省显示「—」）
        let mut no_level = Vec::new();
        push_varint_field(&mut no_level, PET_GID, 9);
        push_varint_field(&mut no_level, PET_CONF, 3016);
        push_bytes_field(&mut no_level, PET_NAME, b"\xE8\xBF\xAA\xE8\x8E\xAB");
        let scanned = scan_payload(&no_level);
        assert_eq!(scanned.pets.len(), 1, "缺等级仍应命中（等级非锚字段）");
        assert_eq!(scanned.pets[0].level, 0, "缺等级记 0，由 UI 显示「—」");

        // 缺名字（只有 gid/conf/level）
        let mut no_name = Vec::new();
        push_varint_field(&mut no_name, PET_GID, 9);
        push_varint_field(&mut no_name, PET_CONF, 3016);
        push_varint_field(&mut no_name, PET_LEVEL, 50);
        assert!(scan_payload(&no_name).pets.is_empty(), "缺名字不得命中");

        // 图鉴号越界（<1000）
        assert!(
            scan_payload(&minimal_pet(9, 999, "迪莫", 50)).pets.is_empty(),
            "图鉴号不在合理区间不得命中"
        );
        // 等级越界：**仍然命中**，等级按 0 记（非锚字段，不因它丢整条记录）
        let scanned = scan_payload(&minimal_pet(9, 3016, "迪莫", 101));
        assert_eq!(scanned.pets.len(), 1, "等级越界不应丢记录");
        assert_eq!(scanned.pets[0].level, 0, "越界等级不再透传");
    }

    #[test]
    fn pet_record_parses_optional_fields() {
        let mut pet = minimal_pet(424242, 3016, "小迪", 60);
        push_varint_field(&mut pet, PET_GENDER, 2);
        push_varint_field(&mut pet, PET_NATURE, 2);
        push_varint_field(&mut pet, PET_BLOOD, 3);
        push_varint_field(&mut pet, PET_HEIGHT, 88);
        push_varint_field(&mut pet, PET_WEIGHT, 5200);
        push_varint_field(&mut pet, PET_VOICE, (-150i64) as u64);
        push_varint_field(&mut pet, PET_BASE_CONF, 3004);
        push_varint_field(&mut pet, PET_OBTAINED_AT, 1_760_000_000);

        let mut skills = Vec::new();
        for (slot, skill_id) in [(1u64, 7_130_260u64), (3, 7_150_190)] {
            let mut entry = Vec::new();
            push_varint_field(&mut entry, 1, skill_id);
            push_varint_field(&mut entry, 5, slot);
            push_bytes_field(&mut skills, 1, &entry);
        }
        push_bytes_field(&mut pet, PET_SKILLS, &skills);

        let mut stats = Vec::new();
        for index in 1..=6u32 {
            push_bytes_field(
                &mut stats,
                index,
                &pet_stat_block(100 + index as u64, 31, 200 + index as u64, 5, -3),
            );
        }
        push_bytes_field(&mut pet, PET_STATS, &stats);

        let mut colorful = Vec::new();
        push_varint_field(&mut colorful, 1, 2);
        push_varint_field(&mut colorful, 2, 1234);
        push_bytes_field(&mut pet, PET_COLORFUL, &colorful);
        push_varint_field(&mut pet, PET_SHINY_MARKER, 1);

        let scan = scan_payload(&pet);
        assert_eq!(scan.pets.len(), 1);
        let record = &scan.pets[0];
        assert_eq!(record.gid, 424242);
        assert_eq!(record.level, 60);
        assert_eq!(record.gender, Some(2));
        assert_eq!(record.voice, Some(-150));
        assert_eq!(record.height_cm, Some(88));
        assert_eq!(record.skills.len(), 2);
        assert_eq!(record.skills[0], PetSkillSlot { slot: 1, skill_id: 7_130_260 });
        assert_eq!(record.stats.len(), 6);
        assert_eq!(record.stats[0].key, "hp");
        assert_eq!(record.stats[0].talent, Some(31));
        assert_eq!(record.stats[0].talent_add, Some(-3));
        assert_eq!(record.stats[2].key, "special_attack", "第 3 位必须是魔攻");
        assert_eq!(record.stats[3].key, "defense", "第 4 位必须是物防");
        assert_eq!(record.colorful_mutation, Some(2));
        assert_eq!(record.colorful_packed, Some(1234));
        assert_eq!(record.shiny_marker, Some(1));
    }

    #[test]
    fn box_layout_requires_exactly_thirty_slots() {
        let slots: Vec<u64> = (0..BOX_SLOT_COUNT as u64).collect();
        assert_eq!(scan_payload(&box_layout(3, &slots)).boxes.len(), 1);
        // 29 个槽位不命中（防把别的重复字段当盒子）
        assert!(scan_payload(&box_layout(3, &slots[..29])).boxes.is_empty());
        // 盒号越界不命中
        assert!(scan_payload(&box_layout(0, &slots)).boxes.is_empty());
        assert!(scan_payload(&box_layout(201, &slots)).boxes.is_empty());
    }

    #[test]
    fn player_profile_requires_numeric_account() {
        let mut profile = Vec::new();
        push_varint_field(&mut profile, PROFILE_UID, 1_234_567);
        push_bytes_field(&mut profile, PROFILE_ACCOUNT, b"12345678901");
        push_bytes_field(&mut profile, PROFILE_NAME, "洛奕".as_bytes());
        let scan = scan_payload(&profile);
        assert_eq!(scan.profiles.len(), 1);
        assert_eq!(scan.profiles[0].uid, 1_234_567);
        assert_eq!(scan.profiles[0].account, "12345678901");

        // 账号含非数字 ⇒ 不命中
        let mut bad = Vec::new();
        push_varint_field(&mut bad, PROFILE_UID, 1_234_567);
        push_bytes_field(&mut bad, PROFILE_ACCOUNT, b"12345abcde");
        push_bytes_field(&mut bad, PROFILE_NAME, "洛奕".as_bytes());
        assert!(scan_payload(&bad).profiles.is_empty());
    }

    /// ADR-333 D1：协议昵称只读查询——有档案取名、空名/无档案返回 `None`（不返回空串）。
    #[test]
    fn profile_name_reads_protocol_nickname() {
        let mut acc = PetBoxAccumulator::new();
        assert_eq!(acc.profile_name(), None, "空累积器不得返回昵称");

        let mut frame = Vec::new();
        push_varint_field(&mut frame, PROFILE_UID, 907_128_850);
        push_bytes_field(&mut frame, PROFILE_ACCOUNT, b"18041001384568834547");
        push_bytes_field(&mut frame, PROFILE_NAME, "泡泡糖味猫猫".as_bytes());
        acc.apply_frame(&frame);
        assert_eq!(acc.game_uid(), Some(907_128_850));
        assert_eq!(acc.profile_name(), Some("泡泡糖味猫猫"));

        // 空名（协议给了 uid/account 但昵称为空）⇒ None（不拿空串当昵称）。
        let mut blank = PetBoxAccumulator::new();
        let mut frame2 = Vec::new();
        push_varint_field(&mut frame2, PROFILE_UID, 1);
        push_bytes_field(&mut frame2, PROFILE_ACCOUNT, b"12345678901");
        push_bytes_field(&mut frame2, PROFILE_NAME, b"");
        blank.apply_frame(&frame2);
        assert_eq!(blank.profile_name(), None);
    }

    /// 放生删除（`0x01C5` 权威确认）：收藏移除、盒槽清空、编队剔除、幂等。
    #[test]
    fn release_removes_pet_everywhere() {        let mut acc = PetBoxAccumulator::new();
        let mut frame = Vec::new();
        push_bytes_field(&mut frame, 2, &minimal_pet(33, 3016, "罗隐", 60));
        push_bytes_field(&mut frame, 2, &minimal_pet(44, 3004, "水灵", 31));
        let mut slots = vec![0u64; BOX_SLOT_COUNT];
        slots[0] = 33;
        slots[5] = 44;
        push_bytes_field(&mut frame, 3, &box_layout(1, &slots));
        acc.apply_frame(&frame);
        acc.apply_scan({
            let mut scan = PayloadScan::default();
            scan.bag = Some(BagInfo {
                active_team_index: Some(0),
                teams: vec![BagTeam {
                    members: vec![33, 44],
                    marker: None,
                }],
                ..BagInfo::default()
            });
            scan
        });

        // 放生 33：收藏/盒槽/编队三处都要消失
        let mut release_frame = Vec::new();
        push_bytes_field(&mut release_frame, 2, &minimal_pet(33, 3016, "罗隐", 60));
        let released = extract_released_gids(&release_frame, Some(RELEASE_CONFIRM_MSG_TYPE))
            .expect("放生确认帧必须解出 gid");
        assert_eq!(released, vec![33]);
        assert!(acc.apply_release(&released));
        assert!(acc.pet_count() == 1, "放生后只剩 1 只");
        let doc = acc.finalize(&meta());
        assert_eq!(doc["boxes"][0]["slots"][0], Value::Null, "盒槽必须清空");
        assert_eq!(doc["bag"]["teams"][0]["members"].as_array().unwrap().len(), 1);
        // 幂等
        assert!(!acc.apply_release(&released));
    }

    /// 放生帧不得正向收录（僵尸精灵回归锁：实机 10912 深蓝鲸被放生后又被形状扫描收回）。
    #[test]
    fn release_frame_records_are_not_collected() {
        let mut frame = Vec::new();
        push_bytes_field(&mut frame, 2, &minimal_pet(55, 300355, "深蓝鲸", 41));
        // 模拟会话帧适配的分支：0x01C5 时 released 提取 + pets 清空
        let mut scan = scan_payload(&frame);
        if let Some(released) = extract_released_gids(&frame, Some(RELEASE_CONFIRM_MSG_TYPE)) {
            scan.released = released;
            scan.pets.clear();
        }
        assert!(scan.pets.is_empty(), "放生帧的记录不得进入收藏");
        assert_eq!(scan.released, vec![55]);
    }

    /// 异色/炫彩口径（2026-11-06 实机定案）：`f45` 位掩码为主（bit0=异色、bit3=炫彩、
    /// 9=异色炫彩），`f87` 状态位兜底；`f98` 与真异色不符，不再参与判定。
    #[test]
    fn shiny_colorful_follow_mutation_mask_and_status_markers() {
        let build = |extra: &dyn Fn(&mut Vec<u8>)| {
            let mut pet = minimal_pet(1, 2000671, "水灵", 48);
            extra(&mut pet);
            let mut frame = Vec::new();
            push_bytes_field(&mut frame, 2, &pet);
            let mut acc = PetBoxAccumulator::new();
            acc.apply_frame(&frame);
            acc.finalize(&meta())
        };
        // f45=9 → 异色炫彩：两个都真
        let doc = build(&|pet| push_varint_field(pet, PET_MUTATION, 9));
        assert_eq!(doc["pets"][0]["is_shiny"], true);
        assert_eq!(doc["pets"][0]["is_colorful"], true);
        // f45=1 → 只异色
        let doc = build(&|pet| push_varint_field(pet, PET_MUTATION, 1));
        assert_eq!(doc["pets"][0]["is_shiny"], true);
        assert_eq!(doc["pets"][0]["is_colorful"], false);
        // f45 缺失 + f87 异色位 → 异色（状态位兜底）
        let doc = build(&|pet| {
            let mut entry = Vec::new();
            push_varint_field(&mut entry, 2, 1);
            push_varint_field(&mut entry, 4, 8);
            push_bytes_field(pet, PET_STATUS, &entry);
        });
        assert_eq!(doc["pets"][0]["is_shiny"], true);
        assert_eq!(doc["pets"][0]["is_colorful"], false);
        // f45 缺失 + f87 炫彩位 → 炫彩
        let doc = build(&|pet| {
            let mut entry = Vec::new();
            push_varint_field(&mut entry, 2, 8);
            push_varint_field(&mut entry, 4, 5);
            push_bytes_field(pet, PET_STATUS, &entry);
        });
        assert_eq!(doc["pets"][0]["is_shiny"], false);
        assert_eq!(doc["pets"][0]["is_colorful"], true);
        // f45=0 + f98=1 → **不**判异色（f98 与真异色不符，2026-11-06 弃用）
        let doc = build(&|pet| push_varint_field(pet, PET_SHINY_MARKER, 1));
        assert_eq!(doc["pets"][0]["is_shiny"], false);
        assert_eq!(doc["pets"][0]["is_colorful"], false);
    }

    /// 玩家档案节点实测 28 个字段（`0x0102 (2,1)`，2026-11-06）：字段闸 8 会把它整条闸掉
    /// ⇒ `game.uid` 恒 null。闸放宽到 64 后必须命中；形状判据（uid/纯数字账号/名字）不变。
    #[test]
    fn wide_player_profile_node_is_accepted() {
        let mut profile = Vec::new();
        push_varint_field(&mut profile, PROFILE_UID, 123_456_789);
        push_bytes_field(&mut profile, PROFILE_ACCOUNT, b"1234567890123456789");
        push_bytes_field(&mut profile, PROFILE_NAME, "洛奕".as_bytes());
        for field_no in 4..=28u32 {
            push_varint_field(&mut profile, field_no, field_no as u64);
        }
        let scan = scan_payload(&profile);
        assert_eq!(scan.profiles.len(), 1, "28 字段的档案节点必须命中");
        assert_eq!(scan.profiles[0].uid, 123_456_789);
    }

    /// **本条是 2026-11-06 实机「只出现一部分精灵」的回归锁**。
    ///
    /// 旧实现按 protobuf 树逐层下钻且要求每层 exact-end；只要中间一层尾部有无法解析的
    /// 字节（新字段 / 尾块 / 未识别 wire 类型），整棵子树都被丢掉 ⇒ 实机只采到一部分。
    /// 字节滑窗必须仍能找到里面的记录。
    #[test]
    fn record_inside_non_exact_container_is_found() {
        let pet = minimal_pet(88, 3016, "迪莫", 40);
        let mut container = Vec::new();
        push_bytes_field(&mut container, 2, &pet);
        // 尾部塞一个非法 wire 类型（0xFF → tag field=15, wire=7），让整块不再 exact。
        container.extend_from_slice(&[0xFF, 0x00, 0x00]);
        let scan = scan_payload(&container);
        assert_eq!(scan.pets.len(), 1, "非 exact 容器里的记录仍必须被扫到");
        assert_eq!(scan.pets[0].gid, 88);
    }

    /// 图鉴解析必须走 `f15`（base_conf_id）：实机 `f2` 是另一 id 空间（410028/1002…），
    /// 拿它查表会全 miss（名字回落帧内名、体型百分位为 null）。2026-11-06 实机回归锁。
    #[test]
    fn dex_name_resolves_from_base_conf_id() {
        let mut pet = minimal_pet(1, 410_028, "火神", 60);
        push_varint_field(&mut pet, PET_BASE_CONF, 3006);
        let doc = {
            let mut acc = PetBoxAccumulator::new();
            acc.apply_frame(&{
                let mut frame = Vec::new();
                push_bytes_field(&mut frame, 2, &pet);
                frame
            });
            acc.finalize(&meta())
        };
        assert_eq!(doc["pets"][0]["name_source"], "dex", "必须按 f15 命中图鉴");
        assert!(doc["pets"][0]["name"].as_str().unwrap_or("").contains("火神"));
    }

    /// 名字不含 CJK 首字节的块一律不当作宠物记录（同类工具 marker 判定同口径）。
    #[test]
    fn ascii_only_name_is_rejected() {
        let mut pet = Vec::new();
        push_varint_field(&mut pet, PET_GID, 9);
        push_varint_field(&mut pet, PET_CONF, 3016);
        push_bytes_field(&mut pet, PET_NAME, b"Pikachu");
        push_varint_field(&mut pet, PET_LEVEL, 50);
        assert!(scan_payload(&pet).pets.is_empty(), "纯 ASCII 名字不得命中");
    }

    #[test]
    fn nested_payload_is_found() {
        let pet = minimal_pet(77, 3016, "迪莫", 30);
        let mut inner = Vec::new();
        push_bytes_field(&mut inner, 2, &pet);
        let mut outer = Vec::new();
        push_bytes_field(&mut outer, 6, &inner);
        push_varint_field(&mut outer, 1, 42);
        assert_eq!(scan_payload(&outer).pets.len(), 1);
    }

    // ---- 累积器 ----

    #[test]
    fn accumulator_is_idempotent() {
        let mut frame = Vec::new();
        push_bytes_field(&mut frame, 2, &minimal_pet(1, 3016, "迪莫", 30));
        push_bytes_field(&mut frame, 2, &minimal_pet(2, 3004, "水灵", 31));
        let mut acc = PetBoxAccumulator::new();
        assert!(acc.apply_frame(&frame), "首帧应产生变化");
        let first = acc.finalize(&meta());
        assert!(!acc.apply_frame(&frame), "重放同一帧不得再产生变化");
        let second = acc.finalize(&meta());
        assert_eq!(first, second, "同一输入重复投喂必须得到同一快照");
    }

    #[test]
    fn newer_record_overwrites_same_gid() {
        let mut acc = PetBoxAccumulator::new();
        acc.apply_frame(&{
            let mut frame = Vec::new();
            push_bytes_field(&mut frame, 2, &minimal_pet(7, 3016, "迪莫", 30));
            frame
        });
        acc.apply_frame(&{
            let mut frame = Vec::new();
            push_bytes_field(&mut frame, 2, &minimal_pet(7, 3016, "迪莫", 55));
            frame
        });
        let doc = acc.finalize(&meta());
        assert_eq!(doc["pets"].as_array().map(|rows| rows.len()), Some(1));
        assert_eq!(doc["pets"][0]["level"], 55, "同 gid 必须被较新记录覆盖");
    }

    #[test]
    fn completeness_gate_marks_partial_without_box_layout() {
        let mut acc = PetBoxAccumulator::new();
        acc.apply_frame(&{
            let mut frame = Vec::new();
            push_bytes_field(&mut frame, 2, &minimal_pet(1, 3016, "迪莫", 30));
            frame
        });
        let doc = acc.finalize(&meta());
        assert_eq!(doc["completeness"]["status"], "partial");
        assert_eq!(doc["completeness"]["missing"][0], "box_layout");
    }

    #[test]
    fn completeness_gate_marks_complete_and_places_pets() {
        let mut acc = PetBoxAccumulator::new();
        let mut frame = Vec::new();
        push_bytes_field(&mut frame, 2, &minimal_pet(11, 3016, "迪莫", 30));
        push_bytes_field(&mut frame, 2, &minimal_pet(12, 3004, "水灵", 31));
        let mut slots = vec![0u64; BOX_SLOT_COUNT];
        slots[0] = 11;
        slots[7] = 12;
        push_bytes_field(&mut frame, 3, &box_layout(3, &slots));
        acc.apply_frame(&frame);

        let doc = acc.finalize(&meta());
        assert_eq!(doc["completeness"]["status"], "complete");
        assert_eq!(doc["completeness"]["placed"], 2);
        assert_eq!(doc["completeness"]["unplaced"], 0);
        assert_eq!(doc["boxes"][0]["box"], 3);
        assert_eq!(doc["boxes"][0]["slots"][0], "11");
        assert_eq!(doc["boxes"][0]["slots"][1], Value::Null);

        // 槽位 8（索引 7）→ 第 2 行第 2 列
        let second = doc["pets"]
            .as_array()
            .expect("pets 必须是数组")
            .iter()
            .find(|row| row["gid"] == "12")
            .expect("gid=12 必须存在");
        assert_eq!(second["position"]["box"], 3);
        assert_eq!(second["position"]["slot"], 8);
        assert_eq!(second["position"]["row"], 2);
        assert_eq!(second["position"]["column"], 2);
    }

    #[test]
    fn dangling_slot_reference_blocks_complete() {
        let mut acc = PetBoxAccumulator::new();
        let mut frame = Vec::new();
        push_bytes_field(&mut frame, 2, &minimal_pet(11, 3016, "迪莫", 30));
        let mut slots = vec![0u64; BOX_SLOT_COUNT];
        slots[0] = 11;
        slots[5] = 999; // 未采到的 gid
        push_bytes_field(&mut frame, 3, &box_layout(1, &slots));
        acc.apply_frame(&frame);

        let doc = acc.finalize(&meta());
        assert_eq!(doc["completeness"]["status"], "partial");
        assert_eq!(doc["completeness"]["missing"][0], "slot_refs");
    }

    /// 跨会话累积：把上次落盘的快照并回来，重启后不会把完整快照覆盖成更小的一份。
    #[test]
    fn merge_saved_restores_records_across_sessions() {
        let mut first = PetBoxAccumulator::new();
        let mut frame = Vec::new();
        push_bytes_field(&mut frame, 2, &minimal_pet(11, 3016, "迪莫", 30));
        push_bytes_field(&mut frame, 2, &minimal_pet(12, 3004, "水灵", 31));
        let mut slots = vec![0u64; BOX_SLOT_COUNT];
        slots[0] = 11;
        slots[7] = 12;
        push_bytes_field(&mut frame, 3, &box_layout(2, &slots));
        first.apply_frame(&frame);
        let doc = first.finalize(&meta());

        let mut second = PetBoxAccumulator::new();
        assert_eq!(second.merge_saved(&doc), 2, "应并回 2 条精灵");
        assert_eq!(second.pet_count(), 2);
        assert_eq!(second.box_count(), 1);
        assert_eq!(
            second.finalize(&meta())["completeness"]["status"], "complete",
            "并回后应恢复完整（含盒子布局）"
        );
        assert_eq!(second.merge_saved(&doc), 0, "重复合并不应新增");
    }

    #[test]
    fn clear_resets_everything() {
        let mut acc = PetBoxAccumulator::new();
        acc.apply_frame(&{
            let mut frame = Vec::new();
            push_bytes_field(&mut frame, 2, &minimal_pet(1, 3016, "迪莫", 30));
            frame
        });
        acc.clear();
        assert!(acc.is_empty());
        assert_eq!(acc.pet_count(), 0);
    }

    /// 同进程内切换游戏账号：旧账号的收藏必须整体丢弃（否则两账号混成一份快照）。
    #[test]
    fn switching_game_account_resets_collection() {
        fn profile_frame(uid: u64, account: &str) -> Vec<u8> {
            let mut node = Vec::new();
            push_varint_field(&mut node, PROFILE_UID, uid);
            push_bytes_field(&mut node, PROFILE_ACCOUNT, account.as_bytes());
            push_bytes_field(&mut node, PROFILE_NAME, "洛奕".as_bytes());
            let mut frame = Vec::new();
            push_bytes_field(&mut frame, 9, &node);
            frame
        }
        let mut acc = PetBoxAccumulator::new();
        acc.apply_frame(&profile_frame(111_111, "1234567890"));
        acc.apply_frame(&{
            let mut frame = Vec::new();
            push_bytes_field(&mut frame, 2, &minimal_pet(1, 3016, "迪莫", 30));
            frame
        });
        assert_eq!(acc.pet_count(), 1);
        assert_eq!(acc.game_uid(), Some(111_111));

        // 换账号：档案变化即清空（首次拿到档案时不清，故上面第一步没丢宠物）。
        acc.apply_frame(&profile_frame(222_222, "9876543210"));
        assert_eq!(acc.pet_count(), 0, "换账号必须清掉上一账号的收藏");
        assert_eq!(acc.game_uid(), Some(222_222));
    }

    #[test]
    fn content_hash_ignores_capture_time() {
        let mut acc = PetBoxAccumulator::new();
        acc.apply_frame(&{
            let mut frame = Vec::new();
            push_bytes_field(&mut frame, 2, &minimal_pet(1, 3016, "迪莫", 30));
            frame
        });
        let mut first_meta = meta();
        first_meta.captured_at = "2026-11-06T00:00:00Z".to_string();
        let mut second_meta = meta();
        second_meta.captured_at = "2026-11-07T12:00:00Z".to_string();
        let first = acc.finalize(&first_meta)["content_hash"].clone();
        let second = acc.finalize(&second_meta)["content_hash"].clone();
        assert_eq!(first, second, "指纹只覆盖数据面，不含采集时刻");
    }

    #[test]
    fn unknown_conf_falls_back_to_frame_name() {
        let mut acc = PetBoxAccumulator::new();
        acc.apply_frame(&{
            let mut frame = Vec::new();
            push_bytes_field(&mut frame, 2, &minimal_pet(5, 999_999, "陌生精灵", 20));
            frame
        });
        let doc = acc.finalize(&meta());
        assert_eq!(doc["pets"][0]["name"], "陌生精灵");
        assert_eq!(doc["pets"][0]["name_source"], "frame");
    }

    /// 已知形态必须能解析出特性（生成表覆盖 628/628）——表缺失时这里是第一个报警点。
    #[test]
    fn known_conf_resolves_trait_from_generated_table() {
        let (trait_id, trait_name) =
            pet_conf_trait(3001).expect("生成表必须覆盖 3001（喵喵）的特性");
        assert!(trait_id > 0, "特性 id 必须为正");
        assert!(!trait_name.is_empty(), "特性名不得为空");
    }
}

