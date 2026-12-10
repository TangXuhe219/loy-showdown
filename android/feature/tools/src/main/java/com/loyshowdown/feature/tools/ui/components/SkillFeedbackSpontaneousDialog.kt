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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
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
import com.loyshowdown.core.common.CoinTip
import com.loyshowdown.core.data.model.Skill
import com.loyshowdown.core.data.model.SkillCompositeFields
import com.loyshowdown.core.data.model.SkillFeedbackReward
import com.loyshowdown.core.data.model.SkillVerdictLabel
import com.loyshowdown.core.data.model.SkillFeedbackVerdict
import com.loyshowdown.core.data.model.SkillFormulaProposal
import com.loyshowdown.core.ui.components.SkillCompositeScoreBadge
import com.loyshowdown.core.ui.components.SkillFormulaProposalDialog
import com.loyshowdown.core.ui.components.SkillProposalTexts
import com.loyshowdown.core.ui.components.SkillHelpLabels
import com.loyshowdown.core.ui.components.SkillHelpPanel
import com.loyshowdown.core.ui.components.SkillObjectivityNote
import com.loyshowdown.core.ui.components.SkillRevealBlock
import com.loyshowdown.core.ui.components.SkillRevealTexts
import com.loyshowdown.core.ui.components.SkillVerdictRow
import com.loyshowdown.core.ui.components.displayCaption
import com.loyshowdown.core.ui.components.displayScore
import com.loyshowdown.core.ui.components.helpNotes
import com.loyshowdown.core.ui.components.helpRows
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.tools.R
import com.loyshowdown.feature.tools.viewmodel.SkillDetailViewModel

/**
 * 图鉴技能详情浮窗的自发反馈弹窗（ADR-115 P0 第二入口 + ADR-462 D4/D5/D7 · Android 端）。
 *
 * 与每日推题主通道（TraitQuizDialog 合并队列）同构但独立：技能信息取自图鉴本地
 * SkillEntry，source=spontaneous（服务端不校验当日分配）；提交后揭晓群体净偏差。
 *
 * ADR-462 口径：
 * - 主数字 = **技能综合分**（在线 /summary 下发 8 字段；离线回退本地合模分 +
 *   「校正需联网」）；缺合模分 → 「默认分」徽标且仍可评价（D4）；
 * - 问号内联展开拆层面板（合模分·公式 v / 校正 delta·N·correction v / 综合分 /
 *   校正常数——常数全部服务端下发，L1-018）；
 * - `seen_score` = 综合分、`seen_version` = 组合锚（D7；离线回落本地产物版本，票不进
 *   校正样本——显式降级）；提交后剩余额度按响应刷新；
 * - 发币（D5）：合计 5/10 币 → CoinTip，0 币 → 「已评价」提示；剩 N 次 / 剩 1 次 /
 *   今日已满文案按 reward 块服务端下发值渲染。
 *
 * 三态文案消费服务端 verdict_labels；未登录/拉取失败用本地兜底文案（Web
 * FALLBACK_LABELS 同款），评价仍可用。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）、L2-008（单一职责）、L2-011（共享件）
 */
@Composable
fun SkillFeedbackSpontaneousDialog(
    skill: Skill,
    viewModel: SkillDetailViewModel,
    onDismiss: () -> Unit,
) {
    val state by viewModel.feedbackUiState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var helpOpen by remember(skill.id) { mutableStateOf(false) }

    // 一次性事件 → toast（发币走 CoinTip 统一口径；失败走错误文案）。
    LaunchedEffect(viewModel) {
        viewModel.feedbackEvents.collect { event ->
            when (event) {
                is SkillDetailViewModel.FeedbackEvent.Rated ->
                    if (event.coins > 0) {
                        CoinTip.earn(context, event.coins)
                    } else {
                        Toast.makeText(
                            context,
                            context.getString(R.string.skill_feedback_rated_toast),
                            Toast.LENGTH_SHORT,
                        ).show()
                    }

                SkillDetailViewModel.FeedbackEvent.ProposalSubmitted ->
                    Toast.makeText(
                        context,
                        context.getString(R.string.skill_formula_proposal_success),
                        Toast.LENGTH_SHORT,
                    ).show()

                SkillDetailViewModel.FeedbackEvent.SubmitFailed ->
                    Toast.makeText(
                        context,
                        context.getString(R.string.skill_feedback_submit_failed),
                        Toast.LENGTH_SHORT,
                    ).show()
            }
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
                        SkillRevealBlock(
                            result = reveal,
                            texts = SkillRevealTexts(
                                title = stringResource(R.string.skill_feedback_reveal_title),
                                yourVerdict = stringResource(R.string.skill_feedback_your_verdict),
                                communityNet = stringResource(R.string.skill_feedback_community_net),
                                netValueFormat = stringResource(R.string.skill_feedback_net_value),
                                votesFormat = stringResource(R.string.skill_feedback_votes),
                                firstVote = stringResource(R.string.skill_feedback_first_vote),
                                doneLabel = stringResource(R.string.skill_feedback_done_ok),
                                doneTestTag = "skill_feedback_done_close",
                            ),
                            onDone = close,
                        )
                    } else {
                        QuestionSection(
                            skill = skill,
                            state = state,
                            labels = labels,
                            helpOpen = helpOpen,
                            onToggleHelp = { helpOpen = !helpOpen },
                            viewModel = viewModel,
                            onSkip = close,
                        )
                    }
                }
            }
        }
    }
}

