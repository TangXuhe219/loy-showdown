//! 共鸣魔法**动作**真值（`0x130c ZoneBattleCmdPushbackRsp` 的 `magic_op` / `magic_op_info`）。
//!
//! ## 为什么单列一个模块
//!
//! 共鸣魔法在本项目里有三种「出现形态」，语义完全不同，混在一起就会互相污染：
//!
//! | 形态 | 协议来源 | 语义 | 能否上屏 |
//! |---|---|---|---|
//! | **携带** | `0x132c f35 resonance_magic{magicId, skillId}` | 本局带的是哪种共鸣魔法（队伍级事实） | ✅ 唯一权威（F-77） |
//! | **使用（动作）** | **`0x130c` `magic_op`/`magic_op_info`** | 这一回合真的用了共鸣（含目标/上阵对象） | ✅ 本模块（独立操作） |
//! | 回放观测 | `0x131a f44.f8` magic_usage | 曾投递过**假 magicId**（F-77 实锤：280001/100003） | ❌ 永不渲染，只留证伪日志 |
//!
//! 用户 2026-11-10 口径：**「共鸣的动作作为独立的一个操作其实是很有价值的」**——
//! 它不是某个技能的附带效果，而是一次独立操作 ⇒ 动作流里必须独立成行。
//!
//! ## 字段锚（官方 schema `BattleRoleMagicOpInfo`，2026-11-10 定案）
//!
//! ```text
//! BattleRoleMagicOpInfo
//!   f1 state              （操作状态枚举原值：实测 1/2，语义未取证 ⇒ 透传）
//!   f2 pet_id             （发起共鸣的精灵簇）
//!   f3 player_skill_id    （**共鸣技能 id**，实测 7010070 / 愿力变体 7700017）
//!   f4 skill_id           （另一 id 空间；实测常空）
//!   f5 up_pet_id          （上阵/援护对象簇；0 = 无）
//!   f7 ret_info           （回执码）
//! ```
//!
//! 容器路径：
//! - `0x130c f12` = `magic_op_info`（`BattleRoleMagicOpInfo`，**动作结果**）
//! - `0x130c f11` = `req`（`BattleRoundFlowReq`）→ `f8 magic_op`（`BattleRoleMagicOpReq`，**玩家请求**）
//!
//! 纪律：`state` / `ret_info` 原样透传不解释（L1-019）；两路都出时按 (pet, skill) 去重。

use crate::lineup::children;
use crate::wire_walk::{walk_proto, WireValue};
use crate::WIRE_LENGTH_DELIMITED;
use crate::WIRE_VARINT;

/// `0x130c ZoneBattleCmdPushbackRsp`（命令回执；共鸣动作结果走此帧）。
pub const PUSHBACK_MSG_TYPE: u16 = 0x130C;
/// 顶层 `f12` = `magic_op_info`（`BattleRoleMagicOpInfo`）。
const PUSHBACK_FIELD_MAGIC_OP_INFO: u32 = 12;
/// 顶层 `f11` = `req`（`BattleRoundFlowReq`）。
const PUSHBACK_FIELD_REQ: u32 = 11;
/// `BattleRoundFlowReq.f8` = `magic_op`（`BattleRoleMagicOpReq`）。
const REQ_FIELD_MAGIC_OP: u32 = 8;

/// 一次共鸣魔法**动作**（协议事实；不是「携带」也不是「回放观测」）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResonanceOp {
    /// `f1 state`（操作状态枚举原值；未取证不解释）。
    pub state: Option<u64>,
    /// `f2 pet_id`：发起共鸣的精灵簇。
    pub pet_id: Option<u64>,
    /// `f3 player_skill_id`：**共鸣技能 id**（实测 7010070 / 愿力变体 7700017）。
    pub skill_id: Option<u64>,
    /// `f5 up_pet_id`：上阵/援护对象簇（0/缺失 = 无）。
    pub up_pet_id: Option<u64>,
    /// `f7 ret_info`：回执码（动作是否被接受；未取证不解释）。
    pub ret_info: Option<u64>,
    /// 来源：`ack`（`magic_op_info`）或 `req`（玩家请求 `magic_op`）。
    pub source: &'static str,
}

/// `0x130c` → 共鸣动作列表（按 `(pet_id, skill_id)` 去重；`req` 与 `ack` 同键只留一条，
/// `ack` 优先——它带 `state`/`ret_info`）。
pub fn extract_resonance_ops(payload: &[u8], msg_type: Option<u16>) -> Vec<ResonanceOp> {
    if msg_type != Some(PUSHBACK_MSG_TYPE) {
        return Vec::new();
    }
    let mut out: Vec<ResonanceOp> = Vec::new();
    // ① 动作结果：f12 magic_op_info
    for blk in children(payload, PUSHBACK_FIELD_MAGIC_OP_INFO) {
        if let Some(op) = parse_magic_op(&blk, "ack") {
            push_unique_op(&mut out, op);
        }
    }
    // ② 玩家请求：f11 req → f8 magic_op
    for req in children(payload, PUSHBACK_FIELD_REQ) {
        for blk in children(&req, REQ_FIELD_MAGIC_OP) {
            if let Some(op) = parse_magic_op(&blk, "req") {
                push_unique_op(&mut out, op);
            }
        }
    }
    out
}

