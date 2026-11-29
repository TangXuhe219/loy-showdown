//! 游戏内「羁绊排行」协议解码（`ZoneGetRankUserListRsp` = 0x0492，ADR-384/ADR-385）。
//!
//! 为什么手写而不是 codegen：客户端 `all.pb` 只有 `RankboardKey{rank_type, rank_id}`，
//! **族系 id 是 schema 外的第 3 个字段**；全量 protobuf codegen 只为一个消息不值当。
//! 这里按字段号直读（与 Python `tools/protocol/rank_dump.py`、Android `familyOf` 同口径），
//! 单测用**手工构造的字节**（不含任何玩家数据），并由 battle-server 的集成测试覆盖真实快照路径。
//!
//! 字段结构（来自客户端 descriptor，2026-11-22 核对）：
//! ```text
//! ZoneGetRankUserListRsp
//!   1 ret_info(msg)   2 key(msg: 1 rank_type, 2 rank_id, 3 family_id[schema 外]) 
//!   3 view_count(u64) 4 rank_user_list(repeated CSRankUser)
//! CSRankUser: 1 rank(u64)  2 user_info(msg)
//! RankUserInfo: 1 info_id(u64) 2 score(u32) 3 sort_field1 4 sort_field2 … 8 ext_data
//! RankExtData: 1 base_data(msg)
//! BaseRankExtData: 1 game_app_id(str) 3 openid(str) 4 name(str) 5 level(u32) 6 card_icon_selected(u32)
//! ```
//!
//! ✅ 符合 L1-016（解码实现单源在本 crate；服务端/Android 共用）、L2-015（零 panic，越界一律返回 None）。

/// 榜列表响应解码结果。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RankBoard {
    /// 族系 id（`key` 的第 3 个字段；schema 外字段，缺失时 None）。
    pub family_id: Option<i64>,
    /// 协议给出的上榜人数（服务端上限 100 ⇒ 语义「≥100」）。
    pub view_count: i64,
    pub entries: Vec<RankEntry>,
}

/// 单条上榜记录。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RankEntry {
    pub rank: i64,
    /// 游戏玩家 id（角色 id；改名不变，跨榜/跨期稳定键）。
    pub info_id: Option<u64>,
    pub score: i64,
    /// 副指标 1（榜单内实测为击杀数）。
    pub sort1: i64,
    /// 副指标 2（实测为场次）。
    pub sort2: i64,
    pub name: Option<String>,
    pub level: Option<i64>,
    pub card_icon: Option<i64>,
}

const WIRE_VARINT: u8 = 0;
const WIRE_LEN: u8 = 2;

fn read_varint(buf: &[u8], i: &mut usize) -> Option<u64> {
    let mut value: u64 = 0;
    let mut shift: u32 = 0;
    loop {
        let byte = *buf.get(*i)?;
        *i += 1;
        value |= u64::from(byte & 0x7F) << shift;
        if byte & 0x80 == 0 {
            return Some(value);
        }
        shift += 7;
        if shift > 63 {
            return None;
        }
    }
}

/// 遍历一层 protobuf 字段（**容错**）：`f(field_no, wire_type, varint_value, bytes_value)`。
///
/// 返回 `false` 表示中途遇到不可解析字节（截断 / 未知 wire / 组结束符）——
/// 此时**已回调的字段保留**，等价 Python `_parse_lenient` 的「最长可解析前缀」：
/// 榜响应体尾部带不定长尾块（随机填充），严格解析必然失败，不能因此丢整条榜。
fn walk<F: FnMut(u32, u8, u64, Option<&[u8]>)>(buf: &[u8], mut f: F) -> bool {
    let mut i = 0usize;
    while i < buf.len() {
        let Some(key) = read_varint(buf, &mut i) else {
            return false;
        };
        let field_no = (key >> 3) as u32;
        let wire = (key & 0x7) as u8;
        match wire {
            WIRE_VARINT => {
                let Some(v) = read_varint(buf, &mut i) else {
                    return false;
                };
                f(field_no, wire, v, None);
            }
            WIRE_LEN => {
                let Some(len) = read_varint(buf, &mut i) else {
                    return false;
                };
                let Ok(len) = usize::try_from(len) else {
                    return false;
                };
                let Some(end) = i.checked_add(len) else {
                    return false;
                };
                let Some(slice) = buf.get(i..end) else {
                    return false;
                };
                i = end;
                f(field_no, wire, 0, Some(slice));
            }
            1 => {
                let Some(next) = i.checked_add(8) else {
                    return false;
                };
                i = next;
            }
            5 => {
                let Some(next) = i.checked_add(4) else {
                    return false;
                };
                i = next;
            }
            _ => return false, // 组/未知 wire：停止（不猜）
        }
    }
    true
}

