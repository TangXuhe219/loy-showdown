//! `0x130b`（技能选择/c2s）+ `0x1322`（技能宣告/s2c）→ 回合动作抽取
//! （V35 依第三方参考项目的字段路径知识实现；R-3：仅借鉴协议字段路径这一客观事实，
//! 代码为本仓独立编写，第三方文件未入库、未复制）。
//!
//! ---------------------------------------------------------------------------
//! 字段路径（参考 `Roco-Kingdom-Protocol-Parser/refimpl_proto_battle.py` 的认知来源）
//! ---------------------------------------------------------------------------
//!
//! ```text
//! 0x1322 帧体（官方 schema：.Next.ZoneBattleCmdSyncNotify，2026-11-14 取证修正）
//! ├ f1 (varint)                    player_uin（★旧注释误作 command_flag：uin>99 恒被
//! │                                0..=99 过滤，命令表对 0x1322 从未命中）
//! └ f2 (bytes)                     BattleRoundFlowReq
//!   ├ f1 (varint)                  req_type（0=空指令同步；1=施放；2=换人；…）
//!   ├ f2 (bytes)                   cast_skill{ f1:skill_id×100, f2:caster_pet_id, f3:target_pet_id }
//!   ├ f3 (bytes)                   change_pet{ f1:player_id, f2:battle_pet_id(下场), f3:rest_pet_id(上场) }
//!   ├ f4 (bytes)                   use_item    ├ f5 (bytes) catch_pet   ├ f6 (bytes) idle
//!   └ f7 (bytes)                   skill_state ├ f8 (bytes) magic_op     └ f9 (bytes) evolution
//! ```
//!
//! **req_type=0 且无 f2..f9 动作体 = 空指令同步帧**（2026-11-14 取证：近 7 天 42%「未识别动作」
//! 全为此形——对手指令被服务器隐藏的「已出招」信号 + 本机确认回包，16B、每回合 ≈2~3 帧节律，
//! PVE 无）。此前落「未识别动作」是把「协议心跳」误标成「解码失败」。
//!
//! **特殊动作查表**（0x130b 参考口径，保留兼容）：
//! - `(command_flag=2, command_slot=9)` ⇒ **换人**；`(8, 7)` ⇒ 愿力强化；`(3, 8)` ⇒ 能量瓶。
//! 另有「载荷形态」兜底表：`(2,3)`=换人、`(8,8)`=愿力强化、`(3,4)`=能量瓶（7 天实测仅 (2,3) 命中）。
//!
//! ⚠ **侧别映射不采信参考项目的固定表**（其 `SIDE_NAMES={1:我方,401:敌方}` 与本仓四局实测
//! 矛盾——本仓实测**簇↔侧别每局随机**，经用户金标准逐条验证）。侧别一律由消费端用
//! `0x132c` 名单 + `0x3bc` 我方名单**动态判定**。
//!
//! 合规：✅ L1-001（纯逻辑层）、L1-016/L2-011（复用唯一走查）、L1-019（不猜 / 不静默）、
//! L2-008、L2-015（零 panic）。R-3：第三方资产零入库，本实现独立编写。

use crate::wire_walk::{walk_proto, WireValue, WIRE_VARINT};

/// `0x130b`（十进制 4875，c2s）——技能选择帧。
pub const ACTION_SELECT_MSG_TYPE: u16 = 0x130b;
/// `0x1322`（十进制 4898，s2c）——技能宣告帧。
pub const ACTION_DECLARE_MSG_TYPE: u16 = 0x1322;

/// 特殊动作查表（`command_flag, command_slot`）。
const SPECIAL_ACTIONS: [(u64, u64, &str); 3] = [
    (2, 9, "换人"),
    (8, 7, "愿力强化"),
    (3, 8, "能量瓶"),
];
/// 特殊动作形态查表（`payload_kind, payload_branch`）。
const SPECIAL_SHAPES: [(u64, u64, &str); 3] = [
    (2, 3, "换人"),
    (8, 8, "愿力强化"),
    (3, 4, "能量瓶"),
];

