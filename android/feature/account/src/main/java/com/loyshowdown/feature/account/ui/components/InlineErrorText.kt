package com.loyshowdown.feature.account.ui.components

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Info
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 表单行内错误提示（Info 图标 + 错误色 bodySmall 文案）。
 *
 * 收敛说明（ADR-072 P2b）：此前 EmailBindScreen / ForgotPasswordScreen
 * 各持一份逐字相同的私有实现（违反 L2-011），现收编为模块内单一实现。
 */
@Composable
fun InlineErrorText(message: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Icon(
            imageVector = Icons.Default.Info,
            contentDescription = null,
            tint = LoyThemeColors.Error,
            modifier = Modifier.size(14.dp),
        )
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        Text(
            text = message,
            style = MaterialTheme.typography.bodySmall,
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.Error,
        )
    }
}
