package com.loyshowdown.feature.team.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.loyshowdown.core.ui.components.PetHeadImage
import com.loyshowdown.core.ui.components.RadarChart
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.team.viewmodel.TeamEditViewModel
import kotlin.math.roundToInt

private val CATEGORY_ORDER = listOf("pet_swap", "nature", "iv", "bloodline", "skill")
private val CATEGORY_LABEL = mapOf(
    "pet_swap" to "精灵",
    "nature" to "性格",
    "iv" to "个体",
    "bloodline" to "血脉",
    "skill" to "技能",
)

private fun JsonObject.jStr(key: String, fallback: String = ""): String =
    get(key)?.takeIf { it.isJsonPrimitive }?.asString ?: fallback

private fun JsonObject.jInt(key: String, fallback: Int = 0): Int =
    get(key)?.takeIf { it.isJsonPrimitive }?.asInt ?: fallback

private fun JsonObject.jDbl(key: String, fallback: Double = 0.0): Double =
    get(key)?.takeIf { it.isJsonPrimitive }?.asDouble ?: fallback

private fun JsonObject.jArr(key: String): JsonArray? =
    get(key)?.takeIf { it.isJsonArray }?.asJsonArray

private fun JsonArray.join(separator: String): String =
    (0 until size()).joinToString(separator) { it -> get(it).asString }

private fun JsonObject.jObj(key: String): JsonObject? =
    get(key)?.takeIf { it.isJsonObject }?.asJsonObject

/**
 * 配队分析报告（ADR-368 批 1 · Android）。
 *
 * 只读渲染 Rust `lineup_analysis/v1` JSON；应用/撤销由 TeamEditViewModel 执行。
 * 手机竖屏单列，宽屏自然由 Dialog 全屏 + 单列承接（v1 不做双栏）。
 */
@Composable
fun LineupAnalysisSheet(
    state: TeamEditViewModel.UiState,
    onClose: () -> Unit,
    onToggle: (String) -> Unit,
    onSelectAll: (Boolean) -> Unit,
    onApplyOne: (String) -> Unit,
    onApplySelected: () -> Unit,
    onUndo: () -> Unit,
    onRetry: () -> Unit,
    onAskAi: (String) -> Unit,
    onApplyAiPick: (String) -> Unit,
) {
    if (!state.lineupAnalysisOpen) return
    Dialog(
        onDismissRequest = onClose,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        Surface(modifier = Modifier.fillMaxSize(), color = Tokens.Colors.Background) {
            Column(Modifier.fillMaxSize()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Md),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text("配队分析", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
                        Text(
                            "整队打法定位 + 字段级建议",
                            style = MaterialTheme.typography.bodySmall,
                            color = Tokens.Colors.TextSecondary,
                        )
                    }
                    TextButton(onClick = onClose) { Text("关闭") }
                }

                if (state.lineupAnalysisBusy) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(Tokens.Spacing.Xl),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                        Spacer(Modifier.height(Tokens.Spacing.Md))
                        Text("正在分析：读取阵容 → 计算速度/伤害阈值 → 生成建议…", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
                    }
                }

                state.lineupAnalysisError?.let { error ->
                    Surface(
                        color = Tokens.Colors.ErrorBg,
                        shape = RoundedCornerShape(Tokens.Radius.Md),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                    ) {
                        Row(Modifier.padding(Tokens.Spacing.Sm), verticalAlignment = Alignment.CenterVertically) {
                            Text(error, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.Error)
                            TextButton(onClick = onRetry) { Text("重试") }
                        }
                    }
                }

                val analysis = state.lineupAnalysis
                if (analysis != null) {
                    LazyColumn(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth(),
                        contentPadding = androidx.compose.foundation.layout.PaddingValues(
                            start = Tokens.Spacing.Lg,
                            end = Tokens.Spacing.Lg,
                            top = Tokens.Spacing.Sm,
                            bottom = Tokens.Spacing.Lg,
                        ),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                    ) {
                        item { SummaryBlock(analysis) }
                        item { TeamShapeBlock(analysis) }
                        item { AiReportBlock(state, onAskAi, onApplyAiPick) }
                        item { PackageBlock(analysis) }
                        item { TacticalBlock(analysis) }
                        item { PlaybookBlock(analysis) }
                        item { PetBlock(analysis, state) }
                        item { SpeedBlock(analysis) }
                        item { ThreatBlock(analysis) }
                        item { MatchupBlock(analysis) }
                        item { PlanBlock(analysis) }
                        item { RuleModifierBlock(analysis) }
                        item { OptimizationBlock(analysis, state, onToggle, onSelectAll, onApplyOne) }
                        item { DataQualityBlock(analysis) }
                    }
                } else {
                    Spacer(Modifier.weight(1f))
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    TextButton(onClick = onRetry) { Text("重新分析") }
                    TextButton(onClick = onUndo, enabled = state.lineupAnalysisSnapshot != null) { Text("撤销") }
                    Spacer(Modifier.weight(1f))
                    Button(onClick = onApplySelected, enabled = state.lineupAnalysisSelected.isNotEmpty() && !state.lineupAnalysisBusy) {
                        Text("应用选中（${state.lineupAnalysisSelected.size}）")
                    }
                }
            }
        }
    }
}

