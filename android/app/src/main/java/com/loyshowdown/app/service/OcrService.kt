package com.loyshowdown.app.service

import android.graphics.Bitmap
import android.graphics.Rect
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import com.loyshowdown.core.data.service.OcrServiceContract
import javax.inject.Inject
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * ML Kit 中文 OCR 服务（契约实现见 [OcrServiceContract]）。
 *
 * 使用 ML Kit 的端侧中文 OCR 模型，无需网络。
 * 识别结果通过 UniFFI 传递给 Rust core 进行 pHash 匹配和阵容识别。
 *
 * 调用方式：
 * ```kotlin
 * val ocr = OcrService()
 * val result = ocr.recognize(bitmap)  // 必须在后台线程
 * ocr.close()
 * ```
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：非阻塞、资源安全释放）
 */
class OcrService @Inject constructor() : OcrServiceContract {
    /**
     * OCR 识别器**首次使用时**才创建（2026-11-21 · B54 二期 ANR 登记收口 · ADR-378 D2）。
     *
     * 实际实现效果：构造函数不再触碰 ML Kit —— `TextRecognition.getClient()` 会同步加载
     * `com.google.mlkit.dynamite.text.chinese` Dynamite 模块并校验 `mlkit_vision_text_common`
     * 大批类（模拟器实测单条类校验 121ms，总加载落在首帧关键路径上）。改为 `lazy` 后，
     * 模块加载发生在第一次 [recognize]（调用方 `LineupRecognitionViewModel` 恒在
     * `Dispatchers.IO` 上调用）——主线程零成本，识别语义与选项完全不变。
     */
    private val recognizerLazy = lazy {
        TextRecognition.getClient(
            ChineseTextRecognizerOptions.Builder().build()
        )
    }

    private val recognizer by recognizerLazy

    /**
     * 识别 Bitmap 中的文字。
     *
     * 使用 [suspendCancellableCoroutine] 将 ML Kit 的回调转为协程挂起函数。
     * 必须在后台线程调用（非 Main thread），否则 ML Kit 会抛出异常。
     *
     * 尺寸兜底：ML Kit 要求输入图宽高均 ≥ 32px，否则抛
     * `InputImage width and height should be at least 32!`。ROI 管线中过小的探针区域
     * （如 2670×1200 下 battle7_aux_2 宽仅 29px）曾直接导致整条识别失败，此处统一
     * 放大到 ≥32px 后再送 OCR（仅影响 OCR 文本，不改下游区域几何）。
     *
     * @param bitmap 待识别的位图
     * @return [OcrServiceContract.OcrResult] 识别结果
     */
    override suspend fun recognize(bitmap: Bitmap): OcrServiceContract.OcrResult {
        val image = InputImage.fromBitmap(ensureMinOcrSize(bitmap), 0)
        return suspendCancellableCoroutine { continuation ->
            recognizer.process(image)
                .addOnSuccessListener { visionText ->
                    val text = visionText.text
                    val textBoxes = visionText.textBlocks.flatMap { block ->
                        block.lines.mapNotNull { line ->
                            line.boundingBox?.let { box ->
                                OcrServiceContract.OcrTextBox(
                                    text = line.text,
                                    box = Rect(box.left, box.top, box.right, box.bottom),
                                    // ML Kit 中文识别提供逐行置信度（可能为 null），null 时不过滤
                                    confidence = line.confidence
                                )
                            }
                        }
                    }
                    continuation.resume(
                        OcrServiceContract.OcrResult(
                            text = text,
                            confidence = 1.0f, // ML Kit 不提供整体置信度
                            textBoxes = textBoxes
                        )
                    )
                }
                .addOnFailureListener { e ->
                    continuation.resumeWithException(e)
                }
        }
    }

    /**
     * 释放 OCR 识别器资源。
     * 调用后当前实例不可再使用。
     */
    override fun close() {
        // 从未识别过 ⇒ 不要为了关闭而初始化（lazy 会在取值时创建）。
        if (recognizerLazy.isInitialized()) recognizer.close()
    }

    /**
     * ML Kit 最小输入尺寸兜底（≥32px 两轴）。
     *
     * 任一维 < 32px 时按等比放大到两轴均 ≥32px（放大系数封顶 8x，防极端窄条爆内存）。
     * 仅用于 OCR 文本识别；下游 [RecognitionService] 的 ROI 尺寸/RGBA 仍取原始区域尺寸，
     * 故不影响 FFI 匹配几何。尺寸已达标的原图直接原样返回（零开销）。
     */
    private fun ensureMinOcrSize(src: Bitmap): Bitmap {
        val w = src.width
        val h = src.height
        if (w >= 32 && h >= 32) return src
        val scale = maxOf(32f / w, 32f / h).coerceAtMost(8f)
        val nw = maxOf(32, (w * scale).toInt())
        val nh = maxOf(32, (h * scale).toInt())
        if (nw == w && nh == h) return src
        return Bitmap.createScaledBitmap(src, nw, nh, true)
    }
}