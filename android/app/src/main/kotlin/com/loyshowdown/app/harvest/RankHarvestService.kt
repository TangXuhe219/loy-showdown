package com.loyshowdown.app.harvest

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.TextView
import com.loyshowdown.app.BuildConfig
import com.loyshowdown.app.MainActivity
import com.loyshowdown.app.capture.ProtocolCaptureVpnService
import com.loyshowdown.app.overlay.AccessibilityCaptureService
import com.loyshowdown.app.overlay.FloatingBallService
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * 开发者模式 · 「羁绊排行」自动采集服务（**独立于悬浮助手**）。
 *
 * 用户形态（2026-11-20 用户拍板）：
 * 1. 设置 → 关于 → 版本号连点 7 次 → 开发者选项 → 开启「羁绊排行采集」；
 * 2. 本服务起一个**专用采集球**；与助手球互斥：开启时收起助手全部悬浮 UI，结束时按原状态恢复；
 * 3. 用户进游戏到「羁绊排行 · 全服排行」界面，**点采集球**开始；
 * 4. 球上实时显示进度；每页封存一次协议帧，跑完落盘（上传见后续批次）。
 *
 * 采集口径：
 * - 手势经 [AccessibilityCaptureService.tap]/[AccessibilityCaptureService.swipe]
 *   （`dispatchGesture`，与 `adb input tap` 同一套系统注入；实机 2026-11-20 已验证游戏接受）；
 * - **不做图像识别**：全部按标定坐标点击；连续 N 格无进展会中止并报错，不静默跑错；
 * - 协议帧由 [ProtocolCaptureVpnService] 录制器负责，本服务只在每页结束时
 *   `exportReplaySnapshot` 封存，防 20000 帧环形缓冲被长局挤出。
 *
 * 坐标：按实测机型 2670×1200 横屏标定（小米 14 · 2026-11-20）；其他分辨率需重标。
 */
class RankHarvestService : Service() {

    companion object {
        private const val TAG = "LoyRankHarvest"
        const val ACTION_ARM = "com.loyshowdown.app.harvest.ARM"
        const val ACTION_STOP = "com.loyshowdown.app.harvest.STOP"
        const val ACTION_TOGGLE = "com.loyshowdown.app.harvest.TOGGLE"

        private const val CHANNEL_ID = "rank_harvest_channel"
        private const val NOTIFICATION_ID = 0x4C595101

        /** 选择器每页 12 格；204 族系 ≈ 17 页（末页不足按空位跳过即可，多扫不致命） */
        const val PAGES = 17
        const val CELLS_PER_PAGE = 12

        /** 轮次兜底上限（一轮 6 个；到底检测正常时远到不了这里，防异常时无限跑） */
        const val MAX_ROUNDS = 60

        /** 单格等待榜单响应的超时（正常 200~800ms；超时即记「漏点」）。 */
        const val RESPONSE_TIMEOUT_MS = 8000L

        /** 固定节拍（用户 2026-11-21 拍板：简单稳定优先，不做截图校验）。 */
        const val OPEN_DELAY_MS = 1100L  // 点图标 → 弹窗展开（2026-11-23 用户：900ms 偶尔还没弹出就点格子，误点到玩家头像）
        const val CELL_DELAY_MS = 450L   // 点格子 → 确定
        const val SETTLE_MS = 200L       // 确定后的渲染沉降

        @Volatile
        var instance: RankHarvestService? = null
            private set

        /** idle / armed（待触发）/ running / done / error */
        private val _phase = MutableStateFlow("idle")
        val phase: StateFlow<String> = _phase.asStateFlow()

        private val _progress = MutableStateFlow(0)
        val progress: StateFlow<Int> = _progress.asStateFlow()

        private val _total = MutableStateFlow(PAGES * CELLS_PER_PAGE)
        val total: StateFlow<Int> = _total.asStateFlow()

        /** 无障碍手势是否可用（= 用户已在系统设置开启本 app 的无障碍服务）。 */
        fun gestureReady(): Boolean = AccessibilityCaptureService.isAvailable
    }

