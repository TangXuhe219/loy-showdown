package com.loyshowdown.app.service

import android.content.Context
import android.os.Build
import android.util.Log
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.loyshowdown.app.BuildConfig
import com.loyshowdown.core.data.api.ErrorReportApi
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.DiagnosticReportRepository
import dagger.hilt.android.qualifiers.ApplicationContext
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * 客户端错误自动上报服务（A6，对齐 Flutter error_report_service + ADR-002）。
 *
 * 实际实现效果（2026-08-24）：
 * - [installCrashHandler]：注册全局崩溃捕获（链式保留系统默认 handler），崩溃后 fire-and-forget 上报；
 * - [report]：业务侧主动上报入口（event/level/message/stack），fire-and-forget；
 * - 队列有界（上限 200 条，满时丢弃最旧）；定时批量上报（10s 间隔 / 满 20 条双触发）；
 * - 批量 POST /client-errors/batch（**匿名**，无需 token），响应 202 视为成功；
 * - 失败静默丢弃（不重试），保证不阻塞主流程、不产生上报风暴；
 * - 上下文自动采集：app_version / build_number / os / client_player_id / account_id；
 *   client_player_id 首次生成后缓存于 SharedPreferences（稳定匿名设备标识）。
 *
 * 注意：本服务在 Application.onCreate 阶段经 Hilt EntryPoint 获取（早于普通 ViewModel 注入），
 * 依赖均为 @Singleton，可直接注入。
 *
 * ✅ 符合 L1-013（网络 IO 收敛）、L2-017（协程非阻塞）、ADR-002（匿名 + fingerprint 聚合）
 */
@Singleton
class ErrorReportService @Inject constructor(
    private val errorReportApi: ErrorReportApi,
    private val authRepository: AuthRepository,
    private val diagnosticReporter: DiagnosticReportRepository,
    @ApplicationContext private val appContext: Context,
) {
    companion object {
        private const val TAG = "ErrorReport"
        private const val MAX_QUEUE = 200
        private const val BATCH_SIZE = 20
        private const val FLUSH_INTERVAL_MS = 10_000L
        private const val PREFS = "error_report"
        private const val KEY_CLIENT_PLAYER_ID = "client_player_id"
    }

    /** 服务进程级协程作用域（脱离 ViewModel 生命周期）。 */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val queue = ArrayDeque<JsonObject>()
    private val installed = AtomicBoolean(false)
    private var lastFlushAt = 0L
    private var cachedClientPlayerId: String? = null

    /**
     * 注册全局崩溃捕获（幂等）。保留系统默认 handler，保证崩溃信息仍可被系统记录。
     */
    fun installCrashHandler() {
        if (!installed.compareAndSet(false, true)) return
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            report(
                event = "native_crash",
                level = "severe",
                message = throwable.message ?: throwable.javaClass.simpleName,
                stackTrace = Log.getStackTraceString(throwable),
            )
            // 链式：仍交给系统默认 handler（崩溃弹窗 / 进程终止行为不变）。
            previous?.uncaughtException(thread, throwable)
        }
        Log.i(TAG, "全局崩溃捕获已安装")
    }

    /** 主动上报一条错误（fire-and-forget；队列有界，满时丢弃最旧）。 */
    fun report(event: String, level: String = "severe", message: String, stackTrace: String? = null) {
        if (message.isBlank()) return
        val record = JsonObject().apply {
            addProperty("fingerprint", "$event|${message.take(200)}")
            addProperty("level", level)
            addProperty("event", event)
            addProperty("message", message.take(2000))
            stackTrace?.takeIf { it.isNotBlank() }?.let { addProperty("stack_trace", it.take(20000)) }
            addProperty("context_json", buildContext().toString())
        }
        synchronized(queue) {
            queue.addLast(record)
            while (queue.size > MAX_QUEUE) queue.removeFirst()
        }
        maybeFlush()
        // ADR-199 §4.4：同一事件同时进入「自动诊断汇总」（带账号/版本/处理状态；
        // 与匿名 client-errors 并存——后者保留匿名聚合历史，前者用于管理端统一处理）。
        runCatching {
            diagnosticReporter.report(
                event = event,
                level = when (level) {
                    "severe" -> "error"
                    "error" -> "error"
                    "warning" -> "warning"
                    else -> "info"
                },
                summary = message.take(500),
                context = mapOf(
                    "app_version" to BuildConfig.VERSION_NAME,
                    "build_number" to BuildConfig.VERSION_CODE.toString(),
                    "device_model" to "${Build.MANUFACTURER} ${Build.MODEL}",
                    "stack" to (stackTrace?.take(800) ?: ""),
                ),
            )
        }
    }

    /** 单条记录的上下文（环境快照 + 匿名/账号标识；采集失败字段缺省 'unknown'）。 */
    private fun buildContext(): JsonObject = JsonObject().apply {
        addProperty("app_version", BuildConfig.VERSION_NAME)
        addProperty("build_number", BuildConfig.VERSION_CODE.toString())
        addProperty("os", "android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
        addProperty("device_model", "${Build.MANUFACTURER} ${Build.MODEL}")
        addProperty("client_player_id", clientPlayerId())
        addProperty("account_id", authRepository.currentAccountId() ?: "unknown")
    }

    /** 匿名设备标识：首次生成 UUID 并持久化（对齐 Flutter secure_storage ensureClientPlayerId）。 */
    private fun clientPlayerId(): String {
        cachedClientPlayerId?.let { return it }
        val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val existing = prefs.getString(KEY_CLIENT_PLAYER_ID, null)
        val id = existing ?: UUID.randomUUID().toString().also {
            prefs.edit().putString(KEY_CLIENT_PLAYER_ID, it).apply()
        }
        cachedClientPlayerId = id
        return id
    }

    /** 触发批量上报（节流：距上次 ≥10s 或积压 ≥20 条才实际发送）。 */
    private fun maybeFlush() {
        val now = System.currentTimeMillis()
        synchronized(queue) {
            if (now - lastFlushAt < FLUSH_INTERVAL_MS && queue.size < BATCH_SIZE) return
            if (queue.isEmpty()) return
        }
        scope.launch { flush() }
    }

    /** 批量上报（best-effort：202 视为成功清空本批；异常静默丢弃）。 */
    private suspend fun flush() {
        val batch = synchronized(queue) {
            if (queue.isEmpty()) return
            lastFlushAt = System.currentTimeMillis()
            List(minOf(BATCH_SIZE, queue.size)) { queue.removeFirst() }
        }
        try {
            val body = JsonArray().apply { batch.forEach { add(it) } }
            val resp = withTimeoutOrNull(10_000) { errorReportApi.submitBatch(body) }
            if (resp?.isSuccessful == true) {
                Log.i(TAG, "错误上报成功: ${resp.body()}")
            } else {
                Log.w(TAG, "错误上报 HTTP ${resp?.code()}: ${resp?.errorBody()?.string()}")
            }
        } catch (e: Exception) {
            Log.w(TAG, "错误上报异常（静默丢弃）: $e")
        }
    }
}
