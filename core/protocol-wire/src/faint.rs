//! `0x1324`（ZoneBattlePerformStartNotify 表演流）→ 精灵阵亡（dead_info）抽取
//! （批 10 协议阵亡真值链 · 2026-09-22）。
//!
//! ---------------------------------------------------------------------------
//! 字段路径（自有语料实测，2026-09-22 批 10 查证）
//! ---------------------------------------------------------------------------
//!
//! 取证：`tools/protocol/state/campaign_20260921_2100/gameplay_1~5.pcap` 五局回放，
//! 166 帧 `0x1324` / 3497 个 perform_info 中共 **27 条 dead_info**（每局 2~7 条，
//! 数量级与每局击杀数吻合）：
//!
//! ```text
//! 帧体
//! └ f1  (bytes)                  perform_cmd（表演指令容器）
//!   └ f1.2 (bytes, 重复)          perform_info[]（单个表演条目）
//!     └ f1.2.9 (bytes)            ★dead_info（仅阵亡条目携带）
//!       ├ .1 (varint)             killer_id（**击杀者**；ADR-453 D4 实测定案）
//!       ├ .2 (varint)             dead_id（**阵亡者**；ADR-453 D4 实测定案）
//!       └ .3 (varint)             dead_type（五局 27/27 恒 0）
//! ```
//!
//! 实测形态：`dead_id`/`killer_id` 取值两簇（`1..=6` 与 `401..=406`）且成对**异簇**
//! （27 条中 26 条异簇；唯一同簇条目 `{401,401}` 为自伤类边界），与「击杀者/阵亡者」
//! 语义吻合。
//!
//! ---------------------------------------------------------------------------
//! 语义定案（ADR-453 D4 · 2026-12-03；DBT-PROTO-011 已关闭）
//! ---------------------------------------------------------------------------
//!
//! - **`f1=killer / f2=dead`**：本局 5/5 + 独立复核 15 局 62/63 条 `f2` 命中
//!   `state=0`（死者）；旧常量名「DEAD_FIELD_DEAD=1」是历史误标，已纠正。
//! - **id 簇 ↔ 我方/敌方不是固定映射**：每局随机一侧 1..6、另一侧 401..406；
//!   唯一权威侧别源 = `0x132c roster playerId` / `0x131a` 的 my/enemy 分块。
//!   `owner_id` 只校验死者侧别，不用于选 f1/f2。
//! - 消费端（TS `assistantAutoPoller`）已按 `f2=死者 + owner` 定侧；Rust
//!   `BattleTruth::on_death_evidence` 同口径（ADR-453 D4/D5）。
//!
//! ---------------------------------------------------------------------------
//! 纪律（与 `lineup`/`starter` 同款）
//! ---------------------------------------------------------------------------
//!
//! - 只认已实测锚点（f1 → f2 → f9 → f1/f2/f3）；**不解释其余字段语义**；
//! - **不猜不兜底**：走查停点前的已得条目仍有效（`walk_exact=false` 如实记录）；
//!   dead_info 内 f1/f2 缺失 ⇒ 该条**整体丢弃并计数**（`note`），不补默认值；
//! - 复用 `wire_walk::walk_proto` 唯一走查实现与 `lineup::children` 助手（L2-011）；
//!   生产路径零 `unwrap`（L2-015）。
//!
//! 合规：✅ 符合 L1-001（纯逻辑层零平台依赖）、L1-016/L2-011（唯一走查实现复用）、
//! L1-019（假设显式登记、不静默）、L2-008（单组件专注）、L2-015（零 panic）。

use crate::lineup::children;
use crate::wire_walk::{walk_proto, WireValue, WIRE_LENGTH_DELIMITED, WIRE_VARINT};

/// `0x1324`（十进制 4900，s2c）——表演流帧（ZoneBattlePerformStartNotify）的 `msg_type`。
pub const PERFORM_MSG_TYPE: u16 = 0x1324;

/// `0x13f3`（5107，s2c）——`ZoneBattlePrePlayNotify`（预演通知）。
///
/// ADR-423 D1：容器结构与 `0x1324` **同构**（`f1 = BattlePerformCmd`，其 `f2[]` = 表演条目，
/// `f5` = packet_index）。依据：官方 opcode 表（`ZoneBattlePrePlayNotify`）+ 同行参考项目
/// 的独立实现（其 `extract_13f3_preplay` 与 `0x1324` 共用 `_extract_perform_cmd`）+ 证据局
/// 单帧走查（2026-11-27 机幕方舟局 `raw_0006.bin`：root.f1 容器 / 29 条目 / et∈{1,2,3,6,9,10}）。
/// 字段差异（若有）由 `DMG-DIRECT` 回放判据暴露，不猜。
pub const PREPLAY_MSG_TYPE: u16 = 0x13f3;

/// `0x13fc`（5116，s2c）——`ZoneBattlePvpPerformStartNotify`（PVP 表演通知）。
///
/// 与 `0x1324` / `0x13f3` 共用 `BattlePerformCmd` 容器（同行参考项目 `extract_13fc_pvp_perform`
/// 同构实现；官方 opcode 表同族）。本仓语料暂无该帧，通道先建好（不猜字段差异）。
pub const PVP_PERFORM_MSG_TYPE: u16 = 0x13fc;

/// 表演族判定（ADR-423 D1）：`0x1324` / `0x13f3` / `0x13fc` 共用同一容器与同一套条目语义。
///
/// 单点收敛：所有"这条帧能不能当表演流解析"的判据都必须走本函数（L1-016），
/// 禁止各消费端自写 `msg_type == 0x1324`（旧写法会让 13f3/13fc 静默丢弃）。
pub fn is_perform_family(msg_type: Option<u16>) -> bool {
    matches!(
        msg_type,
        Some(PERFORM_MSG_TYPE) | Some(PREPLAY_MSG_TYPE) | Some(PVP_PERFORM_MSG_TYPE)
    )
}

/// 顶层表演指令容器字段号（`f1`，length-delimited）。
const PERFORM_FIELD_CMD: u32 = 1;
/// 表演条目字段号（`f1.2`，length-delimited，重复）。
const PERFORM_FIELD_INFO: u32 = 2;
/// 条目内阵亡块字段号（`f1.2.9`，length-delimited）。
const PERFORM_FIELD_DEAD: u32 = 9;
/// 阵亡块内击杀方 id 字段号（varint）。
///
/// 2026-12-03 实机 5/5 + 15 局 62/63 复核：**f1 = killer、f2 = dead**。
/// 旧常量名把 1 叫 `DEAD_FIELD_DEAD` 是历史误标，已按实测纠正（ADR-453 D4）。
const DEAD_FIELD_KILLER: u32 = 1;
/// 阵亡块内阵亡方 id 字段号（varint）。
const DEAD_FIELD_DEAD: u32 = 2;
/// 阵亡块内死亡类型字段号（varint；五局实测恒 0，语义未解如实透传）。
const DEAD_FIELD_TYPE: u32 = 3;

/// 单条阵亡记录（ADR-453 D4 · 2026-12-03 实机复核定案）。
///
/// **f1 = killer、f2 = dead**（本局 5/5；独立复核 15 局 62/63 条 f2 命中 `state=0`）。
/// `owner_id`（= 阵亡者归属玩家 id）只用于校验死者侧别，不用于选字段：
/// 正确模型 = 死者恒为 `dead_id`，`owner` 与解析出的 roster 行侧别不一致 ⇒ 不写死亡。
///
/// 兼容：`deaths_json` 仍输出 legacy `enemyId`(=f1/killer) / `myId`(=f2/dead)，
/// 供旧账本/旧消费端只读；新代码只读 `killerId` / `deadId`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PetDeath {
    /// f1 首值（跳过侧别枚举）：击杀方宠物 id。
    pub killer_id: u64,
    /// f2 首值（跳过侧别枚举）：阵亡方宠物 id。
    pub dead_id: u64,
    /// f1 中的侧别枚举（1/401）——击杀方侧别；仅当 repeated 首值为 1/401 时成立。
    pub actor_side: Option<u64>,
    /// f2 中的侧别枚举（1/401）——阵亡方侧别；仅当 repeated 首值为 1/401 时成立。
    pub target_side: Option<u64>,
    /// 阵亡者归属玩家 id（`f12.f1.f1`；只作校验）。
    pub owner_id: Option<u64>,
    /// 死亡类型（实测恒 0；语义未解，不解释）。
    pub dead_type: u64,
}

/// 一帧 `0x1324` 的阵亡抽取结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PerformDeaths {
    /// 载荷是否为 `0x1324`；`false` 时 `deaths` 恒空（见 `note`）。
    pub applicable: bool,
    /// 本帧全部 dead_info（按帧内出现顺序；一帧可含多条，亦可为零）。
    pub deaths: Vec<PetDeath>,
    /// 顶层走查是否恰好收尾；`false` 表示尾部有停点（见 `note`），已抽到的条目仍有效。
    pub walk_exact: bool,
    /// 机械说明：不适用原因 / 走查停点 / 丢弃条数；一切正常时为空串。
    pub note: String,
}

impl PerformDeaths {
    /// deaths → 消费端 JSON 数组：`[{"deadId":..,"killerId":..,"deadType":..}, ...]`
    /// （camelCase 对齐桌面协议接缝既有载荷风格；serde 序列化失败产出 `[]`，不 panic）。
    pub fn deaths_json(&self) -> String {
        serde_json::to_string(
            &self
                .deaths
                .iter()
                .map(|d| {
                    serde_json::json!({
                        // 新契约（ADR-453 D4）：角色显式，消费端只读这两个。
                        "killerId": d.killer_id,
                        "deadId": d.dead_id,
                        // legacy（f1/f2 原名；仅供旧账本/旧消费端只读，禁止新代码依赖）。
                        "enemyId": d.killer_id,
                        "myId": d.dead_id,
                        "actorSide": d.actor_side,
                        "targetSide": d.target_side,
                        "ownerId": d.owner_id,
                        "deadType": d.dead_type,
                    })
                })
                .collect::<Vec<_>>(),
        )
        .unwrap_or_else(|_| "[]".to_string())
    }
}

/// 从表演族帧体（已解密业务载荷的 proto 区）抽取全部 dead_info。
///
/// `msg_type` 不属于表演族（`0x1324`/`0x13f3`/`0x13fc`）⇒ 返回 `applicable = false` 的空结果
/// （**不报错**：不适用是事实，不是失败）。走查停点前的已得条目照常返回（与 `lineup`/`starter`
/// 同口径）。
pub fn extract_perform_deaths(payload: &[u8], msg_type: Option<u16>) -> PerformDeaths {
    if !is_perform_family(msg_type) {
        return PerformDeaths {
            applicable: false,
            deaths: Vec::new(),
            walk_exact: false,
            note: format!("非表演族（msg_type={msg_type:?}）⇒ 不适用"),
        };
    }
    let mut out = PerformDeaths {
        applicable: true,
        deaths: Vec::new(),
        walk_exact: false,
        note: String::new(),
    };
    let walk = match walk_proto(payload, 0, payload.len()) {
        Ok(walk) => walk,
        // 区间恒为 `0..len`，此分支不可达；零 panic 纪律显式承载（不 `unwrap`）。
        Err(err) => {
            out.note = format!("载荷走查失败: {err}");
            return out;
        }
    };
    out.walk_exact = walk.exact();
    if !out.walk_exact {
        out.note = format!("载荷走查未收尾: {}", walk.reason);
    }

    // f1 容器：取最后一个（同号重复时后写覆盖 = 最新指令语义，与 starter 同口径）。
    let mut cmd: Option<Vec<u8>> = None;
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.0 == PERFORM_FIELD_CMD && field.1 == WIRE_LENGTH_DELIMITED {
            if let WireValue::Bytes(bytes) = value {
                cmd = Some(bytes.clone());
            }
        }
    }
    let Some(cmd) = cmd else {
        append_note(&mut out.note, "顶层 f1 未命中");
        return out;
    };

    let mut dropped = 0usize;
    for info in children(&cmd, PERFORM_FIELD_INFO) {
        match parse_dead_entry(&info) {
            Some(dead) => out.deaths.push(dead),
            None => dropped += 1,
        }
    }
    if dropped > 0 {
        append_note(
            &mut out.note,
            &format!("丢弃 {dropped} 条不完整 dead_info（f9/f1/f2 缺失）"),
        );
    }
    out
}

