package com.loyshowdown.core.data.model

import com.google.gson.JsonObject

/**
 * 样本管线配置（GET /api/config，ADR-028）。
 *
 * 字段对齐 Dart `AppConfigResult` 的 sample_* 字段 + Rust `routes/config.rs`：
 * - contributorEnabled：样本贡献远端总开关（与本地 opt-in 双重门禁，默认 false）
 * - pushEnabled：推送标识（统一样本）远端总开关（默认 false）
 * - hmacKey：A8 HMAC 共享密钥（与 Cloudflare Worker 一致；服务端环境变量下发）
 * - flushIntervalSec：客户端定时上传间隔（秒，默认 86400）
 * - ingestionUrl：A8 接收端点（Cloudflare Worker 域名）
 *
 * ✅ 符合 L1-008（配置集中，禁止硬编码）
 */
data class SampleConfig(
    val contributorEnabled: Boolean = false,
    val pushEnabled: Boolean = false,
    val hmacKey: String = "",
    val flushIntervalSec: Long = 86400,
    val ingestionUrl: String = "",
) {
    companion object {
        fun fromJson(json: JsonObject): SampleConfig = SampleConfig(
            contributorEnabled = json.get("sample_contributor_enabled")?.asBoolean ?: false,
            pushEnabled = json.get("sample_push_enabled")?.asBoolean ?: false,
            hmacKey = json.get("sample_hmac_key")?.asString ?: "",
            flushIntervalSec = json.get("sample_flush_interval_sec")?.asLong ?: 86400,
            ingestionUrl = json.get("sample_ingestion_url")?.asString ?: "",
        )
    }
}
