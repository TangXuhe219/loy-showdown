//! `0x131a`（turn_begin）回合观测抽取（E-15 协议侧证据的观测量来源；PENDING-B2-3 解除条件①）。
//!
//! 语义锚点（2026-09-20 五局双流对读实证，`kind_candidates` v2 同源结论；编码 2026-09-21
//! 经 gameplay_2 真实 payload.fields 字节验证）：
//! - **`f2` = length-delimited（wire=2）块**，其内 `f2.f2`（varint）= 回合计数：单调不减、
//!   重复处 = 双方各确认一次（实测 1,2,3,… 递增）。⚠ 首版曾按「group wire=3」实现——那是
//!   未经字节验证的错误假设，live 首跑回合观测恒 0 即此暴露；按实测编码单路径实现（L1-019）；
//! - `f2.f4`（varint）= 毫秒墙钟（与 pcap `t_wall` 恒差 −33.3s = 服务器钟偏，双钟互证）——
//!   本模块**不取**：运行期帧钟以 `FlowChunk` 逐段反查为准（逐段无损纪律），协议内墙钟差
//!   是 T-2 后续课题，取出反要引入第二套钟（L1-016）。
//!
//! 交付口径 = **原始观测量**（线 B 总清单 §3.1bis 裁定）：只把已实测锚点字段的**原值**取出，
//! 不解释为「引擎回合号」——与引擎回合的对齐判定归 B1 消费端（容差 ±1 回合 / ±8 秒，
//! 用户 2026-09-20 拍板）。回合计数的「双方各确认一次」重复由**调用方**按值去重（本模块
//! 逐帧如实返回，不做流内状态）。
//!
//! 纪律（与 `lineup` 同款）：只认已实测锚点，不解释其余字段；**不猜不兜底（L1-019）**——
//! 走查未得 / 值超 `u32` 一律返回 `None` 并落 `note`；复用 [`crate::wire_walk::walk_proto`]
//! 唯一走查实现（L2-011）；生产路径零 `unwrap`。
//!
//! 合规：✅ 符合 L1-001（纯逻辑层零平台依赖）、L1-016 / L2-011（唯一走查实现）、
//! L1-019（不猜 / 不静默）、L2-015（零 panic、零新增依赖）。

use crate::wire_walk::{walk_proto, WireValue, WIRE_LENGTH_DELIMITED, WIRE_VARINT};

/// `0x131a`（十进制 4890，s2c）——回合开始确认帧的 `msg_type`（2026-09-20 结构级实证）。
pub const TURN_MSG_TYPE: u16 = 0x131a;

// ---- V26 技能池字段号（0x131a 回放结构；2026-09-23 实机帧走查定案）----

/// 回放容器字段号（`f3`）。
const TURN_FIELD_REPLAY: u32 = 3;
/// 回放条目（`f3.f2[]`）。
const TURN_REPLAY_ITEM: u32 = 2;
/// 条目内精灵状态块（`f3.f2[].f44`）。
const TURN_PET_STATE: u32 = 44;
/// 技能池块（`f44.f7`）。
const TURN_SKILL_POOL: u32 = 7;
/// 技能条目（`f7.f2[]`）。
const TURN_SKILL_ENTRY: u32 = 2;
/// 技能 id（`f2.f39`，映射 skills.json 的 id）。
const TURN_SKILL_ID: u32 = 39;
/// 技能槽位（`f2.f25`；2026-10-13 实帧定案——每簇 7 条的槽分布）：
/// `1..=4` = **携带技能槽**（用户口径 2026-10-13：面板只显携带 4 技，非学习面）；
/// `12` = 特性（200xxx 段）；`13` = 聚能（7000010 通用动作）；`0` = 其他通用动作。
const TURN_SKILL_SLOT: u32 = 25;

/// 顶层块字段号（`f2`，length-delimited）。
const TURN_FIELD_BLOCK: u32 = 2;
/// 块内回合计数字段号（`f2.f2`，varint；实测 1,2,3,… 单调递增）。
const TURN_FIELD_COUNT: u32 = 2;