/** 答题段：标题 + 客观性备注 + 技能卡（综合分锚点 + 问号拆层）+ 三态 + 理由 + 额度提示。 */
@Composable
private fun QuestionSection(
    skill: Skill,
    state: SkillDetailViewModel.FeedbackUiState,
    labels: List<SkillVerdictLabel>,
    helpOpen: Boolean,
    onToggleHelp: () -> Unit,
    viewModel: SkillDetailViewModel,
    onSkip: () -> Unit,
) {
    val helpLabels = skillHelpLabels()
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
    SkillObjectivityNote(text = stringResource(R.string.skill_feedback_objectivity_note))
    Spacer(Modifier.height(Tokens.Spacing.Md))

    // ── 技能卡：技能信息 + 综合分（任务锚点；键=skill_id 防重名串档） ──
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
        val shown = state.composite.displayScore(state.score)
        SkillCompositeScoreBadge(
            scoreText = shown,
            caption = state.composite.displayCaption(helpLabels),
            helpOpen = helpOpen,
            onToggleHelp = if (shown != "—") onToggleHelp else null,
            tag = "skill_feedback_score",
        )
    }
    if (helpOpen) {
        val (notes, constants) = state.composite.helpNotes(helpLabels, state.score)
        SkillHelpPanel(
            title = helpLabels.title,
            rows = state.composite.helpRows(helpLabels, state.score),
            notes = notes,
            constants = constants,
            closeLabel = helpLabels.close,
            onClose = onToggleHelp,
            explain = state.composite?.formulaMeta?.explain,
            constantsBaseTitle = stringResource(R.string.skill_score_help_constants_base),
            constantsCorrectionTitle = stringResource(R.string.skill_score_help_constants_correction),
            proposeLabel = if (canPropose(state.composite)) stringResource(R.string.skill_score_help_propose) else null,
            onPropose = if (canPropose(state.composite)) viewModel::openProposal else null,
        )
    }
    // 提案弹窗（ADR-462 D6 · B62）：锚定组合版本，提交进服务端收件箱。
    if (state.proposalOpen) {
        val composite = state.composite
        val anchor = composite?.anchor
        if (composite != null && anchor != null) {
            SkillFormulaProposalDialog(
                composite = composite,
                anchor = anchor,
                texts = proposalTexts(),
                submitting = state.proposalSubmitting,
                errorText = if (state.proposalError != null) stringResource(R.string.skill_formula_proposal_failed) else null,
                onSubmit = viewModel::submitProposal,
                onClose = viewModel::closeProposal,
            )
        }
    }
    Spacer(Modifier.height(Tokens.Spacing.Md))

    val seenScore = state.composite?.compositeScore ?: state.score
    val verdictLabels = if (labels.isEmpty()) rememberFallbackLabels() else labels
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        verdictLabels.forEach { label ->
            SkillVerdictRow(
                label = label,
                selected = state.selected == label.verdict,
                enabled = seenScore != null,
                tag = "skill_feedback_verdict_${label.verdict}",
                onClick = { viewModel.selectFeedbackVerdict(label.verdict) },
            )
        }
    }
    if (seenScore == null) {
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = stringResource(R.string.skill_feedback_offline_no_score),
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextTertiary,
        )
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

    // ── 理由奖励提示 + 自发日剩余额度（数值全服务端下发，禁硬编码——L1-018） ──
    state.reward?.let { reward ->
        Text(
            text = stringResource(
                R.string.skill_feedback_reason_bonus_hint,
                reward.reasonMinChars,
                reward.reasonBonusCoins,
            ),
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.padding(top = Tokens.Spacing.Xs),
        )
        remainingText(reward, state.spontaneousRemaining)?.let {
            Text(
                text = it,
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )
        }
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
        val canSubmit = state.selected != null && seenScore != null && !state.submitting
        Button(
            onClick = viewModel::submitFeedback,
            enabled = canSubmit,
            shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            colors = ButtonDefaults.buttonColors(
                containerColor = LoyThemeColors.Primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                disabledContainerColor = LoyThemeColors.Secondary,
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

/** 剩余额度文案（D5：剩 N 次 / 剩 1 次 / 今日已满；null = 不展示）。 */
@Composable
private fun remainingText(reward: SkillFeedbackReward, submittedRemaining: Int?): String? {
    val n = submittedRemaining ?: reward.spontaneousRemaining
    return when {
        n <= 0 -> stringResource(R.string.skill_spontaneous_remaining_full)
        n == 1 -> stringResource(R.string.skill_spontaneous_remaining_one)
        else -> stringResource(R.string.skill_spontaneous_remaining_left, n)
    }
}

/** 兜底三态文案（服务端未下发 labels 时；对齐 Web FALLBACK_LABELS）。 */
@Composable
private fun rememberFallbackLabels(): List<SkillVerdictLabel> = listOf(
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

/** 拆层面板标签包（本模块字符串 → core/ui 共享面板）。 */
@Composable
private fun skillHelpLabels(): SkillHelpLabels = SkillHelpLabels(
    title = stringResource(R.string.skill_score_help_title),
    base = stringResource(R.string.skill_score_help_base),
    formula = stringResource(R.string.skill_score_help_formula),
    correction = stringResource(R.string.skill_score_help_correction),
    samples = stringResource(R.string.skill_score_help_samples),
    composite = stringResource(R.string.skill_score_help_composite),
    defaultBadge = stringResource(R.string.skill_default_score_badge),
    defaultNote = stringResource(R.string.skill_score_help_default_note),
    offlineNote = stringResource(R.string.skill_score_help_offline_note),
    constantsPrefix = stringResource(R.string.skill_score_help_constants),
    close = stringResource(R.string.skill_score_help_close),
    aggregationLabels = mapOf(
        "gain" to stringResource(R.string.skill_formula_agg_gain),
        "cap" to stringResource(R.string.skill_formula_agg_cap),
        "shrink_k" to stringResource(R.string.skill_formula_agg_shrink_k),
        "default_base" to stringResource(R.string.skill_formula_agg_default_base),
        "reason_weight_full_chars" to stringResource(R.string.skill_formula_agg_reason_weight_full_chars),
    ),
)

/** 提案入口可用性：有组合锚 ∧ 服务端下发了可提议的常数集合（禁端侧造键）。 */
private fun canPropose(composite: SkillCompositeFields?): Boolean {
    val c = composite ?: return false
    if (c.anchor == null) return false
    return SkillFormulaProposal.targets(c, SkillFormulaProposal.TYPE_SKILL).isNotEmpty() ||
        SkillFormulaProposal.targets(c, SkillFormulaProposal.TYPE_AGGREGATION).isNotEmpty()
}

/** 提案弹窗文案包（本模块字符串 → core/ui 共享弹窗）。 */
@Composable
private fun proposalTexts(): SkillProposalTexts = SkillProposalTexts(
    title = stringResource(R.string.skill_formula_proposal_title),
    sub = stringResource(R.string.skill_formula_proposal_sub),
    typeLabel = stringResource(R.string.skill_formula_proposal_type),
    typeSkill = stringResource(R.string.skill_formula_proposal_type_skill),
    typeAggregation = stringResource(R.string.skill_formula_proposal_type_aggregation),
    targetLabel = stringResource(R.string.skill_formula_proposal_target),
    currentLabel = stringResource(R.string.skill_formula_proposal_current),
    proposedLabel = stringResource(R.string.skill_formula_proposal_proposed),
    reasonLabel = stringResource(R.string.skill_formula_proposal_reason),
    evidenceLabel = stringResource(R.string.skill_formula_proposal_evidence),
    submitLabel = stringResource(R.string.skill_formula_proposal_submit),
    cancelLabel = stringResource(R.string.skill_formula_proposal_cancel),
    noTargetsLabel = stringResource(R.string.skill_formula_proposal_no_targets),
    aggregationLabels = mapOf(
        "gain" to stringResource(R.string.skill_formula_agg_gain),
        "cap" to stringResource(R.string.skill_formula_agg_cap),
        "shrink_k" to stringResource(R.string.skill_formula_agg_shrink_k),
        "default_base" to stringResource(R.string.skill_formula_agg_default_base),
        "reason_weight_full_chars" to stringResource(R.string.skill_formula_agg_reason_weight_full_chars),
    ),
)
