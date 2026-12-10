package com.loyshowdown.core.ui.components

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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.SkillCompositeFields
import com.loyshowdown.core.data.model.SkillFeedbackSubmitResult
import com.loyshowdown.core.data.model.SkillFeedbackVerdict
import com.loyshowdown.core.data.model.SkillFormulaAggregation
import com.loyshowdown.core.data.model.SkillExplainConstant
import com.loyshowdown.core.data.model.SkillExplainSection
import com.loyshowdown.core.data.model.SkillFormulaExplain
import com.loyshowdown.core.data.model.SkillFormulaProposal
import com.loyshowdown.core.data.model.SkillProposalTarget
import com.loyshowdown.core.data.model.formatScoreDelta
import com.loyshowdown.core.data.model.formatScoreValue
import com.loyshowdown.core.data.model.SkillVerdictLabel
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 技能反馈共享件（ADR-462 D4 · 每日弹窗与图鉴自发入口两个弹窗共同消费，
 * 防样式漂移；对齐 Web `components/SkillFeedbackParts.tsx` 语义）。
 *
 * - [SkillObjectivityNote]：客观性备注条（评价对象 = 技能综合分）；
 * - [SkillVerdictRow]：三态选项行（色块仅区分选项，禁好坏语义引导）；
 * - [SkillCompositeScoreBadge]：综合分主数字块（含「?」小按钮；缺分→调用方传「默认分」标题）；
 * - [SkillHelpPanel]：分数拆层面板（合模分/公式 v/校正 delta·N·correction v/综合分/
 *   校正常数/说明），折叠内联展开（移动端不做 portal 浮窗）；
 * - [SkillRevealBlock]：提交后揭晓面（你的判断 + 群体净偏差 + 三态分布条）。
 *
 * 全部文案由调用方经参数传入（本模块零 i18n 资源依赖）；数值由服务端下发（L1-018）。
 * ✅ 符合 L1-003（仅渲染）、L1-007/008（令牌取值）、L2-011（共享件唯一实现）
 */

