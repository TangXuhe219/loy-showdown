//! `0x130c`（ZoneBattleCmdPushbackRsp，战斗指令回推应答）→ 我方角色/精灵状态同步观测。
//!
//! ---------------------------------------------------------------------------
//! 字段结构（2026-10-13 依游戏客户端 all.pb 官方 schema 修复，DBT-PROTO-013；
//! 证据链：`temp_references/docs/研究_青空PVP助手refimpl源码对表_20261013.md` §2.3）
//! ---------------------------------------------------------------------------
//!
//! 消息名 `Next.ZoneBattleCmdPushbackRsp`（0x130B Req / 0x130C Rsp 成对；服务端把
//! 客户端战斗指令「回推」并附结果态）：
//!
//! ```text
//! 帧体
//! ├ f1  (msg)  RetInfo{ f1=ret_code }             ★ret_code（旧读法按 varint 读 ⇒ 恒 None）
//! ├ f9  (varint) state_ret_code
//! ├ f10 (msg)  BattleSyncData                      ★状态同步区
//! │   ├ f1 (msg, repeated) BattleRoleSyncInfo      玩家侧同步
//! │   │   ├ f1  role_uin                            ★（旧读法误作 battle_token）
//! │   │   ├ f2/f3  role_energy_change/result
//! │   │   └ f8/f9  role_hp_change/result            （旧债「f10.f1.f9=槽?」实为玩家 HP）
//! │   └ f2 (msg, repeated) BattlePetSyncInfo       精灵侧同步
//! │       ├ f1  pet_id（簇 id 空间）
//! │       ├ f2/f3  hp_change/hp_result             ★hp_result=结算后真值 HP
//! │       ├ f11/f12/f13  original_damage/damage_change/damage_result
//! │       └ f25/f26 energy_change/energy_result    ★energy_result=结算后能量
//! ├ f11 (msg)  BattleRoundFlowReq                  服务端回显的客户端请求
//! │   └ f2 (msg) → f1 (varint)                     ★skill_id ×100（÷100 归一；实测路径）
//! ├ f12 (msg)  BattleRoleMagicOpInfo               （魔力操作，力竭链关联，暂不解）
//! └ f30 (varint) round
//! ```
//!
//! **用途**：我方**非伤害动作后**的血量/能量真值（et=4 伤害链只覆盖伤害时刻）；
//! 治疗等动作后的 HP 可由 `pets[].hp_result` 取真值。
//!
//! 合规：✅ L1-001 / L1-016 / L2-011 / L1-019 / L2-008 / L2-015。字段语义源 = 游戏客户端
//! proto 描述符（经 refimpl 数据包转述，客观接口事实）；代码为本仓独立编写。

use crate::wire_walk::{walk_proto, WireValue, WIRE_LENGTH_DELIMITED, WIRE_VARINT};

/// `0x130c`（十进制 4876，s2c）——ZoneBattleCmdPushbackRsp。
pub const RESULT_MSG_TYPE: u16 = 0x130c;

/// `f10.f1` BattleRoleSyncInfo——玩家侧一次状态同步。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoleSyncObs {
    /// 玩家 uin（`f1`；旧实现误作 battle_token）。
    pub role_uin: Option<u64>,
    /// 玩家能量变化（`f2`，有符号）。
    pub energy_change: Option<i64>,
    /// 玩家能量结果（`f3`）。
    pub energy_result: Option<i64>,
    /// 玩家 HP 变化（`f8`，有符号）。
    pub hp_change: Option<i64>,
    /// 玩家 HP 结果（`f9`；DBT-PROTO-013 旧债误标为「槽?」）。
    pub hp_result: Option<i64>,
}

/// `f10.f2` BattlePetSyncInfo——精灵侧一次状态同步（可重复，多目标动作多条）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PetSyncObs {
    /// 精灵簇 id（`f1`；我方动作回包 ⇒ 我方在场精灵）。
    pub pet_id: Option<u64>,
    /// HP 变化（`f2`，有符号——proto int32 负值按 64 位补码编码）。
    pub hp_change: Option<i64>,
    /// 结算后 HP 真值（`f3`；0..=99999 采信带）。
    pub hp_result: Option<i64>,
    /// 原始伤害（`f11`）。
    pub original_damage: Option<i64>,
    /// 伤害修正变化（`f12`）。
    pub damage_change: Option<i64>,
    /// 伤害结果（`f13`）。
    pub damage_result: Option<i64>,
    /// 能量变化（`f25`，有符号）。
    pub energy_change: Option<i64>,
    /// 结算后能量真值（`f26`；0..=99 采信带）。
    pub energy_result: Option<i64>,
}