/// dead_info 块 → `PetDeath`：f1/f2 必须齐备（缺失 = 条目不完整，整体丢弃不猜）；
/// f3 缺省按事实透传为「缺省 0」与实测恒 0 兼容（`note` 不因此报警——五局 27/27 全带 f3=0，
/// 缺省路径仅在损坏帧可达）。
fn parse_dead_entry(info: &[u8]) -> Option<PetDeath> {
    // V46.1：walk_proto 是**递归打平**走查 ⇒ 严禁整条目走查（条目自身 f1(kind)/f2 会与
    // f9 内部字段混流）。分块取：f9=阵亡 id 对、f12=归属玩家容器（判别器），各自走查。
    let mut dead_blk: Option<Vec<u8>> = None;
    for blk in children(info, PERFORM_FIELD_DEAD) {
        dead_blk = Some(blk); // 取最后一个（同号重复 = 后写覆盖，与顶层 f1 同口径）
    }
    let dead_blk = dead_blk?;
    let dwalk = walk_proto(&dead_blk, 0, dead_blk.len()).ok()?;
    // f1/f2 的 protobuf repeated 语义（参考口径 pick_first）：第一值 = 侧别枚举（1/401），
    // 后续值 = 宠物 id/簇号（我方旧代码误读为整段 pet id）。
    let mut killer_vals: Vec<u64> = Vec::new();
    let mut dead_vals: Vec<u64> = Vec::new();
    let mut dead_type: u64 = 0;
    for (field, value) in dwalk.fields.iter().zip(dwalk.values.iter()) {
        if field.1 != WIRE_VARINT {
            continue;
        }
        let WireValue::Varint(n) = value else {
            continue;
        };
        let raw = u64::try_from(*n).unwrap_or(u64::MAX);
        match field.0 {
            DEAD_FIELD_KILLER => killer_vals.push(raw),
            DEAD_FIELD_DEAD => dead_vals.push(raw),
            DEAD_FIELD_TYPE => dead_type = raw,
            _ => {}
        }
    }
    // F-72 repeated 语义：**仅当首值是侧别枚举且后面还有值**时，首值才算枚举；
    // 单值 [1] / [401] 是合法宠物 id（低/高簇第 1 槽），不能当枚举吞掉。
    let actor_side = side_enum_of(&killer_vals);
    let target_side = side_enum_of(&dead_vals);
    let killer_id = first_pet_id(&killer_vals)?;
    let dead_id = first_pet_id(&dead_vals)?;
    // f12 → f1 → f1(varint) = 阵亡者归属玩家 id（判别器：与消费端我方 playerId 比对）
    let mut owner_id: Option<u64> = None;
    for container in children(info, 12) {
        if let Ok(w12) = walk_proto(&container, 0, container.len()) {
            for (f12no, f12v) in w12.fields.iter().zip(w12.values.iter()) {
                if f12no.0 == 1 {
                    if let WireValue::Bytes(owner_blk) = f12v {
                        if let Ok(wown) = walk_proto(owner_blk, 0, owner_blk.len()) {
                            for (ono, ov) in wown.fields.iter().zip(wown.values.iter()) {
                                if ono.0 == 1 {
                                    if let WireValue::Varint(n) = ov {
                                        owner_id = Some(u64::try_from(*n).unwrap_or(u64::MAX));
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    Some(PetDeath {
        killer_id,
        dead_id,
        actor_side,
        target_side,
        owner_id,
        dead_type,
    })
}

/// 侧别枚举（1 = 低簇 / 401 = 高簇）：**只有 repeated 首值且后续还有值**才算枚举。
/// 单值 `[1]`/`[401]` 是合法宠物 id，必须保留（ADR-453 D4）。
fn side_enum_of(vals: &[u64]) -> Option<u64> {
    match vals.first().copied() {
        Some(v) if vals.len() > 1 && (v == 1 || v == 401) => Some(v),
        _ => None,
    }
}

/// 取 repeated 中的宠物 id：首值是侧别枚举（且后续有值）⇒ 取次值；否则取首值。
/// 0 视为缺失（不猜）。
fn first_pet_id(vals: &[u64]) -> Option<u64> {
    let candidate = if side_enum_of(vals).is_some() {
        vals.get(1).copied()
    } else {
        vals.first().copied()
    };
    candidate.filter(|v| *v != 0)
}

/// 说明串累加（多处事实用 `；` 连接，避免后写覆盖前写）。
fn append_note(note: &mut String, extra: impl AsRef<str>) {
    if !note.is_empty() {
        note.push('；');
    }
    note.push_str(extra.as_ref());
}

/// 有符号还原（参考口径 `maybe_signed64` 同口径）：protobuf varint 无符号，≥2^63 视为负数
/// （伤害溢出 / HP 变化 / 能量增减可为负；坑清单 #3）。
fn maybe_signed(v: u64) -> i64 {
    if v >= 1u64 << 63 {
        (i128::from(v) - (1i128 << 64)) as i64
    } else {
        v as i64
    }
}

/// `f12` 容器 → `f2[*]` 同步块解析（ADR-102；字段语义与对表证据见 [`PetSyncInfo`] 文档）。
///
/// 只认已对表字段（1/2/3/11/12/13/25/26），无任何已认字段的块**跳过不猜**（f12 内的
/// f1/f3/f6 是 role/skill/pet_info 等其他容器，不在本函数职责内）；超 u64 的损坏值
/// 字段级跳过。复用 `children` 唯一子块提取实现（L2-011）。
fn parse_sync_blocks(container: &[u8]) -> Vec<PetSyncInfo> {
    let mut out = Vec::new();
    for block in children(container, 2) {
        let Ok(w) = walk_proto(&block, 0, block.len()) else {
            continue;
        };
        let mut rec = PetSyncInfo::default();
        for (field, value) in w.fields.iter().zip(w.values.iter()) {
            if field.1 != WIRE_VARINT {
                continue;
            }
            let WireValue::Varint(raw) = value else {
                continue;
            };
            let Ok(v) = u64::try_from(*raw) else {
                continue; // 超 u64（可达 2^70）= 损坏帧：字段级跳过，不整体丢弃其余块
            };
            match field.0 {
                1 => rec.target = Some(v),
                2 => rec.hp_change = Some(maybe_signed(v)),
                3 if v <= 99_999 => rec.hp_after = Some(v),
                // damage 取值：f11 优先、0/缺失回落 f13（参考口径 同口径，坑清单 #2）。
                11 if v > 0 => rec.damage = Some(v),
                12 => rec.overflow = Some(maybe_signed(v)),
                13 if rec.damage.is_none() => rec.damage = Some(v),
                25 => rec.energy_delta = Some(maybe_signed(v)),
                26 if v <= 99 => rec.energy_after = Some(v),
                // ADR-105：et=2 效果同步块（1746 条对表）——f14=buff_id / f15=层数变化 /
                // f16=层数结果。与伤害块同容器（f12.f2）但字段互斥出现（keyset 实证）。
                14 => rec.buff_id = Some(v),
                15 => rec.stack_change = Some(maybe_signed(v)),
                16 => rec.stack_result = Some(v),
                _ => {}
            }
        }
        if rec != PetSyncInfo::default() {
            out.push(rec);
        }
    }
    out
}

/// 效果块（et=2 f4 / et=3 f5 / et=10 f15）→ `PerformEffect`（ADR-104；语义与对表证据见
/// struct 文档）。effect_id（f3）缺失 ⇒ None（条目不完整不猜）；f1/f2 取**第一值**
/// （repeated 语义，参考口径 pick_first 同口径——实测第一值即簇 id）。
fn parse_effect_block(block: &[u8], with_change_type: bool, with_base: bool) -> Option<PerformEffect> {
    let w = walk_proto(block, 0, block.len()).ok()?;
    let mut effect_id: Option<u64> = None;
    let mut change_type: Option<u64> = None;
    let mut effect_base: Option<u64> = None;
    let mut actor: Option<u64> = None;
    let mut target: Option<u64> = None;
    // 2026-11-10：et=3 BattleBuffTrigger.f7 = perform_type（官方 schema）。
    let mut perform_type: Option<u64> = None;
    // ADR-198：et=2 的 f8 = `buff_info`（`BattleBuffInfo`）——层数 / 剩余回合 / 分类 / 隐藏。
    let mut buff: Option<PerformBuffInfo> = None;
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        match value {
            WireValue::Varint(x) if field.1 == WIRE_VARINT => {
                let v = u64::try_from(*x).unwrap_or(0);
                match field.0 {
                    1 if actor.is_none() => actor = Some(v),
                    2 if target.is_none() => target = Some(v),
                    3 => effect_id = Some(v),
                    4 if with_change_type => change_type = Some(v),
                    6 if with_base => effect_base = Some(v),
                    7 if with_base => perform_type = Some(v),
                    _ => {}
                }
            }
            WireValue::Bytes(child)
                if field.1 == WIRE_LENGTH_DELIMITED && field.0 == 8 && with_change_type =>
            {
                buff = parse_buff_change_info(child);
            }
            _ => {}
        }
    }
    Some(PerformEffect {
        effect_id: effect_id?,
        change_type,
        effect_base,
        actor,
        target,
        buff,
        perform_type,
    })
}

/// `BattleBuffChange.buff_info`（`BattleBuffInfo`；ADR-198）。
///
/// 字段锚（`battle_data.proto`）：`f2 buff_id / f3 append_round / f4 stack / f6 buff_type /
/// f26 is_hidden / f32 buff_left_round`。无 `buff_id` ⇒ `None`（条目不完整不猜）。
fn parse_buff_change_info(block: &[u8]) -> Option<PerformBuffInfo> {
    let w = walk_proto(block, 0, block.len()).ok()?;
    let mut info = PerformBuffInfo {
        buff_id: 0,
        stacks: 1,
        category: None,
        left_round: None,
        hidden: false,
        append_round: None,
    };
    let mut has_id = false;
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.1 != WIRE_VARINT {
            continue;
        }
        let WireValue::Varint(x) = value else {
            continue;
        };
        let v = u64::try_from(*x).unwrap_or(0);
        match field.0 {
            2 => {
                info.buff_id = v;
                has_id = true;
            }
            3 => info.append_round = Some(v),
            4 => info.stacks = i64::try_from(v).unwrap_or(i64::MAX),
            6 => info.category = Some(v),
            26 => info.hidden = v != 0,
            32 => info.left_round = Some(v),
            _ => {}
        }
    }
    if !has_id || info.buff_id == 0 {
        return None;
    }
    Some(info)
}

/// 换人块（et=13 f18）→ `PetChange`（ADR-105；语义与对表证据见 struct 文档）。
/// f1=玩家 id（必需，缺失 ⇒ None 不猜）；f2/f3=换下/换上簇（第一值）；
/// **f5=is_cmd（官方字段名，2026-11-10 schema 定案）**；f6=perform_type（枚举原值）。
fn parse_change_block(block: &[u8]) -> Option<PetChange> {
    let w = walk_proto(block, 0, block.len()).ok()?;
    let mut player_id: Option<u64> = None;
    let mut from_cluster: Option<u64> = None;
    let mut to_cluster: Option<u64> = None;
    let mut is_cmd: Option<u64> = None;
    let mut perform_type: Option<u64> = None;
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.1 != WIRE_VARINT {
            continue;
        }
        let WireValue::Varint(x) = value else {
            continue;
        };
        let v = u64::try_from(*x).unwrap_or(0);
        match field.0 {
            1 if player_id.is_none() => player_id = Some(v),
            2 if from_cluster.is_none() => from_cluster = Some(v),
            3 if to_cluster.is_none() => to_cluster = Some(v),
            5 if is_cmd.is_none() => is_cmd = Some(v),
            6 if perform_type.is_none() => perform_type = Some(v),
            _ => {}
        }
    }
    Some(PetChange {
        player_id: player_id?,
        from_cluster,
        to_cluster,
        is_cmd: is_cmd.map(|v| v != 0),
        perform_type,
        arg5: is_cmd,
    })
}

/// 一条换人事件（`et=13` f18；ADR-105 · 2026-10-12）。
///
/// 字段语义 50 条离线对表定案（`docs/adr/ADR-105 §2`）：f1=换人方玩家 id（与 0x132c f13
/// 同空间）；**f2=换下簇、f3=换上簇**（簇 id 空间；方向证据：换人条目后同帧首次 et=1
/// 施放者簇恒 = f3，frame_07/14 双帧互证）。**f5 = `is_cmd`（官方 schema `BattleChangePet.f5`，
/// 2026-11-10 定案）**：`true` = 玩家指令换人，`false` = **强制换人**（阵亡补位 / 技能强制换）。
/// 这条把「强制换人靠引擎推断」彻底改成了协议直读。`f6 = perform_type`（`ChangePetPerformType`
/// 枚举原值；本机样本恒 0，语义未取证 ⇒ 原样透传）。
///
/// **回合归属（ADR-105 P2 定案）**：换人事件紧跟阵亡段且先于下一回合 0x131a（游戏在
/// 换人选择时阻塞推进）⇒ 强制换人归**阵亡回合**——与本项目对战规则一致；旧显示层
/// （V60b「下一只施放宠变了才反推」）晚一拍归下一回合是派生缺陷，非规则错。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PetChange {
    /// f1：换人方玩家 id。
    pub player_id: u64,
    /// f2：换下簇 id。
    pub from_cluster: Option<u64>,
    /// f3：换上簇 id。
    pub to_cluster: Option<u64>,
    /// f5：**is_cmd**——`true` = 玩家主动换人；`false` = 强制换人（阵亡补位/技能使然）。
    /// `None` = 帧内无该字段（旧格式）。
    pub is_cmd: Option<bool>,
    /// f6：`perform_type`（官方 `ChangePetPerformType` 枚举原值；未取证，不解释）。
    pub perform_type: Option<u64>,
    /// f5 原值（**兼容字段**，等于 `is_cmd` 的 0/1；新代码请用 `is_cmd`）。
    pub arg5: Option<u64>,
}

/// 复活事件（`et=8` f10；官方 `BattleReviveInfo`）。
///
/// 字段（schema 2026-11-10）：`f1 caster_id`（复活来源/施术者簇）、`f2 pet`（`BattlePetInfo`，
/// 未展开——复活目标以 `caster_id` 之外的协议表述尚需实测）、`f3 uin`（归属玩家）。
/// 只取**可判**的两项：施术者簇与归属 uin；目标身份不在本层猜（L1-019）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReviveEvent {
    /// f1：caster_id（复活来源簇）。
    pub caster_id: Option<u64>,
    /// f3：uin（归属玩家 id）。
    pub uin: Option<u64>,
}

/// 补给 / 强制换入（`et=37` f45；官方 `BattleSupplyPetPlayerInfo`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SupplyPetPlayerInfo {
    /// f1：player_id（哪一方的补给）。
    pub player_id: Option<u64>,
    /// f2：pet_infos[]（`f1 pet_id` 簇 / `f2 pet_pos` 位次）。
    pub pets: Vec<SupplyPetEntry>,
}

/// 单条补给精灵。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SupplyPetEntry {
    /// f1：pet_id（簇）。
    pub pet_id: Option<u64>,
    /// f2：pet_pos（位次；语义未取证，原样透传）。
    pub pet_pos: Option<u64>,
}

/// 共鸣魔法使用（`et=50` f51；官方 `BattleFeatureResonance{f1 pet_id}`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeatureResonance {
    /// f1：pet_id（触发共鸣的精灵簇）。
    pub pet_id: Option<u64>,
}

/// 解析复活块（f1 caster_id / f3 uin；f2 不展开）。
fn parse_revive_block(block: &[u8]) -> Option<ReviveEvent> {
    let w = walk_proto(block, 0, block.len()).ok()?;
    let mut caster_id: Option<u64> = None;
    let mut uin: Option<u64> = None;
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.1 != WIRE_VARINT {
            continue;
        }
        let WireValue::Varint(x) = value else { continue };
        let v = u64::try_from(*x).unwrap_or(0);
        match field.0 {
            1 if caster_id.is_none() => caster_id = Some(v),
            3 if uin.is_none() => uin = Some(v),
            _ => {}
        }
    }
    if caster_id.is_none() && uin.is_none() {
        return None;
    }
    Some(ReviveEvent { caster_id, uin })
}

