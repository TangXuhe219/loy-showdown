package com.loyshowdown.app.service

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract

/**
 * ROI 子图裁剪（与 Rust `crop_roi` 逐像素一致，L1-016 单一实现）。
 *
 * 语义（ADR-034 D3）：
 * - 恒返回 `region.w × region.h` 子图（不收敛区域尺寸）；
 * - 越界像素（x/y 超出版面或 w/h 使区域超出版面）填充透明黑 `[0,0,0,0]`；
 * - 区域尺寸为 0 时返回 null（调用方跳过）。
 *
 * 供识别链（[RecognitionService]）与协议头像采集（[ProtocolAvatarTruthCapture]）共用，
 * 禁止各自复制裁剪几何（L2-011）。
 */
internal object RoiCropper {

    fun crop(bitmap: Bitmap, region: RegionConfigLoaderContract.RoiRegionDef): Bitmap? {
        val w = region.w
        val h = region.h
        if (w <= 0 || h <= 0) return null
        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        out.eraseColor(Color.TRANSPARENT)
        val left = maxOf(region.x, 0)
        val top = maxOf(region.y, 0)
        val right = minOf(region.x + w, bitmap.width)
        val bottom = minOf(region.y + h, bitmap.height)
        val drawW = right - left
        val drawH = bottom - top
        if (drawW > 0 && drawH > 0) {
            // 拷贝上界内与源图重叠部分（截图恒为 opaque，SRC_OVER 下与 Rust 逐像素一致）。
            val src = Bitmap.createBitmap(bitmap, left, top, drawW, drawH)
            Canvas(out).drawBitmap(
                src,
                (left - region.x).toFloat(),
                (top - region.y).toFloat(),
                null,
            )
        }
        return out
    }
}
