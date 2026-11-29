package com.loyshowdown.core.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyPalette
import com.loyshowdown.core.ui.theme.loyPalette
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 通用 N 维雷达图组件。
 *
 * 对齐 Flutter lib/widgets/radar_chart.dart（绘制逻辑逐项对齐 _RadarChartPainter，
 * 参数语义逐项对齐 RadarDimension：label / normalizedValue / displayValue / color / textColor）。
 *
 * 职责：纯渲染，业务数据解耦——仅接收归一化数值 + 标签列表（L1-003），
 * 不感知 [PetForm] / 种族值等业务模型；业务着色由调用方通过 [lineColors] / [textColors] 下发。
 *
 * 绘制结构（与 Flutter painter 一致，建议外层用 [androidx.compose.foundation.layout.AspectRatio](1f) 保持正方形）：
 * 1. 4 层同心 N 边形网格（半径 25% / 50% / 75% / 100%，LoyThemeColors.Divider 淡灰，背景元素）
 * 2. N 条从中心到顶点的轴线（同网格色）
 * 3. 数据多边形填充（中性色 10% 透明度）
 * 4. 数据多边形 N 条边：按两端维度颜色 [Brush.linearGradient] 线性渐变描边（2f 圆头）
 * 5. N 个顶点圆点（半径 3f，对应维度色）
 * 6. 数值（100% 网格外侧 1.08 倍半径，9sp 粗体，维度色）
 * 7. 维度名称（1.38 倍半径，10sp 半粗，TextSecondary）
 *
 * 着色语义（对齐 Flutter RadarDimension.color / .textColor，null 回退中性色）：
 * - [lineColors][i]：第 i 维线条/顶点色；null 条目或整个列表为 null → 中性色（Primary 品牌蓝）
 * - [textColors][i]：第 i 维数值标签色；null 条目 → 回退该维 [lineColors]，再回退中性色
 * - 分离线条色与文本色是为了支持「最低项仅在数值上标红、线条保持橙黄」的业务着色
 *   （对齐 Flutter pet_detail_page._radarDimensions 的用色方式）。
 *
 * @param values 各维度归一化数值（0.0~1.0，决定顶点在半径上的位置；由调用方归一化）
 * @param labels 各维度名称（与 [values] 等长，放在 100% 网格外侧）
 * @param displayValues 各维度数值标注文案（可选，与 [values] 等长；对齐 Flutter
 *   RadarDimension.displayValue，如原始种族值「42」；null 或条目缺省时显示归一化值百分数）
 * @param lineColors 各维度线条/顶点色（可选，长度须等于 [values].size）
 * @param textColors 各维度数值标签色（可选，长度须等于 [values].size）
 * @param modifier 布局修饰符
 *
 * ✅ 符合 L1-003（纯渲染）、L1-007（令牌化）
 */
@Composable
fun RadarChart(
    values: List<Float>,
    labels: List<String>,
    modifier: Modifier = Modifier,
    displayValues: List<String>? = null,
    lineColors: List<Color?>? = null,
    textColors: List<Color?>? = null,
) {
    require(values.size == labels.size) {
        "values 与 labels 长度必须一致，当前 ${values.size} vs ${labels.size}"
    }
    displayValues?.let { require(it.size == values.size) { "displayValues 长度必须与 values 一致" } }
    lineColors?.let { require(it.size == values.size) { "lineColors 长度必须与 values 一致" } }
    textColors?.let { require(it.size == values.size) { "textColors 长度必须与 values 一致" } }

    val sides = values.size
    if (sides < 3) return // 少于 3 维无法构成多边形

    val textMeasurer = rememberTextMeasurer()
    // 组合期取主题调色板下传 DrawScope（DrawScope 非组合上下文，不能直接读主题访问器）
    val palette = loyPalette()

    Canvas(modifier = modifier) {
        val center = Offset(size.width / 2f, size.height / 2f)
        // 半径取较短边的 33%，给外侧标签留足空间（对齐 Flutter min * 0.33）
        val radius = min(size.width, size.height) * 0.33f

        // ── 1 + 2：网格 + 轴线（背景元素）──
        drawGridAndAxes(center, radius, sides, palette)

        // ── 3 + 4 + 5：数据多边形（填充 + 渐变边 + 顶点圆点）──
        drawDataPolygon(center, radius, sides, values, lineColors, palette)

        // ── 6 + 7：数值 + 维度名称 ──
        drawRadarTexts(
            textMeasurer = textMeasurer,
            center = center,
            radius = radius,
            sides = sides,
            labels = labels,
            values = values,
            displayValues = displayValues,
            lineColors = lineColors,
            textColors = textColors,
            palette = palette,
        )
    }
}

/** 第 i 个维度的顶点角度（弧度），从正上方 -π/2 开始顺时针（对齐 Flutter _angleFor）。 */
private fun angleFor(i: Int, sides: Int): Float =
    -PI.toFloat() / 2f + i * (2f * PI.toFloat() / sides)

/** 第 i 个维度在半径 r 处的顶点位置。 */
private fun vertexAt(center: Offset, r: Float, i: Int, sides: Int): Offset {
    val a = angleFor(i, sides)
    return Offset(center.x + r * cos(a), center.y + r * sin(a))
}

/** 中性色（未显式给色时使用）：主品牌蓝（对齐 Flutter neutralColor = brand）。 */
private fun neutralColor(palette: LoyPalette): Color = palette.primary

