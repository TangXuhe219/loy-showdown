package com.loyshowdown.feature.tools.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R

/**
 * 搜索未命中「校准块」（ADR-129 · D4 建议 / D5 指认）——**跨搜索面共享组件**（Android 侧）。
 *
 * 用途：凡「能搜精灵」的主要搜索面，零命中时给出同一套校准入口（用户 2026-10-17 口径
 * 「扩展到所有能搜索精灵的主要窗口」）：
 * - 图鉴列表页（`PetListScreen`，家族级全量空态）；
 * - 工具页全局搜索（`ToolsHubScreen`，精灵分区零命中 → [PetAliasCalibrationRow]）。
 *
 * 与 Web `components/PetAliasCalibration.tsx` 同名同义（L1-012 跨端契约）：
 * 建议 chips（`SearchCore.suggestNames`）+ 指认 CTA（`R.string.pet_list_alias_claim_cta`）+
 * 选靶弹层由调用方以 `PetSelectSheet` 接入。
 *
 * ✅ 符合 L2-011（跨页复用，禁止复制粘贴）、L1-016（校准入口单点收敛）
 */

/**
 * 建议 chips 行（「你是不是要找」）：无建议 → 整行不渲染（与接入前空态视觉一致）。
 * 点击 = 把搜索词换成该名字（由调用方决定落地方式）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PetAliasSuggestionChips(
    suggestions: List<String>,
    onPickSuggestion: (String) -> Unit,
) {
    if (suggestions.isEmpty()) return
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            text = stringResource(R.string.pet_list_alias_suggest_label),
            fontSize = Tokens.Text.CaptionSize,
            color = LoyThemeColors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm, Alignment.CenterHorizontally),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        ) {
            suggestions.forEach { name ->
                Surface(
                    onClick = { onPickSuggestion(name) },
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                    color = LoyThemeColors.Primary.copy(alpha = 0.10f),
                    border = BorderStroke(1.dp, LoyThemeColors.Primary.copy(alpha = 0.35f)),
                ) {
                    Text(
                        text = name,
                        fontSize = Tokens.Text.CaptionSize,
                        fontWeight = FontWeight.SemiBold,
                        color = LoyThemeColors.Primary,
                        modifier = Modifier.padding(
                            horizontal = Tokens.Spacing.Sm,
                            vertical = Tokens.Spacing.Chip,
                        ),
                    )
                }
            }
        }
    }
}

/**
 * 图鉴页专用：全量空态（图标 + 文案 + 建议 chips + 指认 CTA）。
 *
 * 与 Web `PetSearchEmptyState`（空态外壳 + 共享校准块）同形；文案键沿用 `pet_list_*`
 * （跨端同一套 i18n 语义）。
 */
@Composable
fun AliasEmptyState(
    query: String,
    suggestions: List<String>,
    onPickSuggestion: (String) -> Unit,
    onClaimClick: () -> Unit,
) {
    // 建议行槽（无建议 → null，整行不渲染，与接入前空态视觉一致）
    val suggestSlot: (@Composable () -> Unit)? = if (suggestions.isEmpty()) {
        null
    } else {
        { PetAliasSuggestionChips(suggestions, onPickSuggestion) }
    }
    EmptyState(
        icon = Icons.Filled.Search,
        title = stringResource(R.string.pet_list_no_match),
        subtitle = stringResource(R.string.pet_list_no_match_hint),
        actionLabel = stringResource(R.string.pet_list_alias_claim_cta, query),
        onAction = onClaimClick,
        extraContent = suggestSlot,
    )
}

/**
 * 工具页专用：精灵分区零命中时嵌在结果列表里的紧凑校准行
 * （建议 chips + 指认按钮；三分区全空时调用方可改用 [AliasEmptyState]）。
 */
@Composable
fun PetAliasCalibrationRow(
    query: String,
    suggestions: List<String>,
    onPickSuggestion: (String) -> Unit,
    onClaimClick: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Sm),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        PetAliasSuggestionChips(suggestions, onPickSuggestion)
        if (query.isNotBlank()) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = stringResource(R.string.pet_list_alias_claim_cta, query),
                fontSize = Tokens.Text.CaptionSize,
                fontWeight = FontWeight.SemiBold,
                color = LoyThemeColors.Primary,
                modifier = Modifier
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
            )
        }
    }
}
