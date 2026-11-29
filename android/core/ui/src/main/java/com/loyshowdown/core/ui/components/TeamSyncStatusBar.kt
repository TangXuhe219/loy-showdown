package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import com.loyshowdown.core.common.utils.formatIsoTime
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 阵容云同步状态栏（ADR-186：自动同步只读呈现，无操作入口）。
 *
 * B2（2026-10-27）从 `TeamListScreen` 的私有实现上移为共享组件：队伍页与
 * 队伍 Hub「阵容配置」Tab（PartyHub）两处消费，消除第二份逐字拷贝（L2-011）。
 *
 * @param lastSyncAt 最近一次成功同步时间（ISO8601；null/空 = 尚未同步）
 * @param inProgress 同步进行中（true 时尾部转圈、文案「同步中…」）
 */
@Composable
fun TeamSyncStatusBar(
    lastSyncAt: String?,
    inProgress: Boolean,
    modifier: Modifier = Modifier,
) {
    // 对齐 Web 同步状态条：HarmonyCard 16dp 圆角 + 卡片阴影 + 10/14 内边距
    //（此前 Surface 8dp 圆角无阴影，与队伍卡不同图层级）。
    LoyCard(
        variant = LoyCardVariant.Elevated,
        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = if (inProgress) Icons.Filled.Sync else Icons.Outlined.Cloud,
                contentDescription = null,
                tint = LoyThemeColors.Primary,
                modifier = Modifier.size(20.dp),
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "阵容自动同步",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = when {
                        inProgress -> "同步中…"
                        lastSyncAt.isNullOrBlank() -> "尚未同步（登录且联网后自动进行）"
                        else -> "最近同步：${formatSyncTime(lastSyncAt)}"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            if (inProgress) {
                CircularProgressIndicator(
                    modifier = Modifier.size(16.dp),
                    strokeWidth = 2.dp,
                    color = LoyThemeColors.Primary,
                )
            }
        }
    }
}

/** 格式化同步时间（ISO8601 → 统一 `yyyy年MM月dd日 HH:mm`；解析失败原样返回）。 */
fun formatSyncTime(iso: String): String = formatIsoTime(iso)
