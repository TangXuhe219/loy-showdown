package com.loyshowdown.app.service

import android.content.Context
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.service.TrainingReferenceIndex
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

/**
 * 单文件种子热更（ADR-207；ADR-212 扩为两个文件）。
 *
 * 闭环：`GET {BASE_URL}/api/seed/{file}` → `If-None-Match`（未变 304 空体，常态零流量）
 * → 200 结构闸通过后 `.tmp` 原子替换 `filesDir/seed_cache/{file}` → 消费方下次读取生效；
 * 无缓存 / 校验失败一律回退内置副本（fail-open，不阻断任何功能）。
 *
 * 当前文件：
 * - `training_reference.json`：wiki 培养参考（ADR-093/207）；成功即失效 `TrainingReferenceIndex`。
 * - `skill_id_alias.json`：技能/特性 id→名权威表（ADR-210/211/212）——**与桌面共读同一份**
 *   （桌面经同一服务端通道走 `seedFileUpdater` 缓存，Android 落盘后由 FFI
 *   `protocol_load_skill_names` 在探针启动时加载）。
 *
 * 节流 24h，两文件共用一次检查窗。类名沿用历史，避免 DI / 调用点无谓改动。
 *
 * ✅ 符合 L2-017（suspend + Dispatchers.IO，不阻塞主线程）/ L1-013（网络 IO 收敛）/ L2-011（单文件拉取单点）
 */
@Singleton
class TrainingReferenceUpdater @Inject constructor(
    @ApplicationContext private val context: Context,
    private val okHttpClient: OkHttpClient,
) {
    companion object {
        private const val TAG = "SeedFileUpd"
        private const val PREFS_NAME = "training_reference_updater"
        private const val KEY_LAST_CHECK_MS = "last_check_ms"
        private const val KEY_ETAG = "etag"
        private const val KEY_ETAG_ALIAS = "etag_skill_alias"
        private const val FILE_NAME = "training_reference.json"
        private const val FILE_ALIAS = "skill_id_alias.json"
        private const val CACHE_DIR = "seed_cache"

        /** 节流 24h：源数据月级修订（README/ADR-093 §6），日级检查足够。 */
        private const val CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000L

        /**
         * 别名表热更落盘位置（ADR-212）。
         * FFI `protocol_load_skill_names` 的入参；文件不存在 = 回退种子库原名（fail-open）。
         */
        fun skillAliasFile(context: Context): File =
            File(File(context.filesDir, CACHE_DIR), FILE_ALIAS)
    }

    private val prefs by lazy {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    /** @param force 跳过节流窗（诊断/手动触发）；返回是否有任一文件被更新。 */
    suspend fun checkAndApply(force: Boolean = false): Boolean = withContext(Dispatchers.IO) {
        val now = System.currentTimeMillis()
        if (!force && now - prefs.getLong(KEY_LAST_CHECK_MS, 0L) < CHECK_INTERVAL_MS) {
            return@withContext false
        }
        prefs.edit().putLong(KEY_LAST_CHECK_MS, now).apply()

        var applied = false
        // ADR-212：名字表（桌面同款文件）——落盘后由 FFI 在探针启动时加载。
        if (
            fetchSeedFile(FILE_ALIAS, KEY_ETAG_ALIAS, skillAliasFile(context)) { text ->
                val aliases = JSONObject(text).optJSONObject("aliases")
                aliases != null && aliases.length() > 0
            }
        ) {
            applied = true
            android.util.Log.i(TAG, "名字表热更已应用（$FILE_ALIAS）")
        }
        if (
            fetchSeedFile(FILE_NAME, KEY_ETAG, TrainingReferenceIndex.hotfixFile(context)) { text ->
                val forms = JSONObject(text).optJSONObject("forms")
                forms != null && forms.length() > 0
            }
        ) {
            TrainingReferenceIndex.invalidate()
            applied = true
            android.util.Log.i(TAG, "培养参考热更已应用（$FILE_NAME）")
        }
        applied
    }

    /** 单文件拉取 + ETag 重验证 + 结构闸 + 原子替换；返回是否落盘新内容。 */
    private fun fetchSeedFile(
        fileName: String,
        etagKey: String,
        target: File,
        isStructurallyValid: (String) -> Boolean,
    ): Boolean = runCatching {
        val builder = Request.Builder().url("${ServerConfig.BASE_URL}/api/seed/$fileName").get()
        prefs.getString(etagKey, null)
            ?.takeIf { it.isNotBlank() }
            ?.let { builder.header("If-None-Match", it) }
        okHttpClient.newCall(builder.build()).execute().use { response ->
            if (response.code == 304) return@runCatching false
            if (!response.isSuccessful) return@runCatching false
            val text = response.body?.string()?.takeIf { it.isNotBlank() } ?: return@runCatching false
            // 结构闸：只接受期望形态，防半截/错误页落盘。
            if (!isStructurallyValid(text)) return@runCatching false
            target.parentFile?.mkdirs()
            val tmp = File(target.parentFile, "$fileName.tmp")
            tmp.writeText(text)
            if (!tmp.renameTo(target)) {
                tmp.delete()
                return@runCatching false
            }
            response.header("ETag")?.let { prefs.edit().putString(etagKey, it).apply() }
            true
        }
    }.onFailure {
        android.util.Log.w(TAG, "种子热更失败（保留既有缓存/内置副本）: $fileName $it")
    }.getOrDefault(false)
}
