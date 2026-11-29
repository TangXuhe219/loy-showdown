package com.loyshowdown.core.ui.components

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText

/**
 * 画布内文本绘制公共工具（Canvas / DrawScope 场景）。
 *
 * 背景：Compose 的 `Canvas` 内不能用 `Text` 组件，只能经 `TextMeasurer` 量测后
 * `drawText` 绘制。本仓速度线相关画布（[SpeedLineChart]、速度线定位浮窗的速度轴）
 * 需要同一套「锚点对齐」语义，故抽为公共工具（L2-011 禁止复制粘贴）。
 *
 * 使用方式：在 [androidx.compose.runtime.Composable] 内 `rememberTextMeasurer()`，
 * 在 Canvas 的 DrawScope 内调用 [drawChartText]。
 */

/** 文本锚点对齐方式（等效 Flutter Alignment.centerLeft/centerRight/center）。 */
enum class AnchorAlign { Left, Right, Center }

/**
 * 在 [DrawScope] 上绘制文本：以 [anchor] 为基准，按 [align] 在水平方向对齐、
 * 垂直方向居中（等效 Flutter `_drawText` + TextPainter）。
 */
fun DrawScope.drawChartText(
    textMeasurer: TextMeasurer,
    text: String,
    anchor: Offset,
    align: AnchorAlign,
    style: TextStyle,
) {
    val layout = textMeasurer.measure(
        text = AnnotatedString(text),
        style = style,
    )
    val dx = when (align) {
        AnchorAlign.Left -> anchor.x
        AnchorAlign.Right -> anchor.x - layout.size.width
        AnchorAlign.Center -> anchor.x - layout.size.width / 2f
    }
    val dy = anchor.y - layout.size.height / 2f
    drawText(layout, topLeft = Offset(dx, dy))
}
