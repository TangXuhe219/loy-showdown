//! ADR-320 §6.1：协议段位星 → 段位显示视图（**FFI / WASM 单点实现**）。
//!
//! 入参 `star` = 协议 `pvp_rank_star`：`0x132c` f22 `old/new`、`0x3bc` f21、
//! `MatchSuccInfo` f5 三者同空间（累计星）。段位名唯一真相源 =
//! `battle_protocol::pvp_rank_conf_generated`（客户端 `PVP_RANK_CONF.json` 生成物）。
//!
//! 纪律：
//! - `star = 0` ⇒ `None`（无段位 / 未定级，**不得**伪装成「见习决斗家I」，L1-019）；
//! - `star ≥ 118` ⇒ 大师决斗家（配置外，DBT-LADDER-007 显式近似，调用方需知这是近似）；
//! - 三端（Android / Web / Windows）只消费本函数，**禁止自造星→段位名映射**（L1-016）。
//!
//! ✅ 符合 L1-001 / L1-016 / L1-018 / L1-019（纯逻辑、单源、无 IO、不猜兜底）

use battle_protocol::pvp_rank_conf_generated::{pvp_rank_row, PVP_RANK_MASTER_ID};

/// 段位显示名（`star` = 累计星；`0` ⇒ `None`）。
pub fn pvp_rank_name(star: u64) -> Option<String> {
    pvp_rank_row(star).map(|row| row.name.to_string())
}

/// 段位显示视图 JSON（`Option`：`star = 0` ⇒ `None`）：
///
/// ```json
/// {"star":12,"name":"见习决斗家IV","starNum":3,"starTotal":3,"beyondTable":false}
/// ```
///
/// - `starNum` / `starTotal`：该小段内的星进度（配置 `star_num` / `star_total`）；
/// - `beyondTable`：`star > 117`（配置无名字，名字按大师决斗家近似，DBT-LADDER-007）。
///
/// 字段名 camelCase，与 `starter_detail/v1` / 结算 `rankStars` 契约风格一致。
pub fn pvp_rank_view_json(star: u64) -> Option<String> {
    let row = pvp_rank_row(star)?;
    Some(
        serde_json::json!({
            "star": star,
            "name": row.name,
            "starNum": row.star_num,
            "starTotal": row.star_total,
            "beyondTable": star > u64::from(PVP_RANK_MASTER_ID),
        })
        .to_string(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unranked_is_none() {
        assert!(pvp_rank_name(0).is_none());
        assert!(pvp_rank_view_json(0).is_none());
    }

    #[test]
    fn low_tier_maps_to_name_and_progress() {
        // 2026-11-10 用户实机：星 12 显示「见习 IV 3/3」。
        let view: serde_json::Value = serde_json::from_str(&pvp_rank_view_json(12).unwrap()).unwrap();
        assert_eq!(view["name"], "见习决斗家IV");
        assert_eq!(view["starNum"], 3);
        assert_eq!(view["starTotal"], 3);
        assert_eq!(view["beyondTable"], false);
    }

    #[test]
    fn master_and_beyond_are_flagged() {
        assert_eq!(pvp_rank_name(117).as_deref(), Some("大师决斗家"));
        let beyond: serde_json::Value = serde_json::from_str(&pvp_rank_view_json(119).unwrap()).unwrap();
        assert_eq!(beyond["name"], "大师决斗家");
        assert_eq!(beyond["beyondTable"], true);
    }
}
