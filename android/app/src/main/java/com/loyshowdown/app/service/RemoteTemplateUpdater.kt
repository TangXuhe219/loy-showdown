package com.loyshowdown.app.service

import android.content.Context
import android.util.Log
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.repository.AuthRepository
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

/**
 * 远端识别模板热更消费端（ADR-013 S1-1 · 档1交付物）。
 *
 * 闭环位置：服务端 /phash 通道（latest → packages/{version}/{filename} 下载）→
 * 本类下载校验 → 落盘 `filesDir/assets_override/`（与 adb push 热更同目录、同文件名）→
 * **进程重启后**由 RecognitionService 既有 override 优先加载逻辑生效（模板 Rust 侧
 * OnceLock，不做进程内热替换；对用户语义为「下一局生效」）。
 *
 * 行为约定：
 * - 静默容错：任一步失败仅记日志，不抛出、不阻断主链路（识别回退内置模板）；
 * - 节流：[CHECK_INTERVAL_MS] 内不重复检查（启动 + 对局结束两个触发点共用）；
 * - 完整性：逐文件 sha256 + size 校验，任一失败全部放弃（不落半套模板）；
 * - 已应用版本记录在 prefs：同版本且文件齐全则跳过下载；
 * - 仅写内部 filesDir（外部 assets_override 是开发机 adb 直推域，优先级更高，
 *   若存在会遮蔽远端包——开发场景属预期行为）。
 *
 * ✅ 符合 L1-013（网络 IO 收敛）、L2-017（suspend + Dispatchers.IO）
 */
