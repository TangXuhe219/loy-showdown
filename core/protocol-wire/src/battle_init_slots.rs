//! `0x1316` 进入战斗（`ZoneBattleEnterNotify`）→ 双方逐槽「随机位 / 随机属性」元数据（ADR-233）。
//!
//! ---------------------------------------------------------------------------
//! 为什么需要这一层
//! ---------------------------------------------------------------------------
//!
//! 阵容统计按「该侧 6 只注册 conf」聚合；低段位常见的「2 固定 + 4 随机」每局抽到的精灵都不同，
//! 完整键每局都是新键 ⇒ 单键样本恒为 1，展示闸永不出。协议里**本来就有**随机位与随机属性的
//! 正式字段（`docs/数据/随机精灵阵容码真值_20261027.md` §五 三帧实机定案）：
//!
//! ```text
//! 帧体
//! └ f6  init_info（BattleInitInfo）
//!   ├ f5  player_team（BattleRoleInfo）        ← 我方 6 只
//!   ├ f6  enemy_team（BattleRoleInfo）         ← 敌方仅首发 1 只（实测残缺）
//!   └ f20 others（BattleOtherRoleInfo）        ← 敌方完整 6 只（role_uin + pets[]）
//!     └ f2 pets[]  BattlePetInfo
//!       ├ f1  battle_inside_pet_info（BattleInsidePetInfo）
//!       │   ├ f1  pet_id      1..6 / 401..406（槽序）
//!       │   ├ f21 conf_id     随机位 = 20000000（伪形态 id，第二判据）
//!       │   ├ f22 base_conf_id 抽到的精灵（图鉴级）
//!       │   └ f23 name
//!       └ f2  battle_common_pet_info（PetData）
//!           └ f92 pet_type（PetTypeInfo）     ← ★ 随机位唯一权威判据
//!               ├ f1 type  PetTypeInfo.ENUM：0 普通 / 1 试用 / 2 镜像 / 3 随机 / 4 随机对战
//!               └ f2 param 随机位配置的属性 unit_type（3 草 / 4 火 / 5 水 / 6 光 … 20 幻）
//! ```
//!
//! **已证伪**：`BattleInsidePetInfo.pos = -1` 不是随机标记（敌方 6 只全固定也只有首发 pos=1），
//! 本模块不读 `pos`。
//!
//! 纪律（同 `lineup` / `battle_roster`）：只认实测锚点，缺锚点如实留空；复用唯一走查实现；
//! 生产路径零 `unwrap`；不猜（无 `pet_type` 且无 `conf_id=20000000` ⇒ 按固定位）。
//!
//! 合规：✅ L1-001（纯逻辑）、L1-016/L2-011（复用 `children`）、L1-019（不猜不静默）、L2-015（零 panic）。

use crate::lineup::{children, printable_name};
use crate::wire_walk::{walk_proto, WireValue, WIRE_LENGTH_DELIMITED, WIRE_VARINT};
use std::collections::BTreeMap;

/// `0x1316`（十进制 4886，s2c）——`ZoneBattleEnterNotify`。
pub const ENTER_MSG_TYPE: u16 = 0x1316;

/// `PetTypeInfo.ENUM.PET_TYPE_RANDOM`（随机精灵位）。
pub const PET_TYPE_RANDOM: u64 = 3;
/// `PET_TYPE_MIRROR`（镜像队伍：对手阵容被我方配置伪装，统计侧应排除）。
pub const PET_TYPE_MIRROR: u64 = 2;
/// `PET_TYPE_TRIAL`（试用精灵）。
pub const PET_TYPE_TRIAL: u64 = 1;
/// 随机位的伪形态 id（`PetData.conf_id` / `BattleMonsterInfo.f11`；结算帧没有 `pet_type` 时的第二判据）。
pub const RANDOM_CONF_ID: u64 = 20_000_000;

