package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 模块占位页 —— 尚未迁移到 Android 的 Flutter 功能模块统一展示。
 *
 * [TODO] 标注待迁移模块，后续按迭代逐个实现替换。
 *
 * ✅ 符合 L1-014（未完成功能显式标注）、L1-007（令牌化）
 */
@Composable
fun PlaceholderSection(
    title: String,
    description: String = "该模块正在迁移中，敬请期待",
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(Tokens.Spacing.Xl),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = "…",
            style = MaterialTheme.typography.displaySmall,
        )
        Spacer(Modifier.height(Tokens.Spacing.Md))
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Text(
            text = description,
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextSecondary,
            textAlign = TextAlign.Center,
        )
    }
}
