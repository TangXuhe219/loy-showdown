//! `0x0102`（精灵详细数据）→ 名字 / 等级 / 六维 / 技能槽 / 个体反推素材
//! （V36；字段路径依第三方参考项目的认知来源，R-3：零入库、本实现独立编写）。
//!
//! ---------------------------------------------------------------------------
//! 字段路径（参考 `refimpl_proto_core.py` 的 `extract_creature` / `extract_stats` /
//! `extract_skills`；本仓独立实现）
//! ---------------------------------------------------------------------------
//!
//! ```text
//! 帧体
//! └ f2 (bytes)                       外层容器
//!   └ f2.f4 (bytes)                  精灵块容器（重复）
//!     └ .1 (bytes, 重复)             ★单只精灵
//!       ├ f1  (varint)               ★槽位（1..6）
//!       ├ f2  (varint)               ★pet_id（≥1000；经 Data 表映射种族）
//!       ├ f3  (bytes/UTF-8)          ★名字
//!       ├ f10 (varint)               ★等级（1..100）
//!       ├ f6  (varint, 重复)         属性（type id 列表）
//!       ├ f12 (bytes, 重复)          技能容器 → .1（skill_id ≥1e6）/ .5（装备槽 1..4）/ .8（PP）
//!       └ f14 (bytes, 重复)          ★六维（6 条：f1=base f3=calc f6=bonus；total=calc+bonus）
//! ```
//!
//! **个体与性格反推**（本模块只提供素材，反推在消费端/引擎侧）：
//! 六维 `total` = 引擎按「种族值 + 个体值 + 性格修正 + 等级」计算的结果 ⇒ 给定
//! total/种族值/等级可**枚举反解**（本仓 `calculatePetStats` 同公式，个体 0..31 ×
//! 性格组合，与受击方 IV×性格 3750 组合枚举同款思路）。
//!
//! 合规：✅ L1-001 / L1-016 / L2-011 / L1-019（不猜 / 不静默）/ L2-008 / L2-015。

use crate::lineup::printable_name;
use crate::wire_walk::{walk_proto, WireValue, WIRE_LENGTH_DELIMITED, WIRE_VARINT};

/// `0x0102`（十进制 258，s2c）——精灵详细数据帧。
pub const CREATURE_MSG_TYPE: u16 = 0x0102;

const CREATURE_FIELD_OUTER: u32 = 2;
const CREATURE_FIELD_LIST: u32 = 4;
const CREATURE_FIELD_ITEM: u32 = 1;
const PET_FIELD_SLOT: u32 = 1;
const PET_FIELD_ID: u32 = 2;
const PET_FIELD_NAME: u32 = 3;
const PET_FIELD_LEVEL: u32 = 10;
const PET_FIELD_TYPES: u32 = 6;
const PET_FIELD_SKILLS: u32 = 12;
const PET_FIELD_STATS: u32 = 14;
/// 六维名（与引擎 STAT 顺序一致）。
pub const STAT_NAMES: [&str; 6] = ["HP", "ATK", "DEF", "SPA", "SPD", "SPE"];

/// 单维属性（`f14[idx]`：base=种族值、calc=计算值、bonus=加成，total=calc+bonus）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StatValue {
    pub base: u64,
    pub calc: u64,
    pub bonus: u64,
    pub total: u64,
    /// `PetAttributeData.f2` = **talent（个体值/天赋）**——2026-11-02 由同类工具拆解发现协议直给，
    /// 我们此前只反解（L1-019 近似）。0 = 帧内无该字段。
    pub talent: u64,
    /// `PetAttributeData.f7` = `talent_add_value`（个体加成，可为负）。
    pub talent_add: i64,
}

/// 单只精灵的协议真值数据。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreatureData {
    /// 槽位（1..6；0 = 无效）。
    pub slot: u64,
    /// pet_id（≥1000；消费端经图鉴/Data 表映射种族与形态）。
    pub pet_id: u64,
    /// 名字（UTF-8）。
    pub name: String,
    /// 等级（1..100）。
    pub level: u64,
    /// 属性 id 列表（type 枚举）。
    pub types: Vec<u64>,
    /// 六维（顺序 HP/ATK/DEF/SPA/SPD/SPE；缺失维 = None）。
    pub stats: [Option<StatValue>; 6],
    /// 技能槽（skill_id + 装备槽 1..4）。
    pub skills: Vec<(u64, u64)>,
}

impl CreatureData {
    /// 六维 total 数组（None = 0；供个体反推）。
    pub fn stat_totals(&self) -> [u64; 6] {
        let mut out = [0u64; 6];
        for (i, s) in self.stats.iter().enumerate() {
            if let Some(v) = s {
                out[i] = v.total;
            }
        }
        out
    }

