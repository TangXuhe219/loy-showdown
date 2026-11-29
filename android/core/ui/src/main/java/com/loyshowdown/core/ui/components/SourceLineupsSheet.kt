package com.loyshowdown.core.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.LineupSourceSummary
import com.loyshowdown.core.data.model.TeamCompositionEntry
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 来源阵容 / 隐私占位弹层（ADR-251 D3/D4；B31 · 2026-11-02 自 `PlazaLineupScreen` 抽到 `:core:ui`）。
 *
 * 为什么抽：广场「常见」与工具「数据 Hub」阵容行消费**同一契约**
 * （`/analytics/teams?include_sources=true` → `TeamCompositionEntry.sourceLineups` / `hasPublicSource`），
 * 两处各写一份即分叉（L2-011）；抽到共享层后两端行为同源（Web/Windows 为 `SourceLineupsModal` 同义）。
 *
 * 实际实现效果：
 * - 有公开来源：列出可点阵容行（标题 / 作者 / 复制 / 点赞）→ [onOpenLineup] 回传 lineup id；
 * - 无公开来源：只出一张**不可点**的隐私占位卡（形态级头像 + 说明），无作者 / 无详情（D4：
 *   没人公开过就不呈现完整配置）。
 *
 * ✅ 符合 L1-003（纯渲染）/ L2-011（单份实现）/ L1-007（令牌消费）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SourceLineupsSheet(
    entry: TeamCompositionEntry,
    onDismiss: () -> Unit,
    onOpenLineup: (String) -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg)
                .padding(bottom = Tokens.Spacing.Xl),
        ) {
            Text(
                text = "来源阵容",
                fontWeight = FontWeight.Bold,
                fontSize = Tokens.Text.TitleLargeSize,
                modifier = Modifier.padding(bottom = Tokens.Spacing.Md),
            )
            if (entry.sourceLineups.isNotEmpty()) {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                    items(entry.sourceLineups, key = { it.id }) { source ->
                        SourceLineupRow(source = source, onClick = { onOpenLineup(source.id) })
                    }
                }
            } else {
                Surface(
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                    color = MaterialTheme.colorScheme.surface,
                    tonalElevation = 0.dp,
                    shadowElevation = 1.dp,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                        PetAvatarRow(
                            members = entry.petNames.map { name ->
                                PetAvatarKey(petName = name, formName = null, formType = "default")
                            },
                            slotSize = 32.dp,
                        )
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                        Text(
                            text = "该阵容暂无公开分享",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                        )
                        Text(
                            text = "出于隐私保护，只有至少一名玩家公开分享过该阵容时，才能查看完整配置。",
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                }
            }
        }
    }
}

/** 来源阵容行（标题 + 作者 + 复制/点赞计数；点击跳广场详情）。 */
@Composable
private fun SourceLineupRow(source: LineupSourceSummary, onClick: () -> Unit) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Md),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 0.dp,
        shadowElevation = 1.dp,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(Tokens.Spacing.Md),
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = source.title,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "${source.authorName ?: "匿名用户"} · 复制 ${source.copyCount} · 点赞 ${source.likeCount}",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            Icon(
                Icons.Default.Search,
                contentDescription = null,
                tint = LoyThemeColors.TextTertiary,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}
