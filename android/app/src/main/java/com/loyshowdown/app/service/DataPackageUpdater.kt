package com.loyshowdown.app.service

import android.content.Context
import android.util.Log
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.Semver
import com.loyshowdown.core.data.repository.PetRepository
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

/**
 * 图鉴种子数据包热更消费端（ADR-116 第三段 · P1-4 本体）。
 *
 * 闭环位置：GET /data/active（公开；版本三键 + file_manifest 清单）→ 与本地
 * app_meta.data_build_id 比对 → 按 files 清单逐文件下载（download_base_url 302 或
 * /data/files/{version}/{filename} 本地分发）→ 逐文件 sha256+size 校验（.tmp 原子落盘）
 * → 全部就位后原子换名 `filesDir/seed_hotfix/` → 写 app_meta 两键 →
 * **下次启动**由 PetRepository.ensureSeedDb 热更分支生效（覆盖运行时库）。
 *
 * 行为约定（对齐 RemoteTemplateUpdater 先例）：
 * - 触发点：启动 + 对局结束（沿用现状拍板）；12h 节流双触发点共用；
 * - 静默容错：任一步失败仅记日志，不抛出不阻断（回退内置/既有热更库）；
 * - 整包语义（用户拍板）：清单内全部文件校验通过才换名，不落半套；
 * - App 升级回内置：服务端 data_build_id == 内置 DATA_BUILD_ID 时清除热更目录
 *   （新 APK 已携带新版种子库，热更包作废防误降级）。
 *
 * 生效语义：数据热更，不含代码（FFI so / Kotlin 随 APK 发版）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class DataPackageUpdater @Inject constructor(
    @ApplicationContext private val context: Context,
    private val petRepository: PetRepository,
    private val okHttpClient: OkHttpClient,
) {
    companion object {
        private const val TAG = "DataPackageUpd"
        private const val PREFS_NAME = "data_package"
        private const val KEY_LAST_CHECK_MS = "last_check_ms"

        /** 检查节流：12 小时（启动/对局结束双触发点共用，对齐模板热更）。 */
        private const val CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000L

        /** 下载超时：seed_rust.db 约 3MB，放宽读超时。 */
        private const val READ_TIMEOUT_MS = 60_000L

        /** 热更落盘目录（当前生效包；ensureSeedDb 热更分支消费）。 */
        fun hotfixDir(context: Context): File = File(context.filesDir, "seed_hotfix")

        /**
         * 热更数据包身份文件（ADR-330）：`{pack_version, build_id}`。
         *
         * `PetRepository.ensureSeedDb` 用它判「热更包是否严格新于内置包」并决定是否采用；
         * 与内置包 `assets/seed_data/manifest.json` 同一字段口径。
         */
        const val MANIFEST_NAME = "manifest.json"

        /** app_meta 键：热更包的 build_id（镜像，供旧读路径；判据已改文件）。 */
        const val HOTFIX_BUILD_KEY = "hotfix_data_build_id"

        /**
         * B 方案：热更数据「已就绪待重启」信号（进程内）。
         *
         * 下载 + 校验 + 原子换名全部成功后置 true；UI 收集后显示
         * 「新数据已就绪，立即重启生效」横幅。进程重启后自然归 false——
         * 跨进程的持久判据是 `hotfix_data_build_id != applied_data_build_id`
         * （见 PetRepository.pendingHotfixBuildId）。
         */
        private val _pendingReady = MutableStateFlow(false)
        val pendingReady: StateFlow<Boolean> = _pendingReady.asStateFlow()
    }

    private val prefs by lazy {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    /** 热更检查结果（供调用方日志）。 */
    data class CheckResult(val applied: Boolean, val buildId: String = "")

    suspend fun checkAndApply(): CheckResult = withContext(Dispatchers.IO) {
        val now = System.currentTimeMillis()
        if (now - prefs.getLong(KEY_LAST_CHECK_MS, 0L) < CHECK_INTERVAL_MS) {
            return@withContext CheckResult(false)
        }
        prefs.edit().putLong(KEY_LAST_CHECK_MS, now).apply()

        try {
            val active = fetchJson("${baseUrl()}/data/active")
                ?: return@withContext CheckResult(false)
            if (!active.optBoolean("active", false)) return@withContext CheckResult(false)
            val version = active.optString("version")
            val serverBuildId = active.optString("data_build_id")
            if (version.isBlank() || serverBuildId.isBlank()) return@withContext CheckResult(false)

            // 本地生效数据包身份（ADR-330：真相源 = 文件 `seed_data/manifest.json`，
            // 不读 app_meta——那个读取早于 team_db 初始化，恒失败）。
            val (localPackVersion, localBuildId, _) = petRepository.getDataVersionInfo()

            // 只下载「严格更新」的数据包（2026-11-10 · ADR-330 防降级）。
            // 旧逻辑按 build_id 不等就下载：服务端活跃包可能**落后于 APK 内置包**
            // （现网即此态：内置 2.0.65 / 服务端 2.0.64），会把更新的内置库降级成旧包。
            // 本地版本不可知（空）时不阻拦——宁可更新也不卡死。
            if (localPackVersion.isNotBlank() && !Semver.isLessThan(localPackVersion, version)) {
                if (serverBuildId != localBuildId) {
                    Log.i(
                        TAG,
                        "服务端数据包 v$version($serverBuildId) 未严格新于本地 " +
                            "v$localPackVersion($localBuildId)，跳过（防降级）",
                    )
                }
                return@withContext CheckResult(false)
            }

            // files 清单（build_data_package.py 生成；服务端 load_file_manifest 透传）。
            val files = mutableListOf<Triple<String, String, Long>>() // name to (sha256, size)
            val arr = active.optJSONArray("files")
            for (i in 0 until (arr?.length() ?: 0)) {
                val f = arr!!.optJSONObject(i) ?: continue
                val name = f.optString("filename")
                if (name.isBlank() || name.contains("..")) continue
                files += Triple(name, f.optString("sha256"), f.optLong("size", -1L))
            }
            if (files.isEmpty()) {
                Log.w(TAG, "清单为空（file_manifest.json 未随包上传），跳过")
                return@withContext CheckResult(false)
            }

            // 下载 base：优先 download_base_url（CDN/对象存储 302 源），否则服务端本地分发。
            val cdnBase = active.optString("download_base_url").trimEnd('/')
            val base = cdnBase.ifEmpty { baseUrl() }

            // 整包语义：staging 全部校验通过才换名（半套数据比旧数据更糟）。
            val downloadClient = okHttpClient.newBuilder()
                .readTimeout(READ_TIMEOUT_MS, TimeUnit.MILLISECONDS)
                .build()
            val staging = File(context.filesDir, "seed_hotfix_staging")
            staging.deleteRecursively()
            staging.mkdirs()
            val downloaded = mutableListOf<Pair<File, File>>() // tmp to final
            try {
                for ((name, expectedSha, expectedSize) in files) {
                    val url = if (cdnBase.isEmpty()) {
                        "$base/data/files/$version/$name"
                    } else {
                        "$base/data/$version/$name"
                    }
                    val bytes = fetchBytes(downloadClient, url)
                        ?: throw IllegalStateException("下载失败: $name")
                    if (expectedSize >= 0 && bytes.size.toLong() != expectedSize) {
                        throw IllegalStateException("size 不符: $name")
                    }
                    if (expectedSha.isNotBlank() && !sha256Hex(bytes).equals(expectedSha, ignoreCase = true)) {
                        throw IllegalStateException("sha256 不符: $name")
                    }
                    val tmp = File(staging, "$name.tmp")
                    tmp.writeBytes(bytes)
                    downloaded += tmp to File(staging, name)
                }
                for ((tmp, final) in downloaded) {
                    if (final.exists()) final.delete()
                    if (!tmp.renameTo(final)) throw IllegalStateException("rename 失败: ${final.name}")
                }
            } catch (e: Exception) {
                downloaded.forEach { (tmp, _) -> runCatching { tmp.delete() } }
                Log.w(TAG, "数据包下载失败（保留现状）: ${e.message}")
                return@withContext CheckResult(false)
            }

            // 原子换名：旧热更目录让位，staging 转正。
            val dir = hotfixDir(context)
            if (dir.exists()) dir.deleteRecursively()
            if (!staging.renameTo(dir)) {
                Log.w(TAG, "热更目录换名失败")
                return@withContext CheckResult(false)
            }

            // 身份落盘（ADR-330）：`seed_hotfix/manifest.json` 是 ensureSeedDb 判定
            // 「热更包是否生效」的真相源；此前只写 app_meta，而 ensureSeedDb 读 app_meta
            // 恒失败 ⇒ 热更包永不生效（下载一次、下次启动被内置包覆盖）。
            File(dir, MANIFEST_NAME).writeText(
                JSONObject()
                    .put("pack_version", version)
                    .put("build_id", serverBuildId)
                    .toString(),
            )
            // app_meta 仅作镜像（旧读路径）：hotfix 标记 + 数据版本号**不**在这里改
            // data_build_id——库还没换，改了会让 /check-update 上报成「已是新版」。
            petRepository.setAppMeta(HOTFIX_BUILD_KEY, serverBuildId)
            Log.i(TAG, "数据包已落盘 v$version build=$serverBuildId（${files.size} 文件，下次启动生效）")
            // B 方案：通知 UI「已就绪」。真正生效仍在下次启动（ensureSeedDb 热更分支）。
            _pendingReady.value = true
            CheckResult(true, serverBuildId)
        } catch (e: Exception) {
            Log.w(TAG, "热更检查失败（静默）: ${e.message}")
            CheckResult(false)
        }
    }

    private fun baseUrl(): String = ServerConfig.BASE_URL.trimEnd('/')

    private fun fetchJson(url: String): JSONObject? {
        val body = fetchBytes(okHttpClient, url) ?: return null
        return runCatching { JSONObject(String(body)) }.getOrNull()
    }

    private fun fetchBytes(client: OkHttpClient, url: String): ByteArray? {
        val request = Request.Builder().url(url).get().build()
        return runCatching {
            client.newCall(request).execute().use { resp ->
                if (!resp.isSuccessful) {
                    Log.w(TAG, "HTTP ${resp.code}: $url")
                    return@runCatching null
                }
                resp.body?.bytes()
            }
        }.getOrNull()
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
