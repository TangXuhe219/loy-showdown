package com.loyshowdown.app.overlay.hud

import android.graphics.Bitmap
import android.graphics.Matrix
import com.loyshowdown.app.overlay.AccessibilityCaptureService

/**
 * 技能页在场探测（**只用于撤下我们自己的 chips，不产出任何游戏数值**）。
 *
 * 判据（用户 2026-11-09 给的，我在真帧上量过）：
 * 底部按钮行的白像素占比 —— 技能页在场时被选中的那颗按钮是白的（>235 亮度 ≈14%），
 * 换人面板打开时 ≈0%。取 `replace_button` ROI（既有标定，无需新标定）。
 *
 * 边界（契约 §7.3）：
 * - **输出只有布尔**，不写任何字段、不填协议缺口 ⇒ 与 L1-020「视觉零权级、只作冲突检测」同向；
 * - **失败方向是"撤下"**：探测不到（无截图权限/帧为空）⇒ 返回 null，调用方按"不在技能页"处理，
 *   屏上表现为 chips 缺失（诚实缺席），不是错值上屏；
 * - 节流：默认 1.5s 一次，避免和识别链抢截图。
 */
class HudSkillPanelProbe {

    /** 最近一次判定：null = 尚未探测/探测失败。 */
    @Volatile
    var visible: Boolean? = null
        private set

    private var lastProbeAt = 0L

    /**
     * 触发一次探测（内部节流）。
     *
     * @param roiRatio 按钮 ROI 的**比例矩形**（l/t/w/h，0~1），由标定锚点直接给出；
     *   用比例而非像素，避免依赖截图尺寸（截图可能是物理方向/另一档分辨率）
     * @param onResult 判定更新后回调（调用方据此立刻重绘，不等下一拍）
     */
    fun maybeProbe(now: Long, roiRatio: FloatArray?, onResult: () -> Unit) {
        if (roiRatio == null) return
        if (now - lastProbeAt < INTERVAL_MS) return
        lastProbeAt = now
        runCatching {
            AccessibilityCaptureService.takeScreenshot { raw ->
                val bmp = raw ?: return@takeScreenshot
                val land = normalize(bmp)
                val ratio = whiteRatio(land, roiRatio)
                if (land !== bmp) bmp.recycle()
                visible = ratio >= WHITE_RATIO_MIN
                land.recycle()
                onResult()
            }
        }
    }

    /** 物理方向归一：竖屏帧顺时针 90°（与采集链路同口径）。 */
    private fun normalize(src: Bitmap): Bitmap =
        if (src.width < src.height) {
            Bitmap.createBitmap(src, 0, 0, src.width, src.height, Matrix().apply { postRotate(90f) }, true)
        } else {
            src
        }

    /** ROI 内亮度 >235 的像素占比。 */
    private fun whiteRatio(bmp: Bitmap, r: FloatArray): Float {
        val x0 = (r[0] * bmp.width).toInt().coerceIn(0, bmp.width - 1)
        val y0 = (r[1] * bmp.height).toInt().coerceIn(0, bmp.height - 1)
        val w = (r[2] * bmp.width).toInt().coerceAtLeast(1).coerceAtMost(bmp.width - x0)
        val h = (r[3] * bmp.height).toInt().coerceAtLeast(1).coerceAtMost(bmp.height - y0)
        val px = IntArray(w * h)
        bmp.getPixels(px, 0, w, x0, y0, w, h)
        var hit = 0
        for (p in px) {
            val lum = (((p shr 16) and 0xFF) * 299 + ((p shr 8) and 0xFF) * 587 + (p and 0xFF) * 114) / 1000
            if (lum > 235) hit++
        }
        return hit.toFloat() / px.size
    }

    private companion object {
        const val INTERVAL_MS = 1500L

        /** 阈值留足余量：实测技能页 14% / 换人页 0%。 */
        const val WHITE_RATIO_MIN = 0.03f
    }
}
