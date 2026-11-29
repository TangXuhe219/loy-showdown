/**
 * 阵容编辑页 AI 军师悬浮球（ADR-060 v1.7 M4-Android · AD-7 UI 形态契约 Compose 等价；
 * ADR-076 P3b：LLM 对话接入，解除 ADR-045 Android `[PENDING]`）。
 *
 * 用户拍板（2026-09-24）：「做成悬浮球然后拟人化的出来一个类似漫画的气泡那样的效果，
 * 点击悬浮球后会出现一个小输入框，和回车的按钮，点击或者直接回车就能够发送」。
 *
 * 能力形态（ADR-076 P3b 起）：
 * - **本地确定性（零计费）**：待机语（弱点/覆盖面感知）+ 威胁交叉视图 + 反制推荐卡；
 * - **LLM 对话（SSE 流式）**：完整队伍配置经 context 字段注入服务端【用户上下文】块
 *   （与 Web 同名同义契约）；正文/思考/提案分通道渲染；配队提案卡（服务端已校验：
 *   LLM 出选择、引擎出数值+校验——F8 修订口径）一键带入；
 * - **档案自动选择**：取服务端已存档案（默认优先）；Android 首版不做档案 CRUD（留 Web 端），
 *   无档案时显式引导，禁止伪 AI 兜底（L1-019）。
 *
 * 合规：L1-003（UI 仅渲染）/ L1-007（令牌）/ CORR-BATTLE-006 边界（赛前域，不触对战内）。
 */
package com.loyshowdown.feature.team.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Face
import androidx.compose.material.icons.filled.Send
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.team.viewmodel.AiChatMessageUi
import com.loyshowdown.feature.team.viewmodel.AiTeamProposalUi
import com.loyshowdown.feature.team.viewmodel.CounterPickV2Ui
import com.loyshowdown.feature.team.viewmodel.ThreatCrossUi

private val BubbleOffsetBottom = 88.dp // 布局常量：悬浮球气泡底部偏移
private val FloatingBallSize = 56.dp // 布局常量：悬浮球直径
private val FloatingMenuBottomInset = 152.dp // 布局常量：悬浮菜单底部内嵌

/**
 * 剥离正文中的 ```proposal 围栏块（与 Web stripProposalBlocks 同义）：提案卡由消息的
 * proposal 字段渲染，正文里的原始 JSON 围栏不重复展示。
 */
private fun stripProposalBlocks(text: String): String =
    text.replace(Regex("```proposal[\\s\\S]*?```"), "")
        .replace(Regex("```proposal[\\s\\S]*$"), "")
        .trim()

