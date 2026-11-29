//! PVE 野怪展示字段抽取（ADR-288 §八，2026-11-05）：从 `0x1316` / `0x131a` 取野怪的性格、
//! 身高、体重、声音、最大生命。**三端单源**，禁止各端另写判定（L1-016）。
//!
//! 当前实际实现效果：
//! - 只产出 gid（creature `f1`）为 0 或缺省的单位；玩家单位 gid 非 0，故 PVP 帧产出空列表。
//! - `0x1316` 取 `f6.6.2`，`0x131a` 取 `f3.f2[].f44[].8.3`；每个 wrapper 含 state(`f1`) + creature(`f2`)。
//!   不走 [`crate::battle_creatures`] 的三锚抽取：普通野怪名字为空，会被它整条丢弃。
//! - 性格判定见 [`WildUnit::nature_confidence`]：普通野怪 `f7` 恒为占位值 30，抓到手才随机；
//!   变种/异色的 `f7 == 30` 有双语义（2026-11-06 实测占位、2026-11-26 实测真值）⇒ 产出
//!   `Suspect` 由 UI 标注「待核对」；变种非 30 值按 ADR-288 §一「奇遇刷出即固定」采信。
//! - 奇遇证据跨帧粘性（[`merge_wild_units`]）：伪装单位揭示后 `name_src`、名字都变成普通形态，
//!   同一只（身高 + 体重 + 声音）仍保留奇遇判定。判据不依赖玩法名——每个赛季都会换。
//! - 字段号来自实抓样本与多多工具箱 4.2 字段表（assumed，非官方 schema）；样本见 ADR-288 §八。
//!
//! 合规：✅ 符合 L1-001（纯逻辑层）、L1-016（判定单点）、L1-019（缺字段如实 None、不兜底）、
//! L2-015（零 panic）。

use crate::battle_creatures::{first_varint, parse_battle_attr, pet_conf_name, pet_conf_ranges, trunc_u64};
use crate::lineup::{children, printable_name, LINEUP_MSG_TYPE};
use crate::turn::TURN_MSG_TYPE;
use crate::wire_walk::{walk_proto, WireValue};
use std::collections::HashMap;

const WRAPPER_STATE: u32 = 1;
const WRAPPER_CREATURE: u32 = 2;
const CREATURE_GID: u32 = 1;
const CREATURE_NAME: u32 = 3;
const CREATURE_NAME_SRC: u32 = 5;
const CREATURE_NATURE: u32 = 7;
const CREATURE_LEVEL: u32 = 10;
const CREATURE_CONF: u32 = 15;
const CREATURE_HEIGHT: u32 = 26;
const CREATURE_WEIGHT: u32 = 27;
const CREATURE_BLOOD: u32 = 47;
const CREATURE_VOICE: u32 = 93;
/// `f8 gender`（1 = 公 / 2 = 母；同类工具字段表与实机一致）。
const CREATURE_GENDER: u32 = 8;
/// `f45 mutation_type`（异色/变异类型；0 = 无）。
const CREATURE_MUTATION: u32 = 45;
/// `f56/f57 changed_nature_pos/neg_attr_type`（有效性格覆盖方向；0 = 未改）。
const CREATURE_CHANGED_POS: u32 = 56;
const CREATURE_CHANGED_NEG: u32 = 57;

/// 普通野怪协议性格占位值：地图 264 只、抓捕对齐 165 只抓前全为 30（ADR-288 §八）。
const NATURE_PLACEHOLDER: u64 = 30;
/// 性格 id 合法上界（`lineup-code::NATURE_TABLE` 1..=30）。
const NATURE_ID_MAX: u64 = 30;
/// `name_src = 0`：名字由帧内下发（奇遇玩法名）；普通野怪实测为 2。
const NAME_SRC_FRAME: u64 = 0;
/// 污染血脉 / 奇异血脉（用户口径：奇遇包括奇异血脉、污染血脉、异色）。
const BLOOD_POLLUTED: u64 = 23;
const BLOOD_STRANGE: u64 = 24;
/// `state.f6 battle_attr` 最大生命下标（本批样本确认，开局与当前生命 `[25]` 相等）。
const ATTR_MAX_HP: usize = 1;

