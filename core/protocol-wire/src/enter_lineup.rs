//! `0x1316 ZoneBattleEnterNotify` → **开局权威阵容**（每只：实例锚 / 形态 conf / 图鉴 conf / 游戏真名）。
//!
//! ---------------------------------------------------------------------------
//! 为什么需要（2026-11-14 局12 取证）
//! ---------------------------------------------------------------------------
//! 长期把 `0x132c` 当名单真相源，但局12 整局**没有 0x132c 帧**（协议本版本用 0x1316 进战斗通知
//! 承载阵容）⇒ 名单链恒空：敌方全 `?`、我方名要靠 conf 反查（把协议明明给了的「双光马」
//! 显示成图鉴名「白金独角兽」）、随机位形态无来源、使用率面按 conf 查表也拿不到键。
//!
//! 旧 `lineup.rs` 只抽 `f6.<side>.<pets>.2.2.3` 的名字，并把旁边的 `.2` 记为「语义未解」；
//! 官方 schema（`battle_protocol_schema.json`，同仓 temp_references）给出定论：
//!
//! ```text
//! 0x1316 = .Next.ZoneBattleEnterNotify
//!   f6  init_info = .Next.BattleInitInfo
//!     f5  player_team = .Next.BattleRoleInfo      (f6 = enemy_team，同构)
//!       f2  pets[] = .Next.BattlePetInfo
//!         f1  battle_inside_pet_info = .Next.BattleInsidePetInfo
//!           f1  pet_id          （战斗宠 id = 1..6 / 401..406 空间；**不是**引擎 entity）
//!                               （旧注释「= 引擎 entity」已由 ADR-453 D3 实测纠正：
//!                                本局 pet_id=401 vs entity=2181046775）
//!           f2  pos             （出战位；UINT64_MAX/负 = 未上场）
//!           f21 conf_id         （形态级 conf，含随机位实形态）
//!           f22 base_conf_id    （图鉴页级 conf = pets.json game_base_conf_id）
//!           f23 name            （**游戏真名**，UTF-8；昵称/形态名随局面走）
//!           f70 is_entered      （是否已入场）
//! ```
//!
//! 与 `battle_creatures.rs` 的分工：creatures 走 `f1/f2/f15` 的 **creature 块**（0x131a/0x1316 镜像块，
//! 用于形态级身份 join）；本模块走 `BattleInsidePetInfo`（**队伍槽位事实**：谁在第几槽、叫什么、
//! 哪只没上场），二者互补不重叠。
//!
//! ---------------------------------------------------------------------------
//! 纪律
//! ---------------------------------------------------------------------------
//! - **只认 schema 字段号，不猜语义**：`pos` 只按 `>=0 && <=63` 采信，越界（含 u64::MAX）记
//!   `None`；`name` 非严格 UTF-8 即丢；`conf_id/base_conf_id` 为 0 记 `None`（不补 0 当 id）。
//! - **不补齐**：缺席的宠整条丢弃并计数，绝不产半条身份（L1-019）。
//! - 纯逻辑层：零平台依赖、零 unwrap（L2-015）。
//!
//! 合规：✅ L1-001 / L1-012（纯逻辑，FFI/WASM 同形 JSON）、L1-016（单一抽取实现）、L1-019、L2-015

use crate::wire_walk::{walk_proto, WireValue, WIRE_LENGTH_DELIMITED, WIRE_VARINT};

/// 对局进入通知（`ZoneBattleEnterNotify`）。
pub const ENTER_MSG_TYPE: u16 = 0x1316;

/// 一槽（一只）开局事实。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct EnterPet {
    /// `BattleInsidePetInfo.f1`：战斗宠 id（1..6 / 401..406；与 cluster 同空间，
    /// **不是**引擎 entity）。ADR-453 D3 实测：本局 pet_id=401 vs entity=2181046775。
    pub pet_id: Option<u64>,
    /// `f2 pos`：出战位（0..=63 采信；`UINT64_MAX`/越界 = 未上场）。
    pub pos: Option<u32>,
    /// `f21 conf_id`：形态级 conf（随机位实形态在此）。
    pub conf_id: Option<u64>,
    /// `f22 base_conf_id`：图鉴页级 conf（`pets.json game_base_conf_id` 同空间）。
    pub base_conf_id: Option<u64>,
    /// `f23 name`：游戏真名（协议自带，禁止再用图鉴名反查替代）。
    pub name: String,
    /// `f70 is_entered`：是否已入场。
    pub entered: Option<bool>,
}

