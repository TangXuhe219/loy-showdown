package com.loyshowdown.app

import android.content.Context
import android.content.res.AssetManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Rect
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.loyshowdown.app.service.OcrService
import com.loyshowdown.app.service.RegionConfigLoader
import com.loyshowdown.feature.battleui.contract.RegionConfigLoaderContract.CalibRegion
import java.io.File
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Test
import org.junit.runner.RunWith

/**
 * 子项 A：OCR 时延基线 harness（零真值，ADR-034 §八 V0）。
 *
 * 目的：在真机上批量回放 recog_verify 样本截图，测 ML Kit 中文 OCR 在
 * 「整屏 whole」 vs 「按标定文本 ROI 裁剪 roi」两种负载下的单次耗时，
 * 并记录跨语言拷贝量衡量（Bitmap.byteCount，ARGB_8888 = 4B/px），
 * 产出行级 JSONL，供 Python 汇总 P50/P90 / 降幅 / 空文本率。
 *
 * 输入（打包进 androidTest assets，引导脚本负责拷贝子集）：
 *   assets/bench_samples/{sample}/shot.png
 *   assets/bench_samples/{sample}/regions_used.json   （取 scene 做场景过滤）
 * 输出：
 *   app private files/recog_verify_bench/out/bench.jsonl
 *   （由 run_ocr_latency_bench.ps1 用 `adb shell run-as ... cat` 取回）
 *
 * 说明：
 * - ROI 裁剪用轴对齐矩形（忽略标定 rotation，时延量级不受影响；外接矩形逻辑见
 *   RegionConfigLoader.toCalibRect）。
 * - 「无效触发率」零真值下无法直接测，此处以「OCR 空文本率 is_blank」作为近似参考。
 * - 本测试不依赖任何人工真值（truth.json），可立即运行。
 *
 * ✅ 符合 L2-004（可脱离平台单测的纯测量）/ L2-017（ML Kit 非阻塞异步调用）
 */
@RunWith(AndroidJUnit4::class)
class OcrLatencyBenchTest {

    /** app（被测）上下文：ML Kit OCR + 标定加载器使用。 */
    private val appContext: Context
        get() = InstrumentationRegistry.getInstrumentation().targetContext

    /** test APK 上下文：读取打包进 androidTest assets 的样本。 */
    private val testContext: Context
        get() = InstrumentationRegistry.getInstrumentation().context

    private val outFile: File
        get() = File(
            File(appContext.filesDir, "recog_verify_bench/out").apply { mkdirs() },
            "bench.jsonl",
        )

    /** 单样本最多回放的文本 ROI 数（控制总时长；0 = 不限）。 */
    private val maxRoiPerSample: Int get() = if (mayLimitRoi()) 16 else 0

    /** 跑全量开关：true=不限制（默认），false=限 ROI（首次冒烟可改）。 */
    private fun mayLimitRoi(): Boolean = false

    @Test
    fun runLatencyBench() {
        val am = testContext.assets
        val sampleNames = am.list("bench_samples")
            ?.filter { it.isNotBlank() }
            ?.sorted()
            .orEmpty()
        require(sampleNames.isNotEmpty()) {
            "androidTest assets 缺少 bench_samples 子目录，请先运行拷贝脚本把样本子集放入" +
                " android/app/src/androidTest/assets/bench_samples/。"
        }

        outFile.delete()

        // 复用生产组件：ML Kit OCR + 标定加载器（契约仅依赖，见 OcrServiceContract）。
        val ocr = OcrService()
        val loader = RegionConfigLoader(appContext)

        // 预热：ML Kit 首次 process 会加载模型（数百 ms），预热 1 次整屏避免污染基线。
        try {
            runBlocking { warmUp(ocr) }
        } catch (e: Exception) {
            append(outFile, warmUpError(e))
        }

        val samples = StringBuilder()
        var roiCount = 0
        for ((idx, name) in sampleNames.withIndex()) {
            val bmp = decodeAssetBitmap(am, "bench_samples/$name/shot.png")
            if (bmp == null) {
                append(outFile, """{"mode":"skip","sample":"$name","error":"no_asset_shot","is_blank":true}""")
                continue
            }

            val scene = readAssetScene(am, "bench_samples/$name/regions_used.json")
            val w = bmp.width
            val h = bmp.height

            // --- 整屏 whole ---
            val wholeRec = runBlocking { measure(ocr, bmp, "whole", "", Rect(0, 0, w, h), scene) }
            append(outFile, wholeRec)

            // --- 文本 ROI ---
            val calib = loader.loadCalibrationRegions(w, h)
            if (calib != null && scene != null) {
                val roiIds = calib.values
                    .filter { it.scene == scene && !it.id.endsWith("_avatar") && !it.id.endsWith("_icon") }
                    .map { it.id }
                    .sorted()
                val limit = maxRoiPerSample.takeIf { it > 0 } ?: roiIds.size
                for (rid in roiIds.take(limit)) {
                    val region = calib[rid] ?: continue
                    val rect = rectOf(region, w, h) ?: continue
                    val sub = try {
                        Bitmap.createBitmap(bmp, rect.left, rect.top, rect.width(), rect.height())
                    } catch (e: Exception) {
                        append(outFile, cropError(name, rid, rect)); continue
                    }
                    val rec = runBlocking { measure(ocr, sub, "roi", rid, rect, scene) }
                    append(outFile, rec)
                    roiCount++
                }
            }
            bmp.recycle()
        }

        val summary = """#bench_done samples=${sampleNames.size} roi_ran=$roiCount """.trim()
        append(outFile, summary)
        System.out.println("[OCR-BENCH] $summary out=$outFile")
        System.out.println("[OCR-BENCH] 摘要样例：\n$samples")
    }