/// 一条回合动作（0x130b / 0x1322）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BattleAction {
    /// 帧类型（0x130b / 0x1322）。
    pub msg_type: u16,
    /// `command_flag`（0x130b 参考口径：顶层 f1，0..=99 有效）。
    pub command_flag: Option<u64>,
    /// `command_slot`（顶层 f5，0..=20 有效）。
    pub command_slot: Option<u64>,
    /// 顶层 f1 原值（0x1322 官方 schema = `player_uin`）。
    pub player_uin: Option<u64>,
    /// `BattleRoundFlowReq.f1`：0=空指令同步、1=施放、2=换人、4=道具、5=捕捉、
    /// 6=空过、7=技能状态、8=共鸣、9=进化之力（官方 schema）。
    pub req_type: Option<u64>,
    /// 技能 id（`f2.f2.f1` ÷100 归一；None = 非技能动作/未解）。
    pub skill_id: Option<u64>,
    /// cast_skill.f2：施放者实体 id（2026-11-14 前被丢弃）。
    pub caster_pet_id: Option<u64>,
    /// cast_skill.f3：目标实体 id（2026-11-14 前被丢弃）。
    pub target_pet_id: Option<u64>,
    /// change_pet.f2：下场实体 id（battle_pet_id）。
    pub change_out_pet_id: Option<u64>,
    /// change_pet.f3：上场实体 id（rest_pet_id）。
    pub change_in_pet_id: Option<u64>,
    /// 特殊动作名（换人 / 共鸣 / 进化之力 / 使用道具 / 捕捉 / 空过 / 技能状态 / 愿力强化 / 能量瓶）。
    pub special: Option<String>,
    /// **空指令同步帧**：req_type=0（或无动作容器）且无 f2..f9 动作体。
    /// 对手指令未揭示的「已出招」信号 / 本机确认回包——不是可出招动作，也不是解码失败。
    pub sync_empty: bool,
    /// **帧不完整（截断）**：varint 声明长度 > 实际可用字节。
    ///
    /// 2026-11-12 局4 实测：本局 68 条 0x1322 有 49 条（72%）为 16 字节残帧——
    /// `f1=playerId、f2=槽位0`，随后「声明 14 字节只剩 4 字节」；`walk_proto` 容忍残尾
    /// 不报错 ⇒ 产出「什么字段都没有」的动作 ⇒ 收束驱动降级成聚能 ⇒ 引擎卡死 turn 6。
    /// 该标记把「静默降级」变成可观测事实（L1-019：降级必须显式留痕）。
    pub incomplete: bool,
    pub note: String,
}

impl BattleAction {
    /// 动作摘要（消费端 JSON 用）。
    pub fn describe(&self) -> String {
        if let Some(s) = &self.special {
            return s.clone();
        }
        match self.skill_id {
            // 2026-11-12 局4：残帧此前统一显示「未识别动作」，把「截断」和「真未知」混为一谈
            //（前者应重采/修重组，后者才需猜）。分开呈现，便于用户回报与日志归因。
            None if self.incomplete => "动作帧不完整（截断）".to_string(),
            Some(id) => format!("技能#{id}"),
            // 2026-11-14 取证：42%「未识别动作」实为 req_type=0 空指令同步帧（协议心跳），
            // 不是解码失败——再标「未识别」是把协议常态渲染成故障（L1-019 反向：不许吓人）。
            None if self.sync_empty => "指令同步".to_string(),
            None => "未识别动作".to_string(),
        }
    }
}