/// 解析补给块（f1 player_id / f2 pet_infos[]{f1 pet_id, f2 pet_pos}）。
fn parse_supply_block(block: &[u8]) -> Option<SupplyPetPlayerInfo> {
    let w = walk_proto(block, 0, block.len()).ok()?;
    let mut player_id: Option<u64> = None;
    let mut pets: Vec<SupplyPetEntry> = Vec::new();
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        match (field.0, value) {
            (1, WireValue::Varint(x)) if player_id.is_none() => {
                player_id = Some(u64::try_from(*x).unwrap_or(0));
            }
            (2, WireValue::Bytes(inner)) => {
                let Ok(pw) = walk_proto(inner, 0, inner.len()) else { continue };
                let mut pet_id: Option<u64> = None;
                let mut pet_pos: Option<u64> = None;
                for (f2, v2) in pw.fields.iter().zip(pw.values.iter()) {
                    if f2.1 != WIRE_VARINT {
                        continue;
                    }
                    let WireValue::Varint(x) = v2 else { continue };
                    let v = u64::try_from(*x).unwrap_or(0);
                    match f2.0 {
                        1 if pet_id.is_none() => pet_id = Some(v),
                        2 if pet_pos.is_none() => pet_pos = Some(v),
                        _ => {}
                    }
                }
                pets.push(SupplyPetEntry { pet_id, pet_pos });
            }
            _ => {}
        }
    }
    if player_id.is_none() && pets.is_empty() {
        return None;
    }
    Some(SupplyPetPlayerInfo { player_id, pets })
}

/// 解析共鸣魔法块（f1 pet_id）。
fn parse_resonance_block(block: &[u8]) -> Option<FeatureResonance> {
    let w = walk_proto(block, 0, block.len()).ok()?;
    let mut pet_id: Option<u64> = None;
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.1 != WIRE_VARINT || field.0 != 1 {
            continue;
        }
        let WireValue::Varint(x) = value else { continue };
        pet_id = Some(u64::try_from(*x).unwrap_or(0));
        break;
    }
    Some(FeatureResonance { pet_id })
}

/// 一条宠物同步块（`0x1324` 条目内 `f12.f2[*]`；ADR-102 · 2026-10-12）。
///
/// 字段语义经 25 帧离线对表定案（`docs/adr/ADR-102-§2`，走查值锚定单测）：
/// - **damage 逐段下发**（每 hit 一块）：同技能连击 = 多条 et=4 各带一块（7130130 五连击
///   `17×5`、hp `450→433→416→399→382` 逐步递减）；
/// - **`f1` = 目标簇 id**（与技能层 `f6.f2` 同空间，非 1/401 侧别枚举；实测全帧
///   f1 ∈ {1,2,401..404} 恒与该条目目标一致）；
/// - **damage（f11/f13，f11 优先、0/缺失回落 f13）= 未截断真伤害**；overflow（f12，有符号）
///   = 剩余血 − 伤害（击杀时负；追打 0 血尸体段如实 = −damage）；
/// - hp_change（f2，有符号）= 实扣血量（0 下限钳制——击杀段 = 剩余血而非 damage）；
///   hp_after（f3）= 权威绝对值（0..=99999）；
/// - 能量（et=1 同构块）：energy_delta（f25，有符号）/ energy_after（f26，0..=99）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PetSyncInfo {
    /// f1：目标簇 id（原样透传；参考口径 名 target_side，实测为簇 id 空间）。
    pub target: Option<u64>,
    /// f2：实扣血量（有符号还原；击杀段 = 剩余血，尸体段 = 0）。
    pub hp_change: Option<i64>,
    /// f3：变化后 HP 绝对值（权威真值；0..=99999）。
    pub hp_after: Option<u64>,
    /// f11/f13 合并：未截断真伤害（f11 优先，0/缺失回落 f13；无伤害字段 = None）。
    pub damage: Option<u64>,
    /// f12：溢出（有符号还原；= 剩余血 − 伤害，击杀时负）。
    pub overflow: Option<i64>,
    /// f25：能量变化（有符号还原；et=1 施法块携带）。
    pub energy_delta: Option<i64>,
    /// f26：能量终值（0..=99）。
    pub energy_after: Option<u64>,
    /// f14：buff id（et=2 效果同步块携带；ADR-105 · 1746 条对表）。
    pub buff_id: Option<u64>,
    /// f15：层数变化（有符号还原）。
    pub stack_change: Option<i64>,
    /// f16：层数结果（变化后层数；显示「物攻+{层数×10}%」的真值源）。
    pub stack_result: Option<u64>,
}

/// 一条效果事件（`et=2` f4 / `et=3` f5 / `et=10` f15；ADR-104 · 2026-10-12）。
///
/// 字段语义 16 帧离线对表定案（`docs/adr/ADR-104 §2`）：f1=施加方簇 / f2=承受方簇
/// （**簇 id 空间**，含跨簇施加 `f1=406,f2=3`）；f3=effect_id（20xxxxx 效果命名空间，
/// **原样透传非 ×100**）；et=2 f4=变更类型（参考口径 `BuffChangeType`：1=ADD/2=CHANGE/3=REMOVE，
/// 三态全实证）；et=3 f6=effect_base（buffbase 家族 id，**非恒 effect_id÷10**：
/// 20011575→2001081；同 effect_id 可对应不同 buffbase）。et=3 同帧重复=回合 tick。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PerformEffect {
    /// 效果 id（f3；20xxxxx 效果/增益命名空间原样）。
    pub effect_id: u64,
    /// 变更类型（仅 et=2 f4：1=ADD/2=CHANGE/3=REMOVE；et=3/10 无此字段 = None）。
    pub change_type: Option<u64>,
    /// buffbase id（仅 et=3 f6；家族变体 id）。
    pub effect_base: Option<u64>,
    /// 施加方簇 id（f1 第一值）。
    pub actor: Option<u64>,
    /// 承受方簇 id（f2 第一值）。
    pub target: Option<u64>,
    /// **`buff_info`（仅 et=2 f8，ADR-198）**——层数 / 剩余回合 / 分类 / 隐藏。
    /// `None` = 本帧该事件未携带 buff_info（协议允许；不是解析失败）。
    pub buff: Option<PerformBuffInfo>,
    /// **`f7 perform_type`（仅 et=3 `BattleBuffTrigger`，官方 schema 2026-11-10）**——
    /// 触发类型（`PerformType` 系枚举原值）。**原样透传不解释**；`None` = 帧内无该字段。
    ///
    /// 为什么补：et=3 是「效果触发」，协议同时给了 `caster_id(f1)/target_id(f2)/perform_type(f7)`
    /// ⇒ 效果**归属**不必再靠引擎推断（此前只取了 buff_id/base）。
    pub perform_type: Option<u64>,
}

/// `BattleBuffChange.buff_info` 的协议事实（ADR-198；字段锚见 `parse_buff_change_info`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PerformBuffInfo {
    /// `f2`：buff id。
    pub buff_id: u64,
    /// `f4`：**变化后的层数**（快照口径同字段为当前层）。
    pub stacks: i64,
    /// `f6`：`buff_type`（1 属性等级 / 2 减益 / 3 增益 / 4 印记·场地 / 5 特殊叠加）。
    pub category: Option<u64>,
    /// `f32`：剩余回合（999 = 长期）。
    pub left_round: Option<u64>,
    /// `f26`：隐藏标记（协议声明不对外展示）。
    pub hidden: bool,
    /// `f3`：施加回合。
    pub append_round: Option<u64>,
}

/// 一条表演事件（`0x1324` 条目；V34 依第三方参考项目的字段路径知识实现 ——
/// R-3 红线：仅借鉴**协议字段路径**（客观事实），代码为本仓独立实现）。

/// 2026-10-20（F-166）：**进化瞬间下发的技能栏**（参考项目 schema 实证）。
///
/// `BattlePerformType`: BPT_PET_EVOLUTION=20（`BattlePerformInfo.pet_evolution=25`）与
/// BPT_DATA_UPDATE=35（`BattlePerformInfo.data_update=44`）都会携带宠物当前技能栏：
/// - et=20：`BattlePetEvolution{pet_id=1, pet_info=2}` → `BattlePetInfo.battle_inside_pet_info=1`
///   → `BattleInsidePetInfo.skill_round_data=8[]`（`PetSkillRoundData{id=1, pos=25}`）；
/// - et=35：`BattleDataUpdate.pet_skill=7` → `BattlePetSkillUpdateInfo{pet_id=1, skills=2[]}`。
///
/// 这就是「用进化之力的一瞬间就能拿到 6/7 技」的协议来源，不依赖视觉、也不需要等施放观测。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PetSkillSlot {
    pub skill_id: u64,
    pub pos: Option<u64>,
    /// `f3`：`SkillActiveType`（2 = SAT_FEATURE 特性；ADR-198）。
    ///
    /// 特性行判据 = `skill_type == 2 && pos == 12`（`PET_FEATURE_SKILL_POS`）——
    /// 此前该字段被丢弃，特性行与普通技能行不可区分（特性真值落不了账）。
    pub skill_type: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PerformEvent {
    /// 事件类型（`f1`）：1=技能施放 / 4=伤害 / 7=阵亡 / 2=效果施加 / 3=效果层数 / 10=效果链接。
    pub event_type: u64,
    /// 动作序号（`f2`）。
    pub index: u64,
    /// 事件序（`f39`）。
    pub ordinal: u64,
    /// **帧级序号**（perform 容器 `f5`；参考口径 `packet_index` 同源）。F-75b（2026-10-11
    /// 60 帧落盘实证）：`index`/`ordinal` **跨施放撞车**（聚能恒 `(1,1)`、愿力冲击恒
    /// `(1,1)`——同技能多次施放三元组恒等），而 packet_index 56/56 帧全唯一。去重身份
    /// 必须并入本字段：同帧跨 poll 重读 = 同键（F-44① 拦重放初衷），新帧新施放 = 新键
    /// （recast 不再被整局吞没——实锤「敌技缺[聚能]×N / 愿力冲击 2 次被吞只显 1 次」）。
    /// 旧格式帧无 f5 ⇒ 0（消费端键回退）。
    pub packet_index: u64,
    /// 技能 id（`et=1` 的 `f3.f3` ÷100 归一；`et=4` 的 `f6.f3`）。**技能池无此数据** —
    /// 这是「本回合使用了哪个技能」的真值来源。
    pub skill_id: Option<u64>,
    /// **施放者槽位编码**（`f3.f1` 第一值**原样**；F-80 归属 v5）：v3 定案（2026-10-09
    /// 两局手动记录 55+ 样本零反例）——**1..6 = 我方 roster 槽 1..6、401..406 = 敌方
    /// roster 槽 1..6**（槽号同时编码侧别：<400 我方 / ≥400 敌方）。F-64 曾只保留
    /// ∈{1,401} 的侧别枚举 ⇒ 我方 2..6 槽施放的槽位信息被丢弃（实机归属翻车根因）。
    /// 本字段 = 原始观测值，语义解码归 TS 消费端（`resolveActorAttribution`）。
    pub actor_slot: Option<u64>,
    /// **施放者侧别枚举**（`f3.f1` 第一值；1=我方/401=敌方，参考口径 `SIDE_NAMES` 同源）。
    /// field 1 可重复——第一值=侧别枚举，后续值=其他语义（槽位号等）。
    pub actor_side: Option<u64>,
    /// **施放者 playerId**（2026-11-12 局4 新增，raw 反解实证：`f37.f1` > 1e8）。
    ///
    /// 为什么需要：本局 909 条内层事件里 `actorSide` 仅 0.8%、`actorSlot` 8.8%——
    /// 大量事件（et=29 等）的归属只出现在 f37 块里，旧解析完全没读 ⇒ 面板「未知目标」、
    /// 阵营错、自造阵亡。playerId 无歧义，侧别由消费端拿本局 `myPlayerId` 比对得出
    /// （identity 判定已有），不做本地枚举猜测。
    pub actor_player_id: Option<u64>,
    /// **目标侧别枚举**（`f3.f2` 第一值；1=我方/401=敌方，参考口径 `_extract_skill_ref` 同源）。
    /// 旧代码误命名 target_cluster（簇号）——参考口径 明确叫 target_side，语义是**侧别枚举**。
    pub target_side: Option<u64>,
    /// 目标簇 id（`f3.f2` 后续值；侧别枚举之外的冗余观测，供离线解码）。
    pub target_cluster: Option<u64>,
    /// 阵亡信息（`et=7`，f9）。
    pub dead: Option<PetDeath>,
    /// 同步块（`f12.f2[*]`；ADR-102）：et=4 伤害/血量块、et=1 能量块。空 = 本条目无同步数据。
    pub sync: Vec<PetSyncInfo>,
    /// 效果事件（`et=2` f4 / `et=3` f5 / `et=10` f15；ADR-104）。
    pub effect: Option<PerformEffect>,
    /// 换人事件（`et=13` f18；ADR-105）。含 `is_cmd`：**玩家主动换人 vs 强制换人**由协议
    /// 直接给出（官方 schema `BattleChangePet.f5`），不再靠引擎推断。
    pub change: Option<PetChange>,
    /// **复活**（`et=8` f10；官方 `BattleReviveInfo`，2026-11-10 schema 定案）。
    /// 此前未解析 ⇒ 复活后的精灵被误当「换入已阵亡簇」。
    pub revive: Option<ReviveEvent>,
    /// **补给 / 强制换入**（`et=37` f45；官方 `BattleSupplyPetPlayerInfo`，2026-11-10 定案）。
    pub supply: Option<SupplyPetPlayerInfo>,
    /// **共鸣魔法**（`et=50` f51；官方 `BattleFeatureResonance{f1 pet_id}`，2026-11-10 定案）。
    pub resonance: Option<FeatureResonance>,
    /// 2026-10-20（F-166）：技能栏更新所属宠物（et=20/35）。
    pub pet_id: Option<u64>,
    /// 2026-10-20（F-166）：进化/数据更新下发的技能栏（按 pos 排序后消费）。
    pub skill_bar: Vec<PetSkillSlot>,
    /// ADR-199：天气变化（`BattlePerformInfo.f29 BattleWeatherChange`）——
    /// `f2 weather_id / f5 weather_expire_round`。None = 本条目无天气事件。
    pub weather: Option<PerfWeather>,
}

