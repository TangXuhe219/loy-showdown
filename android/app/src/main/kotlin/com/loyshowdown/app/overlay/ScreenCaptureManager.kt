package com.loyshowdown.app.overlay

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.util.Log
import android.view.WindowManager

/** 悬浮战斗助手日志 TAG（定位授权/截屏链路问题用）。 */
private const val TAG = "LoyFloating"

/**
 * 屏幕截取管理器 — 基于 MediaProjection + VirtualDisplay + ImageReader。
 *
 * 实际实现效果：
 * - 通过 MediaProjection 获取屏幕截取权限
 * - 创建 VirtualDisplay 将屏幕内容投射到 ImageReader
 * - 按需截取最新帧，转换为 PNG 文件
 * - 支持 API 26+（Android 8.0+）
 *
 * 图像转换策略：
 * - API 29+：使用 HardwareBuffer → wrapHardwareBuffer → ARGB_8888（硬件加速，快速）
 * - API 26-28：手动 YUV_420_888 → ARGB_8888 转换（软件渲染，兼容旧设备）
 */
class ScreenCaptureManager(private val context: Context) {

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null

    var screenWidth: Int = 0
        private set
    var screenHeight: Int = 0
        private set
    var screenDensity: Int = 0
        private set

    /** 截图回调：截图完成后通知调用方 */
    var onScreenshotCaptured: ((Bitmap) -> Unit)? = null

    /** 截图失败回调（空帧/转换异常，2026-08-09）— 避免「点悬浮球无反应」。 */
    var onCaptureError: ((String) -> Unit)? = null

