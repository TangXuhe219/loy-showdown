package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.analytics.ApiErrorTracker
import com.loyshowdown.core.data.analytics.TrackEvents
import com.loyshowdown.core.data.analytics.TrackTimestamp
import com.loyshowdown.core.data.api.EventTrackApi
import com.loyshowdown.core.data.service.AnonymousDeviceId
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.IOException
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 运营埋点上报仓库（ADR-048 波次 2 K-1）。
 *
 * 实际实现效果：
 * - **持久化队列**：事件入队（SharedPreferences JSON 数组），离线/失败不丢；
 * - **会话切分**：30 分钟空闲（GA4 同款，ADR-048 AD-3.1）→ 收尾旧会话（`session_end` 带时长与事件数）
 *   并开新会话（`session_start`）；
 * - **幂等键安全**：`timestamp` **严格单调递增**——服务端幂等键含 `client_timestamp`，
 *   同毫秒内的同类型事件会被静默去重吞掉（Web 侧 W-1 已实证）；
 * - **批量上报**：≤200 条/批（服务端 `MAX_BATCH_SIZE`，超限 400），可直接匿名上报；
 * - **退避重试**：30s × 2^(n-1)，上限 6h；400/403 → 丢弃该批（重试无意义）；401 → 中断本轮；
 * - **自动轮询**：[startAutoPoll] 每 30s 消费 + 会话超时收尾（不依赖用户主动操作）；
 * - **隐私门禁**：[setConsented] 同意则起算上报起点（**不补传**同意前入队事件，ADR-048 §六 Q1），
 *   撤回则整队清空（不持有未授权数据）；
 * - **设备标识**：[AnonymousDeviceId] 单一来源（ADR-048 AD-3.3）。
 *
 * 与对局上传链路的差异：埋点**未登录也上报**（服务端 public 段 + OptionalAuthUser），
 * 故无 NO_TOKEN 分支——只有 401 才停轮询。
 *
 * ✅ 符合 L1-013（IO 收敛 Repository）、L2-017（suspend + Dispatchers.IO）、ADR-048 AD-4（非阻断）
 */
