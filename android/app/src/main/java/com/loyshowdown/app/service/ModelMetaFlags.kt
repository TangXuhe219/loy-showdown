package com.loyshowdown.app.service

import android.content.Context
import android.util.Log
import java.io.File
import javax.inject.Inject
import javax.inject.Singleton
import org.json.JSONObject

/**
 * model_meta.json OCR 管线开关（ADR-034 阶段一：Android 侧消费的 flags）。
 *
 * 读取 assets/data/model_meta.json（顶层平铺结构，用户决策 2026-08-30）：
 * ```json
 * { "version": 1, "ocr_engine": "mlkit", "roi_enabled": true, "preprocess_profile": "none" }
 * ```
 *
 * 契约约定（D11）：
 * - 这些 flags **只由 Android 消费**，Rust Core 永不读取 flags、永不分支。
 * - `roi_enabled=false` 时回退 v1 全屏 OCR 管线；`true` 时走两遍 ROI 管线。
 * - `preprocess_profile` 为 Rust `preprocessRoi` 的 profile，默认 `none` 表示无额外预处理
 *   （逐通道 autocontrast + 放大作为后续可选 profile，见 ADR-034 D2）。
 *
 * 读取优先级与模板/区域一致（实施规范 v1 §4.3-4）：`assets_override` 热更目录优先，
 * 回退内置 assets；读取失败时按安全默认（roi_enabled=false → v1 管线）兜底，不崩溃。
 *
 * ✅ 符合 L1-007/008（配置集中）、D11（flags 仅 Android 消费）
 */
data class ModelMetaFlags(
    val ocrEngine: String,
    val roiEnabled: Boolean,
    val preprocessProfile: String,
) {
    companion object {
        private const val TAG = "ModelMetaFlags"
        private const val ASSET = "data/model_meta.json"

        /** assets_override 热更候选目录（与 RecognitionService.overrideBases 同语义）。 */
        private fun overrideBase(context: Context): File? = listOfNotNull(
            context.getExternalFilesDir(null)?.let { File(it, "assets_override") },
            File(context.filesDir, "assets_override"),
        ).firstOrNull { File(it, ASSET).exists() }

        /**
         * 加载 model_meta.json flags；失败时返回安全默认（roi_enabled=false → v1 回退），不抛异常。
         */
        fun load(context: Context): ModelMetaFlags {
            return try {
                val base = overrideBase(context)
                val raw = if (base != null) {
                    File(base, ASSET).readText()
                } else {
                    context.assets.open(ASSET).use { input -> input.bufferedReader().readText() }
                }
                val obj = JSONObject(raw)
                ModelMetaFlags(
                    ocrEngine = obj.optString("ocr_engine", "mlkit"),
                    roiEnabled = obj.optBoolean("roi_enabled", false),
                    preprocessProfile = obj.optString("preprocess_profile", "none"),
                ).also { Log.i(TAG, "model_meta.json 加载完成: $it") }
            } catch (e: Exception) {
                // 读取失败 → 安全回退 v1 全屏管线（roi_enabled=false），不影响识别。
                Log.w(TAG, "model_meta.json 读取失败，使用默认 flags（roi_enabled=false）: ${e.message}")
                ModelMetaFlags(ocrEngine = "mlkit", roiEnabled = false, preprocessProfile = "none")
            }
        }
    }
}

/**
 * model_meta.json 读取器（Hilt 注入单例，缓存解析结果）。
 *
 * 经 [load] 读取并缓存 [ModelMetaFlags]；单进程内只读解析一次，供
 * [RecognitionService] 按帧读取两遍 ROI 开关，避免每帧重复读 assets。
 *
 * ✅ 符合 L2-015~018（Kotlin 编码：只读解析可单测、注入清晰）
 */
@Singleton
class ModelMetaFlagsReader @Inject constructor(
    @dagger.hilt.android.qualifiers.ApplicationContext private val context: Context,
) {
    @Volatile private var cached: ModelMetaFlags? = null

    /** 获取 flags（首次调用读取并缓存，[load] 内部已兜底失败默认值）。 */
    fun flags(): ModelMetaFlags = cached ?: ModelMetaFlags.load(context).also { cached = it }
}
