package com.loyshowdown.core.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.SpeedLineData
import com.loyshowdown.core.ui.theme.loyPalette
import kotlin.math.abs
import kotlin.math.roundToInt
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 速度线垂直鱼骨图（Compose Canvas 绘制）。
 *
 * 对齐 Flutter lib/widgets/speed_line_chart.dart（CustomPainter 垂直鱼骨图）。
 *
 * 视觉结构：
 * - **垂直脊柱**：中线分隔我方（左）和敌方（右），脊柱两侧标注速度刻度值
 * - **我方横条**：蓝色短横条（[LoyThemeColors.Primary]），从脊柱向左延伸，
 *   垂直位置 = 确定速度值对应刻度高度，末端标注「精灵名 速度值」
 * - **敌方范围括号**：警示红锯齿括号（[LoyThemeColors.Warning] alpha 0.65），
 *   从脊柱向右延伸，垂直位置对齐范围最高点（max），括号上下跨度对应范围宽度，
 *   末端标注「精灵名 min~max」
 * - **可变刻度**：取双方所有速度（我方确定值 + 敌方范围下限/上限）的最低值减 20、
 *   最高值加 20 作为刻度范围，不固定 0~360（scaleMin/scaleMax/scaleSpan 由
 *   [SpeedLineData] 计算，组件仅消费）
 *
 * 重叠处理：横条/括号之间最小垂直间距 20dp，超出则向下偏移（防止标签重叠）。
 *
 * 数据流（L1-003：组件只渲染，业务计算由调用方传入）：
 * - 数据组装与刻度计算在数据层完成（[SpeedLineData]），组件仅绘制
 *
 * 使用方式：
 * ```kotlin
 * SpeedLineChart(data = speedLineData, modifier = Modifier.fillMaxSize())
 * ```
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@Composable
fun SpeedLineChart(
    data: SpeedLineData,
    modifier: Modifier = Modifier,
) {
    val textMeasurer = rememberTextMeasurer()
    // 组合期取主题调色板，Canvas 闭包捕获（DrawScope 非组合上下文）
    val palette = loyPalette()

    Canvas(modifier = modifier) {
        val width = size.width
        val height = size.height
        val spineX = width * SPINE_X_RATIO
        val topPadding = TOP_PADDING_DP.toPx()
        val bottomPadding = BOTTOM_PADDING_DP.toPx()

        // ── 可变刻度范围（对齐 Flutter 端 _scaleMin/_scaleMax/_scaleSpan） ──
        val scaleMin = data.scaleMin
        val scaleMax = data.scaleMax
        val scaleSpan = if (data.scaleSpan == 0) DEFAULT_SPAN else data.scaleSpan

        /** 速度值 → 垂直归一化位置（0 = 顶部 = 高速，1 = 底部 = 低速，Y 轴反转）。 */
        fun yOfSpeed(speed: Int): Float {
            val normalized = (speed - scaleMin).toFloat() / scaleSpan.toFloat()
            return 1f - normalized.coerceIn(0f, 1f)
        }

        /** 垂直归一化位置 → 画布 Y 坐标。 */
        fun yOnCanvas(normalizedY: Float): Float =
            topPadding + normalizedY * (height - topPadding - bottomPadding)

        // 1. 脊柱（垂直中线）
        drawLine(
            color = palette.divider,
            start = Offset(spineX, topPadding),
            end = Offset(spineX, height - bottomPadding),
            strokeWidth = SPINE_WIDTH_DP.toPx(),
        )

        // 2. 刻度线和刻度值（等距分布）
        for (i in 0 until TICK_COUNT) {
            val ratio = i / (TICK_COUNT - 1).toFloat()
            val y = yOnCanvas(ratio)
            val speedValue = (scaleMax - scaleSpan * ratio).roundToInt()

            // 短刻度线（脊柱两侧各延伸 4dp）
            drawLine(
                color = palette.divider,
                start = Offset(spineX - TICK_EXTEND_DP.toPx(), y),
                end = Offset(spineX + TICK_EXTEND_DP.toPx(), y),
                strokeWidth = TICK_WIDTH_DP.toPx(),
            )

            // 刻度值文本（脊柱右侧偏移，紧贴脊柱，左对齐）
            drawChartText(
                textMeasurer = textMeasurer,
                text = "$speedValue",
                anchor = Offset(spineX + TICK_LABEL_OFFSET_DP.toPx(), y),
                align = AnchorAlign.Left,
                style = TextStyle(
                    color = palette.textTertiary,
                    fontSize = Tokens.Text.TinySize,
                    fontWeight = FontWeight.Normal,
                ),
            )
        }

        // 3. 我方横条（左侧，蓝色）
        val maxBarLength = width * MY_BAR_MAX_RATIO
        val myOccupied = mutableListOf<Float>()
        val sortedMy = data.myPoints.sortedByDescending { it.speed }
        for (point in sortedMy) {
            var y = yOnCanvas(yOfSpeed(point.speed))
            y = resolveOverlap(y, myOccupied, height, bottomPadding, this)
            myOccupied.add(y)

            val barLength = maxBarLength * MY_BAR_LENGTH_RATIO
            drawLine(
                color = palette.primary,
                start = Offset(spineX, y),
                end = Offset(spineX - barLength, y),
                strokeWidth = MY_BAR_WIDTH_DP.toPx(),
                cap = StrokeCap.Round,
            )
            drawCircle(
                color = palette.primary,
                radius = DOT_RADIUS_DP.toPx(),
                center = Offset(spineX - barLength, y),
            )

            // 标签：精灵名（+形态）+ 速度值，横条末端右侧对齐
            val formSuffix = if (point.formName.isNotEmpty()) "（${point.formName}）" else ""
            drawChartText(
                textMeasurer = textMeasurer,
                text = "${point.petName}$formSuffix ${point.speed}",
                anchor = Offset(spineX - barLength - LABEL_GAP_DP.toPx(), y),
                align = AnchorAlign.Right,
                style = TextStyle(
                    color = palette.primary,
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = FontWeight.Medium,
                ),
            )
        }

        // 4. 敌方范围括号（右侧，警示红锯齿括号）
        val maxBracketLength = width * ENEMY_BRACKET_MAX_RATIO
        val enemyOccupied = mutableListOf<Float>()
        val sortedEnemy = data.enemyRanges.sortedByDescending { it.max }
        for (range in sortedEnemy) {
            // 敌方位置对齐到范围最高点（max）
            var y = yOnCanvas(yOfSpeed(range.max))
            y = resolveOverlap(y, enemyOccupied, height, bottomPadding, this)
            enemyOccupied.add(y)

            val minY = yOnCanvas(yOfSpeed(range.min))
            val maxY = yOnCanvas(yOfSpeed(range.max))
            val bracketLength = maxBracketLength * ENEMY_BRACKET_LENGTH_RATIO

            drawRangeBracket(
                spineX = spineX,
                centerY = y,
                topY = minOf(minY, maxY),
                bottomY = maxOf(minY, maxY),
                length = bracketLength,
                color = palette.warning.copy(alpha = ENEMY_ALPHA),
            )

            // 标签：精灵名（+形态）+ 速度范围，括号末端左侧对齐
            val formSuffix = if (range.formName.isNotEmpty()) "（${range.formName}）" else ""
            drawChartText(
                textMeasurer = textMeasurer,
                text = "${range.petName}$formSuffix ${range.rangeText}",
                anchor = Offset(spineX + bracketLength + LABEL_GAP_DP.toPx(), y),
                align = AnchorAlign.Left,
                style = TextStyle(
                    color = palette.warning,
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    fontWeight = FontWeight.Medium,
                ),
            )
        }
    }
}

