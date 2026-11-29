package com.loyshowdown.app.capture

import android.graphics.Bitmap
import android.util.Log
import com.loyshowdown.app.overlay.AccessibilityCaptureService
import com.loyshowdown.app.service.OcrService
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * ADR-225 AD-2（2026-10-29 · 欠账清单 B22）：**角标探测**（Android 侧）。
 *
 * 语义：游戏在所有界面底部固定显示**当前登录账号自己的 player id**（用户 2026-10-29 口径，
 * 全场景一致：野怪战 / 观战 / PVP 两图逐像素同位置已实证）。二义局（锚点不在名单两侧 =
 * 观战 ∨ 换号）读它一次即可定案：
 * - 角标 id ∈ 名单某一侧 ⇒ 换号参战（刷新锚点）；
 * - ∉ ⇒ 真观战；
 * - 读不出 ⇒ 维持 unknown（不猜，L1-019）。
 *
 * 分工（与 Windows 同构）：
 * - **ROI 单源** = `tools/badge_calibration/badge_roi.json`，经 FFI `protocolBadgeRoiJson` 取
 *   （不复制进 assets：两份真相源迟早漂移）；
 * - **判定单源** = Rust `protocol_wire::identity_verdict`（本文件只 OCR 出原文，不做任何身份判断）；
 * - 截图 = `AccessibilityCaptureService`（无障碍 takeScreenshot，返回已归一横屏的整屏位图）；
 * - OCR = `OcrService`（ML Kit 中文端侧模型；纯数字短串）。
 *
 * 触发纪律：**每局至多一次**，且仅在 `needsBadgeProbe=true` 时（调用方保证）。
 */

/** 角标 ROI（相对客户区的比例；来自标定 JSON）。 */
data class BadgeRoi(
    val left: Double,
    val top: Double,
    val width: Double,
    val height: Double,
    val padX: Double,
    val padY: Double,
) {
    /** 四边对称外扩（与 Rust `BadgeRoi::padded` 同语义：描边在数字两侧，都要留边）。 */
    fun padded(): BadgeRoi {
        val l = (left - padX).coerceAtLeast(0.0)
        val t = (top - padY).coerceAtLeast(0.0)
        val r = (left + width + padX).coerceAtMost(1.0)
        val b = (top + height + padY).coerceAtMost(1.0)
        return BadgeRoi(
            left = l,
            top = t,
            width = (r - l).coerceAtLeast(0.0),
            height = (b - t).coerceAtLeast(0.0),
            padX = padX,
            padY = padY,
        )
    }
}

object ProtocolBadgeProbe {
    private const val TAG = "LoyBadge"

    /** 解析 FFI `protocolBadgeRoiJson` 的返回（`{}` = 无标定 ⇒ null）。 */
    fun parseRoi(json: String): BadgeRoi? {
        if (json.isBlank() || json.trim() == "{}") return null
        return try {
            val o = JSONObject(json)
            val w = o.optDouble("width", 0.0)
            val h = o.optDouble("height", 0.0)
            if (w <= 0.0 || h <= 0.0) return null
            BadgeRoi(
                left = o.optDouble("left", 0.0),
                top = o.optDouble("top", 0.0),
                width = w,
                height = h,
                padX = o.optDouble("padX", 0.006),
                padY = o.optDouble("padY", 0.003),
            )
        } catch (e: Exception) {
            Log.w(TAG, "ROI JSON 解析失败：${e.message}")
            null
        }
    }

    /** 按比例裁剪（越界夹回；与 `BannerTimelineBuilder.cropRegion` 同口径）。 */
    private fun cropByRatio(src: Bitmap, roi: BadgeRoi): Bitmap? {
        val w = src.width
        val h = src.height
        val x = (roi.left * w).toInt().coerceIn(0, w - 1)
        val y = (roi.top * h).toInt().coerceIn(0, h - 1)
        val cw = (roi.width * w).toInt().coerceIn(1, w - x)
        val ch = (roi.height * h).toInt().coerceIn(1, h - y)
        return runCatching { Bitmap.createBitmap(src, x, y, cw, ch) }.getOrNull()
    }

    /**
     * 截屏（无障碍通道；异步回调转协程）。返回 null = 截图不可用（服务未开/系统拒绝）。
     *
     * 不做投影兜底：角标是**可选证据**，读不到就维持 unknown，不值得为它拉起
     * MediaProjection 授权弹窗打扰用户（与 Windows「探测失败 = unknown」同口径）。
     */
    private suspend fun captureScreen(): Bitmap? = suspendCancellableCoroutine { cont ->
        val accepted = AccessibilityCaptureService.takeScreenshot { bmp ->
            if (cont.isActive) cont.resume(bmp)
        }
        if (!accepted && cont.isActive) {
            Log.i(TAG, "无障碍截屏不可用（服务未开启或系统版本 < 11）")
            cont.resume(null)
        }
    }

    /**
     * 读取角标 OCR 原文（**唯一出口**；null = 读不出 ⇒ 调用方维持 unknown）。
     *
     * 全流程：截屏 → 按 ROI 裁剪 → ML Kit 识别 → trim。
     * 必须在协程中调用（内部切 IO 线程；OCR 不可在主线程）。
     */
    suspend fun readBadgeText(roi: BadgeRoi): String? = withContext(Dispatchers.IO) {
        val shot = captureScreen() ?: return@withContext null
        var crop: Bitmap? = null
        var ocr: OcrService? = null
        try {
            crop = cropByRatio(shot, roi.padded())
            if (crop == null) {
                Log.i(TAG, "ROI 裁剪失败（越界/零面积）——本局不裁决")
                return@withContext null
            }
            ocr = OcrService()
            val text = ocr.recognize(crop).text.trim()
            Log.i(TAG, "角标 OCR 原文=\"$text\"（截图 ${shot.width}x${shot.height}）")
            text.ifBlank { null }
        } catch (e: Exception) {
            Log.w(TAG, "角标 OCR 失败：${e.message}")
            null
        } finally {
            // crop 是整屏的子位图（独立分配），与 shot 各自回收；`crop === shot` 不会发生
            //（createBitmap 总是新建）。
            if (crop != null && crop !== shot) runCatching { crop.recycle() }
            runCatching { shot.recycle() }
            runCatching { ocr?.close() }
        }
    }
}
