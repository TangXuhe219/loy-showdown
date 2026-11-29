package com.loyshowdown.app.service

import android.content.Context
import android.graphics.Bitmap
import android.util.Log
import com.loyshowdown.app.overlay.AccessibilityCaptureService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/**
 * 协议探针模式下的头像采集（ADR-188 P0 修复 · 与视觉首发面板解耦）。
 *
 * 背景（2026-10-26 实机）：探针运行期间 `MainActivity` 禁用视觉首发面板，旧实现只在
 * `RecognitionService.runRoiPipeline` 里落 crop ⇒ 协议模式整局没有任何 `avatar_truth`。
 *
 * 本对象只负责**局内**（场上双方 + 本人待出战/背包栏）：
 * - 首发 12 张仍走 `RecognitionService.recognizeLineupFromBitmap`（它内部复用既有
 *   `recordStarterAvatarTruth` 与 tier 门禁），避免两套 crop 语义；
 * - 局内没有 exact 标签（用户口径：场上/背包顺序不可靠），统一 `supplementary`，
 *   只在结算时挂到 `match.json` 的 `battle_crops`，不参与 exact 配对。
 *
 * 截图后端 = 无障碍（协议模式不要求 MediaProjection）；未开启无障碍时返回 false，
 * 探针本身仍可工作（仅无图）。
 */
internal object ProtocolAvatarTruthCapture {
    private const val TAG = "ProtocolAvatarTruth"

    fun isAvailable(): Boolean = AccessibilityCaptureService.isAvailable

    /** 整帧稳定签名的下采样宽度（与 Windows 端 assistantAvatarTruth 同口径：48x27）。 */
    private const val SIG_W = 48
    private const val SIG_H = 27

    /**
     * 整帧灰度签名（48x27）：首发就绪门控的稳定判据输入。
     * 协议 0x3bc 早于界面动画到达，直接截图会拍到转场帧——两拍签名平均差小才认为动画收敛。
     * 返回 null = 缩放失败（调用方视为不稳定）。
     */
    fun frameSignature(bitmap: Bitmap): FloatArray? {
        val scaled = runCatching {
            Bitmap.createScaledBitmap(bitmap, SIG_W, SIG_H, true)
        }.getOrNull() ?: return null
        try {
            val out = FloatArray(SIG_W * SIG_H)
            for (y in 0 until SIG_H) {
                for (x in 0 until SIG_W) {
                    val p = scaled.getPixel(x, y)
                    val r = (p shr 16) and 0xFF
                    val g = (p shr 8) and 0xFF
                    val b = p and 0xFF
                    out[y * SIG_W + x] = r * 0.299f + g * 0.587f + b * 0.114f
                }
            }
            return out
        } finally {
            if (scaled !== bitmap) scaled.recycle()
        }
    }

    /** 两签名平均绝对差（0..255）；长度不一致按最短比较（防御异常帧）。 */
    fun meanDiff(a: FloatArray, b: FloatArray): Float {
        val n = minOf(a.size, b.size)
        if (n == 0) return Float.MAX_VALUE
        var sum = 0f
        for (i in 0 until n) sum += kotlin.math.abs(a[i] - b[i])
        return sum / n
    }

    /** 取一帧整屏（AccessibilityCaptureService 已归一化为横屏）。超时/不可用返回 null。 */
    suspend fun takeScreenshot(timeoutMs: Long = 2_500L): Bitmap? = withContext(Dispatchers.Main) {
        if (!AccessibilityCaptureService.isAvailable) return@withContext null
        withTimeoutOrNull(timeoutMs) {
            suspendCancellableCoroutine { cont ->
                val accepted = AccessibilityCaptureService.takeScreenshot { bitmap ->
                    if (cont.isActive) cont.resume(bitmap)
                }
                if (!accepted && cont.isActive) cont.resume(null)
            }
        }
    }

    /**
     * 采一帧局内 crop（2 张场上 + 最多 5 张待出战/背包）。
     *
     * @param enabled 样本贡献 SERVER 目的地开关（由调用方从 SampleContributor 取，避免本对象依赖 DI）
     * @return 是否实际写入 pending_battle
     */
    suspend fun captureBattle(context: Context, enabled: Boolean): Boolean = withContext(Dispatchers.IO) {
        if (!enabled) return@withContext false
        if (!AccessibilityCaptureService.isAvailable) {
            Log.i(TAG, "无障碍截屏不可用，跳过局内头像采集（仅协议模式）")
            return@withContext false
        }
        val bitmap = takeScreenshot() ?: run {
            Log.w(TAG, "局内截图为空，跳过本帧")
            return@withContext false
        }
        val crops = mutableListOf<AvatarTruthStore.ObsCrop>()
        try {
            val loader = RegionConfigLoader(context.applicationContext)
            val regions = loader.avatarTruthRegions("battle_4skills", bitmap.width, bitmap.height)
            if (regions.isEmpty()) {
                Log.w(TAG, "局内标定区域为空（${bitmap.width}x${bitmap.height}）")
                return@withContext false
            }
            for (region in regions) {
                val crop = RoiCropper.crop(bitmap, region) ?: continue
                val bench = region.id.contains("jini_to_be_deployed")
                val side = if (region.id.contains("enemy", ignoreCase = true)) "enemy" else "my"
                val slot = if (bench) {
                    Regex("(\\d+)$").find(region.id)?.groupValues?.getOrNull(1)?.toIntOrNull() ?: 0
                } else {
                    0
                }
                crops += AvatarTruthStore.ObsCrop(
                    side = side,
                    regionId = region.id,
                    kind = if (bench) "bench" else "onfield",
                    slot = slot,
                    bitmap = crop,
                )
            }
            if (crops.isEmpty()) {
                Log.w(TAG, "局内 crop 全空，跳过")
                return@withContext false
            }
            val saved = AvatarTruthStore.saveBattleBatch(
                filesDir = context.filesDir,
                scene = "battle_4skills",
                resolution = "${bitmap.width}x${bitmap.height}",
                crops = crops,
            )
            if (saved != null) {
                Log.i(TAG, "局内头像已采: ${saved.name} crops=${crops.size}")
            }
            saved != null
        } catch (e: Exception) {
            Log.w(TAG, "局内头像采集失败: ${e.message}")
            false
        } finally {
            crops.forEach { runCatching { it.bitmap.recycle() } }
            bitmap.recycle()
        }
    }
}
