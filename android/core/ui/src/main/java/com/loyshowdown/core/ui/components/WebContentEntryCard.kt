package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.LocalOffer
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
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
 * 内容页入口卡：原生页 → 薄壳 Web 内容页（WebShellActivity）的统一入口样式。
 *
 * 背景（ADR-385 §6.8）：内容页唯一实现 = `web-app`，Android 只是宿主壳。图鉴标签 /
 * 引用卡 / 完整评论页（ADR-463 S3）已落在 Web，Android 不另写一份 Compose UI；原生
 * 精灵/技能详情页只提供入口，经 `WebShellActivity.createBundledIntent` 打开同一页。
 *
 * 与 `/coins` 入口同口径：文案说明「网页版」，避免用户以为是原生二级页。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L2-011（组件复用）、ADR-385 §6.8
 */
@Composable
fun WebContentEntryCard(
    title: String,
    subtitle: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector = Icons.Filled.LocalOffer,
) {
    Surface(
        onClick = onClick,
        modifier = modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Row(
            modifier = Modifier.padding(Tokens.Spacing.Md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                icon,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(20.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = Tokens.Text.LetterSpacing.Title,
                    color = LoyThemeColors.TextPrimary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Chip))
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            Icon(
                Icons.Filled.ChevronRight,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
            )
        }
    }
}