    /// 消费端 JSON。
    pub fn to_json(&self) -> serde_json::Value {
        let stats: Vec<serde_json::Value> = self
            .stats
            .iter()
            .enumerate()
            .map(|(i, s)| match s {
                Some(v) => serde_json::json!({
                    "name": STAT_NAMES[i], "base": v.base, "calc": v.calc,
                    "bonus": v.bonus, "total": v.total,
                }),
                None => serde_json::json!({ "name": STAT_NAMES[i], "total": null }),
            })
            .collect();
        serde_json::json!({
            "slot": self.slot,
            "petId": self.pet_id,
            "name": self.name,
            "level": self.level,
            "types": self.types,
            "stats": stats,
            "statTotals": self.stat_totals(),
            "skills": self.skills.iter().map(|(sid, eq)| serde_json::json!({
                "skillId": sid, "equippedSlot": eq,
            })).collect::<Vec<_>>(),
        })
    }
}

/// 从 `0x0102` 帧体抽取全部精灵详细数据（按槽位升序）。
pub fn extract_creatures(payload: &[u8], msg_type: Option<u16>) -> Vec<CreatureData> {
    if msg_type != Some(CREATURE_MSG_TYPE) {
        return Vec::new();
    }
    let Ok(walk) = walk_proto(payload, 0, payload.len()) else {
        return Vec::new();
    };
    let mut out: Vec<CreatureData> = Vec::new();
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.0 != CREATURE_FIELD_OUTER || field.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(outer) = value else {
            continue;
        };
        let Ok(w_outer) = walk_proto(outer, 0, outer.len()) else {
            continue;
        };
        for (f2, v2) in w_outer.fields.iter().zip(w_outer.values.iter()) {
            if f2.0 != CREATURE_FIELD_LIST || f2.1 != WIRE_LENGTH_DELIMITED {
                continue;
            }
            let WireValue::Bytes(list) = v2 else {
                continue;
            };
            let Ok(w_list) = walk_proto(list, 0, list.len()) else {
                continue;
            };
            for (f3, v3) in w_list.fields.iter().zip(w_list.values.iter()) {
                if f3.0 != CREATURE_FIELD_ITEM || f3.1 != WIRE_LENGTH_DELIMITED {
                    continue;
                }
                let WireValue::Bytes(item) = v3 else {
                    continue;
                };
                if let Some(c) = parse_creature(item) {
                    if c.slot != 0 && !out.iter().any(|x| x.slot == c.slot) {
                        out.push(c);
                    }
                }
            }
        }
    }
    out.sort_by_key(|c| c.slot);
    out
}

/// 单只精灵块解析（名字/等级必填，否则视为非精灵块）。
fn parse_creature(block: &[u8]) -> Option<CreatureData> {
    let walk = walk_proto(block, 0, block.len()).ok()?;
    let mut slot = 0u64;
    let mut pet_id = 0u64;
    let mut name = String::new();
    let mut level = 0u64;
    let mut types: Vec<u64> = Vec::new();
    let mut skills: Vec<(u64, u64)> = Vec::new();
    let mut stats: [Option<StatValue>; 6] = [None; 6];
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        match (field.0, field.1) {
            (PET_FIELD_SLOT, WIRE_VARINT) => {
                if let WireValue::Varint(n) = value {
                    slot = u64::try_from(*n).unwrap_or(0);
                }
            }
            (PET_FIELD_ID, WIRE_VARINT) => {
                if let WireValue::Varint(n) = value {
                    pet_id = u64::try_from(*n).unwrap_or(0);
                }
            }
            (PET_FIELD_LEVEL, WIRE_VARINT) => {
                if let WireValue::Varint(n) = value {
                    level = u64::try_from(*n).unwrap_or(0);
                }
            }
            (PET_FIELD_NAME, WIRE_LENGTH_DELIMITED) => {
                if let WireValue::Bytes(b) = value {
                    if let Some(s) = printable_name(b) {
                        name = s;
                    }
                }
            }
            (PET_FIELD_TYPES, WIRE_VARINT) => {
                if let WireValue::Varint(n) = value {
                    types.push(u64::try_from(*n).unwrap_or(0));
                }
            }
            (PET_FIELD_SKILLS, WIRE_LENGTH_DELIMITED) => {
                if let WireValue::Bytes(ctn) = value {
                    collect_skills(ctn, &mut skills);
                }
            }
            (PET_FIELD_STATS, WIRE_LENGTH_DELIMITED) => {
                if let WireValue::Bytes(ctn) = value {
                    parse_stats(ctn, &mut stats);
                }
            }
            _ => {}
        }
    }
    if name.is_empty() || level == 0 {
        return None;
    }
    Some(CreatureData {
        slot,
        pet_id,
        name,
        level,
        types,
        stats,
        skills,
    })
}

