package com.loyshowdown.core.data.repository

import android.content.Context
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.api.AnalyticsUploadApi
import dagger.hilt.android.qualifiers.ApplicationContext
import java.security.MessageDigest
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import android.util.Log

/**
 * PVE 推算样本采集（ADR-311 · B49-b）：**本地必存 + 上报**。
 *
 * 与 Web `pveSample.ts` / `pveSamplePayload.ts` 同口径（同一 `pve_nature_sample/v1` 契约）：
 * - **本地必存**：先写 SharedPreferences 队列，再尝试上报；未登录/失败都不丢样本；
 * - **幂等**：`sample_uid` 由载荷指纹决定（服务端 `UNIQUE(account_id, sample_uid)`）；
 * - **两级指纹**：`input_uid` 只哈希输入（不含 label）⇒ 补真值标签前后同值、可配对；
 *   `sample_uid` 哈希全量 ⇒ 带标签样本独立成行，不覆盖盲样本。
 *
 * 🔴 硬规则（ADR-311）：
 * - 每回合伤害只采**用户实测值**，引擎预测不写入（预测入样会让标定自证）；
 * - 真值标签只记录、**绝不回灌推断**；另记来源与「是否看结果后填」供下游降权；
 * - 4xx 视为契约/权限问题 ⇒ 标记终结不再重试（对齐 Web「4xx 丢弃」），503/网络则保留。
 *
 * ✅ 符合 L1-013（IO 收敛 Repository）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class PveSampleRepository @Inject constructor(
    private val api: AnalyticsUploadApi,
    private val authRepository: AuthRepository,
    @ApplicationContext private val context: Context,
) {
    companion object {
        private const val TAG = "PveSample"
        private const val PREFS = "pve_sample_queue"
        private const val KEY_QUEUE = "samples_json"
        /** 本地队列上限（超出丢最旧；与 Web MAX_QUEUE 同量级）。 */
        private const val MAX_QUEUE = 200
        /** 单批上限（服务端 MAX_BATCH = 100）。 */
        private const val MAX_BATCH = 100
    }

    /** 队列条目：载荷原文 + 是否已上报。 */
    private data class Entry(val payload: JsonObject, val uploaded: Boolean)

    private fun prefs() = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun readQueue(): MutableList<Entry> {
        val raw = prefs().getString(KEY_QUEUE, null) ?: return mutableListOf()
        return runCatching {
            JsonParser.parseString(raw).asJsonArray.map { Entry(it.asJsonObject, false) }.toMutableList()
        }.getOrElse { mutableListOf() }
    }

    private fun writeQueue(entries: List<Entry>) {
        val arr = com.google.gson.JsonArray()
        entries.takeLast(MAX_QUEUE).forEach { arr.add(it.payload) }
        prefs().edit().putString(KEY_QUEUE, arr.toString()).apply()
    }

    /** 供设置页/诊断自查：本地样本条数（含未上传）。 */
    fun localCount(): Int = readQueue().size

    /**
     * 记一条样本：补两级指纹 → 本地必存（同 uid 去重）→ 尝试上报。
     *
     * [payload] 由调用方组装（不含 `sample_uid` / `input_uid` / `captured_at`）。
     */
    suspend fun record(payload: JsonObject) = withContext(Dispatchers.IO) {
        val withTime = JsonObject().apply {
            addProperty("captured_at", nowIso8601())
            addProperty("app_version", appVersion())
        }
        payload.entrySet().forEach { (k, v) -> withTime.add(k, v) }

        // 两级指纹（不含 label 算 input_uid ⇒ 盲样本与带标签样本可配对）
        val blind = JsonObject().apply {
            withTime.entrySet().forEach { (k, v) -> if (k != "captured_at" && k != "app_version") add(k, v) }
            add("label", com.google.gson.JsonNull.INSTANCE)
        }
        val inputUid = sha256Hex(blind.toString()).take(16)
        val sampleUid = sha256Hex(withTime.toString()).take(16)
        withTime.addProperty("input_uid", inputUid)
        withTime.addProperty("sample_uid", sampleUid)

        val queue = readQueue()
        if (queue.none { it.payload.get("sample_uid")?.asString == sampleUid }) {
            queue.add(Entry(withTime, false))
            writeQueue(queue)
        }
        flushInternal()
    }

    /** 尝试上报队列中未上传的样本（App 启动/推算后调用，失败不阻断）。 */
    suspend fun flush() = withContext(Dispatchers.IO) { flushInternal() }

    private suspend fun flushInternal() {
        val token = authRepository.getAccessTokenValue() ?: return
        val queue = readQueue()
        val pending = queue.filter { !it.uploaded }.take(MAX_BATCH)
        if (pending.isEmpty()) return

        val body = JsonObject().apply {
            add("samples", com.google.gson.JsonArray().apply { pending.forEach { add(it.payload) } })
        }
        runCatching { api.uploadDamageSamples(body, "Bearer $token") }
            .onSuccess { resp ->
                when {
                    resp.isSuccessful -> {
                        val pendingUids = pending.mapNotNull { it.payload.get("sample_uid")?.asString }.toSet()
                        writeQueue(queue.filterNot { it.payload.get("sample_uid")?.asString in pendingUids })
                        Log.i(TAG, "样本已上报 ${pendingUids.size} 条")
                    }
                    // 契约/权限问题：重试无用 ⇒ 下线该批（与 Web「4xx 丢弃」同口径），不阻塞后续
                    resp.code() in 400..499 -> {
                        val pendingUids = pending.mapNotNull { it.payload.get("sample_uid")?.asString }.toSet()
                        writeQueue(queue.filterNot { it.payload.get("sample_uid")?.asString in pendingUids })
                        Log.w(TAG, "样本上报 ${resp.code()}（契约/权限，下线不重试）")
                    }
                    else -> Log.w(TAG, "样本上报失败 ${resp.code()}（保留待重试）")
                }
            }
            .onFailure { Log.w(TAG, "样本上报异常（保留待重试）", it) }
    }

    private fun sha256Hex(text: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun nowIso8601(): String =
        java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", java.util.Locale.US)
            .apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
            .format(java.util.Date())

    private fun appVersion(): String = runCatching {
        val pm = context.packageManager
        pm.getPackageInfo(context.packageName, 0).versionName ?: "android"
    }.getOrDefault("android")
}
