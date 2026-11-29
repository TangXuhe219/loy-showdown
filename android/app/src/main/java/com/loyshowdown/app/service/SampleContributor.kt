package com.loyshowdown.app.service

import android.content.Context
import android.util.Log
import com.loyshowdown.app.BuildConfig
import com.loyshowdown.app.data.SampleQueueStore
import com.loyshowdown.app.data.SampleQueueStore.Destination
import com.loyshowdown.core.data.SettingsDataStore
import com.loyshowdown.core.data.api.SamplesApi
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.SampleConfigRepository
import com.loyshowdown.feature.battleui.contract.SampleContributorContract
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.GlobalScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/**
 * 样本贡献器（ADR-028 · 定时方案 Kotlin 移植，对齐旧 Dart `SampleContributor`）。
 *
 * 职责（单一职责，可单测）：
 * 1. 采集：[capture] 从识别结果提取「完整截屏 + 各槽位识别标签 + 设备信息」入队；
 * 2. 触发：时间 T 主导（flushIntervalSec 远端下发）；N = [SampleQueueStore.MAX_PENDING] 作存储上限；
 * 3. 打包：批量 ZIP（batch_schema v1：batch_meta.json + shots/<id>/{screenshot.jpg, labels.json, meta.json}）；
 * 4. 分拣上传（两个目的地独立记账，避免重复上传）：
 *    - 推送标识（统一样本）→ POST /floating/samples（Bearer）
 *    - 样本贡献（战斗画面 A8）→ Cloudflare Worker（HMAC-SHA256 X-Signature）→ R2
 * 5. 成功：标记该目的地已发送，全部启用目的地完成则删本地截图；失败：保留队列下次重试。
 *
 * 合规铁律（ADR-028 §2.4）：
 * - 双重门禁：本地开关（默认关）+ 远端总开关（默认关）同时为 true 才采集；
 * - 仅采集游戏战斗画面（识别帧 + 标签），不采集身份/聊天/其他 App 内容；
 * - client_id 脱敏：仅上传 sha256 前 8 位哈希前缀。
 *
 * ✅ 符合 L1-013（经服务层访问网络/存储）、L2-004（纯逻辑可单测）、L2-018（复用既有存储/API）
 */
