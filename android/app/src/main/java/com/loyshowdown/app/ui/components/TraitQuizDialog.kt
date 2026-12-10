package com.loyshowdown.app.ui.components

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
import com.loyshowdown.app.R
import com.loyshowdown.app.viewmodel.TraitQuizViewModel
import com.loyshowdown.core.common.CoinTip
import com.loyshowdown.core.data.model.DailyQuizPhase
import com.loyshowdown.core.data.model.SkillCompositeFields
import com.loyshowdown.core.data.model.SkillFeedbackItem
import com.loyshowdown.core.data.model.SkillFormulaProposal
import com.loyshowdown.core.data.model.SkillVerdictLabel
import com.loyshowdown.core.ui.components.SkillCompositeScoreBadge
import com.loyshowdown.core.ui.components.SkillFormulaProposalDialog
import com.loyshowdown.core.ui.components.SkillProposalTexts
import com.loyshowdown.core.ui.components.SkillHelpLabels
import com.loyshowdown.core.ui.components.SkillHelpPanel
import com.loyshowdown.core.ui.components.SkillObjectivityNote
import com.loyshowdown.core.ui.components.SkillRevealTexts
import com.loyshowdown.core.ui.components.SkillRevealBlock
import com.loyshowdown.core.ui.components.SkillVerdictRow
import com.loyshowdown.core.ui.components.displayCaption
import com.loyshowdown.core.ui.components.displayScore
import com.loyshowdown.core.ui.components.helpNotes
import com.loyshowdown.core.ui.components.helpRows
import com.loyshowdown.core.ui.components.skillVerdictColor
import com.loyshowdown.core.ui.components.traitTierLadderColor
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 每日评价弹窗（ADR-075 特性快评 + ADR-462 D3/D4/D5 技能综合分 · Android 端）。
 *
 * 当前实际实现效果：
 * - 队列 = **1 条特性**（「评价这个特性」；**去代表精灵头像与精灵名**——ADR-462 D3 与
 *   Web 无引导卡面对齐）→ **2 条技能三态反馈**（旧 3 槽分配日服务端原样下发 N 条，
 *   按 N 条通用处理）；**任一类有题即弹**（撤销 ADR-413 整窗门控）；
 * - 技能卡主数字 = **综合分**（服务端 8 字段下发）；缺合模分 → 「默认分」徽标且仍可评价；
 *   分数旁「?」内联展开拆层面板（合模分·公式 v / 校正 delta·N·correction v / 综合分 /
 *   校正常数），常数全部服务端下发（L1-018）；
 * - 三态文案消费服务端 verdict_labels（本组件零文案映射）；
 * - 发币（D5）：特性提交 awarded>0 → CoinTip；技能提交合计 5/10 币 → CoinTip（0 币不弹）；
 * - 跳过/关闭 = 关闭整窗（ViewModel 持久化当日日期）。
 *
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）、L2-008（分段子组件）、L2-011（共享件）
 */
@Composable
fun TraitQuizDialog(viewModel: TraitQuizViewModel) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current

    // 一次性提交结果 → toast（发币文案复用 CoinTip 统一口径）。
    LaunchedEffect(viewModel) {
        viewModel.events.collect { event ->
            when (event) {
                is TraitQuizViewModel.TraitQuizEvent.TraitSubmitted ->
                    if (event.awarded > 0) {
                        CoinTip.earn(context, event.awarded)
                    } else {
                        android.widget.Toast.makeText(
                            context, context.getString(R.string.trait_quiz_answered_toast),
                            android.widget.Toast.LENGTH_SHORT,
                        ).show()
                    }

                is TraitQuizViewModel.TraitQuizEvent.SkillSubmitted ->
                    if (event.coins > 0) {
                        CoinTip.earn(context, event.coins)
                    } else {
                        android.widget.Toast.makeText(
                            context, context.getString(R.string.skill_feedback_rated_toast),
                            android.widget.Toast.LENGTH_SHORT,
                        ).show()
                    }

                TraitQuizViewModel.TraitQuizEvent.ProposalSubmitted ->
                    android.widget.Toast.makeText(
                        context, context.getString(R.string.skill_formula_proposal_success),
                        android.widget.Toast.LENGTH_SHORT,
                    ).show()

                TraitQuizViewModel.TraitQuizEvent.SubmitFailed ->
                    android.widget.Toast.makeText(
                        context, context.getString(R.string.trait_quiz_submit_failed),
                        android.widget.Toast.LENGTH_SHORT,
                    ).show()
            }
        }
    }

    val phase = state.phase
    // null = 不弹；Done = 队列收尾（不渲染，等下次会话）。
    if (phase == null || phase == DailyQuizPhase.Done) return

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
                    when (phase) {
                        DailyQuizPhase.Trait -> TraitStage(state, viewModel)
                        is DailyQuizPhase.Skill -> SkillStage(state, phase.index, viewModel)
                        is DailyQuizPhase.Reveal -> RevealStage(state, viewModel)
                        DailyQuizPhase.Done -> Unit
                    }
                }
            }
        }
    }
}