/// 检测帧是否被截断：沿 wire 走一遍，**声明长度超出剩余字节超过「尾随填充上限」**才算截断。
///
/// ★ 2026-11-14 局12 根修（原实现是纯误报机器）：真实帧布局 = `protobuf ‖ 尾随填充`，
/// 填充长度 = `(16 - proto%16)%16` ∈ 0..=15，内容是**随机字节**（不是 0，故不能靠剥零）。
/// 旧实现要求「走到最后一字节都合法」，而填充是随机字节 ⇒ 除「proto 恰好 16 整除数」
/// 的帧外**全部**误判「截断」（局12 实测：0x1322 14/14、0x1314 30/32、0x1306 1/1 全被
/// 误标；而 0x1324 因长度恰好整除才侥幸为 0）。误标不是小事：`incomplete=true` 会把
/// 完整帧当废帧丢给下游（技能/换人/归属全部落空）。
///
/// 现判据：走不通时看**失败字段起点距末尾多少字节**——≤15 ⇒ 是填充，判完整；
/// >15 ⇒ 真截断（差分超过填充上限，无法用对齐解释）。若带 `tsf4g\0` 尾标，先把尾标
/// 归到末尾再比。**已知限度**：丢掉 ≤15 字节的真截断与填充不可区分（同尺寸），
/// 这种情况只能靠上游长度字段发现——如实登记，不假装能判（L1-019）。
fn detect_truncated(payload: &[u8]) -> bool {
    /// 尾随填充上限：明文按 16 字节对齐（见 tgcp.rs / pipeline `plain_data_seg`）。
    const PAD_MAX: usize = 15;

    fn read_varint(b: &[u8], i: &mut usize) -> Option<u64> {
        let mut shift = 0u32;
        let mut val = 0u64;
        while *i < b.len() {
            let c = b[*i];
            *i += 1;
            val |= u64::from(c & 0x7F) << shift;
            if c & 0x80 == 0 {
                return Some(val);
            }
            shift += 7;
            if shift > 63 {
                return None;
            }
        }
        None
    }
    /// `None` = 全程合法；`Some(pos)` = 在 `pos` 处开始的字段走不通。
    fn walk_prefix(payload: &[u8], end: usize) -> Option<usize> {
        let buf = &payload[..end];
        let mut i = 0usize;
        while i < buf.len() {
            let start = i;
            let Some(key) = read_varint(buf, &mut i) else {
                return Some(start);
            };
            match key & 0x7 {
                0 => {
                    if read_varint(buf, &mut i).is_none() {
                        return Some(start);
                    }
                }
                1 => {
                    if i + 8 > buf.len() {
                        return Some(start);
                    }
                    i += 8;
                }
                2 => {
                    let Some(len) = read_varint(buf, &mut i) else {
                        return Some(start);
                    };
                    let len = len as usize;
                    if i + len > buf.len() {
                        return Some(start);
                    }
                    i += len;
                }
                5 => {
                    if i + 4 > buf.len() {
                        return Some(start);
                    }
                    i += 4;
                }
                // 未知 wire type：无法判定边界 ⇒ 该字段不可用。
                _ => return Some(start),
            }
        }
        None
    }
    let end = if payload.len() >= 6 && &payload[payload.len() - 6..payload.len() - 1] == b"tsf4g" {
        payload.len() - 6
    } else {
        payload.len()
    };
    match walk_prefix(payload, end) {
        None => false,
        Some(fail_start) => end.saturating_sub(fail_start) > PAD_MAX,
    }
}