/// 一帧 `0x131a` 的回合观测结果（**如实承载事实**：不适用 / 走查未得均显式记录，不静默吞掉）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnObservation {
    /// 载荷是否为 `0x131a`；`false` 时 `turn` 恒 `None`（见 `note`）。
    pub applicable: bool,
    /// `f2.f2` 回合计数原值；走查未得 / 值超 `u32::MAX` ⇒ `None`（不猜，L1-019）。
    pub turn: Option<u32>,
    /// 载荷走查是否恰好消费完区间；`false` 表示尾部有停点（见 `note`），已抽到的值仍然有效。
    pub walk_exact: bool,
    /// 机械说明：不适用原因 / 走查停点 / 值超界；一切正常时为空串。
    pub note: String,
}

/// 从 `0x131a` 帧体（已解密业务载荷的 proto 区）抽取回合计数。
///
/// `msg_type` 非 `0x131a` ⇒ 返回 `applicable = false` 的空结果（**不报错**：不适用是事实，
/// 不是失败）。载荷走查未收尾 ⇒ `walk_exact = false` + `note`，但停点**之前**已抽到的值照常返回。
/// 单只精灵的协议真值技能池 + **出战标识**（0x131a 的 `f3.f2[].f44`）。
///
/// **V38 修正（用户思路验证）**：`f44.f1` = **玩家 id**（非簇）；**`f44.f7.f1` = 当前
/// 出战精灵的簇 id**（与 0x1324 死讯 / 0x132c 名单同体系）——实机序列实测：
/// 簇 2（水灵技能池 天洪/落雨/水泡盾/水波术）→ 簇 1（冰钻布鲁斯技能池 冰雹/跺地/…）
/// ⇒ **簇 id 变化 = 换人**（主动换人 / 阵亡强制换人均覆盖，用户口径 2026-09-23）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PetSkillPool {
    /// 出战精灵的簇 id（`f44.f7.f1`；经 0x132c 名单映射精灵名）。
    pub cluster_id: u64,
    /// 该玩家的玩家 id（`f44.f1`；判敌我用）。
    pub player_id: u64,
    /// 技能 id 全量列表（`f44.f7.f2[].f39`；含特性/通用动作——施放归属判定用全量）。
    pub skill_ids: Vec<u64>,
    /// **携带技能**（`f25` 槽位 1..=4；用户口径 2026-10-13：面板显示携带 4 技而非学习面 7 条）。
    /// 空 = 抽取帧无槽位信息（旧语料）——消费端回落 `skill_ids` 全量（不猜）。
    pub equipped_ids: Vec<u64>,
}

