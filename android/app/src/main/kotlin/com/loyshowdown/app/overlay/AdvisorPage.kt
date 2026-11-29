package com.loyshowdown.app.overlay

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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.app.R
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.ui.theme.loyPalette

/**
 * 悬浮助手 · AI 军师页（ADR-206 D4 · B5 · Android 形态）。
 *
 * 纯视图（L1-003）：数据来自 [AdvisorPageModel]（`AdvisorModelBuilder` 装配）。
 *
 * 布局（用户定稿：左右两侧、**不堆叠**）：
 * - 左列 = 我方动作价值（胜率降序，主键 action_id，展示名只作 label）；
 * - 右列 = 敌方动作价值（E4：**我方胜率**升序，最危险在上 + 最佳应对）；
 *   无 E4 表时标 `暂无价值估算` 并用预测概率/威胁占位（禁止反推冒充）；
 * - 下方 = 文本区两档：指挥档（结论 + ≤3 条倾向带证据锚点 + 风险）/ 分析档（原五区块文案）。
 *
 * @param mode 当前文本档（command | analysis）；切换由宿主持有
 */
@Composable
fun AdvisorPage(
    model: AdvisorPageModel,
    mode: String,
    onModeChange: ((String) -> Unit)?,
    analysis: AnalysisText?,
    /** ADR-244（B26）：阵亡补位窗口；active=true 时置顶显示并暂停常规建议。 */
    forcedSwitch: ForcedSwitchUi? = null,
) {
    val palette = loyPalette()
    val forcedActive = forcedSwitch?.active == true
    Column(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (forcedActive && forcedSwitch != null) {
            ForcedSwitchCard(forcedSwitch, palette)
            // 窗口内暂停常规建议：旧建议属上一回合（换人后局面已变），继续显示会误导。
            Text(
                text = stringResource(R.string.overlay_advisor_paused),
                fontSize = 8.5.sp,
                color = palette.warning,
            )
            return@Column
        }
        // 页头：标题 + 两档切换
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(stringResource(R.string.overlay_advisor_title), fontSize = 10.sp, color = palette.textSecondary)
            Text(
                if (model.enemyEstimated) stringResource(R.string.overlay_advisor_enemy_estimated)
                else stringResource(R.string.overlay_advisor_two_cols),
                fontSize = 8.5.sp,
                color = palette.textTertiary,
            )
            Spacer(Modifier.weight(1f))
            listOf(
                "command" to stringResource(R.string.overlay_advisor_mode_command),
                "analysis" to stringResource(R.string.overlay_advisor_mode_analysis),
            ).forEach { (key, label) ->
                val on = mode == key
                Text(
                    text = label,
                    fontSize = 9.sp,
                    color = if (on) palette.primary else palette.textSecondary,
                    modifier = Modifier
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .background(if (on) palette.primary.copy(alpha = 0.18f) else palette.backgroundSecondary)
                        .border(1.dp, if (on) palette.primary else palette.divider, RoundedCornerShape(Tokens.Radius.Sm))
                        .clickable { onModeChange?.invoke(key) }
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                )
            }
        }
        // 双列（左右并排，永不堆叠）
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ActionColumn(
                title = stringResource(R.string.overlay_advisor_my_values),
                accent = palette.primary,
                rows = model.myActions,
                empty = stringResource(R.string.overlay_advisor_no_advice),
                showDelta = true,
                modifier = Modifier.weight(1f),
            )
            Box(
                modifier = Modifier
                    .width(1.dp)
                    .heightIn(min = 60.dp)
                    .background(palette.divider),
            )
            ActionColumn(
                title = if (model.enemyEstimated) stringResource(R.string.overlay_advisor_enemy_pred)
                else stringResource(R.string.overlay_advisor_enemy_values),
                accent = Tokens.Colors.Error,
                rows = model.enemyActions,
                empty = stringResource(R.string.overlay_advisor_no_pred),
                showDelta = false,
                modifier = Modifier.weight(1f),
            )
        }
        // 文本区
        val briefing = model.briefing
        if (mode == "analysis" && analysis != null) {
            AnalysisBlock(analysis)
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = briefing.conclusion,
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.Medium,
                    color = palette.textPrimary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                briefing.enemyTendencies.forEach { t ->
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("·", fontSize = 9.sp, color = palette.textTertiary)
                        Text(
                            text = t.text,
                            fontSize = 9.sp,
                            color = palette.textSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        t.evidence.firstOrNull()?.let { ev ->
                            Text(
                                text = "〔${ev.removePrefix("模型输出：").removePrefix("协议账本：")}〕",
                                fontSize = 7.5.sp,
                                color = palette.textTertiary,
                                maxLines = 1,
                            )
                        }
                    }
                }
                briefing.risk?.let { risk ->
                    Text(
                        text = stringResource(R.string.overlay_advisor_risk, risk),
                        fontSize = 9.sp,
                        color = Tokens.Colors.Error,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

/** 分析档文本（原五区块的纯文本摘要；LLM 讲解由主窗另给）。 */
data class AnalysisText(
    val summary: String,
    val reason: String,
    val annotations: List<String> = emptyList(),
)

@Composable
private fun AnalysisBlock(text: AnalysisText) {
    val palette = loyPalette()
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(text.summary, fontSize = 10.sp, color = palette.textPrimary, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (text.reason.isNotBlank()) {
            Text(text.reason, fontSize = 9.sp, color = palette.textSecondary, maxLines = 3, overflow = TextOverflow.Ellipsis)
        }
        text.annotations.take(3).forEach {
            Text("· $it", fontSize = 8.5.sp, color = palette.textTertiary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun ActionColumn(
    title: String,
    accent: androidx.compose.ui.graphics.Color,
    rows: List<AdvisorActionRow>,
    empty: String,
    showDelta: Boolean,
    modifier: Modifier = Modifier,
) {
    val palette = loyPalette()
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
            text = title,
            fontSize = 8.5.sp,
            fontWeight = FontWeight.Bold,
            color = accent,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (rows.isEmpty()) {
            Text(empty, fontSize = 9.sp, color = palette.textTertiary)
            return@Column
        }
        rows.forEach { row ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = row.label,
                    fontSize = 9.sp,
                    color = palette.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                row.winRate?.let { wr ->
                    Text(
                        text = formatPct(wr),
                        fontSize = 9.5.sp,
                        fontWeight = FontWeight.Medium,
                        color = palette.textPrimary,
                    )
                } ?: row.probability?.let { p ->
                    // 无价值表：只给概率（estimated 语义），不伪装成胜率。
                    Text("${formatPct(p)}", fontSize = 9.sp, color = palette.textTertiary)
                } ?: run {
                    // ADR-253：胜率被诚实降级（平局/饱和）或引擎未给 ⇒ 显「—」而不是留白
                    // （留白会被读成「0 或没算」，与 L1-019 的显式口径冲突）。
                    if (!row.estimated) {
                        Text("—", fontSize = 9.sp, color = palette.textTertiary)
                    }
                }
                if (showDelta) {
                    row.deltaVsBaseline?.let { d ->
                        Text(
                            text = if (d >= 0) "+${pp(d)}" else pp(d),
                            fontSize = 8.sp,
                            color = if (d >= 0) Tokens.Colors.Success else Tokens.Colors.Error,
                        )
                    }
                }
                row.bestResponseLabel?.let { best ->
                    Text(
                        text = "→$best",
                        fontSize = 7.5.sp,
                        color = palette.textTertiary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.width(46.dp),
                    )
                }
            }
        }
    }
}

/**
 * 阵亡补位面板（ADR-244 D5 · B26；桌面 `ForcedSwitchPanel` 同义）。
 *
 * 诚实口径（**必须保留**，与桌面一致）：
 * - 无候选 ⇒「已捕捉到阵亡信号，等待引擎补位请求」（不列假候选）；
 * - 无价值网（`rankSource != value_net`）⇒ 明示「不排名」，胜率列显示 `—`；
 * - 有估值 ⇒ 标注「补位后估值（不含后续回合演化）」，不冒充全局胜率。
 */
@Composable
private fun ForcedSwitchCard(data: ForcedSwitchUi, palette: com.loyshowdown.core.ui.theme.LoyPalette) {
    val ranked = data.rankSource == "value_net"
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .background(palette.warning.copy(alpha = 0.10f))
            .border(1.dp, palette.warning.copy(alpha = 0.45f), RoundedCornerShape(Tokens.Radius.Sm))
            .padding(6.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(
            text = if (data.deadPet.isNotBlank()) {
                stringResource(R.string.overlay_forced_title_named, data.deadPet)
            } else {
                stringResource(R.string.overlay_forced_title)
            },
            fontSize = 10.sp,
            fontWeight = FontWeight.Bold,
            color = palette.warning,
        )
        // 双源标注：两个来源都到才是硬信号（用户 2026-10-31 裁定「分歧以协议为显示真值」）。
        Text(
            text = when (data.source) {
                "both" -> stringResource(R.string.overlay_forced_src_both)
                "protocol" -> stringResource(R.string.overlay_forced_src_protocol)
                else -> stringResource(R.string.overlay_forced_src_engine)
            },
            fontSize = 7.5.sp,
            color = palette.textTertiary,
        )
        if (data.candidates.isEmpty()) {
            Text(
                text = data.note.ifBlank { stringResource(R.string.overlay_forced_waiting) },
                fontSize = 8.5.sp,
                color = palette.textSecondary,
            )
            return@Column
        }
        data.candidates.forEach { c ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = c.pet.ifBlank { stringResource(R.string.overlay_slot_no, c.petIndex + 1) },
                    fontSize = 9.sp,
                    color = palette.textPrimary,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = stringResource(R.string.overlay_hp_speed, (c.hpPct * 100).toInt(), c.speed),
                    fontSize = 8.sp,
                    color = palette.textTertiary,
                )
                // 无价值网 ⇒ 「—」：不用别的口径补一个胜率（L1-019）。
                Text(
                    text = c.winRate?.let { formatPct(it) } ?: "—",
                    fontSize = 9.5.sp,
                    fontWeight = FontWeight.Medium,
                    color = if (c.winRate != null) palette.textPrimary else palette.textTertiary,
                )
            }
        }
        Text(
            text = if (ranked) {
                data.note.ifBlank { stringResource(R.string.overlay_forced_note_ranked) }
            } else {
                stringResource(R.string.overlay_forced_note_unranked)
            },
            fontSize = 7.5.sp,
            color = palette.textTertiary,
        )
    }
}

private fun formatPct(v: Double): String {
    val scaled = ((v * 100) * 10 + 0.5).toInt() / 10.0
    return if (scaled == scaled.toLong().toDouble()) "${scaled.toLong()}%" else "${scaled}%"
}

private fun pp(v: Double): String {
    val scaled = ((v * 100) * 10 + if (v >= 0) 0.5 else -0.5).toInt() / 10.0
    val text = if (scaled == scaled.toLong().toDouble()) scaled.toLong().toString() else scaled.toString()
    return "${text}pp"
}
