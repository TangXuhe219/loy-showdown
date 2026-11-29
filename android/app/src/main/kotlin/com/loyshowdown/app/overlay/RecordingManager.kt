package com.loyshowdown.app.overlay

import android.content.Context
import android.content.Intent
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Environment
import android.util.Log
import android.view.WindowManager
import java.io.File

/**
 * 对局录制管理器 —— 独立 MediaProjection + MediaRecorder 录 MP4（2026-08-29）。
 *
 * 实际实现效果：
 * - 与 [ScreenCaptureManager]（实时截屏投影）**完全独立**，各自持有独立的
 *   MediaProjection 会话，规避 Android 14+「一个投影实例只能 createVirtualDisplay 一次」
 *   的限制（录屏与截屏互不抢占）。
 * - 采用硬件编码（H264 / MPEG_4），CPU 占用近 0，一局约 4-8MB，远优于逐帧存 PNG（≈10GB）。
 * - 输出到公共 Movies 目录（Movies/LoyShowdown/），卸载重装不丢失；
 *  未获 MANAGE_EXTERNAL_STORAGE 时自动回退到 app 外部私有目录。
 *
 * 生命周期与调用方（FloatingBallService / MainActivity）：
 * 1. 点悬浮球「录制」→ MainActivity 弹 MediaProjection 授权（独立 requestCode）→
 *    token 交给 [start]。
 * 2. [start] 成功 → 开始录 MP4；再点「停止录制」→ [stop] 保存并返回文件。
 * 3. 系统停止投影（通知栏「停止」/静默回收）→ [projectionCallback.onStop] 自动停止录制。
 *
 * ✅ 符合 L1-013（前端 IO 经系统 API，不绕 Rust）、L2-015~018（非阻塞、资源安全释放）
 */
class RecordingManager(private val context: Context) {

    companion object {
        private const val TAG = "LoyFloatingRec"
        private const val VIDEO_BIT_RATE = 8_000_000
        private const val FRAME_RATE = 30
        /** 录制输出相对目录（外部私有目录下）。 */
        private const val OUT_DIR = "recordings"
    }

    private var mediaProjection: MediaProjection? = null
    private var mediaRecorder: MediaRecorder? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var outputFile: File? = null
    private var startedAtMs = 0L

    var screenWidth = 0
        private set
    var screenHeight = 0
        private set
    var screenDensity = 0
        private set

    /** 录制状态变化回调（isRecording, 最新输出文件）。 */
    var onRecordingStateChanged: ((Boolean, File?) -> Unit)? = null

    /** 是否正在录制。 */
    val isRecording: Boolean get() = mediaRecorder != null

    /**
     * 最近一次录制的输出文件。
     *
     * **2026-08-29 修复**：进程重启（或 MIUI 杀后台）后内存中的 [outputFile] 会丢失，
     * 但 MP4 仍留在外部私有目录，此前会导致「分析最近录制」永远提示暂无录制文件，
     * 已录制的素材永久失联。此处回退到目录中修改时间最新的 .mp4。
     */
    val lastOutputFile: File? get() = outputFile ?: latestRecordedFile()

    /** 输出目录中修改时间最新的 .mp4（无则 null）。 */
    fun latestRecordedFile(): File? =
        runCatching {
            outputDir().listFiles()
                ?.filter { it.isFile && it.extension.equals("mp4", ignoreCase = true) }
                ?.maxByOrNull { it.lastModified() }
        }.getOrNull()