/// `BattleWeatherChange`（perform f29）的协议事实。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PerfWeather {
    /// `f2`：`WeatherType` 原值。
    pub weather_id: u64,
    /// `f5`：天气到期回合（0 常见 = 未携带/永久）。
    pub expire_round: Option<u64>,
}

/// 解析 `BattleWeatherChange`（f2 weather_id / f5 weather_expire_round）。
fn parse_weather_block(block: &[u8]) -> Option<PerfWeather> {
    let w = walk_proto(block, 0, block.len()).ok()?;
    let mut weather_id: Option<u64> = None;
    let mut expire_round: Option<u64> = None;
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.1 != WIRE_VARINT {
            continue;
        }
        let WireValue::Varint(x) = value else {
            continue;
        };
        let v = u64::try_from(*x).unwrap_or(0);
        match field.0 {
            2 => weather_id = Some(v),
            5 => expire_round = Some(v),
            _ => {}
        }
    }
    Some(PerfWeather {
        weather_id: weather_id?,
        expire_round,
    })
}

/// 解析单条 `PetSkillRoundData`（f1=id / f3=type / f39=skill_id / f25=pos）。
fn parse_pet_skill_round(blk: &[u8]) -> Option<PetSkillSlot> {
    let w = walk_proto(blk, 0, blk.len()).ok()?;
    let mut id: Option<u64> = None;
    let mut alt: Option<u64> = None;
    let mut pos: Option<u64> = None;
    let mut skill_type: Option<u64> = None;
    for (f, v) in w.fields.iter().zip(w.values.iter()) {
        if f.1 != WIRE_VARINT {
            continue;
        }
        let WireValue::Varint(x) = v else { continue };
        let n = u64::try_from(*x).unwrap_or(0);
        match f.0 {
            1 => id = Some(n),
            3 => skill_type = Some(n),
            39 => alt = Some(n),
            25 => pos = Some(n),
            _ => {}
        }
    }
    let raw = id.or(alt)?;
    // 施放通道 id 为 ×100 编码（≥1e8 归一）；7 位真 id 保留。
    let norm = if raw >= 100_000_000 { raw / 100 } else { raw };
    Some(PetSkillSlot {
        skill_id: norm,
        pos,
        skill_type,
    })
}