const FIELD_INIT_INFO: u32 = 6;
const INIT_PLAYER_TEAM: u32 = 5;
const INIT_ENEMY_TEAM: u32 = 6;
const INIT_OTHER_ROLE: u32 = 20;
const ROLE_PETS: u32 = 2;
const OTHER_ROLE_PETS: u32 = 3;
const PET_BATTLE_INSIDE: u32 = 1;
const PET_COMMON_DATA: u32 = 2;
const INSIDE_PET_ID: u32 = 1;
const INSIDE_CONF_ID: u32 = 21;
const INSIDE_BASE_CONF_ID: u32 = 22;
const INSIDE_NAME: u32 = 23;
const DATA_ENTITY: u32 = 1;
const DATA_CONF_ID: u32 = 2;
const DATA_NAME: u32 = 3;
const DATA_BASE_CONF_ID: u32 = 15;
const DATA_PET_TYPE: u32 = 92;
const PET_TYPE_KIND: u32 = 1;
const PET_TYPE_PARAM: u32 = 2;

/// 单槽元数据（随机位判定所需的最小事实集）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct InitSlot {
    /// 槽序 0..5（由 `pet_id` 1..6 / 401..406 归一）。
    pub slot_index: u8,
    /// 帧内 `pet_id` 原值。
    pub pet_id: u64,
    /// `PetData.f1`：战斗实例 entity（ADR-454 P0：与 `0x131a`/`0x132c` join 的实例锚）。
    /// 缺失 = 0（不猜；消费端不得把 0 当有效锚）。
    pub entity: u64,
    /// `BattleInsidePetInfo.conf_id`（随机位 = [`RANDOM_CONF_ID`]）。
    pub conf_id: u64,
    /// 抽到的精灵（图鉴级 petbase）。
    pub base_conf_id: u64,
    /// 帧内名字（可为空串）。
    pub name: String,
    /// `PetData.pet_type.type`（缺省 = 未携带）。
    pub pet_type: Option<u64>,
    /// `PetData.pet_type.param`（随机位 = 属性 unit_type）。
    pub unit_type: Option<u64>,
}

impl InitSlot {
    /// 是否随机位：`pet_type.type == PET_TYPE_RANDOM` 优先，`conf_id == RANDOM_CONF_ID` 兜底。
    pub fn is_random(&self) -> bool {
        match self.pet_type {
            Some(kind) => kind == PET_TYPE_RANDOM,
            None => self.conf_id == RANDOM_CONF_ID,
        }
    }

    /// 是否镜像队伍（统计侧应排除）。
    pub fn is_mirror(&self) -> bool {
        self.pet_type == Some(PET_TYPE_MIRROR)
    }
}

/// 一帧 `0x1316` 的逐槽结果（双侧；`applicable=false` = 非本帧类型）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BattleInitSlots {
    pub applicable: bool,
    /// 我方槽位（按 `pet_id` 升序；缺失槽不补）。
    pub my: Vec<InitSlot>,
    /// 敌方槽位（`f6` 首发单只 + `f20 others` 全量，按 `pet_id` 去重合并）。
    pub enemy: Vec<InitSlot>,
    /// 机械说明（不适用原因 / 冲突留痕）；一切正常为空串。
    pub note: String,
}

/// 从 `0x1316` 业务载荷抽双方逐槽元数据。`msg_type != 0x1316` ⇒ `applicable=false` 空结果。
pub fn extract_battle_init_slots(payload: &[u8], msg_type: Option<u16>) -> BattleInitSlots {
    if msg_type != Some(ENTER_MSG_TYPE) {
        return BattleInitSlots {
            applicable: false,
            note: format!("非 0x1316（msg_type={msg_type:?}）⇒ 不适用"),
            ..Default::default()
        };
    }
    let mut out = BattleInitSlots {
        applicable: true,
        ..Default::default()
    };
    let init = first_block(payload, FIELD_INIT_INFO);
    let Some(init) = init else {
        out.note = "缺 f6 init_info".to_string();
        return out;
    };
    out.my = collect_team(&first_block(&init, INIT_PLAYER_TEAM), ROLE_PETS);
    // 敌方：f6 enemy_team 只给首发 1 只（实测残缺），f20 others 才是完整 6 只。
    let mut enemy = collect_team(&first_block(&init, INIT_ENEMY_TEAM), ROLE_PETS);
    for other in children(&init, INIT_OTHER_ROLE) {
        for slot in collect_team(&Some(other), OTHER_ROLE_PETS) {
            if !enemy.iter().any(|s| s.pet_id == slot.pet_id) {
                enemy.push(slot);
            }
        }
    }
    enemy.sort_by_key(|s| s.pet_id);
    out.enemy = enemy;
    out.my.sort_by_key(|s| s.pet_id);
    out
}

