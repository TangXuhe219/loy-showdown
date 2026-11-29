package com.loyshowdown.app.service

import android.graphics.Bitmap
import android.graphics.Color

/**
 * 横幅空白门控（ADR-031 Phase 3 · 纯逻辑可单测）。
 *
 * 判据：裁剪子图的像素方差 + 边缘密度低于阈值 → 判空（跳过 OCR）。
 * 阈值外置到 model_meta.json，运行时由 [OfflineAnalyzer] 注入。
 *
 * ✅ 符合 L2-004（纯逻辑可脱离平台单测）、L1-007（参数外置）
 */
class BannerBlankGate(
    /** 像素方差阈值：低于此值判定为空白区域。 */
    private val varianceThreshold: Double = DEFAULT_VARIANCE_THRESHOLD,
    /** 边缘密度阈值：低于此值判定为空白区域。 */
    private val edgeDensityThreshold: Double = DEFAULT_EDGE_DENSITY_THRESHOLD,
) {
    companion object {
        /** 默认像素方差阈值（经验值，需 Phase 0 标定）。 */
        const val DEFAULT_VARIANCE_THRESHOLD = 100.0
        /** 默认边缘密度阈值（经验值，需 Phase 0 标定）。 */
        const val DEFAULT_EDGE_DENSITY_THRESHOLD = 0.01
    }

    /**
     * 判断裁剪子图是否为空白区域。
     *
     * @param bitmap 裁剪后的横幅区域子图
     * @return true 表示判定为空白，应跳过 OCR
     */
    fun isBlank(bitmap: Bitmap): Boolean {
        val width = bitmap.width
        val height = bitmap.height
        if (width <= 0 || height <= 0) return true

        // 计算像素方差（灰度）
        val pixels = IntArray(width * height)
        bitmap.getPixels(pixels, 0, width, 0, 0, width, height)

        var sum = 0.0
        var sumSq = 0.0
        for (pixel in pixels) {
            val gray = grayscale(pixel)
            sum += gray
            sumSq += gray * gray
        }
        val n = pixels.size.toDouble()
        val mean = sum / n
        val variance = (sumSq / n) - (mean * mean)

        // 方差足够高，说明有内容
        if (variance > varianceThreshold) return false

        // 方差低，再检查边缘密度（简单 Sobel）
        val edgeCount = countEdges(pixels, width, height)
        val edgeDensity = edgeCount / n

        return edgeDensity < edgeDensityThreshold
    }

    /** RGB → 灰度（ITU-R BT.601）。 */
    private fun grayscale(pixel: Int): Double {
        val r = Color.red(pixel)
        val g = Color.green(pixel)
        val b = Color.blue(pixel)
        return 0.299 * r + 0.587 * g + 0.114 * b
    }

    /**
     * 简单 Sobel 边缘检测，返回边缘像素数。
     * 仅做水平+垂直梯度，阈值固定（简化实现）。
     */
    private fun countEdges(pixels: IntArray, width: Int, height: Int): Int {
        val threshold = 30.0 // 梯度阈值
        var count = 0
        for (y in 1 until height - 1) {
            for (x in 1 until width - 1) {
                val idx = y * width + x
                val gx = grayscale(pixels[idx + 1]) - grayscale(pixels[idx - 1])
                val gy = grayscale(pixels[(y + 1) * width + x]) - grayscale(pixels[(y - 1) * width + x])
                val magnitude = Math.sqrt(gx * gx + gy * gy)
                if (magnitude > threshold) count++
            }
        }
        return count
    }
}
