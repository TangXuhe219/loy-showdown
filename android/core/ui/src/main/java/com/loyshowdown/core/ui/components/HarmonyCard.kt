package com.loyshowdown.core.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 静态匀色卡容器（对齐 Flutter HarmonyUtilityCard 的非点击形态）。
 *
 * 收敛说明（ADR-072）：此前 AnalyticsScreen / PetDataDetailScreen 各持一份逐字复制的
 * 私有 HarmonyCard（shadow 4.dp + RoundedCornerShape(16.dp) 字面量，违反 L2-011）；
 * 现收编为本组件，阴影/圆角与 [UtilityCard] 同源（Tokens.Shadows.Md / Tokens.Radius.Xl，
 * 2026-08-31 对齐检查表 U4 确立的令牌档）。可点击形态用 [UtilityCard]。
 *
 * 调用方负责 `fillMaxWidth` / `heightIn` 等外层修饰。
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（抽取公共组件，禁止复制粘贴）
 */
@Composable
fun HarmonyCard(
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(Tokens.Spacing.Lg),
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        modifier = modifier.shadow(
            elevation = Tokens.Shadows.MdOffset,
            shape = RoundedCornerShape(Tokens.Radius.Xl),
            ambientColor = Color.Black.copy(alpha = Tokens.Shadows.MdAlpha),
            spotColor = Color.Black.copy(alpha = Tokens.Shadows.MdAlpha),
        ),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
        // 2026-10-27（ADR-201 D1）：描边优先（Web standard = 1px border + 浅影）。
        border = BorderStroke(1.dp, LoyThemeColors.Divider),
    ) {
        Column(modifier = Modifier.padding(contentPadding), content = content)
    }
}
