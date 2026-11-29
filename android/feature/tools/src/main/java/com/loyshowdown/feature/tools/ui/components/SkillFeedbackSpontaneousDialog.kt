package com.loyshowdown.feature.tools.ui.components

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillFeedbackSubmitResult
import com.loyshowdown.core.data.model.SkillFeedbackVerdict
import com.loyshowdown.core.data.model.SkillVerdictLabel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.viewmodel.SkillDetailViewModel

/**
 * 指定评价弹窗（ADR-130 口径⑤/⑥，2026-10-15 · Android 端）：技能详情页直达三态
 * 反馈，source=spontaneous（服务端不校验当日队列）。形态镜像 Web
 * SkillFeedbackSpontaneousDialog。
 *
 * 2026-11-26：每日通道的技能推题弹窗已退役（每日窗口只评特性），本组件成为
 * **唯一**的技能反馈入口——自发、单技能单题，反馈面纯净（公式分 + 技能信息 +
 * 三态 + 可选理由，不显示他人聚合方向），提交后揭晓群体净偏差。
 *
 * 三态文案消费服务端 verdict_labels；未登录/拉取失败用本地兜底文案（Web
 * FALLBACK_LABELS 同款），评价仍可用。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）、L2-008（单一职责）
 */
@Composable
fun SkillFeedbackSpontaneousDialog(
    skill: Skill,
    viewModel: SkillDetailViewModel,
    onDismiss: () -> Unit,
) {
    val state by viewModel.feedbackUiState.collectAsStateWithLifecycle()
    val context = LocalContext.current

    // 一次性事件 → toast（提交失败）。
    LaunchedEffect(viewModel) {
        viewModel.feedbackEvents.collect {
            Toast.makeText(
                context,
                context.getString(R.string.skill_feedback_submit_failed),
                Toast.LENGTH_SHORT,
            ).show()
        }
    }

    // 服务端文案缺失时兜底三态（Web FALLBACK_LABELS 同构）。
    val labels = if (state.labels.isNotEmpty()) {
        state.labels
    } else {
        listOf(
            SkillVerdictLabel(
                SkillFeedbackVerdict.LOW,
                stringResource(R.string.skill_feedback_fallback_low),
                stringResource(R.string.skill_feedback_fallback_low_hint),
            ),
            SkillVerdictLabel(
                SkillFeedbackVerdict.OK,
                stringResource(R.string.skill_feedback_fallback_ok),
                stringResource(R.string.skill_feedback_fallback_ok_hint),
            ),
            SkillVerdictLabel(
                SkillFeedbackVerdict.HIGH,
                stringResource(R.string.skill_feedback_fallback_high),
                stringResource(R.string.skill_feedback_fallback_high_hint),
            ),
        )
    }

    val close: () -> Unit = {
        viewModel.resetFeedback()
        onDismiss()
    }

    Dialog(
        onDismissRequest = close,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.4f))
                .clickable(onClick = close)
                .semantics { testTag = "skill_feedback_spontaneous" },
            contentAlignment = Alignment.Center,
        ) {
            Surface(
                modifier = Modifier
                    .widthIn(max = Tokens.Dimensions.DialogMaxWidth)
                    .fillMaxWidth()
                    .padding(Tokens.Spacing.Lg)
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
                    val reveal = state.reveal
                    if (reveal != null) {
                        RevealSection(reveal, onDone = close)
                    } else {
                        QuestionSection(skill, state, labels, viewModel, onSkip = close)
                    }
                }
            }
        }
    }
}