@Singleton
class RemoteTemplateUpdater @Inject constructor(
    @ApplicationContext private val context: Context,
    private val authRepository: AuthRepository,
    private val okHttpClient: OkHttpClient,
) {
    companion object {
        private const val TAG = "RemoteTemplateUpd"
        private const val PREFS_NAME = "remote_template"
        private const val KEY_LAST_CHECK_MS = "last_check_ms"
        private const val KEY_APPLIED_VERSION = "applied_version"

        /** 检查节流：12 小时内不重复（启动/对局结束双触发点共用）。 */
        private const val CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000L

        /** 下载超时：复用注入客户端连接池，仅放宽读超时（模板 bin 约 2~3MB）。 */
        private const val READ_TIMEOUT_MS = 60_000L

        /** 远端热更目标文件（与服务端 /phash 包白名单、assets_override 消费名一致）。 */
        private val TEMPLATE_FILES = setOf(
            "head_template_index.json",
            "head_templates.bin",
            "head-templates_template_index.json",
            "head-templates_templates.bin",
        )

        /**
         * 训练闭环附加索引前缀（与桌面 isAllowedTemplateFile / 服务端 EXTRA_INDEX_PREFIX 同集）：
         * `head-templates_template_extra_v<版本>.json|.bin`，版本字符集 [A-Za-z0-9._-]。
         */
        private val EXTRA_INDEX_RE = Regex("^head-templates_template_extra_v[A-Za-z0-9._-]+\\.(json|bin)$")

        /**
         * 区域标定热更（2026-10-18 用户口径：标定数据热更免发版；本端 2026-10-27 补齐，
         * 消除与桌面的不对称 ADR-188 §9）：`regions_*.json` 严格 ASCII 字符集，
         * 拒路径分隔符 / `..` —— 与服务端 `regions_calibration_filename` 同集。
         * 落 assets_override/ 后 RegionConfigLoader.loadFamilyWithSource **优先且不缓存**读取，
         * 下一次识别即生效（无需重启进程）。
         */
        private val REGIONS_RE = Regex("^regions_[A-Za-z0-9_.()-]+\\.json$")

        /** 文件是否在热更白名单内（静态四件 ∪ extra 前缀 ∪ regions 标定）。 */
        private fun isAllowedTemplateFile(name: String): Boolean =
            name in TEMPLATE_FILES || EXTRA_INDEX_RE.matches(name) || REGIONS_RE.matches(name)
    }

    private val prefs by lazy {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    /** 远端包落盘目录（内部；RecognitionService.overrideBases 兜底项）。 */
    private fun overrideDir(): File = File(context.filesDir, "assets_override")

    /** 热更检查结果（供调用方提示用户）。 */
    data class CheckResult(val applied: Boolean, val version: String = "")

    /**
     * 检查并应用远端模板包（静默容错，任何失败返回 applied=false）。
     *
     * 流程：节流 → 登录态 → GET /phash/latest（Bearer）→ 需下载文件过滤 →
     * 同版本且文件齐全跳过 → 逐文件下载 + sha256/size 校验（.tmp 原子落盘）→
     * 全部成功记版本号。服务端版本回退（activate 到旧版）同样走「版本号变化 → 重下」。
     */
    suspend fun checkAndApply(): CheckResult = withContext(Dispatchers.IO) {
        val now = System.currentTimeMillis()
        if (now - prefs.getLong(KEY_LAST_CHECK_MS, 0L) < CHECK_INTERVAL_MS) {
            return@withContext CheckResult(false)
        }
        prefs.edit().putLong(KEY_LAST_CHECK_MS, now).apply()

        val token = authRepository.getAccessTokenValue()
        if (token.isNullOrBlank()) return@withContext CheckResult(false)

        try {
            val latest = fetchJson("${baseUrl()}/phash/latest", token)
                ?: return@withContext CheckResult(false)
            val version = latest.optString("version")
            if (version.isBlank()) return@withContext CheckResult(false)

            val files = mutableListOf<Pair<String, Pair<String, Long>>>() // path to (sha256, size)
            val arr = latest.optJSONArray("files") ?: return@withContext CheckResult(false)
            for (i in 0 until arr.length()) {
                val f = arr.optJSONObject(i) ?: continue
                val path = f.optString("path")
                if (isAllowedTemplateFile(path)) {
                    files += path to (f.optString("sha256") to f.optLong("size", -1L))
                }
            }
            if (files.isEmpty()) return@withContext CheckResult(false)

            // 同版本且文件齐全（size 一致）→ 无需更新。
            val dir = overrideDir()
            val upToDate = prefs.getString(KEY_APPLIED_VERSION, null) == version &&
                files.all { (path, meta) -> val f = File(dir, path); f.isFile && f.length() == meta.second }
            if (upToDate) return@withContext CheckResult(false)

            // 逐文件下载到 .tmp，全部校验通过后才替换（半套模板比旧模板更糟）。
            val downloadClient = okHttpClient.newBuilder()
                .readTimeout(READ_TIMEOUT_MS, TimeUnit.MILLISECONDS)
                .build()
            val downloaded = mutableListOf<Pair<File, File>>() // tmp to final
            try {
                for ((path, meta) in files) {
                    val (expectedSha, expectedSize) = meta
                    val bytes = fetchBytes(downloadClient, "${baseUrl()}/phash/packages/$version/$path", token)
                        ?: throw IllegalStateException("下载失败: $path")
                    if (expectedSize >= 0 && bytes.size.toLong() != expectedSize) {
                        throw IllegalStateException("size 不符: $path")
                    }
                    val actual = sha256Hex(bytes)
                    if (expectedSha.isNotBlank() && !actual.equals(expectedSha, ignoreCase = true)) {
                        throw IllegalStateException("sha256 不符: $path")
                    }
                    val tmp = File(dir, "$path.tmp")
                    dir.mkdirs()
                    tmp.writeBytes(bytes)
                    downloaded += tmp to File(dir, path)
                }
                for ((tmp, final) in downloaded) {
                    if (final.exists()) final.delete()
                    if (!tmp.renameTo(final)) throw IllegalStateException("rename 失败: ${final.name}")
                }
            } catch (e: Exception) {
                downloaded.forEach { (tmp, _) -> runCatching { tmp.delete() } }
                Log.w(TAG, "远端模板更新失败（保留现状）: ${e.message}")
                return@withContext CheckResult(false)
            }

            prefs.edit().putString(KEY_APPLIED_VERSION, version).apply()
            Log.i(TAG, "远端模板已落盘 v$version（${files.size} 文件；head 模板重启进程后生效，regions 标定下次识别生效）")
            CheckResult(true, version)
        } catch (e: Exception) {
            Log.w(TAG, "热更检查失败（静默）: ${e.message}")
            CheckResult(false)
        }
    }

    private fun baseUrl(): String = ServerConfig.BASE_URL.trimEnd('/')

    private fun fetchJson(url: String, token: String): JSONObject? {
        val body = fetchBytes(okHttpClient, url, token) ?: return null
        return runCatching { JSONObject(String(body)) }.getOrNull()
    }

    private fun fetchBytes(client: OkHttpClient, url: String, token: String): ByteArray? {
        val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $token")
            .get()
            .build()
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