/// 双侧开局阵容（数组序 = 队伍槽序，与游戏队伍面板一致）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnterLineup {
    /// `msg_type` 命中（false = 本帧不适用，不是失败）。
    pub applicable: bool,
    pub my: Vec<EnterPet>,
    pub enemy: Vec<EnterPet>,
}

impl EnterLineup {
    pub fn to_json(&self) -> String {
        fn side(pets: &[EnterPet]) -> String {
            let rows: Vec<String> = pets
                .iter()
                .map(|p| {
                    let opt = |v: Option<u64>| {
                        v.map(|x| format!("{x}")).unwrap_or_else(|| "null".to_string())
                    };
                    format!(
                        "{{\"petId\":{},\"pos\":{},\"confId\":{},\"baseConfId\":{},\"name\":{},\"entered\":{}}}",
                        opt(p.pet_id),
                        p.pos
                            .map(|x| format!("{x}"))
                            .unwrap_or_else(|| "null".to_string()),
                        opt(p.conf_id),
                        opt(p.base_conf_id),
                        json_str(&p.name),
                        p.entered
                            .map(|b| b.to_string())
                            .unwrap_or_else(|| "null".to_string()),
                    )
                })
                .collect();
            format!("[{}]", rows.join(","))
        }
        format!(
            "{{\"applicable\":{},\"my\":{},\"enemy\":{}}}",
            self.applicable,
            side(&self.my),
            side(&self.enemy)
        )
    }
}

fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn bytes_of(v: &WireValue) -> Option<&[u8]> {
    match v {
        WireValue::Bytes(b) => Some(b),
        _ => None,
    }
}

fn varint_of(v: &WireValue) -> Option<u64> {
    match v {
        WireValue::Varint(n) => u64::try_from(*n).ok(),
        _ => None,
    }
}

/// 解析一只 `BattlePetInfo`（取其 `f1 battle_inside_pet_info`）。
fn parse_pet(pet_block: &[u8]) -> Option<EnterPet> {
    let outer = walk_proto(pet_block, 0, pet_block.len()).ok()?;
    let mut inside: Option<&[u8]> = None;
    for (f, v) in outer.fields.iter().zip(outer.values.iter()) {
        if f.0 == 1 && f.1 == WIRE_LENGTH_DELIMITED {
            inside = bytes_of(v);
            break;
        }
    }
    let inside = inside?;
    let w = walk_proto(inside, 0, inside.len()).ok()?;
    let mut pet = EnterPet::default();
    for (f, v) in w.fields.iter().zip(w.values.iter()) {
        match (f.0, f.1) {
            (1, WIRE_VARINT) => pet.pet_id = varint_of(v),
            (2, WIRE_VARINT) => {
                // 越界（含 u64::MAX）不采信——那是「未上场」的编码，不是槽位号。
                pet.pos = varint_of(v).and_then(|n| u32::try_from(n).ok()).filter(|n| *n <= 63);
            }
            (21, WIRE_VARINT) => pet.conf_id = varint_of(v).filter(|n| *n > 0),
            (22, WIRE_VARINT) => pet.base_conf_id = varint_of(v).filter(|n| *n > 0),
            (23, WIRE_LENGTH_DELIMITED) => {
                if let Some(b) = bytes_of(v) {
                    if let Ok(s) = std::str::from_utf8(b) {
                        let s = s.trim();
                        if !s.is_empty() {
                            pet.name = s.to_string();
                        }
                    }
                }
            }
            (70, WIRE_VARINT) => pet.entered = varint_of(v).map(|n| n != 0),
            _ => {}
        }
    }
    // 至少要有实例锚或名字，否则不产半条身份。
    if pet.pet_id.is_none() && pet.name.is_empty() {
        return None;
    }
    Some(pet)
}

/// 解析一侧 `BattleRoleInfo.pets[]`。
fn parse_side(role_block: &[u8]) -> Vec<EnterPet> {
    let mut out = Vec::new();
    let Ok(w) = walk_proto(role_block, 0, role_block.len()) else {
        return out;
    };
    for (f, v) in w.fields.iter().zip(w.values.iter()) {
        if f.0 != 2 || f.1 != WIRE_LENGTH_DELIMITED {
            continue;
        }
        if let Some(block) = bytes_of(v) {
            if let Some(pet) = parse_pet(block) {
                out.push(pet);
            }
        }
    }
    out
}