    /** 预热一次整屏 OCR，拉平模型加载成本。 */
    private suspend fun warmUp(ocr: OcrService) {
        // 用最小 1x1 空白位图触发模型装载（加载成本与内容无关）。
        val tiny = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
        try { ocr.recognize(tiny) } catch (e: Exception) { /* 预热失败不阻断 */ } finally { tiny.recycle() }
    }

    /** 标定比例 → 轴对齐像素矩形（忽略 rotation，见类注释）。 */
    private fun rectOf(c: CalibRegion, w: Int, h: Int): Rect? {
        val left = (c.leftRatio * w).toInt().coerceIn(0, w - 1)
        val top = (c.topRatio * h).toInt().coerceIn(0, h - 1)
        val right = (c.leftRatio * w + c.widthRatio * w).toInt().coerceIn(left + 1, w)
        val bottom = (c.topRatio * h + c.heightRatio * h).toInt().coerceIn(top + 1, h)
        return Rect(left, top, right, bottom)
    }

    /** 从 assets 解码 shot.png 为 Bitmap；失败返回 null。 */
    private fun decodeAssetBitmap(am: AssetManager, path: String): Bitmap? =
        try {
            am.open(path).use { BitmapFactory.decodeStream(it) }
        } catch (e: Exception) { null }

    /** 读 assets 内 regions_used.json 的 scene 字段；缺失/空返回 null。 */
    private fun readAssetScene(am: AssetManager, path: String): String? =
        try {
            val t = am.open(path).bufferedReader().use { it.readText() }
            JSONObject(t).optString("scene").takeIf { it.isNotBlank() }
        } catch (e: Exception) { null }

    /** 对整图/子图跑一次 OCR，返回 JSONL 行。 */
    private suspend fun measure(
        ocr: OcrService,
        bitmap: Bitmap,
        mode: String,
        regionId: String,
        rect: Rect,
        scene: String?,
    ): String {
        val t0 = SystemClock.elapsedRealtimeNanos()
        val result = try {
            ocr.recognize(bitmap)
        } catch (e: Exception) {
            val ms = (SystemClock.elapsedRealtimeNanos() - t0) / 1_000_000.0
            return jsonRecord(
                mode = mode, regionId = regionId, rect = rect, scene = scene,
                bytes = bitmap.byteCount, elapsedMs = ms,
                text = "", boxCount = 0, error = e.javaClass.simpleName,
            )
        }
        val ms = (SystemClock.elapsedRealtimeNanos() - t0) / 1_000_000.0
        return jsonRecord(
            mode = mode, regionId = regionId, rect = rect, scene = scene,
            bytes = bitmap.byteCount, elapsedMs = ms,
            text = result.text, boxCount = result.textBoxes.size, error = null,
        )
    }

    private fun jsonRecord(
        mode: String, regionId: String, rect: Rect, scene: String?,
        bytes: Int, elapsedMs: Double, text: String, boxCount: Int, error: String?,
    ): String {
        val o = JSONObject()
        o.put("mode", mode)
        o.put("region_id", regionId)
        o.put("rect", "${rect.left},${rect.top},${rect.right},${rect.bottom}")
        o.put("scene", scene ?: "unknown")
        o.put("bytes", bytes)
        o.put("elapsed_ms", Math.round(elapsedMs * 100) / 100.0)
        o.put("box_count", boxCount)
        o.put("is_blank", text.isBlank())
        o.put("error", error ?: "")
        if (text.length in 1..200) o.put("text", text)
        return o.toString()
    }

    private fun append(file: File, line: String) {
        try { file.appendText(line + "\n") } catch (e: Exception) { }
    }

    private fun warmUpError(e: Exception): String =
        """{"mode":"warmup","error":"${e.javaClass.simpleName}","detail":"${e.message?.take(120) ?: ""}","is_blank":true}"""

    private fun cropError(sample: String, rid: String, rect: Rect): String =
        """{"mode":"roi","region_id":"$rid","rect":"${rect.left},${rect.top},${rect.right},${rect.bottom}","error":"crop_fail","sample":"$sample","is_blank":true}"""
}