/// 一只野怪的展示字段；`None` = 帧内无该字段（不猜）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WildUnit {
    /// 帧内名字（奇遇开局的玩法名）；普通野怪为空。
    pub frame_name: Option<String>,
    /// 图鉴 conf（`f15`）。
    pub conf_id: Option<u64>,
    pub level: Option<u64>,
    /// 协议性格原值（`f7`）；是否可信看 [`Self::known_nature`]。
    pub raw_nature: Option<u64>,
    /// 本场是否见过奇遇证据（跨帧粘性）。
    pub encounter: bool,
    /// 变种（`f45 mutation_type != 0` 或血脉 23/24 污染·奇异）——用户口径：奇遇含奇异/污染/异色。
    pub variant: bool,
    pub mutation: Option<u64>,
    pub blood: Option<u64>,
    /// `f56/f57` changed_nature_pos/neg_attr_type（有效性格覆盖方向；0 = 未改）。
    pub changed_pos: Option<u64>,
    pub changed_neg: Option<u64>,
    pub height_cm: Option<u64>,
    pub weight_g: Option<u64>,
    pub voice: Option<i64>,
    pub max_hp: Option<i64>,
    /// 实例 id（`f1`）；野怪恒 0 / 缺省，自己精灵非 0（抓后核对用）。
    pub gid: Option<u64>,
    /// `f8 gender`：1 = 公 / 2 = 母；其余/缺省 = `None`（不猜）。
    pub gender: Option<u64>,
    /// 体型百分位（0..=100）：由 `pet_conf_names.json` 的形态区间与实测身高/体重折算。
    /// 超出区间（变异体型）时按边界截断并如实记为 0/100——与同类工具同口径（W 18%）。
    pub height_percent: Option<u8>,
    pub weight_percent: Option<u8>,
}

/// 性格可信度（三态）。`Suspect` = 有值但存在反证/未经验证，UI 必须与 `Known` 区分显示。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NatureConfidence {
    /// 协议值可采信。
    Known,
    /// 有值但待核对（变种个体的协议性格尚无抓捕核对）。
    Suspect,
    /// 不可采信（普通野怪占位值 / 变种占位值 / 越界）。
    Unknown,
}

impl WildUnit {
    /// 可上屏的性格 id；`None` = 未定。
    ///
    /// 判据（2026-11-26 实测补证后收敛为三态，`Suspect` 重新产出）：
    /// - `f7` 越界/缺失 ⇒ `Unknown`（不给结论）；
    /// - `f7 == 30` 有**双语义**，按个体类型分档：
    ///   - 普通野怪（非变种）：165 只抓捕对齐证实抓前恒 30、抓后随机 ⇒ **占位**，`Unknown`；
    ///   - 变种/异色：2026-11-06 实测「真身聪明、卡显示踏实（30 占位）」，但 2026-11-26
    ///     异色蟹蟹椰抓后实测**真身就是踏实**（f7=30 为真值）⇒ 同一个 30 既可能是占位
    ///     也可能是真值，**无法从帧内区分** ⇒ `Suspect`（UI 必须显示「踏实（待核对）」，
    ///     既不静默丢弃真值，也不冒充确定性，映射 L1-019）；
    /// - 其余 1..=29 ⇒ `Known`。
    pub fn known_nature(&self) -> Option<u64> {
        match self.nature_confidence() {
            NatureConfidence::Known => self.raw_nature.filter(|id| (1..=NATURE_ID_MAX).contains(id)),
            NatureConfidence::Suspect | NatureConfidence::Unknown => None,
        }
    }