/// 取容器内指定重复字段（f8 = 场内宠物技能栏 / f2 = 数据更新技能表）的 `PetSkillRoundData` 列表。
fn parse_skill_bar_entries(blk: &[u8], field_no: u32) -> Vec<PetSkillSlot> {
    let Ok(w) = walk_proto(blk, 0, blk.len()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (f, v) in w.fields.iter().zip(w.values.iter()) {
        if f.0 != field_no || f.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(b) = v else { continue };
        if let Some(s) = parse_pet_skill_round(b) {
            out.push(s);
        }
    }
    out
}

/// 从表演族帧体（`0x1324`/`0x13f3`/`0x13fc`）抽取全部表演事件（技能施放/伤害/阵亡等）。
///
/// **字段路径来源**：第三方参考项目 `Roco-Kingdom-Protocol-Parser` 的 `refimpl_proto_battle.py`
/// （用户提供线索 2026-09-23；R-3：仅作认知来源，本实现独立编写）。
/// 路径：`f1 → f2[](条目) → f1=事件类型；et=1 → f3.f3=skill_id_x100；et=7 → f9=dead_info`。
/// **技能 id 归一**：协议内为 `skill_id × 100`（≥100000），÷100 得技能表 id。
///
/// ADR-423 D1：`0x13f3`（预演）/`0x13fc`（PVP 表演）与 `0x1324` 容器同构，统一入口
/// （`is_perform_family` 单点判定）；证据局唯一的战斗帧即 `0x13f3`，旧实现在此静默丢弃。
pub fn extract_perform_events(payload: &[u8], msg_type: Option<u16>) -> Vec<PerformEvent> {
    if !is_perform_family(msg_type) {
        return Vec::new();
    }
    let Ok(walk) = walk_proto(payload, 0, payload.len()) else {
        return Vec::new();
    };
    let mut cmd: Option<Vec<u8>> = None;
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.0 == PERFORM_FIELD_CMD && field.1 == WIRE_LENGTH_DELIMITED {
            if let WireValue::Bytes(b) = value {
                cmd = Some(b.clone());
            }
        }
    }
    let Some(cmd) = cmd else {
        return Vec::new();
    };
    // F-75b：容器级字段先行——f5 = packet_index（帧级序号，事件身份维度，见 struct 文档）。
    let mut packet_index = 0u64;
    if let Ok(cw) = walk_proto(&cmd, 0, cmd.len()) {
        for (field, value) in cw.fields.iter().zip(cw.values.iter()) {
            if field.0 == 5 && field.1 == WIRE_VARINT {
                if let WireValue::Varint(x) = value {
                    packet_index = u64::try_from(*x).unwrap_or(0);
                }
            }
        }
    }
    let mut out = Vec::new();
    for info in children(&cmd, PERFORM_FIELD_INFO) {
        let Ok(w) = walk_proto(&info, 0, info.len()) else {
            continue;
        };
    let mut event_type = 0u64;
    let mut index = 0u64;
    let mut ordinal = 0u64;
    let mut skill_id: Option<u64> = None;
    let mut actor_slot: Option<u64> = None;
    let mut actor_side: Option<u64> = None;
    // ★ 2026-11-12 局4：施放者 playerId（f37.f1 / >1e8）；侧别由消费端用本局 myPlayerId 判定。
    let mut actor_player_id: Option<u64> = None;
    let mut target_side: Option<u64> = None;
    let mut target_cluster: Option<u64> = None;
    let mut dead: Option<PetDeath> = None;
    let mut sync: Vec<PetSyncInfo> = Vec::new();
    let mut effect: Option<PerformEffect> = None;
    let mut change: Option<PetChange> = None;
    // 2026-11-10（官方 schema 定案）：复活 / 补给（强制换入）/ 共鸣魔法 三类此前未解析。
    let mut revive: Option<ReviveEvent> = None;
    let mut supply: Option<SupplyPetPlayerInfo> = None;
    let mut resonance: Option<FeatureResonance> = None;
    // 2026-10-20（F-166）：进化解锁的技能栏（et=20/35）。
    let mut pet_id: Option<u64> = None;
    let mut skill_bar: Vec<PetSkillSlot> = Vec::new();
    // ADR-199：天气变化（perform f29；任意 et 都可能携带）。
    let mut weather: Option<PerfWeather> = None;
        for (field, value) in w.fields.iter().zip(w.values.iter()) {
            let n = match value {
                WireValue::Varint(n) => u64::try_from(*n).unwrap_or(0),
                _ => 0,
            };
            match field.0 {
                1 if field.1 == WIRE_VARINT => event_type = n,
                2 if field.1 == WIRE_VARINT => index = n,
                39 if field.1 == WIRE_VARINT => ordinal = n,
                // et=1：技能施放 —— f3（块）→ f1=施放者段内槽位(1基)、f2=受击目标簇、f3=skill_id_x100
                3 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 1 => {
                    if let WireValue::Bytes(blk) = value {
                        if let Ok(wb) = walk_proto(blk, 0, blk.len()) {
                            for (f2, v2) in wb.fields.iter().zip(wb.values.iter()) {
                                if f2.1 != WIRE_VARINT {
                                    continue;
                                }
                                if let WireValue::Varint(x) = v2 {
                                    let raw = u64::try_from(*x).unwrap_or(0);
                                    match f2.0 {
                                        // F-64：field 1 可重复出现（protobuf repeated）——
                                        // 第一值 = 侧别枚举（1=我方/401=敌方，参考口径 pick_first），
                                        // 后续值 = 其他语义（槽位号等，保留为原始观测）。
                                        // F-80：第一值**原样**入 `actor_slot`（v3 定案：
                                        // 1..6/401..406 = 侧别+槽位编码——仅 1/401 时与枚举
                                        // 重合，2..6/402..406 是槽位信息不得丢弃）。
                                        1 => {
                                            if actor_slot.is_none() {
                                                actor_slot = Some(raw);
                                            }
                                            if (raw == 1 || raw == 401) && actor_side.is_none() {
                                                actor_side = Some(raw);
                                            }
                                        }
                                        // F-64：field 2 同构——第一值 = target_side（1/401），
                                        // 后续值 = target_cluster（簇号等）。
                                        2 => {
                                            if (raw == 1 || raw == 401) {
                                                if target_side.is_none() {
                                                    target_side = Some(raw);
                                                }
                                            } else {
                                                target_cluster = Some(raw);
                                            }
                                        }
                                        3 => {
                                            // ≥100000 ⇒ ×100 编码，÷100 归一（第三方口径同源）。
                                            skill_id = Some(if raw >= 100_000 { raw / 100 } else { raw });
                                        }
                                        _ => {}
                                    }
                                }
                            }
                        }
                    }
                }
                // et=4：伤害 —— f6（块）→ 同构（f1=施放者槽位、f2=受击目标簇、f3=skill_id_x100）
                6 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 4 && skill_id.is_none() => {
                    if let WireValue::Bytes(blk) = value {
                        if let Ok(wb) = walk_proto(blk, 0, blk.len()) {
                            for (f2, v2) in wb.fields.iter().zip(wb.values.iter()) {
                                if f2.1 != WIRE_VARINT {
                                    continue;
                                }
                                if let WireValue::Varint(x) = v2 {
                                    let raw = u64::try_from(*x).unwrap_or(0);
                                    match f2.0 {
                                        // F-64：同 et=1 的 field-1/2 重复语义（F-80：f1 第一值
                                        // 原样入 actor_slot）。
                                        1 => {
                                            if actor_slot.is_none() {
                                                actor_slot = Some(raw);
                                            }
                                            if (raw == 1 || raw == 401) && actor_side.is_none() {
                                                actor_side = Some(raw);
                                            }
                                        }
                                        2 => {
                                            if (raw == 1 || raw == 401) {
                                                if target_side.is_none() {
                                                    target_side = Some(raw);
                                                }
                                            } else {
                                                target_cluster = Some(raw);
                                            }
                                        }
                                        3 => {
                                            skill_id = Some(if raw >= 100_000 { raw / 100 } else { raw });
                                        }
                                        _ => {}
                                    }
                                }
                            }
                        }
                    }
                }
                // et=7：阵亡 —— f9（dead_info，f1=caster/f2=target/f3=type）
                9 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 7 => {
                    if let WireValue::Bytes(blk) = value {
                        dead = parse_dead_entry(blk);
                    }
                }
                // ADR-102：f12 同步容器（任意 et）→ f2[*] 伤害/血量/能量块。
                12 if field.1 == WIRE_LENGTH_DELIMITED => {
                    if let WireValue::Bytes(blk) = value {
                        sync.extend(parse_sync_blocks(blk));
                    }
                }
                // ★ 2026-11-12 局4（raw 反解实证）：**f13 / f37 = 归属块**，现行解析完全没读，
                // 导致 actorSide 0.8% / dead* 全 0% ⇒ 面板「未知目标」、阵营错、自造阵亡。
                //   f37 = { f1=playerId, f2=skillId(×100), f3=cluster }（et=29 实测）
                //   f13 = { f1=actorCluster, f2=targetCluster, f3=skillId }（et=9 实测）
                // 只在既有分支没拿到值时填充（不覆盖 et 专属语义）；playerId 无歧义，
                // 侧别由消费端用本局 myPlayerId 判定（identity 已有），不做本地猜测。
                37 if field.1 == WIRE_LENGTH_DELIMITED => {
                    if let WireValue::Bytes(blk) = value {
                        if let Ok(wb) = walk_proto(blk, 0, blk.len()) {
                            for (f2, v2) in wb.fields.iter().zip(wb.values.iter()) {
                                let WireValue::Varint(x) = v2 else { continue };
                                let raw = u64::try_from(*x).unwrap_or(0);
                                match f2.0 {
                                    1 if raw > 100_000_000 => actor_player_id = Some(raw),
                                    2 if raw >= 100_000 && skill_id.is_none() => {
                                        // ★ f37.f2 是**原始技能 id**（实测 7010070/7070150 均为 7 位），
                                        // 不是 et=1/et=4 那套 ×100 编码 ⇒ 直接采用，不做 ÷100。
                                        skill_id = Some(raw);
                                    }
                                    3 if actor_slot.is_none()
                                        && ((1..=6).contains(&raw) || (401..=406).contains(&raw)) =>
                                    {
                                        actor_slot = Some(raw)
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                }
                13 if field.1 == WIRE_LENGTH_DELIMITED => {
                    if let WireValue::Bytes(blk) = value {
                        if let Ok(wb) = walk_proto(blk, 0, blk.len()) {
                            let mut clusters: Vec<u64> = Vec::new();
                            for (f2, v2) in wb.fields.iter().zip(wb.values.iter()) {
                                let WireValue::Varint(x) = v2 else { continue };
                                let raw = u64::try_from(*x).unwrap_or(0);
                                match f2.0 {
                                    1 | 2 if (1..=6).contains(&raw) || (401..=406).contains(&raw) => {
                                        clusters.push(raw);
                                    }
                                    3 if raw >= 100_000 && skill_id.is_none() => {
                                        // 同 f37.f2：原始技能 id，不做 ÷100（实测 1004027 亦为真 id）。
                                        skill_id = Some(raw);
                                    }
                                    _ => {}
                                }
                            }
                            if actor_slot.is_none() {
                                if let Some(first) = clusters.first() {
                                    actor_slot = Some(*first);
                                }
                            }
                            if target_cluster.is_none() {
                                if let Some(second) = clusters.get(1) {
                                    target_cluster = Some(*second);
                                }
                            }
                        }
                    }
                }
                // ADR-199：f29 = BattleWeatherChange（f2 weather_id / f5 expire），任意 et 携带。
                29 if field.1 == WIRE_LENGTH_DELIMITED => {
                    if let WireValue::Bytes(blk) = value {
                        if let Some(w) = parse_weather_block(blk) {
                            weather = Some(w);
                        }
                    }
                }
                // ADR-104：效果事件 —— et=2 f4（施加/变更/移除三态）/ et=3 f5（触发 tick，
                // 带 effect_base）/ et=10 f15（SHOW_LETTERS 飘字，纯表现层）。
                4 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 2 => {
                    if let WireValue::Bytes(blk) = value {
                        effect = parse_effect_block(blk, true, false);
                    }
                }
                5 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 3 => {
                    if let WireValue::Bytes(blk) = value {
                        effect = parse_effect_block(blk, false, true);
                    }
                }
                15 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 10 => {
                    if let WireValue::Bytes(blk) = value {
                        effect = parse_effect_block(blk, false, false);
                    }
                }
                // ADR-105：换人事件 —— et=13 f18（玩家 id + 换下/换上簇对）。
                18 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 13 => {
                    if let WireValue::Bytes(blk) = value {
                        change = parse_change_block(blk);
                    }
                }
                // 2026-11-10（官方 schema 定案）：**复活** —— et=8 BPT_REVIVE f10
                // BattleReviveInfo{f1 caster_id, f2 pet, f3 uin}。此前完全未解析 ⇒
                // 「换入已阵亡簇」只能当可疑提示（实际是复活）。
                10 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 8 => {
                    if let WireValue::Bytes(blk) = value {
                        revive = parse_revive_block(blk);
                    }
                }
                // 2026-11-10（官方 schema 定案）：**补给/强制换入** —— et=37 BPT_SUPPLY_PET
                // f45 BattleSupplyPetPlayerInfo{f1 player_id, f2 pet_infos[]{f1 pet_id, f2 pet_pos}}。
                // 此前整条事件类型被当空事件丢弃（198 局实测 21 例）。
                45 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 37 => {
                    if let WireValue::Bytes(blk) = value {
                        supply = parse_supply_block(blk);
                    }
                }
                // 2026-11-10（官方 schema 定案）：**共鸣魔法** —— et=50 BPT_FEATURE_RESONANCE
                // f51 BattleFeatureResonance{f1 pet_id}。此前未解析（本机语料 0 例，通道先建好）。
                51 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 50 => {
                    if let WireValue::Bytes(blk) = value {
                        resonance = parse_resonance_block(blk);
                    }
                }
                // 2026-10-20（F-166）：**进化瞬间的技能栏真值**。
                // et=20 BPT_PET_EVOLUTION f25 = BattlePetEvolution{pet_id, pet_info}
                //   pet_info(f2) → BattlePetInfo.f1 inside → BattleInsidePetInfo.f8 skill_round_data[]
                25 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 20 => {
                    if let WireValue::Bytes(blk) = value {
                        if let Ok(w2) = walk_proto(blk, 0, blk.len()) {
                            for (f2, v2) in w2.fields.iter().zip(w2.values.iter()) {
                                if f2.0 == 1 && f2.1 == WIRE_VARINT {
                                    if let WireValue::Varint(x) = v2 {
                                        pet_id = Some(u64::try_from(*x).unwrap_or(0));
                                    }
                                }
                                if f2.0 == 2 && f2.1 == WIRE_LENGTH_DELIMITED {
                                    if let WireValue::Bytes(pi) = v2 {
                                        if let Ok(pw) = walk_proto(pi, 0, pi.len()) {
                                            for (f3, v3) in pw.fields.iter().zip(pw.values.iter()) {
                                                if f3.0 == 1 && f3.1 == WIRE_LENGTH_DELIMITED {
                                                    if let WireValue::Bytes(inside) = v3 {
                                                        let bar = parse_skill_bar_entries(inside, 8);
                                                        if !bar.is_empty() { skill_bar = bar; }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                // et=35 BPT_DATA_UPDATE f44 = BattleDataUpdate.pet_skill(f7) → {pet_id, skills[]}
                44 if field.1 == WIRE_LENGTH_DELIMITED && event_type == 35 => {
                    if let WireValue::Bytes(blk) = value {
                        if let Ok(w2) = walk_proto(blk, 0, blk.len()) {
                            for (f2, v2) in w2.fields.iter().zip(w2.values.iter()) {
                                if f2.0 == 7 && f2.1 == WIRE_LENGTH_DELIMITED {
                                    if let WireValue::Bytes(ps) = v2 {
                                        if let Ok(pw) = walk_proto(ps, 0, ps.len()) {
                                            for (f3, v3) in pw.fields.iter().zip(pw.values.iter()) {
                                                if f3.0 == 1 && f3.1 == WIRE_VARINT {
                                                    if let WireValue::Varint(x) = v3 {
                                                        pet_id = Some(u64::try_from(*x).unwrap_or(0));
                                                    }
                                                }
                                                if f3.0 == 2 && f3.1 == WIRE_LENGTH_DELIMITED {
                                                    if let WireValue::Bytes(entry) = v3 {
                                                        if let Some(s) = parse_pet_skill_round(entry) {
                                                            skill_bar.push(s);
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        if event_type == 0 {
            continue;
        }
        // ★ 2026-11-14 局12（用户「多回合动作归到同回合」「莫名其妙的进化之力」）：
        // **效果块的 caster 就是归属**。官方 schema 定案：perform 各子块统一
        // `f1 = caster_id` / `f2 = target_id`（BattleBuffChange / BattleBuffTrigger /
        // BattleDamageInfo / BattleDeadInfo / BattleHealInfo / BattleEnergyInfo 同构）。
        // 旧实现只在 et=1/4 填 actor_slot，et=2/3/10 虽解析出 `effect.actor` 却不回填
        // ⇒ 局12 443 条事件里 actorSlot 仅 75 条（17%），其余只能按"最近施放者"落账，
        // 技能/回合/宠因此挂错（面板出现别的宠的技能、上一局的名字）。
        // 现口径：无值时用 effect.actor / effect.target 回填（**协议观测值，不是推断**），
        // 已有值不覆盖。
        if actor_slot.is_none() {
            if let Some(a) = effect.as_ref().and_then(|e| e.actor) {
                actor_slot = Some(a);
            }
        }
        if target_cluster.is_none() {
            if let Some(t) = effect.as_ref().and_then(|e| e.target) {
                target_cluster = Some(t);
            }
        }
        out.push(PerformEvent {
            event_type,
            index,
            ordinal,
            packet_index,
            skill_id,
            actor_slot,
            actor_side,
            actor_player_id,
            target_side,
            target_cluster,
            dead,
            sync,
            effect,
            change,
            pet_id,
            skill_bar,
            weather,
            revive,
            supply,
            resonance,
        });
    }
    out
}

/// 表演事件 JSON：`[{"et":1,"skillId":7090130,"index":1,"ordinal":1,"actorSide":1,"targetSide":401,"targetClusterId":403}, ...]`
pub fn perform_events_json(events: &[PerformEvent]) -> String {
    let rows: Vec<serde_json::Value> = events
        .iter()
        .map(|e| {
            serde_json::json!({
                "et": e.event_type,
                "index": e.index,
                "ordinal": e.ordinal,
                // F-75b：帧级序号（容器 f5）——去重身份维度（旧格式帧 = 0）。
                "packetIndex": e.packet_index,
                "skillId": e.skill_id,
                // F-80：field 1 第一值**原样**（v3 定案槽位编码 1..6/401..406——2..6/402..406
                // 是侧别+槽位信息，F-64 只留 1/401 枚举致我方 2..6 槽施放退回猜测链翻车）。
                "actorSlot": e.actor_slot,
                // F-64/F-72：field 1 第一值 = 侧别枚举（1/401，参考口径 SIDE_NAMES 同源）。
                "actorSide": e.actor_side,
                // 2026-11-12 局4：施放者 playerId（f37.f1）。侧别=与 myPlayerId 比对（消费端）。
                "actorPlayerId": e.actor_player_id,
                // F-72：field 2 第一值 = target_side（1/401，参考口径 _extract_skill_ref 同源）。
                "targetSide": e.target_side,
                "targetClusterId": e.target_cluster,
                // ADR-453 D4：killerId=f1 击杀者 / deadId=f2 死者（新契约）。
                "killerId": e.dead.as_ref().map(|d| d.killer_id),
                "deadId": e.dead.as_ref().map(|d| d.dead_id),
                // legacy 键名保留（值语义按实测纠正：Caster=f1/killer，Killer=f2/dead）。
                "deadCasterId": e.dead.as_ref().map(|d| d.killer_id),
                "deadKillerId": e.dead.as_ref().map(|d| d.dead_id),
                // F-72（参考口径 对齐）：侧别枚举（1/401）——f1/f2 第一值。
                "deadActorSide": e.dead.as_ref().and_then(|d| d.actor_side),
                "deadTargetSide": e.dead.as_ref().and_then(|d| d.target_side),
                "deadOwnerId": e.dead.as_ref().and_then(|d| d.owner_id),
                // ADR-102：同步块（et=4 伤害/血量、et=1 能量）；None = null（不可得，
                // 禁近似填充，L1-019）。字段语义见 PetSyncInfo 文档。
                "sync": e.sync.iter().map(|s| serde_json::json!({
                    "target": s.target,
                    "hpChange": s.hp_change,
                    "hpAfter": s.hp_after,
                    "damage": s.damage,
                    "overflow": s.overflow,
                    "energyDelta": s.energy_delta,
                    "energyAfter": s.energy_after,
                    "buffId": s.buff_id,
                    "stackChange": s.stack_change,
                    "stackResult": s.stack_result,
                })).collect::<Vec<_>>(),
                // ADR-104：效果事件（et=2/3/10）；None = 非效果条目（serde 序列化为 null）。
                "effect": e.effect.as_ref().map(|f| serde_json::json!({
                    "effectId": f.effect_id,
                    "changeType": f.change_type,
                    "effectBase": f.effect_base,
                    "actor": f.actor,
                    "target": f.target,
                })),
                // 2026-10-20（F-166）：进化/数据更新携带的技能栏（et=20/35）。
                "petId": e.pet_id,
                "skillBar": e.skill_bar.iter().map(|s| serde_json::json!({
                    "skillId": s.skill_id,
                    "pos": s.pos,
                })).collect::<Vec<_>>(),
                // ADR-105：换人事件（et=13）；None = 非换人条目。
                "change": e.change.as_ref().map(|c| serde_json::json!({
                    "playerId": c.player_id,
                    "fromCluster": c.from_cluster,
                    "toCluster": c.to_cluster,
                    "arg5": c.arg5,
                })),
                // ★ 2026-11-14：补给/强制换入（et=37 f45；官方 BattleSupplyPetPlayerInfo）。
                // 此前 Rust 解析了但 JSON 未导出 ⇒ 消费端（TS et=37 分支）永远拿不到
                // supply 字段——「机幕方舟供给了谁」动作行的断点。
                "supply": e.supply.as_ref().map(|s| serde_json::json!({
                    "playerId": s.player_id,
                    "pets": s.pets.iter().map(|p| serde_json::json!({
                        "petId": p.pet_id,
                        "petPos": p.pet_pos,
                    })).collect::<Vec<_>>(),
                })),
                // ADR-405 D7：共鸣魔法（et=50 f51；官方 BattleFeatureResonance{f1 pet_id}）。
                // 此前只解析不导出 ⇒ 敌方「用了共鸣」这条动作真值在端上永久不可见。
                "resonance": e.resonance.as_ref().map(|r| serde_json::json!({
                    "petId": r.pet_id,
                })),
            })
        })
        .collect();
    serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 真实语料 fixture（campaign_20260921_2100/gameplay_1.pcap 首个含 dead_info 的
    /// 0x1324 帧解密 proto 区，512B；7 个 perform_info，其中 1 个携带 dead_info）。
    /// 提取口径见模块头「取证」；期望值经 python `tools/protocol` wire_walk 逐层验证。
    const FIXTURE_DEAD_FRAME: &str = "0ae6030800121f080310012a0f080310031894d3f00930c2bb7e380058017000d00100b802011221080310022a1108960310960318c89ccf0930d48f7b38005801700fd00100b80206127a08021002225e08960310960318a8e7eb092002424f10a8e7eb0920033003800102800100800100800100800100800100800100800100800100800100800100800100800100800100800100800100800100800100800100800100d00100d801008002e507620f120d08960370a8e7eb0978018001037000b802071221080310032a110896031096031884fdc80930dabf7a38005801700fd00100b80218124708041003321408011096031884fdc8092800300138004000480062261212089603585460cbffffffffffffffff016854121008960310e1ffffffffffffffff0118007009b802191229080710034a070801109603180062150a1308b7c6bda00240ffffffffffffffffff0148037009b8021f12860108021004225c08011096031884fdc8092002424e1084fdc809200b3002800100800100800100800100800100800100800100800100800100800100800100800100800100800100800100800100800100800100800100800100d00100d801008002015801621812160896037084fdc80978f4ffffffffffffffff0180010b7000d00100b8022118032815120228001a0222009025afc20269de36fda2adc296742c";

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("fixture hex 合法"))
            .collect()
    }

    /// 局12 回归锚：**et=3 效果块自带的 caster 必须回填 actor_slot**。
    ///
    /// 真实帧（ledger_1794593568738）：et=3 事件带 effect{actor:401,target:401,effectId:...}，
    /// 旧实现不回填 ⇒ actorSlot 只有 et=1/4 才有值（443 条里 75 条），其余按最近施放者落账，
    /// 技能/回合/宠全挂错（实机：别的宠的技能上屏、上一局名字的死讯）。
    #[test]
    fn effect_caster_backfills_actor_slot() {
        // perform_cmd{ f2: perform_info{ f1:3(type), f5: buff_trigger{f1:401,f2:401,f3:...} } }
        let buff_trigger = [0x08, 0x91, 0x03, 0x10, 0x91, 0x03, 0x18, 0xd2, 0x8e, 0xfd, 0x09];
        let mut info = vec![0x08, 0x03];
        info.push(0x2a); // f5, wire=2
        info.push(buff_trigger.len() as u8);
        info.extend_from_slice(&buff_trigger);
        let mut cmd = vec![0x12]; // f2, wire=2
        cmd.push(info.len() as u8);
        cmd.extend_from_slice(&info);
        let mut payload = vec![0x0a]; // f1 perform_cmd
        payload.push(cmd.len() as u8);
        payload.extend_from_slice(&cmd);
        let events = extract_perform_events(&payload, Some(PERFORM_MSG_TYPE));
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, 3);
        assert_eq!(events[0].actor_slot, Some(401), "效果块 caster 必须回填");
        assert_eq!(events[0].target_cluster, Some(401));
    }

    #[test]
    fn real_fixture_extracts_one_death() {
        let payload = unhex(FIXTURE_DEAD_FRAME);
        let deaths = extract_perform_deaths(&payload, Some(PERFORM_MSG_TYPE));
        assert!(deaths.applicable);
        assert_eq!(deaths.deaths.len(), 1);
        assert_eq!(
            deaths.deaths[0],
            PetDeath {
                // ADR-453 D4：f1=killer(1)/f2=dead(406)——夹具帧（1,406）
                killer_id: 1,
                dead_id: 406,
                // 单值 [1]/[406] 是宠物 id，不是侧别枚举（旧实现误把 1 当枚举）。
                actor_side: None,
                target_side: None,
                // 真实帧实证：owner_id=604988215（我方玩家）= 死者侧别校验（死者=我方 406）
                owner_id: Some(604988215),
                dead_type: 0,
            }
        );
        // 该帧走查未收尾（尾部停点）但条目有效——walk_exact 如实为 false（L1-019）。
        assert!(!deaths.walk_exact, "fixture 帧尾有停点应如实记录");
        assert!(deaths.deaths_json().contains("\"myId\":406"));
    }

    /// V53 真实帧固定件（2026-10-01 局，416B）：et=1 施放（f3.f2=403 施放者簇 id，
    /// f3.f3=702089000 → 7020890）+ et=9/et=4/et=25/et=3 混合表演流。
    /// 取证路径：python walk 逐字段定案 f3.f2=施放者簇（本局 403=我方槽2 恶魔红钻，
    /// 与同帧触发特性【振奋虫心】互证）；回归锁死 caster_id 语义防退化。
    const FIXTURE_CAST_FRAME: &str = concat!(
        "0a89030800123c080110011a17080310930318a88ee4ce02200028003801500058006800",
        "5801621312110803c801ffffffffffffffffff01d001057000d00100b802011219080910",
        "016a0e0803100318c1fe3e2800300030007007b802021241080410013215080310930318",
        "a88ee4ce0228003001380040004802621e1209089303587f6000687f12110893031081ff",
        "ffffffffffffff0118880270e807b80205121f0819100170098a021308e90710e9071801",
        "20172a00320038e9074000b80225121f0819100170098a021308ed0710ed07180120172a",
        "00320038ed074000b80226121f0819100170098a021308ef0710ef07180120172a003200",
        "38ef074000b80227121f0819100170098a021308ec0710ec07180120172a00320038ec07",
        "4000b80228121f0819100170098a021308f00710f007180120172a00320038f0074000b8",
        "0229121f080310022a0f0803100318e486e509308aa77d380058017007d00101b8020312",
        "1f080310032a0f0803100318e486e509308aa77d380058017007d00101b8020418072824",
        "120228001a022200b4326ac185376ebdd12e4967",
    );

    #[test]
    fn real_cast_frame_extracts_caster_cluster() {
        let payload = unhex(FIXTURE_CAST_FRAME);
        let events = extract_perform_events(&payload, Some(PERFORM_MSG_TYPE));
        // et=1 施放事件：f3.f1=3（施放者段内槽位 1 基）、f3.f2=403（受击目标簇）、
        // f3.f3=702089000÷100=7020890
        let casts: Vec<_> = events.iter().filter(|e| e.event_type == 1).collect();
        assert_eq!(casts.len(), 1, "本帧恰 1 条 et=1");
        assert_eq!(casts[0].actor_side, None, "f3.f1 无侧别枚举值时=None");
        // F-80：f3.f1 第一值**原样**入 actor_slot（本帧=3：槽位编码落在 2..6 段——
        // 侧别枚举不覆盖、旧实现丢弃 ⇒ 我方 3 号槽施放退回猜测链，归属翻车根因）。
        assert_eq!(casts[0].actor_slot, Some(3), "f3.f1 第一值原样入 actor_slot");
        assert_eq!(casts[0].target_cluster, Some(403), "f3.f2=受击目标簇");
        assert_eq!(casts[0].skill_id, Some(7_020_890), "f3.f3 ÷100 归一");
        // et=4 伤害事件同构：f6.f1=3、f6.f2=403
        let dmg: Vec<_> = events.iter().filter(|e| e.event_type == 4).collect();
        assert_eq!(dmg.len(), 1);
        assert_eq!(dmg[0].actor_side, None);
        assert_eq!(dmg[0].actor_slot, Some(3), "et=4 同构：f6.f1 原样入 actor_slot");
        assert_eq!(dmg[0].target_cluster, Some(403));
        // JSON 契约携带 actorIndex / targetClusterId
        let json = perform_events_json(&events);
                assert!(json.contains("\"targetClusterId\":403"), "JSON 应携带 targetClusterId：{json}");
        assert!(json.contains("\"actorSlot\":3"), "JSON 应携带 actorSlot：{json}");
        // F-75b：容器 f5 = packet_index（真实帧尾部 0x28 0x24 = 36）。
        assert_eq!(casts[0].packet_index, 36, "真实帧 f5=36（容器级帧序号）");
        assert!(json.contains("\"packetIndex\":36"), "JSON 应携带 packetIndex：{json}");
    }

    /// F-75b：同技能多次施放的 (index, ordinal, skillId) 三元组恒等（60 帧落盘实证：
    /// 聚能恒 (1,1)）——身份区分唯一靠容器 f5。合成两帧（仅 packet_index 不同），
    /// 断言提取面与 JSON 契约都能区分两次施放。
    #[test]
    fn f75b_packet_index_distinguishes_recast_identity() {
        fn varint(mut v: u64) -> Vec<u8> {
            let mut out = Vec::new();
            loop {
                let b = (v & 0x7f) as u8;
                v >>= 7;
                if v == 0 {
                    out.push(b);
                    return out;
                }
                out.push(b | 0x80);
            }
        }
        fn fvarint(no: u64, v: u64) -> Vec<u8> {
            let mut out = varint((no << 3) | 0);
            out.extend(varint(v));
            out
        }
        fn fbytes(no: u64, b: &[u8]) -> Vec<u8> {
            let mut out = varint((no << 3) | 2);
            out.extend(varint(b.len() as u64));
            out.extend_from_slice(b);
            out
        }
        let mk = |pkt: u64| {
            let mut skill_ref = fvarint(1, 1); // f3.f1 = 侧别枚举（我方）
            skill_ref.extend(fvarint(3, 7_000_010 * 100)); // f3.f3 = skill_id×100
            let mut entry = fvarint(1, 1); // et=1 技能施放
            entry.extend(fvarint(2, 1)); // index=1
            entry.extend(fvarint(39, 1)); // ordinal=1
            entry.extend(fbytes(3, &skill_ref));
            let mut cmd = fvarint(5, pkt); // 容器 f5 = packet_index
            cmd.extend(fbytes(2, &entry));
            fbytes(1, &cmd) // 根 f1 = perform 容器
        };
        let e1 = extract_perform_events(&mk(160), Some(PERFORM_MSG_TYPE));
        let e2 = extract_perform_events(&mk(173), Some(PERFORM_MSG_TYPE));
        assert_eq!(e1.len(), 1);
        assert_eq!(e1[0].skill_id, Some(7_000_010));
        assert_eq!(e1[0].packet_index, 160);
        assert_eq!(e2[0].packet_index, 173);
        // 两次施放三元组完全恒等（撞车实锤的形状），packet_index 区分。
        assert_eq!((e1[0].index, e1[0].ordinal), (1, 1));
        assert_eq!((e2[0].index, e2[0].ordinal), (1, 1));
        assert!(perform_events_json(&e1).contains("\"packetIndex\":160"));
        // 旧格式帧（2026-09-21 语料）：容器 f5=21，7 条事件**共享同值**——帧级字段
        // 跨时代稳定（此断言顺带锁定「f5 是帧级而非条目级」的语义证据）。
        let legacy = extract_perform_events(&unhex(FIXTURE_DEAD_FRAME), Some(PERFORM_MSG_TYPE));
        assert_eq!(legacy.len(), 7);
        assert!(
            legacy.iter().all(|e| e.packet_index == 21),
            "旧 fixture 7 条事件应共享容器 f5=21"
        );
    }

    #[test]
    fn non_perform_type_is_not_applicable() {
        let deaths = extract_perform_deaths(&[0x08, 0x01], Some(0x1316));
        assert!(!deaths.applicable);
        assert!(deaths.deaths.is_empty());
        assert!(deaths.note.contains("不适用"));
    }

    #[test]
    fn synthetic_multi_death_frame() {
        // 手工构造：f1 { f2(无dead) f2(f9{f1=401,f2=5,f3=0}) f2(f9{f1=2,f2=402,f3=0}) }
        fn varint_field(no: u32, v: u64) -> Vec<u8> {
            let mut out = vec![((no << 3) | WIRE_VARINT as u32) as u8];
            let mut v = v;
            loop {
                let b = (v & 0x7F) as u8;
                v >>= 7;
                if v == 0 {
                    out.push(b);
                    break;
                }
                out.push(b | 0x80);
            }
            out
        }
        fn bytes_field(no: u32, body: &[u8]) -> Vec<u8> {
            let mut out = vec![((no << 3) | WIRE_LENGTH_DELIMITED as u32) as u8];
            let mut len = body.len();
            loop {
                let b = (len & 0x7F) as u8;
                len >>= 7;
                if len == 0 {
                    out.push(b);
                    break;
                }
                out.push(b | 0x80);
            }
            out.extend_from_slice(body);
            out
        }
        let dead = |killer: u64, dead: u64| {
            [
                varint_field(DEAD_FIELD_KILLER, killer),
                varint_field(DEAD_FIELD_DEAD, dead),
                varint_field(DEAD_FIELD_TYPE, 0),
            ]
            .concat()
        };
        let info_plain = varint_field(1, 7); // 无 f9 的普通条目
        let info_dead_a = bytes_field(PERFORM_FIELD_DEAD, &dead(401, 5));
        let info_dead_b = bytes_field(PERFORM_FIELD_DEAD, &dead(2, 402));
        let cmd = [
            bytes_field(PERFORM_FIELD_INFO, &info_plain),
            bytes_field(PERFORM_FIELD_INFO, &info_dead_a),
            bytes_field(PERFORM_FIELD_INFO, &info_dead_b),
        ]
        .concat();
        let frame = bytes_field(PERFORM_FIELD_CMD, &cmd);

        let deaths = extract_perform_deaths(&frame, Some(PERFORM_MSG_TYPE));
        assert!(deaths.applicable && deaths.walk_exact);
        assert_eq!(deaths.deaths.len(), 2);
        // ADR-453 D4：合成帧 .1=killer / .2=dead
        assert_eq!(deaths.deaths[0].killer_id, 401);
        assert_eq!(deaths.deaths[0].dead_id, 5);
        assert_eq!(deaths.deaths[1].killer_id, 2);
        assert_eq!(deaths.deaths[1].dead_id, 402);
    }

    #[test]
    fn repeated_side_enum_is_not_a_pet_id() {
        // 两种 repeated 形态都要正确：
        // ① f1=[1,404]（首值侧别枚举）⇒ killer=404, actor_side=Some(1)
        // ② f2=[3]（单值宠物 id）⇒ dead=3, target_side=None
        fn varint_field(no: u32, v: u64) -> Vec<u8> {
            let mut out = vec![((no << 3) | WIRE_VARINT as u32) as u8];
            let mut v = v;
            loop {
                let b = (v & 0x7F) as u8;
                v >>= 7;
                if v == 0 {
                    out.push(b);
                    break;
                }
                out.push(b | 0x80);
            }
            out
        }
        fn bytes_field(no: u32, body: &[u8]) -> Vec<u8> {
            let mut out = vec![((no << 3) | WIRE_LENGTH_DELIMITED as u32) as u8];
            let mut len = body.len();
            loop {
                let b = (len & 0x7F) as u8;
                len >>= 7;
                if len == 0 {
                    out.push(b);
                    break;
                }
                out.push(b | 0x80);
            }
            out.extend_from_slice(body);
            out
        }
        let dead = [
            varint_field(DEAD_FIELD_KILLER, 1),
            varint_field(DEAD_FIELD_KILLER, 404),
            varint_field(DEAD_FIELD_DEAD, 3),
            varint_field(DEAD_FIELD_TYPE, 0),
        ]
        .concat();
        let info = bytes_field(PERFORM_FIELD_DEAD, &dead);
        let cmd = bytes_field(PERFORM_FIELD_INFO, &info);
        let frame = bytes_field(PERFORM_FIELD_CMD, &cmd);

        let deaths = extract_perform_deaths(&frame, Some(PERFORM_MSG_TYPE));
        assert_eq!(deaths.deaths.len(), 1);
        let d = &deaths.deaths[0];
        assert_eq!(d.killer_id, 404, "首值 1 是侧别枚举，不能当击杀者");
        assert_eq!(d.dead_id, 3, "单值 f2 是宠物 id，不是侧别枚举");
        assert_eq!(d.actor_side, Some(1));
        assert_eq!(d.target_side, None);
    }

    #[test]
    fn incomplete_dead_entry_dropped_not_guessed() {
        // f9 仅含 f1（target 缺失）⇒ 整条丢弃 + note 计数（L1-019 不补默认值）。
        fn varint_field(no: u32, v: u64) -> Vec<u8> {
            vec![((no << 3) | WIRE_VARINT as u32) as u8, v as u8]
        }
        fn bytes_field(no: u32, body: &[u8]) -> Vec<u8> {
            let mut out = vec![((no << 3) | WIRE_LENGTH_DELIMITED as u32) as u8, body.len() as u8];
            out.extend_from_slice(body);
            out
        }
        let dead = varint_field(DEAD_FIELD_DEAD, 3); // 只有 dead
        let info = bytes_field(PERFORM_FIELD_DEAD, &dead);
        let cmd = bytes_field(PERFORM_FIELD_INFO, &info);
        let frame = bytes_field(PERFORM_FIELD_CMD, &cmd);
        let deaths = extract_perform_deaths(&frame, Some(PERFORM_MSG_TYPE));
        assert!(deaths.deaths.is_empty());
        assert!(deaths.note.contains("丢弃 1 条"));
    }

    /// ADR-102 真实帧固定件（2026-10-12 离线对表 `loy_1324_frame_15.bin`，1776B，pkt=74）：
    /// 敌方 402 以 7130130 四段连击我方簇 1（HP 369→73→0→0）——伤害/溢出/血量全链
    /// 对表值锚定（走查脚本输出见 ADR-102 §2 T1/T3/T4）。回归锁死同步块语义防退化。
    const FIXTURE_SYNC_FRAME: &str = concat!(
        "0ae50d08001227080110011a1708920310011888eefed30220012800380150005800680058017000d00100b8",
        "0201121b080910016a1008920310920318c1fe3e2800300030007007b8021b12400804100132150892031001",
        "1888eefed3022800300138014000480d621d120a080158a802600068a802120f080110d8fdffffffffffffff",
        "01184970e807b80246124908041001321508920310011888eefed3022800300138014000480d622612130801",
        "58a80260a1feffffffffffffff0168a802120f080110b7ffffffffffffffff01180070e907b8026b12410804",
        "1001321508920310011888eefed3022800300138014000480d621d1213080158a80260d8fdffffffffffffff",
        "0168a802120608011000180070ea07b8028f01124108041001321508920310011888eefed302280030013801",
        "4000480d621d1213080158a80260d8fdffffffffffffff0168a802120608011000180070eb07b802b301122b",
        "080710014a070892031001180062150a1308b7c6bda00240ffffffffffffffffff01480370eb07b802d70112",
        "1c080910016a1008920310920318c2da3d280930003000700bb802d9011224080510013a0c08920310920318",
        "c2da3d2001620a1208089203100018e702700bb802da011224080510013a0c08920310920318c2da3d200162",
        "0a1208089203100018e702700bb802f9011224080510013a0c08920310920318c2da3d2001620a1208089203",
        "100018e702700bb80298021224080510013a0c08920310920318c2da3d2001620a1208089203100018e70270",
        "0bb802b702121c080910016a1008920310920318c2da3d280930003000700bb802d6021224080510013a0c08",
        "920310920318c2da3d2001620a1208089203100018e702700bb802d7021224080510013a0c08920310920318",
        "c2da3d2001620a1208089203100018e702700bb802f6021224080510013a0c08920310920318c2da3d200162",
        "0a1208089203100018e702700bb80295031224080510013a0c08920310920318c2da3d2001620a1208089203",
        "100018e702700bb802b403121c080910016a1008920310920318c2da3d280930003000700bb802d303122408",
        "0510013a0c08920310920318c2da3d2001620a1208089203100018e702700bb802d4031224080510013a0c08",
        "920310920318c2da3d2001620a1208089203100018e702700bb802f3031224080510013a0c08920310920318",
        "c2da3d2001620a1208089203100018e702700bb80292041224080510013a0c08920310920318c2da3d200162",
        "0a1208089203100018e702700bb802b104121c080910016a1008920310920318c2da3d280930003000700bb8",
        "02d0041224080510013a0c08920310920318c2da3d2001620a1208089203100018e702700bb802d104122408",
        "0510013a0c08920310920318c2da3d2001620a1208089203100018e702700bb802f0041224080510013a0c08",
        "920310920318c2da3d2001620a1208089203100018e702700bb8028f051224080510013a0c08920310920318",
        "c2da3d2001620a1208089203100018e702700bb802ae05121c080910016a1008920310920318c2da3d280930",
        "003000700bb802cd051224080510013a0c08920310920318c2da3d2001620a1208089203100018e702700bb8",
        "02ce051224080510013a0c08920310920318c2da3d2001620a1208089203100018e702700bb802ed05122408",
        "0510013a0c08920310920318c2da3d2001620a1208089203100018e702700bb8028c061224080510013a0c08",
        "920310920318c2da3d2001620a1208089203100018e702700bb802ab06127908021001225d089203100118fa",
        "fcc8092002424f10fafcc8092005300280010080010080010080010080010080010080010080010080010080",
        "0100800100800100800100800100800100800100800100800100800100800100d00100d801008002e607620e",
        "120c080170fafcc8097804800105700bb802cc0612200819100170098a021308ee0710ee071801201b2a0032",
        "0038ee074000b802be0712200819100170098a021308f00710f0071801201b2a00320038f0074000b802c907",
        "1221080310022a11089203109203188ae2eb093081fd7d380058017007d00101b8021c1221080310032a1108",
        "920310920318b2e2eb093085fd7d380058017007d00101b8021e1221080310042a110892031092031894e2eb",
        "093082fd7d380058017007d00101b8021f1221080310052a11089203109203189ee2eb093083fd7d38005801",
        "7007d00101b802201221080310062a1108920310920318a8e2eb093084fd7d380058017007d00101b8022112",
        "21080310072a110892031092031894e2eb0930cfe87c380058017007d00101b802431220080310082a100801",
        "100118a8a2a00a30849d830138005801700bd00101b802631216080a100870077a0b0801100118a8a2a00a20",
        "01b80264180e284a12001a022200235f",
    );

    #[test]
    fn real_sync_frame_extracts_damage_hp_overflow_chain() {
        let events = extract_perform_events(&unhex(FIXTURE_SYNC_FRAME), Some(PERFORM_MSG_TYPE));
        // 容器 f5=74：帧级序号全帧共享（F-75b 同锚）。
        assert!(events.iter().all(|e| e.packet_index == 74));
        // 四段 296 连击（离线对表 frame_15：actor=402 敌方 7130130 → 我方簇 1，HP 369→73→0→0）。
        let hits: Vec<_> = events
            .iter()
            .filter(|e| e.event_type == 4 && !e.sync.is_empty())
            .collect();
        assert_eq!(hits.len(), 4, "本帧恰 4 条带同步块的 et=4");
        assert_eq!(hits[0].skill_id, Some(7_130_130));
        // 段1：未截断伤害 296、溢出 0、hp_after=73（369−296；T1/T4 逐段口径）。
        assert_eq!(hits[0].sync.len(), 2);
        assert_eq!(
            hits[0].sync[0],
            PetSyncInfo { target: Some(1), damage: Some(296), overflow: Some(0), ..Default::default() }
        );
        assert_eq!(
            hits[0].sync[1],
            PetSyncInfo { target: Some(1), hp_change: Some(-296), hp_after: Some(73), ..Default::default() }
        );
        // 段2：击杀——溢出 = 剩余血−伤害 = 73−296 = −223（T3 数学校验）；实扣 = 剩余血 73
        //（0 下限钳制，≠ damage）；hp_after=0。
        assert_eq!(hits[1].sync[0].overflow, Some(-223));
        assert_eq!(
            hits[1].sync[1],
            PetSyncInfo { target: Some(1), hp_change: Some(-73), hp_after: Some(0), ..Default::default() }
        );
        // 段3/4：追打 0 血尸体——溢出=−296（如实=−damage）、实扣 0、hp 恒 0。
        assert_eq!(hits[2].sync[0].overflow, Some(-296));
        assert_eq!(hits[2].sync[1].hp_change, Some(0));
        assert_eq!(hits[2].sync[1].hp_after, Some(0));
        assert_eq!(hits[3].sync[0].overflow, Some(-296));
        assert_eq!(hits[3].sync[1].hp_after, Some(0));
        // JSON 契约：sync 数组 + 有符号值（camelCase 对齐既有载荷风格）。
        let json = perform_events_json(&events);
        assert!(json.contains("\"damage\":296"), "JSON 应携带 damage：{json}");
        assert!(json.contains("\"overflow\":-223"), "JSON 应携带有符号 overflow：{json}");
        assert!(json.contains("\"hpAfter\":73"), "JSON 应携带 hpAfter：{json}");
        // 同步块是**全 et 共用容器**（本帧实证）：et=5 条目也携带 f12.f2（血量快照，
        // target=402/hp_after=487——语义未经对表，消费端闸「仅 et=4 血量上屏」）；et=2
        // 条目的 f12.f2 只带 target（f14/f15 等未认字段不入锚）。此处锁死两类形态防退化。
        let e2sync: Vec<_> = events.iter().filter(|e| e.event_type == 2).flat_map(|e| e.sync.iter()).collect();
        assert!(!e2sync.is_empty(), "et=2 携带仅 target 的同步块（本帧形态）");
        assert!(
            e2sync.iter().all(|s| s.damage.is_none() && s.hp_after.is_none() && s.target.is_some()),
            "et=2 同步块不得携带伤害/血量（未认字段不入锚）"
        );
        let e5sync: Vec<_> = events.iter().filter(|e| e.event_type == 5).flat_map(|e| e.sync.iter()).collect();
        assert!(!e5sync.is_empty(), "et=5 携带血量快照块（本帧形态）");
        assert!(e5sync.iter().all(|s| s.damage.is_none()));
        // ADR-104：效果事件（本帧对表值）——et=2×1（CHANGE + **跨簇施加** 402→1）+
        // et=3×7（含同 effect_id 对应**不同 buffbase** 的实证：20640020→2064001/2045007）+
        // et=10×1（SHOW_LETTERS）。effect_id 原样非 ×100；簇 id 空间。
        let e2: Vec<_> = events.iter().filter(|e| e.event_type == 2 && e.effect.is_some()).collect();
        assert_eq!(e2.len(), 1, "本帧恰 1 条带效果的 et=2");
        assert_eq!(
            e2[0].effect,
            Some(PerformEffect {
                effect_id: 20_070_010,
                change_type: Some(2),
                actor: Some(402),
                target: Some(1),
                effect_base: None,
                // ADR-198：实机帧直接携带 buff_info（中毒 ×5 / 分类 2=减益 / 剩余 998 回合）——
                // 这三项此前只能靠引擎推算。锁定真值防回退。
                buff: Some(PerformBuffInfo {
                    buff_id: 20_070_010,
                    stacks: 5,
                    category: Some(2),
                    left_round: Some(998),
                    hidden: false,
                    append_round: None,
                }),
                perform_type: None,
            }),
            "et=2 CHANGE 且施加方≠承受方（跨簇 402→1；buff_info 全字段真值）"
        );
        let e3: Vec<_> = events.iter().filter(|e| e.event_type == 3 && e.effect.is_some()).collect();
        assert_eq!(e3.len(), 7, "本帧 7 条带效果的 et=3（回合 tick 族）");
        assert_eq!(
            e3[0].effect,
            Some(PerformEffect {
                effect_id: 20_640_010,
                change_type: None,
                effect_base: Some(2_064_001),
                actor: Some(402),
                target: Some(402),
                buff: None,
                perform_type: Some(0),
            }),
            "et=3 带 effect_base（本例=effect_id÷10 形态）"
        );
        // 同 effect_id（20640020）可对应不同 buffbase（2064002 / 2045007）——家族变体实证。
        assert_eq!(e3[2].effect.as_ref().and_then(|f| f.effect_base), Some(2_064_002));
        assert_eq!(e3[5].effect.as_ref().and_then(|f| f.effect_base), Some(2_045_007));
        assert_eq!(e3[2].effect.as_ref().map(|f| f.effect_id), e3[5].effect.as_ref().map(|f| f.effect_id));
        // 低簇（1,1）形态同样存在；et=10（SHOW_LETTERS）带 effect 无 change_type/base。
        assert_eq!(e3[6].effect.as_ref().map(|f| (f.effect_id, f.actor, f.target)), Some((21_500_200, Some(1), Some(1))));
        let e10: Vec<_> = events.iter().filter(|e| e.event_type == 10 && e.effect.is_some()).collect();
        assert_eq!(e10.len(), 1);
        assert_eq!(e10[0].effect.as_ref().map(|f| f.effect_id), Some(21_500_200));
        // 非效果条目（et=1/4/5/7/9/25）effect 恒 None。
        assert!(
            events
                .iter()
                .filter(|e| !matches!(e.event_type, 2 | 3 | 10))
                .all(|e| e.effect.is_none())
        );
        assert!(perform_events_json(&events).contains("\"effectId\":20070010"));
    }

    /// ★ ADR-423 D1：表演族（`0x1324`/`0x13f3`/`0x13fc`）共用同一容器与同一套条目语义。
    ///
    /// 本测试用**同一份实机帧**（`FIXTURE_SYNC_FRAME`，4 段 et=4 伤害链）分别以三种
    /// msg_type 解析，断言事件集完全一致——防「13f3 帧被判非表演流后静默丢弃」复发
    /// （证据局 2026-11-27 机幕方舟局整局唯一战斗帧就是 0x13f3）。
    #[test]
    fn perform_family_shares_one_parser() {
        assert!(is_perform_family(Some(PERFORM_MSG_TYPE)));
        assert!(is_perform_family(Some(PREPLAY_MSG_TYPE)));
        assert!(is_perform_family(Some(PVP_PERFORM_MSG_TYPE)));
        assert!(!is_perform_family(Some(0x1316)));
        assert!(!is_perform_family(None));

        let base = extract_perform_events(&unhex(FIXTURE_SYNC_FRAME), Some(PERFORM_MSG_TYPE));
        assert!(!base.is_empty());
        for mt in [PREPLAY_MSG_TYPE, PVP_PERFORM_MSG_TYPE] {
            let other = extract_perform_events(&unhex(FIXTURE_SYNC_FRAME), Some(mt));
            assert_eq!(other.len(), base.len(), "msg_type={mt:#06x} 事件数须与 0x1324 一致");
            assert_eq!(other, base, "msg_type={mt:#06x} 事件集须与 0x1324 完全一致");
        }
        // 阵亡抽取同口径（13f3/13fc 也允许携带 dead_info；空结果不是失败）。
        let deaths = extract_perform_deaths(&unhex(FIXTURE_SYNC_FRAME), Some(PREPLAY_MSG_TYPE));
        assert!(deaths.applicable);
    }

    /// ADR-102 合成帧（对表值）：et=1 能量块（delta=−1 → 10 字节补码 varint / after=5）+
    /// et=4 伤害块 f11=0（零伤害）回落 f13（参考口径 坑清单 #2 口径）。
    #[test]
    fn synthetic_sync_energy_and_damage_fallback() {
        fn varint(mut v: u64) -> Vec<u8> {
            let mut out = Vec::new();
            loop {
                let b = (v & 0x7f) as u8;
                v >>= 7;
                if v == 0 {
                    out.push(b);
                    return out;
                }
                out.push(b | 0x80);
            }
        }
        fn fvarint(no: u64, v: u64) -> Vec<u8> {
            let mut out = varint((no << 3) | 0);
            out.extend(varint(v));
            out
        }
        fn fbytes(no: u64, b: &[u8]) -> Vec<u8> {
            let mut out = varint((no << 3) | 2);
            out.extend(varint(b.len() as u64));
            out.extend_from_slice(b);
            out
        }
        // et=1 施法：f3 技能引用 + f12{f2{f25=−1(补码), f26=5}}。
        let energy_blk = [fvarint(25, (-1i64) as u64), fvarint(26, 5)].concat();
        let sync_ctr = fbytes(2, &energy_blk);
        let mut cast = fvarint(1, 1); // et=1
        cast.extend(fvarint(2, 1)); // index=1
        cast.extend(fbytes(3, &fvarint(3, 7_130_130 * 100)));
        cast.extend(fbytes(12, &sync_ctr));
        // et=4 伤害：f6 技能引用 + f12{f2{f1=404, f11=0, f13=42}}。
        let dmg_blk = [fvarint(1, 404), fvarint(11, 0), fvarint(13, 42)].concat();
        let sync_ctr2 = fbytes(2, &dmg_blk);
        let mut dmg = fvarint(1, 4); // et=4
        dmg.extend(fbytes(6, &[fvarint(1, 1), fvarint(2, 404), fvarint(3, 7_130_130 * 100)].concat()));
        dmg.extend(fbytes(12, &sync_ctr2));
        let mut cmd = fvarint(5, 300);
        cmd.extend(fbytes(2, &cast));
        cmd.extend(fbytes(2, &dmg));
        let frame = fbytes(1, &cmd);

        let events = extract_perform_events(&frame, Some(PERFORM_MSG_TYPE));
        assert_eq!(events.len(), 2);
        // et=1 能量：−1 有符号还原 + after=5（T5）。
        assert_eq!(
            events[0].sync,
            vec![PetSyncInfo { energy_delta: Some(-1), energy_after: Some(5), ..Default::default() }]
        );
        // et=4 零伤害：f11=0 不采、回落 f13=42（坑清单 #2）。
        assert_eq!(
            events[1].sync,
            vec![PetSyncInfo { target: Some(404), damage: Some(42), ..Default::default() }]
        );
        assert!(perform_events_json(&events).contains("\"energyDelta\":-1"));
    }

    /// ADR-105 合成帧：et=13 换人块（f18：玩家 id + 换下/换上簇 + f5 arg）+
    /// et=2 效果同步块（f14/15/16：buff_id/层数变化/层数结果）。
    #[test]
    fn synthetic_change_and_buff_stack_fields() {
        fn varint(mut v: u64) -> Vec<u8> {
            let mut out = Vec::new();
            loop {
                let b = (v & 0x7f) as u8;
                v >>= 7;
                if v == 0 {
                    out.push(b);
                    return out;
                }
                out.push(b | 0x80);
            }
        }
        fn fvarint(no: u64, v: u64) -> Vec<u8> {
            let mut out = varint((no << 3) | 0);
            out.extend(varint(v));
            out
        }
        fn fbytes(no: u64, b: &[u8]) -> Vec<u8> {
            let mut out = varint((no << 3) | 2);
            out.extend(varint(b.len() as u64));
            out.extend_from_slice(b);
            out
        }
        // et=13 换人：f18{f1=playerId, f2=1, f3=2, f5=1}（frame_07 同形）。
        let change_blk = [fvarint(1, 604_988_215), fvarint(2, 1), fvarint(3, 2), fvarint(5, 1)].concat();
        let mut chg = fvarint(1, 13);
        chg.extend(fvarint(2, 4));
        chg.extend(fvarint(39, 74));
        chg.extend(fbytes(18, &change_blk));
        // et=2 效果 + f12{f2{f1=5, f14=20010010, f15=1, f16=3}}（层数 1→3）。
        let em = [fvarint(1, 5), fvarint(2, 5), fvarint(3, 20_010_010), fvarint(4, 1)].concat();
        let stack_blk = [fvarint(1, 5), fvarint(14, 20_010_010), fvarint(15, 1), fvarint(16, 3)].concat();
        let sync_ctr = fbytes(2, &stack_blk);
        let mut eff = fvarint(1, 2);
        eff.extend(fvarint(2, 5));
        eff.extend(fvarint(39, 75));
        eff.extend(fbytes(4, &em));
        eff.extend(fbytes(12, &sync_ctr));
        let mut cmd = fvarint(5, 300);
        cmd.extend(fbytes(2, &chg));
        cmd.extend(fbytes(2, &eff));
        let frame = fbytes(1, &cmd);

        let events = extract_perform_events(&frame, Some(PERFORM_MSG_TYPE));
        assert_eq!(events.len(), 2);
        // et=13 换人（ADR-105 P2：归阵亡回合的真值源——f2=换下/f3=换上，方向对表定案）。
        assert_eq!(
            events[0].change,
            Some(PetChange {
                player_id: 604_988_215,
                from_cluster: Some(1),
                to_cluster: Some(2),
                is_cmd: Some(true),
                perform_type: None,
                arg5: Some(1),
            })
        );
        // et=2 层数块（buff_id/层数变化/层数结果）。
        assert_eq!(events[1].sync.len(), 1);
        assert_eq!(events[1].sync[0].buff_id, Some(20_010_010));
        assert_eq!(events[1].sync[0].stack_change, Some(1));
        assert_eq!(events[1].sync[0].stack_result, Some(3));
        assert!(perform_events_json(&events).contains("\"toCluster\":2"));
        assert!(perform_events_json(&events).contains("\"stackResult\":3"));
        // 非换人条目 change 恒 None。
        assert!(events[1].change.is_none());
    }
    /// 2026-11-10（官方 schema 定案）：**is_cmd / supply_pet / feature_resonance / revive**
    /// 四个此前未解析的协议事实。核心：主动换人 vs 强制换人由 `is_cmd` 直读，不靠引擎推断。
    #[test]
    fn change_is_cmd_supply_resonance_revive_parsed() {
        fn vint(x: u64) -> Vec<u8> {
            let mut out = Vec::new();
            let mut v = x;
            while v >= 0x80 {
                out.push((v as u8 & 0x7f) | 0x80);
                v >>= 7;
            }
            out.push(v as u8);
            out
        }
        fn fvarint(no: u64, v: u64) -> Vec<u8> {
            let mut out = vint(no << 3); // wire type 0
            out.extend(vint(v));
            out
        }
        fn fbytes(no: u64, b: &[u8]) -> Vec<u8> {
            let mut out = vint((no << 3) | 2); // wire type 2
            out.extend(vint(b.len() as u64));
            out.extend_from_slice(b);
            out
        }
        // et=13 换人：f18{f1 player, f2 from, f3 to, f5 is_cmd=0（强制）, f6 perform_type=2}
        let forced = [fvarint(1, 7), fvarint(2, 402), fvarint(3, 404), fvarint(5, 0), fvarint(6, 2)].concat();
        let mut chg = fvarint(1, 13);
        chg.extend(fbytes(18, &forced));
        // et=50 共鸣魔法：f51{f1 pet_id=406}
        let mut reso = fvarint(1, 50);
        reso.extend(fbytes(51, &fvarint(1, 406)));
        // et=37 补给/强制换入：f45{f1 player, f2{f1 pet_id=405, f2 pos=5}}
        let supply_info = [fvarint(1, 405), fvarint(2, 5)].concat();
        let mut supply_blk = fvarint(1, 9);
        supply_blk.extend(fbytes(2, &supply_info));
        let mut sup = fvarint(1, 37);
        sup.extend(fbytes(45, &supply_blk));
        // et=8 复活：f10{f1 caster=3, f3 uin=604988215}
        let mut rev_blk = fvarint(1, 3);
        rev_blk.extend(fvarint(3, 604_988_215));
        let mut rev = fvarint(1, 8);
        rev.extend(fbytes(10, &rev_blk));

        let mut cmd = fvarint(5, 1);
        for blk in [&chg, &reso, &sup, &rev] {
            cmd.extend(fbytes(2, blk));
        }
        let frame = fbytes(1, &cmd);
        let events = extract_perform_events(&frame, Some(PERFORM_MSG_TYPE));
        assert_eq!(events.len(), 4);

        let ch = events[0].change.as_ref().expect("换人块");
        assert_eq!(ch.from_cluster, Some(402));
        assert_eq!(ch.to_cluster, Some(404));
        assert_eq!(ch.is_cmd, Some(false), "f5=0 ⇒ 强制换人（阵亡补位/技能使然）");
        assert_eq!(ch.perform_type, Some(2), "f6 原样透传");

        let rs = events[1].resonance.as_ref().expect("共鸣魔法块");
        assert_eq!(rs.pet_id, Some(406));
        // ADR-405 D7：JSON 边界必须导出（此前只解析不进 JSON ⇒ 端上永久不可见）。
        assert!(
            perform_events_json(&events).contains("\"resonance\":{\"petId\":406}"),
            "perform JSON 缺 resonance：{}",
            perform_events_json(&events)
        );

        let sp = events[2].supply.as_ref().expect("补给块");
        assert_eq!(sp.player_id, Some(9));
        assert_eq!(sp.pets.len(), 1);
        assert_eq!(sp.pets[0].pet_id, Some(405));
        assert_eq!(sp.pets[0].pet_pos, Some(5));

        let rv = events[3].revive.as_ref().expect("复活块");
        assert_eq!(rv.caster_id, Some(3));
        assert_eq!(rv.uin, Some(604_988_215));
    }

    /// 局4 实证（2026-11-12 账本 raw_0013）：perform 内层事件的归属在 **f37 块**
    /// `{f1=playerId, f2=skillId, f3=cluster}`，旧解析完全没读 ⇒ actorSide 0.8%、
    /// dead* 全 0% ⇒ 面板「未知目标」/阵营错/自造阵亡。本测试锁住「f37 能抽出 playerId」。
    #[test]
    fn perform_f37_yields_actor_player_id_and_skill() {
        // 帧字节由 wire 规则生成（f37 块照 raw_0013 实值：playerId=907128850 / skill=7010070 / cluster=404）：
        // frame = 0a1a 1218 081d 1001 (aa02 0e 08 92e0c6b003 10 96eeab03 18 9403) b802 01
        let frame = [
            0x0a, 0x1a, 0x12, 0x18, 0x08, 0x1d, 0x10, 0x01, 0xaa, 0x02, 0x0e, 0x08, 0x92, 0xe0,
            0xc6, 0xb0, 0x03, 0x10, 0x96, 0xee, 0xab, 0x03, 0x18, 0x94, 0x03, 0xb8, 0x02, 0x01,
        ];

        let events = extract_perform_events(&frame, Some(PERFORM_MSG_TYPE));
        assert_eq!(events.len(), 1, "应抽出 1 条内层事件");
        let e = &events[0];
        assert_eq!(e.event_type, 29);
        assert_eq!(e.actor_player_id, Some(907_128_850), "f37.f1 = 施放者 playerId");
        assert_eq!(e.skill_id, Some(7_010_070), "f37.f2 应填入 skill_id");
        assert_eq!(e.actor_slot, Some(404), "f37.f3 簇号应填入 actor_slot");
    }
}