/** 悬浮球军师（阵容编辑页右下角；页面级 Box 内 BottomEnd 对齐挂载）。 */
@Composable
fun AdvisorFloatBall(
    idleSpeech: String,
    threatCross: List<ThreatCrossUi>,
    v2Pick: CounterPickV2Ui?,
    messages: List<AiChatMessageUi>,
    streaming: Boolean,
    profileMissing: Boolean,
    onAsk: (String) -> Unit,
    onAdoptProposal: (AiTeamProposalUi) -> Unit,
    modifier: Modifier = Modifier,
) {
    var expanded by remember { mutableStateOf(false) }
    var draft by remember { mutableStateOf("") }
    val scroll = rememberScrollState()

    // 新消息 / 流式期间自动滚到底（用户手动上滚后下一条增量仍吸底）
    LaunchedEffect(messages.size, messages.lastOrNull()?.content?.length, streaming) {
        if (expanded) scroll.animateScrollTo(scroll.maxValue)
    }

    // 待机漫画气泡（未展开时；2026-11-20 实机：原在球左侧会盖住页面底部输入区，
    // 改为球正上方，尾巴由气泡形态承担）
    AnimatedVisibility(visible = !expanded, modifier = modifier) {
        Bubble(
            text = idleSpeech,
            modifier = Modifier.padding(
                end = Tokens.Spacing.Xl,
                bottom = BubbleOffsetBottom + FloatingBallSize + Tokens.Spacing.Sm,
            ),
        )
    }

    // 悬浮球（拟人化：主色圆 + 脸；流式期间呼吸提示由内容区呈现）
    Box(
        modifier = modifier
            .padding(end = Tokens.Spacing.Xl, bottom = BubbleOffsetBottom)
            .size(FloatingBallSize)
            .background(
                brush = androidx.compose.ui.graphics.Brush.radialGradient(
                    colors = listOf(LoyThemeColors.Primary, LoyThemeColors.Primary.copy(alpha = 0.75f)),
                ),
                shape = CircleShape,
            )
            .border(2.dp, LoyThemeColors.Primary, CircleShape)
            .clickable { expanded = !expanded },
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = Icons.Filled.Face,
            contentDescription = "AI 军师",
            tint = Color.White,
            modifier = Modifier.size(32.dp),
        )
    }

    // 展开面板（BottomEnd 弹出；宽 340dp、限高滚动）
    AnimatedVisibility(visible = expanded, modifier = modifier) {
            Column(
                modifier = Modifier
                    .padding(start = Tokens.Spacing.Lg, end = Tokens.Spacing.Lg, bottom = FloatingMenuBottomInset)
                    .width(340.dp)
                .background(
                    color = MaterialTheme.colorScheme.surface,
                    shape = RoundedCornerShape(Tokens.Radius.Lg),
                )
                .border(1.dp, LoyThemeColors.Divider, RoundedCornerShape(Tokens.Radius.Lg)),
        ) {
            // 头
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(text = "AI 军师", fontSize = Tokens.Text.TitleSmallSize, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface)
                if (profileMissing) {
                    Text(
                        text = "需先在电脑端配置模型档案",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = LoyThemeColors.Warning,
                        modifier = Modifier.padding(start = Tokens.Spacing.Sm),
                    )
                }
                Spacer(Modifier.weight(1f))
                Icon(
                    imageVector = Icons.Filled.Close,
                    contentDescription = "收起",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .size(18.dp)
                        .clickable { expanded = false },
                )
            }
            // 内容（限高滚动：待机语 → 本地建议区（威胁/反制）→ LLM 对话流）
            Column(
                modifier = Modifier
                    .heightIn(max = 380.dp)
                    .verticalScroll(scroll)
                    .padding(Tokens.Spacing.Md),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                if (messages.isEmpty()) {
                    Bubble(text = idleSpeech)
                    if (threatCross.isNotEmpty()) {
                        Text(text = "热门威胁", fontSize = Tokens.Text.LabelMediumSize, fontWeight = FontWeight.SemiBold, color = LoyThemeColors.Warning)
                        threatCross.forEach { row -> ThreatCrossRow(row) }
                    }
                    v2Pick?.let { pick ->
                        Text(text = "反制推荐（伤害实证）", fontSize = Tokens.Text.LabelMediumSize, fontWeight = FontWeight.SemiBold, color = LoyThemeColors.Primary)
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.3f), RoundedCornerShape(Tokens.Radius.Md))
                                .padding(Tokens.Spacing.Sm),
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                                Text(text = pick.petName, fontSize = Tokens.Text.BodySecondarySize, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)
                                Text(
                                    text = if (pick.direction == "magical") "魔攻向" else "物攻向",
                                    fontSize = Tokens.Text.CaptionSecondarySize,
                                    color = LoyThemeColors.Success,
                                )
                            }
                            Text(
                                text = "配装: " + pick.skills.joinToString("、"),
                                fontSize = Tokens.Text.CaptionSecondarySize,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            if (pick.reasons.isNotEmpty()) {
                                Text(
                                    text = pick.reasons.take(3).joinToString("；"),
                                    fontSize = Tokens.Text.CaptionSecondarySize,
                                    lineHeight = 15.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
                // LLM 对话流（ADR-076 P3b）：用户右对齐主色气泡；军师漫画气泡
                messages.forEach { m -> ChatMessageRow(m, onAdoptProposal) }
                if (streaming) {
                    Text(
                        text = "军师思考中…",
                        fontSize = Tokens.Text.CaptionSecondarySize,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            // 输入区（UI 契约形态：小输入框 + 发送；流式期间禁发）
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f))
                    .padding(Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                OutlinedTextField(
                    value = draft,
                    onValueChange = { draft = it },
                    modifier = Modifier.weight(1f),
                    placeholder = { Text(text = "问问军师…", fontSize = Tokens.Text.BodySecondarySize) },
                    textStyle = MaterialTheme.typography.bodySmall,
                    singleLine = true,
                    enabled = !streaming,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = LoyThemeColors.Primary,
                        unfocusedBorderColor = LoyThemeColors.Divider,
                    ),
                )
                Icon(
                    imageVector = Icons.Filled.Send,
                    contentDescription = "发送",
                    tint = if (streaming) LoyThemeColors.Divider else LoyThemeColors.Primary,
                    modifier = Modifier
                        .size(24.dp)
                        .clickable(enabled = !streaming && draft.isNotBlank()) {
                            onAsk(draft)
                            draft = ""
                        },
                )
            }
        }
    }
}

