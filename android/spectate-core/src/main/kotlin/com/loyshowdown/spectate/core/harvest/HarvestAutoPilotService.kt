package com.loyshowdown.spectate.core.harvest

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import com.loyshowdown.spectate.core.a11y.SpectateA11yService
import com.loyshowdown.spectate.core.capture.SlimCaptureService
import com.loyshowdown.spectate.core.net.SpectateSession
import com.loyshowdown.spectate.core.ocr.SpectateOcr
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import kotlin.coroutines.resume

/**
 * 羁绊采集定时全自动 · 执行器（ADR-432 P0）。
 *
 * 默认策略 = **常驻大厅**：游戏进程保持运行并停在「闪耀大赛」大厅，定时任务只做
 * 「唤醒 → 校验大厅 → 导航到羁绊排行 → 采集 → 回大厅」；不需要 3D 走路。
 *
 * 大厅丢失 / 需要重新登录 / 未知页面 → **停下 + 通知**（`not_in_lobby` /
 * `login_required`），禁止盲点或盲推摇杆（ADR-432 D3.1 / L1-019）。
 */
class HarvestAutoPilotService : Service() {

    companion object {
        private const val TAG = "LoyHarvestAuto"
        private const val CHANNEL_ID = "harvest_autopilot"
        private const val NOTIFICATION_ID = 0x5354
        private const val GAME_PKG = "com.tencent.nrc"
        private const val MAX_ATTEMPTS = 3

        /** 大厅独有文案（世界场景 NPC 头顶也有「闪耀大赛」，不能用它判大厅）。 */
        private val LOBBY_MARKERS = listOf("进入排位", "开始挑战", "中级决斗家")
        private val RANK_MARKERS = listOf("羁绊排行", "全服排行", "对决羁绊")
        private val LOBBY_OR_RANK_MARKERS = LOBBY_MARKERS + RANK_MARKERS
        private const val RETRY_DELAY_MS = 60_000L

        const val ACTION_START = "com.loyshowdown.spectate.harvest.AUTO_START"
        const val ACTION_STOP = "com.loyshowdown.spectate.harvest.AUTO_STOP"

        @Volatile
        var running: Boolean = false
            private set

        @Volatile
        var status: String = ""
            private set

        @Volatile
        var lastResult: String = ""
            private set

        fun start(context: Context) {
            val intent = Intent(context, HarvestAutoPilotService::class.java).setAction(ACTION_START)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            runCatching {
                context.startService(
                    Intent(context, HarvestAutoPilotService::class.java).setAction(ACTION_STOP),
                )
            }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var job: Job? = null
    private lateinit var session: SpectateSession
    private val ocr = SpectateOcr()

    @Volatile
    private var wakeLock: PowerManager.WakeLock? = null

    @Volatile
    private var lastFrame: Bitmap? = null

    @Volatile
    private var lastFailShotPath: String = ""

    override fun onCreate() {
        super.onCreate()
        session = SpectateSession(applicationContext)
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopAll()
            return START_NOT_STICKY
        }
        if (job?.isActive == true) return START_NOT_STICKY
        startForegroundCompat("自动采集启动…")
        acquireWakeLock()
        running = true
        status = "准备中…"
        lastResult = ""
        updateNotification(status)

        job = scope.launch {
            var finalReason: String? = null
            try {
                for (attempt in 1..MAX_ATTEMPTS) {
                    status = "第 $attempt/$MAX_ATTEMPTS 次尝试…"
                    updateNotification(status)
                    val reason = runOnce()
                    if (reason == null) {
                        lastResult = "完成：已采集并上传"
                        finalReason = null
                        break
                    }
                    finalReason = reason
                    Log.w(TAG, "第 $attempt 次失败：$reason")
                    if (attempt < MAX_ATTEMPTS) {
                        // 重试前清掉游戏，避免残留半开页面
                        forceStopGame()
                        delay(RETRY_DELAY_MS)
                    }
                }
                if (finalReason != null) {
                    lastResult = "失败：$finalReason"
                    status = lastResult
                    updateNotification(status)
                    notifyFailure(finalReason)
                } else {
                    status = lastResult
                    updateNotification(status)
                }
            } finally {
                releaseWakeLock()
                stopCaptureQuietly()
                running = false
                delay(3_000)
                stopForegroundCompat()
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        job?.cancel()
        running = false
        releaseWakeLock()
        runCatching { ocr.close() }
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    // ── 主流程 ────────────────────────────────────────────────────────

    /** @return null=成功；否则失败原因（AD-432 D4 卡点枚举） */
    private suspend fun runOnce(): String? {
        if (!SpectateA11yService.isAvailable) return "a11y_off"

        if (!launchGame()) return "game_not_installed"
        if (!awaitGameForeground(25_000)) return "game_not_foreground"
        // 游戏切前台会触发竖→横旋转，等动画结束再截屏（否则截屏瞬时失败）
        delay(4_500)

        // 竖屏起服务是常态：导航档案必须等游戏转到横屏后再取（否则恒 nav_profile_missing）
        val nav = currentNav() ?: return "nav_profile_missing"

        // 可能的「点击屏幕返回游戏」
        tap(nav.resumeTap.x, nav.resumeTap.y)
        delay(1_500)
        dismissPopups()

        // 启动页「进入世界」：游戏记住登录态时的一键进入（不是账号密码表单）
        var screen = readScreen() ?: return "screenshot_failed"
        if (hasText(screen, "进入世界")) {
            tap(nav.enterWorld.x, nav.enterWorld.y)
            // 进世界加载可能 30s+：等到大厅/排行页特征出现再判断
            val loaded = awaitText(LOBBY_OR_RANK_MARKERS, 45_000)
                ?: return "not_in_lobby:need_manual_lobby"
            screen = loaded
            dismissPopups()
        }
        // 世界场景（角色位置会保留）：靠近导师时 OCR 能看到「对话」提示；
        // 点它 → 导师对话 → 点「报名」进大厅。用 OCR 文本框中心，避免硬编码热区偏移。
        if (!LOBBY_MARKERS.any { screen.text.contains(it) } &&
            !hasText(screen, "羁绊排行") && !hasText(screen, "全服排行")
        ) {
            val talkBox = boxFor(screen, "对话")
            if (talkBox != null) {
                // 游戏 UI 热区与文字位置有偏移：在识别框附近有界试探 3 个点
                val pts = listOf(
                    talkBox.centerX() to talkBox.centerY(),
                    (talkBox.left + 40) to talkBox.centerY(),
                    talkBox.centerX() to (talkBox.bottom + 30),
                )
                var opened = false
                for ((x, y) in pts) {
                    tap(x, y)
                    delay(1_500)
                    val s2 = readScreen()
                    if (s2 != null && boxFor(s2, "报名") != null) {
                        opened = true
                        break
                    }
                }
                if (opened) {
                    val s3 = readScreen()
                    val signBox = s3?.let { boxFor(it, "报名") }
                    if (signBox != null) {
                        val sPts = listOf(
                            signBox.centerX() to signBox.centerY(),
                            signBox.centerX() to (signBox.centerY() + 40),
                            (signBox.left + 60) to signBox.centerY(),
                        )
                        for ((x, y) in sPts) {
                            tap(x, y)
                            delay(2_500)
                            val s4 = readScreen()
                            if (s4 != null && LOBBY_MARKERS.any { s4.text.contains(it) }) {
                                screen = s4
                                break
                            }
                        }
                    }
                }
            }
        }

        if (!hasText(screen, "羁绊排行") && !hasText(screen, "全服排行")) {
            if (LOBBY_MARKERS.any { screen.text.contains(it) }) {
                // 刚进大厅可能还在过场动画：先等 2.5s，再点小奖杯；失败重试一次
                delay(2_500)
                tap(nav.lobbyEntry.x, nav.lobbyEntry.y)
                var season = awaitText(listOf("赛季奖励"), 6_000)
                if (season == null) {
                    delay(1_500)
                    tap(nav.lobbyEntry.x, nav.lobbyEntry.y)
                    season = awaitText(listOf("赛季奖励"), 6_000)
                }
                season ?: return "nav_failed:season"
                tap(nav.seasonCrown.x, nav.seasonCrown.y)
                awaitText(listOf("羁绊排行", "全服排行"), 8_000) ?: return "nav_failed:rank"
            } else if (hasText(screen, "赛季奖励")) {
                // 游戏停在赛季奖励页（上次流程中断）：直接点皇冠
                tap(nav.seasonCrown.x, nav.seasonCrown.y)
                awaitText(listOf("羁绊排行", "全服排行"), 8_000) ?: return "nav_failed:rank"
            } else if (looksLikeLogin(screen)) {
                saveFailShot(screen)
                return "login_required"
            } else {
                saveFailShot(screen)
                return "not_in_lobby:need_manual_lobby"
            }
        }

        if (awaitText(listOf("羁绊排行", "全服排行"), 8_000) == null) {
            return "rank_page_unverified"
        }
        // 选「全服排行」页签
        tap(nav.rankTab.x, nav.rankTab.y)
        delay(1_200)
        if (awaitText(listOf("对决羁绊", "全服排行"), 5_000) == null) {
            return "rank_page_unverified"
        }

        if (SlimCaptureService.instance == null) {
            startCapture()
            if (!awaitCapture(8_000)) return "capture_not_ready"
        }

        val (w, h) = currentScreenSize() ?: return "screenshot_failed"
        val coords = HarvestProfiles.forScreen(w, h) ?: return "harvest_profile_missing"
        val uploader = RankUploader(
            accessTokenProvider = { session.accessToken },
            refreshAccessToken = { session.refresh() },
        )
        val runner = RankHarvestRunner(
            plan = RankHarvestPlan(coords),
            uploader = uploader,
            onProgress = {
                status = "采集中 $it 族系"
                updateNotification(status)
            },
            onStatus = { text ->
                status = text
                updateNotification(text)
            },
        )
        return when (val result = runner.run(scope)) {
            is RankHarvestRunner.Result.Completed -> {
                // 回大厅，给下一次留一个稳定起点
                tap(nav.close.x, nav.close.y)
                delay(1_500)
                null
            }

            is RankHarvestRunner.Result.Failed -> "harvest_failed:${result.reason}"
        }
    }

    // ── 页面工具 ──────────────────────────────────────────────────────

    private fun hasText(result: SpectateOcr.Result, marker: String): Boolean =
        result.text.contains(marker)

    /** 取某段文字的 OCR 边界框（找不到返回 null）。 */
    private fun boxFor(result: SpectateOcr.Result, marker: String): android.graphics.Rect? =
        result.textBoxes.firstOrNull { it.text.contains(marker) }?.box

    /** 取某段文字在屏幕上的中心点（OCR 文本框；找不到返回 null）。 */
    private fun boxCenter(result: SpectateOcr.Result, marker: String): Pair<Int, Int>? =
        result.textBoxes.firstOrNull { it.text.contains(marker) }?.box?.let {
            it.centerX() to it.centerY()
        }

    private fun looksLikeLogin(result: SpectateOcr.Result): Boolean =
        result.text.contains("登录") || result.text.contains("账号") ||
            result.text.contains("进入游戏") || result.text.contains("开始游戏")

    private suspend fun awaitText(markers: List<String>, timeoutMs: Long): SpectateOcr.Result? {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            val screen = readScreen()
            if (screen != null && markers.any { screen.text.contains(it) }) return screen
            delay(800)
        }
        return null
    }

    /** 无障碍截屏有最小间隔（API 30+ 约 333ms）；节流到 700ms，避免 errorCode=3。 */
    @Volatile
    private var lastShotAt: Long = 0L

    private suspend fun readScreen(): SpectateOcr.Result? {
        // 截屏可能因旋转动画/系统限流瞬时失败（errorCode=3）：重试 3 次再判失败
        repeat(3) {
            val gap = 2500L - (System.currentTimeMillis() - lastShotAt)
            if (gap > 0) delay(gap)
            lastShotAt = System.currentTimeMillis()
            val bitmap = withTimeoutOrNull(4_000) { awaitScreenshot() }
            if (bitmap != null) {
                lastFrame = bitmap
                return runCatching { ocr.recognize(bitmap) }.getOrNull()
            }
            delay(2_000)
        }
        return null
    }

    private suspend fun awaitScreenshot(): Bitmap? = suspendCancellableCoroutine { cont ->
        val accepted = SpectateA11yService.takeScreenshot { bmp ->
            if (cont.isActive) cont.resume(bmp)
        }
        if (!accepted && cont.isActive) cont.resume(null)
    }

    /** 已知弹窗：活动/月刊「去看看吧」与常见「跳过/关闭」。 */
    private suspend fun dismissPopups() {
        val screen = readScreen() ?: return
        if (screen.text.contains("去看看吧")) {
            // 月刊/活动推广弹窗右上关闭位（K20 实测）
            tap(1512, 112)
            delay(1_200)
            return
        }
        val dismiss = screen.textBoxes.firstOrNull {
            it.text.contains("跳过") || it.text.contains("关闭") || it.text == "×"
        } ?: return
        tap(dismiss.box.centerX(), dismiss.box.centerY())
        delay(1_200)
    }

    private fun tap(x: Int, y: Int) {
        // 游戏内小图标按钮对 4px 位移敏感：自动流程统一用原地点击
        if (!SpectateA11yService.tapExact(x.toFloat(), y.toFloat())) {
            Log.w(TAG, "tap($x,$y) 未被受理")
        }
    }

    private fun launchGame(): Boolean {
        if (SpectateA11yService.foregroundPackage() == GAME_PKG) return true
        val intent = packageManager.getLaunchIntentForPackage(GAME_PKG) ?: return false
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        return runCatching { startActivity(intent) }.isSuccess
    }

    private suspend fun awaitGameForeground(timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (SpectateA11yService.foregroundPackage() == GAME_PKG) return true
            delay(500)
        }
        return false
    }

    private fun forceStopGame() {
        runCatching {
            val am = getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager
            am.killBackgroundProcesses(GAME_PKG)
        }
    }

    private fun startCapture() {
        val intent = Intent(this, SlimCaptureService::class.java)
            .setAction(SlimCaptureService.ACTION_START)
            .putExtra(SlimCaptureService.EXTRA_TARGET_PACKAGE, GAME_PKG)
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(intent)
            else startService(intent)
        }
    }

    private suspend fun awaitCapture(timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (SlimCaptureService.instance != null) return true
            delay(300)
        }
        return false
    }

