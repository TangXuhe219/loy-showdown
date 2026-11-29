package com.loyshowdown.core.data.repository

import android.content.Context
import android.util.Log
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.loyshowdown.core.data.api.DiagnosticApi
import com.loyshowdown.core.data.util.ReportSanitizer
import dagger.hilt.android.qualifiers.ApplicationContext
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * 自动诊断汇总上报（ADR-199 §4）——Android 侧。
 *
 * 实际实现效果：
 * - [report]：采集点入口。归一化摘要 → 指纹 → 5 分钟去重 → 写入 SharedPreferences spool
 *   → fire-and-forget 触发一次 flush；
 * - spool 有界（50 条 / 7 天），上行 `POST /diagnostics/reports`（JWT）；
 * - 失败退避：30s×2^n 上限 6h；401/403 长退避（等登录态）；400/413 丢弃该批（数据非法）；
 * - 成功剔除已发条目，保留剩余。
 *
 * 隐私（ADR-172 §四 / ADR-199 §4.8）：**不上传原始帧 / 令牌 / 账号 id 原文**；
 * context 的敏感键递归掩码，字符串走 [sanitizeText]；显示名/精灵名保留。
 *
 * ✅ 符合 L1-013（网络 IO 收敛 Repository）、L2-017（协程非阻塞 + Dispatchers.IO）
 */