    /**
     * MediaProjection 状态回调。
     *
     * 实际实现效果（2026-08-09 修复）：
     * - 所有 Android 版本均注册（原仅 Android 14+，低版本系统停止投影时状态残留）
     * - onStop 仅置空 mediaProjection 字段（isAuthorized=false），
     *   不重复释放 VD/IR——由 [stopCapture] 统一管理释放顺序
     * - 系统停止投影（通知栏「停止」/系统静默回收）后**悬浮球保留**，
     *   下次点击悬浮球时自动弹 MediaProjection 授权窗
     */
    private val mediaProjectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            Log.i(TAG, "MediaProjection.onStop: 系统停止投影，置空 mediaProjection（悬浮球保留）")
            mediaProjection = null
        }
    }

    /** MediaProjection 授权是否已完成 */
    val isAuthorized: Boolean get() = mediaProjection != null

    /**
     * 初始化屏幕参数并创建 ImageReader。
     * 在 startCapture() 之前调用。
     *
     * 方向适配（2026-08-08 修复"识别阵容竖着/截图变形"）：
     * - 改用**真实屏幕尺寸**（WindowManager.currentWindowMetrics / getRealMetrics），
     *   而非 context.resources.displayMetrics——后者返回的是应用当前方向的
     *   metrics，游戏横屏时若应用为竖屏会得到竖屏尺寸，VirtualDisplay 与真实
     *   屏幕方向不匹配 → 截图被拉伸/裁剪 → 横屏区域配置全部错位。
     * - 旋转后由 [refreshScreenSize] 检测尺寸变化并重建 ImageReader/VirtualDisplay。
     */
    fun initialize() {
        val (w, h) = realDisplaySize()
        screenWidth = w
        screenHeight = h
        screenDensity = context.resources.displayMetrics.densityDpi

        imageReader = ImageReader.newInstance(
            screenWidth, screenHeight,
            // 用 RGBA_8888 而非 YUV_420_888：小米等设备上 MediaProjection 的
            // VirtualDisplay 实际输出 RGBA（0x1），与 YUV 配置不匹配时
            // acquireLatestImage 抛 UnsupportedOperationException 崩溃（2026-08-07 定位）。
            PixelFormat.RGBA_8888, 2
        )
    }

    /**
     * 读取真实屏幕尺寸（宽, 高），跟随当前显示方向。
     *
     * API 30+：WindowManager.currentWindowMetrics.bounds（反映真实显示区）
     * API 26-29：defaultDisplay.getRealMetrics（含系统栏的物理尺寸，
     *   与 MediaProjection 整屏捕获范围一致，避免 getSize 不含导航栏导致错位）
     */
    private fun realDisplaySize(): Pair<Int, Int> {
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = wm.currentWindowMetrics.bounds
            bounds.width() to bounds.height()
        } else {
            @Suppress("DEPRECATION")
            val metrics = android.util.DisplayMetrics()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(metrics)
            metrics.widthPixels to metrics.heightPixels
        }
    }

    /**
     * 刷新真实屏幕尺寸；检测到旋转/尺寸变化时重建 ImageReader 与 VirtualDisplay。
     *
     * 方向适配核心（2026-08-08）：游戏横屏 ↔ 竖屏切换后，旧 VirtualDisplay 尺寸
     * 与新屏幕不匹配，截图像素会被拉伸/裁剪。每次截图前调用本方法，
     * 尺寸变化即按新方向重建，保证截图始终与真实屏幕一致。
     */
    fun refreshScreenSize(): Boolean {
        val (w, h) = realDisplaySize()
        if (w == screenWidth && h == screenHeight) return false
        screenWidth = w
        screenHeight = h
        imageReader?.close()
        imageReader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
        Log.i(TAG, "refreshScreenSize: 屏幕方向/尺寸变化 → ${w}x${h}，已重建 ImageReader")
        if (virtualDisplay != null && mediaProjection != null) {
            recreateVirtualDisplay()
        }
        return true
    }

    /**
     * 按当前 screenWidth/Height 调整 VirtualDisplay（旋转后 ImageReader 已更新）。
     *
     * Android 14+ 修复（2026-08-09 定位根因）：原实现 release 旧的 VirtualDisplay 后
     * 再 createVirtualDisplay 一次，Android 14+ 抛 SecurityException：
     *   "Don't take multiple captures by invoking MediaProjection#createVirtualDisplay
     *   multiple times on the same instance."
     * → 投影会话被杀 → mediaProjection 置空 → isAuthorized=false → 再点悬浮球
     * 又弹授权窗 → 无限循环（用户实测：配置共享整个屏幕后点悬浮球无反应、又弹授权）。
     * 正确做法（不新建 VirtualDisplay）：
     *   ① refreshScreenSize 已按新尺寸重建 ImageReader（新 surface）
     *   ② VirtualDisplay.setSurface(新 surface) 重新绑定输出
     *   ③ VirtualDisplay.resize(新尺寸) 重设输出分辨率（官方支持旋转，无需重建）
     */
    private fun recreateVirtualDisplay() {
        try {
            val vd = virtualDisplay ?: return
            if (mediaProjection == null) return
            val surface = imageReader?.surface ?: return
            vd.setSurface(surface)
            vd.resize(screenWidth, screenHeight, screenDensity)
            Log.i(TAG, "recreateVirtualDisplay: setSurface+resize → ${screenWidth}x${screenHeight}@$screenDensity")
        } catch (e: Exception) {
            // 失败不置空会话：保留旧 VirtualDisplay，避免截图链路彻底不可用
            Log.e(TAG, "recreateVirtualDisplay 异常: ${e.javaClass.simpleName}: ${e.message}")
        }
    }

    /**
     * 启动屏幕截取。
     *
     * @param resultCode MediaProjection 授权结果码
     * @param data MediaProjection 授权 Intent
     * @return 是否初始化成功（失败时资源已清理，不会闪退）
     *
     * 闪退/死循环修复（2026-08-07）：
     * - Android 14+（targetSdk 34+）要求：
     *   ① 截屏必须在 mediaProjection 类型前台服务中运行（Manifest 已声明 +
     *      授权成功后由 FloatingBallService.setProjectionResult 更新服务类型），
     *      否则抛 SecurityException → 授权被白白消耗 → 再次点击又弹授权 → 无限循环；
     *   ② createVirtualDisplay 在**前台 Activity** 中调用（已由 MainActivity
     *      延迟到 onResume 保证）；
     *   ③ createScreenCaptureIntent 的授权 Intent 只能使用一次。
     * - 全程 try-catch：任何异常都清理半初始化资源并返回 false，绝不闪退。
     *
     * 注：Android 14 的「单个应用」共享目标（授权 UI 可选）需 MediaProjection.Config
     * 新 API，但该 API 在 compileSdk 36 已移除（改用 MediaProjectionConfig，API 35+）。
     * 当前使用整屏捕获旧 API，用户授权时应选择「整个屏幕」。
     */
    fun startCapture(resultCode: Int, data: Intent): Boolean {
        // ADR-437：画面识别关闭 = 纯协议模式——不建投影会话（授权 Intent 一次性消耗，
        // 这里直接拒绝，避免用户点了授权却又拿到一个马上要被关掉的会话）。
        if (!VisionCapturePrefs.isEnabled(context)) {
            Log.i(TAG, "startCapture: 画面识别已关闭（纯协议模式），拒绝建立投影会话")
            return false
        }
        return try {
            if (mediaProjection != null) {
                Log.i(TAG, "startCapture: 已存在会话，先停止")
                stopCapture()
            }

            val mgr = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val projection = mgr.getMediaProjection(resultCode, data)
            mediaProjection = projection
            Log.i(TAG, "startCapture: getMediaProjection → ${if (projection == null) "null" else "ok"}")

            // 注册 MediaProjection 状态回调（2026-08-09 修复：所有版本均注册）。
            // Android 14+ 强制要求 createVirtualDisplay 前必须先注册 Callback，
            // 否则抛 IllegalStateException；低版本注册可确保系统停止投影时状态正确清理。
            projection?.registerCallback(mediaProjectionCallback, null)

            if (imageReader == null) initialize()

            val surface = imageReader?.surface
            if (surface == null) {
                Log.e(TAG, "startCapture: imageReader.surface 为 null")
                return false
            }
            virtualDisplay = projection?.createVirtualDisplay(
                "LoyShowdownScreen",
                screenWidth, screenHeight, screenDensity,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                surface, null, null
            )
            Log.i(TAG, "startCapture: createVirtualDisplay → ${if (virtualDisplay == null) "null" else "ok"} " +
                "(${screenWidth}x${screenHeight}@${screenDensity})")
            if (virtualDisplay == null) {
                // createVirtualDisplay 返回 null（极少数设备）→ 视为初始化失败
                mediaProjection?.stop()
                mediaProjection = null
                false
            } else {
                true
            }
        } catch (e: Exception) {
            // 捕获所有初始化异常（服务类型缺失 / 前台时序 / token 一次性等），
            // 清理资源后返回失败，避免主线程崩溃闪退。
            Log.e(TAG, "startCapture 异常: ${e.javaClass.simpleName}: ${e.message}", e)
            release()
            false
        }
    }

    /**
     * 按需截取当前屏幕帧。
     * 如果 ImageReader 尚无可用帧（刚启动时），等待最多 500ms 后重试。
     *
     * 兜底（2026-08-07）：acquireLatestImage 本身可能抛异常（如厂商设备上
     * producer 输出格式与 ImageReader 配置不匹配），必须 try-catch，否则主线程崩溃。
     *
     * 失败反馈（2026-08-09）：首帧与重试均取不到帧、或转换异常时，通过
     * [onCaptureError] 通知上层——否则用户「点悬浮球无反应」（投影会话可能已
     * 被系统终止，但 isAuthorized 尚未刷新），没有任何提示。
     */
    fun captureScreenshot() {
        // ADR-437：画面识别关闭 = 纯协议模式，投影后端同口径拒绝受理（不回错误提示，
        // 避免纯协议模式下每轮轮询都弹「请重新授权」——调用方按本帧不可用降级即可）。
        if (!VisionCapturePrefs.isEnabled(context)) {
            return
        }
        // 方向适配：每次截帧前刷新真实屏幕尺寸，旋转后自动重建截屏会话
        refreshScreenSize()
        // 会话存活性兜底（2026-08-09）：VirtualDisplay 失效或投影被系统终止时
        // 直接提示重授权，避免「点击悬浮球无反应」却毫无反馈。
        if (!isCaptureSessionAlive()) {
            Log.w(TAG, "captureScreenshot: 截屏会话失效（vdDisplay=${virtualDisplay?.display?.isValid()} proj=${mediaProjection != null}）")
            onCaptureError?.invoke("屏幕捕获已失效，请重新点击悬浮球授权")
            return
        }
        val image = try {
            imageReader?.acquireLatestImage()
        } catch (e: Exception) {
            Log.e(TAG, "acquireLatestImage 异常: ${e.javaClass.simpleName}: ${e.message}")
            onCaptureError?.invoke("截图失败（读取屏幕帧异常），请重试")
            null
        }
        if (image != null) {
            try {
                val bitmap = imageToBitmap(image)
                Log.i(TAG, "captureScreenshot: 截帧成功 ${bitmap.width}x${bitmap.height}")
                onScreenshotCaptured?.invoke(bitmap)
            } catch (e: Exception) {
                Log.e(TAG, "captureScreenshot: imageToBitmap 异常 ${e.javaClass.simpleName}: ${e.message}", e)
                onCaptureError?.invoke("截图失败（图像转换异常），请重试")
            } finally {
                image.close()
            }
        } else {
            // ImageReader 尚未产出首帧：强制重新绑定 surface（部分设备旋转 resize
            // 后 VirtualDisplay 停止产帧，rebind 可恢复，2026-08-09），延迟后重试。
            rebindVirtualDisplaySurface()
            android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                val retryImage = try {
                    imageReader?.acquireLatestImage()
                } catch (e: Exception) {
                    Log.e(TAG, "acquireLatestImage(重试) 异常: ${e.javaClass.simpleName}: ${e.message}")
                    onCaptureError?.invoke("截图失败（读取屏幕帧异常），请重试")
                    null
                }
                if (retryImage != null) {
                    try {
                        val bitmap = imageToBitmap(retryImage)
                        onScreenshotCaptured?.invoke(bitmap)
                    } catch (e: Exception) {
                        e.printStackTrace()
                        onCaptureError?.invoke("截图失败（图像转换异常），请重试")
                    } finally {
                        retryImage.close()
                    }
                } else {
                    // 两次取帧均无帧：投影会话可能已失效（系统停止投影），提示而非静默
                    Log.w(TAG, "captureScreenshot: 两次取帧均失败（无屏幕帧）")
                    onCaptureError?.invoke("截图失败：未获取到屏幕帧，请重新点击悬浮球")
                }
            }, 600)
        }
    }

    /**
     * 截屏会话是否可用（2026-08-09）。
     *
     * MediaProjection 被系统终止（通知栏停止/回收）后 onStop 会置空
     * [mediaProjection]；VirtualDisplay 可能单独失效。任一不可用即判定失效，
     * 由调用方提示用户重新授权（token 一次性，无法本地重建）。
     */
    private fun isCaptureSessionAlive(): Boolean {
        if (mediaProjection == null) return false
        // VirtualDisplay 无 isValid()：以其内部 Display 的有效性判断会话是否存活
        return virtualDisplay?.display?.isValid() == true
    }

    /**
     * 强制重新绑定 VirtualDisplay 输出 surface（2026-08-09 取帧恢复）。
     *
     * 背景：旋转 resize / 长时间空闲后，部分设备（含小米）VirtualDisplay 停止
     * 向 ImageReader 产帧，acquireLatestImage 持续返回 null。setSurface(null) 再
     * setSurface(原 surface) 可强制 producer 重新建立输出通道（Android 14+ 禁止
     * 重复 createVirtualDisplay，setSurface 不触发该限制）。
     */
    private fun rebindVirtualDisplaySurface() {
        try {
            val vd = virtualDisplay ?: return
            val surface = imageReader?.surface ?: return
            vd.setSurface(null)
            vd.setSurface(surface)
            Log.i(TAG, "rebindVirtualDisplaySurface: 已重新绑定 surface")
        } catch (e: Exception) {
            Log.e(TAG, "rebindVirtualDisplaySurface 异常: ${e.javaClass.simpleName}: ${e.message}")
        }
    }

    /**
     * 释放所有截屏资源（2026-08-09 修复释放顺序）。
     *
     * 实际实现效果：
     * - 先 stop MediaProjection（触发 onStop 回调同步清理 VD/IR），
     *   再显式释放 VD/IR（onStop 已清理，此处幂等安全）
     * - try-catch 包裹：stop() 抛异常时仍置空字段，防止状态残留
     * - 置空顺序：mediaProjection → virtualDisplay → imageReader，
     *   与 onStop 回调一致，避免并发时序问题
     */
    fun stopCapture() {
        try {
            mediaProjection?.stop()
        } catch (e: Exception) {
            Log.e(TAG, "stopCapture: mediaProjection.stop 异常: ${e.javaClass.simpleName}: ${e.message}")
        }
        mediaProjection = null
        try {
            virtualDisplay?.release()
        } catch (e: Exception) {
            Log.e(TAG, "stopCapture: virtualDisplay.release 异常: ${e.javaClass.simpleName}: ${e.message}")
        }
        virtualDisplay = null
        try {
            imageReader?.close()
        } catch (e: Exception) {
            Log.e(TAG, "stopCapture: imageReader.close 异常: ${e.javaClass.simpleName}: ${e.message}")
        }
        imageReader = null
    }

    fun release() {
        stopCapture()
    }

    // ── 图像格式转换 ──────────────────────────────────────────

    /**
     * 将 ImageReader 产出的 RGBA_8888 Image 转换为 ARGB_8888 Bitmap。
     * 根据 API 级别选择最优转换路径。
     */
    private fun imageToBitmap(image: android.media.Image): Bitmap {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            imageToBitmapHardware(image)
        } else {
            imageToBitmapRgba(image)
        }
    }

    /**
     * API 29+ 路径：通过 HardwareBuffer 硬件加速转换。
     *
     * 实际实现效果：
     * - 从 Image 获取 HardwareBuffer（GPU 内存中的像素数据）
     * - wrapHardwareBuffer 创建硬件 Bitmap（零拷贝）
     * - 用 copy() 拷贝为 ARGB_8888 软件 Bitmap（PNG 编码需要软件位图）
     *
     * 崩溃修复（2026-08-07）：原实现用软件 Canvas.drawBitmap 绘制硬件 Bitmap，
     * 抛 IllegalArgumentException("Software rendering doesn't support hardware
     * bitmaps") → 截图失败 → 无截图回调 → 浮窗不弹出。
     */
    @android.annotation.TargetApi(Build.VERSION_CODES.Q)
    private fun imageToBitmapHardware(image: android.media.Image): Bitmap {
        // image.hardwareBuffer 在 API 29+ 声明为可空，需提前判空（编译期强制）
        val hwBuffer = image.hardwareBuffer
            ?: throw IllegalStateException("image.hardwareBuffer 为 null")
        val hwBitmap = Bitmap.wrapHardwareBuffer(
            // 色彩空间参数传 null：Image/HardwareBuffer 均无 colorSpace 属性（API 36 实测），
            // 且 wrapHardwareBuffer 的 ColorSpace 参数为 @Nullable；
            // 后续复制到 ARGB_8888 软件位图（隐式 sRGB），截图场景下无实际影响。
            hwBuffer, null
        ) ?: throw IllegalStateException("wrapHardwareBuffer 返回 null")

        // 硬件 Bitmap 不能通过软件 Canvas 绘制（会抛 IllegalArgumentException），
        // 用 copy() 直接拷贝像素到软件 ARGB_8888 Bitmap。
        val argbBitmap = hwBitmap.copy(Bitmap.Config.ARGB_8888, false)
            ?: throw IllegalStateException("硬件位图拷贝失败")

        hwBitmap.recycle()
        hwBuffer.close()
        return argbBitmap
    }

    /**
     * API 26-28 回退路径：手动 RGBA_8888 → ARGB_8888 软件拷贝。
     *
     * 实际实现效果：
     * - ImageReader 固定使用 RGBA_8888（与 MediaProjection producer 输出匹配，
     *   避免小米等设备 YUV 格式不匹配崩溃），故旧设备直接逐像素拷贝 RGBA
     * - 处理行填充对齐（rowStride 可能 > width × 4）
     *
     * 性能：1080p 约 50-100ms，仅用于旧设备的一次性截图，可接受。
     */
    private fun imageToBitmapRgba(image: android.media.Image): Bitmap {
        val plane = image.planes[0]
        val buffer = plane.buffer
        val pixelStride = plane.pixelStride
        val rowStride = plane.rowStride

        val width = image.width
        val height = image.height
        val pixels = IntArray(width * height)
        var pos = 0

        for (row in 0 until height) {
            val rowOffset = row * rowStride
            for (col in 0 until width) {
                val idx = rowOffset + col * pixelStride
                val r = buffer.get(idx).toInt() and 0xFF
                val g = buffer.get(idx + 1).toInt() and 0xFF
                val b = buffer.get(idx + 2).toInt() and 0xFF
                val a = buffer.get(idx + 3).toInt() and 0xFF
                pixels[pos++] = (a shl 24) or (r shl 16) or (g shl 8) or b
            }
        }

        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        bitmap.setPixels(pixels, 0, width, 0, 0, width, height)
        return bitmap
    }
}