/** 绘制敌方范围锯齿括号（等效 Flutter _drawRangeBracket；颜色由组合期下传）。 */
private fun androidx.compose.ui.graphics.drawscope.DrawScope.drawRangeBracket(
    spineX: Float,
    centerY: Float,
    topY: Float,
    bottomY: Float,
    length: Float,
    color: Color,
) {
    val strokeWidth = BRACKET_WIDTH_DP.toPx()

    // 主体水平线（从脊柱到末端）
    drawLine(
        color = color,
        start = Offset(spineX, centerY),
        end = Offset(spineX + length, centerY),
        strokeWidth = strokeWidth,
        cap = StrokeCap.Round,
    )

    // 上竖线（范围上限 = max，位于 centerY 上方）与下竖线（范围下限 = min）
    if (abs(topY - centerY) > BRACKET_TOLERANCE_DP.toPx()) {
        drawLine(
            color = color,
            start = Offset(spineX + length, centerY),
            end = Offset(spineX + length, topY),
            strokeWidth = strokeWidth,
            cap = StrokeCap.Round,
        )
    }
    if (abs(bottomY - centerY) > BRACKET_TOLERANCE_DP.toPx()) {
        drawLine(
            color = color,
            start = Offset(spineX + length, centerY),
            end = Offset(spineX + length, bottomY),
            strokeWidth = strokeWidth,
            cap = StrokeCap.Round,
        )
    }

    // 末端圆点
    drawCircle(
        color = color,
        radius = DOT_RADIUS_DP.toPx(),
        center = Offset(spineX + length, centerY),
    )
}

