package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.components.HarmonyCard
import com.loyshowdown.core.ui.components.TypeIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.TypeChartViewModel

/**
 * 属性环境指数分区（ADR-133 P3/P4）—— 属性克制表页第三分区。
 *
 * 实际实现效果：
 * - 时间分段（赛季/7天/1个月）+ 样本标注（上场口径 · 高段位加权）+ 双指数排序切换；
 * - 18 单属性排行行：属性图标 + 压制/联防两分 + 使用率代表精灵名条（Android 以名条
 *   呈现，头像归 Web/Windows——呈现差异非口径差异）；
 * - 点行展开分数波动折线图（Canvas 自绘：压制实线 + 联防虚线；7d/30d=日点、
 *   season=周点，容器尺寸固定不随粒度跳位）；
 * - 样本闸（拍板 4）：sufficient=false 整区不渲染，无灰显参考值。
 *
 * ✅ 符合 L1-003（UI 纯渲染）/ L1-007（令牌取色）/ L2-017（数据经 ViewModel）
 */
@Composable
fun TypeMetaSection(
    state: TypeChartViewModel.MetaUiState,
    onSwitchRange: (String) -> Unit,
    onToggleExpand: (String) -> Unit,
) {
    if (!state.sufficient || state.rows.isEmpty()) return
    var sortKey by remember { mutableStateOf("pressure") }
    val rows = remember(state.rows, sortKey) {
        if (sortKey == "pressure") state.rows.sortedByDescending { it.pressureScore }
        else state.rows.sortedByDescending { it.counterScore }
    }
    val granularity = if (state.timeRange == "season") "周" else "日"

    HarmonyCard(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Sm)) {
            // 头部：标题 + 样本 + 时间分段
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "环境指数",
                    fontSize = Tokens.Text.TitleTabSize,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = "样本 ${state.sampleGames} 场 · 上场口径 · 高段位",
                    fontSize = Tokens.Text.CaptionSize,
                    letterSpacing = Tokens.Text.LetterSpacing.Body,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Row {
                listOf("season" to "赛季", "7d" to "7天", "30d" to "1个月").forEach { (key, label) ->
                    val active = state.timeRange == key
                    Text(
                        text = label,
                        fontSize = Tokens.Text.CaptionSize,
                        fontWeight = if (active) FontWeight.Bold else FontWeight.Normal,
                        letterSpacing = Tokens.Text.LetterSpacing.Body,
                        color = if (active) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { onSwitchRange(key) }
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                    )
                }
                Spacer(Modifier.weight(1f))
                listOf("pressure" to "压制", "counter" to "联防").forEach { (key, label) ->
                    val active = sortKey == key
                    Text(
                        text = label,
                        fontSize = Tokens.Text.CaptionSize,
                        fontWeight = if (active) FontWeight.Bold else FontWeight.Normal,
                        letterSpacing = Tokens.Text.LetterSpacing.Body,
                        color = if (active) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { sortKey = key }
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))

            // 排行行（点行展开波动图）
            rows.forEach { row ->
                val zh = Tokens.Type.zhNames[row.type] ?: row.type
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .clickable { onToggleExpand(row.type) }
                        .padding(vertical = Tokens.Spacing.Xs),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        TypeIcon(type = row.type, zhName = zh, size = 18.dp)
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        Text(
                            text = zh,
                            fontSize = Tokens.Text.CaptionSize,
                            letterSpacing = Tokens.Text.LetterSpacing.Body,
                            color = LoyThemeColors.TextPrimary,
                            modifier = Modifier.width(44.dp),
                        )
                        Text(
                            text = "${row.pressureScore}",
                            fontSize = Tokens.Text.CaptionSize,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = Tokens.Text.LetterSpacing.Body,
                            color = LoyThemeColors.Primary,
                            modifier = Modifier.width(36.dp),
                        )
                        Text(
                            text = "${row.counterScore}",
                            fontSize = Tokens.Text.CaptionSize,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = Tokens.Text.LetterSpacing.Body,
                            color = LoyThemeColors.Success,
                            modifier = Modifier.width(36.dp),
                        )
                        Text(
                            text = row.representatives.joinToString("  ") { "${it.name}×${it.count}" },
                            fontSize = Tokens.Text.CaptionSize,
                            letterSpacing = Tokens.Text.LetterSpacing.Body,
                            color = LoyThemeColors.TextTertiary,
                            maxLines = 1,
                        )
                    }
                    if (state.expandedType == row.type) {
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        Text(
                            text = "${zh} 分数波动（${granularity}粒度 · 随环境涨落）",
                            fontSize = Tokens.Text.CaptionSize,
                            letterSpacing = Tokens.Text.LetterSpacing.Body,
                            color = LoyThemeColors.TextSecondary,
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        MetaTrendChart(
                            buckets = state.series,
                            type = row.type,
                            pressureColor = LoyThemeColors.Primary,
                            counterColor = LoyThemeColors.Success,
                        )
                        // 潜力栏（P5 方向 c）：六维门槛已在 VM 过滤；空 = 如实留空。
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        Text(
                            text = "潜力（高联防 × 低使用 · 六维综合 ≥40）",
                            fontSize = Tokens.Text.CaptionSize,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = Tokens.Text.LetterSpacing.Body,
                            color = LoyThemeColors.TextSecondary,
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        Text(
                            text = if (row.potential.isEmpty()) {
                                "暂无达门槛的潜力候选"
                            } else {
                                row.potential.joinToString("   ") {
                                    "${it.name} ${String.format(java.util.Locale.US, "%.0f", it.potentialRaw)}"
                                }
                            },
                            fontSize = Tokens.Text.CaptionSize,
                            letterSpacing = Tokens.Text.LetterSpacing.Body,
                            color = if (row.potential.isEmpty()) {
                                LoyThemeColors.TextTertiary
                            } else {
                                LoyThemeColors.TextPrimary
                            },
                        )
                    }
                }
            }
        }
    }
}

/**
 * 分数波动折线图（Canvas 自绘，ADR-133 P4）：压制实线 + 联防虚线，Y 轴固定 0~100；
 * 空序列渲染空框占位（尺寸不随数据跳位）。
 */
@Composable
private fun MetaTrendChart(
    buckets: List<TypeChartViewModel.MetaBucket>,
    type: String,
    pressureColor: Color,
    counterColor: Color,
) {
    // 绘制下沉共享 TrendLineChart（ADR-133 P4/P6 图表体系复用，L2-011）。
    TrendLineChart(
        series = listOf(
            TrendSeries(buckets.map { it.pressure[type] }, pressureColor, dashed = false),
            TrendSeries(buckets.map { it.counter[type] }, counterColor, dashed = true),
        ),
    )
}
