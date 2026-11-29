package com.loyshowdown.app.overlay

import android.graphics.Bitmap
import android.util.Log

/**
 * 自动记录场景哨兵（实时性 v2 §5 阶段 C′，2026-08-28）。
 *
 * 职责：以纯像素签名判定「画面是否发生值得识别的变化」，把 OCR / 12 槽精细识别
 * 从定时轮询热路径上摘除——对局内哨兵档 200ms/次（用户拍板），单次成本只有
 * 「降采样 + 分块亮度比对」（毫秒级），画面无变化则零识别成本。
 *
 * 算法（分块亮度差比例）：
 * - 降采样到 [GRID_W] × 按画面比例的网格高，每格取一个 ITU-R 601 亮度值；
 * - 与上一帧签名逐格比对，|Δluma| > [BLOCK_DELTA] 记为变化格；
 * - 变化格比例 ≥ [CHANGE_RATIO_THRESHOLD] 判定「画面有变化」→ 触发识别级。
 *
 * 阈值标定：首帧必判变化（无上一签名）；差比例逐帧打点 logcat，结合 recog_verify
 * 样本（阶段 F）实测动画窗口/横幅停留时长后收敛。
 *
 * 线程约束：[onFrame] 含全图降采样（IO 级），调用方应在后台线程执行；
 * 实例字段仅由单一哨兵线程访问（服务内单线程 executor 串行化），无锁。
 *
 * ✅ 符合 L1-003（纯逻辑无 UI）、L2-004（可单测）
 */
class AutoFrameSentinel {

    companion object {
        private const val TAG = "AutoFrameSentinel"

        /** 签名网格宽（格数）；高按画面宽高比取整（如 1200×2670 → 24×53）。 */
        const val GRID_W = 24

        /** 单格亮度差超过该值（0~255）记为变化格（吸收压缩/抖动噪声）。 */
        const val BLOCK_DELTA = 16

        /** 变化格比例阈值（占全部格数），≥ 判定画面有变化。 */
        const val CHANGE_RATIO_THRESHOLD = 0.02
    }

    /** 上一帧签名（null = 尚无基准，首帧必判变化）。 */
    private var lastSignature: IntArray? = null

    /**
     * 记录一帧并判定是否「有变化」。
     *
     * @return true = 画面有变化（触发识别级）；false = 无变化（跳过，零识别成本）
     */
    fun onFrame(bitmap: Bitmap): Boolean {
        val sig = signatureOf(bitmap)
        val last = lastSignature
        lastSignature = sig
        if (sig == null) return true // 位图异常：按有变化兜底，让识别级自行判断
        if (last == null || last.size != sig.size) return true
        var changed = 0
        for (i in sig.indices) {
            if (kotlin.math.abs(sig[i] - last[i]) > BLOCK_DELTA) changed++
        }
        val ratio = changed.toDouble() / sig.size
        Log.d(TAG, "帧签名差比例=$ratio（阈值=$CHANGE_RATIO_THRESHOLD 变化格=$changed/${sig.size}）")
        return ratio >= CHANGE_RATIO_THRESHOLD
    }

    /**
     * 提取签名：降采样到网格尺寸后逐格取亮度。
     * 返回 null 表示位图异常（宽高为 0 / 降采样失败），由调用方按「有变化」兜底。
     */
    private fun signatureOf(bitmap: Bitmap): IntArray? {
        if (bitmap.width <= 0 || bitmap.height <= 0) return null
        val gridH = (GRID_W.toLong() * bitmap.height / bitmap.width).toInt().coerceAtLeast(1)
        return runCatching {
            val small = Bitmap.createScaledBitmap(bitmap, GRID_W, gridH, true)
            val pixels = IntArray(GRID_W * gridH)
            small.getPixels(pixels, 0, GRID_W, 0, 0, GRID_W, gridH)
            if (small !== bitmap) small.recycle()
            IntArray(pixels.size) { i -> lumaOf(pixels[i]) }
        }.onFailure { Log.w(TAG, "签名提取失败: $it") }
            .getOrNull()
    }

    /** ITU-R 601 亮度。 */
    private fun lumaOf(c: Int): Int =
        (c shr 16 and 0xFF) * 299 / 1000 + (c shr 8 and 0xFF) * 587 / 1000 + (c and 0xFF) * 114 / 1000

    /** 复位签名基准（服务销毁 / 目标应用前台切换时调用，防跨界面误比对）。 */
    fun reset() {
        lastSignature = null
    }
}
