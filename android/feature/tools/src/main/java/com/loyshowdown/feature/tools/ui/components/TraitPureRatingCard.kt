package com.loyshowdown.feature.tools.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.TraitTierLabel
import com.loyshowdown.core.ui.components.TermRichText
import com.loyshowdown.core.ui.components.TraitIcon
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R

/**
 * 五档评级按钮行（**共享件**：ADR-408 AD-2 抽自特性评级板详情抽屉的改票按钮组）。
 *
 * 当前实际实现效果：
 * - 每档一个胶囊按钮，档位文案 = 服务端 `tier_labels` 下发（[labels]，客户端零自造）；
 * - 我的评级档 = 主色实底 + 白字加粗，其余 = 白底 + 分隔线边框（对齐 Web trait_rating_vote_*）；
 * - [enabled] = false（未登录 / 提交在途）时整行降透明且不可点。
 *
 * 两处消费：特性评级板详情抽屉（[TraitRatingSection] 的改票）与图鉴详情纯净评价卡
 * （[TraitPureRatingCard]）。两处同一交互形态，改一处即两处生效（L1-016 / L2-011）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TraitTierVoteRow(
    labels: List<TraitTierLabel>,
    myTier: Int?,
    enabled: Boolean,
    onVote: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        labels.forEach { label ->
            val isMine = myTier == label.tier
            Text(
                text = label.label,
                fontSize = Tokens.Text.CaptionSize,
                fontWeight = if (isMine) FontWeight.Bold else FontWeight.Normal,
                color = if (isMine) Color.White else LoyThemeColors.TextPrimary,
                modifier = Modifier
                    .alpha(if (enabled) 1f else 0.5f)
                    .clip(RoundedCornerShape(Tokens.Radius.Pill))
                    .background(if (isMine) LoyThemeColors.Primary else MaterialTheme.colorScheme.surface)
                    .border(
                        width = 1.5.dp,
                        color = if (isMine) LoyThemeColors.Primary else LoyThemeColors.Divider,
                        shape = RoundedCornerShape(Tokens.Radius.Pill),
                    )
                    .clickable(enabled = enabled) { onVote(label.tier) }
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs + 2.dp),
            )
        }
    }
}

/**
 * 纯净评价卡（ADR-130 指定评价卡；ADR-408 AD-2 图鉴详情特性行入口）。
 *
 * 当前实际实现效果（盲评口径）：
 * - 只评**当前特性**：卡内只有特性图标 + 名称 + 描述 + 五档按钮；
 * - **评前不展示他人分布 / 共识分 / 票数**（不新增泄漏面）——所以这里刻意不渲染分布条，
 *   评价成功后由宿主关闭卡片，图鉴特性行显示「我的评级：X」（服务端聚合照旧，零算法改动）；
 * - 提交中（[submitting]）按钮组禁用，防重复提交；可改票，以最后一次为准。
 *
 * @param traitName 当前特性名（图标解析 + 标题）
 * @param description 特性描述原文（可含 `<desc_id=N>` 术语标记，经 TermRichText 富渲染）
 * @param labels 服务端 tier_labels（档位文案单一真相源）
 * @param myTier 我的当前评级（改票时高亮当前档；null = 首评）
 * @param submitting 提交在途
 * @param onVote 点击某档（tier 5..1）
 * @param onDismiss 关闭卡片
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TraitPureRatingCard(
    traitName: String,
    description: String?,
    labels: List<TraitTierLabel>,
    myTier: Int?,
    submitting: Boolean,
    onVote: (Int) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg)
                .padding(bottom = Tokens.Spacing.Xxl),
            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                TraitIcon(traitName = traitName, size = 40.dp)
                Spacer(Modifier.width(Tokens.Spacing.Md))
                Text(
                    text = traitName,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = stringResource(R.string.pet_detail_close),
                    style = MaterialTheme.typography.labelMedium,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .clickable(onClick = onDismiss)
                        .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                )
            }
            if (!description.isNullOrBlank()) {
                TermRichText(
                    text = description,
                    style = MaterialTheme.typography.bodySmall.copy(color = LoyThemeColors.TextSecondary),
                )
            }
            // 盲评提示：只评价当前特性（控件说明，不引用位置措辞）。
            Text(
                text = stringResource(R.string.trait_pure_card_hint),
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextTertiary,
            )
            TraitTierVoteRow(
                labels = labels,
                myTier = myTier,
                enabled = !submitting && labels.isNotEmpty(),
                onVote = onVote,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
        }
    }
}
