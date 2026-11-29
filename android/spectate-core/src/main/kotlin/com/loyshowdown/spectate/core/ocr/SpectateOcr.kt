package com.loyshowdown.spectate.core.ocr

import android.graphics.Bitmap
import android.graphics.Rect
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * 监控端 OCR（ADR-416 · 2026-11-26）：ML Kit 中文识别薄封装。
 *
 * 与主应用 `com.loyshowdown.app.service.OcrService` 的关系：
 * - 契约与语义完全一致（Bitmap → 文本块 + 边界框），识别模型同版本（ML Kit 中文）；
 * - 分开的理由：主应用实现依赖 `:core:data` 的 `OcrServiceContract`（Hilt 注入），
 *   监控应用不该为了一个 OCR 拖进 Hilt/Retrofit/DataStore（隔离目标，ADR-416 §D2）；
 * - `[TODO-416-P4]` 阶段四可把契约下沉到独立轻模块，两端共用一个实现。
 *
 * 首次识别才初始化 recognizer（与主应用同口径）：`TextRecognition.getClient()` 会同步加载
 * Dynamite 模块，放在构造期会把加载压到主线程关键路径上（ADR-378 D2）。
 *
 * ✅ L1-003（无业务判断，只出文本块）、L2-015（资源安全释放）
 */
class SpectateOcr {

    data class TextBox(val text: String, val box: Rect)

    data class Result(val text: String, val textBoxes: List<TextBox>)

    private val recognizer by lazy {
        TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
    }

    /** 识别整帧（调用方须在 IO 线程）。 */
    suspend fun recognize(bitmap: Bitmap): Result = suspendCancellableCoroutine { cont ->
        val image = InputImage.fromBitmap(bitmap, 0)
        recognizer.process(image)
            .addOnSuccessListener { visionText ->
                val boxes = mutableListOf<TextBox>()
                for (block in visionText.textBlocks) {
                    for (line in block.lines) {
                        boxes.add(TextBox(line.text, line.boundingBox ?: Rect()))
                    }
                }
                if (cont.isActive) cont.resume(Result(visionText.text, boxes))
            }
            .addOnFailureListener { e ->
                if (cont.isActive) cont.resumeWithException(e)
            }
    }

    fun close() {
        runCatching { recognizer.close() }
    }
}
