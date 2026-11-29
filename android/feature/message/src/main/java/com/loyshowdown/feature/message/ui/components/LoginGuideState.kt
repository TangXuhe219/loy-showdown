package com.loyshowdown.feature.message.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 消息域未登录引导空态（ConversationListScreen / OfficialMessagesScreen 共用，L2-011 抽取）。
 *
 * 对齐 Flutter 参考端未登录形态（conversation_list_page 私信引导 / official_messages_page
 * `_LoginPrompt`：大图标 + 说明文案 + 「去登录」FilledButton）。
 * 图标 / 文案由调用方传入（私信页 mail_outline + 标题副标题；官方消息页 lock_outline +
 * 单行 message，各自与参考端一致）。
 *
 * @param icon 引导图标（私信 mail_outline / 官方消息 lock_outline）
 * @param title 主文案
 * @param subtitle 副文案（null = 不展示，官方消息页单行形态）
 * @param buttonText 登录按钮文案（「去登录」）
 * @param onLogin 点击登录（导航 login 路由）
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L2-011（公共逻辑抽取，禁止复制粘贴）
 */
@Composable
fun LoginGuideState(
    icon: ImageVector,
    title: String,
    buttonText: String,
    onLogin: () -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
) {
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            icon,
            contentDescription = null,
            modifier = Modifier.size(64.dp),
            tint = LoyThemeColors.TextTertiary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Lg))
        Text(
            text = title,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = LoyThemeColors.TextSecondary,
        )
        if (subtitle != null) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Xl))
        Button(
            onClick = onLogin,
            colors = ButtonDefaults.buttonColors(containerColor = LoyThemeColors.Primary),
        ) {
            Text(buttonText)
        }
    }
}
