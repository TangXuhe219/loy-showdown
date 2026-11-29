package com.loyshowdown.spectate.core.harvest

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Point
import android.os.Build
import android.os.IBinder
import android.util.Log
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import com.loyshowdown.spectate.core.a11y.SpectateA11yService
import com.loyshowdown.spectate.core.capture.SlimCaptureService
import com.loyshowdown.spectate.core.net.SpectateSession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * 羁绊排行采集前台服务（ADR-431 D1/D5）。
 *
 * 为什么必须是前台服务：采集期间用户在游戏里，宿主 app 在后台；普通协程会被进程回收。
 * 本服务只做「等采集就绪 → 前置校验 → 跑 [RankHarvestRunner] → 把进度写进通知」，
 * 业务全在 [RankHarvestPlan]/[RankHarvestRunner]（可脱离 Android 单测）。
 *
 * 显式失败（L1-019）：未登录、VPN 采集未启动、分辨率不匹配、无障碍未开，都会立刻把原因
 * 写进 [status] 并结束——不静默跑空或静默不上传。
 */
class HarvestRunnerService : Service() {

    companion object {
        private const val TAG = "LoyRankHarvestSvc"
        private const val CHANNEL_ID = "spectate_harvest"
        private const val NOTIFICATION_ID = 0x5351

        /** 等 SlimCaptureService 就绪的上限（点「启动采集」后它要建 TUN + FFI，约 1~3s）。 */
        private const val CAPTURE_READY_TIMEOUT_MS = 8_000L

        const val ACTION_START = "com.loyshowdown.spectate.harvest.START"
        const val ACTION_STOP = "com.loyshowdown.spectate.harvest.STOP"

        /** UI 轮询用的运行态（与 Service 同进程）。 */
        @Volatile
        var running: Boolean = false
            private set

        @Volatile
        var status: String = ""
            private set

        @Volatile
        var progress: Int = 0
            private set

        @Volatile
        var lastResult: String = ""
            private set

        fun start(context: Context) {
            val intent = Intent(context, HarvestRunnerService::class.java).setAction(ACTION_START)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            runCatching {
                context.startService(
                    Intent(context, HarvestRunnerService::class.java).setAction(ACTION_STOP),
                )
            }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var job: Job? = null
    private lateinit var session: SpectateSession

    override fun onCreate() {
        super.onCreate()
        session = SpectateSession(applicationContext)
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopHarvest()
            return START_NOT_STICKY
        }
        if (job?.isActive == true) return START_NOT_STICKY

        startForegroundCompat("准备采集…")
        running = true
        status = "准备中…"
        progress = 0
        lastResult = ""
        updateNotification(status)

        job = scope.launch {
            try {
                // 点「启动采集」后才起 VPN 服务：给它建 TUN + FFI 的时间，别立刻判「未启动」
                val captureReady = withTimeoutOrNull(CAPTURE_READY_TIMEOUT_MS) {
                    while (SlimCaptureService.instance == null) delay(200)
                    true
                } ?: false

                val coords = resolveCoords()
                val reason = when {
                    !session.isLoggedIn -> "未登录：无法上传采集数据"
                    !captureReady -> "采集未启动：请先授权 VPN 采集"
                    !SpectateA11yService.isAvailable -> "无障碍未开启"
                    coords == null -> "分辨率不匹配：需要 2670×1200 横屏"
                    else -> null
                }
                if (reason != null || coords == null) {
                    val msg = reason ?: "分辨率不匹配：需要 2670×1200 横屏"
                    status = msg
                    lastResult = "失败：$msg"
                    Log.w(TAG, "前置校验失败：$msg")
                    updateNotification(msg)
                    delay(4_000)
                    return@launch
                }

                val uploader = RankUploader(accessTokenProvider = { session.accessToken })
                val plan = RankHarvestPlan(coords)
                val runner = RankHarvestRunner(
                    plan = plan,
                    uploader = uploader,
                    onProgress = {
                        progress = it
                        updateNotification(status)
                    },
                    onStatus = { text ->
                        status = text
                        Log.i(TAG, text)
                        updateNotification(text)
                    },
                )
                when (val result = runner.run(this)) {
                    is RankHarvestRunner.Result.Completed -> {
                        lastResult = "完成：${result.families} 族系 / ${result.rounds} 轮" +
                            (result.note?.let { "（$it）" } ?: "")
                        status = lastResult
                    }

                    is RankHarvestRunner.Result.Failed -> {
                        lastResult = "失败：${result.reason}"
                        status = lastResult
                    }
                }
                updateNotification(status)
                delay(8_000)
            } finally {
                running = false
                stopForegroundCompat()
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    private fun stopHarvest() {
        job?.cancel()
        job = null
        running = false
        status = "已停止"
        stopForegroundCompat()
        stopSelf()
    }

    /** 当前显示尺寸（当前旋转）；只认标定分辨率，不匹配返回 null。 */
    private fun resolveCoords(): HarvestCoords? {
        val (w, h) = try {
            val wm = getSystemService(WindowManager::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val bounds = wm.currentWindowMetrics.bounds
                bounds.width() to bounds.height()
            } else {
                val point = Point()
                @Suppress("DEPRECATION")
                wm.defaultDisplay.getRealSize(point)
                point.x to point.y
            }
        } catch (t: Throwable) {
            Log.w(TAG, "读取屏幕尺寸失败: ${t.javaClass.simpleName}")
            return null
        }
        val coords = HarvestProfiles.forScreen(w, h)
        if (coords == null) Log.w(TAG, "分辨率不匹配：${w}x$h（需要 2670x1200）")
        return coords
    }

    // ── 通知 ────────────────────────────────────────────────────────

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "羁绊采集", NotificationManager.IMPORTANCE_LOW),
        )
    }

    private fun buildNotification(text: String): Notification {
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val pi = PendingIntent.getActivity(
            this,
            0,
            launch ?: Intent(),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("羁绊排行采集")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(pi)
            .build()
    }

    private fun startForegroundCompat(text: String) {
        val notification = buildNotification(text)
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
        runCatching { nm.notify(NOTIFICATION_ID, buildNotification(text)) }
    }

    private fun stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
    }

    override fun onDestroy() {
        job?.cancel()
        running = false
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
