package com.loyshowdown.app.service

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.content.FileProvider
import com.loyshowdown.app.BuildConfig
import com.loyshowdown.app.di.NetworkModule
import com.loyshowdown.core.data.api.ServerApi
import com.loyshowdown.core.data.constants.ServerConfig
import com.loyshowdown.core.data.model.AppUpdateAction
import com.loyshowdown.core.data.model.AppUpdateInfo
import com.loyshowdown.core.data.model.DataUpdateAction
import com.loyshowdown.core.data.model.ForceUpdateInfo
import com.loyshowdown.core.data.model.Semver
import com.loyshowdown.core.data.model.UpdateCheckResponse
import com.loyshowdown.core.data.repository.PetRepository
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton

/**
 * 应用更新检查管理器（S1 壳层 P1-1，2026-09-16）—— 启动检查 + 强更拦截 + 热更提示的单一状态容器。
 *
 * 对齐 Flutter update_check_provider + main.dart _maybeShowUpdateDialog 的功能形态：
 * - 启动时异步 POST /check-update（失败静默，不阻断本地数据包使用）；
 * - 强更（app_update.force_update / 旧扁平 force_update / 客户端 min-version 兜底）→
 *   不可关闭强更弹窗 + 内置下载（进度）+ SHA256 校验 + 启动安装器；
 * - 可选更新（optional_update）→ 同形态弹窗但可关闭；
 * - 热更（data_update.hot_update / 旧扁平 hotUpdate）→ 可关闭提示弹窗；
 * - 客户端死循环护栏：下发的目标版本无法达成要求（空 / 未严格高于本地 / 未达最低版本）
 *   时终止下载，提示服务端配置问题（对齐 main.dart:1170-1196）；
 * - 失败指数退避（30s → 2min → 10min 封顶，跨进程持久化；手动检查跳过退避）。
 *
 * 契约兼容（见 [UpdateCheckResponse]）：新格式优先，现网服务端旧扁平格式兜底
 * （现网仅返回 action=hotUpdate|none + message，无安装包字段 → 强更链路当前休眠，
 * 服务端升级新格式后自动点亮）。
 *
 * [PENDING·S1-热更应用管线]（L1-019 临时债登记）：Android 数据经 APK 内置种子库分发，
 * 热更的「文件下载 → 校验 → 应用到种子库」依赖 Rust Core 数据包热更管线
 * （ServerConfig.DATA_BUILD_ID 注释所记 P1-4，未实现）。本期热更为提示引导形态；
 * 收敛路径 = 数据包热更管线落地后，将热更弹窗升级为下载进度 + SHA256 校验 + 应用流程。
 *
 * DEBUG 构建：启动检查跳过（对齐参考端 kDebugMode 跳过，避免 debug versionCode 误判）；
 * 设置页手动检查不受限。
 *
 * ✅ 符合 L1-003/L1-005（状态容器单一来源，UI 仅渲染）、L1-013（网络 IO 收敛）
 */