@Singleton
class EventTrackRepository @Inject constructor(
    private val eventTrackApi: EventTrackApi,
    private val authRepository: AuthRepository,
    @ApplicationContext private val context: Context,
) {
    companion object {
        private const val TAG = "EventTrack"
        private const val PREFS = "event_track_queue"
        private const val KEY_EVENTS = "events_json"

        /** 单批上限（对齐服务端 routes/update_events.rs::MAX_BATCH_SIZE）。 */
        private const val MAX_BATCH_SIZE = 200
        /** 队列容量上限（超限丢最旧，防离线无限增长）。 */
        private const val MAX_QUEUE_SIZE = 2000
        /** 初始退避 30s。 */
        private const val INITIAL_BACKOFF_MS = 30_000L
        /** 退避上限 6h。 */
        private const val MAX_BACKOFF_MS = 6 * 60 * 60 * 1000L
        /** 自动轮询间隔 30s。 */
        private const val AUTO_POLL_INTERVAL_MS = 30_000L
        /** 会话空闲切分阈值（30 分钟）。 */
        private const val SESSION_IDLE_MS = 30 * 60 * 1000L
        /** 队列条目保留 7 天（超期裁剪，对齐既有队列保留口径）。 */
        private const val RETENTION_MS = 7L * 24 * 60 * 60 * 1000
        /** 同页重复浏览的节流窗口。 */
        private const val PAGE_VIEW_THROTTLE_MS = 500L
        /** `page_leave` 忽略阈值（停留 <1s 视为误触）。 */
        private const val PAGE_LEAVE_MIN_MS = 1000L
    }

    /** 队列中的一条待上报事件（`queuedAtMs` 为本地字段，上报前剥离）。 */
    data class QueuedEvent(
        val eventType: String,
        /** 客户端时间 RFC3339（幂等键组成部分，必须唯一）。 */
        val timestamp: String,
        val pageKey: String? = null,
        val payload: JsonObject? = null,
        /** 本地入队时间（仅用于过期裁剪与同意起点比对，**不上报**）。 */
        val queuedAtMs: Long = System.currentTimeMillis(),
    ) {
        fun toJson(): JsonObject = JsonObject().apply {
            addProperty("event_type", eventType)
            addProperty("timestamp", timestamp)
            pageKey?.let { addProperty("page_key", it) }
            payload?.let { add("payload", it) }
            addProperty("queued_at_ms", queuedAtMs)
        }

        companion object {
            fun fromJson(json: JsonObject): QueuedEvent = QueuedEvent(
                eventType = json.get("event_type")?.takeIf { !it.isJsonNull }?.asString ?: "",
                timestamp = json.get("timestamp")?.takeIf { !it.isJsonNull }?.asString ?: "",
                pageKey = json.get("page_key")?.takeIf { !it.isJsonNull }?.asString,
                payload = json.get("payload")?.takeIf { it.isJsonObject }?.asJsonObject,
                queuedAtMs = json.get("queued_at_ms")
                    ?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asLong
                    ?: System.currentTimeMillis(),
            )
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

    init {
        // B13（ADR-203 D8）：注册 api_error 上报通道（Web `setApiErrorSink` 同型）——
        // OkHttp 拦截器 → ApiErrorTracker（纯判断+节流）→ 本仓库 trackEvent 走统一队列。
        // 单向依赖：拦截器不持有本仓库（OkHttp 构造先于 Retrofit），本仓库只反向注入。
        ApiErrorTracker.setSink { payload -> trackEvent(TrackEvents.API_ERROR, payload) }
    }

    @Volatile
    private var flushing = false

    private var pollJob: Job? = null

    // ── 会话态（进程级） ──
    private var sessionId: String = ""
    private var sessionOpenedMs: Long = 0L
    private var lastActivityMs: Long = 0L
    private var sessionEventCount: Int = 0

    // ── 页面态（`page_leave` 与 referrer 链） ──
    private var currentPageKey: String = ""
    private var currentPageEnteredMs: Long = 0L
    private var lastPageViewMs: Long = 0L

    /** 单调时间戳游标（保证幂等键唯一）。 */
    private var lastTimestampMs: Long = 0L

    /** 同意起点：早于此时间入队的事件**永不上报**（ADR-048 §六 Q1 不补传）。 */
    @Volatile
    private var consentEpochMs: Long = 0L

    /** 退避状态。 */
    @Volatile
    private var retryCount: Int = 0

    @Volatile
    private var nextRetryAtMs: Long = 0L

    @Volatile
    private var stoppedByAuth: Boolean = false

    // ──────────────────────────────────────────
    // 生命周期 / 轮询
    // ──────────────────────────────────────────

    /**
     * 启动自动轮询（App 启动调用；幂等）。
     * 周期性：会话超时收尾 + 消费到期队列（退避到期重试）。
     */
    fun startAutoPoll() {
        if (pollJob?.isActive == true) return
        pollJob = scope.launch {
            Log.i(TAG, "埋点自动轮询已启动 interval=${AUTO_POLL_INTERVAL_MS}ms")
            while (isActive) {
                delay(AUTO_POLL_INTERVAL_MS)
                rollSessionIfExpired()
                flushOnce()
            }
        }
    }

    fun stopAutoPoll() {
        pollJob?.cancel()
        pollJob = null
    }

    /**
     * App 启动信标 + 会话初始化（`app_launch` + `session_start`）。
     *
     * `is_first_launch` 由本仓库自行判定并落盘（调用方无需拼装状态）：
     * 首启标记与埋点同属运营口径，放同一 prefs 避免跨组件状态耦合。
     */
    fun onAppStart() {
        scope.launch {
            try {
                val firstLaunch = consumeFirstLaunchFlag()
                touchSession()
                enqueue(
                    TrackEvents.APP_LAUNCH,
                    payload = JsonObject().apply { addProperty("is_first_launch", firstLaunch) },
                )
                flushOnce()
            } catch (e: Exception) {
                // AD-4.3：埋点异常绝不阻断启动
                Log.w(TAG, "启动埋点失败（已忽略）: ${e.message}")
            }
        }
    }

    /** 首启标记：首次读取返回 true 并落标记，之后恒 false。 */
    private fun consumeFirstLaunchFlag(): Boolean {
        val key = "first_launch_reported"
        if (prefs.getBoolean(key, false)) return false
        prefs.edit().putBoolean(key, true).apply()
        return true
    }

    /** 前后台切换（ProcessLifecycleOwner 或 Activity 生命周期回调）。 */
    fun onForeground() {
        val type = TrackEvents.APP_FOREGROUND
        scope.launch { runCatching { touchSession(); enqueue(type); flushOnce() } }
    }

    fun onBackground() {
        val type = TrackEvents.APP_BACKGROUND
        scope.launch { runCatching { touchSession(); enqueue(type); flushOnce() } }
    }

    // ──────────────────────────────────────────
    // 会话
    // ──────────────────────────────────────────

    private fun touchSession(nowMs: Long = System.currentTimeMillis()) {
        if (sessionId.isEmpty()) {
            startSession(nowMs)
            return
        }
        if (nowMs - lastActivityMs >= SESSION_IDLE_MS) {
            endSession(nowMs)
            startSession(nowMs)
            return
        }
        lastActivityMs = nowMs
    }

    /** 轮询触发的会话收尾（用户长时间无操作时也能正确切分，不只靠下一次活动）。 */
    private fun rollSessionIfExpired(nowMs: Long = System.currentTimeMillis()) {
        if (sessionId.isNotEmpty() && nowMs - lastActivityMs >= SESSION_IDLE_MS) {
            endSession(nowMs)
            startSession(nowMs)
        }
    }

    private fun startSession(nowMs: Long) {
        sessionId = "sess_${nowMs}_${UUID.randomUUID().toString().take(8)}"
        sessionOpenedMs = nowMs
        sessionEventCount = 0
        enqueue(TrackEvents.SESSION_START, queuedAtMs = nowMs)
    }

    private fun endSession(nowMs: Long) {
        if (sessionId.isEmpty()) return
        enqueue(
            TrackEvents.SESSION_END,
            payload = JsonObject().apply {
                addProperty("duration_ms", (nowMs - sessionOpenedMs).coerceAtLeast(0))
                addProperty("event_count", sessionEventCount)
            },
            queuedAtMs = nowMs,
        )
        sessionId = ""
    }

    // ──────────────────────────────────────────
    // 埋点入口
    // ──────────────────────────────────────────

    /** 页面浏览（K-2：NavHost 路由变化处调用）。 */
    fun trackPageView(pageKey: String, loadMs: Long? = null) {
        if (pageKey.isEmpty()) return
        val nowMs = System.currentTimeMillis()
        if (pageKey == currentPageKey && nowMs - lastPageViewMs < PAGE_VIEW_THROTTLE_MS) return

        // 离开上一页（停留过短视为误触/重定向，不上报）
        if (currentPageKey.isNotEmpty() && currentPageEnteredMs > 0) {
            val dwell = nowMs - currentPageEnteredMs
            if (dwell >= PAGE_LEAVE_MIN_MS) {
                enqueue(
                    TrackEvents.PAGE_LEAVE,
                    payload = JsonObject().apply { addProperty("duration_ms", dwell) },
                    pageKey = currentPageKey,
                    queuedAtMs = nowMs,
                )
            }
        }

        val referrer = currentPageKey
        touchSession(nowMs)
        enqueue(
            TrackEvents.PAGE_VIEW,
            payload = JsonObject().apply {
                loadMs?.let { addProperty("load_ms", it.coerceAtLeast(0)) }
                if (referrer.isNotEmpty() && referrer != pageKey) addProperty("referrer_page", referrer)
            },
            pageKey = pageKey,
            queuedAtMs = nowMs,
        )
        currentPageKey = pageKey
        currentPageEnteredMs = nowMs
        lastPageViewMs = nowMs
        scope.launch { runCatching { flushOnce() } }
    }

    /** 通用事件（L2 功能域埋点调用；`payload` 为重放安全的纯 JSON）。 */
    fun trackEvent(eventType: String, payload: JsonObject? = null, pageKey: String? = null) {
        scope.launch {
            runCatching {
                val nowMs = System.currentTimeMillis()
                touchSession(nowMs)
                enqueue(
                    eventType,
                    payload = payload,
                    pageKey = pageKey?.takeIf { it.isNotEmpty() } ?: currentPageKey.takeIf { it.isNotEmpty() },
                    queuedAtMs = nowMs,
                )
                flushOnce()
            }
        }
    }

    /** 功能性失败（L3；非崩溃）。severity 见 ADR-048 AD-11。 */
    fun trackError(feature: String, errorKind: String, severity: String = "warning") {
        trackEvent(
            TrackEvents.FEATURE_ERROR,
            JsonObject().apply {
                addProperty("feature", feature)
                addProperty("error_kind", errorKind)
                addProperty("severity", severity)
            },
        )
    }

    // ──────────────────────────────────────────
    // 隐私门禁（ADR-048 AD-5 / §六 Q1）
    // ──────────────────────────────────────────

    /**
     * 同意状态变化（由 SettingsViewModel 单点调用）。
     * - 同意：起算上报起点 → **同意前入队的事件永不上报**（Q1 裁定「不补传」）；
     * - 撤回：整队清空（不持有未授权数据）。
     */
    fun setConsented(consented: Boolean) {
        val now = System.currentTimeMillis()
        consentEpochMs = now
        retryCount = 0
        nextRetryAtMs = 0
        stoppedByAuth = false
        if (consented) {
            scope.launch { runCatching { flushOnce() } }
        } else {
            synchronized(this) {
                prefs.edit().remove(KEY_EVENTS).apply()
            }
            Log.i(TAG, "隐私同意已撤回：埋点队列已清空")
        }
    }

    // ──────────────────────────────────────────
    // 上报
    // ──────────────────────────────────────────

    /** 单轮消费（并发防重入；401 中断本轮）。 */
    private suspend fun flushOnce() {
        if (flushing) return
        if (stoppedByAuth) return
        if (System.currentTimeMillis() < nextRetryAtMs) return
        flushing = true
        try {
            val all = synchronized(this) { loadEvents() }
            // AD-5/Q1：只发同意起点之后入队的事件。
            val deliverable = all.filter { it.queuedAtMs >= consentEpochMs }
            // 前缀（同意前入队）一并丢弃且永不发送——事件按入队顺序追加、queuedAtMs 单调不减，
            // 故过滤只会掐掉一个前缀，不会在中间打洞（与 Web 侧同一推理）。
            val skipped = all.size - deliverable.size
            if (deliverable.isEmpty()) {
                if (skipped > 0) dropFirst(skipped)
                return
            }

            var sent = 0
            var authFailed = false
            var retryable = false

            var index = 0
            while (index < deliverable.size) {
                val batch = deliverable.subList(index, minOf(index + MAX_BATCH_SIZE, deliverable.size))
                when (val outcome = uploadBatch(batch)) {
                    Outcome.SUCCESS -> {
                        sent += batch.size
                        index += batch.size
                    }
                    Outcome.PERMANENT -> {
                        // 400/403：重试无意义 → 丢弃该批，继续后续批次（避免整队被一批卡死）。
                        Log.w(TAG, "批被服务端拒绝，丢弃 ${batch.size} 条")
                        sent += batch.size
                        index += batch.size
                    }
                    Outcome.AUTH_FAILED -> {
                        authFailed = true
                        break
                    }
                    is Outcome.RETRYABLE -> {
                        Log.i(TAG, "本批可重试，中断本轮：${outcome.reason}")
                        retryable = true
                        break
                    }
                }
            }

            if (sent > 0) dropFirst(skipped + sent)

            when {
                authFailed -> {
                    stoppedByAuth = true
                    stopAutoPoll()
                    Log.w(TAG, "401，埋点上报停轮询（下次活动/登录后恢复）")
                }
                retryable && sent == 0 -> {
                    retryCount += 1
                    val backoff = calculateBackoff(retryCount)
                    nextRetryAtMs = System.currentTimeMillis() + backoff
                    Log.i(TAG, "退避重试 retryCount=$retryCount backoff=${backoff}ms")
                }
                else -> {
                    retryCount = 0
                    nextRetryAtMs = 0
                }
            }
        } catch (e: Exception) {
            // AD-4.3：埋点任何异常均静默，绝不阻断主链路。
            Log.w(TAG, "flushOnce 异常（已忽略）: ${e.message}")
        } finally {
            flushing = false
        }
    }

    private sealed class Outcome {
        object SUCCESS : Outcome()
        object PERMANENT : Outcome()
        object AUTH_FAILED : Outcome()
        class RETRYABLE(val reason: String?) : Outcome()
    }

    /** 上报一批：200 → SUCCESS；400/403/404 → PERMANENT；5xx/网络 → RETRYABLE；401 → AUTH_FAILED。 */
    private suspend fun uploadBatch(batch: List<QueuedEvent>): Outcome {
        val body = buildBody(batch)
        val token = authRepository.getAccessTokenValue()?.let { "Bearer $it" }
        return try {
            val resp = eventTrackApi.uploadEvents(body, token)
            when (resp.code()) {
                200, 202 -> Outcome.SUCCESS
                401 -> {
                    // 埋点无需登录即可上报，故 401 只可能是「本地 token 已失效」——
                    // 不尝试 refresh（refresh 由对局链路负责），按匿名重发一次；仍 401 则停轮询。
                    val retry = eventTrackApi.uploadEvents(body, null)
                    if (retry.isSuccessful) Outcome.SUCCESS else Outcome.AUTH_FAILED
                }
                400, 403, 404, 413, 422 -> Outcome.PERMANENT
                else -> Outcome.RETRYABLE("HTTP ${resp.code()}")
            }
        } catch (e: IOException) {
            Outcome.RETRYABLE("网络异常: ${e.message}")
        } catch (e: Exception) {
            Outcome.RETRYABLE("上报异常: ${e.message}")
        }
    }

    private fun buildBody(batch: List<QueuedEvent>): JsonObject {
        val contextObj = JsonObject().apply {
            addProperty("platform", "android")
            addProperty("app_version", appVersion())
            addProperty("session_id", sessionId)
            // account_id 仅在无 token 时作兜底；服务端有 token 一律以 token 为准。
            authRepository.currentAccountId()?.let { addProperty("account_id", it) }
        }
        val events = JsonArray().apply {
            batch.forEach { ev ->
                add(JsonObject().apply {
                    addProperty("event_type", ev.eventType)
                    addProperty("timestamp", ev.timestamp)
                    ev.pageKey?.let { addProperty("page_key", it) }
                    ev.payload?.let { add("payload", it) }
                })
            }
        }
        return JsonObject().apply {
            addProperty("client_id", AnonymousDeviceId.get(context))
            add("context", contextObj)
            add("events", events)
        }
    }

    /**
     * 客户端版本（写入服务端 `app_version` 列）。
     *
     * 用 `PackageManager` 读**实际安装版本**，而非 `BuildConfig.VERSION_NAME`：
     * 后者只在 app 模块生成（本类在 core/data 库模块，无该字段），若为此在库模块另配
     * `buildConfigField` 就等于把版本号复制出第二份真相源（L1-016 禁止）。读安装信息
     * 既无重复，取到的也是真实落地的版本（与「版本分布」这一指标的语义完全一致）。
     */
    private fun appVersion(): String = runCatching {
        @Suppress("DEPRECATION") // 旧 API 在全部 minSdk 版本可用；新重载需 API 33 分支，此处无必要
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        info.versionName
    }.getOrNull()?.takeIf { it.isNotBlank() } ?: "unknown"

    /** 退避：30s × 2^(n-1)，上限 6h。 */
    private fun calculateBackoff(retryCount: Int): Long {
        val exp = (retryCount - 1).coerceIn(0, 20)
        return minOf(INITIAL_BACKOFF_MS * (1L shl exp), MAX_BACKOFF_MS)
    }

    // ──────────────────────────────────────────
    // 入队 / 队列持久化
    // ──────────────────────────────────────────

    private fun enqueue(
        eventType: String,
        payload: JsonObject? = null,
        pageKey: String? = null,
        queuedAtMs: Long = System.currentTimeMillis(),
    ) {
        if (eventType.isEmpty()) return
        synchronized(this) {
            val events = loadEvents()
            val pruned = events.filter { queuedAtMs - it.queuedAtMs < RETENTION_MS }
            val merged = pruned + QueuedEvent(
                eventType = eventType,
                timestamp = nextTimestampIso(queuedAtMs),
                pageKey = pageKey,
                payload = payload,
                queuedAtMs = queuedAtMs,
            )
            val kept = if (merged.size > MAX_QUEUE_SIZE) {
                val dropped = merged.size - MAX_QUEUE_SIZE
                Log.w(TAG, "队列超容，丢弃最旧 $dropped 条（L1-019：丢弃显式记录）")
                merged.takeLast(MAX_QUEUE_SIZE)
            } else {
                merged
            }
            prefs.edit().putString(KEY_EVENTS, saveEvents(kept)).apply()
        }
        sessionEventCount += 1
        lastActivityMs = queuedAtMs
    }

    /**
     * 生成**严格单调递增**的 RFC3339 时间戳（纯逻辑在 [TrackTimestamp]，那里的 KDoc
     * 解释了为什么这个不变量必须由测试锁住：碰撞会被服务端静默去重，表现为数据悄悄变少）。
     */
    private fun nextTimestampIso(nowMs: Long): String {
        val (nextCursor, iso) = TrackTimestamp.nextRfc3339(lastTimestampMs, nowMs)
        lastTimestampMs = nextCursor
        return iso
    }

    private fun dropFirst(n: Int) {
        if (n <= 0) return
        synchronized(this) {
            val remaining = loadEvents().drop(n)
            if (remaining.isEmpty()) {
                prefs.edit().remove(KEY_EVENTS).apply()
            } else {
                prefs.edit().putString(KEY_EVENTS, saveEvents(remaining)).apply()
            }
        }
    }

    private fun loadEvents(): List<QueuedEvent> {
        val raw = prefs.getString(KEY_EVENTS, null) ?: return emptyList()
        return try {
            JsonParser.parseString(raw).asJsonArray.mapNotNull { el ->
                if (el.isJsonObject) QueuedEvent.fromJson(el.asJsonObject) else null
            }
        } catch (e: Exception) {
            Log.e(TAG, "埋点队列解析失败，清空: $e")
            prefs.edit().remove(KEY_EVENTS).apply()
            emptyList()
        }
    }

    private fun saveEvents(events: List<QueuedEvent>): String =
        events.joinToString(",") { it.toJson().toString() }.let { "[$it]" }

    // ── 诊断 ──

    /** 当前待上报事件数（诊断用）。 */
    fun pendingCount(): Int = synchronized(this) { loadEvents().size }
}
