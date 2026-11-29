package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.OnlineMatchApi
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.IOException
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
 * 在线对局结果上报持久化队列（OP1-17 · 2026-09-03，对齐 Flutter match_report_queue_service）。
 *
 * 实际实现效果：
 * - **持久化队列**：对局结束入队（room_id，SharedPreferences JSON），离线/失败不丢；
 * - **4 状态机**：pending → processing → completed（200 成功 / 幂等重放）或
 *   permanent_failure（400/404/重试上限）；401 refresh 失败 = authFailed → 标记当前任务
 *   permanent_failure + 中断本轮循环（后续任务保持 pending，重新登录后继续）；
 * - **退避重试**：30s × 2^(retryCount-1)，上限 6h，maxRetries 10 → permanent_failure；
 * - **崩溃恢复**：[restore] 启动时把 processing → pending（上次进程崩溃未完成的任务）；
 * - **自动消费**：[processPending]（App 启动/登录恢复）消费到期 pending 任务；
 * - **幂等**：body 仅 {room_id}（零信任），服务端按房间权威落库 + room_id 幂等重放；
 * - **终态清理**：[cleanupTerminal] 删除 7 天前 completed/permanent_failure 记录。
 *
 * 语义对照参考端 match_report_queue_service.dart：maxRetries=10 / 初始退避 30s /
 * 上限 6h / 7 天保留 / 401 中断 processAll——均一致。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class MatchReportQueueRepository @Inject constructor(
    private val onlineMatchApi: OnlineMatchApi,
    private val authRepository: AuthRepository,
    @ApplicationContext private val context: Context,
) {
    companion object {
        private const val TAG = "MatchReportQueue"
        private const val PREFS = "match_report_queue"
        private const val KEY_TASKS = "tasks_json"
        private const val KEY_TERMINAL = "terminal_json"

        /** 最大重试次数（达到后标记 permanent_failure，对齐参考端 maxRetries）。 */
        private const val MAX_RETRIES = 10
        /** 初始退避：首次失败后 30s 重试。 */
        private const val INITIAL_BACKOFF_MS = 30_000L
        /** 退避上限 6h（当前 maxRetries=10 时最大退避约 4.27h，6h 为安全阀）。 */
        private const val MAX_BACKOFF_MS = 6 * 60 * 60 * 1000L
        /** 自动轮询间隔 30s（对齐参考端 _defaultPollInterval）。 */
        private const val AUTO_POLL_INTERVAL_MS = 30_000L
        /** 终态记录保留 7 天。 */
        private const val TERMINAL_RETENTION_MS = 7L * 24 * 60 * 60 * 1000
        /** 终态记录上限（超限丢最旧，防无限膨胀）。 */
        private const val TERMINAL_MAX = 200

        // 状态常量
        private const val STATUS_PENDING = "pending"
        private const val STATUS_PROCESSING = "processing"
        private const val STATUS_COMPLETED = "completed"
        private const val STATUS_PERMANENT_FAILURE = "permanent_failure"
    }

    /** 队列任务（持久化 JSON 字段与参考端 drift 表列一一对应）。 */
    data class ReportTask(
        val roomId: String,
        val status: String = STATUS_PENDING,
        val retryCount: Int = 0,
        /** 下次重试时间戳（ms；未到期任务本轮不取）。 */
        val nextRetryAtMs: Long = 0L,
        val lastError: String? = null,
        val updatedAtMs: Long = System.currentTimeMillis(),
        val createdAtMs: Long = System.currentTimeMillis(),
    ) {
        fun toJson(): com.google.gson.JsonObject = com.google.gson.JsonObject().apply {
            addProperty("room_id", roomId)
            addProperty("status", status)
            addProperty("retry_count", retryCount)
            addProperty("next_retry_at_ms", nextRetryAtMs)
            lastError?.let { addProperty("last_error", it) }
            addProperty("updated_at_ms", updatedAtMs)
            addProperty("created_at_ms", createdAtMs)
        }

        companion object {
            fun fromJson(json: com.google.gson.JsonObject): ReportTask = ReportTask(
                roomId = json.get("room_id")?.takeIf { !it.isJsonNull }?.asString ?: "",
                status = json.get("status")?.takeIf { !it.isJsonNull }?.asString ?: STATUS_PENDING,
                retryCount = json.get("retry_count")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt ?: 0,
                nextRetryAtMs = json.get("next_retry_at_ms")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asLong ?: 0L,
                lastError = json.get("last_error")?.takeIf { !it.isJsonNull }?.asString,
                updatedAtMs = json.get("updated_at_ms")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asLong
                    ?: System.currentTimeMillis(),
                createdAtMs = json.get("created_at_ms")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asLong
                    ?: System.currentTimeMillis(),
            )
        }
    }

    /** 服务进程级协程作用域（队列消费用）。 */
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

    @Volatile
    private var flushing = false

    /** 自动轮询 Job（对齐参考端 startAutoPoll：每 30s 处理到期任务 + 清理）。 */
    private var pollJob: Job? = null

    /**
     * 启动自动轮询（App 启动时调用；幂等——已启动则忽略）。
     *
     * 对齐参考端 startAutoPoll interval=30s：周期性消费到期 pending 任务（退避到期重试）
     * + 清理 7 天前终态记录。未登录时 flushOnce 内部保持 pending 不重试，登录后恢复。
     */
    fun startAutoPoll() {
        if (pollJob?.isActive == true) return
        pollJob = scope.launch {
            Log.i(TAG, "自动轮询已启动 interval=30s")
            while (isActive) {
                delay(AUTO_POLL_INTERVAL_MS)
                // 崩溃恢复（幂等：仅把 processing→pending）后消费到期任务。
                restore()
                flushOnce()
            }
        }
    }

    /** 停止自动轮询（进程销毁时由持有方调用；当前不主动停止以保后台补传）。 */
    fun stopAutoPoll() {
        pollJob?.cancel()
        pollJob = null
    }

    // ──────────────────────────────────────────
    // 入队
    // ──────────────────────────────────────────

    /**
     * 在线对局结束入队并立即触发一轮消费（fire-and-forget）。
     *
     * 幂等：同 roomId 已存在 pending/processing 任务则跳过（防重入）；
     * 已 completed / permanent_failure 的同 roomId 也跳过（对局唯一，无需重复上报）。
     */
    suspend fun enqueueAndFlush(roomId: String) = withContext(Dispatchers.IO) {
        enqueue(roomId)
        flushOnce()
    }

    private fun enqueue(roomId: String) {
        if (roomId.isBlank()) return
        synchronized(this) {
            val tasks = loadTasks()
            if (tasks.any { it.roomId == roomId && it.status != STATUS_COMPLETED && it.status != STATUS_PERMANENT_FAILURE }) {
                Log.i(TAG, "同 roomId 任务已存在，跳过入队: $roomId")
                return
            }
            // 同 roomId 已终态也跳过（该房间已上报/已永久失败，幂等无需重发）。
            if (tasks.any { it.roomId == roomId }) return
            prefs.edit()
                .putString(KEY_TASKS, saveTasks(tasks + ReportTask(roomId = roomId)))
                .apply()
            Log.i(TAG, "入队 roomId=$roomId")
        }
    }

    // ──────────────────────────────────────────
    // 消费
    // ──────────────────────────────────────────

    /**
     * 消费到期 pending 任务（App 启动 / 登录恢复时调用；幂等）。
     *
     * 先 [restore] 崩溃恢复（processing → pending），再逐任务处理直到
     * 无到期任务或 401 中断。内部全 try-catch，不向上抛。
     */
    fun processPending() {
        if (flushing) return
        scope.launch {
            restore()
            flushOnce()
        }
    }

    /** 单轮消费（并发防重入；401 refresh 失败中断本轮）。 */
    private suspend fun flushOnce() {
        if (flushing) return
        flushing = true
        try {
            while (true) {
                val now = System.currentTimeMillis()
                val task = synchronized(this) {
                    loadTasks()
                        .firstOrNull { it.status == STATUS_PENDING && it.nextRetryAtMs <= now }
                } ?: break

                // 标记 processing（防其他轮次重复选取）。
                updateStatus(task.roomId, STATUS_PROCESSING)

                val outcome = processOne(task)
                when (outcome) {
                    Outcome.SUCCESS -> {
                        markCompleted(task)
                        Log.i(TAG, "上报成功 roomId=${task.roomId}")
                    }
                    Outcome.NO_TOKEN -> {
                        // 未登录：任务还原 pending、不计重试、中断本轮（等待重新登录后 processPending 补传）。
                        updateStatus(task.roomId, STATUS_PENDING)
                        return
                    }
                    is Outcome.RETRYABLE -> {
                        scheduleRetry(task.copy(lastError = outcome.reason))
                    }
                    is Outcome.PERMANENT -> {
                        markPermanent(task, outcome.reason)
                    }
                    is Outcome.AUTH_FAILED -> {
                        markPermanent(task, outcome.reason)
                        Log.w(TAG, "401 刷新失败，中断本轮（后续任务保持 pending 等重新登录）")
                        return
                    }
                }
            }
            cleanupTerminal()
        } finally {
            flushing = false
        }
    }

    /** 单任务处理结果。SUCCESS/NO_TOKEN 无附加信息；其余携带失败原因。 */
    private sealed class Outcome {
        object SUCCESS : Outcome()
        /** 未登录：任务保持 pending 且不计重试（登录后 processPending 恢复）。 */
        object NO_TOKEN : Outcome()
        class RETRYABLE(val reason: String?) : Outcome()
        class PERMANENT(val reason: String) : Outcome()
        class AUTH_FAILED(val reason: String) : Outcome()
    }

    /**
     * 处理单个任务：调 /match/report（仅 {room_id} 零信任）→ 分类。
     *
     * 错误三分法对齐参考端 reportMatch：
     * - 200 → SUCCESS（含幂等重放）；
     * - 409 → RETRYABLE（对局尚未结束）；网络/IO 异常 → RETRYABLE；
     * - 400/404 → PERMANENT；401 刷新一次后仍 401 → AUTH_FAILED。
     */
    private suspend fun processOne(task: ReportTask): Outcome {
        val token = authRepository.getAccessTokenValue()
        if (token == null) {
            // 未登录：不标记失败、不计重试，保持 pending 等待重新登录后补传。
            Log.i(TAG, "未登录，任务保持 pending: roomId=${task.roomId}")
            return Outcome.NO_TOKEN
        }
        val body = com.google.gson.JsonObject().apply { addProperty("room_id", task.roomId) }
        return try {
            val resp = onlineMatchApi.reportMatch(body.toString(), "Bearer $token")
            when (resp.code()) {
                200 -> Outcome.SUCCESS
                401 -> {
                    // 401：刷新 token 一次再重试；仍失败 → authFailed（中断本轮）。
                    val refreshed = try {
                        authRepository.restore()
                        true
                    } catch (e: Exception) {
                        Log.w(TAG, "401 后刷新失败: ${e.message}")
                        false
                    }
                    if (!refreshed) return Outcome.AUTH_FAILED("401 刷新失败")
                    val newToken = authRepository.getAccessTokenValue()
                    if (newToken == null) return Outcome.AUTH_FAILED("401 刷新后仍无 token")
                    val retry = onlineMatchApi.reportMatch(body.toString(), "Bearer $newToken")
                    if (retry.code() == 200) Outcome.SUCCESS else Outcome.AUTH_FAILED("401 重试仍失败 HTTP ${retry.code()}")
                }
                409 -> Outcome.RETRYABLE("对局尚未结束（HTTP 409）")
                else -> {
                    // 400 badRequest / 404 notFound → permanent（参考端三分法）。
                    Outcome.PERMANENT("HTTP ${resp.code()}")
                }
            }
        } catch (e: IOException) {
            Log.w(TAG, "网络异常（可重试）roomId=${task.roomId}: ${e.message}")
            Outcome.RETRYABLE("网络异常: ${e.message}")
        } catch (e: Exception) {
            Log.w(TAG, "上报异常（按可重试处理）roomId=${task.roomId}: ${e.message}")
            Outcome.RETRYABLE("上报异常: ${e.message}")
        }
    }

    // ──────────────────────────────────────────
    // 状态流转
    // ──────────────────────────────────────────

    private fun markCompleted(task: ReportTask) {
        removeTask(task.roomId)
        appendTerminal(task.copy(status = STATUS_COMPLETED, lastError = null))
    }

    private fun scheduleRetry(task: ReportTask) {
        val newRetryCount = task.retryCount + 1
        if (newRetryCount >= MAX_RETRIES) {
            markPermanent(task.copy(retryCount = newRetryCount), task.lastError ?: "重试上限($MAX_RETRIES)")
            return
        }
        val backoff = calculateBackoff(newRetryCount)
        updateTask(
            task.copy(
                status = STATUS_PENDING,
                retryCount = newRetryCount,
                nextRetryAtMs = System.currentTimeMillis() + backoff,
                lastError = task.lastError,
                updatedAtMs = System.currentTimeMillis(),
            )
        )
        Log.i(TAG, "退避重试 roomId=${task.roomId} retryCount=$newRetryCount backoff=${backoff}ms")
    }

    private fun markPermanent(task: ReportTask, reason: String) {
        removeTask(task.roomId)
        appendTerminal(task.copy(status = STATUS_PERMANENT_FAILURE, lastError = reason, updatedAtMs = System.currentTimeMillis()))
        Log.w(TAG, "永久失败 roomId=${task.roomId} reason=$reason")
    }

    /** 计算退避：30s * 2^(retryCount-1)，上限 6h（对齐参考端 _calculateBackoff）。 */
    private fun calculateBackoff(retryCount: Int): Long {
        val ms = INITIAL_BACKOFF_MS * (1L shl (retryCount - 1))
        return minOf(ms, MAX_BACKOFF_MS)
    }

    // ──────────────────────────────────────────
    // 崩溃恢复 / 清理
    // ──────────────────────────────────────────

    /** 崩溃恢复：把 processing → pending（对齐参考端 restore）。 */
    private fun restore() {
        synchronized(this) {
            val tasks = loadTasks()
            var changed = false
            val restored = tasks.map {
                if (it.status == STATUS_PROCESSING) {
                    changed = true
                    it.copy(status = STATUS_PENDING, updatedAtMs = System.currentTimeMillis())
                } else it
            }
            if (changed) {
                prefs.edit().putString(KEY_TASKS, saveTasks(restored)).apply()
                Log.i(TAG, "崩溃恢复：重置 processing → pending")
            }
        }
    }

    /** 清理 7 天前终态记录（对齐参考端 cleanupOldRecords）。 */
    private fun cleanupTerminal() {
        synchronized(this) {
            val cutoff = System.currentTimeMillis() - TERMINAL_RETENTION_MS
            val terminal = loadTerminal().filter { it.updatedAtMs > cutoff }
            if (terminal.size != loadTerminal().size) {
                prefs.edit().putString(KEY_TERMINAL, saveTasks(terminal)).apply()
                Log.i(TAG, "清理 ${loadTerminal().size - terminal.size} 条 7 天前终态记录")
            }
        }
    }

    // ──────────────────────────────────────────
    // 持久化辅助
    // ──────────────────────────────────────────

    private fun updateStatus(roomId: String, status: String) {
        updateTaskByRoomId(roomId) { it.copy(status = status, updatedAtMs = System.currentTimeMillis()) }
    }

    private fun updateTask(updated: ReportTask) {
        updateTaskByRoomId(updated.roomId) { updated }
    }

    private fun updateTaskByRoomId(roomId: String, transform: (ReportTask) -> ReportTask) {
        synchronized(this) {
            val tasks = loadTasks().map { if (it.roomId == roomId) transform(it) else it }
            prefs.edit().putString(KEY_TASKS, saveTasks(tasks)).apply()
        }
    }

    private fun removeTask(roomId: String) {
        synchronized(this) {
            val remaining = loadTasks().filterNot { it.roomId == roomId }
            if (remaining.isEmpty()) {
                prefs.edit().remove(KEY_TASKS).apply()
            } else {
                prefs.edit().putString(KEY_TASKS, saveTasks(remaining)).apply()
            }
        }
    }

    private fun appendTerminal(record: ReportTask) {
        synchronized(this) {
            val terminal = (loadTerminal() + record).takeLast(TERMINAL_MAX)
            prefs.edit().putString(KEY_TERMINAL, saveTasks(terminal)).apply()
        }
    }

    private fun loadTasks(): List<ReportTask> = loadList(KEY_TASKS)

    private fun loadTerminal(): List<ReportTask> = loadList(KEY_TERMINAL)

    private fun loadList(key: String): List<ReportTask> {
        val raw = prefs.getString(key, null) ?: return emptyList()
        return try {
            JsonParser.parseString(raw).asJsonArray.mapNotNull { el ->
                if (el.isJsonObject) ReportTask.fromJson(el.asJsonObject) else null
            }
        } catch (e: Exception) {
            Log.e(TAG, "队列解析失败，清空: $e")
            prefs.edit().remove(key).apply()
            emptyList()
        }
    }

    private fun saveTasks(tasks: List<ReportTask>): String =
        tasks.joinToString(",") { it.toJson().toString() }.let { "[$it]" }

    // ── 暴露测试/诊断用 ──

    /** 当前待处理任务数（诊断日志用）。 */
    fun pendingCount(): Int = synchronized(this) { loadTasks().size }
}
