//! 付费模型闸口（ADR-438 D2 · 2026-12-01）：付费能力的**单点**判定。
//!
//! 背景：助手本体（球/协议采集/B 面板/三页/热键）是平台能力、恒可用，不再有任何
//! beta/capability/entitlement 闸（ADR-438 D1）。但后续自有训练小模型可能付费，
//! 用户拍板（2026-12-01）要求**预留**闸门——本模块即该单点。
//!
//! 口径：
//! - 当前**恒 `free`**（本地常量单点；本期不接服务端，不引入任何网络/缓存状态）；
//! - 付费上线时的驱动方式（**设计预留，本期不实现**）：服务端 entitlement + 本地缓存
//!   TTL 写入**同一单点**（替换 [`feature_state`] 内的常量分支），端点按付费契约
//!   重新设计，**不复用 beta 语义**；
//! - 未知 `featureId` 返回 `Err`（不静默降级为 free，映射 L1-019）；
//! - 前端薄封装 = `desktop-app/src/lib/featureGate.ts`，消费点 = 浮窗军师页。
//!
//! 合规：✅ 符合 L1-016（付费闸单点）、L1-019（未知 feature 显式报错）、
//! L2-003（只留扩展点，不提前实现 entitlement 链路）。

/// 付费能力标识（目前只有「本地模型军师」一项）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FeatureId {
    /// 本地模型军师（可付费能力；当前恒 Free）。
    LocalModelAdvisor,
}

impl FeatureId {
    /// 字符串契约（与 TS `FeatureId` 同名同义；跨端契约见 ADR-438 §2 D2）。
    fn from_str(raw: &str) -> Option<Self> {
        match raw {
            "local_model_advisor" => Some(Self::LocalModelAdvisor),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::LocalModelAdvisor => "local_model_advisor",
        }
    }
}

/// 付费能力状态（字符串契约：`free` / `locked`）。
fn state_of(feature: FeatureId) -> &'static str {
    match feature {
        // 2026-12-01：付费未上线 ⇒ 恒 Free。付费上线时在此单点接服务端 entitlement +
        // 本地缓存 TTL（返回 `locked` 即锁）。
        FeatureId::LocalModelAdvisor => "free",
    }
}

/// 查询付费能力状态（内部逻辑；字符串契约 `free` / `locked`）。
///
/// 未知 feature ⇒ `Err`（显式失败，防止前端拼错 id 后被静默放行）。
pub fn feature_state(feature_id: &str) -> Result<&'static str, String> {
    let feature =
        FeatureId::from_str(feature_id).ok_or_else(|| format!("未知付费能力标识：{feature_id}"))?;
    Ok(state_of(feature))
}

/// 前端命令 `feature_gate_get`（TS `lib/featureGate.ts#getFeatureState` 消费）。
///
/// 命令名对齐 ADR-438 D2 的跨端契约；对应 Rust 逻辑见 [`feature_state`]。
#[tauri::command]
pub fn feature_gate_get(feature_id: String) -> Result<String, String> {
    Ok(feature_state(&feature_id)?.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ADR-438 D2：本期恒 Free（付费上线时本测试是首改点）。
    #[test]
    fn local_model_advisor_is_free_for_now() {
        assert_eq!(
            feature_state(FeatureId::LocalModelAdvisor.as_str()).unwrap(),
            "free"
        );
        assert_eq!(
            feature_gate_get(FeatureId::LocalModelAdvisor.as_str().to_string()).unwrap(),
            "free"
        );
    }

    /// 未知 feature 必须显式报错，不得静默放行（L1-019）。
    #[test]
    fn unknown_feature_is_error() {
        assert!(feature_state("unknown_feature").is_err());
        assert!(feature_gate_get("unknown_feature".to_string()).is_err());
    }
}
