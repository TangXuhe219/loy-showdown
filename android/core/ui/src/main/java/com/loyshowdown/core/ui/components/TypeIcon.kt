package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.SubcomposeAsyncImage
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 属性图标组件。
 *
 * 加载优先级：
 * 1. assets 预置 webp：`icons/type/large/{type}.webp`（18 个属性图标）
 * 2. 加载失败 → 属性色圆底 + 属性中文名首字（颜色取自 [Tokens.Type.fromName]，符合 3 色约束中
 *    「属性色仅用于数据可视化/属性标识」）
 *
 * 加载占位（2026-08-28）：loading 状态不再渲染可见圆形占位（原 `color.copy(alpha=0.3f)`
 * 圆块会在列表滚动/初始加载时闪现「小圆圈」，视觉突兀）；改为透明占位，仅在真正失败时
 * 才显示属性色回退。
 *
 * [type] 为属性英文名（如 "fire"、"water"），[zhName] 为属性中文名（如 "火"、"水"）。
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）
 */
@Composable
fun TypeIcon(
    type: String,
    zhName: String,
    size: Dp = 20.dp,
    modifier: Modifier = Modifier,
) {
    val assetPath = "icons/type/large/$type.webp"

    Box(
        modifier = modifier.size(size),
        contentAlignment = Alignment.Center,
    ) {
        SubcomposeAsyncImage(
            model = assetPath,
            contentDescription = zhName,
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(size),
            error = {
                TypeIconFallback(type = type, zhName = zhName, size = size)
            },
            loading = {
                // 透明占位：避免列表滚动时闪现「小圆圈」
                Box(modifier = Modifier.size(size))
            },
        )
    }
}

/** 属性图标回退：属性色圆底 + 中文首字（属性色取自令牌，仅数据可视化场景）。 */
@Composable
private fun TypeIconFallback(
    type: String,
    zhName: String,
    size: Dp,
) {
    val color = Tokens.Type.fromName(type)
    Box(
        modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(color.copy(alpha = 0.18f))
            .border(width = (size.value * 0.08f).dp, color = color, shape = CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = zhName.take(1),
            color = color,
            fontSize = (size.value * 0.5f).sp,
            fontWeight = FontWeight.Bold,
        )
    }
}

/**
 * 属性展示（图标 + 中文名，横向居中排列）。
 *
 * 对齐 UI 规范 3.3「属性展示铁律」的两种允许模式之一（图标+文字）：
 * 图标 [iconSize] 默认 16dp（图标+文字并排标准），紧凑场景可传最小 14dp；
 * 文字 12sp w500 次级色。禁止纯文字属性标签（TypeChip 已废弃，不得新增引用）。
 *
 * [type] 为属性英文名（如 "fire"），中文名经 [Tokens.Type.zhNames] 映射（缺省回退原值）。
 */
@Composable
fun TypeIconWithLabel(
    type: String,
    modifier: Modifier = Modifier,
    iconSize: Dp = 16.dp,
) {
    val zhName = Tokens.Type.zhNames[type.lowercase()] ?: type
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TypeIcon(type = type, zhName = zhName, size = iconSize)
        Spacer(Modifier.width(Tokens.Spacing.Chip))
        Text(
            text = zhName,
            fontSize = Tokens.Text.LabelMediumSize,
            fontWeight = FontWeight.W500,
            color = LoyThemeColors.TextSecondary,
        )
    }
}