/** 第 i 个维度的线条/顶点色：lineColors[i]，null 条目回退中性色（对齐 Flutter _colorFor isText=false）。 */
private fun colorForLine(i: Int, lineColors: List<Color?>?, palette: LoyPalette): Color =
    lineColors?.getOrNull(i) ?: neutralColor(palette)

/**
 * 第 i 个维度的数值标签色：textColors[i] → lineColors[i] → 中性色
 * （对齐 Flutter _colorFor isText=true 的回退链）。
 */
private fun colorForText(
    i: Int,
    lineColors: List<Color?>?,
    textColors: List<Color?>?,
    palette: LoyPalette,
): Color =
    textColors?.getOrNull(i) ?: colorForLine(i, lineColors, palette)

/** 数值文案：displayValues 缺省时用归一化值百分数取整（对齐 Flutter displayValue ?? 百分数）。 */
private fun displayValue(value: Float, override: String?): String =
    override ?: "${(value * 100).roundToInt()}"

/** 绘制 4 层同心 N 边形网格 + N 条轴线（淡灰，背景元素）。 */
private fun DrawScope.drawGridAndAxes(
    center: Offset,
    radius: Float,
    sides: Int,
    palette: LoyPalette,
) {
    val gridColor = palette.divider

    // 4 层同心 N 边形网格（25% / 50% / 75% / 100%）
    for (layer in 1..4) {
        val r = radius * layer / 4f
        val path = Path()
        for (i in 0 until sides) {
            val p = vertexAt(center, r, i, sides)
            if (i == 0) path.moveTo(p.x, p.y) else path.lineTo(p.x, p.y)
        }
        path.close()
        drawPath(path, color = gridColor, style = Stroke(width = 1f))
    }

    // N 条从中心到顶点的轴线
    for (i in 0 until sides) {
        val p = vertexAt(center, radius, i, sides)
        drawLine(color = gridColor, start = center, end = p, strokeWidth = 1f)
    }
}

/** 绘制数据多边形：填充 + 逐边渐变描边 + 顶点圆点。 */
private fun DrawScope.drawDataPolygon(
    center: Offset,
    radius: Float,
    sides: Int,
    values: List<Float>,
    lineColors: List<Color?>?,
    palette: LoyPalette,
) {
    // 顶点位置（normalizedValue 已由调用方归一化，clamp 防止极端值溢出网格）
    val positions = List(sides) { i ->
        vertexAt(center, radius * values[i].coerceIn(0f, 1f), i, sides)
    }

    // 数据多边形填充（中性色 10% 透明度）
    val dataPath = Path().apply {
        moveTo(positions[0].x, positions[0].y)
        for (i in 1 until sides) lineTo(positions[i].x, positions[i].y)
        close()
    }
    drawPath(dataPath, color = neutralColor(palette).copy(alpha = 0.10f))

    // 数据多边形边：按两端维度颜色线性渐变描边（对齐 Flutter ui.Gradient.linear + round cap）
    for (i in 0 until sides) {
        val p1 = positions[i]
        val p2 = positions[(i + 1) % sides]
        val c1 = colorForLine(i, lineColors, palette)
        val c2 = colorForLine((i + 1) % sides, lineColors, palette)
        drawLine(
            brush = Brush.linearGradient(colors = listOf(c1, c2), start = p1, end = p2),
            start = p1,
            end = p2,
            strokeWidth = 2f,
            cap = StrokeCap.Round,
        )
    }

    // 顶点圆点（对应维度颜色，强化顶点视觉）
    for (i in 0 until sides) {
        drawCircle(
            color = colorForLine(i, lineColors, palette),
            radius = 3f,
            center = positions[i],
        )
    }
}

/**
 * 绘制维度数值与名称。
 *
 * 数值放在 100% 网格顶点外侧（半径 1.08 倍），维度名称放在更外侧
 * （半径 1.38 倍），两者都完全在彩色数据区域之外，不压线。
 */
private fun DrawScope.drawRadarTexts(
    textMeasurer: TextMeasurer,
    center: Offset,
    radius: Float,
    sides: Int,
    labels: List<String>,
    values: List<Float>,
    displayValues: List<String>?,
    lineColors: List<Color?>?,
    textColors: List<Color?>?,
    palette: LoyPalette,
) {
    for (i in 0 until sides) {
        val valueColor = colorForText(i, lineColors, textColors, palette)

        // 数值：100% 网格顶点外侧，确保不落在任何数据图案上
        val valuePos = vertexAt(center, radius * 1.08f, i, sides)
        drawCenteredText(
            textMeasurer = textMeasurer,
            text = displayValue(values[i], displayValues?.getOrNull(i)),
            style = TextStyle(fontSize = Tokens.Text.TinySize, fontWeight = FontWeight.Bold, color = valueColor),
            center = valuePos,
        )

        // 维度名称：比数值更外侧，与数值拉开间距避免重叠
        val labelPos = vertexAt(center, radius * 1.38f, i, sides)
        drawCenteredText(
            textMeasurer = textMeasurer,
            text = labels[i],
            style = TextStyle(
                fontSize = Tokens.Text.TinySize,
                fontWeight = FontWeight.SemiBold,
                color = palette.textSecondary,
            ),
            center = labelPos,
        )
    }
}

/** 以 [center] 为中心绘制单行文本（水平/垂直居中）。 */
private fun DrawScope.drawCenteredText(
    textMeasurer: TextMeasurer,
    text: String,
    style: TextStyle,
    center: Offset,
) {
    val layout = textMeasurer.measure(AnnotatedString(text), style)
    drawText(
        layout,
        topLeft = Offset(
            center.x - layout.size.width / 2f,
            center.y - layout.size.height / 2f,
        ),
    )
}