    /// 可**展示**的性格 id：`Known` 与 `Suspect` 都给值（`Suspect` 由 UI 标注「待核对」）。
    ///
    /// 为什么与 [`Self::known_nature`] 分开：`known_nature` 是「可当结论」的口径，
    /// 展示口径要能把待核对值也上屏（否则 Android 端只能拿 `rawNature` 自己查表，
    /// 违反 L1-016 单点）；性格名一律经 `lineup-code` 单一表换算。
    pub fn display_nature_id(&self) -> Option<u64> {
        match self.nature_confidence() {
            NatureConfidence::Known | NatureConfidence::Suspect => {
                self.raw_nature.filter(|id| (1..=NATURE_ID_MAX).contains(id))
            }
            NatureConfidence::Unknown => None,
        }
    }

    /// 性格可信度（三态）。
    ///
    /// `f7 == 30` 的分档依据见 [`Self::known_nature`] 的注释；`Suspect` 只对变种产出，
    /// 因为普通野怪的 30 已有 165 只抓捕对齐的强证据（占位）。
    pub fn nature_confidence(&self) -> NatureConfidence {
        match self.raw_nature.filter(|id| (1..=NATURE_ID_MAX).contains(id)) {
            None => NatureConfidence::Unknown,
            Some(NATURE_PLACEHOLDER) => {
                if self.variant {
                    NatureConfidence::Suspect
                } else {
                    NatureConfidence::Unknown
                }
            }
            Some(_) => NatureConfidence::Known,
        }
    }

    /// 性格未定/待核对的原因（机读码，UI 负责文案）。
    pub fn nature_reason(&self) -> Option<&'static str> {
        match self.nature_confidence() {
            NatureConfidence::Known => None,
            // 变种 + 30：值是「踏实」但无法区分占位/真值 ⇒ 待核对（2026-11-26 登记）。
            NatureConfidence::Suspect => Some("variant_unverified"),
            NatureConfidence::Unknown if self.variant => Some("variant_placeholder"),
            NatureConfidence::Unknown => Some("wild_placeholder"),
        }
    }

    /// 展示名：帧内名优先，否则图鉴名（多形态附形态名）；都没有 = `None`，由 UI 显示编号。
    pub fn display_name(&self) -> Option<String> {
        if let Some(name) = &self.frame_name {
            return Some(name.clone());
        }
        let (pet, form, _) = pet_conf_name(self.conf_id?)?;
        Some(match form.filter(|f| !f.is_empty()) {
            Some(form) => format!("{pet}（{form}）"),
            None => pet,
        })
    }

    /// 同一只的身体指纹（抓捕前后、揭示前后都不变）。
    fn body(&self) -> (Option<u64>, Option<u64>, Option<i64>) {
        (self.height_cm, self.weight_g, self.voice)
    }

    /// 按形态区间补身高/体重百分位（协议单位：cm / g，与 `pet_conf_names.json` 同单位）。
    ///
    /// 区间缺失 ⇒ 保持 `None`（不猜）；实测值出界（变异体型实测 266cm > 翼龙上限 199）
    /// ⇒ 截断到 0/100 并在 UI 侧原样显示实测值，避免把「超纲」伪装成普通百分位。
    fn with_size_percent(mut self) -> Self {
        let Some((height_min, height_max, weight_min, weight_max)) = self.conf_id.and_then(pet_conf_ranges)
        else {
            return self;
        };
        self.height_percent = self
            .height_cm
            .map(|v| v as f64)
            .and_then(|v| percent_of(v, height_min, height_max));
        self.weight_percent = self
            .weight_g
            .map(|v| v as f64)
            .and_then(|v| percent_of(v, weight_min, weight_max));
        self
    }
}

