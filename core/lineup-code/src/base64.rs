//! 自定义填充式 Base64 编解码（对齐 Kotlin `encodeFilledBase64` / `decodeFilledBase64`
//! 与 TS `encodeFilledBase64` / `decodeFilledBase64`，逐语义移植）。
//!
//! 编码规则（两端一致）：
//! - 数字按 64 进制**低位在前**取位 → **反转**为高位在前；
//! - 不足 `required_bits` 位时用 `~` 补齐（`~` = 填充符，解码时剥离尾部）；
//! - `+` → `-`、`/` → `_`（URL 安全替换，解码时还原）。
//!
//! 解码规则：先还原 `-`/`_`，再剥离**尾部** `~` 串，然后按高位在前累加
//! `num = num * 64 + pos`（Kotlin `Int` 溢出即环绕，本 crate 用 wrapping 算术同口径）；
//! 字符不在字母表内（含**中间**位置的 `~`）→ [`LineupCodeError::IllegalCharacter`]（ADR-063 D7）。

use crate::error::LineupCodeError;

/// 自定义 Base64 字母表（`A-Za-z0-9+/`，与两端字面量逐字一致）。
pub const BASE64_CHARS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// 填充符（`~`）。
pub const FILL_CHAR: char = '~';

/// 数字 → 指定长度的自定义 Base64 字符串。
///
/// # 负数口径（两端分歧的收敛点，见 ADR-064 报告「语义分歧 #2」）
///
/// TS 侧先 `Math.max(0, Math.floor(num))`（负数钳为 0 → 产出 `A~...`）；
/// Kotlin 侧负数不进入 `while (num > 0)` 循环 → 产出**全 `~`** 段。
/// 两者解码结果均为 `0`，但字面量不同。本 crate 取 **TS 口径（钳 0）**：`A` 是 0 的
/// 规范编码（两端 `num == 0` 分支即产出 `A` + 填充），全 `~` 属「空段」语义；
/// 且协议内所有字段均非负，该分支仅为防御。
///
/// 注意：`required_bits` 小于实际位数时**不截断**（与两端一致，返回完整数字段）。
pub fn encode_filled_base64(num: i32, required_bits: usize) -> String {
    let num = num.max(0);
    if num == 0 {
        let mut res = String::from("A");
        while res.len() < required_bits {
            res.push(FILL_CHAR);
        }
        return replace_chars(&res);
    }

    let mut digits = String::new();
    let mut rest = num;
    while rest > 0 {
        let remainder = (rest % 64) as usize;
        digits.push(BASE64_CHARS[remainder] as char);
        rest /= 64;
    }
    let mut res: String = digits.chars().rev().collect();
    while res.len() < required_bits {
        res.push(FILL_CHAR);
    }
    replace_chars(&res)
}

/// 自定义 Base64 字符串 → 数字。
///
/// - `-` → `+`、`_` → `/` 还原后解析（报错时回报**还原后**的字符，与 Kotlin 一致）；
/// - 尾部 `~` 串剥离（纯 `~` 串 → 0，合法的空段语义）；
/// - 其它任何不在字母表内的字符 → [`LineupCodeError::IllegalCharacter`]（ADR-063 D7，含具体字符）。
///
/// 溢出语义：累加按 `i32` wrapping（= Kotlin `Int` 环绕）。协议内最长段为 5 字符
/// （`64^5 < 2^31`，不会溢出），超长输入才可能环绕，与 Kotlin 一致（TS 用双精度不环绕，
/// 但仅超协议输入可达，属不可达分歧）。
pub fn decode_filled_base64(encoded_str: &str) -> Result<i32, LineupCodeError> {
    let restored: String = encoded_str
        .chars()
        .map(|c| match c {
            '-' => '+',
            '_' => '/',
            other => other,
        })
        .collect();
    // 等价于两端 `replace(Regex("~+$"), "")`：仅剥离尾部连续填充符。
    let body = restored.trim_end_matches(FILL_CHAR);

    let mut num: i32 = 0;
    for ch in body.chars() {
        let pos = BASE64_CHARS
            .iter()
            .position(|&b| b as char == ch)
            .ok_or(LineupCodeError::IllegalCharacter { ch })?;
        num = num.wrapping_mul(64).wrapping_add(pos as i32);
    }
    Ok(num)
}

/// 字符是否属于「自定义 Base64 字母表 ∪ 填充符 `~`」（即合法阵容码字符集）。
///
/// 注意 `-` / `_` 是 `+` / `/` 的**编码形态**（两端 `replaceChars` 产物），必须一并接受，
/// 否则真实阵容码（含 `-`）会被整码预扫误拒。
/// 用于整码预扫：合法字符**全部为 ASCII**，故可安全按字节切片（零 panic）。
pub fn is_alphabet_char(ch: char) -> bool {
    if !ch.is_ascii() {
        return false;
    }
    ch == FILL_CHAR
        || ch == '-'
        || ch == '_'
        || BASE64_CHARS.contains(&(ch as u8))
}

/// `+` → `-`、`/` → `_`（两端 `replaceChars`）。
fn replace_chars(str: &str) -> String {
    str.replace('+', "-").replace('/', "_")
}