@Singleton
class DiagnosticReportRepository @Inject constructor(
    private val diagnosticApi: DiagnosticApi,
    private val authRepository: AuthRepository,
    @ApplicationContext private val appContext: Context,
) {
    companion object {
        private const val TAG = "LoyDiagnostics"
        private const val PREFS = "loy_diagnostics"
        private const val KEY_SPOOL = "spool"
        private const val KEY_FAILURES = "failures"
        private const val KEY_NEXT_AT = "next_at"
        private const val MAX_ITEMS = 50
        private const val MAX_BATCH = 20
        private const val MAX_AGE_MS = 7L * 24 * 3600 * 1000
        private const val DEDUPE_MS = 5L * 60 * 1000
        private const val MAX_BACKOFF_MS = 6L * 3600 * 1000
    }

    private val prefs = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()

    /** 采集点入口（非挂起；内部 IO 都在 scope 中）。 */
    fun report(
        event: String,
        level: String,
        summary: String,
        context: Map<String, Any?> = emptyMap(),
    ) {
        if (event.isBlank() || summary.isBlank()) return
        scope.launch {
            val fingerprint = buildFingerprint(event, summary)
            mutex.withLock {
                val spool = loadSpool()
                val now = System.currentTimeMillis()
                if (spool.any { it.fingerprint == fingerprint && now - it.createdAt < DEDUPE_MS }) {
                    return@withLock
                }
                val item = SpoolItem(
                    id = UUID.randomUUID().toString(),
                    fingerprint = fingerprint,
                    event = event,
                    level = level,
                    summary = sanitizeText(summary).take(2000),
                    context = redactMap(context),
                    createdAt = now,
                )
                val pruned = (spool + item)
                    .filter { now - it.createdAt < MAX_AGE_MS }
                    .takeLast(MAX_ITEMS)
                saveSpool(pruned)
            }
            flushInternal(force = false)
        }
    }

    /** 立即尝试上行（启动/设置页可主动调用；失败按退避）。 */
    fun flush() {
        scope.launch { flushInternal(force = true) }
    }

    private suspend fun flushInternal(force: Boolean) {
        mutex.withLock {
            val now = System.currentTimeMillis()
            val nextAt = prefs.getLong(KEY_NEXT_AT, 0L)
            if (!force && now < nextAt) return
            val spool = loadSpool()
            if (spool.isEmpty()) return
            val token = authRepository.getAccessTokenValue()
            if (token.isNullOrBlank()) {
                // 未登录：长退避，等下次启动/登录后重试（不丢数据）。
                prefs.edit().putLong(KEY_NEXT_AT, now + MAX_BACKOFF_MS).apply()
                return
            }
            val batch = spool.take(MAX_BATCH)
            val body = JsonArray().apply {
                batch.forEach { item ->
                    add(JsonObject().apply {
                        addProperty("fingerprint", item.fingerprint)
                        addProperty("event", item.event)
                        addProperty("level", item.level)
                        addProperty("summary", item.summary)
                        addProperty("platform", "android")
                        add("context", item.context)
                    })
                }
            }
            try {
                val response = diagnosticApi.submitBatch(body, "Bearer $token")
                if (response.isSuccessful) {
                    val sentIds = batch.mapNotNull { it.id }.toSet()
                    val kept = loadSpool().filterNot { it.id != null && it.id in sentIds }
                    saveSpool(kept)
                    prefs.edit().putLong(KEY_FAILURES, 0L).putLong(KEY_NEXT_AT, 0L).apply()
                    Log.i(TAG, "诊断上报成功 sent=${batch.size} kept=${kept.size}")
                } else {
                    val code = response.code()
                    if (code == 400 || code == 413) {
                        val dropped = batch.mapNotNull { it.id }.toSet()
                        saveSpool(loadSpool().filterNot { it.id != null && it.id in dropped })
                        prefs.edit().putLong(KEY_FAILURES, 0L).putLong(KEY_NEXT_AT, 0L).apply()
                        Log.w(TAG, "诊断上报被拒（$code）⇒ 丢弃该批 ${batch.size} 条")
                    } else {
                        backoff(now, code == 401 || code == 403)
                        Log.w(TAG, "诊断上报失败 HTTP $code（保留 ${spool.size} 条）")
                    }
                }
            } catch (e: Exception) {
                backoff(now, false)
                Log.w(TAG, "诊断上报异常：${e.message}")
            }
        }
    }

    private fun backoff(now: Long, longBackoff: Boolean) {
        val failures = prefs.getLong(KEY_FAILURES, 0L) + 1
        val delay = if (longBackoff) {
            MAX_BACKOFF_MS
        } else {
            minOf(30_000L * (1L shl minOf(failures, 10L).toInt()), MAX_BACKOFF_MS)
        }
        prefs.edit().putLong(KEY_FAILURES, failures).putLong(KEY_NEXT_AT, now + delay).apply()
    }

    private fun buildFingerprint(event: String, summary: String): String {
        val normalized = summary
            .replace(Regex("0x[0-9a-f]+", RegexOption.IGNORE_CASE), "#")
            .replace(Regex("\\b[0-9a-f]{8,}\\b", RegexOption.IGNORE_CASE), "#")
            .replace(Regex("\\d+"), "#")
            .replace(Regex("\\s+"), " ")
            .trim()
            .take(160)
        return "$event|$normalized|android"
    }

    private fun sanitizeText(text: String): String = ReportSanitizer.sanitizeText(text)

    private fun redactMap(input: Map<String, Any?>): JsonObject {
        val out = JsonObject()
        input.forEach { (key, value) ->
            when {
                ReportSanitizer.SECRET_KEY.matches(key) -> out.addProperty(key, "***")
                value == null -> out.addProperty(key, null as String?)
                value is Number || value is Boolean -> out.addProperty(key, value.toString())
                value is String -> out.addProperty(key, sanitizeText(value))
                else -> out.addProperty(key, sanitizeText(value.toString()))
            }
        }
        return out
    }

    /** spool 条目（json 反序列化的最小视图）。 */
    private data class SpoolItem(
        val id: String?,
        val fingerprint: String,
        val event: String,
        val level: String,
        val summary: String,
        val context: JsonObject,
        val createdAt: Long,
    )

    private fun loadSpool(): List<SpoolItem> {
        val raw = prefs.getString(KEY_SPOOL, null) ?: return emptyList()
        return runCatching {
            com.google.gson.JsonParser.parseString(raw).asJsonArray.mapNotNull { element ->
                val obj = element.asJsonObject
                SpoolItem(
                    id = obj.get("id")?.takeIf { !it.isJsonNull }?.asString,
                    fingerprint = obj.get("fingerprint")?.asString ?: return@mapNotNull null,
                    event = obj.get("event")?.asString ?: "",
                    level = obj.get("level")?.asString ?: "warning",
                    summary = obj.get("summary")?.asString ?: "",
                    context = obj.getAsJsonObject("context") ?: JsonObject(),
                    createdAt = obj.get("created_at")?.asLong ?: 0L,
                )
            }
        }.getOrDefault(emptyList())
    }

    private fun saveSpool(items: List<SpoolItem>) {
        val array = JsonArray()
        items.forEach { item ->
            array.add(JsonObject().apply {
                item.id?.let { addProperty("id", it) }
                addProperty("fingerprint", item.fingerprint)
                addProperty("event", item.event)
                addProperty("level", item.level)
                addProperty("summary", item.summary)
                add("context", item.context)
                addProperty("created_at", item.createdAt)
            })
        }
        prefs.edit().putString(KEY_SPOOL, array.toString()).apply()
    }
}