    // ── 坐标（2670×1200 实测）──────────────────────────────────────────────
    private data class Coords(
        val selectorIcon: Pair<Float, Float> = 718f to 218f,
        val cellXs: List<Float> = listOf(815f, 1020f, 1225f, 1430f, 1635f, 1840f),
        val cellYs: List<Float> = listOf(400f, 690f),
        val ok: Pair<Float, Float> = 1530f to 1040f,
        val cancel: Pair<Float, Float> = 1053f to 1050f,
        val tabAll: Pair<Float, Float> = 2000f to 196f,
        val tabZone: Pair<Float, Float> = 2355f to 196f,
        val gridScrollFrom: Pair<Float, Float> = 1300f to 820f,
        val gridScrollTo: Pair<Float, Float> = 1300f to 380f,
    )

    private val coords = Coords()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var job: Job? = null
    private var ballView: View? = null
    private var ballText: TextView? = null
    private lateinit var windowManager: WindowManager
    private val main = Handler(Looper.getMainLooper())

    /** 采集期间被收起的助手悬浮窗（结束后按此恢复） */
    private var assistantWasRunning = false

    /** 本次运行的页数（Intent extra `pages` 可覆盖；调试/自检用，默认全量 17 页） */
    private var pagesOverride = PAGES

    override fun onCreate() {
        super.onCreate()
        instance = this
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        createChannel()
        // API 34+ 必须显式给类型（与 manifest 的 specialUse 对齐），否则 startForeground 抛异常
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                buildNotification("采集待触发"),
                android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else {
            startForeground(NOTIFICATION_ID, buildNotification("采集待触发"))
        }
        showBall("点我开始采集")
        _phase.value = "armed"
        // 与助手互斥（用户口径）：**开关一开就收起助手悬浮 UI**，不等点球；
        // 关闭（onDestroy/stop）时按原状态恢复。
        assistantWasRunning = FloatingBallService.instance != null
        runCatching { FloatingBallService.instance?.setHarvestHudHidden(true) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // 2026-11-29：首发公开版与后续正式版不开放羁绊采集（ENABLE_RANK_HARVEST=false）。
        // 组件本身在 release 清单里已 `android:enabled=false`；这里再兜一层，
        // 防止被显式 startService 拉起后仍然建球/抓帧。
        if (!BuildConfig.ENABLE_RANK_HARVEST) {
            Log.w(TAG, "羁绊采集未在本构建开放（ENABLE_RANK_HARVEST=false）⇒ 停止服务")
            stopSelf()
            return START_NOT_STICKY
        }
        when (intent?.action) {
            ACTION_STOP -> stopHarvest()
            ACTION_TOGGLE -> toggleFromBall()
            ACTION_ARM, null -> {
                pagesOverride = (intent?.getIntExtra("pages", PAGES) ?: PAGES)
                    .coerceIn(1, PAGES)
                _phase.value = "armed"
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        instance = null
        scope.cancel()
        removeBall()
        restoreAssistant()
        _phase.value = "idle"
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    // ── 球与通知 ──────────────────────────────────────────────────────────

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val mgr = getSystemService(NotificationManager::class.java)
        mgr.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "排行采集", NotificationManager.IMPORTANCE_LOW)
        )
    }

    private fun buildNotification(text: String): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setContentTitle("羁绊排行采集")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setOngoing(true)
            .setContentIntent(open)
            .build()
    }

    private fun updateNotification(text: String) {
        val mgr = getSystemService(NotificationManager::class.java)
        mgr.notify(NOTIFICATION_ID, buildNotification(text))
    }