/** 答题段：标题 + 客观性备注 + 技能卡（公式分锚点）+ 三态 + 理由 + 跳过/提交。 */
@Composable
private fun QuestionSection(
    skill: Skill,
    state: SkillDetailViewModel.FeedbackUiState,
    labels: List<SkillVerdictLabel>,
    viewModel: SkillDetailViewModel,
    onSkip: () -> Unit,
) {
    Text(
        text = stringResource(R.string.skill_feedback_spontaneous_title),
        fontSize = Tokens.Text.TitleLargeSize,
        fontWeight = FontWeight.Bold,
        color = LoyThemeColors.TextPrimary,
    )
    Spacer(Modifier.height(Tokens.Spacing.Xs))
    Text(
        text = stringResource(R.string.skill_feedback_daily_sub),
        fontSize = Tokens.Text.BodySecondarySize,
        color = LoyThemeColors.TextSecondary,
        lineHeight = (Tokens.Text.BodySecondarySize.value * Tokens.Text.BodySecondaryLineHeight).sp,
    )
    Spacer(Modifier.height(Tokens.Spacing.Xs))
    NoteBox(text = stringResource(R.string.skill_feedback_objectivity_note))
    Spacer(Modifier.height(Tokens.Spacing.Md))

    // ── 技能卡：技能信息 + 公式分（任务锚点；键=skill_id 防重名串档） ──
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Xl))
            .background(LoyThemeColors.Background)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = skill.name,
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.Primary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = "${skill.category} · ${skill.type}",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            Text(
                text = stringResource(R.string.skill_feedback_card_meta, skill.power, skill.cost),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = skill.description,
                fontSize = Tokens.Text.BodySmallSize,
                color = LoyThemeColors.TextPrimary,
                lineHeight = (Tokens.Text.BodySmallSize.value * Tokens.Text.BodySmallLineHeight).sp,
                maxLines = 4,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Md))
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
                .background(LoyThemeColors.Primary.copy(alpha = 0.12f))
                .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        ) {
            Text(
                text = stringResource(R.string.skill_feedback_formula_score),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextSecondary,
            )
            Text(
                text = state.score?.toString() ?: "—",
                fontSize = 24.sp,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.TextPrimary,
            )
        }
    }
    Spacer(Modifier.height(Tokens.Spacing.Md))

    // ── 三态（色块仅区分选项，禁好坏语义引导） ──
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        labels.forEach { label ->
            val isSel = state.selected == label.verdict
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
                    .clickable(enabled = state.score != null) { viewModel.selectFeedbackVerdict(label.verdict) }
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md)
                    .semantics { testTag = "skill_feedback_verdict_${label.verdict}" },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(26.dp)
                        .clip(RoundedCornerShape(Tokens.Radius.Md))
                        .background(verdictColor(label.verdict)),
                )
                Spacer(Modifier.width(Tokens.Spacing.Md))
                Text(
                    text = label.label,
                    fontSize = Tokens.Text.BodySmallSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                    modifier = Modifier.width(48.dp),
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
    Spacer(Modifier.height(Tokens.Spacing.Sm))

    // ── 理由（可选 200 字内；开放文本只进分析不进公式回流，ADR-115 §六） ──
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
            .background(LoyThemeColors.Background)
            .border(
                width = 1.dp,
                color = LoyThemeColors.Divider,
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            )
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
    ) {
        if (state.reason.isEmpty()) {
            Text(
                text = stringResource(R.string.skill_feedback_reason_placeholder),
                fontSize = Tokens.Text.BodySmallSize,
                color = LoyThemeColors.TextTertiary,
            )
        }
        BasicTextField(
            value = state.reason,
            onValueChange = viewModel::updateFeedbackReason,
            textStyle = TextStyle(
                fontSize = Tokens.Text.BodySmallSize,
                color = LoyThemeColors.TextPrimary,
            ),
            modifier = Modifier.fillMaxWidth(),
        )
    }

    // ── 底部：跳过 + 提交 ──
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
                .clickable(onClick = onSkip)
                .padding(vertical = Tokens.Spacing.Sm),
        )
        val canSubmit = state.selected != null && state.score != null && !state.submitting
        Button(
            onClick = viewModel::submitFeedback,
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
                .semantics { testTag = "skill_feedback_submit" },
        ) {
            Text(
                text = stringResource(R.string.skill_feedback_submit),
                fontSize = Tokens.Text.BodySmallSize,
                fontWeight = FontWeight.Bold,
            )
        }
    }
}