/** 重叠检测：若 [y] 与 [occupied] 中任意位置间距小于最小垂直间距，向下偏移（等效 Flutter _resolveOverlap）。 */
private fun resolveOverlap(
    y: Float,
    occupied: List<Float>,
    canvasHeight: Float,
    bottomPadding: Float,
    density: androidx.compose.ui.unit.Density,
): Float {
    if (occupied.isEmpty()) return y

    var result = y
    val minSpacing = with(density) { MIN_VERTICAL_SPACING_DP.toPx() }
    val maxY = canvasHeight - bottomPadding

    while (result < maxY) {
        val hasOverlap = occupied.any { abs(result - it) < minSpacing }
        if (!hasOverlap) break
        result += minSpacing
    }
    return result
}

// ── 布局常量（对齐 Flutter _SpeedLinePainter） ─────────────────────────

/** 脊柱水平位置占画布宽度的比例（居中）。 */
private const val SPINE_X_RATIO = 0.5f

/** 我方横条最大长度占画布宽度的比例。 */
private const val MY_BAR_MAX_RATIO = 0.35f

/** 敌方括号最大长度占画布宽度的比例。 */
private const val ENEMY_BRACKET_MAX_RATIO = 0.35f

/** 顶部留白（给刻度上限标签预留空间）。 */
private val TOP_PADDING_DP = 40.dp

/** 底部留白（给刻度下限标签预留空间）。 */
private val BOTTOM_PADDING_DP = 40.dp

/** 横条/括号之间的最小垂直间距（防止标签重叠）。 */
private val MIN_VERTICAL_SPACING_DP = 20.dp

/** 刻度标注数量（等距分布）。 */
private const val TICK_COUNT = 6

/** 刻度跨度兜底值（所有速度相同、span 为 0 时使用）。 */
private const val DEFAULT_SPAN = 40

/** 我方横条长度占最大长度的比例。 */
private const val MY_BAR_LENGTH_RATIO = 0.7f

/** 敌方括号长度占最大长度的比例。 */
private const val ENEMY_BRACKET_LENGTH_RATIO = 0.7f

/** 我方横条线宽。 */
private val MY_BAR_WIDTH_DP = 3.dp

/** 敌方括号线宽。 */
private val BRACKET_WIDTH_DP = 2.dp

/** 脊柱线宽。 */
private val SPINE_WIDTH_DP = 1.5.dp

/** 刻度线宽。 */
private val TICK_WIDTH_DP = 1.dp

/** 刻度线在脊柱两侧的延伸长度。 */
private val TICK_EXTEND_DP = 4.dp

/** 刻度文本距脊柱的偏移。 */
private val TICK_LABEL_OFFSET_DP = 8.dp

/** 标签与横条/括号末端的间距。 */
private val LABEL_GAP_DP = 8.dp

/** 末端圆点半径。 */
private val DOT_RADIUS_DP = 3.dp

/** 敌方括号竖线绘制容差（跨度小于该值不画竖线）。 */
private val BRACKET_TOLERANCE_DP = 2.dp

/** 敌方括号色透明度（对齐 Flutter withValues(alpha: 0.65)）。 */
private const val ENEMY_ALPHA = 0.65f