@Composable
private fun ReportSection(title: String, content: @Composable ColumnScope.() -> Unit) {
    Surface(
        color = Tokens.Colors.Surface,
        shape = RoundedCornerShape(Tokens.Radius.Lg),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(Tokens.Spacing.Md)) {
            Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            content()
        }
    }
}

// 约束文案由服务端 system 后缀单源持有（ADR-421 P1④ / CORR-AI-004）：
// 客户端只发任务与上下文，不再手抄 picks/patches 契约。
private const val AI_REPORT_QUESTION =
    "请基于【用户上下文】中的引擎分析与打法知识，生成这套配队的分析报告。"

@Composable
private fun AiReportBlock(
    state: TeamEditViewModel.UiState,
    onAskAi: (String) -> Unit,
    onApplyAiPick: (String) -> Unit,
) {
    ReportSection("AI 参谋") {
        Text(
            "从引擎建议中挑最多 3 条并解释；应用仍走引擎复算。Android 首版为单轮，自由 patch 暂由 Web/Windows 提供。",
            style = MaterialTheme.typography.labelSmall,
            color = Tokens.Colors.TextTertiary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Button(
            onClick = { onAskAi(AI_REPORT_QUESTION) },
            enabled = !state.lineupAiStreaming,
        ) {
            Text(if (state.lineupAiText.isBlank()) "AI 解读" else "重新解读")
        }
        if (state.lineupAiStreaming) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
        }
        state.lineupAiError?.let {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Text(it, style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.Warning)
        }
        if (state.lineupAiText.isNotBlank()) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text(
                state.lineupAiText,
                style = MaterialTheme.typography.bodySmall,
                color = Tokens.Colors.TextSecondary,
            )
        }
        if (state.lineupAiPicks.isNotEmpty()) {
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Text("AI 推荐应用（从引擎建议中选）", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
            state.lineupAiPicks.forEach { pick ->
                Surface(
                    color = Tokens.Colors.SurfaceSecondary,
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                    modifier = Modifier.fillMaxWidth().padding(top = Tokens.Spacing.Xs),
                ) {
                    Column(Modifier.padding(Tokens.Spacing.Sm)) {
                        Text(
                            "槽${pick.slot + 1} ${pick.pet}",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Bold,
                            color = Tokens.Colors.TextPrimary,
                        )
                        Text(
                            "${pick.before} → ${pick.after}",
                            style = MaterialTheme.typography.bodySmall,
                            color = Tokens.Colors.TextSecondary,
                        )
                        if (pick.why.isNotBlank()) {
                            Text(pick.why, style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
                        }
                        Text(pick.expectedGain, style = MaterialTheme.typography.labelSmall, color = Tokens.Colors.TextTertiary)
                        TextButton(onClick = { onApplyAiPick(pick.id) }) { Text("应用") }
                    }
                }
            }
        }
    }
}

@Composable
private fun SummaryBlock(analysis: JsonObject) {
    val summary = analysis.jObj("summary") ?: return
    val primary = summary.jObj("archetype")?.jObj("primary")
    val projection = analysis.jObj("projection")
    ReportSection("打法定位") {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                primary?.jStr("label", "未知") ?: "未知",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                color = Tokens.Colors.Primary,
            )
            Spacer(Modifier.width(Tokens.Spacing.Sm))
            Text(
                "置信 ${((primary?.jDbl("confidence", 0.0) ?: 0.0) * 100).toInt()}%",
                style = MaterialTheme.typography.bodySmall,
                color = Tokens.Colors.TextSecondary,
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(summary.jStr("headline"), style = MaterialTheme.typography.bodyMedium, color = Tokens.Colors.TextPrimary)
        summary.jArr("win_conditions")?.forEach { el ->
            val wc = el.asJsonObject
            Text("· 胜负手：${wc.jStr("text")}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
        }
        summary.get("biggest_risk")?.takeIf { it.isJsonPrimitive }?.asString?.let {
            Text("最大风险：$it", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.Error)
        }
        if (projection != null) {
            val before = projection.jObj("before")
            val after = projection.jObj("after")
            val bSpeed = before?.jObj("speed_band")?.jInt("median", 0) ?: 0
            val aSpeed = after?.jObj("speed_band")?.jInt("median", 0) ?: 0
            val bCov = before?.jInt("coverage_count", 0) ?: 0
            val aCov = after?.jInt("coverage_count", 0) ?: 0
            val bAns = before?.jInt("threat_answers", 0) ?: 0
            val aAns = after?.jInt("threat_answers", 0) ?: 0
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Surface(color = Tokens.Colors.BackgroundSecondary, shape = RoundedCornerShape(Tokens.Radius.Md)) {
                Column(Modifier.padding(Tokens.Spacing.Sm)) {
                    Text(
                        "若全部应用：速度中位 $bSpeed→$aSpeed；克制覆盖 $bCov→$aCov；有应答威胁 $bAns→$aAns",
                        style = MaterialTheme.typography.bodySmall,
                        color = Tokens.Colors.TextSecondary,
                    )
                    projection.jArr("notes")?.forEach { note ->
                        Text(note.asString, style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextTertiary)
                    }
                }
            }
        }
    }
}

@Composable
private fun TeamShapeBlock(analysis: JsonObject) {
    val shape = parseTeamShape(analysis) ?: return
    val values = shape.axes.map { it.value.toFloat() }
    val labels = shape.axes.map { it.label }
    val displayValues = values.map { "${(it * 100).roundToInt()}%" }
    ReportSection("队伍画像") {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            QuadrantMap(x = shape.x, y = shape.y)
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            RadarChart(
                values = values,
                labels = labels,
                modifier = Modifier.size(240.dp),
                displayValues = displayValues,
            )
            Text(
                "绝对刻度 0~1 · 非 meta 百分位",
                style = MaterialTheme.typography.labelSmall,
                color = Tokens.Colors.TextTertiary,
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Sm))
        shape.axes.forEachIndexed { i, axis ->
            val evidence = axis.evidence.joinToString("；")
            Text(
                buildString {
                    append(labels[i])
                    append(' ')
                    append((values[i] * 100).roundToInt())
                    append('%')
                    if (evidence.isNotBlank()) {
                        append(" · ")
                        append(evidence)
                    }
                },
                style = MaterialTheme.typography.labelSmall,
                color = Tokens.Colors.TextSecondary,
            )
        }
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        Text(
            "画像描述构筑意图，不是胜率预测；六轴不正交，面积不代表强度。",
            style = MaterialTheme.typography.labelSmall,
            color = Tokens.Colors.TextTertiary,
        )
    }
}

@Composable
private fun QuadrantMap(x: Double, y: Double) {
    val cx = x.coerceIn(0.0, 1.0).toFloat()
    val cy = y.coerceIn(0.0, 1.0).toFloat()
    Box(
        modifier = Modifier
            .size(180.dp)
            .border(1.dp, Tokens.Colors.Divider, RoundedCornerShape(Tokens.Radius.Md)),
    ) {
        Canvas(Modifier.fillMaxSize()) {
            val pad = size.minDimension * 0.04f
            val w = size.width - pad * 2
            val h = size.height - pad * 2
            val midX = pad + w / 2
            val midY = pad + h / 2
            drawLine(Tokens.Colors.Divider, Offset(midX, pad), Offset(midX, pad + h), strokeWidth = 1f)
            drawLine(Tokens.Colors.Divider, Offset(pad, midY), Offset(pad + w, midY), strokeWidth = 1f)
            drawCircle(
                color = Tokens.Colors.Primary,
                radius = 5.dp.toPx(),
                center = Offset(pad + w * cx, pad + h * (1f - cy)),
            )
        }
        Text(
            "被动·快",
            modifier = Modifier.align(Alignment.TopStart).padding(Tokens.Spacing.Xs),
            style = MaterialTheme.typography.labelSmall,
            color = Tokens.Colors.TextTertiary,
        )
        Text(
            "主动·快",
            modifier = Modifier.align(Alignment.TopEnd).padding(Tokens.Spacing.Xs),
            style = MaterialTheme.typography.labelSmall,
            color = Tokens.Colors.TextTertiary,
        )
        Text(
            "被动·慢",
            modifier = Modifier.align(Alignment.BottomStart).padding(Tokens.Spacing.Xs),
            style = MaterialTheme.typography.labelSmall,
            color = Tokens.Colors.TextTertiary,
        )
        Text(
            "主动·慢",
            modifier = Modifier.align(Alignment.BottomEnd).padding(Tokens.Spacing.Xs),
            style = MaterialTheme.typography.labelSmall,
            color = Tokens.Colors.TextTertiary,
        )
    }
}

@Composable
private fun TacticalBlock(analysis: JsonObject) {
    val t = analysis.jObj("tactical") ?: return
    ReportSection("通用战术画像") {
        // 压力六维
        val pressure = t.jArr("pressure")
        if (pressure != null && pressure.size() > 0) {
            Text("压力六维", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
            (0 until pressure.size()).forEach { i ->
                val dim = pressure[i].asJsonObject
                val pct = ((dim.jDbl("score") ?: 0.0) * 100).toInt().coerceIn(0, 100)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        dim.jStr("label"),
                        style = MaterialTheme.typography.labelSmall,
                        color = Tokens.Colors.TextSecondary,
                        modifier = Modifier.width(72.dp),
                    )
                    LinearProgressIndicator(
                        progress = { pct / 100f },
                        modifier = Modifier.weight(1f).padding(horizontal = Tokens.Spacing.Xs),
                    )
                    Text(
                        "$pct%",
                        style = MaterialTheme.typography.labelSmall,
                        color = Tokens.Colors.TextTertiary,
                        modifier = Modifier.width(36.dp),
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
        // 起点终点
        val roles = t.jObj("roles")
        if (roles != null) {
            val starters = roles.jArr("starters")
            if (starters != null && starters.size() > 0) {
                Text(
                    "首发（起点）：" + (0 until starters.size()).joinToString("、") { starters[it].asJsonObject.jStr("pet") },
                    style = MaterialTheme.typography.bodySmall,
                    color = Tokens.Colors.TextSecondary,
                )
            }
            val finishers = roles.jArr("finishers")
            if (finishers != null && finishers.size() > 0) {
                Text(
                    "终端：" + (0 until finishers.size()).joinToString("、") { finishers[it].asJsonObject.jStr("pet") } + "（等队友铺好再上）",
                    style = MaterialTheme.typography.bodySmall,
                    color = Tokens.Colors.TextSecondary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
        // 有效种族值
        val bst = t.jObj("effective_bst")
        if (bst != null) {
            Text(
                "有效种族值：${bst.jInt("team_effective")} / ${bst.jInt("team_raw")}（去掉用不到的攻击项）",
                style = MaterialTheme.typography.bodySmall,
                color = Tokens.Colors.TextSecondary,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
        // MU 姿态
        val stance = t.jArr("meta_stance")
        if (stance != null && stance.size() > 0) {
            Text("对阵环境打法", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
            (0 until stance.size()).forEach { i ->
                val m = stance[i].asJsonObject
                val label = if (m.jStr("stance") == "steady") "稳扎稳打" else "大胆猜拳"
                val color = if (m.jStr("stance") == "steady") Tokens.Colors.Success else Tokens.Colors.Warning
                Row {
                    Text("[$label] ", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold, color = color)
                    Text(
                        "${m.jStr("enemy")} —— ${m.jArr("why")?.get(0)?.asString ?: ""}",
                        style = MaterialTheme.typography.bodySmall,
                        color = Tokens.Colors.TextSecondary,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
        // 能耗账（P5.1：对齐同行「能量」四卡 + 费用曲线 + 逐只待检查）
        val energy = analysis.jObj("profile")?.jObj("energy")
        if (energy != null) {
            Text("能量", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
            Text(
                "★ 平均能耗 " + String.format("%.2f", energy.jDbl("avg_cost")) +
                    " · 0费精灵 " + energy.jInt("zero_cost_pets") +
                    " · 回能精灵 " + energy.jInt("energy_recovery_pets") +
                    " · 应对技 " + energy.jInt("counter_skills") +
                    "（4费以上 " + energy.jInt("high_cost_count") + "）",
                style = MaterialTheme.typography.bodySmall,
                color = Tokens.Colors.TextSecondary,
            )
            energy.jArr("cost_curve")?.let { curve ->
                if (curve.size() > 0) {
                    val counts = (0 until curve.size()).map { curve[it].asJsonObject.jInt("count") }
                    val maxCount = counts.maxOrNull()?.coerceAtLeast(1) ?: 1
                    // 费用曲线柱状图：横轴 0/1/2/3/4+ 费，柱高 = 技能数（法力曲线视角）。
                    Row(
                        modifier = Modifier.fillMaxWidth().height(108.dp),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        verticalAlignment = Alignment.Bottom,
                    ) {
                        (0 until curve.size()).forEach { i ->
                            val b = curve[i].asJsonObject
                            val label = b.jStr("label")
                            val count = b.jInt("count")
                            val barHeight = if (count == 0) 2.dp else (64 * count / maxCount).coerceAtLeast(10).dp
                            val barColor = when (label) {
                                "4+" -> Tokens.Colors.Warning
                                "0" -> Tokens.Colors.TextTertiary
                                else -> Tokens.Colors.Primary
                            }
                            Column(
                                modifier = Modifier.weight(1f).fillMaxHeight(),
                                verticalArrangement = Arrangement.Bottom,
                                horizontalAlignment = Alignment.CenterHorizontally,
                            ) {
                                Text(
                                    count.toString(),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = if (count > 0) Tokens.Colors.TextPrimary else Tokens.Colors.TextTertiary,
                                )
                                Box(
                                    modifier = Modifier
                                        .width(24.dp)
                                        .height(barHeight)
                                        .background(barColor, RoundedCornerShape(topStart = Tokens.Radius.Sm, topEnd = Tokens.Radius.Sm)),
                                )
                                Text(
                                    label + "费",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = Tokens.Colors.TextSecondary,
                                )
                            }
                        }
                    }
                    Text(
                        "费用曲线：技能数按费用分布（柱高 = 技能数；4 费以上 " + energy.jInt("high_cost_count") + " 个）",
                        style = MaterialTheme.typography.labelSmall,
                        color = Tokens.Colors.TextTertiary,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                }
            }
            Text(
                "技能均有能量消耗。对手使用对应类型（攻击、防御或状态）的技能时，应对技能会先手发动。",
                style = MaterialTheme.typography.labelSmall,
                color = Tokens.Colors.TextTertiary,
            )
            energy.jArr("checks")?.let { checks ->
                if (checks.size() > 0) {
                    Text("待检查", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
                    (0 until checks.size()).forEach { i ->
                        val c = checks[i].asJsonObject
                        Text(
                            c.jStr("pet") + "：" + c.jArr("issues")?.join(" · ").orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.Bold,
                            color = Tokens.Colors.Warning,
                        )
                        Text(
                            c.jStr("advice"),
                            style = MaterialTheme.typography.labelSmall,
                            color = Tokens.Colors.TextSecondary,
                        )
                    }
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }

        // 愿力经济学
        val wish = t.jObj("wish_power")
        if (wish != null) {
            val resonance = wish.jStr("resonance")?.ifEmpty { null }
            val active = wish.get("active")?.asBoolean ?: false
            Text(
                "愿力经济学" + (resonance?.let { "（共鸣：$it" + (if (active) "" else "，愿力冲击未激活") + "）" } ?: ""),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Bold,
                color = Tokens.Colors.TextPrimary,
            )
            val rows = wish.jArr("rows")
            if (rows != null && rows.size() > 0) {
                val covered = wish.jArr("covered_types")
                Text(
                    "愿力面：" + (0 until rows.size()).joinToString("、") {
                        val r = rows[it].asJsonObject
                        r.jStr("pet") + "[" + r.jStr("bloodline") + "]"
                    } + (if (covered != null && covered.size() > 0) "（覆盖 " + (0 until covered.size()).joinToString("、") { covered[it].asString } + "）" else ""),
                    style = MaterialTheme.typography.bodySmall,
                    color = Tokens.Colors.TextSecondary,
                )
            }
            wish.jArr("exchanges")?.let { ex ->
                (0 until ex.size()).forEach { Text("· " + ex[it].asString, style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.Warning) }
            }
            wish.jArr("notes")?.let { notes ->
                (0 until notes.size()).forEach { Text("· " + notes[it].asString, style = MaterialTheme.typography.labelSmall, color = Tokens.Colors.TextTertiary) }
            }
        }
    }
}

@Composable
private fun PlaybookBlock(analysis: JsonObject) {
    val list = analysis.jArr("playbooks") ?: return
    if (list.size() == 0) return
    ReportSection("打法知识（种子库）") {
        (0 until list.size()).forEach { i ->
            val p = list[i].asJsonObject
            Text(
                p.jStr("title"),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Bold,
                color = Tokens.Colors.TextPrimary,
            )
            Text(
                "${p.jStr("confidence")} · 匹配 ${p.jInt("score")}",
                style = MaterialTheme.typography.labelSmall,
                color = Tokens.Colors.TextTertiary,
            )
            val why = p.jArr("why")
            if (why != null && why.size() > 0) {
                Text(
                    (0 until why.size()).joinToString(" · ") { why[it].asString },
                    style = MaterialTheme.typography.bodySmall,
                    color = Tokens.Colors.TextSecondary,
                )
            }
            Text("胜负手：${p.jStr("win_condition")}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
            Text("开局：${p.jStr("opening_plan")}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
            Text("首发：${p.jStr("lead_rule")}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
            if (i < list.size() - 1) Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
    }
}

@Composable
private fun PackageBlock(analysis: JsonObject) {
    val packages = analysis.jArr("packages") ?: return
    if (packages.size() == 0) return
    val roleLabel = mapOf(
        "carrier" to "核心",
        "enabler" to "铺垫",
        "payoff" to "收益",
        "support" to "辅助",
        "weather" to "天气",
    )
    ReportSection("队伍核心包") {
        packages.forEach { el ->
            val pkg = el.asJsonObject
            val missing = pkg.jArr("missing")
            val border = if ((missing?.size() ?: 0) > 0) Tokens.Colors.Warning else Tokens.Colors.Primary
            Surface(
                color = Tokens.Colors.Surface,
                shape = RoundedCornerShape(Tokens.Radius.Md),
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, border, RoundedCornerShape(Tokens.Radius.Md)),
            ) {
                Column(Modifier.padding(Tokens.Spacing.Sm)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            pkg.jStr("name"),
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Bold,
                            color = Tokens.Colors.TextPrimary,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            "置信 ${(pkg.jDbl("confidence", 0.0) * 100).toInt()}%",
                            style = MaterialTheme.typography.bodySmall,
                            color = Tokens.Colors.TextSecondary,
                        )
                    }
                    val core = pkg.jArr("core")
                    if (core != null) {
                        val coreText = (0 until core.size()).joinToString(" / ") { i ->
                            val m = core[i].asJsonObject
                            "槽${m.jInt("slot") + 1} ${m.jStr("pet")}（${roleLabel[m.jStr("role")] ?: m.jStr("role")}）"
                        }
                        Text("核心：$coreText", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
                    }
                    Text("胜负手：${pkg.jStr("win_condition")}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
                    pkg.jArr("locked_skills")?.takeIf { it.size() > 0 }?.let { locks ->
                        val text = (0 until locks.size()).joinToString(" / ") { i ->
                            val l = locks[i].asJsonObject
                            "槽${l.jInt("slot") + 1}「${l.jStr("skill")}」"
                        }
                        Text("不可替换技能：$text", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
                    }
                    missing?.takeIf { it.size() > 0 }?.let {
                        Text(
                            "缺件：" + (0 until it.size()).joinToString("；") { i -> it[i].asString },
                            style = MaterialTheme.typography.bodySmall,
                            color = Tokens.Colors.Warning,
                        )
                    }
                    pkg.jArr("notes")?.forEach { note ->
                        Text("· ${note.asString}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextTertiary)
                    }
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
        }
    }
}

@Composable
private fun PetBlock(analysis: JsonObject, state: TeamEditViewModel.UiState) {
    val pets = analysis.jArr("pets") ?: return
    val optCount = mutableMapOf<Int, Int>()
    analysis.jArr("optimizations")?.forEach { el ->
        val slot = el.asJsonObject.jInt("slot", -1)
        optCount[slot] = (optCount[slot] ?: 0) + 1
    }
    val lockedSlots = mutableSetOf<Int>()
    analysis.jArr("packages")?.forEach { pkg ->
        pkg.asJsonObject.jArr("locked_slots")?.forEach { lockedSlots.add(it.asInt) }
    }
    ReportSection("阵容与修改点") {
        LazyRow(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
            items(pets.size()) { index ->
                val pet = pets[index].asJsonObject
                val slot = pet.jInt("slot", index)
                val slotData = state.slots.getOrNull(slot)
                val form = slotData?.petFormId?.let { uid -> state.availablePets.firstOrNull { it.id == uid } }
                val count = optCount[slot] ?: 0
                Surface(
                    color = if (count > 0) Tokens.Colors.PrimarySoft else Tokens.Colors.Surface,
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                    modifier = Modifier
                        .width(170.dp)
                        .border(
                            width = 1.dp,
                            color = if (count > 0) Tokens.Colors.Primary else Tokens.Colors.Divider,
                            shape = RoundedCornerShape(Tokens.Radius.Md),
                        ),
                ) {
                    Column(Modifier.padding(Tokens.Spacing.Sm)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (form != null) {
                                PetHeadImage(
                                    petName = form.petName,
                                    formName = form.formName,
                                    formType = form.formType,
                                    primaryType = form.primaryType,
                                    size = 36.dp,
                                )
                            } else {
                                Box(
                                    Modifier
                                        .size(36.dp)
                                        .background(Tokens.Colors.BackgroundSecondary, RoundedCornerShape(Tokens.Radius.Full)),
                                )
                            }
                            Spacer(Modifier.width(Tokens.Spacing.Sm))
                            Column(Modifier.weight(1f)) {
                                Text(pet.jStr("name"), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                if (lockedSlots.contains(slot)) {
                                    Text(
                                        "核心包·不可换",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = Tokens.Colors.Primary,
                                    )
                                }
                                val speedText = pet.get("speed")?.takeIf { it.isJsonPrimitive }?.asInt?.toString()
                                    ?: "${pet.get("speed_min")?.takeIf { it.isJsonPrimitive }?.asInt ?: "?"}~${pet.get("speed_max")?.takeIf { it.isJsonPrimitive }?.asInt ?: "?"}"
                                Text(
                                    "槽${slot + 1} · 速度 $speedText",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = Tokens.Colors.TextSecondary,
                                )
                            }
                        }
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        Text("性格：${slotData?.nature ?: "未设置"}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
                        // 个体值是可修改项，必须展示（用户 2026-11-20 实机反馈）；内部值 ×6 → 用户视角 /6
                        val ivParts = buildList {
                            slotData?.let { slot ->
                                if (slot.ivHp > 0) add("HP${slot.ivHp / 6}")
                                if (slot.ivAttack > 0) add("物攻${slot.ivAttack / 6}")
                                if (slot.ivMagicAttack > 0) add("魔攻${slot.ivMagicAttack / 6}")
                                if (slot.ivDefense > 0) add("物防${slot.ivDefense / 6}")
                                if (slot.ivMagicDefense > 0) add("魔防${slot.ivMagicDefense / 6}")
                                if (slot.ivSpeed > 0) add("速度${slot.ivSpeed / 6}")
                            }
                        }
                        Text(
                            "个体：" + if (ivParts.isEmpty()) "未加点" else ivParts.joinToString(" / "),
                            style = MaterialTheme.typography.bodySmall,
                            color = Tokens.Colors.TextSecondary,
                        )
                        Text("血脉：${slotData?.bloodline ?: "无"}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
                        // 特性是固定项、不可修改，不在「阵容与修改点」呈现（用户 2026-11-20 实机反馈）
                        if (count > 0) {
                            Text("建议 $count 项", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.Primary, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SpeedBlock(analysis: JsonObject) {
    val speed = analysis.jObj("speed") ?: return
    val rows = speed.jArr("rows") ?: return
    val sorted = (0 until rows.size()).map { rows[it].asJsonObject }
        .sortedByDescending { it.get("speed")?.takeIf { e -> e.isJsonPrimitive }?.asInt ?: it.jInt("speed_max", 0) }
    ReportSection("速度线") {
        speed.jArr("env_percentiles")?.let { env ->
            val text = (0 until env.size()).joinToString(" · ") { i ->
                val e = env[i].asJsonObject
                "${e.jStr("label")} ${e.jInt("value")}"
            }
            Text(text, style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
        }
        if (speed.jStr("order_mode") == "inverted_if_dreamland") {
            Text(
                "速度顺序：霞光梦境生效时反转（慢者先手；priority/应对不受影响）",
                style = MaterialTheme.typography.bodySmall,
                color = Tokens.Colors.Warning,
            )
        }
        speed.jArr("notes")?.forEach { note ->
            Text("· ${note.asString}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
        }
        sorted.forEach { row ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    if (row.jStr("side") == "team") "我方" else "敌方",
                    style = MaterialTheme.typography.bodySmall,
                    color = Tokens.Colors.TextTertiary,
                    modifier = Modifier.width(36.dp),
                )
                Text(row.jStr("pet"), modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val speedText = row.get("speed")?.takeIf { it.isJsonPrimitive }?.asInt
                    ?: "${row.get("speed_min")?.takeIf { it.isJsonPrimitive }?.asInt ?: "?"}~${row.get("speed_max")?.takeIf { it.isJsonPrimitive }?.asInt ?: "?"}"
                Text(speedText.toString(), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
            }
        }
    }
}

@Composable
private fun ThreatBlock(analysis: JsonObject) {
    val threats = analysis.jArr("threats") ?: return
    ReportSection("威胁与应答") {
        if (threats.size() == 0) {
            Text("未提供威胁池，无法生成威胁应答。", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
            return@ReportSection
        }
        threats.forEach { el ->
            val row = el.asJsonObject
            Text(row.jStr("threat"), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
            val answers = row.jArr("answers")
            if (answers == null || answers.size() == 0) {
                Text("无稳定解（需要换人或调整配置）", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.Error)
            } else {
                answers.forEach { a ->
                    val answer = a.asJsonObject
                    val kills = answer.jInt("kills_in", 0)
                    val survives = answer.jInt("survives_hits", 0)
                    Text(
                        "· ${answer.jStr("pet")}「${answer.jStr("skill")}」：${if (kills <= 2) "确$kills" else "两发内不确"} / 可接 ${if (survives >= 9) "≥9" else survives} 发 · ${answer.jStr("assessment")}",
                        style = MaterialTheme.typography.bodySmall,
                        color = Tokens.Colors.TextSecondary,
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))
        }
    }
}

@Composable
private fun MatchupBlock(analysis: JsonObject) {
    val matchup = analysis.jObj("matchup") ?: return
    ReportSection("赛前对位（本局敌方）") {
        val archetype = matchup.jObj("opponent_archetype")?.jObj("primary")?.jStr("label") ?: "未知"
        val leads = matchup.jArr("lead_candidates")
        Text(
            "敌方原型：$archetype" + if ((leads?.size() ?: 0) > 0) {
                " · 首发候选：" + (0 until leads!!.size()).joinToString(" / ") { i ->
                    val c = leads[i].asJsonObject
                    "${c.jStr("pet")}（槽${c.jInt("slot") + 1}）"
                }
            } else "",
            style = MaterialTheme.typography.bodySmall,
            color = Tokens.Colors.TextSecondary,
        )
        Spacer(Modifier.height(Tokens.Spacing.Xs))

        matchup.jArr("our_lead_answers")?.takeIf { it.size() > 0 }?.let { answers ->
            Text("我方怎么开", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
            (0 until answers.size()).forEach { i ->
                val a = answers[i].asJsonObject
                val plan = a.jArr("plan")?.joinToString("；") { it.asString } ?: ""
                Text(
                    "· 敌方「${a.jStr("enemy_lead")}」首发 → 我方「${a.jStr("our_pet")}」：$plan",
                    style = MaterialTheme.typography.bodySmall,
                    color = Tokens.Colors.TextSecondary,
                )
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))
        }

        val matrix = matchup.jArr("matrix")
        if (matrix != null && matrix.size() > 0) {
            Text("对位矩阵", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
            val byOur = linkedMapOf<Int, MutableList<JsonObject>>()
            (0 until matrix.size()).forEach { i ->
                val c = matrix[i].asJsonObject
                byOur.getOrPut(c.jInt("our_slot")) { mutableListOf() }.add(c)
            }
            byOur.forEach { (slot, cells) ->
                Text(
                    "槽${slot + 1} ${cells.first().jStr("our_pet")}",
                    style = MaterialTheme.typography.bodySmall,
                    color = Tokens.Colors.TextPrimary,
                )
                val text = cells.joinToString("  ") { c ->
                    val order = when (c.jStr("speed_order")) {
                        "our_first" -> "先手"
                        "enemy_first" -> "后手"
                        "tie" -> "同速"
                        else -> "速度未知"
                    }
                    "vs ${c.jStr("enemy_pet")}：${c.jStr("assessment")}·$order"
                }
                Text(text, style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
            }
            Spacer(Modifier.height(Tokens.Spacing.Xs))
        }

        matchup.jArr("enemy_handling")?.takeIf { it.size() > 0 }?.let { handling ->
            Text("逐只敌方处理", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold, color = Tokens.Colors.TextPrimary)
            (0 until handling.size()).forEach { i ->
                val h = handling[i].asJsonObject
                val plan = h.jArr("plan")?.joinToString("；") { it.asString } ?: ""
                Text(
                    "· 敌方「${h.jStr("enemy_pet")}」→ 我方「${h.jStr("answer_pet")}」：$plan（${h.jStr("assessment")}）",
                    style = MaterialTheme.typography.bodySmall,
                    color = Tokens.Colors.TextSecondary,
                )
            }
        }
    }
}

@Composable
private fun PlanBlock(analysis: JsonObject) {
    val plan = analysis.jObj("plan") ?: return
    val lead = plan.jObj("lead")
    ReportSection("开局与整局思路") {
        if (lead != null) {
            Text(
                "首发：${lead.jStr("pet", "未定")}（置信 ${(lead.jDbl("confidence") * 100).toInt()}%）",
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Bold,
                color = Tokens.Colors.TextPrimary,
            )
            lead.jArr("reasons")?.forEach { Text("· ${it.asString}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary) }
        }
        plan.jArr("phases")?.forEach { el ->
            val phase = el.asJsonObject
            val label = when (phase.jStr("phase")) {
                "opening" -> "前期"
                "mid" -> "中期"
                else -> "收尾"
            }
            Text("$label：${phase.jStr("text")}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextPrimary)
        }
        plan.jArr("switch_rules")?.forEach { el ->
            Text("· 换人：${el.asJsonObject.jStr("text")}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
        }
    }
}

@Composable
private fun RuleModifierBlock(analysis: JsonObject) {
    val rules = analysis.jArr("rule_modifiers") ?: return
    if (rules.size() == 0) return
    ReportSection("规则修正（引擎实现）") {
        rules.forEach { el ->
            val r = el.asJsonObject
            Text(
                "槽${r.jInt("slot") + 1} ${r.jStr("pet")} · ${if (r.jStr("source") == "trait") "特性" else "技能"}「${r.jStr("name")}」：${r.jStr("detail")}",
                style = MaterialTheme.typography.bodySmall,
                color = Tokens.Colors.TextSecondary,
            )
        }
    }
}

@Composable
private fun OptimizationBlock(
    analysis: JsonObject,
    state: TeamEditViewModel.UiState,
    onToggle: (String) -> Unit,
    onSelectAll: (Boolean) -> Unit,
    onApplyOne: (String) -> Unit,
) {
    val opts = analysis.jArr("optimizations") ?: return
    val allSelected = (0 until opts.size()).all { state.lineupAnalysisSelected.contains(opts[it].asJsonObject.jStr("id")) }
    ReportSection("修改建议") {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(checked = allSelected, onCheckedChange = { onSelectAll(it) })
            Text(
                "全选（${state.lineupAnalysisSelected.size}/${opts.size()}）",
                style = MaterialTheme.typography.bodySmall,
                color = Tokens.Colors.TextSecondary,
            )
        }
        if (opts.size() == 0) {
            Text("当前没有达到阈值的修改建议。", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextSecondary)
            return@ReportSection
        }
        CATEGORY_ORDER.forEach { category ->
            val group = (0 until opts.size()).map { opts[it].asJsonObject }
                .filter { it.jStr("category") == category }
            if (group.isEmpty()) return@forEach
            Text(
                CATEGORY_LABEL[category] ?: category,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Bold,
                color = Tokens.Colors.TextPrimary,
            )
            group.forEach { opt ->
                val id = opt.jStr("id")
                val selected = state.lineupAnalysisSelected.contains(id)
                Surface(
                    color = if (selected) Tokens.Colors.PrimarySoft else Tokens.Colors.Surface,
                    shape = RoundedCornerShape(Tokens.Radius.Md),
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(
                            1.dp,
                            if (selected) Tokens.Colors.Primary else Tokens.Colors.Divider,
                            RoundedCornerShape(Tokens.Radius.Md),
                        ),
                ) {
                    Row(Modifier.padding(Tokens.Spacing.Sm), verticalAlignment = Alignment.Top) {
                        Checkbox(checked = selected, onCheckedChange = { onToggle(id) })
                        Column(Modifier.weight(1f)) {
                            Text(
                                "${opt.jStr("pet")} 槽${opt.jInt("slot") + 1}：${opt.jStr("before").ifEmpty { "—" }} → ${opt.jStr("after")}",
                                style = MaterialTheme.typography.bodySmall,
                                color = Tokens.Colors.TextPrimary,
                            )
                            opt.jArr("reasons")?.let { reasons ->
                                val take = minOf(2, reasons.size())
                                for (i in 0 until take) {
                                    Text(
                                        "· ${reasons[i].asJsonObject.jStr("text")}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = Tokens.Colors.TextSecondary,
                                    )
                                }
                            }
                            Text(
                                "${opt.jStr("expected_gain")} · 置信 ${(opt.jDbl("confidence") * 100).toInt()}%",
                                style = MaterialTheme.typography.bodySmall,
                                color = Tokens.Colors.TextTertiary,
                            )
                        }
                        TextButton(onClick = { onApplyOne(id) }) { Text("应用") }
                    }
                }
            }
        }
    }
}

@Composable
private fun DataQualityBlock(analysis: JsonObject) {
    val dq = analysis.jObj("data_quality") ?: return
    val rows = listOf(
        "缺失" to dq.jArr("missing"),
        "推断" to dq.jArr("inferred"),
        "近似" to dq.jArr("approximations"),
        "未建模" to dq.jArr("unsupported"),
    ).filter { it.second != null && it.second!!.size() > 0 }
    if (rows.isEmpty()) return
    ReportSection("依据与偏差") {
        rows.forEach { (label, list) ->
            Text(
                "$label（${list!!.size()}）",
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.Bold,
                color = Tokens.Colors.TextSecondary,
            )
            list.forEach { item ->
                Text("· ${item.asString}", style = MaterialTheme.typography.bodySmall, color = Tokens.Colors.TextTertiary)
            }
        }
    }
}