fn decode_entry(buf: &[u8]) -> RankEntry {
    let mut e = RankEntry::default();
    let _ = walk(buf, |no, wire, v, bytes| {
        if no == 1 && wire == WIRE_VARINT {
            e.rank = v as i64;
        } else if no == 2 {
            if let Some(info) = bytes {
                decode_user_info(info, &mut e);
            }
        }
    });
    e
}

fn decode_user_info(buf: &[u8], e: &mut RankEntry) {
    let _ = walk(buf, |no, wire, v, bytes| match (no, wire) {
        (1, WIRE_VARINT) => e.info_id = Some(v),
        (2, WIRE_VARINT) => e.score = v as i64,
        (3, WIRE_VARINT) => e.sort1 = v as i64,
        (4, WIRE_VARINT) => e.sort2 = v as i64,
        (8, WIRE_LEN) => {
            if let Some(ext) = bytes {
                decode_ext(ext, e);
            }
        }
        _ => {}
    });
}

fn decode_ext(buf: &[u8], e: &mut RankEntry) {
    let _ = walk(buf, |no, wire, _v, bytes| {
        if no == 1 && wire == WIRE_LEN {
            if let Some(base) = bytes {
                decode_base(base, e);
            }
        }
    });
}

fn decode_base(buf: &[u8], e: &mut RankEntry) {
    let _ = walk(buf, |no, wire, v, bytes| match (no, wire) {
        (4, WIRE_LEN) => {
            if let Some(b) = bytes {
                e.name = String::from_utf8(b.to_vec()).ok();
            }
        }
        (5, WIRE_VARINT) => e.level = Some(v as i64),
        (6, WIRE_VARINT) => e.card_icon = Some(v as i64),
        _ => {}
    });
}

