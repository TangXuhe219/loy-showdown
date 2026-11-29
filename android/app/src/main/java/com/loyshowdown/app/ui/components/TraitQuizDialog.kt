package com.loyshowdown.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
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
import com.loyshowdown.app.viewmodel.TraitQuizViewModel
import com.loyshowdown.core.common.CoinTip
import com.loyshowdown.core.ui.components.PetHeadImage
import com.loyshowdown.core.ui.components.TermRichText
import com.loyshowdown.core.ui.components.traitTierLadderColor
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 每日特性快评弹窗（ADR-075 AD-7 · Android 端，形态对齐 Web TraitQuizDialog / 决策稿 Mock1）。
 *
 * - 挂载于应用壳（登录态建立后由 [TraitQuizViewModel] 拉一次 today，未答当日题才弹）；
 * - maxWidth 400dp（Tokens.Dimensions.DialogMaxWidth，HarmonyOS 对话框上限）；
 * - 特性卡：代表精灵头像走 PetHeadImage 既有映射链（rep 为空 → 特性名首字占位）；
 *   官方描述经 TermRichText 渲染（`<desc_id=N>名词</>` 可点击，高于 Web 剥标记的下限）；
 * - 五档选项：色阶 = traitTierLadderColor（primary alpha 阶梯），选中态 PrimarySoft 底 + primary 描边；
 *   档位文案/hint 全部消费服务端 tier_labels 下发值，本组件零文案映射（L1-012）；
 * - 提交成功 awarded>0 → CoinTip 统一「洛奕币 +N」；awarded=0 → 已答文案；失败 → 失败文案。
 * - 跳过/关闭不记任何状态（服务端 answered 为唯一完成依据）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）、L2-008（单一职责）
 */
