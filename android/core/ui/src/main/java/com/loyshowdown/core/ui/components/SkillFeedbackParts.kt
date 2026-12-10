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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.data.model.SkillCompositeFields
import com.loyshowdown.core.data.model.SkillFeedbackSubmitResult
import com.loyshowdown.core.data.model.SkillFeedbackVerdict
import com.loyshowdown.core.data.model.SkillFormulaAggregation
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
        constants?.takeIf { it.isNotBlank() }?.let {
            Text(
                text = it,
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
                lineHeight = (Tokens.Text.CaptionSize.value * Tokens.Text.BodySmallLineHeight).sp,
            )
        }
        notes.forEach {
            Text(
                text = it,
                fontSize = Tokens.Text.CaptionSize,
                color = LoyThemeColors.TextTertiary,
                lineHeight = (Tokens.Text.CaptionSize.value * Tokens.Text.BodySmallLineHeight).sp,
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

/** 数值格式：整数不带小数，浮点保留两位去尾零（0.15 / 8 / 20）。 */
private fun fmt(v: Double): String =
    if (v == v.toLong().toDouble()) v.toLong().toString() else String.format("%.2f", v).trimEnd('0').trimEnd('.')

/** 带符号 delta（+1.5 / -0.8 / 0）。 */
private fun fmtDelta(v: Double): String {
    val r = Math.round(v * 100.0) / 100.0
    return if (r > 0) "+${fmt(r)}" else fmt(r)
}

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
    val baseText = if (c.defaulted) labels.defaultBadge else c.baseScore?.let { fmt(it) } ?: "—"
    val formulaText = c.formulaMeta?.let { meta ->
        val name = meta.name ?: "—"
        if (meta.version != null) "$name v${meta.version}" else name
    } ?: "—"
    val correctionText =
        "${fmtDelta(c.delta)} · ${labels.samples} ${c.samples} · correction v${c.correctionVersion ?: "—"}"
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
        labels.aggregationLabels["gain"]?.let { "$it ${fmt(a.gain)}" },
        labels.aggregationLabels["cap"]?.let { "$it ${fmt(a.cap)}" },
        labels.aggregationLabels["shrink_k"]?.let { "$it ${fmt(a.shrinkK)}" },
        labels.aggregationLabels["default_base"]?.let { "$it ${fmt(a.defaultBase)}" },
        labels.aggregationLabels["reason_weight_full_chars"]?.let { "$it ${a.reasonWeightFullChars}" },
    )

/** 离线回退时 seen_score/seen_version 的取值来源（对齐 Web compositeAnchor 缺失分支）。 */
fun anchorOrNull(composite: SkillCompositeFields?): String? = composite?.anchor