/** 客观性备注条（⚠️ + 主色淡底）。 */
@Composable
fun SkillObjectivityNote(text: String) {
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

/** 三态选项行（low/ok/high；文案/提示由服务端 verdict_labels 下发，本组件零文案映射）。 */
@Composable
fun SkillVerdictRow(
    label: SkillVerdictLabel,
    selected: Boolean,
    enabled: Boolean,
    tag: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
            .background(if (selected) LoyThemeColors.PrimarySoft else LoyThemeColors.Background)
            .border(
                width = 1.5.dp,
                color = if (selected) LoyThemeColors.Primary else Color.Transparent,
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            )
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md)
            .semantics { testTag = tag },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(26.dp)
                .clip(RoundedCornerShape(Tokens.Radius.Md))
                .background(skillVerdictColor(label.verdict)),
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

/**
 * 综合分主数字块（卡片右侧）。[caption] = 「综合分」或「默认分」（缺合模分时显式标注）；
 * [helpOpen] 控制「?」按钮选中态；[onToggleHelp] 为 null 时不渲染问号（无分可解释）。
 */
@Composable
fun SkillCompositeScoreBadge(
    scoreText: String,
    caption: String,
    helpOpen: Boolean,
    onToggleHelp: (() -> Unit)?,
    tag: String,
) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(2.dp),
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
            .background(LoyThemeColors.Primary.copy(alpha = 0.12f))
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
    ) {
        Text(
            text = caption,
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextSecondary,
        )
        Text(
            text = scoreText,
            fontSize = 24.sp,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
            modifier = Modifier.semantics { testTag = tag },
        )
        if (onToggleHelp != null) {
            Box(
                modifier = Modifier
                    .size(18.dp)
                    .clip(CircleShape)
                    .background(if (helpOpen) LoyThemeColors.PrimarySoft else Color.Transparent)
                    .border(
                        width = 1.dp,
                        color = if (helpOpen) LoyThemeColors.Primary else LoyThemeColors.Divider,
                        shape = CircleShape,
                    )
                    .clickable(onClick = onToggleHelp)
                    .semantics { testTag = "skill_score_help" },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "?",
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    color = if (helpOpen) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

/**
 * 分数拆层面板（「分数怎么来的？」）。[rows] = 标签/值对（合模分、公式、校正、综合分），
 * [notes] = 说明行（默认分说明 / 校正需联网），[constants] = 适用常数单行文本（可空）。
 * 内联展开（不弹二级对话框），[onClose] 收起。
 */
@Composable
fun SkillHelpPanel(
    title: String,
    rows: List<Pair<String, String>>,
    notes: List<String>,
    constants: String?,
    closeLabel: String,
    onClose: () -> Unit,
    /** 「对规则提意见」入口（ADR-462 D6；null = 无组合锚/无常数不显示）。 */
    proposeLabel: String? = null,
    onPropose: (() -> Unit)? = null,
    /** 完整规则说明（服务端 explain；null = 旧服务端 → 回落基础拆层）。 */
    explain: SkillFormulaExplain? = null,
    /** 常数表分组标题（explain 非空时使用）。 */
    constantsBaseTitle: String? = null,
    constantsCorrectionTitle: String? = null,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = Tokens.Spacing.Sm)
            .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
            .background(LoyThemeColors.Background)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm)
            .semantics { testTag = "skill_score_help_panel" },
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            text = title,
            fontSize = Tokens.Text.BodySmallSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
        )
        rows.forEach { (label, value) ->
            Row(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = label,
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = value,
                    fontSize = Tokens.Text.CaptionSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )
            }
        }
        if (explain != null) {
            explain.composite?.let { ExplainSectionView(it) }
            explain.base?.let { ExplainSectionView(it) }
            explain.correction?.let { ExplainSectionView(it) }
            ExplainConstantGroup(constantsCorrectionTitle, explain.correctionConstants)
            ExplainConstantGroup(constantsBaseTitle, explain.baseConstants)
        } else {
            constants?.takeIf { it.isNotBlank() }?.let {
                Text(
                    text = it,
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextTertiary,
                    lineHeight = (Tokens.Text.CaptionSize.value * Tokens.Text.BodySmallLineHeight).sp,
                )
            }
        }
        notes.forEach {
            Text(
                text = it,
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
                lineHeight = (Tokens.Text.CaptionSize.value * Tokens.Text.BodySmallLineHeight).sp,
            )
        }
        if (onPropose != null && !proposeLabel.isNullOrBlank()) {
            Text(
                text = proposeLabel,
                fontSize = Tokens.Text.CaptionSize,
                fontWeight = FontWeight.Bold,
                color = LoyThemeColors.Primary,
                modifier = Modifier
                    .clickable(onClick = onPropose)
                    .padding(vertical = Tokens.Spacing.Xs)
                    .semantics { testTag = "skill_score_propose" },
            )
        }
        Text(
            text = closeLabel,
            fontSize = Tokens.Text.CaptionSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.Primary,
            modifier = Modifier
                .clickable(onClick = onClose)
                .padding(vertical = Tokens.Spacing.Xs)
                .semantics { testTag = "skill_score_help_close" },
        )
    }
}

/** 说明段（标题 + 公式 + 因数 + 逐条；全部服务端文案，本组件零硬编码）。 */
@Composable
private fun ExplainSectionView(section: SkillExplainSection) {
    Column(modifier = Modifier.padding(top = Tokens.Spacing.Sm)) {
        Text(
            text = section.title,
            fontSize = Tokens.Text.BodySmallSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
        )
        section.formula?.takeIf { it.isNotBlank() }?.let {
            Text(
                text = it,
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextPrimary,
                lineHeight = (Tokens.Text.CaptionSize.value * Tokens.Text.BodySmallLineHeight).sp,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = Tokens.Spacing.Xs)
                    .clip(RoundedCornerShape(Tokens.Radius.Md))
                    .background(LoyThemeColors.SurfaceSecondary)
                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
            )
        }
        section.terms.forEach { t ->
            Row(modifier = Modifier.padding(top = 3.dp)) {
                Text(
                    text = t.term + "：",
                    fontSize = Tokens.Text.CaptionSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )
                Text(
                    text = t.detail,
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                    lineHeight = (Tokens.Text.CaptionSize.value * Tokens.Text.BodySmallLineHeight).sp,
                )
            }
        }
        section.lines.forEach { line ->
            Text(
                text = "· " + line,
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextSecondary,
                lineHeight = (Tokens.Text.CaptionSize.value * Tokens.Text.BodySmallLineHeight).sp,
                modifier = Modifier.padding(top = 2.dp),
            )
        }
    }
}

