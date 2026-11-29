package com.loyshowdown.feature.team.viewmodel

import android.graphics.Bitmap
import android.util.Log
import androidx.lifecycle.ViewModel
import com.loyshowdown.core.data.model.LineupRecognizerResult
import com.loyshowdown.core.data.service.LineupRecognizerService
import com.loyshowdown.core.data.service.OcrServiceContract
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

/**
 * 阵容码扫描页 ViewModel — 阶段二：全图 OCR 文本块提取。
 *
 * 扫码链路（对齐 Flutter `LineupScanPage`）：
 * - 二维码快速路径：由 [LineupScanScreen] 用 ZXing 静态解码阵容二维码；
 * - OCR 回退（阶段二）：二维码未命中时，对整图做 ML Kit 中文 OCR，输出全图文字块
 *   （[OcrServiceContract.recognize]），供后续阶段（Rust 阵容卡片识别 / 文本匹配）消费。
 *
 * 本 VM 只负责 OCR 结果的状态管理（单向数据流），业务解析（二维码/阵容码解码）
 * 仍由 [LineupScanScreen] 的确定性代码完成，符合 L1-003（UI 不含业务逻辑）。
 *
 * ✅ 符合 L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）、L1-012（跨模块契约收敛）
 */
@HiltViewModel
class LineupScanViewModel @Inject constructor(
    private val ocrService: OcrServiceContract,
    private val lineupRecognizerService: LineupRecognizerService,
) : ViewModel() {

    companion object {
        private const val TAG = "LineupScanVM"
    }

    /** 全图 OCR 识别状态（回退路径）。 */
    data class OcrState(
        val isRecognizing: Boolean = false,
        val text: String? = null,
        val textBoxes: List<OcrServiceContract.OcrTextBox> = emptyList(),
    )

    private val _ocrState = MutableStateFlow(OcrState())
    val ocrState: StateFlow<OcrState> = _ocrState.asStateFlow()

    /**
     * 在后台线程对图片执行全图 OCR 文本块提取（阶段二回退）。
     *
     * 契约要求 [OcrServiceContract.recognize] 必须在后台线程调用，此处用
     * [Dispatchers.Default] 包裹；结果经单向数据流回填 [ocrState] 供 UI 观察。
     * 返回 null 表示识别失败（调用方据此提示用户回退其他路径）。
     */
    suspend fun recognizeText(bitmap: Bitmap): OcrServiceContract.OcrResult? {
        _ocrState.value = OcrState(isRecognizing = true)
        return try {
            val result = withContext(Dispatchers.Default) {
                ocrService.recognize(bitmap)
            }
            _ocrState.value = OcrState(
                isRecognizing = false,
                text = result.text,
                textBoxes = result.textBoxes,
            )
            result
        } catch (e: Exception) {
            Log.e(TAG, "全图 OCR 识别失败: ${e.message}")
            _ocrState.value = OcrState(isRecognizing = false)
            null
        }
    }

    /**
     * 全图阵容卡片识别（阶段三/四，对接 Rust Core `FfiLineupRecognizer`）。
     *
     * 扫描链路：二维码未命中 → 全图 OCR 提文字块（阶段二）→ 整图 + 文字块传入
     * [LineupRecognizerService.recognize]，由 Rust 侧做卡片/区域识别并返回结构化结果。
     *
     * 返回：
     * - OCR 失败（无文字）返回 `null`，由调用方提示「无法从图片提取到阵容信息」；
     * - OCR 成功但 Rust 识别引擎未就绪 / 识别异常时，`LineupRecognizerService` 已返回
     *   `overall_status="failed"` 兜底结果（不中断 UI），此处透传给调用方导航结果页展示。
     * - 识别在后台线程执行（L2-017：UniFFI 调用非阻塞、禁止占用主线程）。
     */
    suspend fun recognizeFromImage(bitmap: Bitmap): LineupRecognizerResult? {
        val ocrResult = recognizeText(bitmap) ?: return null
        if (ocrResult.text.isBlank()) return null
        return try {
            withContext(Dispatchers.Default) {
                lineupRecognizerService.recognize(bitmap, ocrResult.textBoxes)
            }
        } catch (e: Exception) {
            Log.e(TAG, "阵容卡片识别失败: ${e.message}")
            null
        }
    }
}