/// 深度扫描任意帧里的精灵节点（用于「抓后核对」：`0x0243` 获得精灵 / `0x0102` 详细数据）。
///
/// 与 [`extract_wild_units`] 的区别：不限定 `gid == 0`，也不依赖 `0x1316/0x131a` 的固定嵌套；
/// 判定形状 = 带图鉴号（`f15` 合理区间）+ 等级（`f10`）的节点。用于离线/日志核对，
/// **不产生上屏事件**。
pub fn extract_pet_nodes(payload: &[u8]) -> Vec<WildUnit> {
    let mut found = Vec::new();
    scan_pet_nodes(payload, MAX_SCAN_DEPTH, &mut found);
    found
}

const MAX_SCAN_DEPTH: i32 = 12;

fn scan_pet_nodes(data: &[u8], depth: i32, out: &mut Vec<WildUnit>) {
    if depth < 0 || data.is_empty() || out.len() >= 256 {
        return;
    }
    let Ok(walk) = walk_proto(data, 0, data.len()) else {
        return;
    };
    let mut node: HashMap<u32, &WireValue> = HashMap::new();
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        node.entry(field.0).or_insert(value);
    }
    let base = match node.get(&CREATURE_CONF) {
        Some(WireValue::Varint(n)) => Some(trunc_u64(*n)),
        _ => None,
    };
    if let Some(base) = base.filter(|b| (1000..100_000).contains(b)) {
        if node.contains_key(&CREATURE_LEVEL) {
            let varint = |want: u32| match node.get(&want) {
                Some(WireValue::Varint(n)) => Some(trunc_u64(*n)),
                _ => None,
            };
            let blood = varint(CREATURE_BLOOD);
            let mutation = varint(CREATURE_MUTATION);
            out.push(WildUnit {
                frame_name: first_name(data),
                conf_id: Some(base),
                level: varint(CREATURE_LEVEL),
                raw_nature: varint(CREATURE_NATURE),
                encounter: false,
                variant: matches!(blood, Some(BLOOD_POLLUTED | BLOOD_STRANGE))
                    || mutation.is_some_and(|value| value != 0),
                mutation,
                blood,
                changed_pos: varint(CREATURE_CHANGED_POS),
                changed_neg: varint(CREATURE_CHANGED_NEG),
                height_cm: varint(CREATURE_HEIGHT),
                weight_g: varint(CREATURE_WEIGHT),
                voice: varint(CREATURE_VOICE).map(|v| v as i64),
                max_hp: None,
                gid: varint(CREATURE_GID),
                gender: first_varint(data, CREATURE_GENDER),
                height_percent: None,
                weight_percent: None,
            }
            .with_size_percent());
            return;
        }
    }
    for (field, value) in walk.fields.iter().zip(walk.values.iter()) {
        if field.1 == crate::WIRE_LENGTH_DELIMITED {
            if let WireValue::Bytes(raw) = value {
                if raw.len() >= 8 {
                    scan_pet_nodes(raw, depth - 1, out);
                }
            }
        }
    }
}

/// 从 `0x1316` / `0x131a` 帧体抽出野怪单位；其余帧或无野怪 ⇒ 空列表。
pub fn extract_wild_units(payload: &[u8], msg_type: Option<u16>) -> Vec<WildUnit> {
    let mut wrappers = Vec::new();
    match msg_type {
        Some(LINEUP_MSG_TYPE) => {
            for entity in children(payload, 6) {
                for side in children(&entity, 6) {
                    wrappers.extend(children(&side, 2));
                }
            }
        }
        Some(TURN_MSG_TYPE) => {
            for root in children(payload, 3) {
                for item in children(&root, 2) {
                    for pool in children(&item, 44) {
                        for container in children(&pool, 8) {
                            wrappers.extend(children(&container, 3));
                        }
                    }
                }
            }
        }
        _ => {}
    }
    wrappers.iter().filter_map(|wrapper| parse_wild_wrapper(wrapper)).collect()
}

