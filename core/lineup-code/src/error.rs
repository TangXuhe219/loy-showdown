//! 阵容码编解码错误类型（ADR-064 D1；L2-015 库侧统一 `thiserror`）。
//!
//! 文案与两端逐字对齐（ADR-063 D7 严格化后的口径）：
//! - Kotlin `LineupCode.kt::decodeFilledBase64` → `IllegalArgumentException("阵容码含非法字符: '$char'")`
//! - TS `lineupCodeCore.ts::decodeFilledBase64` → ``throw new Error(`阵容码含非法字符: '${c}'`)``
//!
//! 整码 API [`crate::decode_lineup_code`] 按两端语义把一切错误折叠为 `None`
//! （「阵容码格式无效」反馈链路，ADR-063 D7）；本类型只对**分段 API** 直接可见。

/// 阵容码编解码错误。
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum LineupCodeError {
    /// 字符不在自定义 Base64 字母表内（ADR-063 D7：不再静默返回 0，拒绝近似值流入下游，L1-019）。
    ///
    /// 文案含具体字符，与 Kotlin / TS 两端异常信息逐字一致。
    #[error("阵容码含非法字符: '{ch}'")]
    IllegalCharacter {
        /// 触发拒绝的原始字符（已还原 `-`→`+`、`_`→`/` 之前/之后的形态见 [`crate::decode_filled_base64`] 说明）。
        ch: char,
    },

    /// 段长度不足（仅**直接**调用 [`crate::decode_pet_info`] 等分段 API 时可能命中；
    /// 整码 API 在长度白名单阶段即拒绝，不会走到这里）。
    ///
    /// 两端 `substring` / `slice` 在同情形下会抛越界异常 / 产出残缺结果，本 crate 统一收敛为
    /// 显式错误（零 panic，FFI 边界安全）。
    #[error("阵容码段长度不足: {segment} 段至少需要 {expected} 字符，实际 {actual} 字符")]
    InvalidSegmentLength {
        /// 段名（`pet` = 35 字符精灵段，`attr` = 4 字符属性段）。
        segment: &'static str,
        /// 协议要求的字符数。
        expected: usize,
        /// 实际字符数。
        actual: usize,
    },
}