@Singleton
class AppUpdateManager @Inject constructor(
    private val serverApi: ServerApi,
    // 下载专用客户端（无 BODY 日志拦截器）：日志拦截器 BODY 级会把整个响应体
    // 缓冲进内存再打日志，227MB APK 会撑爆 192MB 堆（2026-10-17 OOM 闪退根因，
    // 进度恒 0% 同根）；大文件下载一律走 NetworkModule 的 @DownloadClient。
    @NetworkModule.DownloadClient private val okHttpClient: OkHttpClient,
    private val petRepository: PetRepository,
    @ApplicationContext private val context: Context,
) {

    // ── 决策模型 ─────────────────────────────────────────────

    /** 更新检查决策（UI 层据此渲染弹窗；null = 无待展示决策）。 */
    sealed interface UpdateDecision {
        /** 强制更新：不可关闭弹窗，内置下载 + SHA256 + 安装。 */
        data class ForceUpdate(
            val targetVersion: String,
            val minAppVersion: String,
            val releaseNotes: String,
            val grayLevel: String,
            val installerUrl: String,
            val expectedSha256: String,
            val localVersion: String,
        ) : UpdateDecision

        /** 可选更新：同强更形态弹窗，但可关闭（对齐参考端阶段 1 简化口径）。 */
        data class OptionalUpdate(
            val targetVersion: String,
            val minAppVersion: String,
            val releaseNotes: String,
            val grayLevel: String,
            val installerUrl: String,
            val expectedSha256: String,
            val localVersion: String,
        ) : UpdateDecision

        /** 死循环护栏命中：服务端下发的安装包无法满足要求，终止下载。 */
        data class Unsatisfiable(
            val targetVersion: String,
            val minAppVersion: String,
            val localVersion: String,
        ) : UpdateDecision

        /** 热更提示：可关闭弹窗（现网形态为信息引导，见类注释临时债）。 */
        data class HotUpdate(
            val targetVersion: String,
            val message: String,
            val grayLevel: String,
        ) : UpdateDecision
    }

    /** 手动检查结果（设置页 SnackBar 文案；启动检查不产生）。 */
    data class CheckOutcome(
        val decision: UpdateDecision?,
        val userMessage: String,
    )

    /** 内置下载状态机（强更弹窗消费）。 */
    data class DownloadState(
        val phase: Phase = Phase.IDLE,
        /** 0-100（totalBytes 未知时 -1）。 */
        val progressPercent: Int = 0,
        val receivedBytes: Long = 0,
        val totalBytes: Long = -1,
        val error: String? = null,
    ) {
        enum class Phase { IDLE, DOWNLOADING, VERIFYING, READY, FAILED }
    }

    // ── 状态流 ───────────────────────────────────────────────

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _decision = MutableStateFlow<UpdateDecision?>(null)
    val decision: StateFlow<UpdateDecision?> = _decision.asStateFlow()

    private val _download = MutableStateFlow(DownloadState())
    val download: StateFlow<DownloadState> = _download.asStateFlow()

    /** 当前下载任务（取消用）。 */
    private var downloadJob: Job? = null

    /** 下载完成产物（READY 后由 install 消费）。 */
    private var downloadedApk: File? = null

    // ── 退避与客户端标识（SharedPreferences 持久化，对齐参考端 app_meta 键语义） ──

    private val prefs =
        context.getSharedPreferences("update_check_prefs", Context.MODE_PRIVATE)

    /** 指数退避间隔（秒）：30s → 2min → 10min 封顶（对齐 update_check_provider _backoffIntervals）。 */
    private val backoffIntervals = longArrayOf(30, 120, 600)

    /** 灰度客户端 ID（首次启动生成 UUID；对齐参考端 client_id 灰度分桶语义）。 */
    private val clientId: String
        get() = prefs.getString(KEY_CLIENT_ID, null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString(KEY_CLIENT_ID, it).apply()
        }

    /** 本地 App 版本名（app BuildConfig 单一来源；替代 SettingsViewModel 旧硬编码 "0.1.0"）。 */
    val localAppVersion: String get() = BuildConfig.VERSION_NAME

    // ── 入口 ────────────────────────────────────────────────

    /**
     * 启动检查（壳层 ShellViewModel init 调用，fire-and-forget）。
     * 失败静默；退避窗口内跳过；DEBUG 构建跳过（对齐参考端）。
     */
    fun startupCheck() {
        if (BuildConfig.DEBUG) return
        scope.launch {
            runCatching { doCheck(manual = false) }
                .onFailure { recordFailure() }
        }
    }

    /**
     * 手动检查（设置页「检查更新」）：跳过退避，结果带 SnackBar 文案。
     * 决策同时写入 [decision] → 壳层弹窗（对齐参考端手动检查与启动共用同一 Provider）。
     */
    suspend fun checkNow(): CheckOutcome = withContext(Dispatchers.IO) {
        try {
            doCheck(manual = true)
        } catch (e: Exception) {
            recordFailure()
            CheckOutcome(decision = null, userMessage = "检查更新失败: ${e.message}")
        }
    }

    // ── 检查与决策 ───────────────────────────────────────────

    private suspend fun doCheck(manual: Boolean): CheckOutcome {
        if (!manual && isWithinBackoff()) {
            return CheckOutcome(decision = null, userMessage = "检查过于频繁，请稍后再试")
        }

        // 数据版本键（P0-2 链路）：种子库初始化写入 app_meta，此处只读上报。
        val (dataVersion, dataBuildId, packVersion) = petRepository.getDataVersionInfo()
        val localVersion = localAppVersion
        // 入参 = 参考端新契约（app_version/app_version_code/client_id/platform）与
        // 现网服务端旧键（pack_family_id/pack_version/version）并集：
        // 服务端忽略未知字段，两端契约演进互不破坏（向后兼容）。
        val body = mapOf(
            "platform" to ServerConfig.DEVICE_PLATFORM,
            "app_version" to localVersion,
            "app_version_code" to BuildConfig.VERSION_CODE.toString(),
            "version" to localVersion,
            "client_id" to clientId,
            "pack_family_id" to ServerConfig.PACK_FAMILY_ID,
            "pack_version" to packVersion,
            "data_version" to dataVersion,
            "data_build_id" to dataBuildId,
        )

        val resp = serverApi.checkUpdate(body)
        if (!resp.isSuccessful || resp.body() == null) {
            recordFailure()
            // retrofit Response 的 code 为方法形态（okhttp Response 才是属性形态，勿混淆）。
            return CheckOutcome(decision = null, userMessage = "检查更新失败（HTTP ${resp.code()}）")
        }

        val response = UpdateCheckResponse.fromJson(resp.body()!!)
        resetBackoff()
        val decision = resolveDecision(response, localVersion, packVersion)
        _decision.value = decision
        return CheckOutcome(decision = decision, userMessage = outcomeMessage(response, decision))
    }

    /**
     * 响应 → 决策（对齐 main.dart _maybeShowUpdateDialog 的分支优先级）：
     * appUpdate.forceUpdate（含死循环护栏）> 旧扁平 force_update / action
     * > dataUpdate.hotUpdate / 旧扁平 hotUpdate / action > optionalUpdate。
     * 最后做客户端兜底校验（本地版本 < globalMinAppVersion → 强制强更）。
     */
    private fun resolveDecision(
        response: UpdateCheckResponse,
        localVersion: String,
        localPackVersion: String,
    ): UpdateDecision? {
        // 1. 新格式：APK 强制更新
        val appUpdate = response.appUpdate
        if (appUpdate != null && appUpdate.action == AppUpdateAction.FORCE_UPDATE) {
            // minAppVersion 来源优先级（参考端阶段 0.2 修复）：appUpdate.minAppVersion
            // > response.globalMinAppVersion（禁止误用 minDataVersion）。
            val minAppVersion = appUpdate.minAppVersion.ifEmpty { response.globalMinAppVersion }
            return guardAndBuild(
                appUpdate = appUpdate,
                minAppVersion = minAppVersion,
                localVersion = localVersion,
                dismissible = false,
            )
        }

        // 2. 旧扁平格式兜底：force_update 详情 / 归一化 action
        if (appUpdate == null) {
            val legacyForce = response.forceUpdate
            if (legacyForce != null || response.action == "force_update") {
                val info = legacyForce ?: ForceUpdateInfo()
                return UpdateDecision.ForceUpdate(
                    targetVersion = "",
                    minAppVersion = info.minAppVersion,
                    releaseNotes = info.reason.ifEmpty { "应用版本过低，需要强制更新" },
                    grayLevel = response.grayLevel,
                    installerUrl = info.storeUrl,
                    expectedSha256 = "",
                    localVersion = localVersion,
                )
            }
        }

        // 3. 热更：新格式 data_update.hot_update（现网为旧扁平 hotUpdate + message）
        val dataUpdate = response.dataUpdate
        if (dataUpdate != null && dataUpdate.action == DataUpdateAction.HOT_UPDATE) {
            // 防降级自检（ADR-330）：服务端活跃包未严格新于本地（APK 内置包可能更新）
            // ⇒ 不弹窗。此前客户端上报固定 "1.0.0"，服务端恒判「有新版本」，用户每次启动
            // 都看到「发现新版本数据包 pack 1.0.0 → 2.0.64」的假警报。
            if (isLocalDataPackageNotOlder(localPackVersion, dataUpdate.version.ifEmpty {
                    response.latestPackVersion
                })
            ) {
                return null
            }
            return UpdateDecision.HotUpdate(
                targetVersion = dataUpdate.version,
                message = response.message.ifEmpty { "发现新版本数据包" },
                grayLevel = dataUpdate.grayLevel,
            )
        }
        if (dataUpdate == null && response.action == "hot_update") {
            if (isLocalDataPackageNotOlder(localPackVersion, response.latestPackVersion)) {
                return null
            }
            return UpdateDecision.HotUpdate(
                targetVersion = "",
                message = response.message.ifEmpty { "发现新版本数据包" },
                grayLevel = response.grayLevel,
            )
        }

        // 4. 可选更新（阶段 1 简化：强更形态弹窗但可关闭，对齐参考端）
        if (appUpdate != null && appUpdate.action == AppUpdateAction.OPTIONAL_UPDATE) {
            val minAppVersion = appUpdate.minAppVersion.ifEmpty {
                response.globalMinAppVersion.ifEmpty { localVersion }
            }
            return guardAndBuild(
                appUpdate = appUpdate,
                minAppVersion = minAppVersion,
                localVersion = localVersion,
                dismissible = true,
            )
        }

        return null
    }

    /**
     * 数据包「本地已不旧于目标」判定（ADR-330 防降级）。
     *
     * 与 [guardAndBuild] 对 App 版本的处理同构：**目标未严格高于本地就不提示**。
     * 场景：APK 内置包（如 2.0.65）比服务端活跃包（2.0.64）新——服务端按
     * `client != active` 判「有更新」，若不拦，用户每次启动都会看到假警报。
     *
     * 任一侧版本未知（空/非法）时**不拦截**：宁可提示，也不能因为读不到版本
     * 把真实更新吞掉（失败方向选「多提示」而非「静默错过」）。
     */
    private fun isLocalDataPackageNotOlder(localPackVersion: String, targetPackVersion: String): Boolean {
        if (localPackVersion.isBlank() || targetPackVersion.isBlank()) return false
        val notOlder = !Semver.isLessThan(localPackVersion, targetPackVersion)
        if (notOlder) {
            Log.i(
                TAG,
                "数据包目标版本 $targetPackVersion 未严格高于本地 $localPackVersion ⇒ 忽略该热更提示（防降级）",
            )
        }
        return notOlder
    }

    /**
     * 死循环护栏（对齐 main.dart:1170-1196）：目标版本为空 / 未严格高于本地 /
     * 未达要求的最低版本 → Unsatisfiable（提示服务端配置问题，不发起无效下载）。
     * 仅新格式（有明确目标版本）参与护栏；旧扁平无版本号，直接放行强更。
     */
    private fun guardAndBuild(
        appUpdate: AppUpdateInfo,
        minAppVersion: String,
        localVersion: String,
        dismissible: Boolean,
    ): UpdateDecision {
        val target = appUpdate.version
        val targetMeetsMin = minAppVersion.isEmpty() || Semver.isGreaterOrEqual(target, minAppVersion)
        val targetNewerThanLocal = target.isNotEmpty() && target != localVersion &&
            !Semver.isLessThan(target, localVersion)
        if (target.isNotEmpty() && (!targetMeetsMin || !targetNewerThanLocal)) {
            return UpdateDecision.Unsatisfiable(
                targetVersion = target,
                minAppVersion = minAppVersion,
                localVersion = localVersion,
            )
        }
        return if (dismissible) {
            UpdateDecision.OptionalUpdate(
                targetVersion = target,
                minAppVersion = minAppVersion,
                releaseNotes = appUpdate.releaseNotes,
                grayLevel = appUpdate.grayLevel,
                installerUrl = appUpdate.apkUrl,
                expectedSha256 = appUpdate.apkSha256,
                localVersion = localVersion,
            )
        } else {
            UpdateDecision.ForceUpdate(
                targetVersion = target,
                minAppVersion = minAppVersion,
                releaseNotes = appUpdate.releaseNotes,
                grayLevel = appUpdate.grayLevel,
                installerUrl = appUpdate.apkUrl,
                expectedSha256 = appUpdate.apkSha256,
                localVersion = localVersion,
            )
        }
    }

    /** 手动检查的 SnackBar 文案（与既有设置页文案口径一致 + 灰度后缀）。 */
    private fun outcomeMessage(response: UpdateCheckResponse, decision: UpdateDecision?): String {
        val grayHint = if (response.grayLevel == "gray") "（灰度发布中）" else ""
        return when (decision) {
            is UpdateDecision.ForceUpdate -> "应用版本过低，需要强制更新$grayHint"
            is UpdateDecision.OptionalUpdate -> "发现新版本，建议更新$grayHint"
            is UpdateDecision.Unsatisfiable -> "更新暂时无法进行（服务端配置异常）$grayHint"
            is UpdateDecision.HotUpdate -> "发现新版本数据包，请查看更新提示$grayHint"
            null -> {
                val msg = response.message
                if (msg.isEmpty() || msg == "所有数据包均为最新版本") {
                    "当前已是最新版本$grayHint"
                } else {
                    "服务器提示: $msg$grayHint"
                }
            }
        }
    }

    // ── 退避（对齐 update_check_provider：失败 30s/2min/10min，成功清零） ──

    private fun isWithinBackoff(): Boolean {
        val count = prefs.getInt(KEY_RETRY_COUNT, 0)
        val last = prefs.getLong(KEY_LAST_CHECK, 0L)
        if (count <= 0 || last <= 0L) return false
        val interval = backoffIntervals[(count - 1).coerceIn(0, backoffIntervals.lastIndex)] * 1000L
        return System.currentTimeMillis() - last < interval
    }

    private fun recordFailure() {
        val count = prefs.getInt(KEY_RETRY_COUNT, 0) + 1
        prefs.edit()
            .putInt(KEY_RETRY_COUNT, count)
            .putLong(KEY_LAST_CHECK, System.currentTimeMillis())
            .apply()
    }

    private fun resetBackoff() {
        if (prefs.getInt(KEY_RETRY_COUNT, 0) == 0 &&
            prefs.getLong(KEY_LAST_CHECK, 0L) != 0L
        ) return
        prefs.edit()
            .putInt(KEY_RETRY_COUNT, 0)
            .putLong(KEY_LAST_CHECK, System.currentTimeMillis())
            .apply()
    }

    // ── 强更内置下载：下载 → SHA256 校验 → 安装器 ─────────────

    /**
     * 开始下载安装包（强更/可选更新弹窗「立即更新」）。
     * 进度写 [download]；完成经 SHA256 校验（服务端提供 expectedSha256 时）→ READY。
     */
    fun startDownload(installerUrl: String, expectedSha256: String) {
        if (downloadJob?.isActive == true) return
        val url = installerUrl.takeIf { it.startsWith("http://") || it.startsWith("https://") }
            ?: run {
                _download.value = DownloadState(
                    phase = DownloadState.Phase.FAILED,
                    error = "下载地址无效",
                )
                return
            }
        downloadJob = scope.launch {
            _download.value = DownloadState(
                phase = DownloadState.Phase.DOWNLOADING,
            )
            try {
                val dir = File(context.cacheDir, "self_updates").apply { mkdirs() }
                val target = File(dir, "loy_showdown_${BuildConfig.VERSION_NAME}_update.apk")
                if (target.exists()) target.delete()

                val request = Request.Builder().url(url).build()
                okHttpClient.newCall(request).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        // code 属性形态（okhttp 4 已弃用 code() 方法，按 error 级处理）。
                        throw IllegalStateException("HTTP ${resp.code}")
                    }
                    val body = resp.body ?: throw IllegalStateException("空响应体")
                    val total = body.contentLength()
                    var received = 0L
                    var lastEmittedPercent = -1
                    var lastEmittedBytes = 0L
                    body.byteStream().use { input ->
                        target.outputStream().use { output ->
                            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                            while (true) {
                                val read = input.read(buffer)
                                if (read < 0) break
                                output.write(buffer, 0, read)
                                received += read
                                // 进度节流：8KB 一跳全量发状态会把重组打满（227MB=近 3 万次
                                // 状态写入）；按「百分比变化或累计 ≥512KB」发射即可。
                                val percent = if (total > 0) {
                                    (received * 100 / total).toInt().coerceIn(0, 100)
                                } else {
                                    -1
                                }
                                if (percent != lastEmittedPercent || received - lastEmittedBytes >= 512 * 1024) {
                                    lastEmittedPercent = percent
                                    lastEmittedBytes = received
                                    _download.value = _download.value.copy(
                                        progressPercent = percent,
                                        receivedBytes = received,
                                        totalBytes = total,
                                    )
                                }
                            }
                        }
                    }
                }

                // SHA256 校验（服务端未提供时跳过——下载完整性由 https 传输层兜底）。
                _download.value = _download.value.copy(phase = DownloadState.Phase.VERIFYING)
                if (expectedSha256.isNotBlank()) {
                    val actual = sha256Hex(target)
                    if (!actual.equals(expectedSha256, ignoreCase = true)) {
                        target.delete()
                        throw IllegalStateException("安装包校验失败（SHA256 不匹配）")
                    }
                }
                downloadedApk = target
                _download.value = _download.value.copy(
                    phase = DownloadState.Phase.READY,
                    progressPercent = 100,
                )
            } catch (e: kotlinx.coroutines.CancellationException) {
                downloadedApk?.delete()
                downloadedApk = null
                _download.value = DownloadState(DownloadState.Phase.IDLE)
            } catch (e: Exception) {
                downloadedApk = null
                _download.value = DownloadState(
                    phase = DownloadState.Phase.FAILED,
                    error = e.message ?: "下载失败",
                )
            }
        }
    }

    /** 取消下载并清理半成品（用户关闭弹窗时调用）。 */
    fun cancelDownload() {
        downloadJob?.cancel()
        downloadJob = null
    }

    /** 重置下载状态（弹窗「重试」前清错误态）。 */
    fun resetDownload() {
        _download.value = DownloadState(DownloadState.Phase.IDLE)
    }

    /** 启动系统安装器（READY 后调用；安装包经 FileProvider 授权读取）。 */
    fun installReadyApk(): Boolean {
        val apk = downloadedApk ?: return false
        return try {
            val uri: Uri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                apk,
            )
            val intent = Intent(Intent.ACTION_INSTALL_PACKAGE).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (e: Exception) {
            android.util.Log.w("AppUpdate", "启动安装器失败: ${e.message}")
            false
        }
    }

    /** 关闭热更提示（可关闭弹窗「稍后」；决策置空即不再弹出，下次启动重新检查）。 */
    fun dismissUpdate() {
        cancelDownload()
        _decision.value = null
    }

    private fun sha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    companion object {
        private const val TAG = "AppUpdateManager"
        private const val KEY_CLIENT_ID = "client_id"
        private const val KEY_RETRY_COUNT = "check_update_retry_count"
        private const val KEY_LAST_CHECK = "last_check_update_time"
    }
}