/// 解码 `ZoneGetRankUserListRsp` 的**消息体**（已去掉 TGCP 头与 tsf4g 尾块）。
///
/// 返回 `None` 只在「整体结构无法解析」时（截断/未知 wire）；条目级字段缺失按 `None` 保留，
/// 不填默认值冒充真值（L1-019）。
pub fn decode_rank_list_response(body: &[u8]) -> Option<RankBoard> {
    let mut board = RankBoard::default();
    let mut saw_key = false;
    let _consumed_all = walk(body, |no, wire, v, bytes| match (no, wire) {
        (2, WIRE_LEN) => {
            saw_key = true;
            if let Some(key) = bytes {
                let mut family: Option<i64> = None;
                let mut rank_id: Option<i64> = None;
                let _ = walk(key, |kno, kwire, kv, _kb| {
                    if kwire != WIRE_VARINT {
                        return;
                    }
                    match kno {
                        2 => rank_id = Some(kv as i64),
                        // schema 外字段：族系 id（全服榜=100000 之外的族系编号）
                        3 => family = Some(kv as i64),
                        _ => {}
                    }
                });
                if family.is_some() {
                    board.family_id = family;
                } else if rank_id.is_some() {
                    // 没有族系字段（非羁绊榜调用）⇒ 不当作榜数据
                    board.family_id = None;
                }
            }
        }
        // 只看**第一条 entry 之前**的 field 3：尾块随机字节可能被解析成合法字段 3，
        // 早期因此读出过 view_count=187,782,571（Python 侧同坑，口径一致）
        (3, WIRE_VARINT) if board.entries.is_empty() => board.view_count = v as i64,
        (4, WIRE_LEN) => {
            if let Some(row) = bytes {
                board.entries.push(decode_entry(row));
            }
        }
        _ => {}
    });
    if !saw_key && board.view_count == 0 && board.entries.is_empty() {
        return None;
    }
    board.entries.sort_by_key(|e| e.rank);
    Some(board)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn varint(mut v: u64) -> Vec<u8> {
        let mut out = Vec::new();
        loop {
            let mut byte = (v & 0x7F) as u8;
            v >>= 7;
            if v != 0 {
                byte |= 0x80;
            }
            out.push(byte);
            if v == 0 {
                return out;
            }
        }
    }

    fn field_varint(no: u32, v: u64) -> Vec<u8> {
        let mut out = varint(u64::from(no) << 3); // wire 0
        out.extend(varint(v));
        out
    }

    fn field_bytes(no: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = varint((u64::from(no) << 3) | 2);
        out.extend(varint(payload.len() as u64));
        out.extend_from_slice(payload);
        out
    }

    /// 构造一条 `RankUserInfo`（含 ext_data.base_data）。
    fn user_info(info_id: u64, score: u64, sort1: u64, sort2: u64, name: &str, level: u64) -> Vec<u8> {
        let base = [
            field_varint(5, level),
            field_bytes(4, name.as_bytes()),
            field_varint(6, 1001012),
        ]
        .concat();
        let ext = field_bytes(1, &base);
        [
            field_varint(1, info_id),
            field_varint(2, score),
            field_varint(3, sort1),
            field_varint(4, sort2),
            field_bytes(8, &ext),
        ]
        .concat()
    }

    fn entry(rank: u64, info_id: u64, score: u64, name: &str) -> Vec<u8> {
        [
            field_varint(1, rank),
            field_bytes(2, &user_info(info_id, score, 11, 22, name, 70)),
        ]
        .concat()
    }

    #[test]
    fn decodes_family_view_count_and_entries() {
        let key = [field_varint(1, 6), field_varint(2, 100000), field_varint(3, 141)].concat();
        let body = [
            field_bytes(2, &key),
            field_varint(3, 2),
            field_bytes(4, &entry(2, 100950120, 13571, "乙")),
            field_bytes(4, &entry(1, 872432298, 13884, "甲")),
        ]
        .concat();
        let board = decode_rank_list_response(&body).expect("可解码");
        assert_eq!(board.family_id, Some(141));
        assert_eq!(board.view_count, 2);
        assert_eq!(board.entries.len(), 2);
        // 条目按 rank 升序
        assert_eq!(board.entries[0].rank, 1);
        assert_eq!(board.entries[0].info_id, Some(872_432_298));
        assert_eq!(board.entries[0].score, 13_884);
        assert_eq!(board.entries[0].sort1, 11);
        assert_eq!(board.entries[0].sort2, 22);
        assert_eq!(board.entries[0].name.as_deref(), Some("甲"));
        assert_eq!(board.entries[0].level, Some(70));
        assert_eq!(board.entries[0].card_icon, Some(1_001_012));
        assert_eq!(board.entries[1].info_id, Some(100_950_120));
    }

    #[test]
    fn missing_family_field_is_none_not_guessed() {
        let key = [field_varint(1, 6), field_varint(2, 100000)].concat();
        let body = [field_bytes(2, &key), field_varint(3, 0)].concat();
        let board = decode_rank_list_response(&body).expect("可解码");
        assert_eq!(board.family_id, None, "没有族系字段不猜");
        assert_eq!(board.view_count, 0);
        assert!(board.entries.is_empty());
    }

    #[test]
    fn truncated_tail_keeps_parseable_prefix() {
        // 榜响应尾部有不定长尾块（随机填充）：**不能因整条解析失败就丢榜**，
        // 必须保留「最长可解析前缀」（与 Python `_parse_lenient` 同语义）。
        let key = [field_varint(1, 6), field_varint(3, 3)].concat();
        let good = entry(1, 1, 2, "甲");
        let mut body = [
            field_bytes(2, &key),
            field_varint(3, 1),
            field_bytes(4, &good),
            field_bytes(4, &good),
        ]
        .concat();
        body.extend_from_slice(&[0xFF, 0x0A, 0x7F]); // 尾块乱码：解析在此中断
        let board = decode_rank_list_response(&body).expect("前缀可解");
        assert_eq!(board.family_id, Some(3));
        assert_eq!(board.view_count, 1);
        assert!(board.entries.len() >= 1, "已解析的条目要保留");
    }

    #[test]
    fn garbage_after_entries_does_not_fake_view_count() {
        let key = [field_varint(3, 3)].concat();
        let mut body = [field_bytes(2, &key), field_varint(3, 1), field_bytes(4, &entry(1, 1, 2, "甲"))]
            .concat();
        // 尾块里的「字段 3 / varint」不得覆盖真实 view_count
        body.extend(varint((3u64 << 3) | 0));
        body.extend(varint(187_782_571));
        let board = decode_rank_list_response(&body).expect("前缀可解");
        assert_eq!(board.view_count, 1, "尾块伪造的 field3 不采纳");
    }

    #[test]
    fn entry_without_ext_data_keeps_name_none() {
        let info = [field_varint(1, 7), field_varint(2, 5000)].concat();
        let row = [field_varint(1, 1), field_bytes(2, &info)].concat();
        let key = [field_varint(3, 9)].concat();
        let body = [field_bytes(2, &key), field_bytes(4, &row)].concat();
        let board = decode_rank_list_response(&body).expect("可解码");
        assert_eq!(board.entries[0].info_id, Some(7));
        assert_eq!(board.entries[0].name, None, "缺名字不填占位");
        assert_eq!(board.entries[0].level, None);
    }
}
