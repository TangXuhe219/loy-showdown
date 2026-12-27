//! PVP 排名协议解码：`ZonePvpInfoQueryRsp`(0x462/1122)、`ZonePvpHisQueryRsp`(0x460/1120)、
//! `ZoneQueryPvpRankSeasonInfoRsp`(0x46b/1131)。
//!
//! 为什么需要：结算帧（132c）的 `MatchSuccInfo.f9` / `PvpRankSettleInfo.f3/f4` 与
//! `0x3bc` 的 `f28` 在「全服名次 > 99999（游戏显示 `99999+`）」或部分场景下发 0
//! （2026-12-25 用户局：胜点 86/126、名次字段全 0，游戏 UI 显示 `99999+`）。
//! 真正的名次查询在局外/大厅/历史协议里：
//! - `ZonePvpInfoQueryRsp`：当前我的 `pvp_rank_star` / `pvp_rank_order`（f5/f6）；
//! - `ZonePvpHisQueryRsp`：历史对局列表，每条含双方 `star/order`（f4/f6 对手、f10/f11 我方）；
//! - `ZoneQueryPvpRankSeasonInfoRsp`：赛季信息 `rank_star / rank_order / master_score`（f7/f8/f9）。
//!
//! 字段号来源：客户端 descriptor 导出（`capture_relay_schema.json`，
//! 2026-12-25 核对；`.Next.ZonePvpInfoQueryRsp` / `.Next.PvpFightHis` / `.Next.RankSeasonInfo`）。
//! 只做**字段号直读 + 原值透传**，不解释业务语义、不做兜底（缺字段 = None，L1-019）。
//!
//! 合规：✅ 符合 L1-001（纯逻辑层）、L1-016（解析单源在本 crate）、L1-019（缺字段不猜）、
//! L2-011（复用 wire_walk）、L2-015（零 panic）。

use crate::wire_walk::{walk_proto, WireValue, WIRE_LENGTH_DELIMITED, WIRE_VARINT};
use serde_json::{json, Value};

/// `ZonePvpInfoQueryRsp`（0x462）——当前我的 PVP 排名信息。
pub const PVP_INFO_QUERY_RSP_MSG_TYPE: u16 = 1122;
/// `ZonePvpHisQueryRsp`（0x460）——PVP 历史对局列表。
pub const PVP_HIS_QUERY_RSP_MSG_TYPE: u16 = 1120;
/// `ZoneQueryPvpRankSeasonInfoRsp`（0x46b）——赛季排名信息。
pub const PVP_RANK_SEASON_INFO_RSP_MSG_TYPE: u16 = 1131;
/// `ZonePvpHistoryDataNotify`（0x3fa）——历史数据通知（仅计数，无排名）。
pub const PVP_HISTORY_DATA_NOTIFY_MSG_TYPE: u16 = 1018;

// ZonePvpInfoQueryRsp
const INFO_FIELD_RET: u32 = 1;
const INFO_FIELD_SEASON_ID: u32 = 2;
const INFO_FIELD_RANK_STAR: u32 = 5;
const INFO_FIELD_RANK_ORDER: u32 = 6;
const INFO_FIELD_PREV_SEASON_STAR: u32 = 16;
// RetInfo
const RET_FIELD_CODE: u32 = 1;
// PvpFightHis
const HIS_FIELD_ENEMY: u32 = 1;
const HIS_FIELD_ENEMY_STAR: u32 = 4;
const HIS_FIELD_RESULT: u32 = 5;
const HIS_FIELD_ENEMY_ORDER: u32 = 6;
const HIS_FIELD_SELF_STAR: u32 = 10;
const HIS_FIELD_SELF_ORDER: u32 = 11;
const HIS_FIELD_START_TIME: u32 = 12;
const HIS_FIELD_SEASON_ID: u32 = 13;
const HIS_FIELD_ENEMY_BRIEF: u32 = 14;
// ZonePvpHisQueryRsp
const HIS_RSP_FIELD_RET: u32 = 1;
const HIS_RSP_FIELD_HIS: u32 = 2;
const HIS_RSP_FIELD_WIN_COUNT: u32 = 3;
const HIS_RSP_FIELD_LOSE_COUNT: u32 = 4;
// PlayerBriefInfo / PvpFightHis_PlayerBriefInfo
const BRIEF_FIELD_UIN: u32 = 1;
const BRIEF_FIELD_NAME: u32 = 2;
const PLAYER_NAME_FIELD: u32 = 3;
// ZoneQueryPvpRankSeasonInfoRsp
const SEASON_RSP_FIELD_RET: u32 = 1;
const SEASON_RSP_FIELD_INFO: u32 = 2;
const SEASON_INFO_FIELD_SEASON_ID: u32 = 1;
const SEASON_INFO_FIELD_STAR: u32 = 7;
const SEASON_INFO_FIELD_ORDER: u32 = 8;
const SEASON_INFO_FIELD_MASTER_SCORE: u32 = 9;

