package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.*
import androidx.compose.material3.windowsizeclass.WindowWidthSizeClass
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.isUnspecified
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 响应式布局工具 — 适配不同屏幕尺寸。
 *
 * 使用 WindowWidthSizeClass 判断屏幕宽度类别，提供自适应布局辅助。
 * - Compact（< 600dp）：手机竖屏，单列布局
 * - Medium（600~840dp）：平板竖屏/手机横屏，双列布局
 * - Expanded（> 840dp）：平板横屏/桌面，多列布局
 *
 * ✅ 符合 L3-005（响应式布局）
 */
object Responsive {

    /** 根据宽度类别返回列数。 */
    fun gridColumns(widthClass: WindowWidthSizeClass): Int = when (widthClass) {
        WindowWidthSizeClass.Compact -> 1
        WindowWidthSizeClass.Medium -> 2
        WindowWidthSizeClass.Expanded -> 3
        else -> 1
    }

    /** 根据宽度类别返回内容最大宽度。 */
    fun contentMaxWidth(widthClass: WindowWidthSizeClass): Dp = when (widthClass) {
        WindowWidthSizeClass.Compact -> Dp.Unspecified
        WindowWidthSizeClass.Medium -> 600.dp
        WindowWidthSizeClass.Expanded -> 840.dp
        else -> Dp.Unspecified
    }

    /** 根据宽度类别返回列表项的内边距。 */
    fun listPadding(widthClass: WindowWidthSizeClass): Dp = when (widthClass) {
        WindowWidthSizeClass.Compact -> 16.dp
        WindowWidthSizeClass.Medium -> 24.dp
        WindowWidthSizeClass.Expanded -> 32.dp
        else -> 16.dp
    }
}

/**
 * 自适应内容容器 — 在大屏幕上居中限制最大宽度。
 *
 * 用法:
 * AdaptiveContent(widthClass) { innerPadding ->
 *     // 内容
 * }
 */
@Composable
fun AdaptiveContent(
    widthClass: WindowWidthSizeClass,
    content: @Composable (PaddingValues) -> Unit,
) {
    val maxWidth = Responsive.contentMaxWidth(widthClass)
    val horizontalPadding = Responsive.listPadding(widthClass)

    BoxWithConstraints(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.TopCenter,
    ) {
        if (!maxWidth.isUnspecified) {
            Box(
                modifier = Modifier
                    .widthIn(max = maxWidth)
                    .fillMaxHeight()
                    .padding(horizontal = horizontalPadding),
            ) {
                content(PaddingValues(0.dp))
            }
        } else {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = horizontalPadding),
            ) {
                content(PaddingValues(0.dp))
            }
        }
    }
}

/**
 * 自适应网格 — 根据屏幕宽度自动调整列数。
 *
 * @param widthClass 屏幕宽度类别
 * @param itemCount 总项数
 * @param content 每项的内容
 */
@Composable
fun AdaptiveGrid(
    widthClass: WindowWidthSizeClass,
    itemCount: Int,
    content: @Composable (Int) -> Unit,
) {
    val columns = Responsive.gridColumns(widthClass)

    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        for (row in 0 until (itemCount + columns - 1) / columns) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                for (col in 0 until columns) {
                    val index = row * columns + col
                    if (index < itemCount) {
                        Box(modifier = Modifier.weight(1f)) {
                            content(index)
                        }
                    } else {
                        Spacer(modifier = Modifier.weight(1f))
                    }
                }
            }
        }
    }
}