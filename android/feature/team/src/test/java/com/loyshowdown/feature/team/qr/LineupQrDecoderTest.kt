package com.loyshowdown.feature.team.qr

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * LineupQrDecoder JVM 单测：用 ZXing 合成 QR 像素复现线上三类失败分支。
 *
 * 覆盖（对应 2026-10-30「上传带二维码阵容图识别失败」修复）：
 * 1. 正常码：旧实现（Hybrid 单次）即可命中 —— 回归基线
 * 2. 小码：QR 模块 < 2px 时旧实现失败，2× 放大策略命中
 * 3. 反色码：旧实现失败，反色策略命中
 * 4. 提取候选：shareData / code 参数、原文优先、+→空格语义
 */
class LineupQrDecoderTest {

    /** 合成 canvas：白底 + 居中 QR + 顶部色条（模拟分享截图布局）。 */
    private fun qrPixels(content: String, qrSize: Int, canvas: Int, invertAll: Boolean = false): Triple<IntArray, Int, Int> {
        val hints = mapOf(
            EncodeHintType.MARGIN to 1,
            EncodeHintType.CHARACTER_SET to "UTF-8",
        )
        val matrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, qrSize, qrSize, hints)
        val px = IntArray(canvas * canvas) { 0xFFFFFFFF.toInt() }
        // 顶部色条（非 QR 区域，验证解码不受干扰）
        for (x in 0 until canvas) {
            for (y in 0 until canvas / 10) {
                px[y * canvas + x] = 0xFF486EC8.toInt()
            }
        }
        val off = (canvas - qrSize) / 2
        for (y in 0 until qrSize) {
            for (x in 0 until qrSize) {
                if (matrix[x, y]) px[(y + off) * canvas + (x + off)] = 0xFF000000.toInt()
            }
        }
        if (invertAll) {
            for (i in px.indices) {
                px[i] = (px[i] and 0xFF000000.toInt()) or (px[i].inv() and 0x00FFFFFF)
            }
        }
        return Triple(px, canvas, canvas)
    }

    /** 官方风分享 URL（与 LineupShareScreen.shareQrContent 同式）。 */
    private fun shareUrl(code: String) =
        "https://rocom.qq.com/act/a20250703array/index.html?shareData=$code&name=%E4%B8%BB%E5%8A%9B%E9%98%9F"

    // ── 1. 正常码（回归基线）──

    @Test
    fun normalQr_hitsOnBaseStrategy() {
        val (px, w, h) = qrPixels(shareUrl("v2~" + "Ab3Xy9_-" .repeat(20)), qrSize = 300, canvas = 900)
        val single = LineupQrDecoder.decodeOnce(px, w, h, globalHist = false, invert = false)
        assertNotNull("旧实现（Hybrid 单次）也应命中，基线回归保护", single)
        val full = LineupQrDecoder.decodeQrText(px, w, h)
        assertNotNull(full)
    }

    // ── 2. 小码（真实机制：整图 box 降采样后，单次 Hybrid 局部阈值失稳带）──

    @Test
    fun tinyQr_baseFails_fullChainHits() {
        // 先渲 ~7.4px/模块的正常码，再整图 box 降采样 ×2（模拟相册/截图插值缩放）。
        // 实测（悬崖矩阵探针，2026-10-30）：box×2 后 3.69px/模块，单次 Hybrid 失败（局部阈值
        // 失稳），2× 放大命中——正是「旧实现读不出、多策略链能读出」的线上缺陷带。
        // 注：≤1.85px/模块（box≥×4）属采样信息已丢失区，in-core 放大救不回，
        // 救法是屏幕层高分辨率重载（LineupScanScreen loadImageFromUri cap 3200）。
        val (big, bw, bh) = qrPixels(shareUrl("v2~" + "Ab3Xy9_-" .repeat(3)), qrSize = 288, canvas = 720)
        val (px, w, h) = downsampleBox(big, bw, bh, 2)
        val base = LineupQrDecoder.decodeOnce(px, w, h, globalHist = false, invert = false)
        assertNull("旧实现（单次 Hybrid）应失败（复现线上缺陷）", base)
        val full = LineupQrDecoder.decodeQrText(px, w, h)
        assertNotNull("全策略链（含 2× 放大）应命中", full)
    }

    /** N× box 平均降采样（与相册/截图缩放同机制的模拟；返回 w/N × h/N）。 */
    private fun downsampleBox(px: IntArray, w: Int, h: Int, n: Int): Triple<IntArray, Int, Int> {
        val ow = w / n
        val oh = h / n
        val out = IntArray(ow * oh)
        for (y in 0 until oh) {
            for (x in 0 until ow) {
                var r = 0
                var g = 0
                var b = 0
                var count = 0
                for (dy in 0 until n) {
                    for (dx in 0 until n) {
                        val c = px[(y * n + dy) * w + (x * n + dx)]
                        r += (c shr 16) and 0xFF
                        g += (c shr 8) and 0xFF
                        b += c and 0xFF
                        count++
                    }
                }
                out[y * ow + x] = 0xFF000000.toInt() or ((r / count) shl 16) or ((g / count) shl 8) or (b / count)
            }
        }
        return Triple(out, ow, oh)
    }

    // ── 3. 反色码 ──

    @Test
    fun invertedQr_baseFails_fullChainHits() {
        val (px, w, h) = qrPixels(shareUrl("v2~" + "Ab3Xy9_-" .repeat(20)), qrSize = 300, canvas = 900, invertAll = true)
        val base = LineupQrDecoder.decodeOnce(px, w, h, globalHist = false, invert = false)
        assertNull("反色码旧实现应失败（复现线上缺陷）", base)
        val full = LineupQrDecoder.decodeQrText(px, w, h)
        assertNotNull("反色策略应命中", full)
    }

    // ── 4. 提取候选 ──

    @Test
    fun extract_urlShareData_param() {
        val raw = shareUrl("v2~abc-DEF_123xyz456")
        val candidates = LineupQrDecoder.extractShareDataCandidates(raw)
        assertEquals("原文应是第一候选", raw, candidates[0])
        assertTrue("shareData 参数应被提取", candidates.contains("v2~abc-DEF_123xyz456"))
    }

    @Test
    fun extract_codeParam_alsoAccepted() {
        val raw = "https://example.com/lineup?code=ABC-DEF_123"
        val candidates = LineupQrDecoder.extractShareDataCandidates(raw)
        assertTrue("code 参数应对齐 Web 被提取", candidates.contains("ABC-DEF_123"))
    }

    @Test
    fun extract_rawTildeCode() {
        val code = "v2~" + "x".repeat(80)
        val candidates = LineupQrDecoder.extractShareDataCandidates(code)
        assertEquals(listOf(code), candidates)
    }

    @Test
    fun extract_plusDecodesAsSpace() {
        val raw = "https://e.com/?code=a+b"
        val candidates = LineupQrDecoder.extractShareDataCandidates(raw)
        assertTrue("'+' 应按 android Uri.getQueryParameter 语义解为空格", candidates.contains("a b"))
    }

    @Test
    fun upscaleNearest_dimensionsAndPixels() {
        val px = intArrayOf(0xFF112233.toInt(), 0xFF445566.toInt(), 0xFF778899.toInt(), 0xFFAABBCC.toInt()) // 2×2
        val out = LineupQrDecoder.upscaleNearest(px, 2, 2, 2)
        assertEquals(16, out.size)
        assertEquals(0xFF112233.toInt(), out[0])
        assertEquals(0xFF112233.toInt(), out[1])
        assertEquals(0xFF112233.toInt(), out[4])
        assertEquals(0xFFAABBCC.toInt(), out[15])
    }
}