    /** MediaProjection 停止回调：系统停止投影 → 自动停止录制并释放。 */
    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            Log.i(TAG, "MediaProjection.onStop: 系统停止投影 → 停止录制")
            stopInternal(notify = true)
        }
    }

    /**
     * 录制输出目录（公共 Movies/LoyShowdown/），卸载重装不丢失。
     * API 30+ 需 [android.Manifest.permission.MANAGE_EXTERNAL_STORAGE]；
     * 未授权时回退到 app 私有目录。
     * 供 [start] 落盘与 MainActivity/FloatingBallService 定位/导出。
     */
    fun outputDir(): File {
        val publicDir = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
            "LoyShowdown",
        )
        if (isExternalStorageManager() && (publicDir.exists() || publicDir.mkdirs())) {
            return publicDir
        }
        // 回退：app 外部私有目录（卸载即丢失，但无需额外权限）
        return (context.getExternalFilesDir(null)?.let { File(it, OUT_DIR) }
            ?: File(context.filesDir, OUT_DIR)).apply { if (!exists()) mkdirs() }
    }

    /** 是否已授予「所有文件访问」权限（API 30+）。 */
    fun isExternalStorageManager(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.R || Environment.isExternalStorageManager()

    /**
     * 刷新真实屏幕尺寸（跟随当前显示方向），供 VirtualDisplay 录屏对齐。
     * API 30+：currentWindowMetrics；API 26-29：getRealMetrics。
     */
    private fun refreshSurfaceSize() {
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val (w, h) = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = wm.currentWindowMetrics.bounds
            bounds.width() to bounds.height()
        } else {
            @Suppress("DEPRECATION")
            val m = android.util.DisplayMetrics()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(m)
            m.widthPixels to m.heightPixels
        }
        screenWidth = w
        screenHeight = h
        screenDensity = context.resources.displayMetrics.densityDpi
    }

    /**
     * 开始录制。
     *
     * @param resultCode MediaProjection 授权结果码（RESULT_OK）。
     * @param data MediaProjection 授权返回的 Intent（一次性 token）。
     * @param target 输出 MP4 文件的绝对路径（null 时自动生成到 [outputDir]）。
     * @return 是否启动成功。
     */
    fun start(resultCode: Int, data: Intent, target: File? = null): Boolean {
        return try {
            if (mediaRecorder != null) stopInternal(notify = true)
            refreshSurfaceSize()
            if (screenWidth <= 0 || screenHeight <= 0) {
                Log.e(TAG, "无效屏幕尺寸 ${screenWidth}x${screenHeight}")
                return false
            }

            val mgr = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val projection = mgr.getMediaProjection(resultCode, data)
            mediaProjection = projection
            // Android 14+ 强制要求 createVirtualDisplay 前必须先注册 Callback。
            projection?.registerCallback(projectionCallback, null)

            val out = target ?: File(outputDir(), "rec_${System.currentTimeMillis()}.mp4")
            val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(context)
            } else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }
            mediaRecorder = recorder
            recorder.setVideoSource(MediaRecorder.VideoSource.SURFACE)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
            recorder.setVideoEncodingBitRate(VIDEO_BIT_RATE)
            recorder.setVideoFrameRate(FRAME_RATE)
            recorder.setVideoSize(screenWidth, screenHeight)
            recorder.setOutputFile(out.absolutePath)
            recorder.prepare()

            virtualDisplay = projection?.createVirtualDisplay(
                "LoyShowdownRecord",
                screenWidth, screenHeight, screenDensity,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                recorder.surface,
                null, null,
            )
            if (virtualDisplay == null) {
                Log.e(TAG, "createVirtualDisplay 返回 null → 录制失败")
                releaseRecorder(recorder)
                releaseProjection()
                return false
            }

            recorder.start()
            outputFile = out
            startedAtMs = System.currentTimeMillis()
            Log.i(TAG, "录制开始 ${out.name} ${screenWidth}x${screenHeight}@${screenDensity} bitrate=$VIDEO_BIT_RATE fps=$FRAME_RATE")
            onRecordingStateChanged?.invoke(true, out)
            true
        } catch (e: Exception) {
            Log.e(TAG, "start 异常: ${e.javaClass.simpleName}: ${e.message}", e)
            releaseProjection()
            false
        }
    }

    /**
     * 停止录制并返回输出文件（失败返回 null）；同时释放投影会话。
     */
    fun stop(): File? = stopInternal(notify = true)

    private fun stopInternal(notify: Boolean): File? {
        val file = outputFile
        try {
            mediaRecorder?.let {
                runCatching { it.stop() }.onFailure { e ->
                    Log.w(TAG, "recorder.stop 失败（可能无有效帧）: ${e.message}")
                }
                releaseRecorder(it)
            }
        } catch (e: Exception) {
            Log.w(TAG, "停止录制异常: ${e.message}")
        }
        mediaRecorder = null
        releaseProjection()
        val durationMs = System.currentTimeMillis() - startedAtMs
        Log.i(TAG, "录制停止 ${file?.name} 时长=${durationMs}ms")
        if (notify) onRecordingStateChanged?.invoke(false, file)
        return file
    }

    private fun releaseRecorder(recorder: MediaRecorder) {
        runCatching { recorder.release() }
    }

    private fun releaseProjection() {
        virtualDisplay?.let { runCatching { it.release() } }
        virtualDisplay = null
        mediaProjection?.let { runCatching { it.stop() } }
        mediaProjection = null
    }

    /** 释放全部资源（服务 onDestroy 时调用）。 */
    fun release() {
        stopInternal(notify = false)
        onRecordingStateChanged = null
    }
}