/// 把「当前」与「上一只」合成跨端 JSON：`{"current":[..],"previous":[..]}`。
///
/// 用户口径（2026-11-06）：「抓完直接隐藏了，我需要能够验证，所以呈现上一只的会好一点」
/// —— 抓到后战斗结束、当前列表清空，但上一只必须留在卡上供核对。
pub fn wild_units_payload_json(current: &[WildUnit], previous: &[WildUnit]) -> String {
    serde_json::json!({
        "current": serde_json::from_str::<serde_json::Value>(&wild_units_json(current))
            .unwrap_or_else(|_| serde_json::Value::Array(Vec::new())),
        "previous": serde_json::from_str::<serde_json::Value>(&wild_units_json(previous))
            .unwrap_or_else(|_| serde_json::Value::Array(Vec::new())),
    })
    .to_string()
}

/// 用上一帧结果补粘性判定：同一只保留奇遇证据，其余字段以新帧为准（揭示后形态/血量会变）。
pub fn merge_wild_units(previous: &[WildUnit], next: Vec<WildUnit>) -> Vec<WildUnit> {
    next.into_iter()
        .map(|mut unit| {
            unit.encounter |= previous.iter().any(|old| old.encounter && old.body() == unit.body());
            unit
        })
        .collect()
}

/// 跨端 JSON 契约（camelCase）；`[]` = 当前没有野怪。
///
/// `natureId` / `natureName` 在 `known` 与 `suspect` 下都给值（`suspect` 由 UI 标注「待核对」），
/// `unknown` 才为 `null`；`natureState` = `known | suspect | unknown`，`natureReason` 为机读
/// 原因码（`variant_unverified` / `variant_placeholder` / `wild_placeholder`），`rawNature` 供取证对照。
pub fn wild_units_json(units: &[WildUnit]) -> String {
    let rows: Vec<serde_json::Value> = units
        .iter()
        .map(|unit| {
            let state = match unit.nature_confidence() {
                NatureConfidence::Known => "known",
                NatureConfidence::Suspect => "suspect",
                NatureConfidence::Unknown => "unknown",
            };
            serde_json::json!({
                "name": unit.display_name(),
                "confId": unit.conf_id,
                "level": unit.level,
                "natureId": unit.display_nature_id(),
                // 性格名与 id 同源（`lineup-code` 单一表）：两端不再各抄一张映射表（L1-016）。
                // `null` = 未定/表外，展示层必须按「未定」处理，禁止回落到占位数字。
                "natureName": unit
                    .display_nature_id()
                    .and_then(|id| loy_showdown_lineup_code::nature_id_to_name(id as i32)),
                "natureState": state,
                "natureReason": unit.nature_reason(),
                "rawNature": unit.raw_nature,
                "variant": unit.variant,
                "gender": unit.gender,
                "heightPercent": unit.height_percent,
                "weightPercent": unit.weight_percent,
                "mutation": unit.mutation,
                "blood": unit.blood,
                "heightCm": unit.height_cm,
                "weightG": unit.weight_g,
                "voice": unit.voice,
                "maxHp": unit.max_hp,
            })
        })
        .collect();
    serde_json::Value::Array(rows).to_string()
}