    private fun stopCaptureQuietly() {
        runCatching {
            startService(
                Intent(this, SlimCaptureService::class.java).setAction(SlimCaptureService.ACTION_STOP),
            )
        }
    }

    private fun currentScreenSize(): Pair<Int, Int>? = runCatching {
        val wm = getSystemService(android.view.WindowManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val b = wm.currentWindowMetrics.bounds
            b.width() to b.height()
        } else {
            val p = android.graphics.Point()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealSize(p)
            p.x to p.y
        }
    }.getOrNull()

    private fun currentNav(): AutoPilotNav? {
        val (w, h) = currentScreenSize() ?: return null
        return AutoPilotNavProfiles.forScreen(w, h)
    }

    private fun saveFailShot(screen: SpectateOcr.Result) {
        val bmp = lastFrame ?: return
        runCatching {
            val dir = File(filesDir, "autopilot").apply { mkdirs() }
            val out = File(dir, "last_fail.png")
            out.outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 90, it) }
            lastFailShotPath = out.absolutePath
            Log.i(TAG, "失败现场已保存：${out.absolutePath} / 文本=${screen.text.take(120)}")
        }
    }

    // ── 唤醒锁 / 通知 ────────────────────────────────────────────────

    private fun acquireWakeLock() {
        runCatching {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = pm.newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                    PowerManager.ACQUIRE_CAUSES_WAKEUP or
                    PowerManager.ON_AFTER_RELEASE,
                "loy:harvest_autopilot",
            ).also { it.acquire(20 * 60 * 1000L) }
        }.onFailure { Log.w(TAG, "唤醒锁获取失败: ${it.javaClass.simpleName}") }
    }

    private fun releaseWakeLock() {
        runCatching {
            wakeLock?.let { if (it.isHeld) it.release() }
            wakeLock = null
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "羁绊自动采集", NotificationManager.IMPORTANCE_LOW),
        )
    }

    private fun buildNotification(text: String, ongoing: Boolean): Notification {
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val pi = PendingIntent.getActivity(
            this,
            0,
            launch ?: Intent(),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("羁绊自动采集")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setOngoing(ongoing)
            .setOnlyAlertOnce(true)
            .setContentIntent(pi)
            .build()
    }

    private fun startForegroundCompat(text: String) {
        val notification = buildNotification(text, ongoing = true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        runCatching { nm.notify(NOTIFICATION_ID, buildNotification(text, ongoing = true)) }
    }

    private fun notifyFailure(reason: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val pi = PendingIntent.getActivity(
            this,
            1,
            launch ?: Intent(),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val text = "未完成：$reason" + if (lastFailShotPath.isNotBlank()) "（现场已保存）" else ""
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("羁绊自动采集未完成")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_notify_error)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        runCatching { nm.notify(NOTIFICATION_ID + 1, notification) }
    }

    private fun stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
    }

    private fun stopAll() {
        job?.cancel()
        job = null
        running = false
        status = "已停止"
        releaseWakeLock()
        stopForegroundCompat()
        stopSelf()
    }
}
