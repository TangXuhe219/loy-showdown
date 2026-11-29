package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 统一的错误状态组件（B25 · ADR-238 波1 新增）。
 *
 * 此前各页错误态用 `EmptyState(icon = ErrorOutline)` 手拼，重试语义不统一、着色与普通空态混淆；
 * 本组件提供带重试动作的错误态默认形态（ADR-238 §4：错误态统一走本组件）。
 *
 * @param icon 图标，默认 [Icons.Outlined.ErrorOutline]
 * @param iconTint 图标着色，默认 [LoyThemeColors.Error]（与普通空态的 TextSecondary 区分）
 * @param title 主标题（如 "加载失败"）
 * @param subtitle 副标题（可选，如失败原因）
 * @param actionLabel 操作按钮文案（默认 null = 不显示按钮；传 "重试" 时配 [onAction]）
 * @param onAction 操作按钮回调
 * @param extraContent 附加内容槽（可选，渲染在副标题与操作按钮之间）
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）、L2-002（仅扩展，不改既有语义）
 */
@Composable
fun ErrorState(
    title: String,
    modifier: Modifier = Modifier,
    icon: ImageVector = Icons.Outlined.ErrorOutline,
    iconTint: Color = LoyThemeColors.Error,
    subtitle: String? = null,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
    extraContent: (@Composable () -> Unit)? = null,
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .padding(Tokens.Spacing.Xl),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        // 与 EmptyState 同构：FadeInContent 单 slot，需要内层 Column 垂直排列（防止重叠在同一位置）。
        FadeInContent {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = title,
                    tint = iconTint,
                    modifier = Modifier.size(48.dp),
                )

                Spacer(Modifier.height(Tokens.Spacing.Md))

                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    textAlign = TextAlign.Center,
                )

                if (subtitle != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodyMedium,
                        color = LoyThemeColors.TextSecondary,
                        textAlign = TextAlign.Center,
                    )
                }

                if (extraContent != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    extraContent()
                }

                if (actionLabel != null && onAction != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Lg))
                    Button(
                        onClick = onAction,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = LoyThemeColors.Primary,
                        ),
                        shape = androidx.compose.foundation.shape.RoundedCornerShape(Tokens.Radius.Pill),
                    ) {
                        Text(actionLabel)
                    }
                }
            }
        }
    }
}
