//! `0x4013` 业务帧的解密与 trailer 校验 —— **公开版接口占位**。
//!
//! 公开版本**不随仓分发协议解密实现**（分组模式、IV 取法、会话密钥提取等），
//! 见根目录 `NOTICE.md`「协议解密实现」。本文件保留与私有发行版**同名同签名**的
//! 接口，使 `core/ffi`、`core/battle-server`、`core/boundary-common` 等消费者
//! 无需改动即可编译（L1-012 跨语言契约一致）。
//!
//! 公开版行为（**不静默降级**，L1-019）：
//! - [`decrypt_body`] / [`inspect_body`] 一律返回
//!   [`ProtocolWireError::UnsupportedProtocolCrypto`]，不产出明文、不返回假骨架；
//! - [`parse_key`] / [`verify_trailer`] 属纯文本解析与纯比较，不含协议算法，保持完整实现；
//! - 统计类型完整保留；公开版下其计数恒为 0，但可被消费者正常构造与展示。
//!
//! 私有发行版为完整实现；两者只在「能否解密」上不同，接口形态与出参结构一致。

use std::collections::BTreeMap;

use crate::direction::Direction;
use crate::error::ProtocolWireError;

// ---- 契约常量（消费方按名引用，值不变）----

/// 会话 key 长度。
pub const KEY_LEN: usize = 16;

/// 分组长度。
pub const BLOCK_LEN: usize = 16;

/// IV 长度。
pub const IV_LEN: usize = 16;

/// 可解密的最小 body 长度：IV + 至少一个分组。
pub const MIN_BODY_LEN: usize = IV_LEN + BLOCK_LEN;

/// 明文尾部标记（`tgcp` 骨架判据共用）。
pub const TRAILER: &[u8; 5] = b"tsf4g";

/// 尾部标记起算长度：明文倒数第 6 字节起算（末 1 字节不参与校验）。
pub const TRAILER_TAIL_LEN: usize = 6;

/// s2c 明文骨架判据 A（`tgcp` 共用）。
pub const S2C_HEAD_PREFIX: &[u8; 2] = b"\x00\x00";

/// s2c 明文骨架判据 B（`tgcp` 共用）。
pub const S2C_MAGIC: &[u8; 2] = b"\x55\xaa";

// ---- key 解析（纯文本解析，无协议算法）----

fn is_hex_ascii(byte: u8) -> bool {
    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || (b'A'..=b'F').contains(&byte)
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// 把 key 文本解析为 16 字节 key；解析不出即 `Err`（**不猜测**，L1-019）。
///
/// 两条确定性路径（不重叠，故无歧义）：
/// 1. **十六进制形态**：去掉 `0x` 前缀与所有空白后为纯 hex 且长度 = 32（16 字节）；
/// 2. **ASCII 形态**：否则若整串恰好 16 个可打印 ASCII 字符，按其字节取之；
/// 3. 两者都不满足 → `Err`，并说明两种合法形态。
pub fn parse_key(text: &str) -> Result<[u8; KEY_LEN], ProtocolWireError> {
    let raw = text.trim();
    // 按**字节**判 `0x` 前缀：非 ASCII 文本按字符边界切分会 panic（`raw[..2]` 不安全）。
    let raw_trimmed_bytes = raw.as_bytes();
    let without_prefix: &[u8] =
        if raw_trimmed_bytes.len() >= 2 && raw_trimmed_bytes[..2].eq_ignore_ascii_case(b"0x") {
            &raw_trimmed_bytes[2..]
        } else {
            raw_trimmed_bytes
        };
    let compact: Vec<u8> = without_prefix
        .iter()
        .copied()
        .filter(|byte| !byte.is_ascii_whitespace())
        .collect();
    if !compact.is_empty()
        && compact.len() == KEY_LEN * 2
        && compact.iter().all(|byte| is_hex_ascii(*byte))
    {
        let mut key = [0u8; KEY_LEN];
        for (index, slot) in key.iter_mut().enumerate() {
            let hi = hex_value(compact[index * 2]).unwrap_or(0);
            let lo = hex_value(compact[index * 2 + 1]).unwrap_or(0);
            *slot = (hi << 4) | lo;
        }
        return Ok(key);
    }

    let raw_bytes = raw.as_bytes();
    if !raw.is_ascii() {
        return Err(ProtocolWireError::InvalidKeyText {
            text: raw.to_string(),
        });
    }
    if raw_bytes.len() == KEY_LEN && raw_bytes.iter().all(|byte| (32..127).contains(byte)) {
        let mut key = [0u8; KEY_LEN];
        key.copy_from_slice(raw_bytes);
        return Ok(key);
    }

    Err(ProtocolWireError::InvalidKeyText {
        text: raw.to_string(),
    })
}

// ---- 单帧解密与结构校验（公开版：显式不支持）----

/// 解密一帧 `0x4013` 的 body。
///
/// **公开版不提供该实现**：key 长度非法时返回 [`ProtocolWireError::InvalidKeyLength`]
/// （参数错误照常报出），其余情况一律返回
/// [`ProtocolWireError::UnsupportedProtocolCrypto`] —— 不返回 `Ok(None)`、不产出明文，
/// 避免调用方把「公开版不支持」误读成「这帧数据不可解密」（L1-019）。
pub fn decrypt_body(body: &[u8], key: &[u8]) -> Result<Option<Vec<u8>>, ProtocolWireError> {
    if key.len() != KEY_LEN {
        return Err(ProtocolWireError::InvalidKeyLength { actual: key.len() });
    }
    let _ = body;
    Err(ProtocolWireError::UnsupportedProtocolCrypto)
}

/// TSF4G trailer 校验 —— 明文倒数第 6 至倒数第 2 字节是否为 [`TRAILER`]。
///
/// 纯比较，不含协议算法，公开版保持完整实现。明文短于 6 字节直接判 `false`。
pub fn verify_trailer(plaintext: &[u8]) -> bool {
    plaintext.len() >= TRAILER_TAIL_LEN
        && &plaintext[plaintext.len() - TRAILER_TAIL_LEN..plaintext.len() - 1] == TRAILER
}

/// 一帧解密后的骨架判据结果（只做结构比对，**不作语义解释**）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BodySkeleton {
    /// 解密得到的完整明文（含尾部 trailer，不剥离）。
    pub plaintext: Vec<u8>,
    /// trailer 判据是否命中。
    pub trailer_ok: bool,
    /// 头部两项判据 A 是否命中。
    pub head_prefix_ok: bool,
    /// 头部两项判据 B 是否命中。
    pub magic_ok: bool,
}