/// 从 `0x130b` / `0x1322` 帧体抽取回合动作。
///
/// `msg_type` 非二者之一 ⇒ 返回 `None`（不适用是事实，不是失败）。
pub fn extract_battle_action(payload: &[u8], msg_type: Option<u16>) -> Option<BattleAction> {
    let mt = msg_type?;
    if mt != ACTION_SELECT_MSG_TYPE && mt != ACTION_DECLARE_MSG_TYPE {
        return None;
    }
    let walk = walk_proto(payload, 0, payload.len()).ok()?;
    let mut action = BattleAction {
        msg_type: mt,
        command_flag: None,
        command_slot: None,
        player_uin: None,
        req_type: None,
        skill_id: None,
        caster_pet_id: None,
        target_pet_id: None,
        change_out_pet_id: None,
        change_in_pet_id: None,
        special: None,
        sync_empty: false,
        // 局4：截断检测必须在**解析前**独立判定（walk_proto 容忍残尾，事后看不出来）。
        incomplete: detect_truncated(payload),
        note: String::new(),
    };
    // 顶层标量：f1=player_uin（0x1322）/ command_flag（0x130b 参考口径，0..=99）、
    // f5=command_slot（0..=20）。
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        let WireValue::Varint(n) = value else {
            continue;
        };
        let n = u64::try_from(*n).unwrap_or(0);
        match field.0 {
            1 if mt == ACTION_DECLARE_MSG_TYPE => action.player_uin = Some(n),
            1 if n <= 99 => action.command_flag = Some(n),
            5 if n <= 20 => action.command_slot = Some(n),
            _ => {}
        }
    }
    // 动作载荷容器 f2 = BattleRoundFlowReq（官方 schema，2026-11-14 取证收编）：
    // f1=req_type；f2=cast_skill、f3=change_pet、f4=use_item、f5=catch_pet、
    // f6=idle、f7=skill_state、f8=magic_op、f9=evolution。
    let mut body_seen = false;
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.0 != 2 || field.1 != crate::wire_walk::WIRE_LENGTH_DELIMITED {
            continue;
        }
        let WireValue::Bytes(container) = value else {
            continue;
        };
        let Ok(w_container) = walk_proto(container, 0, container.len()) else {
            continue;
        };
        for (f2, v2) in w_container.fields.iter().zip(w_container.values.iter()) {
            match (f2.0, f2.1) {
                (1, WIRE_VARINT) => {
                    if let WireValue::Varint(n) = v2 {
                        action.req_type = Some(u64::try_from(*n).unwrap_or(0));
                    }
                }
                // cast_skill{ f1:skill_id×100, f2:caster_pet_id, f3:target_pet_id }
                (2, crate::wire_walk::WIRE_LENGTH_DELIMITED) => {
                    body_seen = true;
                    let WireValue::Bytes(skill_block) = v2 else {
                        continue;
                    };
                    let Ok(w_skill) = walk_proto(skill_block, 0, skill_block.len()) else {
                        continue;
                    };
                    for (f3, v3) in w_skill.fields.iter().zip(w_skill.values.iter()) {
                        if f3.1 != WIRE_VARINT {
                            continue;
                        }
                        let WireValue::Varint(x) = v3 else {
                            continue;
                        };
                        let raw = u64::try_from(*x).unwrap_or(0);
                        match f3.0 {
                            1 if raw > 0 => {
                                action.skill_id =
                                    Some(if raw >= 100_000 { raw / 100 } else { raw });
                            }
                            2 => action.caster_pet_id = Some(raw),
                            3 => action.target_pet_id = Some(raw),
                            _ => {}
                        }
                    }
                }
                // change_pet{ f1:player_id, f2:battle_pet_id(下场), f3:rest_pet_id(上场) }
                (3, crate::wire_walk::WIRE_LENGTH_DELIMITED) => {
                    body_seen = true;
                    if action.special.is_none() {
                        action.special = Some("换人".to_string());
                    }
                    let WireValue::Bytes(cp) = v2 else {
                        continue;
                    };
                    let Ok(w_cp) = walk_proto(cp, 0, cp.len()) else {
                        continue;
                    };
                    for (f3, v3) in w_cp.fields.iter().zip(w_cp.values.iter()) {
                        let WireValue::Varint(x) = v3 else {
                            continue;
                        };
                        let raw = u64::try_from(*x).unwrap_or(0);
                        match f3.0 {
                            2 => action.change_out_pet_id = Some(raw),
                            3 => action.change_in_pet_id = Some(raw),
                            _ => {}
                        }
                    }
                }
                // f4..f9 其余动作分支（官方 schema 命名；此前整类落「未识别」）。
                (b @ 4..=9, crate::wire_walk::WIRE_LENGTH_DELIMITED) => {
                    body_seen = true;
                    if action.special.is_none() {
                        action.special = Some(
                            match b {
                                4 => "使用道具",
                                5 => "捕捉",
                                6 => "空过",
                                7 => "技能状态",
                                8 => "共鸣",
                                9 => "进化之力",
                                _ => unreachable!(),
                            }
                            .to_string(),
                        );
                    }
                }
                _ => {}
            }
        }
    }
    // 空指令同步帧：req_type=0（或无动作容器）且无任何动作体。
    action.sync_empty = !body_seen && action.req_type.unwrap_or(0) == 0;
    if action.sync_empty {
        action.note = "req_type=0 且无动作体：指令同步帧（对手指令未揭示/本机确认回包），非可出招动作".to_string();
    }
    // 特殊动作查表兜底（0x130b 命令表优先，其次 0x1322 形态表——schema 分支已先占位）。
    if let (Some(flag), Some(slot)) = (action.command_flag, action.command_slot) {
        action.special = SPECIAL_ACTIONS
            .iter()
            .find(|(f, s, _)| *f == flag && *s == slot)
            .map(|(_, _, name)| (*name).to_string());
    }
    if action.special.is_none() {
        // 形态表：payload_kind = f2 容器内的 f1、branch = f2/f4/f8 中首个存在的子块号。
        for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
            if field.0 != 2 || field.1 != crate::wire_walk::WIRE_LENGTH_DELIMITED {
                continue;
            }
            let WireValue::Bytes(container) = value else {
                continue;
            };
            let Ok(w_container) = walk_proto(container, 0, container.len()) else {
                continue;
            };
            // 显式循环（zip+find 的闭包类型在 && 嵌套下不可读，直写更清晰）。
            let mut kind: Option<u64> = None;
            let mut branch: Option<u32> = None;
            for (f, v) in w_container.fields.iter().zip(w_container.values.iter()) {
                if f.0 == 1 && f.1 == WIRE_VARINT {
                    if let WireValue::Varint(n) = v {
                        kind = Some(u64::try_from(*n).unwrap_or(0));
                    }
                }
                if branch.is_none()
                    && [8u32, 4, 3].contains(&f.0)
                    && f.1 == crate::wire_walk::WIRE_LENGTH_DELIMITED
                {
                    branch = Some(f.0);
                }
            }
            if let (Some(k), Some(b)) = (kind, branch) {
                action.special = SPECIAL_SHAPES
                    .iter()
                    .find(|(fk, fb, _)| *fk == k && *fb == u64::from(b))
                    .map(|(_, _, name)| (*name).to_string());
            }
        }
    }
    Some(action)
}

