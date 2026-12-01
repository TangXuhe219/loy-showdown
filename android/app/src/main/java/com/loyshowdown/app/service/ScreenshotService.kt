package com.loyshowdown.app.service

import android.app.Service
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import com.loyshowdown.feature.battleui.contract.ScreenshotServiceContract
import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * 屏幕截图 Service
 *
 * 使用 MediaProjection API 截取当前屏幕内容。
 * 需要用户通过 Activity 授权（startActivityForResult）。
 *
 * 调用流程：
 * 1. Activity 启动屏幕捕获 Intent → 用户授权
 * 2. Activity 将 resultCode + data 传给本 Service
 * 3. [startProjection] 创建 MediaProjection 实例
 * 4. [captureScreenshot] 创建 VirtualDisplay + ImageReader 截图
 * 5. 返回 Bitmap 供 RecognitionService 处理
 *
 * 权限要求：
 * - android.permission.SYSTEM_ALERT_WINDOW（悬浮窗）
 * - MediaProjection 运行时授权（用户确认）
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：非阻塞、资源安全释放）
 */
class ScreenshotService : Service(), ScreenshotServiceContract {

    private var mediaProjection: MediaProjection? = null
    private var projectionCallback: MediaProjection.Callback? = null
    private var callbackHandlerThread: HandlerThread? = null
    private var callbackHandler: Handler? = null

    override fun onCreate() {
        super.onCreate()
        callbackHandlerThread = HandlerThread("ScreenshotCallback").apply { start() }
        callbackHandler = Handler(callbackHandlerThread!!.looper)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    /**
     * 启动 MediaProjection。
     *
     * @param resultCode Activity 返回的 resultCode（通常为 Activity.RESULT_OK）
     * @param data Activity 返回的授权 Intent data
     */
    override fun startProjection(resultCode: Int, data: Intent) {
        // ADR-437：画面识别关闭 = 纯协议模式——不建投影会话（授权 Intent 一次性消耗，
        // 这里直接拒绝，避免拿了授权又马上释放）。
        if (!com.loyshowdown.app.overlay.VisionCapturePrefs.isEnabled(this)) {
            return
        }
        cleanupProjection()
        val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        projectionCallback = object : MediaProjection.Callback() {
            override fun onStop() {
                cleanupProjection()
            }
        }
        mediaProjection = manager.getMediaProjection(resultCode, data).apply {
            registerCallback(projectionCallback!!, callbackHandler)
        }
    }

    /**
     * 截取当前屏幕内容。
     *
     * 创建 VirtualDisplay + ImageReader，等待一帧后获取图像，
     * 转换为 Bitmap 返回。
     *
     * 必须在后台线程调用（非 Main thread）。
     *
     * @return 屏幕截图 Bitmap，失败时返回 null
     */
    override suspend fun captureScreenshot(): Bitmap? {
        // ADR-437：画面识别关闭 = 纯协议模式，本后端同口径拒绝出图（返回 null 由调用方降级）。
        if (!com.loyshowdown.app.overlay.VisionCapturePrefs.isEnabled(this)) return null
        val projection = mediaProjection
            ?: throw IllegalStateException("MediaProjection not initialized. Call startProjection() first.")

        val metrics = resources.displayMetrics
        val width = metrics.widthPixels
        val height = metrics.heightPixels
        val density = metrics.densityDpi

        val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        val latch = CountDownLatch(1)
        var image: Image? = null

        // 监听图像可用
        reader.setOnImageAvailableListener({ reader ->
            image = reader.acquireLatestImage()
            latch.countDown()
        }, callbackHandler)

        // 创建虚拟显示
        val virtualDisplay: VirtualDisplay = projection.createVirtualDisplay(
            "ScreenshotCapture",
            width,
            height,
            density,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            reader.surface,
            null,
            callbackHandler
        )

        // 等待图像（最多 2 秒）
        val received = latch.await(2, TimeUnit.SECONDS)

        val bitmap = if (received && image != null) {
            imageToBitmap(image!!, width, height)
        } else {
            null
        }

        // 清理
        image?.close()
        virtualDisplay.release()
        reader.close()

        return bitmap
    }

    /**
     * 将 [Image]（RGBA_8888 格式）转换为 [Bitmap]。
     */
    private fun imageToBitmap(image: Image, width: Int, height: Int): Bitmap {
        val planes = image.planes
        val buffer: ByteBuffer = planes[0].buffer
        val pixelStride = planes[0].pixelStride
        val rowStride = planes[0].rowStride
        val rowPadding = rowStride - pixelStride * width

        val bitmap = Bitmap.createBitmap(
            width + rowPadding / pixelStride,
            height,
            Bitmap.Config.ARGB_8888
        )
        bitmap.copyPixelsFromBuffer(buffer)

        // 裁剪掉 padding 部分
        return if (rowPadding == 0) {
            bitmap
        } else {
            Bitmap.createBitmap(bitmap, 0, 0, width, height)
        }
    }

    /**
     * 清理 MediaProjection 及相关资源。
     */
    private fun cleanupProjection() {
        projectionCallback?.let { cb ->
            mediaProjection?.unregisterCallback(cb)
        }
        projectionCallback = null
        mediaProjection?.stop()
        mediaProjection = null
    }

    override fun onDestroy() {
        cleanupProjection()
        callbackHandlerThread?.quitSafely()
        super.onDestroy()
    }
}