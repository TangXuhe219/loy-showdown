package com.loyshowdown.feature.battleui.contract

/**
 * Debug overlay 数据持有者（单例，供识别管线/服务写入、overlay view 读取）。
 *
 * 坐标系约定（2026-08-29 重构）：**全部区域/文本框一律存「横屏截图归一化比例坐标」(0..1)，
 * 由 DebugOverlayView 按自身方向换算为屏幕像素**。此前存截图像素坐标、在竖屏 overlay 窗口
 * 直接绘制，导致框整体画到屏幕外（用户在 App 竖屏页开启开关时必然复现）。
 *
 * 写入方：
 * - FloatingBallService.setDebugOverlayEnabled(true)：加载全量标定区域（各场景）写入
 *   [calibrationRegions]，开关一开即可见所有框位置（不等识别）；
 * - LineupRecognitionViewModel（手动/自动识别完成）：写入场景、区域文本、OCR 文本框、
 *   横幅原文与解析事件（[frameCount] 自增标记「识别管线在跑」）。
 *
 * 线程模型：写入方在各自主线程/服务主线程，读取方（overlay view 绘制）在主线程；
 * view 以 250ms 自刷新轮询单例，不依赖写入方主动 invalidate（此前依赖回调链，
 * 任一环断开即「永远空白」，2026-08-29 修复）。
 */
object DebugOverlayData {

    /** 标定区域（比例坐标，横屏截图坐标系，id 与标定 JSON 一致如 ally_skill_banner）。 */
    data class RegionInfo(
        val id: String,
        val scene: String,
        val leftRatio: Double,
        val topRatio: Double,
        val widthRatio: Double,
        val heightRatio: Double,
        /** 顺时针旋转角度（度），绕区域中心；0 = 水平（技能栏等倾斜元素非 0）。 */
        val rotation: Double = 0.0,
    )

    /** 全局 OCR 文本框（比例坐标归一化，横屏截图坐标系；一行文本一框）。 */
    data class OcrBoxInfo(
        val text: String,
        val leftRatio: Float,
        val topRatio: Float,
        val rightRatio: Float,
        val bottomRatio: Float,
    )

    /** 全量标定区域（id → info，含所有场景；开关开启即写入）。 */
    var calibrationRegions: Map<String, RegionInfo> = emptyMap()

    /** 当前场景类型（Rust sceneType，如 battle_4skills；空 = 尚无识别帧）。 */
    var sceneType: String = ""

    /** 区域文本映射（pipelineId → OCR 文本，如 my_skill_banner → 横幅原文）。 */
    var regionTexts: Map<String, String> = emptyMap()

    /** 数字模板匹配结果（id → 数字串，如 skill_1_damage → "379"；BattleCD NCC）。 */
    var digitValues: Map<String, String> = emptyMap()

    /** 本次帧全局 OCR 文本框（诊断「OCR 到底在哪里识别出了什么字」）。 */
    var ocrBoxes: List<OcrBoxInfo> = emptyList()

    /** 横幅事件原始文本（我方 / 敌方）。 */
    var myBannerRaw: String = ""
    var enemyBannerRaw: String = ""

    /** 横幅四类句法解析事件描述行（VM 侧格式化，view 仅渲染）。 */
    var bannerEventLines: List<String> = emptyList()

    /** 上一次识别耗时（ms）。 */
    var lastElapsedMs: Long = 0

    /** 上一次识别时间戳（epoch ms，用于判断是否过期）。 */
    var lastTimestamp: Long = 0

    /** 累计识别帧数（0 = 识别管线自 overlay 开启后从未跑过）。 */
    var frameCount: Long = 0

    /** 清空所有数据（服务销毁 / 关闭 overlay 时调用）。 */
    fun clear() {
        calibrationRegions = emptyMap()
        sceneType = ""
        regionTexts = emptyMap()
        digitValues = emptyMap()
        ocrBoxes = emptyList()
        myBannerRaw = ""
        enemyBannerRaw = ""
        bannerEventLines = emptyList()
        lastElapsedMs = 0
        lastTimestamp = 0
        frameCount = 0
    }
}
