package com.loyshowdown.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.app.R
import com.loyshowdown.app.viewmodel.DevProgressLogic
import com.loyshowdown.app.viewmodel.DevProgressViewModel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 公告弹窗（ADR-079 起步，ADR-424 语义变更：「所有新公告都弹」；形态对齐 Web DevProgressPopup / TraitQuizDialog 弹窗范式）。
 *
 * - 挂载于应用壳（启动后由 [DevProgressViewModel] 拉一次公开公告，全部公告均弹、最新未读优先）；
 * - 卡片：分类 chip（系统/更新/活动/维护，与 Web AnnouncementCategoryChip 同词表）+ 公告标题（空 → 兜底标题）+ 正文（条目化逐条，旧形态整段）；
 * - 关闭语义：任何关闭动作（我知道了 / 点遮罩 / 查看全部公告）→ VM 持久化指纹，
 *   同内容不再弹；管理端编辑正文后重弹一次（详见 VM KDoc）；
 * - 样式全量取 Tokens / LoyThemeColors 令牌（DialogMaxWidth 400 + Radius.Card，HarmonyOS 规范）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）、L2-008（单一职责）
 */
@Composable
fun DevProgressDialog(
    viewModel: DevProgressViewModel,
    onViewAllAnnouncements: () -> Unit,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val announcement = state.announcement ?: return

    Dialog(
        onDismissRequest = viewModel::dismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.4f))
                .clickable(onClick = viewModel::dismiss)
                .semantics { testTag = "dev_progress_dialog" },
            contentAlignment = Alignment.Center,
        ) {
            Surface(
                modifier = Modifier
                    .widthIn(max = Tokens.Dimensions.DialogMaxWidth)
                    .fillMaxWidth()
                    .padding(Tokens.Spacing.Lg)
                    // 吞掉卡片内点击，防透传到遮罩误关（对齐 Web 遮罩仅点击背景关闭的语义）。
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) {},
                shape = RoundedCornerShape(Tokens.Radius.Card),
                color = MaterialTheme.colorScheme.surface,
            ) {
                Column(
                    modifier = Modifier
                        .padding(Tokens.Spacing.Lg)
                        .verticalScroll(rememberScrollState()),
                ) {
                    // 标签 chip + 标题（公告标题为空 → 兜底标题；weight(1f) 长标题自动换行不溢出）。
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = DevProgressLogic.categoryLabelOf(announcement.category),
                            fontSize = Tokens.Text.CaptionSecondarySize,
                            fontWeight = FontWeight.SemiBold,
                            color = LoyThemeColors.Primary,
                            modifier = Modifier
                                .background(LoyThemeColors.PrimarySoft, RoundedCornerShape(Tokens.Radius.Pill))
                                .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = announcement.title.ifEmpty {
                                stringResource(R.string.dev_progress_fallback_title)
                            },
                            fontSize = Tokens.Text.TitleMediumSize,
                            fontWeight = FontWeight.Bold,
                            color = LoyThemeColors.TextPrimary,
                            modifier = Modifier.weight(1f),
                        )
                    }

                    // 正文：条目化公告逐条渲染，旧形态整段（保留换行）。
                    state.entries.forEachIndexed { index, entry ->
                        Text(
                            text = entry,
                            fontSize = Tokens.Text.BodySmallSize,
                            color = LoyThemeColors.TextPrimary,
                            // lineHeight = 令牌字号 × 行高倍率（13sp × 1.7 ≈ 22sp，对齐 Web 1.7 观感）。
                            lineHeight = (Tokens.Text.BodySmallSize.value * 1.7f).sp,
                            modifier = Modifier.padding(top = if (index == 0) Tokens.Spacing.Lg else Tokens.Spacing.Sm),
                        )
                    }

                    // 底部：查看全部公告（跳转即视为已读）+ 我知道了。
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = Tokens.Spacing.Lg),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Lg),
                    ) {
                        Text(
                            text = stringResource(R.string.dev_progress_view_all),
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = LoyThemeColors.TextSecondary,
                            modifier = Modifier
                                .clickable {
                                    viewModel.dismiss()
                                    onViewAllAnnouncements()
                                }
                                .padding(vertical = Tokens.Spacing.Sm),
                        )
                        Button(
                            onClick = viewModel::dismiss,
                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = LoyThemeColors.Primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                            ),
                            modifier = Modifier
                                .weight(1f)
                                .semantics { testTag = "dev_progress_dismiss" },
                        ) {
                            Text(
                                text = stringResource(R.string.dev_progress_dismiss),
                                fontSize = Tokens.Text.BodySmallSize,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }
    }
}
