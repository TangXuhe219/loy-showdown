package com.loyshowdown.core.data.service

import android.graphics.Bitmap
import android.graphics.Rect

/**
 * ML Kit 中文 OCR 服务契约（跨模块共享）。
 *
 * 由 **app 壳** 提供实现（[com.loyshowdown.app.service.OcrService]），经 Hilt
 * 绑定后供各 feature 模块（battle-ui 战斗识别、team 阵容卡片识别）消费。
 * 契约仅依赖「Bitmap → 中文 OCR 文本块」，与具体识别域（战斗画面 / 阵容卡片）无关。
 *
 * 识别结果可经 UniFFI 传递给 Rust core 进行 pHash 匹配和阵容识别。
 *
 * ✅ 符合 L1-016（业务规则单一实现收敛至 core:data 契约）、L1-012（跨模块边界经契约收敛）
 */
interface OcrServiceContract {

    /** 单个文本行的 OCR 结果（文本 + 边界框 + 置信度），供区域几何关联。 */
    data class OcrTextBox(
        val text: String,
        val box: Rect,
        val confidence: Float?
    )

    /** OCR 识别结果。 */
    data class OcrResult(
        val text: String,
        val confidence: Float,
        val textBoxes: List<OcrTextBox>
    )

    /** 识别 Bitmap 中的文字（必须在后台线程调用）。 */
    suspend fun recognize(bitmap: Bitmap): OcrResult

    /** 释放 OCR 识别器资源；调用后当前实例不可再使用。 */
    fun close()
}
