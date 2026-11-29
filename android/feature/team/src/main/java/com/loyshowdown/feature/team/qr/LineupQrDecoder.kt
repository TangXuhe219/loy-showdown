package com.loyshowdown.feature.team.qr

import com.google.zxing.BarcodeFormat
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.NotFoundException
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.BinaryBitmap
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer

import java.net.URLDecoder
import java.util.regex.Pattern

/**
 * 阵容二维码解码核心（纯函数，无 Android 依赖，可 JVM 单测）。
 *
 * 实际实现效果（2026-10-30 修复「上传带二维码阵容图识别失败」）：
 * - 解码策略链：原图（HybridBinarizer → GlobalHistogramBinarizer → 反色 Hybrid → 反色 GlobalHist）→
 *   2×、3× 最近邻放大后各重复前四步（放大档按放大后像素预算准入，首个命中即返回）。
 *   旧实现仅 Hybrid 单次（对反色码/小码结构性失败，见对照 Web jsQR attemptBoth + 1.5x 重试）。
 * - 提取候选列表 extractShareDataCandidates：原文优先（Web extractLineupCode 同语义）、
 *   URL 参数 shareData/code/lineup/data 四键、正则兜底、纯码启发式（含 ~ 且长>50）。
 *   旧实现只认 shareData 参数 + ~ 启发式，QR 解出但内容不匹配时静默掉进 OCR 回退。
 */
object LineupQrDecoder {

    /** URL 参数名候选（对齐 Web LineupScanPage.tsx QR_PARAM_KEYS）。 */
    private val PARAM_KEYS = listOf("shareData", "code", "lineup", "data")

    /** 放大档准入预算（放大后总像素上限；16MP×4B≈64MB 瞬时峰值上限）。 */
    private const val UPSCALE_PIXEL_BUDGET = 16_000_000L

    /**
     * 多策略 QR 文本解码。
     * @param pixels ARGB 像素（Bitmap.getPixels / 测试合成），只读
     * @return 首个命中策略的原始文本；全部未命中返回 null
     */
    fun decodeQrText(pixels: IntArray, width: Int, height: Int): String? {
        if (width <= 0 || height <= 0 || pixels.size < width * height) return null

        // 放大档位按「放大后总像素 ≤ 预算」准入（防大图放大内存爆炸：1600×1200 base 只放行 2×，
        // 小图如 100×100 放行 2×~4×）。小码在 ~2px/模块处是 ZXing 悬崖，需 3×~4× 才稳。
        val scales = mutableListOf(1)
        if (width.toLong() * height * 4 <= UPSCALE_PIXEL_BUDGET) scales.add(2)
        if (width.toLong() * height * 9 <= UPSCALE_PIXEL_BUDGET) scales.add(3)
        if (width.toLong() * height * 16 <= UPSCALE_PIXEL_BUDGET) scales.add(4)
        for (scale in scales) {
            val (px, w, h) = if (scale == 1) {
                Triple(pixels, width, height)
            } else {
                Triple(upscaleNearest(pixels, width, height, scale), width * scale, height * scale)
            }
            for (invert in listOf(false, true)) {
                for (globalHist in listOf(false, true)) {
                    val text = decodeOnce(px, w, h, globalHist, invert) ?: continue
                    return text
                }
            }
        }
        return null
    }

    /** 单次解码：RGBLuminanceSource → 指定二值器 → MultiFormatReader(QR_CODE, TRY_HARDER)。（internal 供单测断言单策略行为） */
    internal fun decodeOnce(
        pixels: IntArray,
        width: Int,
        height: Int,
        globalHist: Boolean,
        invert: Boolean,
    ): String? {
        return try {
            val px = if (invert) {
                IntArray(pixels.size) { i -> (pixels[i] and 0xFF000000.toInt()) or (pixels[i].inv() and 0x00FFFFFF) }
            } else {
                pixels
            }
            val source = RGBLuminanceSource(width, height, px)
            val binary = BinaryBitmap(if (globalHist) GlobalHistogramBinarizer(source) else HybridBinarizer(source))
            val hints = mapOf<DecodeHintType, Any>(
                DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                DecodeHintType.TRY_HARDER to true,
            )
            val reader = MultiFormatReader()
            reader.setHints(hints)
            try {
                reader.decode(binary).text
            } catch (_: NotFoundException) {
                null
            } finally {
                reader.reset()
            }
        } catch (_: Exception) {
            null
        }
    }

    /** N× 最近邻放大（每像素 → N×N 同值块，保边锐利利于二值化；纯数组实现）。 */
    fun upscaleNearest(pixels: IntArray, width: Int, height: Int, scale: Int): IntArray {
        require(scale >= 2)
        val w2 = width * scale
        val out = IntArray(width * height * scale * scale)
        for (y in 0 until height) {
            val srcRow = y * width
            for (x in 0 until width) {
                val p = pixels[srcRow + x]
                val dstBase = y * scale * w2 + x * scale
                for (dy in 0 until scale) {
                    val dstRow = dstBase + dy * w2
                    for (dx in 0 until scale) {
                        out[dstRow + dx] = p
                    }
                }
            }
        }
        return out
    }

    /**
     * 从 QR 解码文本提取阵容码候选（按优先级，去重保序）。
     *
     * 调用方逐个用 decodeLineupCode 验证（= Web extractLineupCode 的「逐候选验证」语义）：
     * 本函数不做有效性判断，只负责「从文本里找出所有可能是阵容码的串」。
     */
    fun extractShareDataCandidates(raw: String): List<String> {
        val out = LinkedHashMap<String, String>()
        val text = raw.trim()
        if (text.isNotEmpty()) out[text] = text // ① 原文优先（Web raw-first 同语义）

        // ② URL 参数（android Uri.getQueryParameter 语义：'+' 解为空格）
        for (key in PARAM_KEYS) {
            queryParam(text, key)?.takeIf { it.isNotEmpty() }?.let { out[it] = it }
        }

        // ③ 正则兜底（Web 同式：shareData|code 取值不查 ?& 前缀）
        val m = Pattern.compile("(?:shareData|code)=([A-Za-z0-9+/=_-]+)").matcher(text)
        if (m.find()) {
            val v = try {
                URLDecoder.decode(m.group(1), "UTF-8")
            } catch (_: Exception) {
                m.group(1)
            }
            out[v] = v
        }

        // ④ 纯码启发式（Android 旧版遗留：无 :// 、含 ~、长>50；raw-first 下冗余但保留兼容）
        if (!text.contains("://") && text.contains("~") && text.length > 50) {
            out[text] = text
        }
        return out.keys.toList()
    }

    /** URL query 参数提取（手工解析，语义对齐 android.net.Uri.getQueryParameter：+→空格、%解码）。 */
    private fun queryParam(value: String, key: String): String? {
        val q = value.indexOf('?')
        if (q < 0) return null
        var query = value.substring(q + 1)
        val hash = query.indexOf('#')
        if (hash >= 0) query = query.substring(0, hash)
        for (pair in query.split('&')) {
            val eq = pair.indexOf('=')
            val k = if (eq >= 0) pair.substring(0, eq) else pair
            if (k == key) {
                val v = if (eq >= 0) pair.substring(eq + 1) else ""
                return try {
                    URLDecoder.decode(v, "UTF-8")
                } catch (_: Exception) {
                    v
                }
            }
        }
        return null
    }
}
