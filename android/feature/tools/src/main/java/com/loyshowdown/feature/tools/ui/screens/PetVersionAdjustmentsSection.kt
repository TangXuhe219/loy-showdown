package com.loyshowdown.feature.tools.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.viewmodel.PetVersionAdjustmentsViewModel

/**
 * 精灵详情页「版本调整」区块（ADR-056，对齐 Web PetVersionAdjustmentsSection）。
 *
 * 呈现口径（用户拍板，与 Web 同语义）：
 * ① 技能条目分散：技能改动条目按学习面归属分散——本精灵能学该技能（既有或公告新增）
 *    即呈现；skillNames 由调用方传入（Android 取当前形态技能池，粒度为形态级）；
 * ② 精灵级汇总：同精灵多形态条目汇总一个列表，完全相同的改动合并一行 + 形态并列备注；
 * ③ 分层呈现（§十三）：赛季段（S{ id } 赛季名）→ 批次引用（标题可跳公告原文）→ 条目。
 *
 * 无相关条目时整块不渲染。
 *
 * ✅ 符合 L1-003（仅渲染，分组/聚合在 PatchEntriesUi.kt 纯函数）、L1-007（令牌化）
 */
@Composable
fun PetVersionAdjustmentsSection(
    formNames: Set<String>,
    skillNames: Set<String>,
    viewModel: PetVersionAdjustmentsViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val matched = remember(uiState.entries, formNames, skillNames) {
        uiState.entries.filter { entryMatches(it, formNames, skillNames) }
    }
    val seasons = remember(matched) { groupForDisplay(matched) }
    if (seasons.isEmpty()) return
    val uriHandler = LocalUriHandler.current

    Card(
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Md),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Text(
                text = "版本调整",
                fontSize = Tokens.Text.TitleTabSize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.Primary,
                letterSpacing = Tokens.Text.LetterSpacing.Title,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            for (season in seasons) {
                // 赛季分段头（S{ id } 赛季名）。
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = season.seasonId?.let { "S$it" } ?: "未归属赛季",
                        fontSize = Tokens.Text.TitleMediumSize,
                        fontWeight = FontWeight.Bold,
                        color = LoyThemeColors.Primary,
                    )
                    if (!season.seasonName.isNullOrEmpty()) {
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = season.seasonName,
                            fontSize = Tokens.Text.BodySecondarySize,
                            fontWeight = FontWeight.SemiBold,
                            color = LoyThemeColors.TextPrimary,
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                for (batch in season.batches) {
                    // 批次引用头（有原文外链时可点击跳转）。
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        val hasLink = batch.sourceUrl.isNotEmpty()
                        Text(
                            text = batch.noteTitle.ifEmpty { batch.version },
                            fontSize = Tokens.Text.BodySecondarySize,
                            fontWeight = FontWeight.SemiBold,
                            color = if (hasLink) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
                            modifier = if (hasLink) {
                                Modifier.clickable { runCatching { uriHandler.openUri(batch.sourceUrl) } }
                            } else {
                                Modifier
                            },
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = "${batch.date} ${batch.version}",
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    groupPatchByVersion(batch.entries).forEach { vg ->
                        vg.rows.forEach { row ->
                            PatchEntryRowView(row = row)
                        }
                    }
                    Spacer(Modifier.height(Tokens.Spacing.Sm))
                }
            }
        }
    }
}