/** 单条对话消息（user=右对齐主色底；assistant=漫画气泡，含思考/提案/错误分通道渲染）。 */
@Composable
private fun ChatMessageRow(m: AiChatMessageUi, onAdoptProposal: (AiTeamProposalUi) -> Unit) {
    if (m.role == "user") {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 48.dp),
            contentAlignment = Alignment.CenterEnd,
        ) {
            Text(
                text = m.content,
                fontSize = Tokens.Text.CaptionSize,
                lineHeight = 17.sp,
                color = Color.White,
                modifier = Modifier
                    .background(LoyThemeColors.Primary, RoundedCornerShape(Tokens.Radius.Lg))
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            )
        }
        return
    }
    // assistant：漫画气泡（白底黑描边；正文剥离 proposal 围栏，提案由卡片渲染）
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(end = 24.dp),
        horizontalAlignment = Alignment.Start,
    ) {
        if (m.content.isNotBlank()) {
            Bubble(text = stripProposalBlocks(m.content), modifier = Modifier.widthIn(max = 264.dp))
        }
        if (m.status == "streaming" && m.content.isBlank() && m.thinking.isNullOrBlank()) {
            // 尚无正文且无思考（等待首字节）
            Text(text = "…", fontSize = Tokens.Text.CaptionSize, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        // 多提案逐卡渲染（2026-10-06 拓展，≤3）；兼容单卡（proposals 为空时回落 proposal）
        val cards = if (m.proposals.isNotEmpty()) m.proposals else m.proposal?.let { listOf(it) } ?: emptyList()
        cards.forEach { p -> ProposalCard(p, onAdoptProposal) }
        if (m.groundedWarning.isNotEmpty()) {
            Text(
                text = "⚠ 回答包含未在项目数据中出现的名称：${m.groundedWarning.take(4).joinToString("、")}（谨慎采信）",
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = LoyThemeColors.Error,
            )
        }
        m.error?.let { err ->
            Text(text = err, fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.Error)
        }
    }
}

/** 配队提案卡（服务端已校验；虚线描边小卡 + 带入按钮——与 Web 提案卡同形态语义）。 */
@Composable
private fun ProposalCard(p: AiTeamProposalUi, onAdopt: (AiTeamProposalUi) -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(LoyThemeColors.Primary.copy(alpha = 0.06f), RoundedCornerShape(Tokens.Radius.Md))
            .border(1.dp, LoyThemeColors.Primary, RoundedCornerShape(Tokens.Radius.Md))
            .padding(Tokens.Spacing.Md),
        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            Text(text = p.petName, fontSize = Tokens.Text.BodySecondarySize, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface)
            Text(text = p.typesZh, fontSize = Tokens.Text.CaptionSecondarySize, color = MaterialTheme.colorScheme.onSurfaceVariant)
            p.direction?.let {
                Text(
                    text = if (it == "magical") "魔攻向" else "物攻向",
                    fontSize = Tokens.Text.CaptionSecondarySize,
                    color = LoyThemeColors.Success,
                )
            }
            Spacer(Modifier.weight(1f))
            Text(text = "配队提案", fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.Primary)
        }
        p.nature?.let { Text(text = "性格：$it", fontSize = Tokens.Text.CaptionSecondarySize, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        if (p.skills.isNotEmpty()) {
            Text(
                text = p.skills.joinToString("、") { it.name },
                fontSize = Tokens.Text.CaptionSecondarySize,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (p.targets.isNotEmpty()) {
            Text(text = "针对：" + p.targets.joinToString("、"), fontSize = Tokens.Text.CaptionSecondarySize, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        p.reasons.firstOrNull()?.let {
            Text(text = it, fontSize = Tokens.Text.CaptionSecondarySize, lineHeight = 15.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        p.warnings.forEach { w ->
            Text(text = "⚠ $w", fontSize = Tokens.Text.CaptionSecondarySize, color = LoyThemeColors.Warning)
        }
        Text(
            text = "带入队伍",
            fontSize = Tokens.Text.BodySecondarySize,
            fontWeight = FontWeight.Bold,
            color = Color.White,
            modifier = Modifier
                .fillMaxWidth()
                .background(LoyThemeColors.Primary, RoundedCornerShape(Tokens.Radius.Md))
                .clickable { onAdopt(p) }
                .padding(vertical = Tokens.Spacing.Xs),
            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
        )
    }
}

/** 漫画对话气泡（白底黑描边 + 硬阴影，AD-7 契约形态）。 */
@Composable
private fun Bubble(text: String, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .width(240.dp)
            .background(color = Color.White, shape = RoundedCornerShape(Tokens.Radius.Xl))
            .border(2.dp, Tokens.Overlay.Ink, RoundedCornerShape(Tokens.Radius.Xl)),
    ) {
        Text(
            text = text,
            fontSize = Tokens.Text.CaptionSize,
            lineHeight = 17.sp,
            color = Tokens.Overlay.Ink,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
        )
    }
}
