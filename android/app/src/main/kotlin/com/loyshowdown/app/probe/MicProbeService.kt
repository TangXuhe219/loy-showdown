package com.loyshowdown.app.probe

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import java.io.File

/**
 * 麦克风探针（ADR-297 P2 前置实验，**不是产品代码**）。
 *
 * ## 它回答什么
 * 1. **生死问题**：游戏在前台、可能占用音频焦点时，本 App 的前台服务能否录到**有效**音频
 *    （非静音、非被抢占、非权限拒绝）。测不通则 P2 在 Android 上属「技术上几乎无法实现」，
 *    按 CORR-GOV-006 那是唯一合法的改方案理由。
 * 2. 真实**碎片**音频的时长与能量分布（决定 VAD 阈值与分片策略）。
 * 3. 供端侧 ASR 量**专名错误率基线**（精灵名 / 技能名 / 效果名）。
 *
 * ## 刻意不做
 * - 不转写、不上传、不入决策链（G9 单向隔离）；
 * - 不接悬浮助手任何现有代码，纯独立探针，随时可删；
 * - 不做降级交互（无"确定/取消"流程），只有一个动作：录固定秒数后自动停。
 */
class MicProbeService : Service() {

    companion object {
        private const val TAG = "MicProbe"
        const val ACTION_START = "com.loyshowdown.probe.MIC_START"
        const val EXTRA_SECONDS = "seconds"
        const val DEFAULT_SECONDS = 5
        private const val CHANNEL_ID = "mic_probe"
        private const val NOTIF_ID = 9001

        /** 录音落盘目录（应用私有，随卸载清理；探针产物可随时整目录删除）。 */
        fun probeDir(context: Context): File = File(context.filesDir, "mic_probe").apply { mkdirs() }
    }

    private var recorder: MediaRecorder? = null
    private var currentFile: File? = null
    private val handler = Handler(Looper.getMainLooper())
    private var stopRunnable: Runnable? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "麦克风探针",
                NotificationManager.IMPORTANCE_LOW,
            ).apply { description = "ADR-297 P2 前置实验：录制中状态指示" }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action != ACTION_START) return START_NOT_STICKY
        val seconds = intent.getIntExtra(EXTRA_SECONDS, DEFAULT_SECONDS).coerceIn(1, 30)

        // 前台服务必须立刻 startForeground（Android 8+ 5 秒窗口），否则被系统杀。
        startForeground(NOTIF_ID, buildNotification("录制中…（${seconds}s）"))

        return try {
            startRecording(seconds)
            START_NOT_STICKY
        } catch (e: Exception) {
            // 失败也要显式落痕：这正是探针要判定的结果之一（麦克风被占用 / 权限缺失）
            Log.e(TAG, "录音启动失败: ${e.javaClass.simpleName} ${e.message}", e)
            currentFile?.delete()
            stopSelf()
            START_NOT_STICKY
        }
    }

    private fun startRecording(seconds: Int) {
        val file = File(probeDir(this), "probe_${System.currentTimeMillis()}.m4a")
        currentFile = file
        val rec = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            MediaRecorder(this)
        } else {
            @Suppress("DEPRECATION")
            MediaRecorder()
        }
        rec.apply {
            setAudioSource(MediaRecorder.AudioSource.MIC)
            setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            setAudioSamplingRate(16000)
            setAudioChannels(1)
            setAudioEncodingBitRate(32000)
            setOutputFile(file.absolutePath)
            prepare()
            start()
        }
        recorder = rec
        Log.i(TAG, "开始录音 → ${file.name}（${seconds}s）")

        stopRunnable = Runnable { stopRecording() }.also { handler.postDelayed(it, seconds * 1000L) }
    }

    private fun stopRecording() {
        val file = currentFile
        try {
            recorder?.stop()
        } catch (e: RuntimeException) {
            // stop() 在录制过短/无数据时会抛 RuntimeException：这本身就是"拿不到有效音频"的证据
            Log.w(TAG, "stop 异常（可能是无有效数据）: ${e.message}")
        } finally {
            recorder?.release()
            recorder = null
        }
        val size = file?.length() ?: 0L
        val verdict = when {
            file == null || !file.exists() -> "失败：无文件"
            size < 1024 -> "可疑：仅 $size B（近乎无音频，可能被抢占/静音）"
            else -> "有数据：$size B（时长需播放确认是否被静音）"
        }
        Log.i(TAG, "录音结束 ${file?.name} → $verdict")
        stopRunnable?.let { handler.removeCallbacks(it) }
        stopRunnable = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun buildNotification(text: String): Notification {
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setContentTitle("麦克风探针（ADR-297）")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        stopRunnable?.let { handler.removeCallbacks(it) }
        recorder?.runCatching { stop() }
        recorder?.release()
        recorder = null
        super.onDestroy()
    }
}
