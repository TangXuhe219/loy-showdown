package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch

/**
 * 全模式对局记录同步载荷构造（ADR-296）——纯函数，零 IO（可单测）。
 *
 * 本机记录 → 服务端 `POST /battle-records` 单条：
 * `{recordUid, mode, result, rounds, endedAt, myName, opponentName, mySlots, enemySlots}`。
 *
 * 纪律：
 * - **跳过 PVP 实战**（`assistant_sim` / `floating_assistant`）——走 `/pvp-battle-records`，不双写；
 * - 只带摘要：双方 6 槽的 `{name, form_name, slot_index, is_random}`，**不含逐回合**；
 * - `recordUid = record.id`（服务端 `(account_id, record_uid)` 幂等）。
 */
object ClientBattleRecordPayload {

    /** 允许同步的模式（与服务端白名单一致）。 */
    val SYNC_MODES = setOf(
        "pvp_ai",
        "local_sim",
        "draft_pve",
        "draft_pvp",
        "manual_record",
        "pvp_human",
        "pvp_room",
    )

    fun build(record: BattleHistoryRepository.BattleRecord): JsonObject? {
        if (record.matchType !in SYNC_MODES) return null
        return JsonObject().apply {
            addProperty("recordUid", record.id)
            addProperty("mode", record.matchType)
            addProperty("result", record.result)
            addProperty("rounds", record.totalTurns)
            if (record.endedAt.isNotBlank()) addProperty("endedAt", record.endedAt)
            record.myTeamName.trim().takeIf { it.isNotEmpty() }?.let { addProperty("myName", it) }
            record.enemyTeamName.trim().takeIf { it.isNotEmpty() }?.let { addProperty("opponentName", it) }
            add("mySlots", slots(record.myTeamSnapshotJson, record.myRandomSlots))
            add("enemySlots", slots(record.opponentTeamSnapshotJson, emptyList()))
        }
    }

    private fun slots(
        snapshotJson: String?,
        fallbackRandom: List<com.loyshowdown.core.common.RandomSlotRecord>,
    ): JsonArray {
        val views = BattleHistoryMerge.slotsFromLocalSnapshot(snapshotJson, fallbackRandom)
        val arr = JsonArray()
        views.forEachIndexed { index, slot ->
            if (slot?.name.isNullOrBlank()) return@forEachIndexed
            arr.add(
                JsonObject().apply {
                    addProperty("name", slot!!.name)
                    slot.formName?.takeIf { it.isNotBlank() }?.let { addProperty("form_name", it) }
                    addProperty("slot_index", index)
                    if (slot.isRandom) addProperty("is_random", true)
                },
            )
        }
        return arr
    }
}

/**
 * 全模式对局记录同步队列（ADR-296）——本地持久化 + best-effort 上传。
 *
 * 实际实现效果：
 * - `enqueue`：未登录也会入队（登录后 `flush` 补传）；同 `recordUid` 去重；上限 200 条；
 * - `flush`：单轮 ≤20 条批量 POST；成功（含 duplicates/skipped）即出队；网络/5xx 保留重试；
 * - 触发：`BattleHistoryRepository.save` 后 fire-and-forget + App 启动/登录恢复时 `start()`。
 *
 * 与统计上传（[BattleUploadRepository]）**互不影响**：本队列只服务个人记录回看。
 */