/** 常数表分组（中文名 = 数值 + 含义）。 */
@Composable
private fun ExplainConstantGroup(title: String?, rows: List<SkillExplainConstant>) {
    if (rows.isEmpty() || title.isNullOrBlank()) return
    Column(modifier = Modifier.padding(top = Tokens.Spacing.Sm)) {
        Text(
            text = title,
            fontSize = Tokens.Text.BodySmallSize,
            fontWeight = FontWeight.Bold,
            color = LoyThemeColors.TextPrimary,
        )
        rows.forEach { c ->
            Row(modifier = Modifier.padding(top = 3.dp)) {
                Text(
                    text = "${c.label} = ${formatScoreValue(c.value)}　",
                    fontSize = Tokens.Text.CaptionSize,
                    fontWeight = FontWeight.Bold,
                    color = LoyThemeColors.TextPrimary,
                )
                Text(
                    text = c.meaning,
                    fontSize = Tokens.Text.CaptionSize,
                    color = LoyThemeColors.TextSecondary,
                    lineHeight = (Tokens.Text.CaptionSize.value * Tokens.Text.BodySmallLineHeight).sp,
                )
            }
        }
    }
}

/** 揭晓面文案包（两个消费弹窗各自提供本模块字符串，避免 core/ui 引 i18n 资源）。 */
data class SkillRevealTexts(
    val title: String,
    val yourVerdict: String,
    val communityNet: String,
    val netValueFormat: String,
    val votesFormat: String,
    val firstVote: String,
    val doneLabel: String,
    val doneTestTag: String,
)

/** 提交后揭晓面：你的判断 + 群体净偏差 + 三态分布条（total=0 → 「你是第一个」）。 */
@Composable
fun SkillRevealBlock(
    result: SkillFeedbackSubmitResult,
    texts: SkillRevealTexts,
    onDone: () -> Unit,
) {
    val labelOf: (String) -> String = { v ->
        result.verdictLabels.firstOrNull { it.verdict == v }?.label ?: v
    }
    Text(
        text = texts.title,
        fontSize = Tokens.Text.TitleLargeSize,
        fontWeight = FontWeight.Bold,
        color = LoyThemeColors.TextPrimary,
    )
    Spacer(Modifier.height(Tokens.Spacing.Md))
    Text(
        text = texts.yourVerdict + "：" + labelOf(result.myVerdict),
        fontSize = Tokens.Text.BodySmallSize,
        color = LoyThemeColors.TextPrimary,
    )
    val s = result.summary
    if (s.total > 0) {
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            text = texts.communityNet + "：" +
                texts.netValueFormat.format(s.net ?: 0) +
                "（" + texts.votesFormat.format(s.total) + "）",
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
                        .background(skillVerdictColor(v)),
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
            text = texts.firstVote,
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
            .semantics { testTag = texts.doneTestTag },
    ) {
        Text(
            text = texts.doneLabel,
            fontSize = Tokens.Text.BodySmallSize,
            fontWeight = FontWeight.Bold,
        )
    }
}

/** 三态语义色（对齐 Web VERDICT_COLOR：色块仅区分选项，禁好坏语义引导投票方向）。 */
@Composable
fun skillVerdictColor(verdict: String): Color = when (verdict) {
    SkillFeedbackVerdict.LOW -> LoyThemeColors.Warning
    SkillFeedbackVerdict.OK -> LoyThemeColors.Success
    SkillFeedbackVerdict.HIGH -> LoyThemeColors.Error
    else -> LoyThemeColors.Primary
}