@Singleton
class SampleContributor @Inject constructor(
    @ApplicationContext private val context: Context,
    private val samplesApi: SamplesApi,
    private val configRepository: SampleConfigRepository,
    private val queueStore: SampleQueueStore,
    private val authRepository: AuthRepository,
    private val okHttpClient: OkHttpClient,
) : SampleContributorContract {
    companion object {
        private const val TAG = "SampleContributor"
        private const val PREFS_NAME = "sample_contrib"
        private const val KEY_LAST_FLUSH_MS = "last_flush_ms"
        private const val KEY_CLIENT_HINT = "client_id_hint"
        /** 真值分片原始文件体积预算（服务端默认 2MB body limit 的安全线）。 */
        private const val MAX_TRUTH_PART_BYTES = 1_500_000L

        /** 帧样本单批体积预算（服务端 /floating/samples 默认 2MB body limit；与真值分片同口径）。 */
        private const val MAX_BATCH_BODY_BYTES = 1_500_000L
        private val ZIP_MEDIA = "application/zip".toMediaType()
    }

    private val prefs by lazy {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    /**
     * 对局中上传抑制闸门（实施规范 v1.1 §4.4 · D7 落地前提，2026-09-08）。
     *
     * 用户拍板「纠正样本对局结束闲时上传」——仅靠结束点追加 flush 达不成「对局中不发」，
     * 必须在对局期间（引擎活跃）抑制存量两处触发：capture 入队后的到点 flush（[launchFlush]）
     * 与周期 flush（[runPeriodicFlush]）。由 MainActivity 注入：引擎启动成功置 true，
     * 对局收尾（手动结束 / battle_result / 引擎复位）置 false 并显式 [tryFlushNow] 统一释放。
     *
     * 实际实现效果：置位期间 [tryFlushNow] 直接短路（不入队、不推进上次 flush 时间戳），
     * 抑制期积压样本保留队列，结束后首个触发点立即满足条件；失败重试语义不变。
     */
    @Volatile
    var uploadSuppressed: Boolean = false

    /** 真值批次上传互斥（与帧队列 flush 共用触发点，避免并发重复上传同一目录）。 */
    @Volatile
    private var truthFlushing: Boolean = false

    // ── 真值上传诊断（设置页「上传诊断」直接展示；不靠猜） ──
    /** 最近一次真值上传结果：idle / busy / server_disabled / no_pending / uploading:N / ok:dir / fail:dir:原因 / done */
    @Volatile
    var lastAvatarTruthStatus: String = "idle"
        private set

    /** 最近一次 /floating/samples HTTP 状态码（0 = 未发出 / 网络异常）。 */
    @Volatile
    var lastAvatarTruthHttpCode: Int = 0
        private set

    /** 最近一次真值上传错误（no_token / network / http_401 / upload_failed 等）。 */
    @Volatile
    var lastAvatarTruthError: String? = null
        private set

    /** 最近一次真值上传尝试时刻（epoch ms；0 = 未尝试）。 */
    @Volatile
    var lastAvatarTruthAtMs: Long = 0L
        private set

    /** 最近一次成功 flush 的时间戳（持久化，跨重启保持 T 判断）。 */
    private fun lastFlushAtMs(): Long = prefs.getLong(KEY_LAST_FLUSH_MS, 0L)
    private fun setLastFlushAtMs(ms: Long) {
        prefs.edit().putLong(KEY_LAST_FLUSH_MS, ms).apply()
    }

    // ── 采集 ──

    /**
     * 采集入口（契约签名，B 批扩充）：battle-ui 侧经 [SampleContributorContract] 调用。
     *
     * 帧尺寸由调用方（VM）传入（B 批 2026-09-10 补：此前契约无该参数、硬编码 0，
     * 导致自动链路入包的 meta.resolution 恒为 0x0）；缺省 0 时退化为未知尺寸。
     *
     * @param bucket **标定家族 token**（= `regionsUsedDetail.family_id`），禁止调用方按比例自算。
     * @return 是否实际入队（false = 门禁未开 / 空截图 / 无可识别标签）。
     */
    override suspend fun capture(
        screenshotJpeg: ByteArray,
        scene: String,
        bucket: String,
        platform: String,
        labelsJson: String,
        regionsUsedJson: String,
        platformFamily: String,
        frameRole: String,
        sessionId: String,
        metaJson: String,
        imageWidth: Int,
        imageHeight: Int,
    ): Boolean = captureImpl(
        screenshotJpeg = screenshotJpeg,
        scene = scene,
        bucket = bucket,
        platform = platform,
        imageWidth = imageWidth,
        imageHeight = imageHeight,
        labelsJson = labelsJson,
        metaJson = metaJson,
        regionsUsedJson = regionsUsedJson,
        platformFamily = platformFamily,
        frameRole = frameRole,
        sessionId = sessionId,
    )

    /**
     * 采集入口（app 壳内部 12 参数重载）：从识别结果提取样本并入队。
     *
     * 门禁：本地开关（样本贡献 OR 推送标识）且对应远端总开关均开启，才采集。
     * 入队后若到点（T 主导）则触发一次 flush。
     *
     * @param screenshotJpeg 同帧完整截屏（JPEG）。
     * @param scene 场景类型（starter_select / starter_select_corrected / battle_4skills /
     *   battle_7skills / banner / battle_result / unknown；`banner` 为采集侧逻辑标签）。
     * @param bucket 标定家族 token（= family_id，B 批 v1.1 统一，禁止按比例自算）。
     * @param platform 运行平台（"android"）。
     * @param labelsJson 识别标签 JSON 数组：[{side, slot, pet_name, form_id, confidence}]。
     * @param regionsUsedJson 本次实际生效标定区域 JSON（`regions_used.json` 全文）。
     * @param platformFamily 平台家族标记（pc / mobile）。
     * @param frameRole 帧角色（代表帧 = representative）。
     * @param sessionId 对局会话 id（一局一 id）。
     * @return 是否实际入队（false = 门禁未开 / 空截图 / 无可识别标签）。
     */
    suspend fun captureImpl(
        screenshotJpeg: ByteArray,
        scene: String,
        bucket: String,
        platform: String,
        imageWidth: Int,
        imageHeight: Int,
        labelsJson: String,
        metaJson: String,
        regionsUsedJson: String = "",
        platformFamily: String = "",
        frameRole: String = "",
        sessionId: String = "",
    ): Boolean = withContext(Dispatchers.IO) {
        if (screenshotJpeg.isEmpty() || labelsJson.isBlank() || labelsJson == "[]") return@withContext false
        if (!anyDestinationOn()) return@withContext false

        queueStore.enqueue(
            screenshotJpeg = screenshotJpeg,
            scene = scene,
            bucket = bucket,
            platform = platform,
            imageWidth = imageWidth,
            imageHeight = imageHeight,
            labelsJson = labelsJson,
            metaJson = metaJson,
            regionsUsedJson = regionsUsedJson,
            platformFamily = platformFamily,
            frameRole = frameRole,
            sessionId = sessionId,
        )
        Log.i(TAG, "样本入队 scene=$scene frameRole=$frameRole session=$sessionId labels=$labelsJson")

        // 时间 T 主导：入队后检查是否到点，到点则后台 flush。
        val cfg = configRepository.get()
        if (shouldFlush(cfg.flushIntervalSec)) {
            launchFlush()
        }
        true
    }

    /** 双重门禁：本地开关 × 远端总开关，任一目的地开启即允许采集。 */
    private suspend fun anyDestinationOn(): Boolean {
        val localContrib = SettingsDataStore.sampleContributionFlow(context).first()
        val localPush = SettingsDataStore.samplePushFlow(context).first()
        if (!localContrib && !localPush) return false
        val cfg = configRepository.get()
        return (localContrib && cfg.contributorEnabled) || (localPush && cfg.pushEnabled)
    }

    /** 当前启用的目的地集合（本地开关 × 远端总开关）。 */
    private suspend fun enabledDestinations(): Set<Destination> {
        val localContrib = SettingsDataStore.sampleContributionFlow(context).first()
        val localPush = SettingsDataStore.samplePushFlow(context).first()
        val cfg = configRepository.get()
        val dests = mutableSetOf<Destination>()
        if (localContrib && cfg.contributorEnabled && cfg.ingestionUrl.isNotBlank()) dests += Destination.R2
        if (localPush && cfg.pushEnabled) dests += Destination.SERVER
        return dests
    }

    // ── 触发判定 ──

    private fun shouldFlush(intervalSec: Long): Boolean {
        val intervalMs = (intervalSec * 1000).coerceAtLeast(60_000)
        val last = lastFlushAtMs()
        return last == 0L || System.currentTimeMillis() - last >= intervalMs
    }

    // ── flush ──

    /** 立即尝试 flush（入队到点 / 应用启动时调用）。失败静默（保留队列下次重试）。 */
    override suspend fun tryFlushNow() = withContext(Dispatchers.IO) {
        // 对局中抑制（§4.4）：引擎活跃期间不发送——用户拍板「对局结束闲时上传」。
        if (uploadSuppressed) return@withContext
        val dests = enabledDestinations()
        if (dests.isEmpty()) return@withContext

        var anySuccess = false
        for (dest in dests) {
            try {
                val pending = queueStore.pending().filter { e ->
                    when (dest) {
                        Destination.SERVER -> !e.sentToServer
                        Destination.R2 -> !e.sentToR2
                    }
                }
                if (pending.isEmpty()) continue
                // 按体积分批：服务端 /floating/samples 走 Axum 默认 2MB body limit，
                // 积压整批（≤200 帧 × ~200KB JPEG）可达数十 MB ⇒ 单包必 400 且无限重试。
                // 按原始字节预算 1.5MB 切批（与真值分片同口径），每批独立上传/记账；
                // 失败即停本目的地（同因重试只会重复失败，剩余下次 flush 再来）。
                var uploaded = 0
                for (chunk in splitByBudget(pending)) {
                    val zipFile = packBatch(chunk)
                    val metaJson = batchMetaJson(chunk)
                    val ok = when (dest) {
                        Destination.SERVER -> uploadToServer(zipFile, metaJson)
                        Destination.R2 -> uploadToR2(zipFile, metaJson)
                    }
                    zipFile.delete()
                    if (!ok) {
                        Log.w(TAG, "目的地 $dest 分批上传失败，保留队列下次重试（已传 $uploaded/${pending.size}）")
                        break
                    }
                    queueStore.markSent(chunk.map { it.id }, dest)
                    uploaded += chunk.size
                    anySuccess = true
                }
                if (uploaded > 0) {
                    Log.i(TAG, "目的地 $dest 上传成功，条数=$uploaded/${pending.size}")
                }
            } catch (e: Exception) {
                Log.w(TAG, "目的地 $dest flush 异常，保留队列: ${e.message}")
            }
        }
        // ADR-188 P0：真值批次只走 SERVER（训练拉取端在服务端）；失败保留本地。
        runCatching { flushAvatarTruth() }
            .onFailure { Log.w(TAG, "头像真值 flush 异常: ${it.message}") }
        if (anySuccess) {
            queueStore.purgeFullySent(dests)
            setLastFlushAtMs(System.currentTimeMillis())
        }
    }

    /**
     * 按上传体积预算切批（服务端 2MB body limit；见 [tryFlushNow] 注释）。
     * 估算 = 截图文件字节 + labels/meta JSON 字节 + 条目开销；单条超预算时独占一批
     * （不拆单帧——帧是标定/识别样本的最小完整单元）。
     */
    private fun splitByBudget(entries: List<SampleQueueStore.Entry>): List<List<SampleQueueStore.Entry>> {
        val chunks = mutableListOf<List<SampleQueueStore.Entry>>()
        var current = mutableListOf<SampleQueueStore.Entry>()
        var bytes = 0L
        for (e in entries) {
            val est = File(e.screenshotPath).length() +
                e.labelsJson.toByteArray().size +
                e.metaJson.toByteArray().size + 512L
            if (current.isNotEmpty() && bytes + est > MAX_BATCH_BODY_BYTES) {
                chunks += current
                current = mutableListOf()
                bytes = 0L
            }
            current += e
            bytes += est
        }
        if (current.isNotEmpty()) chunks += current
        return chunks
    }

    /** 真值采集门禁：只在上传目的地含 SERVER 时采（与 [flushAvatarTruth] 同口径）。 */
    override suspend fun isAvatarTruthEnabled(): Boolean =
        Destination.SERVER in enabledDestinations()

    /**
     * 头像真值批次上传（ADR-188 P0）。
     *
     * 只走 SERVER 目的地（训练导出在服务端）；R2-only 配置下保持本地不传。
     * 每轮最多 3 个目录；成功即删本地（不在客户端堆积），失败保留目录下次 flush 重试。
     */
    override suspend fun flushAvatarTruth(): Boolean = withContext(Dispatchers.IO) {
        lastAvatarTruthAtMs = System.currentTimeMillis()
        lastAvatarTruthError = null
        lastAvatarTruthHttpCode = 0
        // 真值批次是**结算后**产物，不受「对局中抑制帧样本上传」影响；
        // 旧实现把 uploadSuppressed 也套在真值上 ⇒ 对局结束/Activity 回收后
        // 永远传不出去（实机「头像真值待传」长期挂着）。只保留并发互斥。
        if (truthFlushing) {
            lastAvatarTruthStatus = "busy"
            return@withContext false
        }
        if (Destination.SERVER !in enabledDestinations()) {
            lastAvatarTruthStatus = "server_disabled"
            lastAvatarTruthError = "server_disabled"
            Log.w(TAG, "真值上传跳过：SERVER 目的地未启用（检查「推送标识」开关与远端 pushEnabled）")
            return@withContext false
        }
        val dirs = AvatarTruthStore.listUnuploadedTruth(context.filesDir).take(3)
        if (dirs.isEmpty()) {
            lastAvatarTruthStatus = "no_pending"
            return@withContext false
        }
        truthFlushing = true
        lastAvatarTruthStatus = "uploading:${dirs.size}"
        try {
            var any = false
            for (dir in dirs) {
                val ok = runCatching { uploadTruthDir(dir) }
                    .onFailure {
                        lastAvatarTruthError = "exception:${it.message}"
                        Log.w(TAG, "真值批次上传异常 ${dir.name}: ${it.message}")
                    }
                    .getOrDefault(false)
                if (ok) {
                    AvatarTruthStore.markUploaded(dir)
                    any = true
                    lastAvatarTruthStatus = "ok:${dir.name}"
                    Log.i(TAG, "真值批次上传成功: ${dir.name}")
                } else {
                    lastAvatarTruthStatus = "fail:${dir.name}:${lastAvatarTruthError ?: "upload_failed"}"
                    Log.w(
                        TAG,
                        "真值批次上传失败，保留本地: ${dir.name} " +
                            "http=${lastAvatarTruthHttpCode} err=${lastAvatarTruthError ?: "-"}",
                    )
                    break // 同一原因（鉴权/网络）下继续试下一个目录只会重复失败
                }
            }
            lastAvatarTruthStatus = if (any) lastAvatarTruthStatus else "done:fail"
            any
        } finally {
            truthFlushing = false
        }
    }

    /**
     * 单个真值目录 → 分片 zip → POST /floating/samples。
     *
     * 为什么分片：服务端 `/floating/samples` 走 Axum 默认 body limit（2MB），而一局
     * 12 首发 + 多轮局内 crop 的整包可达 5MB+（实测 5,179,172B → HTTP 400）。
     * 这里按 **原始文件体积预算 1.5MB/片** 切片，每片都带完整 `match.json` 与
     * `part.json`（part_index/part_count/files），服务端按普通 sample 批次落盘，
     * 训练端可按 `settle_usec + part_index` 合并。
     */
    private suspend fun uploadTruthDir(dir: File): Boolean {
        val matchFile = File(dir, "match.json")
        if (!matchFile.exists()) return false
        val matchJson = JSONObject(matchFile.readText())
        val meta = JSONObject(matchJson.toString())
            .put("source", "avatar_truth")
            .put("schema", "match_truth_v1")
            .put("count", matchJson.optJSONArray("crops")?.length() ?: 0)
            .put("battle_count", matchJson.optJSONArray("battle_crops")?.length() ?: 0)
        val rootFiles = dir.listFiles()
            ?.filter {
                it.isFile &&
                    it.name != "match.json" &&
                    it.name != "uploaded.flag" &&
                    it.name != "uploaded_parts.txt"
            }
            ?.sortedBy { it.name }
            .orEmpty()
        val battleFiles = File(dir, "battle").let { battleRoot ->
            if (!battleRoot.isDirectory) emptyList()
            else battleRoot.listFiles { f -> f.isDirectory }
                ?.sortedBy { it.name }
                ?.flatMap { batch ->
                    batch.listFiles { f -> f.isFile }
                        ?.sortedBy { it.name }
                        .orEmpty()
                }
                .orEmpty()
        }
        val allFiles = rootFiles + battleFiles
        if (allFiles.isEmpty()) return false

        // 1.5MB 原始预算：PNG zip 后只会更小，稳落在服务端 2MB 默认 body limit 内。
        val parts = mutableListOf<MutableList<File>>()
        var current = mutableListOf<File>()
        var currentBytes = 0L
        fun push() {
            if (current.isNotEmpty()) {
                parts.add(current)
                current = mutableListOf()
                currentBytes = 0L
            }
        }
        for (file in allFiles) {
            if (current.isNotEmpty() && currentBytes + file.length() > MAX_TRUTH_PART_BYTES) {
                push()
            }
            current.add(file)
            currentBytes += file.length()
        }
        push()
        if (parts.isEmpty()) return false

        val marker = File(dir, "uploaded_parts.txt")
        val uploaded = marker.takeIf { it.exists() }
            ?.readLines()
            ?.mapNotNull { it.trim().toIntOrNull() }
            ?.toSet()
            .orEmpty()
        for ((index, files) in parts.withIndex()) {
            if (index in uploaded) continue
            val zip = File(context.cacheDir, "avatar_truth_${dir.name}_$index.zip")
            val zipOk = try {
                val part = JSONObject()
                    .put("settle_usec", matchJson.optLong("settle_usec", 0L))
                    .put("part_index", index)
                    .put("part_count", parts.size)
                    .put("files", JSONArray(files.map {
                        it.relativeTo(dir).path.replace('\\', '/')
                    }))
                ZipOutputStream(zip.outputStream()).use { zos ->
                    fun put(name: String, bytes: ByteArray) {
                        zos.putNextEntry(ZipEntry(name))
                        zos.write(bytes)
                        zos.closeEntry()
                    }
                    put("match.json", matchFile.readBytes())
                    put("part.json", part.toString().toByteArray(Charsets.UTF_8))
                    for (f in files) {
                        val rel = f.relativeTo(dir).path.replace('\\', '/')
                        zos.putNextEntry(ZipEntry(rel))
                        f.inputStream().use { it.copyTo(zos) }
                        zos.closeEntry()
                    }
                }
                val partMeta = JSONObject(meta.toString())
                    .put("part_index", index)
                    .put("part_count", parts.size)
                    .put("part_schema", "match_truth_part_v1")
                    .put("part_file_count", files.size)
                uploadToServer(zip, partMeta.toString())
            } finally {
                zip.delete()
            }
            if (!zipOk) return false
            marker.appendText("$index\n")
            Log.i(TAG, "真值分片上传成功: ${dir.name} part=$index/${parts.size} files=${files.size} zip=${zip.length()}B")
        }
        return true
    }

    /** 周期调度：按远端间隔循环 flush（由应用启动时注入协程作用域调用）。 */
    override suspend fun runPeriodicFlush() {
        while (true) {
            val intervalMs = (configRepository.get().flushIntervalSec * 1000).coerceAtLeast(60_000)
            delay(intervalMs)
            try {
                tryFlushNow()
            } catch (e: Exception) {
                Log.w(TAG, "周期 flush 失败: ${e.message}")
            }
        }
    }

    /** 撤回清理：开关关闭时删除本地全部样本（停采集 + 删存量，ADR-028 §2.2）。 */
    override suspend fun clearLocalQueue() = withContext(Dispatchers.IO) {
        queueStore.clearAll()
        // ADR-188 P0：撤回样本贡献时一并清掉头像真值（crop + 名单），不保留本地副本。
        AvatarTruthStore.clearAll(context.filesDir)
    }

    // ── 上传 ──

    /**
     * 推送标识：POST /floating/samples（Bearer，multipart zip + meta）。
     *
     * 鉴权语义（2026-09-10 真机实测修复）：改为「401 → 经 [AuthRepository.refreshAccessToken]
     * 刷新一次 → 重试一次」，与 authedGet/authedPost 同约定。此前直接取 token 单发，access token
     * 15 分钟到期后上传必 401、且重试仍用同一过期 token（真机实测：对局后补传 401，只能等用户
     * 重新登录才补传成功）。multipart 的 RequestBody 由字节数组构造，可安全重放。
     */
    private suspend fun uploadToServer(zipFile: File, metaJson: String): Boolean {
        val zipBytes = zipFile.readBytes()
        val metaBody = metaJson.toRequestBody("application/json".toMediaType())
        val zipPart = MultipartBody.Part.createFormData(
            "zip", "batch.zip", zipBytes.toRequestBody(ZIP_MEDIA),
        )
        suspend fun attempt(token: String): Int? = runCatching {
            samplesApi.uploadFloatingSamples(zipPart, metaBody, "Bearer $token").code()
        }.onFailure { Log.w(TAG, "样本上传异常: ${it.message}") }.getOrNull()

        var token = authRepository.getAccessTokenValue()
        if (token.isNullOrBlank()) {
            lastAvatarTruthError = "no_token"
            lastAvatarTruthHttpCode = 0
            Log.w(TAG, "真值上传失败：无 access token（登录态缺失，上传需登录，与 VPN 无关）")
            return false
        }
        var code = attempt(token)
        if (code == 401) {
            val fresh = authRepository.refreshAccessToken()
            if (fresh != null && fresh != token) {
                token = fresh
                code = attempt(token)
            }
        }
        lastAvatarTruthHttpCode = code ?: 0
        if (code == 200) {
            lastAvatarTruthError = null
            return true
        }
        lastAvatarTruthError = when {
            code == null -> "network"
            code == 401 -> "http_401"
            code == 403 -> "http_403"
            code == 413 -> "http_413"
            else -> "http_$code"
        }
        Log.w(TAG, "真值上传失败: http=${code ?: 0} err=${lastAvatarTruthError}（zip=${zipBytes.size}B）")
        return false
    }

    /** 样本贡献：POST {ingestionUrl}（HMAC X-Signature，multipart zip + meta）→ Worker → R2。 */
    private suspend fun uploadToR2(zipFile: File, metaJson: String): Boolean {
        val cfg = configRepository.get()
        if (cfg.ingestionUrl.isBlank()) return false
        val zipBytes = zipFile.readBytes()
        val signature = hmacSha256Hex(zipBytes, cfg.hmacKey)
        val body = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart("zip", "batch.zip", zipBytes.toRequestBody(ZIP_MEDIA))
            .addFormDataPart("meta", metaJson)
            .build()
        val request = Request.Builder()
            .url(cfg.ingestionUrl)
            .header("X-Signature", signature)
            .post(body)
            .build()
        return try {
            okHttpClient.newCall(request).execute().use { resp -> resp.isSuccessful }
        } catch (e: Exception) {
            Log.w(TAG, "R2 上传异常，保留队列: ${e.message}")
            false
        }
    }

    // ── 打包（batch_schema v2） ──

    /**
     * 按 batch_schema v2 契约打包（B 批 2026-09-10 由 v1 升级）：
     * ZIP = batch_meta.json + `shots/<id>/{screenshot.jpg, labels.json, meta.json, regions_used.json}`
     *
     * v2 增量（**向后兼容**：新增成员为可选，v1 读取方按缺失跳过）：
     * - 新增 `shots/<id>/regions_used.json`（本次实际生效标定，含 family_id/platform_family/override_hit）；
     * - 单帧 `meta.json` 增 `resolution` / `family_id` / `platform_family` / `frame_role` / `session_id`；
     * - `batch_meta.json` 的 `schema_version` 升 2，并汇总 `family_id`/`platform_family`/`frame_role`/`session_id`
     *   （服务端导出侧车与按档位过滤直接消费批级键，无需解 zip）。
     */
    private fun packBatch(entries: List<SampleQueueStore.Entry>): File {
        val tmp = File.createTempFile("sample_batch_", ".zip", context.cacheDir)
        val metaArr = JSONArray()
        ZipOutputStream(tmp.outputStream().buffered()).use { zos ->
            for (e in entries) {
                val shotId = e.id
                // screenshot.jpg
                zos.putNextEntry(ZipEntry("shots/$shotId/screenshot.jpg"))
                zos.write(File(e.screenshotPath).readBytes())
                zos.closeEntry()
                // labels.json
                zos.putNextEntry(ZipEntry("shots/$shotId/labels.json"))
                zos.write(e.labelsJson.toByteArray())
                zos.closeEntry()
                // meta.json
                val shotMeta = JSONObject(e.metaJson).put("ts", e.createdAtMs)
                    .put("scene", e.scene)
                    .put("bucket", e.bucket)
                    .put("platform", e.platform)
                    .put("image_width", e.imageWidth)
                    .put("image_height", e.imageHeight)
                    .put("resolution", "${e.imageWidth}x${e.imageHeight}")
                    .put("family_id", e.bucket)
                    .put("platform_family", e.platformFamily ?: "")
                    .put("frame_role", e.frameRole ?: "")
                    .put("session_id", e.sessionId ?: "")
                zos.putNextEntry(ZipEntry("shots/$shotId/meta.json"))
                zos.write(shotMeta.toString().toByteArray())
                zos.closeEntry()
                // regions_used.json（B 批新增：本次实际生效标定；空则写 {} 保持结构稳定）
                zos.putNextEntry(ZipEntry("shots/$shotId/regions_used.json"))
                zos.write((e.regionsUsedJson?.takeIf { it.isNotBlank() } ?: "{}").toByteArray())
                zos.closeEntry()
                // 批次索引（batch_meta.json 的 shots 数组）
                metaArr.put(
                    JSONObject()
                        .put("shot_id", shotId)
                        .put("ts", e.createdAtMs)
                        .put("scene", e.scene)
                        .put("bucket", e.bucket)
                        .put("frame_role", e.frameRole ?: "")
                        .put("session_id", e.sessionId ?: ""),
                )
            }
            // batch_meta.json（批级汇总：服务端侧车/过滤直接消费，不解 zip）
            val head = entries.firstOrNull()
            val batchMeta = JSONObject()
                .put("schema_version", 2)
                .put("generator", "android_sample_contributor")
                .put("created_at", System.currentTimeMillis())
                .put("shot_count", entries.size)
                .put("sources", JSONArray(shotSources(entries)))
                .put("family_id", head?.bucket ?: "")
                .put("platform_family", head?.platformFamily ?: "")
                .put("frame_role", head?.frameRole ?: "")
                // 批级 session_id 取首条（正常一局一包 = 单值）；session_ids 保留全集，
                // 覆盖「上一局 flush 失败 → 本局结束一并补传」导致批内跨局的少数情况
                // （逐帧精确值在各 shots/<id>/meta.json 内，批级仅作过滤索引）。
                .put("session_id", head?.sessionId ?: "")
                .put("session_ids", JSONArray(entries.mapNotNull { it.sessionId }.distinct()))
                .put("shots", metaArr)
            zos.putNextEntry(ZipEntry("batch_meta.json"))
            zos.write(batchMeta.toString().toByteArray())
            zos.closeEntry()
        }
        return tmp
    }

    /**
     * 单帧来源明细（ADR-013 S0-3）：纠正帧 meta 带 source="corrected"，
     * 自动识别帧无 source（记 auto_calibration）。去重后供批级汇总。
     */
    private fun shotSources(entries: List<SampleQueueStore.Entry>): List<String> =
        entries.map { e ->
            runCatching { JSONObject(e.metaJson).optString("source") }.getOrNull()
                ?.takeIf { it.isNotBlank() } ?: "auto_calibration"
        }.distinct()

    /**
     * 批次 meta（上传字段 meta，冗余便于服务端记录）。
     *
     * - `source` 为单帧来源汇总（单一来源取原值，混合批记 mixed）；`sources` 保留明细数组，
     *   服务端按明细过滤（ADR-013 S0-3）；
     * - B 批新增批级 `family_id` / `platform_family` / `frame_role` / `session_id`（取首条）：
     *   服务端侧车顶置这四个键，`/floating/samples/export` 即可**按设备档位/对局过滤，
     *   无需解 zip**（spec §3.4）；`session_ids` 保留全集以覆盖批内跨局的少数情况。
     */
    private fun batchMetaJson(entries: List<SampleQueueStore.Entry>): String {
        val sources = shotSources(entries)
        val head = entries.firstOrNull()
        return JSONObject()
            .put("count", entries.size)
            .put("source", if (sources.size == 1) sources[0] else "mixed")
            .put("sources", JSONArray(sources))
            .put("generator", "android_sample_contributor")
            .put("timestamp", System.currentTimeMillis())
            .put("family_id", head?.bucket ?: "")
            .put("platform_family", head?.platformFamily ?: "")
            .put("frame_role", head?.frameRole ?: "")
            .put("session_id", head?.sessionId ?: "")
            .put("session_ids", JSONArray(entries.mapNotNull { it.sessionId }.distinct()))
            .toString()
    }

    // ── 工具 ──

    /** HMAC-SHA256 hex（与 Cloudflare Worker 端一致）。 */
    private fun hmacSha256Hex(data: ByteArray, key: String): String {
        if (key.isEmpty()) return ""
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key.toByteArray(), "HmacSHA256"))
        return mac.doFinal(data).joinToString("") { "%02x".format(it) }
    }

    /** 稳定设备脱敏标识（sha256 前 8 位，禁止上传完整标识）。 */
    override fun clientIdHint(): String {
        val existing = prefs.getString(KEY_CLIENT_HINT, null)
        if (existing != null) return existing
        val raw = "${BuildConfig.VERSION_NAME}:${android.os.Build.MODEL}:${System.currentTimeMillis()}"
        val hint = sha256Hex(raw).take(8)
        prefs.edit().putString(KEY_CLIENT_HINT, hint).apply()
        return hint
    }

    private fun sha256Hex(s: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(s.toByteArray())
        return digest.joinToString("") { "%02x".format(it) }
    }

    /** 后台协程触发一次 flush（不入队不等待结果）。 */
    private fun launchFlush() {
        GlobalScope.launch {
            try {
                tryFlushNow()
            } catch (e: Exception) {
                Log.w(TAG, "后台 flush 失败: ${e.message}")
            }
        }
    }
}