/// 消费端 JSON（camelCase；只给事实，不含策略）：
/// `{"my":[{"slot":0,"petId":1,"confId":3004002,"baseConfId":3004,"name":"迪莫","petType":null,"unitType":null}],"enemy":[...]}`
pub fn slots_json(slots: &BattleInitSlots) -> String {
    fn side(v: &[InitSlot]) -> Vec<serde_json::Value> {
        v.iter()
            .map(|s| {
                serde_json::json!({
                    "slot": s.slot_index,
                    "petId": s.pet_id,
                    "entity": s.entity,
                    "confId": s.conf_id,
                    "baseConfId": s.base_conf_id,
                    "name": s.name,
                    "petType": s.pet_type,
                    "unitType": s.unit_type,
                })
            })
            .collect()
    }
    serde_json::json!({ "my": side(&slots.my), "enemy": side(&slots.enemy) }).to_string()
}

// ---- 内部走查 ----

fn first_block(block: &[u8], field_no: u32) -> Option<Vec<u8>> {
    children(block, field_no).into_iter().next()
}

fn first_varint(block: &[u8], field_no: u32) -> Option<u64> {
    let walk = walk_proto(block, 0, block.len()).ok()?;
    walk.fields
        .iter()
        .zip(walk.values.iter())
        .find(|(field, _)| field.0 == field_no && field.1 == WIRE_VARINT)
        .and_then(|(_, value)| match value {
            WireValue::Varint(v) => u64::try_from(*v).ok(),
            _ => None,
        })
}

fn collect_team(team: &Option<Vec<u8>>, pets_field: u32) -> Vec<InitSlot> {
    let Some(team) = team else {
        return Vec::new();
    };
    children(team, pets_field)
        .iter()
        .filter_map(|pet| parse_slot(pet))
        .collect()
}

/// `BattlePetInfo` → [`InitSlot`]。`pet_id` 缺失 ⇒ 丢弃（槽序不可知，不猜）。
fn parse_slot(pet: &[u8]) -> Option<InitSlot> {
    let inside = first_block(pet, PET_BATTLE_INSIDE);
    let data = first_block(pet, PET_COMMON_DATA);
    let pet_id = inside
        .as_deref()
        .and_then(|b| first_varint(b, INSIDE_PET_ID))?;
    let (conf_id, base_conf_id, inside_name) = match inside.as_deref() {
        Some(b) => (
            first_varint(b, INSIDE_CONF_ID).unwrap_or(0),
            first_varint(b, INSIDE_BASE_CONF_ID).unwrap_or(0),
            first_block(b, INSIDE_NAME)
                .and_then(|raw| printable_name(&raw))
                .unwrap_or_default(),
        ),
        None => (0, 0, String::new()),
    };
    let (data_conf, data_base, data_name, data_entity, pet_type, unit_type) = match data.as_deref() {
        Some(b) => {
            let kind_block = first_block(b, DATA_PET_TYPE);
            (
                first_varint(b, DATA_CONF_ID).unwrap_or(0),
                first_varint(b, DATA_BASE_CONF_ID).unwrap_or(0),
                first_block(b, DATA_NAME)
                    .and_then(|raw| printable_name(&raw))
                    .unwrap_or_default(),
                first_varint(b, DATA_ENTITY).unwrap_or(0),
                kind_block
                    .as_deref()
                    .and_then(|k| first_varint(k, PET_TYPE_KIND)),
                kind_block
                    .as_deref()
                    .and_then(|k| first_varint(k, PET_TYPE_PARAM)),
            )
        }
        None => (0, 0, String::new(), 0, None, None),
    };
    // 冲突留痕交给上层 note（此处取 BattleInsidePetInfo 优先，缺则回落 PetData）。
    let conf_id = if conf_id != 0 { conf_id } else { data_conf };
    let base_conf_id = if base_conf_id != 0 { base_conf_id } else { data_base };
    let name = if !inside_name.is_empty() {
        inside_name
    } else {
        data_name
    };
    Some(InitSlot {
        slot_index: slot_index_of(pet_id),
        pet_id,
        entity: data_entity,
        conf_id,
        base_conf_id,
        name,
        pet_type,
        unit_type,
    })
}

