package com.loyshowdown.feature.account.util

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.io.ByteArrayOutputStream

/**
 * 图片等比缩放 + JPEG 压缩（account 域共用工具）。
 *
 * 提取动机（L2-011 禁止复制粘贴）：反馈截图（[com.loyshowdown.feature.account.viewmodel.FeedbackViewModel]，
 * 1920px/85）与头像上送（[com.loyshowdown.feature.account.viewmodel.AccountViewModel]，256px/85）
 * 是同一算法，原为两处各写一份。
 *
 * 说明：本工具为**客户端职责**内的编码处理（ADR-049 AD-6：头像裁剪 / 压缩 / 多尺寸派生属客户端，
 * 服务端不解析图片内容），不是游戏规则数值，不涉及 L1-018。
 */
object ImageCompressor {

    /** JPEG 压缩默认质量（对齐 Flutter imageQuality 85）。 */
    const val DEFAULT_QUALITY = 85

    /** 无法解码（非图片 / 损坏 / 尺寸非法）时返回 null，由调用方决定降级口径。 */
    fun compressToJpeg(
        bytes: ByteArray,
        maxDim: Int,
        quality: Int = DEFAULT_QUALITY,
        /**
         * true（默认）= 原图长边已 ≤ [maxDim] 时**原样返回**：反馈截图保留原始编码，避免无谓重编码掉画质；
         * false = 无论尺寸都重编码为 JPEG：头像 data URL 需单一 MIME（见 ADR-049 AD-2 客户端口径）。
         */
        skipIfSmall: Boolean = true,
    ): ByteArray? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val width = bounds.outWidth
        val height = bounds.outHeight
        if (width <= 0 || height <= 0) return null
        if (skipIfSmall && width <= maxDim && height <= maxDim) return bytes
        // 2 的幂采样缩小到接近 maxDim，再精确缩放。
        var sample = 1
        while (width / sample > maxDim || height / sample > maxDim) sample *= 2
        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sample }
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts) ?: return null
        val tw = if (bitmap.width > bitmap.height) maxDim else (bitmap.width * maxDim / bitmap.height).coerceAtLeast(1)
        val th = if (bitmap.height >= bitmap.width) maxDim else (bitmap.height * maxDim / bitmap.width).coerceAtLeast(1)
        val scaled = if (bitmap.width != tw || bitmap.height != th) {
            Bitmap.createScaledBitmap(bitmap, tw, th, true)
        } else {
            bitmap
        }
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)
        if (scaled != bitmap) scaled.recycle()
        bitmap.recycle()
        return out.toByteArray()
    }
}
