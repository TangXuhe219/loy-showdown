package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.components.FadeInContent
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 统一的空状态 / 无结果占位组件。
 *
 * 所有列表页复用此组件，替代各页面不一致的内联实现。
 *
 * @param icon 空状态 Material Icons 向量图标
 * @param iconTint 图标着色，null 时使用 [LoyThemeColors.TextSecondary]
 * @param title 主标题（如 "暂无队伍"）
 * @param subtitle 副标题（可选，如 "点击上方按钮创建你的第一支队伍"）
 * @param actionLabel 操作按钮文案（可选，如 "重试"、"去创建"）
 * @param onAction 操作按钮回调（可选）
 * @param secondaryActionLabel 次级操作按钮文案（可选，与 [onSecondaryAction] 成对，
 *   用于「清除筛选 + 写文章」这类双动作空态）
 * @param onSecondaryAction 次级操作按钮回调（可选）
 * @param extraContent 附加内容槽（可选；渲染在副标题与操作按钮之间，如 ADR-129 图鉴
 *   未命中态的「你是不是要找」建议 chips 行。默认 null = 行为与接入前完全一致）
 *
 * ✅ 符合 L1-007（令牌化）、L2-011（组件复用）、L2-002（仅扩展，不改既有语义）
 */
@Composable
fun EmptyState(
    icon: ImageVector,
    title: String,
    subtitle: String? = null,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
    secondaryActionLabel: String? = null,
    onSecondaryAction: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    iconTint: Color = LoyThemeColors.TextSecondary,
    extraContent: (@Composable () -> Unit)? = null,
) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .padding(Tokens.Spacing.Xl),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        // FadeInContent 的内容是单一 slot，直接放置多个并列 Composable 会重叠在同一位置；
        // 必须用 Column 包裹使其垂直排列（含图标/标题/副标题/按钮）。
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

                // 附加内容槽（ADR-129 图鉴未命中态：建议 chips 行，渲染在副标题与操作按钮之间）。
                // 默认 null = 行为与接入前完全一致（既有调用点无需改动）。
                if (extraContent != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Md))
                    extraContent()
                }

                if (actionLabel != null && onAction != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Lg))
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (secondaryActionLabel != null && onSecondaryAction != null) {
                            OutlinedButton(
                                onClick = onSecondaryAction,
                                shape = androidx.compose.foundation.shape.RoundedCornerShape(Tokens.Radius.Pill),
                            ) {
                                Text(secondaryActionLabel)
                            }
                        }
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
                } else if (secondaryActionLabel != null && onSecondaryAction != null) {
                    Spacer(Modifier.height(Tokens.Spacing.Lg))
                    OutlinedButton(
                        onClick = onSecondaryAction,
                        shape = androidx.compose.foundation.shape.RoundedCornerShape(Tokens.Radius.Pill),
                    ) {
                        Text(secondaryActionLabel)
                    }
                }
            }
        }
    }
}