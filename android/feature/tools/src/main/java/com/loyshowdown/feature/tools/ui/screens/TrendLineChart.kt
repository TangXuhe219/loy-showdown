package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** 折线序列（values 与 X 轴点等长；null = 断点不连线，不补零）。 */
data class TrendSeries(val values: List<Int?>, val color: Color, val dashed: Boolean = false)

/**
 * 通用趋势折线图（ADR-133 P4/P6 图表体系）—— Canvas 自绘，Y 轴固定 0~100。
 *
 * 实际实现效果：多序列折线（实线/虚线区分），网格 0/50/100；容器高度固定、宽度随
 * 父布局——切换 7d/30d/赛季粒度只换序列内容，图表位置尺寸不变（用户口径）。
 * 环境指数分数波动图与精灵梯度变化图共用本组件（L2-011 禁复制粘贴）。
 */
@Composable
fun TrendLineChart(
    series: List<TrendSeries>,
    modifier: Modifier = Modifier,
    height: Dp = 110.dp,
) {
    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(height),
    ) {
        val w = size.width
        val h = size.height
        val pad = 6f
        // 网格（0/50/100）。
        listOf(0f, 0.5f, 1f).forEach { f ->
            val y = pad + (h - 2 * pad) * (1 - f)
            drawLine(
                color = Color.LightGray.copy(alpha = 0.4f),
                start = androidx.compose.ui.geometry.Offset(0f, y),
                end = androidx.compose.ui.geometry.Offset(w, y),
                strokeWidth = 1f,
            )
        }
        val n = series.firstOrNull()?.values?.size ?: 0
        if (n < 2) return@Canvas
        val xOf = { i: Int -> (w * i) / (n - 1).toFloat() }
        val yOf = { v: Int -> pad + (h - 2 * pad) * (1 - v.coerceIn(0, 100) / 100f) }

        fun polyline(values: List<Int?>, color: Color, dashed: Boolean) {
            val path = Path()
            var open = false
            values.forEachIndexed { i, v ->
                if (v == null) {
                    open = false
                    return@forEachIndexed
                }
                val x = xOf(i)
                val y = yOf(v)
                if (open) {
                    path.lineTo(x, y)
                } else {
                    path.moveTo(x, y)
                    open = true
                }
            }
            if (dashed) {
                drawPath(
                    path,
                    color = color,
                    style = Stroke(
                        width = 2.5f,
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 8f)),
                    ),
                )
            } else {
                drawPath(path, color = color, style = Stroke(width = 3f))
            }
        }
        clipRect {
            series.forEach { polyline(it.values, it.color, it.dashed) }
        }
    }
}
