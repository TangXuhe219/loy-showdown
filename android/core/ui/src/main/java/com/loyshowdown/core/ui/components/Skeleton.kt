package com.loyshowdown.core.ui.components

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.LocalLoyMotion
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 骨架屏单块占位（加载状态 shimmer 动画）。
 *
 * 实际实现效果：
 * - 移动渐变高光（shimmer），从左到右循环扫描模拟光泽流动
 * - 颜色取自 LoyThemeColors.SurfaceSecondaryStrong，自动适配主题
 * - 圆角默认 4dp（Tokens.Radius.Sm）
 * - 动画时长取当前动效档（LocalLoyMotion.slow，基准 500ms）
 *
 * 使用方式：
 * ```kotlin
 * Skeleton(width = 100.dp, height = 16.dp)           // 单条文本占位
 * Skeleton(width = Dp.Unspecified, height = 24.dp)    // 一行占位（fillMaxWidth）
 * Skeleton.circle(diameter = 48.dp)                   // 圆形占位（头像）
 * ```
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun Skeleton(
    modifier: Modifier = Modifier,
    width: Dp = Dp.Unspecified,
    height: Dp = 16.dp,
    borderRadius: Dp = Tokens.Radius.Sm,
) {
    val transition = rememberInfiniteTransition(label = "skeleton")
    val shimmerOffset by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            // 动效档（ADR-274 A9）：0 = 关闭动效，无限脉冲最小 1ms 避免 Animatable 报错
            animation = tween(durationMillis = LocalLoyMotion.current.slow.coerceAtLeast(1)),
            repeatMode = RepeatMode.Restart,
        ),
        label = "shimmerOffset",
    )

    val brush = Brush.linearGradient(
        colors = listOf(
            LoyThemeColors.SurfaceSecondaryStrong.copy(alpha = 0.3f),
            LoyThemeColors.SurfaceSecondaryStrong.copy(alpha = 0.7f),
            LoyThemeColors.SurfaceSecondaryStrong.copy(alpha = 0.3f),
        ),
        start = Offset(shimmerOffset * 2000f - 1000f, 0f),
        end = Offset(shimmerOffset * 2000f + 1000f, 0f),
    )

    Box(
        modifier = modifier
            .then(
                if (width != Dp.Unspecified) {
                    Modifier.size(width, height)
                } else {
                    // width 未指定 = 通栏行条（fillMaxWidth + height）。
                    // 2026-10-30 修复：旧实现 `Modifier.size(height)` 是边长=height 的**方块**，
                    // 使 `Skeleton(height = 12.dp)` 式「一行占位」调用渲染成小方块而非行条
                    // （文档早已承诺 fillMaxWidth 行条语义，实现未跟上）。
                    Modifier.fillMaxWidth().height(height)
                },
            )
            .clip(RoundedCornerShape(borderRadius))
            .background(brush),
    )
}

/**
 * 圆形骨架屏占位（用于头像等），带 shimmer 流动渐变效果。
 *
 * ```kotlin
 * SkeletonCircle(diameter = 48.dp)
 * ```
 */
@Composable
fun SkeletonCircle(
    diameter: Dp,
    modifier: Modifier = Modifier,
) {
    val transition = rememberInfiniteTransition(label = "skeletonCircle")
    val shimmerOffset by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            // 动效档（ADR-274 A9）：0 = 关闭动效，无限脉冲最小 1ms 避免 Animatable 报错
            animation = tween(durationMillis = LocalLoyMotion.current.slow.coerceAtLeast(1)),
            repeatMode = RepeatMode.Restart,
        ),
        label = "shimmerCircleOffset",
    )

    val brush = Brush.linearGradient(
        colors = listOf(
            LoyThemeColors.SurfaceSecondaryStrong.copy(alpha = 0.3f),
            LoyThemeColors.SurfaceSecondaryStrong.copy(alpha = 0.7f),
            LoyThemeColors.SurfaceSecondaryStrong.copy(alpha = 0.3f),
        ),
        start = Offset(shimmerOffset * 2000f - 1000f, 0f),
        end = Offset(shimmerOffset * 2000f + 1000f, 0f),
    )

    Box(
        modifier = modifier
            .size(diameter)
            .clip(CircleShape)
            .background(brush),
    )
}