    private fun showBall(text: String) {
        if (ballView != null) {
            ballText?.text = text
            return
        }
        val tv = TextView(this).apply {
            setTextColor(Color.WHITE)
            textSize = 13f
            setPadding(28, 18, 28, 18)
            setBackgroundColor(Color.argb(210, 32, 36, 40))
            this.text = text
            setOnClickListener { toggleFromBall() }
        }
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON, // 采集期间不熄屏
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = 24
            y = 520
        }
        runCatching { windowManager.addView(tv, params) }
            .onFailure {
                Log.w(TAG, "采集球 addView 失败: ${it.message}")
                // 2026-11-24 实机（用户「悬浮球呢？」）：缺悬浮窗权限时 addView 静默失败，
                // 球不出现且只有日志 ⇒ 必须落一条可操作通知，别让用户瞎猜。
                updateNotification("采集球无法显示：请先授予「显示在其他应用上层」权限后重新开启采集")
            }
        ballView = tv
        ballText = tv
    }

    private fun removeBall() {
        ballView?.let { v -> runCatching { windowManager.removeView(v) } }
        ballView = null
        ballText = null
    }

    // ── 触发 ──────────────────────────────────────────────────────────────

    private fun toggleFromBall() {
        if (_phase.value == "running") {
            stopHarvest()
            return
        }
        if (!gestureReady()) {
            showBall("请先开启无障碍")
            updateNotification("请先在系统设置开启无障碍服务")
            return
        }
        if (ProtocolCaptureVpnService.instance == null) {
            showBall("请先开启采集")
            updateNotification("请先在助手里开启协议采集（VPN）")
            return
        }
        startHarvest()
    }

    private fun startHarvest() {
        if (job?.isActive == true) return
        _phase.value = "running"
        _progress.value = 0
        // 总数未知（到底检测决定终点）⇒ 只显示已采族系数
        _total.value = 0
        job = scope.launch {
            try {
                runHarvest()
                _phase.value = "done"
                main.post { showBall("完成 ${_progress.value} 格") }
                updateNotification("采集完成（${_progress.value} 格）")
                delay(4000)
                stopHarvest()
            } catch (e: Exception) {
                Log.w(TAG, "采集中断: ${e.message}")
                _phase.value = "error"
                main.post { showBall("采集失败") }
                updateNotification("采集失败：${e.message}")
            }
        }
    }

    private fun stopHarvest() {
        job?.cancel()
        job = null
        _phase.value = "idle"
        removeBall()
        restoreAssistant()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun restoreAssistant() {
        if (assistantWasRunning) {
            // WindowManager.addView 只能在主线程（2026-11-23 实机：IO 线程恢复球抛
            // "Can't create handler ... Looper.prepare()"，球没恢复）
            main.post { runCatching { FloatingBallService.instance?.setHarvestHudHidden(false) } }
            assistantWasRunning = false
        }
    }

    // ── 采集主循环 ────────────────────────────────────────────────────────

    /**
     * 全服榜逐格线性推进（用户口径 + 2026-11-20 实机对照定案）：
     *
     * 选择器机制（两次截图互证）：
     * - 固定 **12 格页面（6×2）**；窗口跟着「当前选中所在的页」；
     * - 点第一行（位置 0~5）不滚窗；**点第二行的格子会让下次打开窗口上滚一行（6 个）**；
     * - 因此每轮 = **位置 1~5 + 位置 6**（6 个新族系），点完位置 6 自动上滚一行；
     * - 首页位置 0 = 榜单当前展示的族系（已在面板加载时采过），跳过。
     *
     * **到底检测**（2026-11-20 用户报障：末尾无限循环）：每轮导出后按 `plain_b64` 去重，
     * 若本轮**没有任何新族系的响应** ⇒ 窗口已到底（点的是同一族系/空格）⇒ 停止，
     * 并补点最后一行的剩余格子（位置 7~11，它们属于同一窗口的第二行、永远轮不到上滚覆盖）。
     *
     * 只采全服榜（`tabAll`）；赛区榜不在本期范围。
     */
    private suspend fun runHarvest() {
        val seen = HashSet<Int>()
        tap(coords.tabAll, "tab_all")
        delay(1200)
        var round = 0
        var missStreak = 0
        while (scope.isActive) {
            for (pos in 1..6) {
                if (!scope.isActive) return
                val got = tapCellAt(pos)
                missStreak = if (got) 0 else missStreak + 1
                if (missStreak >= 3) {
                    // 连续 3 格都没回包 ⇒ 链路有问题（采集断/游戏卡/点击失效），明确报错停止
                    throw IllegalStateException("连续 $missStreak 格未收到榜单响应，采集中止")
                }
            }
            val path = ProtocolCaptureVpnService.instance?.exportReplaySnapshot("r$round")
            maybeUploadChunk(path)
            val fresh = countNewRankResponses(path, seen)
            round += 1
            Log.i(TAG, "round=$round fresh=$fresh total=${seen.size} path=$path")
            _progress.value = seen.size
            main.post { ballText?.text = "采集中 ${seen.size} 族系" }
            if (fresh == 0) {
                // 到底：补点本窗口第二行剩余格子（位置 7..11）
                Log.i(TAG, "到底：补点第二行剩余格")
                for (pos in 7..11) {
                    if (!scope.isActive) return
                    tapCellAt(pos)
                }
                maybeUploadChunk(ProtocolCaptureVpnService.instance?.exportReplaySnapshot("tail"))
                break
            }
            if (round >= MAX_ROUNDS) {
                Log.w(TAG, "到达轮次上限 $MAX_ROUNDS，停止")
                break
            }
        }
        val r = ProtocolCaptureVpnService.instance?.exportReplaySnapshot("end")
        Log.i(TAG, "采集结束 total=${seen.size} -> $r")
        // ADR-385 D3：采集完直接上传（未配置地址/令牌时静默跳过，结果写回开发者卡）
        if (r != null && !r.startsWith("ERR:")) {
            withContext(Dispatchers.IO) {
                uploadLock.withLock { uploadIfConfigured(r) }
            }
        }
        // 本次有失败分块就再补一次；避免「一块被拒收 ⇒ 该块族系永久缺失」静默发生
        retryFailedChunks()
    }

    /** 上传串行锁：分块上传必须按顺序，避免并发把同一期写乱（服务端幂等，但顺序更可控）。 */
    private val uploadLock = kotlinx.coroutines.sync.Mutex()

    /** 本次运行上传失败的分块路径（采集结尾统一补传一次；文件保留在设备，也可手动补传）。 */
    private val failedChunks = java.util.concurrent.ConcurrentLinkedQueue<String>()

    /**
     * 每个分块导出后立即上传（2026-11-23 修正）。
     *
     * **为什么不能只在末尾传**：`exportReplaySnapshot` 每次都 `take`（清空）归档 ⇒ 每块是增量，
     * 只传最后一块会丢掉前面所有轮次的族系。分块上传后服务端按族系合并，天然幂等。
     * 未配置自动上传时零开销（只读一次 SharedPreferences）。
     */
    private fun maybeUploadChunk(path: String?) {
        if (path == null || path.startsWith("ERR:")) return
        val prefs = getSharedPreferences("dev_options", Context.MODE_PRIVATE)
        // 2026-11-24 用户口径：令牌内置 ⇒ 自动上传默认开（显式关过才关）
        val autoDefault = effectiveUploadToken(prefs).isNotBlank()
        if (!prefs.getBoolean("rank_upload_auto", autoDefault)) return
        scope.launch(Dispatchers.IO) {
            uploadLock.withLock {
                if (uploadIfConfigured(path)) failedChunks.remove(path) else failedChunks.add(path)
            }
        }
    }

    /** 有效上传令牌：本机保存（面板手填或账号验证后由 Web 桥自动写入，2026-11-24）。 */
    private fun effectiveUploadToken(prefs: android.content.SharedPreferences): String =
        (prefs.getString("rank_upload_token", "") ?: "").trim()

    /**
     * 把一次导出文件直传服务端 `POST /game-rank/upload`（ADR-385 D1）。
     *
     * - 期次取文件名前缀 `yyyyMMdd_HHmmss`（设备本地时间，与导出命名同源）；
     * - `capturedAt` 走 [RankHarvestControl.uploadCapturedAt] 的固定格式（**必带秒**，
     *   2026-11-25 事故：`OffsetDateTime.toString()` 在秒=0 时省略秒 ⇒ 服务端 RFC3339 校验 400）；
     * - 失败重试 ≤3 次（2s/4s/8s 退避）；**4xx 不重试**（地址/令牌/参数问题重试无用）；
     * - 结果写入 `dev_options.rank_upload_last` 供开发者卡显示（不弹窗打扰）。
     *
     * @return true = 已上传或无需上传（自动上传关闭/未配令牌）；false = 本次上传最终失败（待重传）。
     */
    private fun uploadIfConfigured(path: String): Boolean {
        val prefs = getSharedPreferences("dev_options", Context.MODE_PRIVATE)
        // 地址留空 = 生产默认（2026-11-24 用户口径：地址不该手填；拼 {base}/game-rank/upload）
        val base = (prefs.getString("rank_upload_url", "") ?: "").trim().trimEnd('/')
            .ifBlank { com.loyshowdown.feature.account.harvest.RankHarvestControl.DEFAULT_SERVER }
        val token = effectiveUploadToken(prefs)
        // 2026-11-24 用户口径：令牌内置 ⇒ 自动上传默认开（显式关过才关）
        if (!prefs.getBoolean("rank_upload_auto", token.isNotBlank())) return true
        if (token.isBlank()) {
            recordUploadResult("未配置上传令牌，已跳过（地址默认 $base）")
            return true
        }
        val file = java.io.File(path)
        if (!file.isFile) {
            recordUploadResult("导出文件不存在：$path")
            return true
        }
        val stamp = file.name.substringBefore('_')
        val period = if (stamp.length >= 8) {
            "${stamp.substring(0, 4)}-${stamp.substring(4, 6)}-${stamp.substring(6, 8)}"
        } else {
            java.time.LocalDate.now().toString()
        }
        val capturedAt = com.loyshowdown.feature.account.harvest.RankHarvestControl.uploadCapturedAtFor(file.name)
        val query = "period=" + java.net.URLEncoder.encode(period, "UTF-8") +
            "&capturedAt=" + java.net.URLEncoder.encode(capturedAt, "UTF-8")
        val url = java.net.URL("$base/game-rank/upload?$query")
        var lastError = ""
        for (attempt in 0 until 3) {
            try {
                val conn = (url.openConnection() as java.net.HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    connectTimeout = 15_000
                    readTimeout = 60_000
                    setRequestProperty("Content-Type", "text/plain; charset=utf-8")
                    setRequestProperty("X-Upload-Token", token)
                    setFixedLengthStreamingMode(file.length().toInt())
                }
                file.inputStream().use { input ->
                    conn.outputStream.use { output -> input.copyTo(output) }
                }
                val code = conn.responseCode
                val body = (if (code in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader()?.use { it.readText() }.orEmpty()
                conn.disconnect()
                if (code in 200..299) {
                    val summary = Regex("\"familyCount\":(\\d+)").find(body)?.groupValues?.getOrNull(1)
                    val entries = Regex("\"entryCount\":(\\d+)").find(body)?.groupValues?.getOrNull(1)
                    recordUploadResult("$period 成功（族系 $summary / 条目 $entries）")
                    Log.i(TAG, "upload ok period=$period body=${body.take(200)}")
                    return true
                }
                lastError = "HTTP $code ${body.take(120)}"
                Log.w(TAG, "upload attempt=$attempt failed: $lastError")
                if (code in 400..499) break // 4xx 不重试
            } catch (e: Exception) {
                lastError = e.message ?: e.javaClass.simpleName
                Log.w(TAG, "upload attempt=$attempt error: $lastError")
            }
            Thread.sleep(2_000L shl attempt) // 2s / 4s / 8s
        }
        recordUploadResult("$period 失败（${file.name}）：$lastError")
        return false
    }

    /**
     * 采集结尾把本次失败的分块再补一次（2026-11-25 事故：一块被 400 拒收后只留一行日志，
     * 该块 5 个族系永久缺失）。仍失败则把块名写进开发者卡，提示可点「补传服务器」。
     */
    private suspend fun retryFailedChunks() {
        val pending = failedChunks.toList()
        if (pending.isEmpty()) return
        Log.w(TAG, "重传失败分块 ${pending.size} 个：$pending")
        withContext(Dispatchers.IO) {
            uploadLock.withLock {
                for (p in pending) if (uploadIfConfigured(p)) failedChunks.remove(p)
            }
        }
        if (failedChunks.isNotEmpty()) {
            recordUploadResult(
                "仍有 ${failedChunks.size} 块上传失败：${failedChunks.joinToString().take(120)}" +
                    "（文件已保留，可点「补传服务器」重试）",
            )
        }
    }

    private fun recordUploadResult(text: String) {
        getSharedPreferences("dev_options", Context.MODE_PRIVATE)
            .edit()
            .putString("rank_upload_last", text.take(200))
            .apply()
    }

    /**
     * 打开选择器 → 点第 pos 格 → 确定，然后**等这一格的榜单响应到达**再返回。
     *
     * 2026-11-21 用户拍板：**回退到固定延时**（截图在场校验那套反而引入不稳定——
     * 本机型无障碍截图回调会迟到数秒，误判后补点图标会把已开的弹窗关掉）。
     * 现在的节奏：图标 → [OPEN_DELAY_MS] → 格子 → [CELL_DELAY_MS] → 确定 →
     * 等 `rank_responses` +1（最长 [RESPONSE_TIMEOUT_MS]，正常 <1s）→ 沉降 [SETTLE_MS]。
     *
     * 2026-11-25 修正：首击超时后**对同一格补点一次**（仍不做截图校验）。实机事故——
     * 本轮第 1 格漏点后第 6 格照常成功、窗口上滚，该族系（146 / 170）此后再无机会采到，
     * 只能重采整轮。补点若命中重复族系也无害（服务端/统计都按族系去重）。
     */
    private suspend fun tapCellAt(pos: Int): Boolean {
        var got = tapCellOnce(pos)
        if (!got && scope.isActive) {
            Log.w(TAG, "cell_$pos 首击未回榜，补点一次")
            got = tapCellOnce(pos)
        }
        if (!got) Log.w(TAG, "cell_$pos 补点后仍未收到榜单响应（漏点）")
        _progress.value += 1
        return got
    }

    /** 单次「开选择器 → 点格子 → 确定 → 等响应」；返回是否收到榜单响应。 */
    private suspend fun tapCellOnce(pos: Int): Boolean {
        tap(coords.selectorIcon, "selector")
        delay(OPEN_DELAY_MS)
        val col = pos % 6
        val row = pos / 6
        val before = ProtocolCaptureVpnService.instance?.rankResponseCount() ?: -1L
        tap(coords.cellXs[col] to coords.cellYs[row], "cell_$pos")
        delay(CELL_DELAY_MS)
        tap(coords.ok, "ok")
        val deadline = System.currentTimeMillis() + RESPONSE_TIMEOUT_MS
        var got = false
        while (System.currentTimeMillis() < deadline) {
            if (!scope.isActive) return false
            delay(120)
            val now = ProtocolCaptureVpnService.instance?.rankResponseCount() ?: -1L
            if (before >= 0 && now > before) {
                got = true
                break
            }
        }
        if (!got) Log.w(TAG, "cell_$pos 超时 ${RESPONSE_TIMEOUT_MS}ms 未收到榜单响应")
        // 响应已到 ≠ 画面已渲染完（百人榜渲染更慢）：给下一击留沉降
        delay(SETTLE_MS)
        return got
    }

    /**
     * 统计本轮出现的**新族系**数量（按排行榜 key 的 field 3 = 族系号去重）。
     *
     * 为什么不用 payload 去重（2026-11-20 实机踩坑）：末尾空榜（`view_count=0`）与实时榜单
     * 每次响应内容都可能不同 ⇒ 同族系被判成「新的」，导致到底后无限循环。族系号是稳定键。
     */
    private fun countNewRankResponses(path: String?, seen: MutableSet<Int>): Int {
        if (path.isNullOrBlank() || !path.startsWith("/")) return 0
        return try {
            var fresh = 0
            java.io.File(path).useLines { lines ->
                lines.forEach { line ->
                    if (!line.contains("\"msg_type\":1170")) return@forEach
                    val obj = runCatching { org.json.JSONObject(line) }.getOrNull()
                        ?: return@forEach
                    val b64 = obj.optString("plain_b64")
                    if (b64.isEmpty()) return@forEach
                    val fam = familyOf(b64) ?: return@forEach
                    if (seen.add(fam)) fresh += 1
                }
            }
            fresh
        } catch (e: Exception) {
            Log.w(TAG, "统计新响应失败: ${e.message}")
            0
        }
    }

    /** 从 `battle_replay/v1` 的 `plain_b64` 解出排行 key 的族系号（field 3）；失败返回 null。 */
    private fun familyOf(plainB64: String): Int? {
        val raw = runCatching {
            android.util.Base64.decode(plainB64, android.util.Base64.DEFAULT)
        }.getOrNull() ?: return null
        if (raw.size < 12) return null
        if (raw[0].toInt() != 0 || raw[1].toInt() != 0) return null
        if (raw[4] != 0x55.toByte() || raw[5] != 0xaa.toByte()) return null
        var body = raw.copyOfRange(10, raw.size)
        if (body.size >= 6 &&
            String(body, body.size - 6, 5, Charsets.US_ASCII) == "tsf4g"
        ) {
            body = body.copyOfRange(0, body.size - 6)
        }
        val key = fieldBytes(body, 2) ?: return null
        return fieldVarint(key, 3)
    }

    private fun varintAt(b: ByteArray, i0: Int): Pair<Long, Int>? {
        var i = i0
        var shift = 0
        var v = 0L
        while (i < b.size && shift < 64) {
            val c = b[i].toInt() and 0xff
            i += 1
            v = v or ((c and 0x7f).toLong() shl shift)
            if (c and 0x80 == 0) return v to i
            shift += 7
        }
        return null
    }

    private fun fieldBytes(b: ByteArray, field: Int): ByteArray? {
        var i = 0
        while (i < b.size) {
            val (key, ni) = varintAt(b, i) ?: return null
            i = ni
            val f = (key shr 3).toInt()
            when ((key and 7L).toInt()) {
                0 -> { val r = varintAt(b, i) ?: return null; i = r.second }
                2 -> {
                    val r = varintAt(b, i) ?: return null
                    val end = r.second + r.first.toInt()
                    if (end > b.size) return null
                    if (f == field) return b.copyOfRange(r.second, end)
                    i = end
                }
                5 -> i += 4
                1 -> i += 8
                else -> return null
            }
        }
        return null
    }

    private fun fieldVarint(b: ByteArray, field: Int): Int? {
        var i = 0
        while (i < b.size) {
            val (key, ni) = varintAt(b, i) ?: return null
            i = ni
            val f = (key shr 3).toInt()
            when ((key and 7L).toInt()) {
                0 -> {
                    val r = varintAt(b, i) ?: return null
                    if (f == field) return r.first.toInt()
                    i = r.second
                }
                2 -> {
                    val r = varintAt(b, i) ?: return null
                    i = r.second + r.first.toInt()
                }
                5 -> i += 4
                1 -> i += 8
                else -> return null
            }
        }
        return null
    }

    private suspend fun tap(pos: Pair<Float, Float>, tag: String) {
        val done = CompletableDeferred<Boolean>()
        val ok = AccessibilityCaptureService.tap(pos.first, pos.second) { done.complete(it) }
        if (!ok) {
            Log.w(TAG, "tap($tag) 未被受理（无障碍未就绪）")
            throw IllegalStateException("无障碍手势不可用")
        }
        done.await()
    }

    private suspend fun swipeToPage() {
        val done = CompletableDeferred<Boolean>()
        val ok = AccessibilityCaptureService.swipe(
            coords.gridScrollFrom.first, coords.gridScrollFrom.second,
            coords.gridScrollTo.first, coords.gridScrollTo.second, 250L,
        ) { done.complete(it) }
        if (!ok) throw IllegalStateException("无障碍手势不可用")
        done.await()
    }
}

/** 设置页调用：拉起采集服务（armed 态，等用户点球触发）。 */
fun Context.startRankHarvestService() {
    // 公开发布版不开放该能力：直接 no-op，避免 startForegroundService 抛 ForegroundServiceStartNotAllowed。
    if (!BuildConfig.ENABLE_RANK_HARVEST) {
        Log.w("LoyRankHarvest", "ENABLE_RANK_HARVEST=false ⇒ 忽略启动请求")
        return
    }
    val intent = Intent(this, RankHarvestService::class.java)
        .setAction(RankHarvestService.ACTION_ARM)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(intent)
    else startService(intent)
}

/** 设置页调用：关闭采集服务（会恢复助手悬浮 UI）。 */
fun Context.stopRankHarvestService() {
    stopService(Intent(this, RankHarvestService::class.java))
}
