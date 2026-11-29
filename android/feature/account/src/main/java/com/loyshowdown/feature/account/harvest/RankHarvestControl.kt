package com.loyshowdown.feature.account.harvest

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import com.loyshowdown.feature.account.ui.screens.DevRankHarvestPrefs

/**
 * 羁绊排行采集的**原生控制面**（ADR-385 §6.8：web 页经 Host Bridge 调用，不直接碰系统 API）。
 *
 * 职责边界：
 * - 采集服务/VPN/无障碍是**永久原生能力**（§6.8 永久原生边界），由本对象启停；
 * - 配置（上传地址 / token / 自动上传）读写 `dev_options`（与 `DevRankHarvestPrefs` 同一存储）；
 * - **不含任何 UI**：About 页迁移到 web-app 后，开发者区调这里。
 *
 * 平台耦合说明：`feature:account` 不依赖 `:app`，故服务用**显式 ComponentName 字符串**拉起
 * （与既有实现同口径，L1-001 依赖方向）。
 */
object RankHarvestControl {
    private const val SERVICE_CLASS = "com.loyshowdown.app.harvest.RankHarvestService"
    private const val ACTION_ARM = "com.loyshowdown.app.harvest.ARM"
    private const val CAPTURE_SERVICE_CLASS =
        "com.loyshowdown.app.capture.ProtocolCaptureVpnService"
    private const val CAPTURE_ACTION_START = "com.loyshowdown.app.capture.START"
    private const val CAPTURE_ACTION_STOP = "com.loyshowdown.app.capture.STOP"
    private const val CAPTURE_EXTRA_TARGET = "target_package"
    private const val CAPTURE_TARGET_GAME = "com.tencent.nrc"

    /** 未填地址时的生产默认（用户 2026-11-23：需要「直接上传到服务器」）。 */
    const val DEFAULT_SERVER = "https://loyshowdown.com"

    /**
     * 有效令牌 = 本机保存的令牌（面板手填/账号验证后由 Web 自动写入）。
     * 2026-11-24 用户口径：不得内置进分发包；改由服务端账号验证后签发临时令牌，
     * Web 侧调用 `harvestSetUploadConfig` 写入（见 About 开发者区）。
     */
    fun effectiveToken(context: Context): String =
        DevRankHarvestPrefs.uploadToken(context)

    /**
     * 上传用的 `capturedAt`：**必须带秒**的 RFC3339（2026-11-25 实机事故）。
     *
     * `OffsetDateTime.toString()` 在「秒 = 0」时会省略秒段（`2026-11-25T19:24:00+08:00`
     * → `2026-11-25T19:24+08:00`），服务端 `parse_from_rfc3339` 直接判非法 ⇒ 400；
     * 客户端对 4xx 不重试，该分块内的族系于是**永久**缺失（11-25 期次因此少了 5 个）。
     * 用显式格式串固定输出：`yyyy-MM-dd'T'HH:mm:ssXXX`（例 `2026-11-25T19:24:00+08:00`）。
     */
    fun uploadCapturedAt(now: java.time.OffsetDateTime = java.time.OffsetDateTime.now()): String =
        now.withNano(0).format(UPLOAD_TIME_FORMAT)

    /** 上传时间格式（单例，避免每次上传都解析 pattern）。 */
    private val UPLOAD_TIME_FORMAT =
        java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ssXXX")

    /** 分块文件名里的导出时刻格式（`yyyyMMdd_HHmmss`，见 `exportReplaySnapshot`）。 */
    private val CHUNK_STAMP_FORMAT =
        java.time.format.DateTimeFormatter.ofPattern("yyyyMMdd_HHmmss")

    /**
     * 分块上传用的 `capturedAt`：优先取**文件名里的导出时刻**（设备本地时区），解析不出才用当前时刻。
     *
     * 为什么不用 `now`：手动补传会把整天的分块重传一遍，用 now 会把该期次的 `captured_at` 改写成
     * 补传时间（2026-11-25 实测：点一次补传后 11-24 期次的采集时间变成「11-25 19:45」），期次列表失真。
     *
     * @param zone 仅用于测试注入；线上默认设备时区。
     */
    fun uploadCapturedAtFor(
        fileName: String,
        zone: java.time.ZoneId = java.time.ZoneId.systemDefault(),
        now: java.time.OffsetDateTime = java.time.OffsetDateTime.now(),
    ): String {
        val stamp = Regex("(\\d{8})_(\\d{6})").find(fileName)?.value ?: return uploadCapturedAt(now)
        return try {
            val ldt = java.time.LocalDateTime.parse(stamp, CHUNK_STAMP_FORMAT)
            uploadCapturedAt(ldt.atZone(zone).toOffsetDateTime())
        } catch (e: java.time.format.DateTimeParseException) {
            uploadCapturedAt(now)
        }
    }