/** 揭晓段：你的判断 + 群体净偏差 + 三态分布条（提交后揭晓，反馈面纯净的前提）。 */
@Composable
private fun RevealSection(result: SkillFeedbackSubmitResult, onDone: () -> Unit) {
    Text(
        text = stringResource(R.string.skill_feedback_reveal_title),
        fontSize = Tokens.Text.TitleLargeSize,
        fontWeight = FontWeight.Bold,
        color = LoyThemeColors.TextPrimary,
    )
    Spacer(Modifier.height(Tokens.Spacing.Md))
    val labelOf: (String) -> String = { v ->
        result.verdictLabels.firstOrNull { it.verdict == v }?.label ?: v
    }
    Text(
        text = stringResource(R.string.skill_feedback_your_verdict) + "：" + labelOf(result.myVerdict),
        fontSize = Tokens.Text.BodySmallSize,
        color = LoyThemeColors.TextPrimary,
    )
    val s = result.summary
    if (s.total > 0) {
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = stringResource(R.string.skill_feedback_community_net) + "：" +
                stringResource(R.string.skill_feedback_net_value, s.net ?: 0) +
                "（" + stringResource(R.string.skill_feedback_votes, s.total) + "）",
            fontSize = Tokens.Text.BodySmallSize,
            color = LoyThemeColors.TextPrimary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(10.dp)
                .clip(RoundedCornerShape(5.dp)),
        ) {
            listOf(
                SkillFeedbackVerdict.LOW to s.low,
                SkillFeedbackVerdict.OK to s.ok,
                SkillFeedbackVerdict.HIGH to s.high,
            ).filter { it.second > 0 }.forEach { (v, count) ->
                Box(
                    modifier = Modifier
                        .weight(count.toFloat() / s.total)
                        .fillMaxSize()
                        .background(verdictColor(v)),
                )
            }
        }
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = "${labelOf(SkillFeedbackVerdict.LOW)} ${s.low} · " +
                "${labelOf(SkillFeedbackVerdict.OK)} ${s.ok} · " +
                "${labelOf(SkillFeedbackVerdict.HIGH)} ${s.high}",
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextSecondary,
        )
    } else {
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = stringResource(R.string.skill_feedback_first_vote),
            fontSize = Tokens.Text.BodySmallSize,
            color = LoyThemeColors.TextTertiary,
        )
    }
    Spacer(Modifier.height(Tokens.Spacing.Md))
    Button(
        onClick = onDone,
        shape = RoundedCornerShape(Tokens.Radius.Ctrl),
        colors = ButtonDefaults.buttonColors(
            containerColor = LoyThemeColors.Primary,
            contentColor = MaterialTheme.colorScheme.onPrimary,
        ),
        modifier = Modifier
            .fillMaxWidth()
            .semantics { testTag = "skill_feedback_done_close" },
    ) {
        Text(
            text = stringResource(R.string.skill_feedback_done_ok),
            fontSize = Tokens.Text.BodySmallSize,
            fontWeight = FontWeight.Bold,
        )
    }
}

/** 客观性备注条（⚠️ + 主色淡底；与每日弹窗 NoteBox 同构）。 */
@Composable
private fun NoteBox(text: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
            .background(LoyThemeColors.Primary.copy(alpha = 0.14f))
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
    ) {
        Text(text = "⚠️ ", fontSize = Tokens.Text.BodySmallSize)
        Text(
            text = text,
            fontSize = Tokens.Text.BodySmallSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
            lineHeight = (Tokens.Text.BodySmallSize.value * Tokens.Text.BodySmallLineHeight).sp,
        )
    }
}

/** 三态语义色（对齐 Web VERDICT_COLOR：色块仅区分选项，禁好坏语义引导投票方向）。 */
@Composable
private fun verdictColor(verdict: String): Color = when (verdict) {
    SkillFeedbackVerdict.LOW -> LoyThemeColors.Warning
    SkillFeedbackVerdict.OK -> LoyThemeColors.Success
    SkillFeedbackVerdict.HIGH -> LoyThemeColors.Error
    else -> LoyThemeColors.Primary
}
