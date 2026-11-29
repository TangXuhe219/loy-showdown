//! 报文方向标签（与 `tools/protocol/crypto.py` 的 `DIR_*` 同义）。
//!
//! **方向由调用方显式给定**（实测口径）：本 crate 无「哪边是本机」的概念，
//! 也不从帧内容反推方向（用 s2c 判据反推方向会变成循环论证，L1-019）。

use std::fmt;

use serde::{Deserialize, Serialize};

/// 报文方向：`S2c`（服务端→客户端）/ `C2s`（客户端→服务端）/ `Unknown`（未知）。
///
/// `serde` 取值与 [`Direction::code`] 逐字一致（`s2c` / `c2s` / `unknown`）：
/// ADR-308 语料层 B 直接复用本枚举，**不再定义第二套方向枚举**（L1-016）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    /// 服务端 → 客户端。
    S2c,
    /// 客户端 → 服务端。
    C2s,
    /// 方向未知：解析层按判据显式判定并记录所用判据，**禁止静默套用某一方向**。
    Unknown,
}

impl Direction {
    /// 三个标签（固定顺序，供统计容器按方向建表）。
    pub const ALL: [Direction; 3] = [Direction::C2s, Direction::S2c, Direction::Unknown];

    /// 契约取值（跨端 / 跨工具统一口径，改则升版本）。
    pub fn code(self) -> &'static str {
        match self {
            Direction::S2c => "s2c",
            Direction::C2s => "c2s",
            Direction::Unknown => "unknown",
        }
    }

    /// 中文标签（仅用于诊断输出，不参与契约比对）。
    pub fn label(self) -> &'static str {
        match self {
            Direction::S2c => "s2c（服务端→客户端）",
            Direction::C2s => "c2s（客户端→服务端）",
            Direction::Unknown => "方向未知",
        }
    }

    /// 契约取值 → 枚举；非法取值返回 `None`（**不用默认值兜底**，L1-019）。
    pub fn from_code(code: &str) -> Option<Direction> {
        match code {
            "s2c" => Some(Direction::S2c),
            "c2s" => Some(Direction::C2s),
            "unknown" => Some(Direction::Unknown),
            _ => None,
        }
    }
}

impl fmt::Display for Direction {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}