/// 抽取 `0x1316` 开局阵容。`msg_type` 非本帧 ⇒ `applicable=false`（不适用即事实）。
pub fn extract_enter_lineup(payload: &[u8], msg_type: Option<u16>) -> EnterLineup {
    let mut out = EnterLineup::default();
    if msg_type != Some(ENTER_MSG_TYPE) {
        return out;
    }
    let Ok(top) = walk_proto(payload, 0, payload.len()) else {
        return out;
    };
    let mut init: Option<&[u8]> = None;
    for (f, v) in top.fields.iter().zip(top.values.iter()) {
        if f.0 == 6 && f.1 == WIRE_LENGTH_DELIMITED {
            init = bytes_of(v);
            break;
        }
    }
    let Some(init) = init else { return out };
    let Ok(w) = walk_proto(init, 0, init.len()) else {
        return out;
    };
    out.applicable = true;
    for (f, v) in w.fields.iter().zip(w.values.iter()) {
        match (f.0, f.1) {
            (5, WIRE_LENGTH_DELIMITED) => {
                if let Some(b) = bytes_of(v) {
                    out.my.extend(parse_side(b));
                }
            }
            (6, WIRE_LENGTH_DELIMITED) => {
                if let Some(b) = bytes_of(v) {
                    out.enemy.extend(parse_side(b));
                }
            }
            _ => {}
        }
    }
    out
}

/// 双侧玩家 uin（`0x1316`：`f6.5.1.1` = 我方 / `f6.6.1.1` = 敌方；2026-11-25 实测锚点）。
///
/// 用途（ADR-409）：身份判定（ADR-225）提前到开局帧——观战流的名单 `0x132c` 只随
/// 结算到达，等它再判身份，view 口径来不及在账本收尾前落进语料。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SidePlayerIds {
    /// 帧型命中（`0x1316`）即 true——与 `EnterLineup.applicable` 同口径。
    pub applicable: bool,
    pub my: Option<u64>,
    pub enemy: Option<u64>,
}

/// 侧块 `f1` = 玩家块（`f1.f1` = uin；`f1.f2` = 昵称，不取）。
fn player_uin_of(role_block: &[u8]) -> Option<u64> {
    let w = walk_proto(role_block, 0, role_block.len()).ok()?;
    for (f, v) in w.fields.iter().zip(w.values.iter()) {
        if f.0 == 1 && f.1 == WIRE_LENGTH_DELIMITED {
            let inner = bytes_of(v)?;
            let iw = walk_proto(inner, 0, inner.len()).ok()?;
            for (f2, v2) in iw.fields.iter().zip(iw.values.iter()) {
                if f2.0 == 1 && f2.1 == WIRE_VARINT {
                    return varint_of(v2).filter(|n| *n > 0);
                }
            }
            return None;
        }
    }
    None
}