@Composable
fun TraitQuizDialog(viewModel: TraitQuizViewModel) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current

    // 一次性提交结果 → toast（发币文案复用 CoinTip 统一口径）。
    LaunchedEffect(viewModel) {
        viewModel.events.collect { event ->
            when (event) {
                is TraitQuizViewModel.TraitQuizEvent.Submitted ->
                    if (event.awarded > 0) {
                        CoinTip.earn(context, event.awarded)
                    } else {
                        android.widget.Toast.makeText(
                            context, context.getString(R.string.trait_quiz_answered_toast),
                            android.widget.Toast.LENGTH_SHORT,
                        ).show()
                    }

                TraitQuizViewModel.TraitQuizEvent.SubmitFailed ->
                    android.widget.Toast.makeText(
                        context, context.getString(R.string.trait_quiz_submit_failed),
                        android.widget.Toast.LENGTH_SHORT,
                    ).show()
            }
        }
    }

    val quiz = state.quiz ?: return
    val trait = quiz.trait ?: return
    val rep = trait.representativePet
    val labels = quiz.tierLabels.sortedByDescending { it.tier }

    Dialog(
        onDismissRequest = viewModel::dismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.4f))
                .clickable(onClick = viewModel::dismiss)
                .semantics { testTag = "trait_quiz_dialog" },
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
                    // 标题 + 副题（奖励文案带服务端 reward_coins）。
                    Text(
                        text = stringResource(R.string.trait_quiz_title),
                        fontSize = Tokens.Text.TitleLargeSize,
                        fontWeight = FontWeight.Bold,
                        color = LoyThemeColors.TextPrimary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = stringResource(R.string.trait_quiz_sub, quiz.rewardCoins),
                        fontSize = Tokens.Text.BodySecondarySize,
                        color = LoyThemeColors.TextSecondary,
                        // lineHeight = 令牌字号 × 令牌行高倍率（13sp × 1.5 ≈ 19.5sp，对齐 Web 1.6 观感）。
                        lineHeight = (Tokens.Text.BodySecondarySize.value * Tokens.Text.BodySecondaryLineHeight).sp,
                    )

                    // ── 特性卡：代表精灵 + 特性名 + 官方描述 + 票数 ──
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = Tokens.Spacing.Md)
                            .clip(RoundedCornerShape(Tokens.Radius.Xl))
                            .background(LoyThemeColors.Background)
                            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (rep != null) {
                                PetHeadImage(
                                    petName = rep.petName,
                                    formName = rep.formName.ifEmpty { null },
                                    size = 40.dp,
                                )
                            } else {
                                // 无代表精灵：特性名首字占位（对齐 Web 兜底）。
                                Box(
                                    modifier = Modifier
                                        .size(40.dp)
                                        .clip(RoundedCornerShape(Tokens.Radius.Lg))
                                        .background(LoyThemeColors.SurfaceSecondary),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = trait.name.take(1),
                                        fontSize = Tokens.Text.BodySize,
                                        color = LoyThemeColors.TextSecondary,
                                    )
                                }
                            }
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            Column {
                                Text(
                                    text = trait.name,
                                    fontSize = Tokens.Text.TitleMediumSize,
                                    fontWeight = FontWeight.Bold,
                                    color = LoyThemeColors.Primary,
                                )
                                rep?.let {
                                    // form_name 可为空串（空 = 只出 pet_name，CORR-RECOG-004 口径）。
                                    val repLabel = if (it.formName.isEmpty()) it.petName else "${it.petName} · ${it.formName}"
                                    Text(
                                        text = repLabel,
                                        fontSize = Tokens.Text.CaptionSecondarySize,
                                        color = LoyThemeColors.TextSecondary,
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        TermRichText(
                            text = trait.description,
                            style = MaterialTheme.typography.bodySmall.copy(
                                color = LoyThemeColors.TextPrimary,
                                lineHeight = (Tokens.Text.BodySmallSize.value * Tokens.Text.BodySmallLineHeight).sp,
                            ),
                        )
                        // 参与人数不上评价界面（2026-11-26 用户口径）：用户看到「只有 2 人
                        // 参与」会反过来不评；出题仍按票少优先，只是不呈现计数。
                    }

                    // ── 五档选项（tier 降序 = 夯在最上；文案/hint 服务端下发） ──
                    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                        labels.forEach { label ->
                            val isSel = state.selectedTier == label.tier
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
                                    .background(if (isSel) LoyThemeColors.PrimarySoft else LoyThemeColors.Background)
                                    .border(
                                        width = 1.5.dp,
                                        color = if (isSel) LoyThemeColors.Primary else Color.Transparent,
                                        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                                    )
                                    .clickable { viewModel.selectTier(label.tier) }
                                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md)
                                    .semantics { testTag = "trait_quiz_tier_${label.tier}" },
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(26.dp)
                                        .clip(RoundedCornerShape(Tokens.Radius.Md))
                                        .background(traitTierLadderColor(label.tier)),
                                )
                                Spacer(Modifier.width(Tokens.Spacing.Md))
                                Text(
                                    text = label.label,
                                    fontSize = Tokens.Text.BodySmallSize,
                                    fontWeight = FontWeight.Bold,
                                    color = LoyThemeColors.TextPrimary,
                                    modifier = Modifier.width(64.dp),
                                )
                                Text(
                                    text = label.hint,
                                    fontSize = Tokens.Text.CaptionSize,
                                    color = LoyThemeColors.TextSecondary,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }

                    // ── 底部：跳过 + 提交（未选禁用） ──
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = Tokens.Spacing.Md),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Lg),
                    ) {
                        Text(
                            text = stringResource(R.string.trait_quiz_skip),
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = LoyThemeColors.TextSecondary,
                            modifier = Modifier
                                .clickable(onClick = viewModel::dismiss)
                                .padding(vertical = Tokens.Spacing.Sm),
                        )
                        val canSubmit = state.selectedTier != null && !state.submitting
                        Button(
                            onClick = viewModel::submit,
                            enabled = canSubmit,
                            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = LoyThemeColors.Primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                                disabledContainerColor = LoyThemeColors.SurfaceSecondaryStrong,
                                disabledContentColor = LoyThemeColors.TextSecondary,
                            ),
                            modifier = Modifier
                                .weight(1f)
                                .semantics { testTag = "trait_quiz_submit" },
                        ) {
                            Text(
                                text = stringResource(R.string.trait_quiz_submit),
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