    /** 采集开关状态（含上传配置是否就绪），供 web About 页渲染。 */
    data class Status(
        val enabled: Boolean,
        val uploadUrl: String,
        val uploadTokenConfigured: Boolean,
        val autoUpload: Boolean,
        val lastUploadResult: String,
        val configReady: Boolean,
    )

    fun status(context: Context): Status {
        val tokenReady = effectiveToken(context).isNotBlank()
        return Status(
            enabled = DevRankHarvestPrefs.isEnabled(context),
            // 地址对 web 一律回报**有效值**（未配置时回落生产默认）⇒ About 页表单自动预填，无需手输
            uploadUrl = DevRankHarvestPrefs.uploadUrl(context).ifBlank { DEFAULT_SERVER },
            uploadTokenConfigured = tokenReady,
            // 内置令牌存在时自动上传默认开（用户显式关过则持久为 false）
            autoUpload = DevRankHarvestPrefs.autoUpload(context, defaultWhenUnset = tokenReady),
            lastUploadResult = DevRankHarvestPrefs.lastUploadResult(context),
            configReady = tokenReady,
        )
    }

    /** 写上传配置；`autoUpload` 仅在令牌就绪时生效（与旧 UI 的置灰语义一致）。 */
    fun setUploadConfig(
        context: Context,
        url: String? = null,
        token: String? = null,
        autoUpload: Boolean? = null,
    ) {
        if (url != null) DevRankHarvestPrefs.setUploadUrl(context, url)
        if (token != null) DevRankHarvestPrefs.setUploadToken(context, token)
        if (autoUpload != null) {
            val ready = effectiveToken(context).isNotBlank()
            DevRankHarvestPrefs.setAutoUpload(context, autoUpload && ready)
        }
    }

    /** 开关采集：开 = 起 VPN 采集 + 起采集服务（收起助手球由服务处理）；关 = 停服务 + 停 VPN。 */
    fun setEnabled(context: Context, enabled: Boolean) {
        DevRankHarvestPrefs.setEnabled(context, enabled)
        if (enabled) start(context) else stop(context)
    }

    /**
     * 把**已有的采集文件**直接补传到服务器（用户 2026-11-23「需要支持直接上传到服务器」）。
     *
     * 场景：采完才发现没开自动上传 / 上传失败，不必重采一轮——把最近一天的分块按时间顺序补传，
     * 服务端按族系合并、同 period 幂等，补传不会产生重复。
     *
     * 线程：网络在后台线程执行，立即返回 "started"；结果写入 `dev_options.rank_upload_last`
     * （web About 页轮询 harvestStatus 即可看到）。
     */
    fun uploadLatest(context: Context): String {
        val app = context.applicationContext
        val url = DevRankHarvestPrefs.uploadUrl(app).ifBlank { DEFAULT_SERVER }
        val token = effectiveToken(app)
        if (token.isBlank()) {
            DevRankHarvestPrefs.setLastUploadResult(app, "未配置上传令牌，无法补传")
            return "no_token"
        }
        val dir = java.io.File(app.getExternalFilesDir(null), "harvest")
        val files = dir.listFiles { f -> f.isFile && f.name.endsWith(".jsonl") }
            ?.sortedBy { it.name }
            ?.takeLast(80)
            ?: emptyList()
        if (files.isEmpty()) {
            DevRankHarvestPrefs.setLastUploadResult(app, "没有可补传的采集文件")
            return "no_files"
        }
        Thread {
            var okCount = 0
            var lastErr = ""
            val failed = mutableListOf<String>()
            for (f in files) {
                val period = f.name.take(8).let {
                    if (it.length == 8) "${it.take(4)}-${it.substring(4, 6)}-${it.substring(6, 8)}" else ""
                }
                if (period.isBlank()) continue
                val result = postFile(url, token, period, f)
                if (result == null) okCount += 1 else {
                    lastErr = result
                    failed += f.name
                }
            }
            // 失败分块显式列名（2026-11-25：400 被静默吞掉，界面上只看到「成功 211」看不出丢了块）
            val msg = when {
                failed.isEmpty() -> "补传完成：$okCount 个分块 → $url"
                failed.size <= 3 -> "补传 $okCount 成功，失败 ${failed.size} 块：${failed.joinToString()}（末次：$lastErr）"
                else -> "补传 $okCount 成功，失败 ${failed.size} 块（末次：$lastErr）"
            }
            DevRankHarvestPrefs.setLastUploadResult(app, msg.take(200))
        }.start()
        return "started"
    }