/// 抽取 `0x1316` 双侧玩家 uin。`msg_type` 非本帧 ⇒ `applicable=false`。
pub fn extract_side_player_ids(payload: &[u8], msg_type: Option<u16>) -> SidePlayerIds {
    let mut out = SidePlayerIds::default();
    if msg_type != Some(ENTER_MSG_TYPE) {
        return out;
    }
    let Ok(top) = walk_proto(payload, 0, payload.len()) else {
        return out;
    };
    let mut init: Option<&[u8]> = None;
    for (f, v) in top.fields.iter().zip(top.values.iter()) {
        if f.0 == 6 && f.1 == WIRE_LENGTH_DELIMITED {
            init = bytes_of(v);
            break;
        }
    }
    let Some(init) = init else { return out };
    let Ok(w) = walk_proto(init, 0, init.len()) else {
        return out;
    };
    out.applicable = true;
    for (f, v) in w.fields.iter().zip(w.values.iter()) {
        let side = match (f.0, f.1) {
            (5, WIRE_LENGTH_DELIMITED) => &mut out.my,
            (6, WIRE_LENGTH_DELIMITED) => &mut out.enemy,
            _ => continue,
        };
        if let Some(b) = bytes_of(v) {
            *side = player_uin_of(b);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- 造帧助手：按 schema 字段号拼 protobuf（与真实帧同构）----
    fn tag(field: u32, wire: u8) -> Vec<u8> {
        let mut v = ((field << 3) | u32::from(wire)) as u64;
        let mut out = Vec::new();
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
        out
    }
    fn varint(field: u32, value: u64) -> Vec<u8> {
        let mut out = tag(field, 0);
        let mut v = value;
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
        out
    }
    fn bytes(field: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = tag(field, 2);
        let mut v = payload.len() as u64;
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
        out.extend_from_slice(payload);
        out
    }
    /// 一只 `BattlePetInfo{ f1: BattleInsidePetInfo{...} }`
    fn pet(
        pet_id: u64,
        pos: Option<u64>,
        conf: u64,
        base: u64,
        name: &str,
        entered: Option<u64>,
    ) -> Vec<u8> {
        let mut inside = varint(1, pet_id);
        if let Some(p) = pos {
            inside.extend(varint(2, p));
        }
        inside.extend(varint(21, conf));
        inside.extend(varint(22, base));
        inside.extend(bytes(23, name.as_bytes()));
        if let Some(e) = entered {
            inside.extend(varint(70, e));
        }
        bytes(1, &inside)
    }
    fn role(pets: &[Vec<u8>]) -> Vec<u8> {
        let mut out = Vec::new();
        for p in pets {
            out.extend(bytes(2, p));
        }
        out
    }

    #[test]
    fn parses_both_sides_with_names_and_confs() {
        let my = role(&[
            pet(1, None, 3733002, 3735, "机幕方舟", Some(0)),
            pet(2, Some(1), 410094, 3100, "蹦床松鼠", Some(1)),
        ]);
        let enemy = role(&[pet(401, Some(1), 3004002, 3004, "圣光迪莫", Some(1))]);
        let mut init = bytes(5, &my);
        init.extend(bytes(6, &enemy));
        let frame = bytes(6, &init);

        let l = extract_enter_lineup(&frame, Some(ENTER_MSG_TYPE));
        assert!(l.applicable);
        assert_eq!(l.my.len(), 2);
        assert_eq!(l.my[0].name, "机幕方舟");
        assert_eq!(l.my[0].conf_id, Some(3733002));
        assert_eq!(l.my[0].base_conf_id, Some(3735));
        assert_eq!(l.my[0].pos, None, "未上场编码不得当槽位号");
        assert_eq!(l.my[1].pos, Some(1));
        assert_eq!(l.enemy.len(), 1);
        assert_eq!(l.enemy[0].name, "圣光迪莫");
        assert_eq!(l.enemy[0].base_conf_id, Some(3004));
    }

    /// 越界 pos（u64::MAX = 未上场）必须落 None，不得当 0 号位。
    #[test]
    fn out_of_range_pos_is_none() {
        let my = role(&[pet(1, Some(u64::MAX), 3733002, 3735, "机幕方舟", None)]);
        let frame = bytes(6, &bytes(5, &my));
        let l = extract_enter_lineup(&frame, Some(ENTER_MSG_TYPE));
        assert_eq!(l.my[0].pos, None);
    }

    /// 非本帧类型 ⇒ 不适用，不产数据（不猜方向/不误注册）。
    #[test]
    fn other_msg_type_not_applicable() {
        let l = extract_enter_lineup(&[0x08, 0x01], Some(0x131a));
        assert!(!l.applicable);
        assert!(l.my.is_empty() && l.enemy.is_empty());
    }

    /// 缺 pet_id 且缺名字的块整条丢弃（不产半条身份）。
    #[test]
    fn incomplete_pet_is_dropped() {
        let inside = varint(21, 3733002); // 只有 conf
        let block = bytes(1, &inside);
        let frame = bytes(6, &bytes(5, &role(&[block])));
        let l = extract_enter_lineup(&frame, Some(ENTER_MSG_TYPE));
        assert!(l.my.is_empty());
    }

    #[test]
    fn json_is_parseable_shape() {
        let my = role(&[pet(1, Some(0), 3733002, 3735, "机幕方舟", Some(1))]);
        let frame = bytes(6, &bytes(5, &my));
        let j = extract_enter_lineup(&frame, Some(ENTER_MSG_TYPE)).to_json();
        assert!(j.contains("\"my\":[{"));
        assert!(j.contains("\"name\":\"机幕方舟\""));
        assert!(j.contains("\"baseConfId\":3735"));
    }

    #[test]
    fn side_player_ids_from_1316_player_blocks() {
        // 实测路径 f6.5.1.1 = 我方 uin / f6.6.1.1 = 敌方 uin（ADR-409 身份判定提前入参）。
        let my_side = bytes(5, &bytes(1, &varint(1, 111)));
        let enemy_side = bytes(6, &bytes(1, &varint(1, 222)));
        let mut body = my_side;
        body.extend(enemy_side);
        let frame = bytes(6, &body);
        let ids = extract_side_player_ids(&frame, Some(ENTER_MSG_TYPE));
        assert!(ids.applicable);
        assert_eq!(ids.my, Some(111));
        assert_eq!(ids.enemy, Some(222));
        // 非本帧型：不适用即事实，不猜。
        assert!(!extract_side_player_ids(&frame, None).applicable);
    }
}
