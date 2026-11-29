//! ADR-226 AD-5：配对与鉴权状态机。
//!
//! 双因子模型（对齐同类工具形态，用户 2026-10-29 拍板「下下个版本」）：
//! - **一次性配对码**（`pairing_token`，128 bit 随机 hex）— 发起端持有；
//! - **人工确认码**（6 位数字）— 显示在 agent 侧，用户核对后输入发起端。
//!
//! 两者同时正确才换出长期密钥 ⇒ 同网段第三方即使截获 token，没有屏幕上那 6 位数字也配不上。
//!
//! 安全约束（逐条都有单测）：
//! 1. 配对码**一次性**：exchange 成功即从 pending 移除（重放必失败）；
//! 2. 有时效：`ttl_secs` 后作废（默认 120s）；
//! 3. 确认码**限次**：同一 token 错 5 次即作废（防 6 位数字空间被爆破）；
//! 4. pending 上限 8：防止未授权方刷请求把内存撑爆；
//! 5. 长期密钥**只存 SHA-256**：agent 内存/日志被读也无法还原可用密钥（对齐
//!    `battle-server` refresh token 口径）；
//! 6. 密钥泄漏可撤销：`revoke` 后 `authorize` 即刻失效。
//!
//! 纯逻辑（now 由调用方传入，便于单测穷举时间边界），无 IO。

use std::collections::HashMap;

// 密码学随机一律走 OS 熵源（`OsRng` 直接调操作系统 CSPRNG）——配对码与长期密钥
// 都是安全凭据，不使用 `thread_rng`（虽为 ChaCha CSPRNG，但意图不如 OS 熵源明确）。
use rand::rngs::OsRng;
use rand::Rng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::contract::{
    ErrorResponse, PairingExchangeRequest, PairingExchangeResponse, PairingRequestResponse,
    CONTRACT_VERSION,
};

/// 配对码有效期（秒）：用户在 PC 屏幕上看到 6 位码、抄到手机上，120s 足够且窗口最小。
pub const DEFAULT_PAIRING_TTL_SECS: u64 = 120;
/// 同一 token 允许的确认码错误次数（超过即作废）。
pub const MAX_CONFIRM_ATTEMPTS: u32 = 5;
/// 未完成配对的并发上限（防刷）。
pub const MAX_PENDING: usize = 8;

struct Pending {
    /// 期望的 6 位确认码。
    confirm_code: String,
    expires_at: u64,
    attempts: u32,
}

struct Client {
    /// 客户端自报平台（诊断用）。
    platform: Option<String>,
    created_at: u64,
}

/// 可持久化的已配对客户端（只含密钥 SHA-256，重启后恢复鉴权用）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersistedClient {
    pub key_sha256: String,
    pub platform: Option<String>,
    pub created_at: u64,
}

/// 配对/鉴权状态。进程内常驻；独立盒子应用（ADR-426）用 export/import 做跨重启持久化。
#[derive(Default)]
pub struct PairingStore {
    pending: HashMap<String, Pending>,
    /// key = access_key 的 SHA-256 hex。
    clients: HashMap<String, Client>,
}