/// `pet_id` → 槽序 0..5（段内偏移；**段基不是侧别**，每局随机分配给某一侧）。
///
/// `1..6` 与 `401..406` 都只是「本局某一侧」的段；越界/未知 ⇒ `6`（消费端按无效丢弃，不猜）。
fn slot_index_of(pet_id: u64) -> u8 {
    slot_of_pet_id(pet_id).unwrap_or(6)
}

/// `pet_id` → 槽序 `Some(0..=5)`；越界 ⇒ `None`（ADR-454 D2：不猜、不饱和到 0）。
pub fn slot_of_pet_id(pet_id: u64) -> Option<u8> {
    match pet_id {
        1..=6 => Some((pet_id - 1) as u8),
        401..=406 => Some((pet_id - 401) as u8),
        _ => None,
    }
}

/// `0x1316` 初始能量（`BattlePetInfo.f2 PetData` → `f33 energy`）。
///
/// Gate 1 动态态离线导出：0x1316 的 `f6 init_info` 里每只宠的 `BattleCommonPetInfo`
/// `f33` 给出初始能量；缺失不补（不假设恒 10）。返回 `pet_id -> energy`。
pub fn extract_init_energy(payload: &[u8]) -> BTreeMap<u64, u64> {
    let mut out: BTreeMap<u64, u64> = BTreeMap::new();
    let Ok(top) = walk_proto(payload, 0, payload.len()) else {
        return out;
    };
    let mut init: Option<&[u8]> = None;
    for (f, v) in top.fields.iter().zip(top.values.iter()) {
        if f.0 == FIELD_INIT_INFO && f.1 == WIRE_LENGTH_DELIMITED {
            if let WireValue::Bytes(b) = v {
                init = Some(b);
                break;
            }
        }
    }
    let Some(init) = init else { return out };
    let Ok(w) = walk_proto(init, 0, init.len()) else {
        return out;
    };
    let mut roles: Vec<&[u8]> = Vec::new();
    for (f, v) in w.fields.iter().zip(w.values.iter()) {
        if matches!(f.0, INIT_PLAYER_TEAM | INIT_ENEMY_TEAM | INIT_OTHER_ROLE)
            && f.1 == WIRE_LENGTH_DELIMITED
        {
            if let WireValue::Bytes(b) = v {
                roles.push(b);
            }
        }
    }
    for role in roles {
        let Ok(rw) = walk_proto(role, 0, role.len()) else {
            continue;
        };
        for (f, v) in rw.fields.iter().zip(rw.values.iter()) {
            if !matches!(f.0, ROLE_PETS | OTHER_ROLE_PETS) || f.1 != WIRE_LENGTH_DELIMITED {
                continue;
            }
            let WireValue::Bytes(pet) = v else { continue };
            let Ok(pw) = walk_proto(pet, 0, pet.len()) else {
                continue;
            };
            let mut pet_id: Option<u64> = None;
            let mut energy: Option<u64> = None;
            for (pf, pv) in pw.fields.iter().zip(pw.values.iter()) {
                if pf.0 == PET_BATTLE_INSIDE && pf.1 == WIRE_LENGTH_DELIMITED {
                    if let WireValue::Bytes(inside) = pv {
                        if let Ok(iw) = walk_proto(inside, 0, inside.len()) {
                            for (inf, iv) in iw.fields.iter().zip(iw.values.iter()) {
                                if inf.0 == INSIDE_PET_ID && inf.1 == WIRE_VARINT {
                                    if let WireValue::Varint(n) = iv {
                                        pet_id = u64::try_from(*n).ok().filter(|x| *x > 0);
                                    }
                                }
                            }
                        }
                    }
                }
                if pf.0 == PET_COMMON_DATA && pf.1 == WIRE_LENGTH_DELIMITED {
                    if let WireValue::Bytes(common) = pv {
                        if let Ok(cw) = walk_proto(common, 0, common.len()) {
                            for (cf, cv) in cw.fields.iter().zip(cw.values.iter()) {
                                if cf.0 == 33 && cf.1 == WIRE_VARINT {
                                    if let WireValue::Varint(n) = cv {
                                        energy = u64::try_from(*n).ok();
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if let (Some(pid), Some(en)) = (pet_id, energy) {
                out.insert(pid, en);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_varint(out: &mut Vec<u8>, field_no: u32, value: u64) {
        let mut key = (field_no << 3) | WIRE_VARINT as u32;
        loop {
            let mut b = (key & 0x7F) as u8;
            key >>= 7;
            if key != 0 {
                b |= 0x80;
            }
            out.push(b);
            if key == 0 {
                break;
            }
        }
        let mut v = value;
        loop {
            let mut b = (v & 0x7F) as u8;
            v >>= 7;
            if v != 0 {
                b |= 0x80;
            }
            out.push(b);
            if v == 0 {
                break;
            }
        }
    }

    fn push_bytes(out: &mut Vec<u8>, field_no: u32, body: &[u8]) {
        let mut key = (field_no << 3) | WIRE_LENGTH_DELIMITED as u32;
        loop {
            let mut b = (key & 0x7F) as u8;
            key >>= 7;
            if key != 0 {
                b |= 0x80;
            }
            out.push(b);
            if key == 0 {
                break;
            }
        }
        let mut len = body.len() as u64;
        loop {
            let mut b = (len & 0x7F) as u8;
            len >>= 7;
            if len != 0 {
                b |= 0x80;
            }
            out.push(b);
            if len == 0 {
                break;
            }
        }
        out.extend_from_slice(body);
    }

    fn pet_type(kind: u64, param: u64) -> Vec<u8> {
        let mut t = Vec::new();
        push_varint(&mut t, PET_TYPE_KIND, kind);
        push_varint(&mut t, PET_TYPE_PARAM, param);
        t
    }

    /// 一只精灵（BattlePetInfo）：inside(pet_id/conf/base/name) + PetData(conf/name/base/pet_type)。
    fn battle_pet(pet_id: u64, conf: u64, base: u64, name: &str, pt: Option<(u64, u64)>) -> Vec<u8> {
        let mut inside = Vec::new();
        push_varint(&mut inside, INSIDE_PET_ID, pet_id);
        push_varint(&mut inside, INSIDE_CONF_ID, conf);
        push_varint(&mut inside, INSIDE_BASE_CONF_ID, base);
        push_bytes(&mut inside, INSIDE_NAME, name.as_bytes());
        let mut data = Vec::new();
        // ADR-454：PetData.f1 = entity；测试用 pet_id+1000 便于逐槽断言。
        push_varint(&mut data, DATA_ENTITY, pet_id + 1000);
        push_varint(&mut data, DATA_CONF_ID, conf);
        push_varint(&mut data, DATA_BASE_CONF_ID, base);
        push_bytes(&mut data, DATA_NAME, name.as_bytes());
        if let Some((k, p)) = pt {
            push_bytes(&mut data, DATA_PET_TYPE, &pet_type(k, p));
        }
        let mut pet = Vec::new();
        push_bytes(&mut pet, PET_BATTLE_INSIDE, &inside);
        push_bytes(&mut pet, PET_COMMON_DATA, &data);
        pet
    }

    fn role(pets: &[Vec<u8>]) -> Vec<u8> {
        let mut r = Vec::new();
        for p in pets {
            push_bytes(&mut r, ROLE_PETS, p);
        }
        r
    }

    fn other_role(uin: u64, pets: &[Vec<u8>]) -> Vec<u8> {
        let mut r = Vec::new();
        push_varint(&mut r, 1, uin);
        for p in pets {
            push_bytes(&mut r, OTHER_ROLE_PETS, p);
        }
        r
    }

    fn frame(my: &[Vec<u8>], enemy: &[Vec<u8>], others: Option<Vec<u8>>) -> Vec<u8> {
        let mut init = Vec::new();
        push_bytes(&mut init, INIT_PLAYER_TEAM, &role(my));
        push_bytes(&mut init, INIT_ENEMY_TEAM, &role(enemy));
        if let Some(o) = others {
            push_bytes(&mut init, INIT_OTHER_ROLE, &o);
        }
        let mut top = Vec::new();
        push_varint(&mut top, 1, 22);
        push_bytes(&mut top, FIELD_INIT_INFO, &init);
        top
    }

    #[test]
    fn non_target_msg_type_is_not_applicable() {
        let s = extract_battle_init_slots(&[0x08, 0x01], Some(0x132c));
        assert!(!s.applicable);
        assert!(s.my.is_empty() && s.enemy.is_empty());
    }

    #[test]
    fn random_slot_detected_by_pet_type_and_unit_type_read() {
        let my = vec![
            battle_pet(1, 3_004_002, 3004, "迪莫", None),
            battle_pet(2, RANDOM_CONF_ID, 3776, "布灵布灵", Some((PET_TYPE_RANDOM, 6))),
            battle_pet(3, RANDOM_CONF_ID, 3216, "海豹船长", Some((PET_TYPE_RANDOM, 5))),
        ];
        let s = extract_battle_init_slots(&frame(&my, &[], None), Some(ENTER_MSG_TYPE));
        assert!(s.applicable);
        assert_eq!(s.my.len(), 3);
        assert!(!s.my[0].is_random());
        assert_eq!(s.my[0].slot_index, 0);
        assert!(s.my[1].is_random());
        assert_eq!(s.my[1].slot_index, 1);
        assert_eq!(s.my[1].unit_type, Some(6));
        assert_eq!(s.my[2].unit_type, Some(5));
        // 抽到的精灵（图鉴级）与名字都如实承载。
        assert_eq!(s.my[1].base_conf_id, 3776);
        assert_eq!(s.my[1].name, "布灵布灵");
    }

    #[test]
    fn conf_id_sentinel_is_second_judgement_when_pet_type_missing() {
        // 结算口径/旧帧只有 conf_id=20000000，没有 pet_type ⇒ 仍判随机，属性未知。
        let my = vec![
            battle_pet(1, 3_004_002, 3004, "迪莫", None),
            battle_pet(2, RANDOM_CONF_ID, 3776, "布灵布灵", None),
        ];
        let s = extract_battle_init_slots(&frame(&my, &[], None), Some(ENTER_MSG_TYPE));
        assert!(!s.my[0].is_random());
        assert!(s.my[1].is_random());
        assert_eq!(s.my[1].unit_type, None);
    }

    #[test]
    fn enemy_merges_lead_from_team_and_full_list_from_others() {
        let lead = vec![battle_pet(401, 410_564, 3569, "黑猫巫师", None)];
        let others_pets = vec![
            battle_pet(401, 410_564, 3569, "黑猫巫师", None),
            battle_pet(402, 410_286, 3296, "卡瓦重", None),
            battle_pet(403, RANDOM_CONF_ID, 3035, "魔草巫灵", Some((PET_TYPE_RANDOM, 20))),
        ];
        let s = extract_battle_init_slots(
            &frame(&[], &lead, Some(other_role(973_219_629, &others_pets))),
            Some(ENTER_MSG_TYPE),
        );
        assert_eq!(s.enemy.len(), 3, "f6 首发与 f20 全量按 pet_id 去重");
        assert_eq!(s.enemy[0].name, "黑猫巫师");
        assert_eq!(s.enemy[2].slot_index, 2);
        assert!(s.enemy[2].is_random());
        assert_eq!(s.enemy[2].unit_type, Some(20));
    }

    #[test]
    fn mirror_and_trial_are_distinguishable_and_not_random() {
        let my = vec![
            battle_pet(1, 1007, 3006, "火神", Some((PET_TYPE_MIRROR, 0))),
            battle_pet(2, 1007, 3006, "火神", Some((PET_TYPE_TRIAL, 0))),
        ];
        let s = extract_battle_init_slots(&frame(&my, &[], None), Some(ENTER_MSG_TYPE));
        assert!(s.my[0].is_mirror());
        assert!(!s.my[0].is_random());
        assert!(!s.my[1].is_random());
        assert!(!s.my[1].is_mirror());
    }

    #[test]
    fn slots_json_is_camel_case_and_keeps_slot_order() {
        let my = vec![battle_pet(2, RANDOM_CONF_ID, 3776, "布灵布灵", Some((PET_TYPE_RANDOM, 6)))];
        let s = extract_battle_init_slots(&frame(&my, &[], None), Some(ENTER_MSG_TYPE));
        let json = slots_json(&s);
        assert!(json.contains("\"slot\":1"));
        assert!(json.contains("\"unitType\":6"));
        assert!(json.contains("\"petType\":3"));
    }

    #[test]
    fn missing_pet_id_drops_slot_instead_of_guessing() {
        // 只有 PetData、没有 BattleInsidePetInfo ⇒ pet_id 缺失 ⇒ 丢弃。
        let mut data = Vec::new();
        push_varint(&mut data, DATA_CONF_ID, RANDOM_CONF_ID);
        let mut pet = Vec::new();
        push_bytes(&mut pet, PET_COMMON_DATA, &data);
        let s = extract_battle_init_slots(&frame(&[pet], &[], None), Some(ENTER_MSG_TYPE));
        assert!(s.my.is_empty());
    }

    // ---- ADR-454 P0：entity 与槽序（段内偏移）----

    #[test]
    fn entity_is_parsed_from_pet_data() {
        let my = vec![
            battle_pet(401, 300_134, 3141, "花衣蝶", None),
            battle_pet(402, 410_013, 3013, "铠甲虫", None),
        ];
        let s = extract_battle_init_slots(&frame(&my, &[], None), Some(ENTER_MSG_TYPE));
        assert_eq!(s.my[0].entity, 1401);
        assert_eq!(s.my[1].entity, 1402);
        assert!(slots_json(&s).contains("\"entity\":1401"));
    }

    /// 段基不是侧别：同一份 `slot_index_of` 对 1..6 与 401..406 都给出 0..5；
    /// 「1..6=我 / 401..406=敌」是每局随机的，不得写死（ADR-453 §0.1 / ADR-454 §1.3）。
    #[test]
    fn slot_index_is_segment_offset_not_side() {
        assert_eq!(slot_of_pet_id(1), Some(0));
        assert_eq!(slot_of_pet_id(6), Some(5));
        assert_eq!(slot_of_pet_id(401), Some(0));
        assert_eq!(slot_of_pet_id(406), Some(5));
        assert_eq!(slot_of_pet_id(0), None);
        assert_eq!(slot_of_pet_id(7), None);
        assert_eq!(slot_of_pet_id(407), None);
        // 我方 petId=1..6 也能是合法槽序（09-21 实机帧即此形态）。
        let my = vec![
            battle_pet(1, 300_134, 3141, "花衣蝶", None),
            battle_pet(2, 410_013, 3013, "铠甲虫", None),
        ];
        let s = extract_battle_init_slots(&frame(&my, &[], None), Some(ENTER_MSG_TYPE));
        assert_eq!(s.my[0].slot_index, 0);
        assert_eq!(s.my[1].slot_index, 1);
    }
}