/// 从 `0x131a` 帧体抽取各精灵的**真实技能池**（`f3.f2[].f44`：f1=簇id、f7.f2[].f39=技能id）。
///
/// 实机验证（2026-09-23 用户金标准局）：簇 401（冰钻布鲁斯）= 冰雹/跺地/先发制人/偷袭，
/// 与该玩家手记的技能使用完全吻合；簇 402（水灵）= 天洪/落雨/水泡盾/水波术。
/// **用途**：浮窗/记录窗的「敌方技能」改显真实技能池（此前用图鉴默认猜测，误报率高）。
pub fn extract_turn_skill_pools(payload: &[u8], msg_type: Option<u16>) -> Vec<PetSkillPool> {
    if msg_type != Some(TURN_MSG_TYPE) {
        return Vec::new();
    }
    let Ok(walk) = walk_proto(payload, 0, payload.len()) else {
        return Vec::new();
    };
    let mut out: Vec<PetSkillPool> = Vec::new();
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.0 != TURN_FIELD_REPLAY || field.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(replay) = value else {
            continue;
        };
        let Ok(w_replay) = walk_proto(replay, 0, replay.len()) else {
            continue;
        };
        for (f2, v2) in w_replay.fields.iter().zip(w_replay.values.iter()) {
            if f2.0 != TURN_REPLAY_ITEM || f2.1 != WIRE_LENGTH_DELIMITED {
                continue;
            }
            let WireValue::Bytes(item) = v2 else {
                continue;
            };
            let Ok(w_item) = walk_proto(item, 0, item.len()) else {
                continue;
            };
            let mut f44_blocks: Vec<&[u8]> = Vec::new();
            for (f3, v3) in w_item.fields.iter().zip(w_item.values.iter()) {
                if f3.0 != TURN_PET_STATE || f3.1 != WIRE_LENGTH_DELIMITED {
                    continue;
                }
                if let WireValue::Bytes(b) = v3 {
                    f44_blocks.push(b);
                }
            }
            for f44 in f44_blocks {
                let Ok(w44) = walk_proto(f44, 0, f44.len()) else {
                    continue;
                };
                let mut player_id: Option<u64> = None;
                let mut cluster: Option<u64> = None;
                let mut skill_ids: Vec<u64> = Vec::new();
                let mut equipped_ids: Vec<u64> = Vec::new();
                for (f4, v4) in w44.fields.iter().zip(w44.values.iter()) {
                    match (f4.0, f4.1) {
                        // V38：f44.f1 = 玩家 id（旧实现误当簇 id）。
                        (1, WIRE_VARINT) => {
                            if let WireValue::Varint(n) = v4 {
                                player_id = Some(u64::try_from(*n).unwrap_or(0));
                            }
                        }
                        (TURN_SKILL_POOL, WIRE_LENGTH_DELIMITED) => {
                            if let WireValue::Bytes(skills) = v4 {
                                // f7.f1 = 出战簇 id（V38）；f7.f2[] → f39（技能 id）
                                let Ok(w7) = walk_proto(skills, 0, skills.len()) else {
                                    continue;
                                };
                                for (f5, v5) in w7.fields.iter().zip(w7.values.iter()) {
                                    if f5.0 == 1 && f5.1 == WIRE_VARINT {
                                        if let WireValue::Varint(n) = v5 {
                                            cluster = Some(u64::try_from(*n).unwrap_or(0));
                                        }
                                    }
                                }
                                for (f5, v5) in w7.fields.iter().zip(w7.values.iter()) {
                                    if f5.0 != TURN_SKILL_ENTRY || f5.1 != WIRE_LENGTH_DELIMITED {
                                        continue;
                                    }
                                    let WireValue::Bytes(entry) = v5 else {
                                        continue;
                                    };
                                    let Ok(w_entry) = walk_proto(entry, 0, entry.len()) else {
                                        continue;
                                    };
                                    for (f6, v6) in w_entry.fields.iter().zip(w_entry.values.iter()) {
                                        if f6.0 == TURN_SKILL_ID && f6.1 == WIRE_VARINT {
                                            if let WireValue::Varint(n) = v6 {
                                                let id = u64::try_from(*n).unwrap_or(0);
                                                skill_ids.push(id);
                                                // f25 槽位 1..=4 = 携带技能槽（2026-10-13 实帧定案）。
                                                let slot = w_entry
                                                    .fields
                                                    .iter()
                                                    .zip(w_entry.values.iter())
                                                    .find(|(f, _)| f.0 == TURN_SKILL_SLOT && f.1 == WIRE_VARINT)
                                                    .and_then(|(_, v)| {
                                                        if let WireValue::Varint(s) = v {
                                                            Some(*s)
                                                        } else {
                                                            None
                                                        }
                                                    })
                                                    .unwrap_or(u128::MAX);
                                                if (1..=4).contains(&slot) {
                                                    equipped_ids.push(id);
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
                if let Some(c) = cluster {
                    if !skill_ids.is_empty() {
                        // 同簇多帧：后者覆盖（最新快照语义）。
                        let pid = player_id.unwrap_or(0);
                        if let Some(prev) = out.iter_mut().find(|p| p.cluster_id == c && p.player_id == pid)
                        {
                            prev.skill_ids = skill_ids;
                            prev.equipped_ids = equipped_ids;
                        } else {
                            out.push(PetSkillPool {
                                cluster_id: c,
                                player_id: pid,
                                skill_ids,
                                equipped_ids,
                            });
                        }
                    }
                }
            }
        }
    }
    out
}

/// 单条共鸣魔法使用记录（V31 实机定案 · 用户金标准复核修订）。
///
/// **语义 =「施法者 → 目标」动作记录**（2026-09-23 用户复核）：
/// `f44.f1` = **施法玩家**、`f44.f8.f3[].f2.f1` = **目标精灵实体 id**、
/// `f44.f8.f3[].f2.f11` = **涉及的共鸣魔法**。
/// 实机验证：用户 R2「椰浆布丁·共鸣→愿力强化」→ 目标石冠王蜥（confId 3502）；
/// R6「花衣蝶·共鸣→愿力强化」→ 目标冰钻布鲁斯（confId 3259）——两处命中逐条吻合。
/// ⚠ 初版曾把该字段误读为「目标获得 buff」（方向反），用户以手记纠正。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MagicUsage {
    /// 施法玩家 id（f44.f1；经 0x132c 的 playerId 判敌我）。
    pub player_id: u64,
    /// **目标**精灵实体 id（f8.f3[].f2.f1；经 0x132c 的 entity→confId 映射精灵名）。
    pub target_entity_id: u64,
    /// 共鸣魔法 player_magic_id（f2.f11；100002=愿力强化、100007=进化之力）。
    pub magic_id: u64,
}

/// 从 `0x131a` 帧体抽取共鸣魔法使用记录（`f44.f8.f3[].f2.f11`；施法者→目标）。
///
/// **实机验证（2026-09-23 用户手记复核）**：用户两次使用愿力强化（R2 椰浆布丁→石冠王蜥、
/// R6 花衣蝶→冰钻布鲁斯）→ 帧内两处命中，施法玩家与目标精灵逐条吻合。
/// 消费端按 (player, target, magic) 去重（buff 持续期间多帧重复出现）。
pub fn extract_turn_magic_usage(payload: &[u8], msg_type: Option<u16>) -> Vec<MagicUsage> {
    if msg_type != Some(TURN_MSG_TYPE) {
        return Vec::new();
    }
    let Ok(walk) = walk_proto(payload, 0, payload.len()) else {
        return Vec::new();
    };
    let mut out: Vec<MagicUsage> = Vec::new();
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.0 != TURN_FIELD_REPLAY || field.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(replay) = value else {
            continue;
        };
        let Ok(w_replay) = walk_proto(replay, 0, replay.len()) else {
            continue;
        };
        for (f2, v2) in w_replay.fields.iter().zip(w_replay.values.iter()) {
            if f2.0 != TURN_REPLAY_ITEM || f2.1 != WIRE_LENGTH_DELIMITED {
                continue;
            }
            let WireValue::Bytes(item) = v2 else {
                continue;
            };
            let Ok(w_item) = walk_proto(item, 0, item.len()) else {
                continue;
            };
            for (f3, v3) in w_item.fields.iter().zip(w_item.values.iter()) {
                if f3.0 != TURN_PET_STATE || f3.1 != WIRE_LENGTH_DELIMITED {
                    continue;
                }
                let WireValue::Bytes(f44) = v3 else {
                    continue;
                };
                let Ok(w44) = walk_proto(f44, 0, f44.len()) else {
                    continue;
                };
                let player_id = w44
                    .fields
                    .iter()
                    .zip(w44.values.iter())
                    .find(|(f, _)| f.0 == 1 && f.1 == WIRE_VARINT)
                    .and_then(|(_, v)| match v {
                        WireValue::Varint(n) => Some(u64::try_from(*n).unwrap_or(0)),
                        _ => None,
                    })
                    .unwrap_or(0);
                for (f4, v4) in w44.fields.iter().zip(w44.values.iter()) {
                    if f4.0 != 8 || f4.1 != WIRE_LENGTH_DELIMITED {
                        continue;
                    }
                    let WireValue::Bytes(f8) = v4 else {
                        continue;
                    };
                    let Ok(w8) = walk_proto(f8, 0, f8.len()) else {
                        continue;
                    };
                    for (f5, v5) in w8.fields.iter().zip(w8.values.iter()) {
                        if f5.0 != TURN_FIELD_REPLAY || f5.1 != WIRE_LENGTH_DELIMITED {
                            continue;
                        }
                        let WireValue::Bytes(pet_block) = v5 else {
                            continue;
                        };
                        let Ok(wp) = walk_proto(pet_block, 0, pet_block.len()) else {
                            continue;
                        };
                        for (f6, v6) in wp.fields.iter().zip(wp.values.iter()) {
                            if f6.0 != TURN_SKILL_ENTRY || f6.1 != WIRE_LENGTH_DELIMITED {
                                continue;
                            }
                            let WireValue::Bytes(action) = v6 else {
                                continue;
                            };
                            let Ok(wa) = walk_proto(action, 0, action.len()) else {
                                continue;
                            };
                            let mut target_entity_id = 0u64;
                            let mut magic_id = 0u64;
                            // V46.3 定案：f11 = 行动宠「已装备的共鸣魔法」静态字段（在场
                            // 每帧携带，29 帧扫描实证）——本通道**天然含携带噪声**，f6 计数
                            // 等结构特征经真实数据证伪不判别。事实照发，噪声过滤在消费端
                            // （TS 仅认定名 id；携带态 id 不在表内不上屏）。真使用彻底方案 =
                            // 改接 0x1322 宣告频道（7010XXX 共鸣段 skillId），已登记待办。
                            let mut f6_varint_count = 0u32; // 保留观测（诊断用，不参与判别）
                            for (f7, v7) in wa.fields.iter().zip(wa.values.iter()) {
                                if f7.1 != WIRE_VARINT {
                                    continue;
                                }
                                let WireValue::Varint(n) = v7 else {
                                    continue;
                                };
                                let n = u64::try_from(*n).unwrap_or(0);
                                match f7.0 {
                                    1 => target_entity_id = n,
                                    6 => f6_varint_count += 1,
                                    11 => magic_id = n,
                                    _ => {}
                                }
                            }
                            let _ = f6_varint_count;
                            if magic_id > 0 && target_entity_id > 0 {
                                let rec = MagicUsage {
                                    player_id,
                                    target_entity_id,
                                    magic_id,
                                };
                                if !out.contains(&rec) {
                                    out.push(rec);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

/// 消费端 JSON：`[{"playerId":604988215,"targetEntityId":2197815329,"magicId":100002}, ...]`
pub fn magic_usage_json(rows: &[MagicUsage]) -> String {
    let items: Vec<serde_json::Value> = rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "playerId": r.player_id,
                "targetEntityId": r.target_entity_id,
                "magicId": r.magic_id,
            })
        })
        .collect();
    serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_string())
}

/// 消费端 JSON：`[{"cluster":401,"skillIds":[7090130,...]}, ...]`
pub fn skill_pools_json(pools: &[PetSkillPool]) -> String {
    let rows: Vec<serde_json::Value> = pools
        .iter()
        .map(|p| {
            serde_json::json!({
                "cluster": p.cluster_id,
                "playerId": p.player_id,
                "skillIds": p.skill_ids,
                "equippedIds": p.equipped_ids,
            })
        })
        .collect();
    serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_string())
}

pub fn extract_turn_observation(payload: &[u8], msg_type: Option<u16>) -> TurnObservation {
    if msg_type != Some(TURN_MSG_TYPE) {
        return TurnObservation {
            applicable: false,
            turn: None,
            walk_exact: false,
            note: format!("非 0x131a（msg_type={msg_type:?}）⇒ 不适用"),
        };
    }
    let mut observation = TurnObservation {
        applicable: true,
        turn: None,
        walk_exact: false,
        note: String::new(),
    };

    let walk = match walk_proto(payload, 0, payload.len()) {
        Ok(walk) => walk,
        // 区间恒为 `0..len`，此分支不可达；零 panic 纪律显式承载（不 `unwrap`）。
        Err(err) => {
            observation.note = format!("载荷走查失败: {err}");
            return observation;
        }
    };
    observation.walk_exact = walk.exact();
    if !observation.walk_exact {
        observation.note = format!("载荷走查未收尾: {}", walk.reason);
    }

    // f2（length-delimited）块原字节：取最后一个（同号重复时后写覆盖，与「最新快照」语义一致）。
    let mut block: Option<&[u8]> = None;
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.0 == TURN_FIELD_BLOCK && field.1 == WIRE_LENGTH_DELIMITED {
            if let WireValue::Bytes(bytes) = value {
                block = Some(bytes);
            }
        }
    }
    let Some(block) = block else {
        append_note(&mut observation.note, "顶层 f2 bytes 未命中");
        return observation;
    };
    let inner = match walk_proto(block, 0, block.len()) {
        Ok(inner) => inner,
        Err(err) => {
            append_note(&mut observation.note, format!("f2 区间走查失败: {err}"));
            return observation;
        }
    };
    for (field, value) in inner.fields.iter().zip(inner.values.iter()) {
        if field.0 == TURN_FIELD_COUNT && field.1 == WIRE_VARINT {
            if let WireValue::Varint(raw) = value {
                // 值超 `u32::MAX` = 结构与实测锚点不符 ⇒ 不截断不猜（L1-019），如实落 note。
                match u32::try_from(*raw) {
                    Ok(turn) => observation.turn = Some(turn),
                    Err(_) => append_note(&mut observation.note, format!("f2.f2 超 u32（{raw}）")),
                }
            }
            break;
        }
    }
    if observation.turn.is_none() {
        append_note(&mut observation.note, "f2.f2 varint 未命中");
    }
    observation
}

/// 说明串累加（多处事实用 `；` 连接，避免后写覆盖前写）。
fn append_note(note: &mut String, extra: impl AsRef<str>) {
    if !note.is_empty() {
        note.push('；');
    }
    note.push_str(extra.as_ref());
}

#[cfg(test)]
mod tests {
    use super::*;

    /// tag = 字段号<<3 | wire type（字段号小，u8 内表达；对齐手造载荷的紧凑形式）。
    fn tag(field_no: u32, wire: u8) -> u8 {
        ((field_no << 3) | u32::from(wire)) as u8
    }

    /// 手造 protobuf：`f1 varint 1 + f2 bytes { f1 varint <battle_id> + f2 varint <turn> +
    /// f3 varint 0 + f4 varint <ms> }`（与 gameplay_2 实测 payload.fields 同构的最小载荷）。
    fn payload_with_turn(turn: u64) -> Vec<u8> {
        // 内层块（f2 的内容）：f1 varint（模拟 battle id，多字节）+ f2 varint turn + f3/f4。
        let mut inner = Vec::new();
        inner.push(tag(1, WIRE_VARINT));
        inner.extend_from_slice(&[0xB2, 0x9B, 0x03]); // 多字节 varint（非锚点字段，只占位；尾字节须清续行位）
        inner.push(tag(TURN_FIELD_COUNT, WIRE_VARINT));
        let mut value = turn;
        loop {
            let byte = (value & 0x7F) as u8;
            value >>= 7;
            if value == 0 {
                inner.push(byte);
                break;
            }
            inner.push(byte | 0x80);
        }
        inner.push(tag(3, WIRE_VARINT));
        inner.push(0);
        inner.push(tag(4, WIRE_VARINT));
        inner.extend_from_slice(&[0x84, 0x01]);
        // 顶层：f1 varint + f2 length-delimited { inner }
        let mut payload = Vec::new();
        payload.push(tag(1, WIRE_VARINT));
        payload.push(1);
        payload.push(tag(TURN_FIELD_BLOCK, WIRE_LENGTH_DELIMITED));
        payload.push(inner.len() as u8);
        payload.extend_from_slice(&inner);
        payload
    }

    #[test]
    fn extracts_turn_from_wellformed_payload() {
        let observation = extract_turn_observation(&payload_with_turn(7), Some(TURN_MSG_TYPE));
        assert!(observation.applicable);
        assert_eq!(observation.turn, Some(7));
        assert!(observation.walk_exact, "note={}", observation.note);
        assert_eq!(observation.note, "");
    }

    #[test]
    fn msg_type_mismatch_is_not_applicable_not_error() {
        let observation = extract_turn_observation(&payload_with_turn(1), Some(0x1316));
        assert!(!observation.applicable);
        assert_eq!(observation.turn, None);
        assert!(observation.note.contains("不适用"));
    }

    #[test]
    fn multi_byte_turn_and_later_block_win() {
        // 回合 >127（varint 多字节）+ 两个 f2 块（后者为最新，取后者）
        let mut payload = payload_with_turn(300);
        payload.push(tag(TURN_FIELD_BLOCK, WIRE_LENGTH_DELIMITED));
        payload.push(3); // f2 { f2 varint 301 }
        payload.push(tag(TURN_FIELD_COUNT, WIRE_VARINT));
        payload.push(0xAD); // 301 = 0b100101101 → 0xAD 0x02
        payload.push(0x02);
        let observation = extract_turn_observation(&payload, Some(TURN_MSG_TYPE));
        assert_eq!(observation.turn, Some(301), "note={}", observation.note);
    }

    #[test]
    fn missing_counter_is_none_with_note_not_a_guess() {
        // f2 bytes { f9 varint 1 } —— 块在、计数字段不在 ⇒ None + note（不猜）
        let mut payload = Vec::new();
        payload.push(tag(TURN_FIELD_BLOCK, WIRE_LENGTH_DELIMITED));
        payload.push(2);
        payload.push(tag(9, WIRE_VARINT));
        payload.push(1);
        let observation = extract_turn_observation(&payload, Some(TURN_MSG_TYPE));
        assert!(observation.applicable);
        assert_eq!(observation.turn, None);
        assert!(observation.note.contains("f2.f2 varint 未命中"));
    }

    #[test]
    fn missing_block_is_none_with_note_not_a_guess() {
        // 顶层只有 f1 —— f2 块不在 ⇒ None + note（不猜）
        let payload = [tag(1, WIRE_VARINT), 1];
        let observation = extract_turn_observation(&payload, Some(TURN_MSG_TYPE));
        assert!(observation.applicable);
        assert_eq!(observation.turn, None);
        assert!(observation.note.contains("f2 bytes 未命中"));
    }
}
