package com.loyshowdown.feature.message.ui.components

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.message.R

/**
 * 列表底部计数文案（「共 N 条」式分页加载提示）。
 *
 * 收敛说明（ADR-072 P2c）：此前 LikesReceivedScreen / NewFollowersScreen
 * 各持一份逐字相同的私有实现（违反 L2-011），现收编为模块内单一实现。
 */
@Composable
fun ListFooter(count: Int, suffix: String) {
    Text(
        text = stringResource(R.string.list_footer_count, count, suffix),
        style = MaterialTheme.typography.bodySmall,
        color = LoyThemeColors.TextTertiary,
        textAlign = TextAlign.Center,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Lg),
    )
}