/** 特性阶段（去头像/精灵名；五档文案服务端下发）。 */
@Composable
private fun TraitStage(state: TraitQuizViewModel.UiState, viewModel: TraitQuizViewModel) {
    val quiz = state.traitQuiz ?: return
    val trait = quiz.trait ?: return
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
        lineHeight = (Tokens.Text.BodySecondarySize.value * Tokens.Text.BodySecondaryLineHeight).sp,
    )
    Spacer(Modifier.height(Tokens.Spacing.Xs))
    SkillObjectivityNote(text = stringResource(R.string.trait_rating_objectivity_note))

    // ── 特性卡：只留特性名 + 官方描述（ADR-462 D3：不再显示代表精灵） ──
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Md)
            .clip(RoundedCornerShape(Tokens.Radius.Xl))
            .background(LoyThemeColors.Background)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
    ) {
        Text(
            text = trait.name,
            fontSize = Tokens.Text.TitleMediumSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.Primary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        com.loyshowdown.core.ui.components.TermRichText(
            text = trait.description,
            style = MaterialTheme.typography.bodySmall.copy(
                color = LoyThemeColors.TextPrimary,
                lineHeight = (Tokens.Text.BodySmallSize.value * Tokens.Text.BodySmallLineHeight).sp,
            ),
        )
    }

    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        quiz.tierLabels.sortedByDescending { it.tier }.forEach { label ->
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

    BottomRow(
        canSubmit = state.selectedTier != null && !state.submitting,
        submitLabel = stringResource(R.string.trait_quiz_submit),
        onSkip = viewModel::dismiss,
        onSubmit = viewModel::submit,
        tag = "trait_quiz_submit",
    )
}

/** 技能阶段（主数字 = 综合分；缺分「默认分」仍可评价；问号内联拆层）。 */
@Composable
private fun SkillStage(
    state: TraitQuizViewModel.UiState,
    index: Int,
    viewModel: TraitQuizViewModel,
) {
    val item = state.currentSkill ?: return
    val labels = state.skillToday?.verdictLabels ?: emptyList()
    val reward = state.skillToday?.reward
    val total = state.pendingSkills.size
    val localBase = state.scoreMap[item.skillId]
    var helpOpen by remember(item.skillId) { mutableStateOf(false) }

    Text(
        text = stringResource(R.string.skill_feedback_daily_title, index + 1, total),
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

    SkillCard(
        item = item,
        localBase = localBase,
        helpOpen = helpOpen,
        onToggleHelp = { helpOpen = !helpOpen },
    )
    if (helpOpen) {
        val helpLabels = skillHelpLabels()
        val (notes, constants) = item.composite.helpNotes(helpLabels, localBase)
        SkillHelpPanel(
            title = helpLabels.title,
            rows = item.composite.helpRows(helpLabels, localBase),
            notes = notes,
            constants = constants,
            closeLabel = helpLabels.close,
            onClose = { helpOpen = false },
            explain = item.composite?.formulaMeta?.explain,
            constantsBaseTitle = stringResource(R.string.skill_score_help_constants_base),
            constantsCorrectionTitle = stringResource(R.string.skill_score_help_constants_correction),
            proposeLabel = if (canPropose(item)) stringResource(R.string.skill_score_help_propose) else null,
            onPropose = if (canPropose(item)) viewModel::openProposal else null,
        )
    }
    // 提案弹窗（ADR-462 D6 · B62）：锚定组合版本，提交进服务端收件箱。
    if (state.proposalOpen) {
        val composite = item.composite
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

    val seenScore = item.composite?.compositeScore ?: localBase
    if (seenScore == null && item.composite == null) {
        Text(
            text = stringResource(R.string.skill_feedback_offline_no_score),
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextTertiary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
    }

    val verdictLabels = rememberVerdicts(labels)
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
        verdictLabels.forEach { label ->
            SkillVerdictRow(
                label = label,
                selected = state.selectedVerdict == label.verdict,
                enabled = seenScore != null,
                tag = "skill_feedback_verdict_${label.verdict}",
                onClick = { viewModel.selectVerdict(label.verdict) },
            )
        }
    }
    Spacer(Modifier.height(Tokens.Spacing.Sm))
    ReasonField(reason = state.reason, onChange = viewModel::updateReason)
    reward?.let {
        Text(
            text = stringResource(
                R.string.skill_feedback_reason_bonus_hint,
                it.reasonMinChars,
                it.reasonBonusCoins,
            ),
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.padding(top = Tokens.Spacing.Xs),
        )
    }

    BottomRow(
        canSubmit = state.selectedVerdict != null && seenScore != null && !state.submitting,
        submitLabel = stringResource(R.string.skill_feedback_submit),
        onSkip = viewModel::dismiss,
        onSubmit = viewModel::submitSkill,
        tag = "skill_feedback_submit",
    )
}

/** 技能题卡（信息 + 综合分主数字；分数旁问号由 [onToggleHelp] 控制）。 */
@Composable
private fun SkillCard(
    item: SkillFeedbackItem,
    localBase: Int?,
    helpOpen: Boolean,
    onToggleHelp: () -> Unit,
) {
    val helpLabels = skillHelpLabels()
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
                    text = item.name,
                    fontSize = Tokens.Text.TitleMediumSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.Primary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Text(
                    text = "${item.category} · ${item.type}",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.TextSecondary,
                )
            }
            Text(
                text = stringResource(R.string.skill_feedback_card_meta, item.power ?: 0, item.cost ?: 0),
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.TextTertiary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(
                text = item.description,
                fontSize = Tokens.Text.BodySmallSize,
                color = LoyThemeColors.TextPrimary,
                lineHeight = (Tokens.Text.BodySmallSize.value * Tokens.Text.BodySmallLineHeight).sp,
                maxLines = 4,
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Md))
        val shown = item.composite.displayScore(localBase)
        SkillCompositeScoreBadge(
            scoreText = shown,
            caption = item.composite.displayCaption(helpLabels),
            helpOpen = helpOpen,
            onToggleHelp = if (shown != "—") onToggleHelp else null,
            tag = "skill_feedback_score",
        )
    }
}

/** 揭晓阶段（共享揭晓块；点确认 → 下一题/收尾）。 */
@Composable
private fun RevealStage(state: TraitQuizViewModel.UiState, viewModel: TraitQuizViewModel) {
    val result = state.reveal ?: return
    SkillRevealBlock(
        result = result,
        texts = SkillRevealTexts(
            title = stringResource(R.string.skill_feedback_reveal_title),
            yourVerdict = stringResource(R.string.skill_feedback_your_verdict),
            communityNet = stringResource(R.string.skill_feedback_community_net),
            netValueFormat = stringResource(R.string.skill_feedback_net_value),
            votesFormat = stringResource(R.string.skill_feedback_votes),
            firstVote = stringResource(R.string.skill_feedback_first_vote),
            doneLabel = stringResource(R.string.skill_feedback_next),
            doneTestTag = "skill_feedback_next",
        ),
        onDone = viewModel::nextSkill,
    )
}

/** 三态文案兜底（服务端未下发 labels 时用本地兜底，评价仍可用——对齐 Web FALLBACK_LABELS）。 */
@Composable
private fun rememberVerdicts(labels: List<SkillVerdictLabel>): List<SkillVerdictLabel> {
    return remember(labels) {
        if (labels.isNotEmpty()) {
            labels
        } else {
            listOf(
                SkillVerdictLabel("low", "低了", "实际效果比这个分强，被低估了"),
                SkillVerdictLabel("ok", "准", "分数符合你的体感"),
                SkillVerdictLabel("high", "高了", "实际效果比这个分弱，被高估了"),
            )
        }
    }
}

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

/** 理由输入框（可选，200 字内；色块/圆角走令牌）。 */
@Composable
private fun ReasonField(reason: String, onChange: (String) -> Unit) {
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
        if (reason.isEmpty()) {
            Text(
                text = stringResource(R.string.skill_feedback_reason_placeholder),
                fontSize = Tokens.Text.BodySmallSize,
                color = LoyThemeColors.TextTertiary,
            )
        }
        BasicTextField(
            value = reason,
            onValueChange = onChange,
            textStyle = TextStyle(
                fontSize = Tokens.Text.BodySmallSize,
                color = LoyThemeColors.TextPrimary,
            ),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** 底部行：跳过 + 提交（未选/提交中禁用）。 */
@Composable
private fun BottomRow(
    canSubmit: Boolean,
    submitLabel: String,
    onSkip: () -> Unit,
    onSubmit: () -> Unit,
    tag: String,
) {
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
        Button(
            onClick = onSubmit,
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
                .semantics { testTag = tag },
        ) {
            Text(
                text = submitLabel,
                fontSize = Tokens.Text.BodySmallSize,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
            )
        }
    }
}

/** 提案入口可用性：有组合锚 ∧ 服务端下发了可提议的常数集合（禁端侧造键）。 */
private fun canPropose(item: SkillFeedbackItem): Boolean {
    val composite = item.composite ?: return false
    if (composite.anchor == null) return false
    return SkillFormulaProposal.targets(composite, SkillFormulaProposal.TYPE_SKILL).isNotEmpty() ||
        SkillFormulaProposal.targets(composite, SkillFormulaProposal.TYPE_AGGREGATION).isNotEmpty()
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
