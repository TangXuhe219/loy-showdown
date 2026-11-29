package com.loyshowdown.spectate.core.capture

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.WindowManager

/**
 * MediaProjection 截屏兜底（ADR-416 · 2026-11-26）。
 *
 * 存在理由（B 端云机实测）：`AccessibilityService.takeScreenshot` 是 **API 30+** 能力，
 * 而副视角设备是 Android 10（API 29）——无障碍截屏恒返回 null，OCR 判据全链失明。
 * 本类用 MediaProjection + VirtualDisplay + ImageReader 取帧，覆盖 API 26~29。
 *
 * 与主应用 `com.loyshowdown.app.overlay.ScreenCaptureManager` 的关系：
 * 能力同类但**实现独立且更薄**——只保留监控需要的「按需取一帧」，不做悬浮球联动/
 * 授权 UI/PNG 落盘。主应用那份与悬浮助手深度耦合（前台服务类型切换、授权弹窗回调），
 * 直接平移会拖进整条悬浮窗链路（隔离目标不允许）。
 *
 * 授权语义：MediaProjection 授权 Intent **一次性**（系统规定），进程重启后需重新向用户
 * 请求（[ProjectionConsentActivity] 负责弹系统授权框）。故监控应用启动时若检测到
 * 无会话，会提示用户点一次授权；授权后整个进程生命周期内有效。
 *
 * ✅ L1-013（设备 IO 收口本类）、L2-015（全程 try-catch，绝不闪退）
 */
class ProjectionCapture(private val context: Context) {

    companion object {
        private const val TAG = "LoySpectateProj"

        /** 当前进程内的单例会话（授权一次，全进程可用）。 */
        @Volatile
        private var shared: ProjectionCapture? = null

        /** 是否已有可用投影会话。 */
        fun isReady(): Boolean = shared?.isAuthorized == true

        /** 取单例（未初始化则创建）。 */
        fun get(context: Context): ProjectionCapture =
            shared ?: ProjectionCapture(context.applicationContext).also { shared = it }

        /** 用系统授权结果建立会话（由 [ProjectionConsentActivity] 调用）。 */
        fun startFromResult(context: Context, resultCode: Int, data: Intent?): Boolean {
            val inst = get(context)
            val ok = inst.startCapture(resultCode, data)
            Log.i(TAG, "startFromResult ok=$ok")
            return ok
        }

        fun shutdown() {
            shared?.release()
            shared = null
        }
    }

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null

    var screenWidth: Int = 0
        private set
    var screenHeight: Int = 0
        private set
    private var screenDensity: Int = 0

    val isAuthorized: Boolean get() = mediaProjection != null

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            Log.i(TAG, "MediaProjection.onStop：系统停止投影")
            mediaProjection = null
        }
    }

    /** 系统授权结果 → 建 VirtualDisplay。失败时清理半初始化资源并返回 false。 */
    fun startCapture(resultCode: Int, data: Intent?): Boolean {
        return try {
            if (data == null) return false
            if (mediaProjection != null) release()
            val mgr = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val projection = mgr.getMediaProjection(resultCode, data) ?: return false
            mediaProjection = projection
            projection.registerCallback(projectionCallback, null)
            initReader()
            val surface = imageReader?.surface ?: return false
            virtualDisplay = projection.createVirtualDisplay(
                "LoySpectateCapture",
                screenWidth, screenHeight, screenDensity,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                surface, null, null,
            )
            virtualDisplay != null
        } catch (t: Throwable) {
            Log.w(TAG, "startCapture 异常: ${t.javaClass.simpleName}: ${t.message}")
            release()
            false
        }
    }

    private fun initReader() {
        val (w, h) = realDisplaySize()
        screenWidth = w
        screenHeight = h
        screenDensity = context.resources.displayMetrics.densityDpi
        imageReader?.close()
        // RGBA_8888：部分机型 VirtualDisplay 实际输出 RGBA，配 YUV 会抛 UnsupportedOperationException
        imageReader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
    }

    /** 真实屏幕尺寸（跟随方向；API 26-29 用 getRealMetrics 含系统栏，与投影范围一致）。 */
    private fun realDisplaySize(): Pair<Int, Int> {
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val b = wm.currentWindowMetrics.bounds
            b.width() to b.height()
        } else {
            @Suppress("DEPRECATION")
            val m = android.util.DisplayMetrics()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(m)
            m.widthPixels to m.heightPixels
        }
    }

    /** 旋转/尺寸变化时重建 reader + 重绑 VirtualDisplay（横屏游戏切竖屏再切回会触发）。 */
    private fun refreshIfResized() {
        val vd = virtualDisplay ?: return
        val (w, h) = realDisplaySize()
        if (w == screenWidth && h == screenHeight) return
        runCatching {
            screenWidth = w
            screenHeight = h
            imageReader?.close()
            imageReader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
            imageReader?.surface?.let { vd.setSurface(it) }
            vd.resize(w, h, screenDensity)
            Log.i(TAG, "屏幕尺寸变化 → ${w}x$h，已重建")
        }.onFailure { Log.w(TAG, "resize 失败: ${it.javaClass.simpleName}") }
    }

    /**
     * 同步取一帧（最多等 ~0.9s）。
     *
     * 实际实现效果：`acquireLatestImage` 在会话刚建立时可能暂无可取帧，故重试 3 次
     * （300ms 间隔）；仍失败返回 null，调用方按「本拍识别失败」处理（不抛异常）。
     * 调用方须在后台线程调用（本方法会阻塞）。
     */
    fun captureFrame(): Bitmap? {
        if (!isAuthorized) return null
        refreshIfResized()
        repeat(3) { attempt ->
            val image = runCatching { imageReader?.acquireLatestImage() }.getOrNull()
            if (image != null) {
                return try {
                    imageToBitmap(image)
                } catch (t: Throwable) {
                    Log.w(TAG, "imageToBitmap 异常: ${t.javaClass.simpleName}")
                    null
                } finally {
                    image.close()
                }
            }
            // 无帧时重绑 surface（部分机型 resize 后停帧）
            runCatching { imageReader?.surface?.let { virtualDisplay?.setSurface(it) } }
            Thread.sleep(300L + attempt * 100L)
        }
        Log.w(TAG, "captureFrame：连续 3 次取帧失败")
        return null
    }

    /** Image → Bitmap（API 29+ 走 HardwareBuffer 快路径；低版本按 RGBA plane 直读）。 */
    private fun imageToBitmap(image: Image): Bitmap {
        val plane = image.planes[0]
        val buffer = plane.buffer
        val pixelStride = plane.pixelStride
        val rowStride = plane.rowStride
        val rowPadding = rowStride - pixelStride * image.width
        val widthWithPadding = image.width + rowPadding / pixelStride
        val bmp = Bitmap.createBitmap(widthWithPadding, image.height, Bitmap.Config.ARGB_8888)
        bmp.copyPixelsFromBuffer(buffer)
        if (widthWithPadding == image.width) return bmp
        // 去掉行尾 padding（否则画面右侧有斜切条纹）
        val cropped = Bitmap.createBitmap(bmp, 0, 0, image.width, image.height)
        bmp.recycle()
        return cropped
    }

    fun release() {
        runCatching { virtualDisplay?.release() }
        virtualDisplay = null
        runCatching { imageReader?.close() }
        imageReader = null
        runCatching { mediaProjection?.stop() }
        mediaProjection = null
    }
}