@Singleton
class ClientBattleRecordSync @Inject constructor(
    private val repository: ClientBattleRecordRepository,
    private val authRepository: AuthRepository,
    @ApplicationContext private val context: Context,
) {
    companion object {
        private const val TAG = "ClientRecordSync"
        private const val PREFS = "client_record_sync"
        private const val KEY_QUEUE = "queue_json"
        private const val KEY_BACKFILL_DONE = "backfill_done_v1"
        private const val MAX_QUEUE = 200
        private const val BATCH = 20
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val prefs by lazy { context.getSharedPreferences(PREFS, Context.MODE_PRIVATE) }

    @Volatile
    private var flushing = false

    init {
        // ADR-296：登录/会话恢复后自动补传（离线期间入队、未登录时保存的记录）。
        // 与 App 启动 flush 互补：登录可能发生在进程存活期间（启动时还没登录）。
        scope.launch {
            authRepository.sessionFlow.collect { session ->
                if (session != null) flush()
            }
        }
    }

    /** 入队并触发一次补传（fire-and-forget；失败只日志）。 */
    fun enqueue(record: BattleHistoryRepository.BattleRecord) {
        val payload = try {
            ClientBattleRecordPayload.build(record)
        } catch (e: Exception) {
            Log.w(TAG, "载荷构造失败 uid=${record.id}: ${e.message}")
            null
        } ?: return
        synchronized(this) {
            val queue = loadQueue()
            if (queue.any { it.stringOrNull("recordUid") == payload.stringOrNull("recordUid") }) return
            queue.add(payload)
            saveQueue(queue.takeLast(MAX_QUEUE))
        }
        flush()
    }

    /** 消费队列（幂等；登录态才发）。 */
    fun flush() {
        if (flushing) return
        scope.launch {
            flushing = true
            try {
                flushOnce()
            } catch (e: Exception) {
                Log.w(TAG, "补传失败（保留队列）: ${e.message}")
            } finally {
                flushing = false
            }
        }
    }

    /**
     * ADR-296：一次性回填本机已有记录（升级前保存的局，之前从未同步过）。
     *
     * 幂等：标记只做一次（SharedPreferences）；每条 `recordUid` 仍由服务端幂等兜底。
     * 未登录时队列保留，登录后由 `sessionFlow` 触发的 `flush` 补传。
     */
    suspend fun backfill(records: List<BattleHistoryRepository.BattleRecord>) {
        if (prefs.getBoolean(KEY_BACKFILL_DONE, false)) return
        var queued = 0
        for (record in records) {
            val payload = runCatching { ClientBattleRecordPayload.build(record) }.getOrNull() ?: continue
            val uid = payload.stringOrNull("recordUid") ?: continue
            synchronized(this) {
                val queue = loadQueue()
                if (queue.none { it.stringOrNull("recordUid") == uid }) {
                    queue.add(payload)
                    saveQueue(queue.takeLast(MAX_QUEUE))
                    queued += 1
                }
            }
        }
        prefs.edit().putBoolean(KEY_BACKFILL_DONE, true).apply()
        Log.i(TAG, "本机历史回填入队 $queued 条")
        flush()
    }

    private suspend fun flushOnce() {
        if (!authRepository.isLoggedIn()) return
        val batch: List<JsonObject> = synchronized(this) { loadQueue().take(BATCH) }
        if (batch.isEmpty()) return
        val ok = repository.upload(batch)
        if (!ok) return
        val sent = batch.mapNotNull { it.stringOrNull("recordUid") }.toSet()
        synchronized(this) {
            val rest = loadQueue().filter { it.stringOrNull("recordUid") !in sent }
            saveQueue(rest)
        }
        Log.i(TAG, "已上传 ${sent.size} 条全模式记录")
    }

    private fun loadQueue(): MutableList<JsonObject> {
        return try {
            val raw = prefs.getString(KEY_QUEUE, null) ?: return mutableListOf()
            val arr = JsonParser.parseString(raw)
            if (!arr.isJsonArray) return mutableListOf()
            arr.asJsonArray.mapNotNull { e -> e.takeIf { it.isJsonObject }?.asJsonObject }.toMutableList()
        } catch (e: Exception) {
            Log.w(TAG, "队列解析失败（重置）: ${e.message}")
            mutableListOf()
        }
    }

    private fun saveQueue(items: List<JsonObject>) {
        val arr = JsonArray()
        items.forEach { arr.add(it) }
        prefs.edit().putString(KEY_QUEUE, arr.toString()).apply()
    }

    private fun JsonObject.stringOrNull(key: String): String? =
        get(key)?.takeIf { !it.isJsonNull && it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString
}