impl BodySkeleton {
    /// 三项全中（trailer + 头部两项）。
    pub fn s2c_skeleton_ok(&self) -> bool {
        self.trailer_ok && self.head_prefix_ok && self.magic_ok
    }

    /// 明文末字节的原值（明文为空时为 `None`，**不填 0**）。
    pub fn tail_byte(&self) -> Option<u8> {
        self.plaintext.last().copied()
    }
}

/// 解密 + 结构校验一步到位。
///
/// **公开版不提供该实现**，一律返回 [`ProtocolWireError::UnsupportedProtocolCrypto`]
/// （key 长度非法时仍返回 [`ProtocolWireError::InvalidKeyLength`]）。
pub fn inspect_body(body: &[u8], key: &[u8]) -> Result<Option<BodySkeleton>, ProtocolWireError> {
    let _ = decrypt_body(body, key)?;
    Err(ProtocolWireError::UnsupportedProtocolCrypto)
}

// ---- 统计聚合（按方向分别计数；纯数据，不做打印）----

/// 某一方向上的解密校验统计（**如实计数，禁止用 0 冒充未知**）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SkeletonTally {
    /// 该方向 `0x4013` 帧数。
    pub frames: usize,
    /// 长度不符、无法解密的帧数。
    pub shape_rejected: usize,
    /// trailer 命中帧数。
    pub trailer_ok: usize,
    /// 头部判据 A 命中帧数。
    pub head_prefix_ok: usize,
    /// 头部判据 B 命中帧数。
    pub magic_ok: usize,
    /// 三项全中帧数。
    pub skeleton_ok: usize,
    /// 明文末字节的原值分布（原值上报，语义未定）。
    pub tail_bytes: BTreeMap<u8, usize>,
}

impl SkeletonTally {
    /// 累加一帧（`None` 表示长度不符、不可解密）。
    pub fn add(&mut self, skeleton: Option<&BodySkeleton>) {
        self.frames += 1;
        let Some(skeleton) = skeleton else {
            self.shape_rejected += 1;
            return;
        };
        if skeleton.trailer_ok {
            self.trailer_ok += 1;
        }
        if skeleton.head_prefix_ok {
            self.head_prefix_ok += 1;
        }
        if skeleton.magic_ok {
            self.magic_ok += 1;
        }
        if skeleton.s2c_skeleton_ok() {
            self.skeleton_ok += 1;
        }
        if let Some(tail) = skeleton.tail_byte() {
            *self.tail_bytes.entry(tail).or_insert(0) += 1;
        }
    }

    /// 可解密帧数（= 帧数 − 长度不符）。
    pub fn decryptable(&self) -> usize {
        self.frames - self.shape_rejected
    }

    /// 一行原始计数（给诊断输出直接打印）。
    pub fn detail_line(&self) -> String {
        let decryptable = self.decryptable();
        format!(
            "trailer(tsf4g@len-6)={} / {}  T[0:2]=00 00 {} / {}  T[4:6]=55 aa {} / {}  三项全中={} / {}",
            self.trailer_ok,
            decryptable,
            self.head_prefix_ok,
            decryptable,
            self.magic_ok,
            decryptable,
            self.skeleton_ok,
            decryptable
        )
    }