/** 拆层面板标签包（调用方按模块字符串填；键集合 = ADR-462 D4 规定行）。 */
data class SkillHelpLabels(
    val title: String,
    val base: String,
    val formula: String,
    val correction: String,
    val samples: String,
    val composite: String,
    val defaultBadge: String,
    val defaultNote: String,
    val offlineNote: String,
    val constantsPrefix: String,
    val close: String,
    /** aggregation 键 → 展示名（gain/cap/shrink_k/default_base/reason_weight_full_chars）。 */
    val aggregationLabels: Map<String, String>,
)

/** 主数字展示文本：综合分（服务端已算）；离线回退用本地合模分。 */
fun SkillCompositeFields?.displayScore(offlineBase: Int?): String =
    (this?.compositeScore ?: offlineBase)?.toString() ?: "—"

/** 主数字标题：缺合模分 → 「默认分」徽标（D4），否则「综合分」。 */
fun SkillCompositeFields?.displayCaption(labels: SkillHelpLabels): String {
    val c = this ?: return labels.composite
    return if (c.defaulted) labels.defaultBadge else labels.composite
}

/** 拆层面板行（合模分 / 公式 / 校正 / 综合分）；纯函数可单测。 */
fun SkillCompositeFields?.helpRows(labels: SkillHelpLabels, offlineBase: Int?): List<Pair<String, String>> {
    val c = this ?: return listOf(
        labels.base to (offlineBase?.toString() ?: "—"),
        labels.correction to labels.offlineNote,
        labels.composite to (offlineBase?.toString() ?: "—"),
    )
    val baseText = if (c.defaulted) labels.defaultBadge else c.baseScore?.let { formatScoreValue(it) } ?: "—"
    val formulaText = c.formulaMeta?.let { meta ->
        val name = meta.name ?: "—"
        if (meta.version != null) "$name v${meta.version}" else name
    } ?: "—"
    val correctionText =
        "${formatScoreDelta(c.delta)} · ${labels.samples} ${c.samples} · correction v${c.correctionVersion ?: "—"}"
    return listOf(
        labels.base to baseText,
        labels.formula to formulaText,
        labels.correction to correctionText,
        labels.composite to c.compositeScore.toString(),
    )
}

/** 拆层面板说明与常数行（默认分说明 / 校正需联网 / 聚合常数）。 */
fun SkillCompositeFields?.helpNotes(
    labels: SkillHelpLabels,
    offlineBase: Int?,
): Pair<List<String>, String?> {
    val c = this ?: return listOf(labels.offlineNote) to null
    val notes = buildList {
        if (c.defaulted) add(labels.defaultNote)
        if (c.scoreVersion == null) add(labels.offlineNote)
    }
    val agg = c.formulaMeta?.aggregation
    val constants = agg?.let { a ->
        labels.constantsPrefix + "：" + aggregationParts(a, labels).joinToString(" · ")
    }
    return notes to constants
}

private fun aggregationParts(a: SkillFormulaAggregation, labels: SkillHelpLabels): List<String> =
    listOfNotNull(
        labels.aggregationLabels["gain"]?.let { "$it ${formatScoreValue(a.gain)}" },
        labels.aggregationLabels["cap"]?.let { "$it ${formatScoreValue(a.cap)}" },
        labels.aggregationLabels["shrink_k"]?.let { "$it ${formatScoreValue(a.shrinkK)}" },
        labels.aggregationLabels["default_base"]?.let { "$it ${formatScoreValue(a.defaultBase)}" },
        labels.aggregationLabels["reason_weight_full_chars"]?.let { "$it ${a.reasonWeightFullChars}" },
    )

/** 离线回退时 seen_score/seen_version 的取值来源（对齐 Web compositeAnchor 缺失分支）。 */
fun anchorOrNull(composite: SkillCompositeFields?): String? = composite?.anchor