/// 技能容器：`f12 → .1（重复）→ f1=skill_id / f5=装备槽 / f8=PP`。
fn collect_skills(container: &[u8], out: &mut Vec<(u64, u64)>) {
    let Ok(w) = walk_proto(container, 0, container.len()) else {
        return;
    };
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.0 != STAT_NAMES.len() as u32 + 5
            && field.1 != WIRE_LENGTH_DELIMITED
        {
            // 保持宽松：任何 length-delimited 子块都尝试（字段号随版本浮动）。
        }
        if field.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(entry) = value else {
            continue;
        };
        let Ok(w_entry) = walk_proto(entry, 0, entry.len()) else {
            continue;
        };
        for (f, v) in w_entry.fields.iter().zip(w_entry.values.iter()) {
            if f.0 != CREATURE_FIELD_ITEM || f.1 != WIRE_LENGTH_DELIMITED {
                continue;
            }
            let WireValue::Bytes(child) = v else {
                continue;
            };
            let Ok(w_child) = walk_proto(child, 0, child.len()) else {
                continue;
            };
            let mut sid = 0u64;
            let mut eq = 0u64;
            for (fc, vc) in w_child.fields.iter().zip(w_child.values.iter()) {
                if fc.1 != WIRE_VARINT {
                    continue;
                }
                let WireValue::Varint(n) = vc else {
                    continue;
                };
                let n = u64::try_from(*n).unwrap_or(0);
                match fc.0 {
                    1 if n >= 1_000_000 => sid = n,
                    5 if n <= 8 => eq = n,
                    _ => {}
                }
            }
            if sid > 0 {
                out.push((sid, eq));
            }
        }
    }
}

/// 六维容器：`f14 → idx（1..6）→ f1=base / f3=calc / f6=bonus`。
fn parse_stats(container: &[u8], stats: &mut [Option<StatValue>; 6]) {
    let Ok(w) = walk_proto(container, 0, container.len()) else {
        return;
    };
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        let idx = field.0 as usize;
        if !(1..=6).contains(&idx) || field.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(stat_block) = value else {
            continue;
        };
        let Ok(w_stat) = walk_proto(stat_block, 0, stat_block.len()) else {
            continue;
        };
        let mut base = 0u64;
        let mut calc = 0u64;
        let mut bonus = 0u64;
        let mut talent = 0u64;
        let mut talent_add = 0i64;
        for (f, v) in w_stat.fields.iter().zip(w_stat.values.iter()) {
            if f.1 != WIRE_VARINT {
                continue;
            }
            let WireValue::Varint(n) = v else {
                continue;
            };
            let n = u64::try_from(*n).unwrap_or(0);
            match f.0 {
                1 => base = n,
                2 => talent = n,
                3 => calc = n,
                6 => bonus = n,
                7 => talent_add = n as i64,
                _ => {}
            }
        }
        stats[idx - 1] = Some(StatValue {
            base,
            calc,
            bonus,
            total: calc + bonus,
            talent,
            talent_add,
        });
    }
}

/// 精灵列表 → 消费端 JSON。
pub fn creatures_json(creatures: &[CreatureData]) -> String {
    let rows: Vec<serde_json::Value> = creatures.iter().map(|c| c.to_json()).collect();
    serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn varint(no: u32, v: u64) -> Vec<u8> {
        let mut out = tag(no, WIRE_VARINT);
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
    fn tag(no: u32, wire: u8) -> Vec<u8> {
        let mut v = ((no << 3) | wire as u32) as u64;
        let mut out = Vec::new();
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
    fn bytes(no: u32, body: &[u8]) -> Vec<u8> {
        let mut out = tag(no, WIRE_LENGTH_DELIMITED);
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

    #[test]
    fn creature_with_stats_roundtrip() {
        // 六维块：f1..f6 各含 base/calc/bonus
        let mut stat_ctn = Vec::new();
        for idx in 1..=6u32 {
            let sb = [
                varint(1, 100 + u64::from(idx)),
                varint(3, 200),
                varint(6, 10),
            ]
            .concat();
            stat_ctn.extend(bytes(idx, &sb));
        }
        let item = [
            varint(PET_FIELD_SLOT, 1),
            varint(PET_FIELD_ID, 300123),
            varint(PET_FIELD_LEVEL, 60),
            bytes(PET_FIELD_NAME, "冰钻布鲁斯".as_bytes()),
            bytes(PET_FIELD_STATS, &stat_ctn),
        ]
        .concat();
        let list = bytes(CREATURE_FIELD_ITEM, &item);
        let outer = bytes(CREATURE_FIELD_LIST, &list);
        let frame = bytes(CREATURE_FIELD_OUTER, &outer);
        let cs = extract_creatures(&frame, Some(CREATURE_MSG_TYPE));
        assert_eq!(cs.len(), 1);
        assert_eq!(cs[0].name, "冰钻布鲁斯");
        assert_eq!(cs[0].level, 60);
        assert_eq!(cs[0].stat_totals()[0], 210);
        assert_eq!(cs[0].stats[0].map(|s| s.base), Some(101));
    }

    #[test]
    fn wrong_type_not_applicable() {
        assert!(extract_creatures(&[0x08, 0x01], Some(0x130c)).is_empty());
    }
}