    /// 本方向的校验结论（**只有三项全中才叫「通过」**，其余如实描述，L1-019）。
    pub fn conclusion(&self) -> String {
        let decryptable = self.decryptable();
        if self.frames == 0 {
            return "本方向无 0x4013 帧".to_string();
        }
        if decryptable == 0 {
            return format!(
                "全部不可解密（长度不符 {} / {}）",
                self.shape_rejected, self.frames
            );
        }
        if self.skeleton_ok == decryptable && self.shape_rejected == 0 {
            return "校验通过（三项全中：trailer + 头部两项）".to_string();
        }
        if self.trailer_ok == decryptable {
            return format!(
                "trailer 全中（{}/{}），但 s2c 头部两项 {}/{} 未齐全 ⇒ 该方向 header 非 s2c 口径\
                 （c2s header = 14 字节，见 tgcp 模块），此两项判据对该方向不适用：不判通过也不判失败",
                self.trailer_ok,
                decryptable,
                self.head_prefix_ok + self.magic_ok,
                decryptable * 2
            );
        }
        format!(
            "校验未通过：trailer 命中 {}/{}，三项全中 {}/{}",
            self.trailer_ok, decryptable, self.skeleton_ok, decryptable
        )
    }

    /// 明文末字节的分布串（原值上报；语义未定，不做解释）。
    pub fn tail_distribution(&self, limit: usize) -> String {
        if self.tail_bytes.is_empty() {
            return "无".to_string();
        }
        let mut items: Vec<(u8, usize)> = self
            .tail_bytes
            .iter()
            .map(|(value, count)| (*value, *count))
            .collect();
        items.sort_by(|left, right| right.1.cmp(&left.1).then(left.0.cmp(&right.0)));
        let shown: Vec<String> = items
            .iter()
            .take(limit)
            .map(|(value, count)| format!("0x{value:02x}={count}"))
            .collect();
        let mut text = shown.join("  ");
        if items.len() > limit {
            text.push_str(&format!("  …（共 {} 种取值）", items.len()));
        }
        text
    }
}

/// 三个方向标签 → 空统计（调用方按帧方向累加）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SkeletonTallies {
    /// 客户端 → 服务端。
    pub c2s: SkeletonTally,
    /// 服务端 → 客户端。
    pub s2c: SkeletonTally,
    /// 方向未知。
    pub unknown: SkeletonTally,
}

impl SkeletonTallies {
    /// 三个方向的空统计。
    pub fn new() -> SkeletonTallies {
        SkeletonTallies::default()
    }

    /// 按方向取统计（只读）。
    pub fn tally(&self, direction: Direction) -> &SkeletonTally {
        match direction {
            Direction::C2s => &self.c2s,
            Direction::S2c => &self.s2c,
            Direction::Unknown => &self.unknown,
        }
    }

    /// 按方向取统计（可变，供累加）。
    pub fn tally_mut(&mut self, direction: Direction) -> &mut SkeletonTally {
        match direction {
            Direction::C2s => &mut self.c2s,
            Direction::S2c => &mut self.s2c,
            Direction::Unknown => &mut self.unknown,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_key_accepts_hex_and_ascii_forms() {
        let ascii = parse_key("0123456789abcdef").expect("16 字节 ASCII 形态应可解析");
        assert_eq!(&ascii, b"0123456789abcdef");

        let hex =
            parse_key("0x 30 31 32 33 34 35 36 37 38 39 61 62 63 64 65 66").expect("hex 形态应可解析");
        assert_eq!(hex, ascii);

        assert!(parse_key("short").is_err());
        assert!(parse_key("中文不可解析为 key 的形态").is_err());
    }

    #[test]
    fn decrypt_body_reports_unsupported_not_none() {
        let key = b"0123456789abcdef";
        assert_eq!(
            decrypt_body(&[0u8; MIN_BODY_LEN], key).unwrap_err(),
            ProtocolWireError::UnsupportedProtocolCrypto
        );
        // 参数错误照常报出，不被「不支持」掩盖
        assert_eq!(
            decrypt_body(&[0u8; MIN_BODY_LEN], b"too-short").unwrap_err(),
            ProtocolWireError::InvalidKeyLength { actual: 9 }
        );
        assert_eq!(
            inspect_body(&[0u8; MIN_BODY_LEN], key).unwrap_err(),
            ProtocolWireError::UnsupportedProtocolCrypto
        );
    }

    #[test]
    fn verify_trailer_checks_only_five_bytes() {
        assert!(verify_trailer(b"payloadtsf4g\x00"));
        // 末 1 字节不参与校验：恰好 6 字节、[0:5] 命中即为 true
        assert!(verify_trailer(b"tsf4g\x00"));
        assert!(!verify_trailer(b"payloadtsf4X\x00"));
        // 短于 6 字节直接判 false（读不到就是读不到）
        assert!(!verify_trailer(b"tsf4g"));
    }
}
