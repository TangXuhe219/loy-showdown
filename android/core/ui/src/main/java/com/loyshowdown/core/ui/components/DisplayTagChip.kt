package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 展示型标签 Chip（非交互式 `#文字` 带底色）。
 *
 * 用于卡片内容区域的标签展示，不可点击、无选中态。
 *
 * 实际实现效果：
 * - 背景：LoyThemeColors.SurfaceSecondaryStrong（5% 黑）
 * - 圆角：Tokens.Radius.Sm（4dp）
 * - 内边距：水平 4dp / 垂直 2dp
 * - 文本：`#标签名`，bodyMedium 字号，TextSecondary 颜色
 *
 * 使用方式：
 * ```kotlin
 * DisplayTagChip(label = "PVP")
 * ```
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun DisplayTagChip(
    label: String,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .background(
                color = LoyThemeColors.SurfaceSecondaryStrong,
                shape = RoundedCornerShape(Tokens.Radius.Sm),
            )
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = "#$label",
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.TextSecondary,
        )
    }
}

/**
 * 展示型标签列表（多个 [DisplayTagChip] 的横向排列）。
 *
 * 用于卡片中展示多个标签，超出宽度可横向滚动。
 * 空列表时返回空布局。
 *
 * 使用方式：
 * ```kotlin
 * DisplayTagList(tags = listOf("PVP", "速攻", "原创"))
 * ```
 */
@Composable
fun DisplayTagList(
    tags: List<String>,
    modifier: Modifier = Modifier,
    horizontalArrangement: Arrangement.Horizontal = Arrangement.spacedBy(Tokens.Spacing.Xs),
    contentPadding: PaddingValues = PaddingValues(0.dp),
) {
    if (tags.isEmpty()) return

    LazyRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = horizontalArrangement,
        contentPadding = contentPadding,
    ) {
        items(tags) { tag ->
            DisplayTagChip(label = tag)
        }
    }
}