/** 提案弹窗文案包（两模块各自提供本模块字符串，避免 core/ui 引 i18n 资源）。 */
data class SkillProposalTexts(
    val title: String,
    val sub: String,
    val typeLabel: String,
    val typeSkill: String,
    val typeAggregation: String,
    val targetLabel: String,
    val currentLabel: String,
    val proposedLabel: String,
    val reasonLabel: String,
    val evidenceLabel: String,
    val submitLabel: String,
    val cancelLabel: String,
    val noTargetsLabel: String,
    val aggregationLabels: Map<String, String>,
)

/**
 * 评分规则公式提案弹窗（ADR-462 D6 · 对应服务端 `POST /data-proposals/formula`）。
 *
 * - 类型 = 合模分公式常数 / 综合分聚合口径（两类都是服务端 `target_type` 白名单值）；
 * - 目标常数下拉 = **服务端下发键集合**（`formula_meta.constants` / `aggregation`），
 *   当前值只读展示（禁端侧造键/改值——L1-018）；
 * - 建议值 / 理由 / 证据必填（与服务端五元组一致）；提交不直接改分，采纳才升版本重算；
 * - 网络请求由调用方 VM 执行（本组件只收集输入并回调，L1-003）。
 */
@Composable
fun SkillFormulaProposalDialog(
    composite: SkillCompositeFields,
    anchor: String,
    texts: SkillProposalTexts,
    submitting: Boolean,
    errorText: String?,
    onSubmit: (
        type: String,
        target: String,
        currentValue: String,
        proposedValue: String,
        reason: String,
        evidence: String,
    ) -> Unit,
    onClose: () -> Unit,
) {
    var type by remember { mutableStateOf(SkillFormulaProposal.TYPE_SKILL) }
    val targets: List<SkillProposalTarget> = remember(composite, type) {
        SkillFormulaProposal.targets(composite, type)
    }
    var target by remember(type, targets) { mutableStateOf(targets.firstOrNull()?.key ?: "") }
    var proposed by remember { mutableStateOf("") }
    var reason by remember { mutableStateOf("") }
    var evidence by remember { mutableStateOf("") }

    val current = targets.firstOrNull { it.key == target }?.currentValue ?: ""
    val canSubmit = SkillFormulaProposal.canSubmit(
        anchor = anchor.takeIf { it.isNotBlank() },
        target = target,
        proposedValue = proposed,
        reason = reason,
        evidence = evidence,
    ) && !submitting

    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.4f))
                .clickable(onClick = onClose)
                .semantics { testTag = "skill_formula_proposal_dialog" },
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
                    Text(
                        text = texts.title,
                        fontSize = Tokens.Text.TitleLargeSize,
                        fontWeight = FontWeight.Bold,
                        color = LoyThemeColors.TextPrimary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    Text(
                        text = texts.sub,
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.TextSecondary,
                        lineHeight = (Tokens.Text.CaptionSecondarySize.value * Tokens.Text.BodySmallLineHeight).sp,
                    )

                    Text(
                        text = texts.typeLabel,
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.TextSecondary,
                        modifier = Modifier.padding(top = Tokens.Spacing.Md),
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                        listOf(
                            SkillFormulaProposal.TYPE_SKILL to texts.typeSkill,
                            SkillFormulaProposal.TYPE_AGGREGATION to texts.typeAggregation,
                        ).forEach { (value, label) ->
                            ProposalChoiceRow(
                                label = label,
                                selected = type == value,
                                tag = "skill_formula_proposal_type_$value",
                                onClick = { type = value },
                            )
                        }
                    }

                    Text(
                        text = texts.targetLabel,
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.TextSecondary,
                        modifier = Modifier.padding(top = Tokens.Spacing.Md),
                    )
                    if (targets.isEmpty()) {
                        Text(
                            text = texts.noTargetsLabel,
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.TextTertiary,
                            modifier = Modifier.padding(vertical = Tokens.Spacing.Xs),
                        )
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                            targets.forEach { t ->
                                val label = if (type == SkillFormulaProposal.TYPE_AGGREGATION) {
                                    texts.aggregationLabels[t.key] ?: t.key
                                } else {
                                    t.key
                                }
                                ProposalChoiceRow(
                                    label = "$label = ${t.currentValue}",
                                    selected = target == t.key,
                                    tag = "skill_formula_proposal_target_${t.key}",
                                    onClick = { target = t.key },
                                )
                            }
                        }
                    }

                    ProposalField(
                        label = texts.currentLabel,
                        value = current.ifBlank { "—" },
                        placeholder = null,
                        readOnly = true,
                        onChange = {},
                    )
                    ProposalField(
                        label = texts.proposedLabel,
                        value = proposed,
                        placeholder = texts.proposedLabel,
                        readOnly = false,
                        onChange = { proposed = it.take(200) },
                    )
                    ProposalField(
                        label = texts.reasonLabel,
                        value = reason,
                        placeholder = texts.reasonLabel,
                        readOnly = false,
                        onChange = { reason = it.take(500) },
                    )
                    ProposalField(
                        label = texts.evidenceLabel,
                        value = evidence,
                        placeholder = texts.evidenceLabel,
                        readOnly = false,
                        onChange = { evidence = it.take(200) },
                    )
                    errorText?.let {
                        Text(
                            text = it,
                            fontSize = Tokens.Text.CaptionSize,
                            color = LoyThemeColors.Error,
                            modifier = Modifier.padding(top = Tokens.Spacing.Xs),
                        )
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = Tokens.Spacing.Md),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Lg),
                    ) {
                        Text(
                            text = texts.cancelLabel,
                            fontSize = Tokens.Text.BodySecondarySize,
                            color = LoyThemeColors.TextSecondary,
                            modifier = Modifier
                                .clickable(onClick = onClose)
                                .padding(vertical = Tokens.Spacing.Sm),
                        )
                        Button(
                            onClick = {
                                onSubmit(type, target, current, proposed.trim(), reason.trim(), evidence.trim())
                            },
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
                                .semantics { testTag = "skill_formula_proposal_submit" },
                        ) {
                            Text(
                                text = texts.submitLabel,
                                fontSize = Tokens.Text.BodySmallSize,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
    }
}

/** 单选行（类型 / 目标常数共用）。 */
@Composable
private fun ProposalChoiceRow(
    label: String,
    selected: Boolean,
    tag: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
            .background(if (selected) LoyThemeColors.PrimarySoft else LoyThemeColors.Background)
            .border(
                width = 1.dp,
                color = if (selected) LoyThemeColors.Primary else Color.Transparent,
                shape = RoundedCornerShape(Tokens.Radius.Ctrl),
            )
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm)
            .semantics { testTag = tag },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            fontSize = Tokens.Text.CaptionSize,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
            color = LoyThemeColors.TextPrimary,
        )
    }
}