/// 同 `(pet, skill)` 只留一条，`ack` 覆盖 `req`。
pub(crate) fn push_unique_op(out: &mut Vec<ResonanceOp>, op: ResonanceOp) {
    if let Some(existing) = out
        .iter_mut()
        .find(|e| e.pet_id == op.pet_id && e.skill_id == op.skill_id)
    {
        if op.source == "ack" {
            *existing = op;
        }
        return;
    }
    out.push(op);
}

/// 解析 `BattleRoleMagicOpInfo` / `BattleRoleMagicOpReq`（结构同形，字段号见模块头）。
pub(crate) fn parse_magic_op(block: &[u8], source: &'static str) -> Option<ResonanceOp> {
    let w = walk_proto(block, 0, block.len()).ok()?;
    let mut state: Option<u64> = None;
    let mut pet_id: Option<u64> = None;
    let mut skill_id: Option<u64> = None;
    let mut up_pet_id: Option<u64> = None;
    let mut ret_info: Option<u64> = None;
    for (field, value) in w.fields.iter().zip(w.values.iter()) {
        if field.1 != WIRE_VARINT {
            continue;
        }
        let WireValue::Varint(x) = value else { continue };
        let v = u64::try_from(*x).unwrap_or(0);
        match field.0 {
            1 if state.is_none() => state = Some(v),
            2 if pet_id.is_none() => pet_id = Some(v),
            3 if skill_id.is_none() => skill_id = Some(v),
            5 if up_pet_id.is_none() => up_pet_id = Some(v),
            7 if ret_info.is_none() => ret_info = Some(v),
            _ => {}
        }
    }
    // 无 pet 也无 skill ⇒ 不是共鸣动作（回执空壳），不产出。
    if pet_id.is_none() && skill_id.is_none() {
        return None;
    }
    Some(ResonanceOp {
        state,
        pet_id,
        skill_id,
        up_pet_id: up_pet_id.filter(|v| *v != 0),
        ret_info,
        source,
    })
}

/// JSON 契约（跨端同形；`null` = 帧内无该字段，不猜）。
pub fn resonance_ops_json(ops: &[ResonanceOp]) -> String {
    let rows: Vec<serde_json::Value> = ops
        .iter()
        .map(|o| {
            serde_json::json!({
                "state": o.state,
                "petId": o.pet_id,
                "skillId": o.skill_id,
                "upPetId": o.up_pet_id,
                "retInfo": o.ret_info,
                "source": o.source,
            })
        })
        .collect();
    serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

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

    fn fvarint(no: u32, v: u64) -> Vec<u8> {
        let mut out = vint(u64::from(no) << 3);
        out.extend(vint(v));
        out
    }

    fn fbytes(no: u32, body: &[u8]) -> Vec<u8> {
        let mut out = vint((u64::from(no) << 3) | 2);
        out.extend(vint(body.len() as u64));
        out.extend_from_slice(body);
        out
    }

    /// 标准形态：`f12 magic_op_info{f1=1,f2=406,f3=7010070,f5=0,f7=0}`。
    #[test]
    fn parses_magic_op_info_as_resonance_action() {
        let info = [
            fvarint(1, 1),
            fvarint(2, 406),
            fvarint(3, 7_010_070),
            fvarint(5, 0),
            fvarint(7, 0),
        ]
        .concat();
        let payload = fbytes(12, &info);
        let ops = extract_resonance_ops(&payload, Some(PUSHBACK_MSG_TYPE));
        assert_eq!(ops.len(), 1);
        assert_eq!(ops[0].pet_id, Some(406));
        assert_eq!(ops[0].skill_id, Some(7_010_070));
        assert_eq!(ops[0].up_pet_id, None, "0 = 无上阵对象");
        assert_eq!(ops[0].source, "ack");
    }

    /// 请求形态（`f11 req → f8 magic_op`）与 ack 同键时 ack 优先。
    #[test]
    fn req_and_ack_dedup_ack_wins() {
        let req_op = [fvarint(2, 401), fvarint(3, 7_700_017)].concat();
        let req = fbytes(8, &req_op);
        let ack = [fvarint(1, 2), fvarint(2, 401), fvarint(3, 7_700_017)].concat();
        let mut payload = fbytes(11, &req);
        payload.extend(fbytes(12, &ack));
        let ops = extract_resonance_ops(&payload, Some(PUSHBACK_MSG_TYPE));
        assert_eq!(ops.len(), 1, "同 (pet,skill) 去重");
        assert_eq!(ops[0].source, "ack");
        assert_eq!(ops[0].state, Some(2));
        assert_eq!(ops[0].skill_id, Some(7_700_017));
    }

    /// 空壳（无 pet 无 skill）不产出；非 0x130c 不适用。
    #[test]
    fn empty_and_wrong_type_yield_nothing() {
        let empty = fbytes(12, &fvarint(1, 1));
        assert!(extract_resonance_ops(&empty, Some(PUSHBACK_MSG_TYPE)).is_empty());
        assert!(extract_resonance_ops(&empty, Some(0x1324)).is_empty());
    }
}