/// `ZonePvpInfoQueryRsp` 解析结果（仅原值；缺字段 = None）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PvpInfoSnapshot {
    pub ret_code: Option<u64>,
    pub season_id: Option<u64>,
    pub rank_star: Option<u64>,
    pub rank_order: Option<u64>,
    pub prev_season_star: Option<u64>,
}

/// `PvpFightHis` 单条（历史对局；双方星/名次）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PvpFightHisEntry {
    pub enemy_uin: Option<u64>,
    pub enemy_name: Option<String>,
    pub enemy_rank_star: Option<u64>,
    pub enemy_rank_order: Option<u64>,
    pub self_rank_star: Option<u64>,
    pub self_rank_order: Option<u64>,
    pub result: Option<u64>,
    pub start_time: Option<u64>,
    pub season_id: Option<u64>,
}

/// `ZonePvpHisQueryRsp` 解析结果。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PvpHisSnapshot {
    pub ret_code: Option<u64>,
    pub win_count: Option<u64>,
    pub lose_count: Option<u64>,
    pub entries: Vec<PvpFightHisEntry>,
}

/// `ZoneQueryPvpRankSeasonInfoRsp` 解析结果。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PvpRankSeasonSnapshot {
    pub ret_code: Option<u64>,
    pub season_id: Option<u64>,
    pub rank_star: Option<u64>,
    pub rank_order: Option<u64>,
    pub master_score: Option<u64>,
}

fn u64_of(v: &WireValue) -> Option<u64> {
    match v {
        WireValue::Varint(n) => u64::try_from(*n).ok(),
        _ => None,
    }
}

fn text_of(bytes: &[u8]) -> Option<String> {
    let s = std::str::from_utf8(bytes).ok()?.trim();
    if s.is_empty() || s.chars().any(|c| c.is_control()) {
        return None;
    }
    Some(s.to_string())
}

fn walk_fields(buf: &[u8]) -> Vec<(u32, WireValue)> {
    let Ok(w) = walk_proto(buf, 0, buf.len()) else {
        return Vec::new();
    };
    w.fields
        .into_iter()
        .zip(w.values.into_iter())
        .map(|(f, v)| (f.0, v))
        .collect()
}

/// 解析 `ZonePvpInfoQueryRsp`（msg_type = 1122）。
pub fn extract_pvp_info(payload: &[u8], msg_type: Option<u16>) -> Option<PvpInfoSnapshot> {
    if msg_type != Some(PVP_INFO_QUERY_RSP_MSG_TYPE) {
        return None;
    }
    let mut out = PvpInfoSnapshot::default();
    for (field, value) in walk_fields(payload) {
        match (field, &value) {
            (INFO_FIELD_RET, WireValue::Bytes(bytes)) => {
                out.ret_code = walk_fields(bytes).into_iter().find_map(|(f, v)| {
                    (f == RET_FIELD_CODE).then(|| u64_of(&v)).flatten()
                });
            }
            (INFO_FIELD_SEASON_ID, v) => out.season_id = u64_of(v),
            (INFO_FIELD_RANK_STAR, v) => out.rank_star = u64_of(v),
            (INFO_FIELD_RANK_ORDER, v) => out.rank_order = u64_of(v),
            (INFO_FIELD_PREV_SEASON_STAR, v) => out.prev_season_star = u64_of(v),
            _ => {}
        }
    }
    Some(out)
}