fn parse_wild_wrapper(wrapper: &[u8]) -> Option<WildUnit> {
    let creature = children(wrapper, WRAPPER_CREATURE).into_iter().next()?;
    if first_varint(&creature, CREATURE_GID).unwrap_or(0) != 0 {
        return None;
    }
    let conf_id = first_varint(&creature, CREATURE_CONF);
    conf_id?;
    let frame_name = first_name(&creature);
    let blood = first_varint(&creature, CREATURE_BLOOD);
    let masked = frame_name.is_some() && first_varint(&creature, CREATURE_NAME_SRC) == Some(NAME_SRC_FRAME);
    let encounter = masked || matches!(blood, Some(BLOOD_POLLUTED | BLOOD_STRANGE));
    let max_hp = children(wrapper, WRAPPER_STATE)
        .first()
        .and_then(|state| parse_battle_attr(state).get(ATTR_MAX_HP).copied());
    let variant = matches!(blood, Some(BLOOD_POLLUTED | BLOOD_STRANGE))
        || first_varint(&creature, CREATURE_MUTATION).is_some_and(|value| value != 0);
    Some(
        WildUnit {
            frame_name,
            conf_id,
            level: first_varint(&creature, CREATURE_LEVEL),
            raw_nature: first_varint(&creature, CREATURE_NATURE),
            encounter,
            variant,
            mutation: first_varint(&creature, CREATURE_MUTATION),
            blood,
            changed_pos: first_varint(&creature, CREATURE_CHANGED_POS),
            changed_neg: first_varint(&creature, CREATURE_CHANGED_NEG),
            height_cm: first_varint(&creature, CREATURE_HEIGHT),
            weight_g: first_varint(&creature, CREATURE_WEIGHT),
            voice: first_varint(&creature, CREATURE_VOICE).map(|v| v as i64),
            max_hp,
            gid: first_varint(&creature, CREATURE_GID),
            gender: first_varint(&creature, CREATURE_GENDER),
            height_percent: None,
            weight_percent: None,
        }
        .with_size_percent(),
    )
}

/// 值在 `[min, max]` 中的百分位（0..=100，四舍五入）；区间非法 ⇒ `None`。
fn percent_of(value: f64, min: f64, max: f64) -> Option<u8> {
    if !(max > min) {
        return None;
    }
    let pct = ((value - min) / (max - min) * 100.0).clamp(0.0, 100.0);
    Some(pct.round() as u8)
}