/// 一次战斗指令回推观测。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BattleResult {
    /// 是否适用（msg_type == 0x130c）。
    pub applicable: bool,
    /// `f1.f1` RetInfo.ret_code（旧顶层 varint 读法恒 None——结构性死读法已修）。
    pub ret_code: Option<u64>,
    /// `f9` state_ret_code。
    pub state_ret_code: Option<u64>,
    /// `f10.f1[]` 玩家侧同步（按出现序）。
    pub roles: Vec<RoleSyncObs>,
    /// `f10.f2[]` 精灵侧同步（按出现序；首条 = 动作主体）。
    pub pets: Vec<PetSyncObs>,
    /// `f11.f2.f1` 技能 id（×100 编码 ÷100 归一；None = 非技能动作）。
    pub skill_id: Option<u64>,
    /// `f30` 回合号。
    pub round: Option<i64>,
    /// **共鸣魔法动作**（`f12 magic_op_info` / `f11.f8 magic_op`；2026-11-10 定案）。
    /// 用户口径：共鸣是**一次独立操作**，动作流里独立成行——此处是它的协议真值。
    pub magic_ops: Vec<crate::resonance::ResonanceOp>,
    pub note: String,
}

/// varint → 有符号 i64（protobuf int32 负值 = 64 位二进制补码，按位收敛）。
fn as_i64(n: u128) -> Option<i64> {
    u64::try_from(n).ok().map(|v| v as i64)
}

/// 便利：首条精灵同步的 HP 真值（动作主体；无 ⇒ None）。
impl BattleResult {
    /// 首条精灵侧 HP 真值（`pets[0].hp_result`）。
    pub fn first_pet_hp(&self) -> Option<i64> {
        self.pets.first().and_then(|p| p.hp_result)
    }
    /// 首条精灵侧能量真值（`pets[0].energy_result`）。
    pub fn first_pet_energy(&self) -> Option<i64> {
        self.pets.first().and_then(|p| p.energy_result)
    }
}