    /** 单文件 POST；成功返回 null，失败返回错误串。 */
    private fun postFile(base: String, token: String, period: String, file: java.io.File): String? {
        return try {
            val capturedAt = uploadCapturedAtFor(file.name)
            val query = "period=" + java.net.URLEncoder.encode(period, "UTF-8") +
                "&capturedAt=" + java.net.URLEncoder.encode(capturedAt, "UTF-8")
            val url = java.net.URL(base.trimEnd('/') + "/game-rank/upload?" + query)
            val conn = url.openConnection() as java.net.HttpURLConnection
            conn.requestMethod = "POST"
            conn.doOutput = true
            conn.connectTimeout = 15_000
            conn.readTimeout = 60_000
            conn.setRequestProperty("Content-Type", "text/plain; charset=utf-8")
            conn.setRequestProperty("X-Upload-Token", token)
            conn.setFixedLengthStreamingMode(file.length().toInt())
            file.inputStream().use { input -> conn.outputStream.use { out -> input.copyTo(out) } }
            val code = conn.responseCode
            val body = (if (code in 200..299) conn.inputStream else conn.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty()
            conn.disconnect()
            if (code in 200..299) null else "HTTP $code ${body.take(100)}"
        } catch (e: Exception) {
            e.message ?: e.javaClass.simpleName
        }
    }

    fun start(context: Context) {
        val app = context.applicationContext
        runCatching {
            app.startForegroundService(
                Intent().apply {
                    component = ComponentName(app.packageName, CAPTURE_SERVICE_CLASS)
                    action = CAPTURE_ACTION_START
                    putExtra(CAPTURE_EXTRA_TARGET, CAPTURE_TARGET_GAME)
                },
            )
        }.onFailure { android.util.Log.w("RankHarvestCtl", "VPN 采集启动失败: ${it.javaClass.simpleName} ${it.message}") }
        // 2026-11-24 可观测性：ARM 失败曾静默（runCatching 吞掉）⇒ 采集球不出现且无任何反馈。
        // 现在：失败落日志 + 回退 startService；1.5s 后的服务存活校验由 HostBridge 写回 dev_options。
        runCatching {
            val svc = Intent().apply {
                component = ComponentName(app.packageName, SERVICE_CLASS)
                action = ACTION_ARM
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                app.startForegroundService(svc)
            } else {
                app.startService(svc)
            }
        }.onFailure { e ->
            android.util.Log.w("RankHarvestCtl", "采集服务 startForegroundService 失败: ${e.javaClass.simpleName} ${e.message}，回退 startService")
            runCatching {
                app.startService(
                    Intent().apply {
                        component = ComponentName(app.packageName, SERVICE_CLASS)
                        action = ACTION_ARM
                    },
                )
            }.onFailure { e2 ->
                android.util.Log.e("RankHarvestCtl", "采集服务 startService 亦失败: ${e2.javaClass.simpleName} ${e2.message}")
            }
        }
        android.util.Log.i("RankHarvestCtl", "ARM 已发起（VPN + 采集服务）")
    }

    fun stop(context: Context) {
        val app = context.applicationContext
        runCatching {
            app.startService(
                Intent().apply {
                    component = ComponentName(app.packageName, SERVICE_CLASS)
                    action = "com.loyshowdown.app.harvest.DISARM"
                },
            )
        }
        runCatching { app.stopService(Intent().apply { component = ComponentName(app.packageName, SERVICE_CLASS) }) }
        runCatching {
            app.startService(
                Intent().apply {
                    component = ComponentName(app.packageName, CAPTURE_SERVICE_CLASS)
                    action = CAPTURE_ACTION_STOP
                },
            )
        }
    }
}