fn first_name(creature: &[u8]) -> Option<String> {
    let walk = walk_proto(creature, 0, creature.len()).ok()?;
    walk.fields.iter().zip(walk.values.iter()).find_map(|(field, value)| match value {
        WireValue::Bytes(raw) if field.0 == CREATURE_NAME => printable_name(raw),
        _ => None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(raw_nature: Option<u64>, encounter: bool) -> WildUnit {
        WildUnit {
            frame_name: None,
            conf_id: Some(3014),
            level: Some(38),
            raw_nature,
            encounter,
            variant: false,
            mutation: Some(0),
            blood: Some(6),
            changed_pos: Some(0),
            changed_neg: Some(0),
            height_cm: Some(72),
            weight_g: Some(45858),
            voice: Some(-49),
            max_hp: Some(164),
            gid: None,
            gender: Some(1),
            height_percent: None,
            weight_percent: None,
        }
    }

    #[test]
    fn placeholder_is_unknown_without_variant_evidence() {
        assert_eq!(unit(Some(30), false).known_nature(), None);
        assert_eq!(unit(Some(30), false).nature_reason(), Some("wild_placeholder"));
    }

    #[test]
    fn variant_placeholder_is_suspect_until_capture_check() {
        // 同一个「变种 + f7=30」有两个相互矛盾的实测：
        //   · 2026-11-06 真身聪明、卡显示踏实 ⇒ 30 是占位；
        //   · 2026-11-26 异色蟹蟹椰抓后真身踏实 ⇒ 30 是真值。
        // 帧内无法区分 ⇒ 给 Suspect（UI 展示「踏实（待核对）」），但绝不当 Known。
        let mut polluted = unit(Some(30), true);
        polluted.variant = true;
        polluted.blood = Some(23);
        assert_eq!(polluted.known_nature(), None, "待核对不是结论");
        assert_eq!(polluted.nature_confidence(), NatureConfidence::Suspect);
        assert_eq!(polluted.nature_reason(), Some("variant_unverified"));
        assert_eq!(polluted.display_nature_id(), Some(30), "待核对值仍要上屏");

        // 非 30 的变种值无任何反证（ADR-288 §一：奇遇刷出即固定）⇒ 采信。
        let mut colourful = unit(Some(11), true);
        colourful.variant = true;
        colourful.mutation = Some(4);
        assert_eq!(colourful.known_nature(), Some(11));
        assert_eq!(colourful.nature_confidence(), NatureConfidence::Known);
    }

    #[test]
    fn plain_wild_placeholder_stays_unknown() {
        // 普通野怪（非变种）的 30 有 165 只抓捕对齐的强证据（抓前恒 30、抓后随机）⇒ 不降级也不放开。
        let plain = unit(Some(30), false);
        assert_eq!(plain.nature_confidence(), NatureConfidence::Unknown);
        assert_eq!(plain.display_nature_id(), None);
        assert_eq!(plain.nature_reason(), Some("wild_placeholder"));
    }

    #[test]
    fn plain_non_placeholder_nature_is_known() {
        assert_eq!(unit(Some(26), false).known_nature(), Some(26));
        assert_eq!(unit(Some(26), false).nature_confidence(), NatureConfidence::Known);
    }

    #[test]
    fn missing_or_out_of_range_nature_is_unknown() {
        assert_eq!(unit(None, true).known_nature(), None);
        assert_eq!(unit(Some(0), true).known_nature(), None);
        assert_eq!(unit(Some(31), true).known_nature(), None);
    }

    #[test]
    fn encounter_evidence_sticks_only_to_the_same_body() {
        let previous = vec![unit(Some(30), true)];
        let revealed = merge_wild_units(&previous, vec![unit(Some(30), false)]);
        assert!(revealed[0].encounter, "同一身体指纹保留奇遇证据");

        let mut other = unit(Some(30), false);
        other.weight_g = Some(45859);
        let merged = merge_wild_units(&previous, vec![other]);
        assert!(!merged[0].encounter, "不同个体不继承奇遇判定");
    }

    #[test]
    fn json_contract_exposes_suspect_nature_value_and_name() {
        // 三端统一经契约拿名字（L1-016）：suspect 也要带 natureId/natureName，UI 只负责加「待核对」。
        let mut variant = unit(Some(30), true);
        variant.variant = true;
        variant.mutation = Some(4);
        let json: serde_json::Value =
            serde_json::from_str(&wild_units_json(&[variant])).expect("valid json");
        assert_eq!(json[0]["natureState"], "suspect");
        assert_eq!(json[0]["natureId"], 30);
        assert_eq!(json[0]["natureName"], "踏实");
        assert_eq!(json[0]["natureReason"], "variant_unverified");
        assert_eq!(json[0]["rawNature"], 30);
    }

    #[test]
    fn json_contract_keeps_plain_placeholder_null() {
        let json: serde_json::Value =
            serde_json::from_str(&wild_units_json(&[unit(Some(30), false)])).expect("valid json");
        assert_eq!(json[0]["natureState"], "unknown");
        assert_eq!(json[0]["natureId"], serde_json::Value::Null);
        assert_eq!(json[0]["natureName"], serde_json::Value::Null);
        assert_eq!(json[0]["natureReason"], "wild_placeholder");
    }

    #[test]
    fn empty_list_serializes_as_clear_signal() {
        assert_eq!(wild_units_json(&[]), "[]");
    }

    #[test]
    fn payload_keeps_current_and_previous_separately() {
        // ADR-291 §九：抓完/结算后 current 清空，previous 仍在（用户要求可核对上一只）。
        let json: serde_json::Value =
            serde_json::from_str(&wild_units_payload_json(&[], &[unit(Some(11), false)])).expect("json");
        assert!(json["current"].as_array().expect("array").is_empty());
        assert_eq!(json["previous"][0]["natureId"], 11);

        let json: serde_json::Value = serde_json::from_str(&wild_units_payload_json(
            &[unit(None, false)],
            &[unit(Some(26), false)],
        ))
        .expect("json");
        assert_eq!(json["current"][0]["natureId"], serde_json::Value::Null);
        assert_eq!(json["previous"][0]["natureId"], 26);
    }
}