/// 从 `0x130c` 帧体抽取回推观测。
pub fn extract_battle_result(payload: &[u8], msg_type: Option<u16>) -> BattleResult {
    let mut out = BattleResult::default();
    if msg_type != Some(RESULT_MSG_TYPE) {
        out.note = format!("非 0x130c（msg_type={msg_type:?}）⇒ 不适用");
        return out;
    }
    out.applicable = true;
    let Ok(walk) = walk_proto(payload, 0, payload.len()) else {
        out.note = "载荷走查失败".to_string();
        return out;
    };

    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        match (field.0, field.1) {
            // f1 = RetInfo 子消息 → f1 = ret_code（0..=999 采信带）。
            (1, WIRE_LENGTH_DELIMITED) => {
                let WireValue::Bytes(ret_info) = value else { continue };
                let Ok(w_ret) = walk_proto(ret_info, 0, ret_info.len()) else { continue };
                for (f, v) in w_ret.fields.iter().zip(w_ret.values.iter()) {
                    if f.0 == 1 && f.1 == WIRE_VARINT {
                        if let WireValue::Varint(n) = v {
                            if let Ok(n) = u64::try_from(*n) {
                                if n <= 999 {
                                    out.ret_code = Some(n);
                                }
                            }
                        }
                    }
                }
            }
            // f9 = state_ret_code。
            (9, WIRE_VARINT) => {
                if let WireValue::Varint(n) = value {
                    out.state_ret_code = u64::try_from(*n).ok();
                }
            }
            // f10 = BattleSyncData → f1[] 玩家侧 / f2[] 精灵侧。
            (10, WIRE_LENGTH_DELIMITED) => {
                let WireValue::Bytes(sync) = value else { continue };
                let Ok(w_sync) = walk_proto(sync, 0, sync.len()) else { continue };
                for (f2, v2) in w_sync.fields.iter().zip(w_sync.values.iter()) {
                    if f2.1 != WIRE_LENGTH_DELIMITED {
                        continue;
                    }
                    let WireValue::Bytes(entry) = v2 else { continue };
                    let Ok(w_entry) = walk_proto(entry, 0, entry.len()) else { continue };
                    match f2.0 {
                        1 => {
                            let mut role = RoleSyncObs::default();
                            for (f3, v3) in w_entry.fields.iter().zip(w_entry.values.iter()) {
                                if f3.1 != WIRE_VARINT {
                                    continue;
                                }
                                let WireValue::Varint(n) = v3 else { continue };
                                match f3.0 {
                                    1 => role.role_uin = u64::try_from(*n).ok(),
                                    2 => role.energy_change = as_i64(*n),
                                    3 => role.energy_result = as_i64(*n).filter(|v| (0..=99).contains(v)),
                                    8 => role.hp_change = as_i64(*n),
                                    9 => role.hp_result = as_i64(*n).filter(|v| (0..=99_999).contains(v)),
                                    _ => {}
                                }
                            }
                            out.roles.push(role);
                        }
                        2 => {
                            let mut pet = PetSyncObs::default();
                            for (f3, v3) in w_entry.fields.iter().zip(w_entry.values.iter()) {
                                if f3.1 != WIRE_VARINT {
                                    continue;
                                }
                                let WireValue::Varint(n) = v3 else { continue };
                                match f3.0 {
                                    1 => pet.pet_id = u64::try_from(*n).ok(),
                                    2 => pet.hp_change = as_i64(*n),
                                    3 => pet.hp_result = as_i64(*n).filter(|v| (0..=99_999).contains(v)),
                                    11 => pet.original_damage = as_i64(*n),
                                    12 => pet.damage_change = as_i64(*n),
                                    13 => pet.damage_result = as_i64(*n),
                                    25 => pet.energy_change = as_i64(*n),
                                    26 => pet.energy_result = as_i64(*n).filter(|v| (0..=99).contains(v)),
                                    _ => {}
                                }
                            }
                            out.pets.push(pet);
                        }
                        _ => {}
                    }
                }
            }
            // f11 = BattleRoundFlowReq（服务端回显请求）→ f2 → f1 = skill_id ×100。
            (11, WIRE_LENGTH_DELIMITED) => {
                let WireValue::Bytes(req) = value else { continue };
                let Ok(w_req) = walk_proto(req, 0, req.len()) else { continue };
                // f8 = magic_op（玩家请求的共鸣动作；与 f12 同键时 ack 优先）。
                for f8 in w_req.fields.iter().zip(w_req.values.iter()).filter_map(|(f, v)| {
                    match (f.0, f.1, v) {
                        (8, WIRE_LENGTH_DELIMITED, WireValue::Bytes(b)) => Some(b),
                        _ => None,
                    }
                }) {
                    if let Some(op) = crate::resonance::parse_magic_op(f8, "req") {
                        crate::resonance::push_unique_op(&mut out.magic_ops, op);
                    }
                }
                for (f2, v2) in w_req.fields.iter().zip(w_req.values.iter()) {
                    if f2.0 != 2 || f2.1 != WIRE_LENGTH_DELIMITED {
                        continue;
                    }
                    let WireValue::Bytes(skill_block) = v2 else { continue };
                    let Ok(w_skill) = walk_proto(skill_block, 0, skill_block.len()) else { continue };
                    for (f3, v3) in w_skill.fields.iter().zip(w_skill.values.iter()) {
                        if f3.0 == 1 && f3.1 == WIRE_VARINT {
                            if let WireValue::Varint(x) = v3 {
                                if let Ok(raw) = u64::try_from(*x) {
                                    if raw > 0 {
                                        out.skill_id = Some(if raw >= 100_000 { raw / 100 } else { raw });
                                    }
                                }
                            }
                        }
                    }
                }
            }
            // f12 = BattleRoleMagicOpInfo（共鸣动作结果；「力竭链暂不解」的欠账 2026-11-10 已解）
            (12, WIRE_LENGTH_DELIMITED) => {
                let WireValue::Bytes(blk) = value else { continue };
                if let Some(op) = crate::resonance::parse_magic_op(blk, "ack") {
                    crate::resonance::push_unique_op(&mut out.magic_ops, op);
                }
            }
            // f30 = round。
            (30, WIRE_VARINT) => {
                if let WireValue::Varint(n) = value {
                    out.round = as_i64(*n);
                }
            }
            _ => {}
        }
    }
    out
}