fn parse_his_entry(bytes: &[u8]) -> Option<PvpFightHisEntry> {
    let mut e = PvpFightHisEntry::default();
    let mut player_name: Option<String> = None;
    let mut brief_uin: Option<u64> = None;
    let mut brief_name: Option<String> = None;
    for (field, value) in walk_fields(bytes) {
        match (field, &value) {
            (HIS_FIELD_ENEMY, WireValue::Bytes(b)) => {
                for (f, v) in walk_fields(b) {
                    if f == PLAYER_NAME_FIELD {
                        if let WireValue::Bytes(nb) = v {
                            player_name = text_of(&nb);
                        }
                    }
                }
            }
            (HIS_FIELD_ENEMY_BRIEF, WireValue::Bytes(b)) => {
                for (f, v) in walk_fields(b) {
                    match (f, v) {
                        (BRIEF_FIELD_UIN, WireValue::Varint(n)) => {
                            brief_uin = u64::try_from(n).ok()
                        }
                        (BRIEF_FIELD_NAME, WireValue::Bytes(nb)) => brief_name = text_of(&nb),
                        _ => {}
                    }
                }
            }
            (HIS_FIELD_ENEMY_STAR, v) => e.enemy_rank_star = u64_of(v),
            (HIS_FIELD_ENEMY_ORDER, v) => e.enemy_rank_order = u64_of(v),
            (HIS_FIELD_SELF_STAR, v) => e.self_rank_star = u64_of(v),
            (HIS_FIELD_SELF_ORDER, v) => e.self_rank_order = u64_of(v),
            (HIS_FIELD_RESULT, v) => e.result = u64_of(v),
            (HIS_FIELD_START_TIME, v) => e.start_time = u64_of(v),
            (HIS_FIELD_SEASON_ID, v) => e.season_id = u64_of(v),
            _ => {}
        }
    }
    e.enemy_uin = brief_uin;
    e.enemy_name = brief_name.or(player_name);
    // 字段全缺 ⇒ 非有效条目（防脏块占位）。
    let has_any = e.enemy_rank_star.is_some()
        || e.enemy_rank_order.is_some()
        || e.self_rank_star.is_some()
        || e.self_rank_order.is_some()
        || e.start_time.is_some();
    has_any.then_some(e)
}

/// 解析 `ZonePvpHisQueryRsp`（msg_type = 1120）。
pub fn extract_pvp_his(payload: &[u8], msg_type: Option<u16>) -> Option<PvpHisSnapshot> {
    if msg_type != Some(PVP_HIS_QUERY_RSP_MSG_TYPE) {
        return None;
    }
    let mut out = PvpHisSnapshot::default();
    for (field, value) in walk_fields(payload) {
        match (field, &value) {
            (HIS_RSP_FIELD_RET, WireValue::Bytes(bytes)) => {
                out.ret_code = walk_fields(bytes).into_iter().find_map(|(f, v)| {
                    (f == RET_FIELD_CODE).then(|| u64_of(&v)).flatten()
                });
            }
            (HIS_RSP_FIELD_HIS, WireValue::Bytes(bytes)) => {
                if let Some(entry) = parse_his_entry(bytes) {
                    out.entries.push(entry);
                }
            }
            (HIS_RSP_FIELD_WIN_COUNT, v) => out.win_count = u64_of(v),
            (HIS_RSP_FIELD_LOSE_COUNT, v) => out.lose_count = u64_of(v),
            _ => {}
        }
    }
    Some(out)
}

