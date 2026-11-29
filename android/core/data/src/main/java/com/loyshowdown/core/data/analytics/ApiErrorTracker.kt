package com.loyshowdown.core.data.analytics

import android.util.Log

/**
 * 客户端感知的接口失败埋点（B13 · ADR-203 D8；对齐 Web `service/apiErrorTracker.ts`
 * 同名同义，L1-012）。
 *
 * 为什么存在：服务端 nginx 只看得到自己发出的响应，看不到端上超时 / 断网 / DNS 失败 /
 * 网关错误——「用户实际遇到多少接口失败」在管理端一直是缺口。本对象补齐这一面。
 *
 * 采集纪律（防噪声污染，L1-019；与 Web 同阈值，改阈值须三端同步）：
 * - **只记服务端 5xx 与网络层失败**（status=0）。4xx 属业务预期（未登录 / 无权限 /
 *   参数校验），埋进来会淹没真实故障；
 * - **排除埋点上报自身**（`update-events` / `analytics`）与 `admin`——否则「上报失败 →
 *   再上报失败」会自激成风暴；
 * - **只记首段路径**（`teams` / `ai` / `battle`），不含 ID 与查询串（高基数与隐私双防）；
 * - **同 `method + endpoint + status` 60s 内只报一次**：断网时同一接口会连续失败几十次。
 *
 * 循环依赖规避（与 Web 同构）：OkHttp 客户端构造先于 Retrofit，而 [EventTrackRepository]
 * 依赖 Retrofit API ⇒ 拦截器**不能**注入仓库。本对象持一个可注入的 sink，由
 * EventTrackRepository 初始化时反向注册（Web `setApiErrorSink` 同型）。未注册 = 只节流不上报。
 */
object ApiErrorTracker {

    private const val TAG = "ApiErrorTracker"

    /** 同一 (method, endpoint, status) 的上报最短间隔（毫秒）。 */
    private const val THROTTLE_MS = 60_000L

    /** 排除的接口首段：埋点上报自身（自激）+ 管理端（客户端不调用）。 */
    private val EXCLUDED_ENDPOINTS = setOf("update-events", "analytics", "admin")

    /** 失败阶段（schema `phase` enum：http | timeout | network）。 */
    const val PHASE_HTTP = "http"
    const val PHASE_TIMEOUT = "timeout"
    const val PHASE_NETWORK = "network"

    /** 上报通道（EventTrackRepository 初始化时注入）。 */
    private var sink: ((payload: com.google.gson.JsonObject) -> Unit)? = null

    /** 上次上报时间戳（key = method|endpoint|status；进程级）。 */
    private val lastSentAt = HashMap<String, Long>()

    /** 注入上报通道（幂等；EventTrackRepository init 调用）。 */
    fun setSink(fn: (com.google.gson.JsonObject) -> Unit) {
        sink = fn
    }

    /** 埋点入参（拦截器侧构造；字段对齐 schema properties）。 */
    data class Input(
        val method: String,
        /** 完整 URL 路径（内部取首段）。 */
        val urlPath: String,
        /** HTTP 状态码；网络层失败传 0。 */
        val status: Int,
        /** http | timeout | network。 */
        val phase: String,
        val latencyMs: Long,
    )

    /**
     * 判定 + 节流 + 上报（纯判断，无 IO）。任何异常吞掉——埋点永不影响业务请求。
     */
    fun report(input: Input) {
        try {
            val endpoint = endpointFirstSegment(input.urlPath) ?: return
            if (endpoint in EXCLUDED_ENDPOINTS) return
            if (input.status in 200..499) return // 4xx 业务预期不埋；2xx/3xx 不可能是失败入口
            val key = "${input.method}|$endpoint|${input.status}"
            val now = System.currentTimeMillis()
            synchronized(lastSentAt) {
                val last = lastSentAt[key] ?: 0L
                if (now - last < THROTTLE_MS) return
                lastSentAt[key] = now
            }
            val payload = com.google.gson.JsonObject().apply {
                addProperty("method", input.method)
                addProperty("endpoint", endpoint)
                addProperty("status", input.status)
                addProperty("phase", input.phase)
                addProperty("latency_ms", input.latencyMs)
            }
            sink?.invoke(payload)
                ?: Log.d(TAG, "sink 未注册，api_error 丢弃（$key）")
        } catch (e: Exception) {
            Log.w(TAG, "api_error 埋点异常（吞掉）: $e")
        }
    }

    /**
     * 取接口首段路径：`/api/teams/123?x=1` → `teams`。
     * 非 `/api/` 前缀（如下载域名根路径）返回 null 不埋。
     */
    fun endpointFirstSegment(urlPath: String): String? {
        val p = urlPath.substringBefore('?').trimEnd('/')
        if (!p.startsWith("/api/")) return null
        val rest = p.removePrefix("/api/")
        val seg = rest.substringBefore('/')
        return seg.takeIf { it.isNotEmpty() }
    }
}
