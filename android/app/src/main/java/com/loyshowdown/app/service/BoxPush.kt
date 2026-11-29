package com.loyshowdown.app.service

import android.content.Context
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * 第二屏推送（ADR-426 D3.5）：把采集侧已经算好的 panel_snapshot/v2 推到盒子，
 * 由盒子在浏览器里渲染（/battle）。
 *
 * 纪律：
 * - 只推**面板真值**（Rust 单点产出），本模块不做任何字段拼装或推导（L1-003/L1-016）；
 * - 推失败不重试风暴：1s 退避，且只在内容变化时推（同一帧不重复发）；
 * - 未配置/已关闭/内容为空 => 完全不发（不产生后台流量）。
 *
 * ✅ 符合 L1-003、L1-013（IO 收敛在本模块）、L1-019（失败可见：状态回写）
 */
object BoxPush {
    private const val TAG = "LoyBoxPush"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val latest = MutableStateFlow<String?>(null)
    @Volatile private var started = false
    @Volatile private var appContext: Context? = null
    private val client = OkHttpClient.Builder()
        .connectTimeout(2, TimeUnit.SECONDS)
        .writeTimeout(3, TimeUnit.SECONDS)
        .readTimeout(3, TimeUnit.SECONDS)
        .build()

    /** 服务启动时注入 application context（避免在采集对象里持有 Activity/Service）。 */
    fun attach(context: Context) {
        appContext = context.applicationContext
    }

    /** 采集侧每帧调用：只记录最新快照，推送由后台单飞循环节流完成。 */
    fun offer(panelJson: String) {
        if (panelJson.isBlank()) return
        latest.value = panelJson
        if (!started) {
            started = true
            val context = appContext ?: return
            scope.launch { loop(context) }
        }
    }

    private suspend fun loop(context: Context) {
        var lastSent = ""
        var lastAttemptAt = 0L
        while (true) {
            val json = latest.value
            val config = BoxPushSettings.load(context)
            if (json.isNullOrBlank() || !config.enabled || config.baseUrl.isBlank() || config.token.isBlank()) {
                delay(500)
                continue
            }
            if (json == lastSent) {
                delay(200)
                continue
            }
            val now = SystemClock.elapsedRealtime()
            if (now - lastAttemptAt < 300) {
                delay(300 - (now - lastAttemptAt))
                continue
            }
            lastAttemptAt = now
            val ok = runCatching { post(config, json) }.getOrElse { error ->
                Log.w(TAG, "推送失败：${error.message}")
                false
            }
            BoxPushStatus.update(ok, config.baseUrl)
            if (ok) {
                lastSent = json
            } else {
                delay(1000)
            }
        }
    }

    /**
     * 配对第一步（公共端点）：返回一次性 pairing_token。
     *
     * 注意：响应里也带 confirm_code，但**本模块刻意不返回它**——确认码应当由用户从
     * 盒子屏幕读取，页面/手机若能直接拿到就等于双因子退化成单因子（ADR-226 前提）。
     */
    fun pairRequest(baseUrl: String): Result<String> = runCatching {
        val url = BoxPushSettings.normalize(baseUrl) + "/v1/pairing/request"
        val request = Request.Builder().url(url).post(ByteArray(0).toRequestBody(null)).build()
        client.newCall(request).execute().use { response ->
            val body = response.body?.string().orEmpty()
            check(response.isSuccessful) { "请求配对失败：HTTP " + response.code }
            val token = org.json.JSONObject(body).optString("pairing_token")
            check(token.isNotBlank()) { "响应缺少 pairing_token" }
            token
        }
    }

    /** 配对第二步：确认码换长期密钥（只保存，不打印）。 */
    fun pairExchange(baseUrl: String, pairingToken: String, confirmCode: String): Result<String> = runCatching {
        val url = BoxPushSettings.normalize(baseUrl) + "/v1/pairing/exchange"
        val payload = org.json.JSONObject()
            .put("pairing_token", pairingToken)
            .put("confirm_code", confirmCode.trim())
            .put("client_platform", "android")
            .toString()
        val request = Request.Builder()
            .url(url)
            .post(payload.toRequestBody("application/json".toMediaType()))
            .build()
        client.newCall(request).execute().use { response ->
            val body = response.body?.string().orEmpty()
            check(response.isSuccessful) { "配对失败：HTTP " + response.code + " " + body.take(120) }
            val key = org.json.JSONObject(body).optString("access_key")
            check(key.isNotBlank()) { "响应缺少 access_key" }
            key
        }
    }

    private fun post(config: BoxPushSettings.Config, json: String): Boolean {
        val url = config.baseUrl.trimEnd('/') + "/v1/battle/panel"
        val request = Request.Builder()
            .url(url)
            .addHeader("authorization", "Bearer ${config.token}")
            .addHeader("x-contract-version", "1")
            .post(json.toRequestBody("application/json".toMediaType()))
            .build()
        client.newCall(request).execute().use { response ->
            return response.isSuccessful
        }
    }
}

/** 第二屏推送状态（设置页状态行消费；进程内，不落盘）。 */
object BoxPushStatus {
    data class State(val lastOk: Boolean?, val baseUrl: String, val atMs: Long)

    private val _state = MutableStateFlow<State?>(null)
    val state: StateFlow<State?> = _state

    fun update(ok: Boolean, baseUrl: String) {
        _state.value = State(ok, baseUrl, SystemClock.elapsedRealtime())
    }
}