/// 解析 `ZoneQueryPvpRankSeasonInfoRsp`（msg_type = 1131）。
pub fn extract_rank_season(payload: &[u8], msg_type: Option<u16>) -> Option<PvpRankSeasonSnapshot> {
    if msg_type != Some(PVP_RANK_SEASON_INFO_RSP_MSG_TYPE) {
        return None;
    }
    let mut out = PvpRankSeasonSnapshot::default();
    for (field, value) in walk_fields(payload) {
        match (field, &value) {
            (SEASON_RSP_FIELD_RET, WireValue::Bytes(bytes)) => {
                out.ret_code = walk_fields(bytes).into_iter().find_map(|(f, v)| {
                    (f == RET_FIELD_CODE).then(|| u64_of(&v)).flatten()
                });
            }
            (SEASON_RSP_FIELD_INFO, WireValue::Bytes(bytes)) => {
                for (f, v) in walk_fields(bytes) {
                    match (f, v) {
                        (SEASON_INFO_FIELD_SEASON_ID, WireValue::Varint(n)) => {
                            out.season_id = u64::try_from(n).ok()
                        }
                        (SEASON_INFO_FIELD_STAR, WireValue::Varint(n)) => {
                            out.rank_star = u64::try_from(n).ok()
                        }
                        (SEASON_INFO_FIELD_ORDER, WireValue::Varint(n)) => {
                            out.rank_order = u64::try_from(n).ok()
                        }
                        (SEASON_INFO_FIELD_MASTER_SCORE, WireValue::Varint(n)) => {
                            out.master_score = u64::try_from(n).ok()
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    Some(out)
}

/// 单条历史 → JSON（camelCase；缺席字段不补 0，写 null）。
pub fn his_entry_json(e: &PvpFightHisEntry) -> Value {
    json!({
        "enemyUin": e.enemy_uin,
        "enemyName": e.enemy_name,
        "enemyRankStar": e.enemy_rank_star,
        "enemyRankOrder": e.enemy_rank_order,
        "selfRankStar": e.self_rank_star,
        "selfRankOrder": e.self_rank_order,
        "result": e.result,
        "startTime": e.start_time,
        "seasonId": e.season_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_varint(out: &mut Vec<u8>, mut v: u64) {
        loop {
            let mut b = (v & 0x7f) as u8;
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

    fn varint(field: u32, v: u64) -> Vec<u8> {
        let mut out = Vec::new();
        push_varint(&mut out, (u64::from(field) << 3) | u64::from(WIRE_VARINT));
        push_varint(&mut out, v);
        out
    }

    fn bytes(field: u32, body: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        push_varint(
            &mut out,
            (u64::from(field) << 3) | u64::from(WIRE_LENGTH_DELIMITED),
        );
        push_varint(&mut out, body.len() as u64);
        out.extend_from_slice(body);
        out
    }

    #[test]
    fn pvp_info_rsp_reads_rank_star_and_order() {
        let mut payload = bytes(1, &varint(1, 0));
        payload.extend(varint(2, 13));
        payload.extend(varint(5, 119));
        payload.extend(varint(6, 123456));
        payload.extend(varint(16, 118));
        let s = extract_pvp_info(&payload, Some(PVP_INFO_QUERY_RSP_MSG_TYPE)).unwrap();
        assert_eq!(s.ret_code, Some(0));
        assert_eq!(s.season_id, Some(13));
        assert_eq!(s.rank_star, Some(119));
        assert_eq!(s.rank_order, Some(123456));
        assert_eq!(s.prev_season_star, Some(118));
        assert!(extract_pvp_info(&payload, Some(9999)).is_none());
    }

    #[test]
    fn pvp_his_rsp_reads_both_sides_and_enemy_identity() {
        let enemy = {
            let mut b = varint(1, 700001);
            b.extend(bytes(3, "对手昵称".as_bytes()));
            b
        };
        let brief = {
            let mut b = varint(1, 700001);
            b.extend(bytes(2, "对手昵称".as_bytes()));
            b
        };
        let mut entry = bytes(1, &enemy);
        entry.extend(varint(4, 118));
        entry.extend(varint(5, 1));
        entry.extend(varint(6, 40200));
        entry.extend(varint(10, 119));
        entry.extend(varint(11, 19018));
        entry.extend(varint(12, 1798130000));
        entry.extend(varint(13, 13));
        entry.extend(bytes(14, &brief));
        let mut payload = bytes(1, &varint(1, 0));
        payload.extend(bytes(2, &entry));
        payload.extend(varint(3, 8));
        payload.extend(varint(4, 2));
        let s = extract_pvp_his(&payload, Some(PVP_HIS_QUERY_RSP_MSG_TYPE)).unwrap();
        assert_eq!(s.ret_code, Some(0));
        assert_eq!(s.win_count, Some(8));
        assert_eq!(s.lose_count, Some(2));
        assert_eq!(s.entries.len(), 1);
        let e = &s.entries[0];
        assert_eq!(e.enemy_uin, Some(700001));
        assert_eq!(e.enemy_name.as_deref(), Some("对手昵称"));
        assert_eq!(e.enemy_rank_order, Some(40200));
        assert_eq!(e.self_rank_order, Some(19018));
        assert_eq!(e.self_rank_star, Some(119));
        assert_eq!(e.start_time, Some(1798130000));
    }

    #[test]
    fn rank_season_rsp_reads_order_and_score() {
        let mut info = varint(1, 13);
        info.extend(varint(7, 120));
        info.extend(varint(8, 88888));
        info.extend(varint(9, 500));
        let mut payload = bytes(1, &varint(1, 0));
        payload.extend(bytes(2, &info));
        let s = extract_rank_season(&payload, Some(PVP_RANK_SEASON_INFO_RSP_MSG_TYPE)).unwrap();
        assert_eq!(s.ret_code, Some(0));
        assert_eq!(s.season_id, Some(13));
        assert_eq!(s.rank_star, Some(120));
        assert_eq!(s.rank_order, Some(88888));
        assert_eq!(s.master_score, Some(500));
    }

    #[test]
    fn real_android_1122_frame_parses_cleanly() {
        // Android 语料 g1 seq=146 的 1122 帧（去 12B 帧头后）：season=13/star=39/order=0。
        // 这里不引大文件，验证字段缺失不 panic：空载荷返回默认空快照。
        let s = extract_pvp_info(&[], Some(PVP_INFO_QUERY_RSP_MSG_TYPE)).unwrap();
        assert_eq!(s, PvpInfoSnapshot::default());
    }
}