/** 输入/只读字段（标签 + 输入框；readOnly 时仅展示当前值）。 */
@Composable
private fun ProposalField(
    label: String,
    value: String,
    placeholder: String?,
    readOnly: Boolean,
    onChange: (String) -> Unit,
) {
    Column(modifier = Modifier.padding(top = Tokens.Spacing.Sm)) {
        Text(
            text = label,
            fontSize = Tokens.Text.CaptionSecondarySize,
            color = LoyThemeColors.TextSecondary,
        )
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = Tokens.Spacing.Xs)
                .clip(RoundedCornerShape(Tokens.Radius.Ctrl))
                .background(LoyThemeColors.Background)
                .border(
                    width = 1.dp,
                    color = LoyThemeColors.Divider,
                    shape = RoundedCornerShape(Tokens.Radius.Ctrl),
                )
                .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        ) {
            if (value.isEmpty() && placeholder != null && !readOnly) {
                Text(
                    text = placeholder,
                    fontSize = Tokens.Text.BodySmallSize,
                    color = LoyThemeColors.TextTertiary,
                )
            }
            if (readOnly) {
                Text(
                    text = value,
                    fontSize = Tokens.Text.BodySmallSize,
                    color = LoyThemeColors.TextTertiary,
                )
            } else {
                BasicTextField(
                    value = value,
                    onValueChange = onChange,
                    textStyle = TextStyle(
                        fontSize = Tokens.Text.BodySmallSize,
                        color = LoyThemeColors.TextPrimary,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}