/// 动作 → 消费端 JSON。
pub fn battle_action_json(action: &BattleAction) -> String {
    serde_json::json!({
        "msgType": format!("0x{:04x}", action.msg_type),
        "commandFlag": action.command_flag,
        "commandSlot": action.command_slot,
        "playerUin": action.player_uin,
        "reqType": action.req_type,
        "skillId": action.skill_id,
        "casterPetId": action.caster_pet_id,
        "targetPetId": action.target_pet_id,
        "changeOutPetId": action.change_out_pet_id,
        "changeInPetId": action.change_in_pet_id,
        "special": action.special,
        "syncEmpty": action.sync_empty,
        "incomplete": action.incomplete,
        "describe": action.describe(),
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire_walk::WIRE_LENGTH_DELIMITED;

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
    fn skill_select_extracts_skill_id() {
        // f1=flag(0)、f5=slot(3)、f2{ f2{ f1=708012000(=跺地×100) } }
        let skill_block = varint(1, 708_012_000);
        let container = bytes(2, &skill_block);
        let frame = [varint(1, 0), varint(5, 3), bytes(2, &container)].concat();
        let a = extract_battle_action(&frame, Some(ACTION_SELECT_MSG_TYPE)).expect("action");
        assert_eq!(a.skill_id, Some(7_080_120));
        assert!(a.special.is_none());
    }

    #[test]
    fn switch_action_recognized_by_command_table() {
        // command_flag=2, command_slot=9 ⇒ 换人
        let frame = [varint(1, 2), varint(5, 9)].concat();
        let a = extract_battle_action(&frame, Some(ACTION_SELECT_MSG_TYPE)).expect("action");
        assert_eq!(a.special.as_deref(), Some("换人"));
    }

    #[test]
    fn wrong_type_not_applicable() {
        assert!(extract_battle_action(&[0x08, 0x01], Some(0x131a)).is_none());
    }

    /// **局4 那条「残帧」样本的重新判定**（2026-11-14 局12 取证推翻）。
    ///
    /// 原判：`0x12 0x0e` 声明 14 字节只剩 4 ⇒ 截断。局12 用 348 帧同类样本证明：
    /// 每帧尾部都有 `(16 - proto%16)%16` 字节**随机填充**，这些随机字节偶尔恰好能解成
    /// 一个「声明长度过大」的 tag —— 该样本正是此形态（差分 4 ≤ 填充上限 15）。
    /// 因此不再标 `incomplete`；真截断（差分 >15）由 `real_truncation_beyond_padding_is_flagged` 锁。
    #[test]
    fn short_tail_deficit_is_indistinguishable_from_padding() {
        let raw = [
            0x08, 0x92, 0xe0, 0xc6, 0xb0, 0x03, // f1 = 907128850 (playerId)
            0x12, 0x02, 0x08, 0x00, // f2 = {f1:0} 技能槽 0
            0x12, 0x0e, 0x04, 0x56, 0x00, 0xa8, // 4 字节随机尾（差分 4 ≤ 15）
        ];
        let a = extract_battle_action(&raw, Some(ACTION_DECLARE_MSG_TYPE)).expect("action");
        assert!(!a.incomplete, "差分在填充上限内不得判截断（与填充不可区分）");
    }

    /// 对照：完整帧（换人）不得被误标截断。
    #[test]
    fn complete_frame_is_not_flagged() {
        let raw = [
            0x08, 0x92, 0xe0, 0xc6, 0xb0, 0x03,
            0x12, 0x10, 0x08, 0x02,
            0x1a, 0x0c, 0x08, 0x92, 0xe0, 0xc6, 0xb0, 0x03, 0x10, 0x91, 0x03, 0x18, 0x94, 0x03,
        ];
        let a = extract_battle_action(&raw, Some(ACTION_DECLARE_MSG_TYPE)).expect("action");
        assert!(!a.incomplete, "完整帧不得误标截断");
    }

    /// ★局12 回归锚：**真实帧布局 = protobuf + 尾随填充（随机字节，长度 0..=15）**。
    ///
    /// 取证（ledger_1794593568738_3724_1）：0x1322 有效前缀 22B + 10B 随机尾；
    /// 0x1314 有效前缀 4B + 12B / 14B + 2B。原实现要求走到最后一字节 ⇒ 全部误标截断。
    #[test]
    fn random_tail_padding_is_not_truncation() {
        // 真实 0x1322 前 22 字节（f1=entity varint，f2 容器内 2 个子块）。
        let proto: [u8; 22] = [
            0x08, 0x92, 0xe0, 0xc6, 0xb0, 0x03, 0x12, 0x0e, 0x08, 0x02, 0x1a, 0x0a, 0x08, 0x92,
            0xe0, 0xc6, 0xb0, 0x03, 0x10, 0x02, 0x18, 0x01,
        ];
        for pad in [0usize, 1, 2, 10, 15] {
            let mut framed = proto.to_vec();
            // 随机填充（真实样本是随机字节，不是 0）。
            framed.extend((0..pad).map(|i| 0x9e_u8.wrapping_add((i as u8) * 0x11)));
            let a = extract_battle_action(&framed, Some(ACTION_DECLARE_MSG_TYPE)).expect("action");
            assert!(!a.incomplete, "随机尾随填充 {pad} 字节不得判截断");
            let mut with_tail = framed.clone();
            with_tail.extend_from_slice(b"tsf4g\x00");
            let b = extract_battle_action(&with_tail, Some(ACTION_DECLARE_MSG_TYPE)).expect("action");
            assert!(!b.incomplete, "tsf4g 尾标不得判截断（pad={pad}）");
        }
    }

    /// 对照：差分**超过**填充上限（>15B）才判真截断。
    #[test]
    fn real_truncation_beyond_padding_is_flagged() {
        // f2 声明 200 字节但只给 22+20 —— 差分 178 > 15 ⇒ 真截断。
        let raw = [
            0x08, 0x92, 0xe0, 0xc6, 0xb0, 0x03, // f1 entity
            0x12, 0xc8, 0x01, // f2 len=200
            0x08, 0x02, 0x1a, 0x0a, 0x08, 0x92, 0xe0, 0xc6, 0xb0, 0x03, 0x10, 0x02, 0x18, 0x01,
        ];
        let a = extract_battle_action(&raw, Some(ACTION_DECLARE_MSG_TYPE)).expect("action");
        assert!(a.incomplete, "差分远超填充上限必须判截断");
    }

    /// ★2026-11-14 取证样本（真实 16B 空指令同步帧）：`08 c1 c0 07 12 02 08 00` + 6B 随机填充。
    /// 近 7 天 42%「未识别动作」全为此形（对手指令未揭示 / 本机确认回包）——
    /// 必须分类为「指令同步」，不得再落「未识别动作」吓人。
    #[test]
    fn empty_sync_frame_classified_not_unknown() {
        let raw = [
            0x08, 0xc1, 0xc0, 0x07, // f1 = player_uin 122945
            0x12, 0x02, 0x08, 0x00, // f2 = {req_type:0}，无动作体
            0x7e, 0x21, 0x93, 0x55, 0xaa, 0x01, // 6B 随机填充
        ];
        let a = extract_battle_action(&raw, Some(ACTION_DECLARE_MSG_TYPE)).expect("action");
        assert!(a.sync_empty, "req_type=0 且无动作体应判空指令同步");
        assert_eq!(a.describe(), "指令同步");
        assert!(!a.incomplete, "空同步帧不得误标截断");
        assert_eq!(a.player_uin, Some(122_945));
    }

    /// ★2026-11-14 取证样本（真实技能宣告帧）：cast_skill{709029000→技能#7090290, caster:401}。
    /// caster/target 此前被丢弃（修复后应可取）。技能值以字节解算为准（取证报告手算 7020420 有误）。
    #[test]
    fn skill_frame_extracts_caster_and_uin() {
        let raw = [
            0x08, 0xb7, 0xc6, 0xbd, 0xa0, 0x02, // f1 = player_uin 604988215
            0x12, 0x0d, // f2 len=13
            0x08, 0x01, // req_type=1（施放）
            0x12, 0x09, // cast_skill len=9
            0x08, 0x88, 0xd9, 0x8b, 0xd2, 0x02, // skill_id 709029000 → /100
            0x10, 0x91, 0x03, // caster_pet_id 401
        ];
        let a = extract_battle_action(&raw, Some(ACTION_DECLARE_MSG_TYPE)).expect("action");
        assert_eq!(a.skill_id, Some(7_090_290));
        assert_eq!(a.caster_pet_id, Some(401));
        assert_eq!(a.target_pet_id, None);
        assert_eq!(a.req_type, Some(1));
        assert_eq!(a.player_uin, Some(604_988_215));
        assert!(!a.sync_empty);
        assert_eq!(a.describe(), "技能#7090290");
    }

    /// ★2026-11-14 取证样本（真实换人帧）：change_pet{uin, battle:401(下场), rest:404(上场)}。
    #[test]
    fn switch_frame_extracts_change_pets() {
        let raw = [
            0x08, 0x92, 0xe0, 0xc6, 0xb0, 0x03, // f1 = player_uin 907128850
            0x12, 0x10, // f2 len=16
            0x08, 0x02, // req_type=2（换人）
            0x1a, 0x0c, // change_pet len=12
            0x08, 0x92, 0xe0, 0xc6, 0xb0, 0x03, // f1 = player_id
            0x10, 0x91, 0x03, // battle_pet_id 401（下场）
            0x18, 0x94, 0x03, // rest_pet_id 404（上场）
        ];
        let a = extract_battle_action(&raw, Some(ACTION_DECLARE_MSG_TYPE)).expect("action");
        assert_eq!(a.special.as_deref(), Some("换人"));
        assert_eq!(a.req_type, Some(2));
        assert_eq!(a.change_out_pet_id, Some(401));
        assert_eq!(a.change_in_pet_id, Some(404));
        assert_eq!(a.describe(), "换人");
    }

    /// schema 分支 f8=magic_op（共鸣）：此前整类落「未识别动作」。
    #[test]
    fn magic_op_branch_labeled() {
        let body = [varint(1, 8), bytes(8, &varint(1, 1))].concat();
        let frame = [varint(1, 122_945), bytes(2, &body)].concat();
        let a = extract_battle_action(&frame, Some(ACTION_DECLARE_MSG_TYPE)).expect("action");
        assert_eq!(a.special.as_deref(), Some("共鸣"));
        assert_eq!(a.req_type, Some(8));
        assert!(!a.sync_empty);
    }
}