/// 回推观测 → 消费端 JSON。
pub fn battle_result_json(result: &BattleResult) -> String {
    serde_json::json!({
        // 共鸣动作（独立操作；空数组 = 本帧无共鸣）
        "magicOps": result.magic_ops.iter().map(|o| serde_json::json!({
            "state": o.state,
            "petId": o.pet_id,
            "skillId": o.skill_id,
            "upPetId": o.up_pet_id,
            "retInfo": o.ret_info,
            "source": o.source,
        })).collect::<Vec<_>>(),
        "retCode": result.ret_code,
        "stateRetCode": result.state_ret_code,
        "roles": result.roles.iter().map(|r| serde_json::json!({
            "roleUin": r.role_uin,
            "energyChange": r.energy_change,
            "energyResult": r.energy_result,
            "hpChange": r.hp_change,
            "hpResult": r.hp_result,
        })).collect::<Vec<_>>(),
        "pets": result.pets.iter().map(|p| serde_json::json!({
            "petId": p.pet_id,
            "hpChange": p.hp_change,
            "hpResult": p.hp_result,
            "originalDamage": p.original_damage,
            "damageChange": p.damage_change,
            "damageResult": p.damage_result,
            "energyChange": p.energy_change,
            "energyResult": p.energy_result,
        })).collect::<Vec<_>>(),
        "skillId": result.skill_id,
        "round": result.round,
    })
    .to_string()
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
    fn pushback_rsp_full_official_structure() {
        // 官方 schema 全路径：f1{f1} + f9 + f10{f1{role}, f2{pet}} + f11{f2{f1}} + f30。
        let ret_info = varint(1, 0);
        let role = [
            varint(1, 123_456),
            varint(2, 1),
            varint(3, 10),
            varint(9, 543),
        ]
        .concat();
        // hp_change = -7（proto int32 负值 ⇒ 64 位补码 varint）。
        let pet = [
            varint(1, 3),
            varint(2, (-7i64) as u64),
            varint(3, 294),
            varint(11, 80),
            varint(25, 1),
            varint(26, 7),
        ]
        .concat();
        let sync = [bytes(1, &role), bytes(2, &pet)].concat();
        let skill_block = varint(1, 705_021_000);
        let req = bytes(2, &skill_block);
        let frame = [
            bytes(1, &ret_info),
            varint(9, 2),
            bytes(10, &sync),
            bytes(11, &req),
            varint(30, 3),
        ]
        .concat();

        let r = extract_battle_result(&frame, Some(RESULT_MSG_TYPE));
        assert!(r.applicable);
        assert_eq!(r.ret_code, Some(0));
        assert_eq!(r.state_ret_code, Some(2));
        assert_eq!(r.round, Some(3));
        assert_eq!(r.skill_id, Some(7_050_210));
        assert_eq!(r.roles.len(), 1);
        assert_eq!(r.roles[0].role_uin, Some(123_456));
        assert_eq!(r.roles[0].energy_result, Some(10));
        assert_eq!(r.roles[0].hp_result, Some(543));
        assert_eq!(r.pets.len(), 1);
        assert_eq!(r.pets[0].pet_id, Some(3));
        assert_eq!(r.pets[0].hp_change, Some(-7), "int32 负值应按补码收敛");
        assert_eq!(r.pets[0].hp_result, Some(294));
        assert_eq!(r.pets[0].original_damage, Some(80));
        assert_eq!(r.pets[0].energy_result, Some(7));
        assert_eq!(r.first_pet_hp(), Some(294));
        assert_eq!(r.first_pet_energy(), Some(7));
    }

    #[test]
    fn legacy_dead_reads_yield_none_pet_path_still_works() {
        // 旧死读法形态（DBT-PROTO-013 六帧 walkthrough 实测结构）：顶层 f1 是子消息、
        // f10.f1 是子消息——按 varint 读的旧实现恒 None。修复后：
        // ① f1 子消息内 f1 可解；② f10.f1 进 roles；③ f10.f2 路径（原本就正确）不受影响。
        let frame = [
            varint(1, 0), // 顶层 f1 varint（非官方形态）⇒ ret_code 仍 None（wire 不匹配，不猜）
            bytes(10, &[
                varint(1, 999), // f10.f1 varint（非子消息）⇒ 不构成 role 条目
                bytes(2, &[varint(3, 294), varint(26, 7)].concat()),
            ]
            .concat()),
        ]
        .concat();
        let r = extract_battle_result(&frame, Some(RESULT_MSG_TYPE));
        assert!(r.applicable);
        assert_eq!(r.ret_code, None, "顶层 f1 varint ≠ RetInfo 子消息 ⇒ 不采信");
        assert!(r.roles.is_empty(), "f10.f1 varint ≠ BattleRoleSyncInfo ⇒ 跳过");
        assert_eq!(r.pets.len(), 1);
        assert_eq!(r.pets[0].hp_result, Some(294));
        assert_eq!(r.pets[0].energy_result, Some(7));
    }

    #[test]
    fn repeated_pet_sync_entries_preserved() {
        // f2 repeated：多目标动作 ⇒ 多条精灵同步，按出现序保留。
        let pet_a = [varint(1, 1), varint(3, 359)].concat();
        let pet_b = [varint(1, 2), varint(3, 543)].concat();
        let sync = [bytes(2, &pet_a), bytes(2, &pet_b)].concat();
        let frame = [bytes(10, &sync)].concat();
        let r = extract_battle_result(&frame, Some(RESULT_MSG_TYPE));
        assert_eq!(r.pets.len(), 2);
        assert_eq!(r.pets[0].hp_result, Some(359));
        assert_eq!(r.pets[1].hp_result, Some(543));
    }

    #[test]
    fn wrong_type_not_applicable() {
        let r = extract_battle_result(&[0x08, 0x01], Some(0x130b));
        assert!(!r.applicable);
    }
}
