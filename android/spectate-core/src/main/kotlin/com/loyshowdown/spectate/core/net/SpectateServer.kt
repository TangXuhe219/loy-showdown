package com.loyshowdown.spectate.core.net

import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/**
 * 监控端服务端配置（ADR-416 · 2026-11-26）。
 *
 * 与主应用 `ServerConfig` 同源同址（生产 `https://loyshowdown.com`，nginx 已配根路径反代），
 * 但**不依赖 `:core:data`**——监控应用要能独立于主应用演进（隔离目标）。
 * 端点路径单一真相源在服务端 `routes/spectate_pools.rs`，此处只做常量镜像。
 */
object SpectateServer {
    /** 服务端根地址：与主应用一致（生产裸域，不带 www）。 */
    const val BASE_URL: String = "https://loyshowdown.com"

    // ── 监控端（Bearer = 监控号平台账号） ──
    const val POOLS: String = "$BASE_URL/spectate/pools"
    fun claim(uin: Long): String = "$BASE_URL/spectate/items/$uin/claim"
    fun heartbeat(uin: Long): String = "$BASE_URL/spectate/items/$uin/heartbeat"
    fun release(uin: Long): String = "$BASE_URL/spectate/items/$uin/release"
    const val REPORT: String = "$BASE_URL/spectate/report"
    /** 影子任务下发（主监控观战后把该局对手登记给影子端）。 */
    const val SHADOW: String = "$BASE_URL/spectate/shadow"

    // ── 账号 ──
    const val AUTH_LOGIN: String = "$BASE_URL/auth/login"
    const val AUTH_REFRESH: String = "$BASE_URL/auth/refresh"

    // ── 语料上传（与主应用同一通道） ──
    const val LEDGER_UPLOADS: String = "$BASE_URL/ledger-uploads"

    // ── 羁绊排行上传（ADR-431；与主应用同端点） ──
    /** 签发 24h 临时上传令牌（Bearer = 登录账号）。 */
    const val GAME_RANK_UPLOAD_TOKEN: String = "$BASE_URL/game-rank/upload-token"
    /** 分块上传（?period=&capturedAt=，X-Upload-Token）。 */
    const val GAME_RANK_UPLOAD: String = "$BASE_URL/game-rank/upload"

    /** 共享 OkHttp 客户端：连接池复用，超时按「弱网挂机」放宽。 */
    val http: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }
}