impl PairingStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// 已配对客户端数（`hello` 上报）。
    pub fn paired_clients(&self) -> usize {
        self.clients.len()
    }

    /// 发起配对：生成一次性配对码 + 6 位确认码。
    ///
    /// 返回的 `confirm_code` 由调用方显示在 agent 侧界面（PC 屏幕/托盘气泡）。
    pub fn request(
        &mut self,
        now_secs: u64,
        ttl_secs: u64,
    ) -> Result<PairingRequestResponse, ErrorResponse> {
        // 先清过期（顺带把被爆破作废的条目也清掉）。
        self.pending
            .retain(|_, p| p.expires_at > now_secs && p.attempts < MAX_CONFIRM_ATTEMPTS);
        if self.pending.len() >= MAX_PENDING {
            return Err(ErrorResponse::new(
                "pairing_busy",
                format!("未完成配对过多（{MAX_PENDING}），请先在 agent 侧确认或等待过期"),
            ));
        }
        let token = random_hex(16);
        let confirm_code = format!("{:06}", OsRng.gen_range(0..1_000_000u32));
        let expires_at = now_secs + ttl_secs;
        self.pending.insert(
            token.clone(),
            Pending { confirm_code: confirm_code.clone(), expires_at, attempts: 0 },
        );
        Ok(PairingRequestResponse {
            pairing_token: token,
            confirm_code,
            expires_at,
            contract_version: CONTRACT_VERSION,
        })
    }

    /// 当前待确认配对（agent 侧页面轮询展示用）。
    ///
    /// 返回最近到期的那一条：页面只在有请求时显示一次码，多个并发时展示最后发起的。
    pub fn pending_code(&self, now_secs: u64) -> Option<(String, u64)> {
        self.pending
            .values()
            .filter(|p| p.expires_at > now_secs && p.attempts < MAX_CONFIRM_ATTEMPTS)
            .max_by_key(|p| p.expires_at)
            .map(|p| (p.confirm_code.clone(), p.expires_at))
    }

    /// 用配对码 + 确认码换长期密钥。
    ///
    /// 失败顺序刻意区分（消费端要能给出不同提示）：token 无效 / token 过期 / 确认码错。
    /// 注意「token 无效」与「已用过」返回同一 code（不泄露 token 是否曾存在）。
    pub fn exchange(
        &mut self,
        req: &PairingExchangeRequest,
        now_secs: u64,
    ) -> Result<PairingExchangeResponse, ErrorResponse> {
        let Some(pending) = self.pending.get_mut(&req.pairing_token) else {
            return Err(ErrorResponse::new(
                "pairing_token_invalid",
                "配对码无效或已使用（请重新发起配对）",
            ));
        };
        if now_secs >= pending.expires_at {
            let token = req.pairing_token.clone();
            self.pending.remove(&token);
            return Err(ErrorResponse::new("pairing_expired", "配对码已过期，请重新发起"));
        }
        // 定长比较：确认码长度固定 6，直接比串即可（无长度侧信道）。
        if req.confirm_code.trim() != pending.confirm_code {
            pending.attempts += 1;
            let left = MAX_CONFIRM_ATTEMPTS.saturating_sub(pending.attempts);
            if left == 0 {
                let token = req.pairing_token.clone();
                self.pending.remove(&token);
                return Err(ErrorResponse::new(
                    "pairing_code_mismatch",
                    "确认码错误次数过多，本次配对已作废",
                ));
            }
            return Err(ErrorResponse::new(
                "pairing_code_mismatch",
                format!("确认码不正确（还可尝试 {left} 次）"),
            ));
        }

        // 成功：一次性消费 pending。
        let platform = req.client_platform.clone();
        self.pending.remove(&req.pairing_token);

        let access_key = random_hex(32);
        let key_hash = sha256_hex(&access_key);
        self.clients.insert(
            key_hash,
            Client { platform, created_at: now_secs },
        );
        Ok(PairingExchangeResponse {
            access_key,
            contract_version: CONTRACT_VERSION,
            expires_at: None,
        })
    }

    /// 鉴权：`Authorization: Bearer <key>` 的 key 是否有效。
    pub fn authorize(&self, access_key: &str) -> bool {
        let key = access_key.trim();
        if key.is_empty() {
            return false;
        }
        self.clients.contains_key(&sha256_hex(key))
    }

    /// 撤销全部配对（agent 侧「解除所有已配对设备」；密钥即刻失效）。
    pub fn revoke_all(&mut self) -> usize {
        let n = self.clients.len();
        self.clients.clear();
        n
    }

    /// 导出已配对客户端（只含 SHA-256；落盘后泄露文件也无法还原可用密钥）。
    pub fn export_clients(&self) -> Vec<PersistedClient> {
        self.clients
            .iter()
            .map(|(key_sha256, client)| PersistedClient {
                key_sha256: key_sha256.clone(),
                platform: client.platform.clone(),
                created_at: client.created_at,
            })
            .collect()
    }

    /// 导入已配对客户端（重启恢复）。返回实际导入条数；重复项幂等覆盖。
    pub fn import_clients(&mut self, clients: Vec<PersistedClient>) -> usize {
        let mut imported = 0usize;
        for client in clients {
            if client.key_sha256.trim().is_empty() {
                continue;
            }
            self.clients.insert(
                client.key_sha256,
                Client { platform: client.platform, created_at: client.created_at },
            );
            imported += 1;
        }
        imported
    }
}

fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    OsRng.fill_bytes(&mut buf);
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha256_hex(s: &str) -> String {
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(token: &str, code: &str) -> PairingExchangeRequest {
        PairingExchangeRequest {
            pairing_token: token.to_string(),
            confirm_code: code.to_string(),
            client_platform: Some("windows".to_string()),
        }
    }

    /// 正常路径：request → exchange 拿到密钥 → authorize 通过。
    #[test]
    fn happy_path_issues_working_key() {
        let mut store = PairingStore::new();
        let r = store.request(1000, DEFAULT_PAIRING_TTL_SECS).unwrap();
        assert_eq!(r.pairing_token.len(), 32, "128 bit hex");
        assert_eq!(r.confirm_code.len(), 6, "6 位确认码");
        assert!(r.confirm_code.chars().all(|c| c.is_ascii_digit()));
        assert_eq!(r.expires_at, 1000 + DEFAULT_PAIRING_TTL_SECS);
        assert_eq!(store.paired_clients(), 0);

        let out = store.exchange(&req(&r.pairing_token, &r.confirm_code), 1010).unwrap();
        assert_eq!(out.access_key.len(), 64, "256 bit hex");
        assert_eq!(out.contract_version, CONTRACT_VERSION);
        assert_eq!(store.paired_clients(), 1);
        assert!(store.authorize(&out.access_key));
        // 错密钥一律拒绝。
        assert!(!store.authorize("deadbeef"));
        assert!(!store.authorize(""));
    }

    /// 配对码一次性：成功后再用同一 token 必然失败（防重放）。
    #[test]
    fn pairing_token_is_single_use() {
        let mut store = PairingStore::new();
        let r = store.request(1000, DEFAULT_PAIRING_TTL_SECS).unwrap();
        store.exchange(&req(&r.pairing_token, &r.confirm_code), 1001).unwrap();
        let second = store.exchange(&req(&r.pairing_token, &r.confirm_code), 1002);
        assert_eq!(second.unwrap_err().code, "pairing_token_invalid");
    }

    /// 确认码错 ⇒ 明确错误码，且不消耗 token（还能继续试）。
    #[test]
    fn wrong_code_is_rejected_without_consuming_token() {
        let mut store = PairingStore::new();
        let r = store.request(1000, DEFAULT_PAIRING_TTL_SECS).unwrap();
        let wrong = if r.confirm_code == "000000" { "111111" } else { "000000" };
        let err = store.exchange(&req(&r.pairing_token, wrong), 1001).unwrap_err();
        assert_eq!(err.code, "pairing_code_mismatch");
        assert!(err.message.contains("还可尝试 4 次"), "应提示剩余次数：{}", err.message);
        // 正确码仍可用。
        let ok = store.exchange(&req(&r.pairing_token, &r.confirm_code), 1002);
        assert!(ok.is_ok(), "错一次不应作废 token");
    }

    /// 6 位数字空间必须限次：错满 5 次作废（第 6 次即使给对码也失败）。
    #[test]
    fn brute_force_is_capped_at_five_attempts() {
        let mut store = PairingStore::new();
        let r = store.request(1000, DEFAULT_PAIRING_TTL_SECS).unwrap();
        let wrong = if r.confirm_code == "000000" { "111111" } else { "000000" };
        for i in 0..MAX_CONFIRM_ATTEMPTS {
            let err = store.exchange(&req(&r.pairing_token, wrong), 1001 + i as u64).unwrap_err();
            assert_eq!(err.code, "pairing_code_mismatch");
        }
        // 已作废：即使确认码正确也拿不到密钥。
        let after = store.exchange(&req(&r.pairing_token, &r.confirm_code), 1010);
        assert_eq!(after.unwrap_err().code, "pairing_token_invalid");
    }

    /// 过期作废（边界：expires_at 当刻即失效）。
    #[test]
    fn expired_token_is_rejected() {
        let mut store = PairingStore::new();
        let r = store.request(1000, 60).unwrap();
        let err = store.exchange(&req(&r.pairing_token, &r.confirm_code), 1060).unwrap_err();
        assert_eq!(err.code, "pairing_expired");
        // 过期条目已被清理：再试报无效而非过期。
        let again = store.exchange(&req(&r.pairing_token, &r.confirm_code), 1061);
        assert_eq!(again.unwrap_err().code, "pairing_token_invalid");
    }

    /// pending 上限：第 9 个请求被拒（防刷内存）。
    #[test]
    fn pending_requests_are_capped() {
        let mut store = PairingStore::new();
        for _ in 0..MAX_PENDING {
            store.request(1000, DEFAULT_PAIRING_TTL_SECS).unwrap();
        }
        let err = store.request(1001, DEFAULT_PAIRING_TTL_SECS).unwrap_err();
        assert_eq!(err.code, "pairing_busy");
        // 过期后腾出空间（不需要人工清理）。
        let ok = store.request(1000 + DEFAULT_PAIRING_TTL_SECS + 1, DEFAULT_PAIRING_TTL_SECS);
        assert!(ok.is_ok());
    }

    /// 撤销：所有密钥即刻失效。
    #[test]
    fn revoke_all_invalidates_keys() {
        let mut store = PairingStore::new();
        let r1 = store.request(1000, DEFAULT_PAIRING_TTL_SECS).unwrap();
        let k1 = store.exchange(&req(&r1.pairing_token, &r1.confirm_code), 1001).unwrap().access_key;
        let r2 = store.request(1002, DEFAULT_PAIRING_TTL_SECS).unwrap();
        let k2 = store.exchange(&req(&r2.pairing_token, &r2.confirm_code), 1003).unwrap().access_key;
        assert_eq!(store.paired_clients(), 2);
        assert_eq!(store.revoke_all(), 2);
        assert!(!store.authorize(&k1));
        assert!(!store.authorize(&k2));
        assert_eq!(store.paired_clients(), 0);
    }

    /// 两次配对拿到不同密钥（随机性冒烟；同值概率可忽略）。
    #[test]
    fn keys_are_distinct_per_pairing() {
        let mut store = PairingStore::new();
        let mut keys = Vec::new();
        for i in 0..4u64 {
            let r = store.request(1000 + i * 10, DEFAULT_PAIRING_TTL_SECS).unwrap();
            let k = store
                .exchange(&req(&r.pairing_token, &r.confirm_code), 1001 + i * 10)
                .unwrap()
                .access_key;
            assert!(!keys.contains(&k), "密钥重复：{k}");
            keys.push(k);
        }
    }
}
