package com.loyshowdown.core.ui.components

import androidx.compose.foundation.clickable
import com.loyshowdown.core.common.utils.formatIsoTime
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.data.model.SharedPetBuild
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 精灵培养投稿广场卡片（对齐 Flutter lib/widgets/pet_build_share_card.dart）。
 *
 * 视觉规范（对齐 Flutter，参照 SharedLineupCard 模式适配单精灵场景）：
 * - 第 1 行：作者头像 + 用户名 + 发布时间
 * - 第 2 行：标题（1 行，粗体）
 * - 第 3 行：描述正文（最多 2 行）+ 标签（"#文字" 带底色，同字号同一区域）
 * - 第 4 行：精灵名称 + 属性 TypeIcon（从 [SharedPetBuild.petTypes] 摘要字段展示）
 * - 第 5 行：互动计数（复制/评论/点赞，0 不显示数字，已点赞高亮主色）
 *
 * 实际实现效果（2026-08-21）：
 * - [onClick] 点击卡片跳详情页；[onAuthorClick] 传入时头像/用户名可点击跳作者主页；
 * - 作者行/互动计数栏/相对时间格式化复用 SharedLineupCard.kt 的公共组件
 *   （AuthorAvatar / InteractionBar / formatIsoTime，L2-011）；
 * - 属性标签复用 TypeIcon（属性图标，3 色约束下不区分 18 系色相）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L2-011（组件复用）
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PetBuildShareCard(
    petBuild: SharedPetBuild,
    onClick: () -> Unit,
    onAuthorClick: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    // 配装分享卡（B54 W3）：M3 Card → LoyCard(Elevated, onClick)
    LoyCard(
        variant = LoyCardVariant.Elevated,
        onClick = onClick,
        shape = RoundedCornerShape(Tokens.Radius.Card),
        contentPadding = PaddingValues(0.dp),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // ── 第 1 行：作者信息（头像 + 用户名 + 时间） ──
            Row(verticalAlignment = Alignment.CenterVertically) {
                AuthorAvatar(
                    avatarUrl = petBuild.authorAvatarUrl,
                    name = petBuild.authorName,
                    size = 32.dp,
                    onClick = onAuthorClick,
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = petBuild.authorName,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.W500,
                        color = LoyThemeColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = if (onAuthorClick != null) {
                            Modifier.clickable(onClick = onAuthorClick)
                        } else {
                            Modifier
                        },
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Chip))
                    Text(
                        // 统一时间格式（yyyy年MM月dd日 HH:mm）与 createdAt 绑定，包 remember 缓存。
                        text = remember(petBuild.createdAt) { formatIsoTime(petBuild.createdAt) },
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
            }

            // ── 第 2 行：标题（1 行粗体） ──
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                text = petBuild.title,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.W600,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )

            // ── 第 3 行：描述（2 行）+ 标签（同一区域同字号） ──
            // 局部 val：description 为跨模块（:core:data）公共 API 属性，
            // 直接对属性做 isNullOrEmpty 后智能转换不可行，须先取本地变量。
            val description = petBuild.description
            if (!description.isNullOrEmpty() || petBuild.tags.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                ) {
                    if (description.isNullOrEmpty().not()) {
                        Text(
                            text = description,
                            style = MaterialTheme.typography.bodyMedium,
                            color = LoyThemeColors.TextSecondary,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    petBuild.tags.forEach { tag ->
                        DisplayTagChip(label = tag)
                    }
                }
            }

            // ── 第 4 行：精灵名称 + 属性 TypeChip ──
            if (petBuild.petName.isNotEmpty() || petBuild.petTypes.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (petBuild.petName.isNotEmpty()) {
                        Text(
                            text = petBuild.petName,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.W500,
                            color = LoyThemeColors.TextSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                    }
                    petBuild.petTypes.forEach { typeName ->
                        Spacer(Modifier.width(Tokens.Spacing.Xs))
                        TypeIcon(type = typeName, zhName = typeName)
                    }
                }
            }

            // ── 第 5 行：互动计数（复制/评论/点赞，0 不显示数字） ──
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            InteractionBar(
                copyCount = petBuild.copyCount,
                commentCount = petBuild.commentCount,
                likeCount = petBuild.likeCount,
                likedByMe = petBuild.likedByMe,
            )
        }
    }
}
