package com.loyshowdown.app.overlay

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.loyshowdown.core.ui.theme.LoyPalette
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.battleui.AdviceUi

/**
 * 浮窗④ AI 军师五区块只读渲染（M2 2-1 · ADR-044 D1，2026-09-18）。
 *
 * 数据源 = [AdviceUi]（FFI `sessionAdvice()` → 顶层 parseAdvice 单源解析，与
 * AI 对战页 BattleAdvicePanel 同源同解析）；本文件仅渲染，不解析不计算（L1-003）。
 * 紧凑形态（浮窗宽度受限）：主推荐一行 + 局面总结 + 胜率 + 敌方预测 + 倾向 + 风险；
 * 备选/混合策略折叠表为对战页密度，浮窗不渲染（跨端契约一致 = 字段语义同源，
 * 非 UI 密度一致，展示密度收敛归 M5 5-3）。
 *
 * ✅ 符合 L1-003（UI 仅渲染）、L1-007/008（令牌配色经 LoyPalette/Tokens）
 */

/** 降级停发提示（M2 2-3：degradeBattle 后军师区显式呈现，与 Windows 同义文案）。 */
@Composable
internal fun AdviceDegradedNotice(palette: LoyPalette) {
    Text(
        text = "本局数据降级，建议停发",
        style = MaterialTheme.typography.bodySmall,
        color = palette.warning,
    )
}

/** 军师五区块紧凑渲染（单动作主卡由 [BattleOverlayPanel.AdvicePanel] 既有 AiRecommendationCard 承担）。 */
@Composable
internal fun AdviceFiveBlocks(advice: AdviceUi, palette: LoyPalette) {
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
        // **ADR-306 W2**：引擎侧停发（如 `engine_desync`）⇒ 只显示原因说明，
        // 不渲染「推荐：」（空动作名会显得像"推荐了空技能"）。
        if (advice.unavailableReason != null) {
            if (advice.situationSummary.isNotBlank()) {
                Text(
                    text = advice.situationSummary,
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.warning,
                )
            }
            return@Column
        }
        // 主推荐：推荐动作名 + 理由（= my_recommendation.best_action / reason）
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = "推荐：${advice.myRecommendation.bestAction}",
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                color = palette.accent,
            )
        }
        if (advice.myRecommendation.reason.isNotBlank()) {
            Text(
                text = advice.myRecommendation.reason,
                style = MaterialTheme.typography.bodySmall,
                color = palette.textSecondary,
            )
        }
        // 局面总结（= situation_summary，含胜率%/命数）
        if (advice.situationSummary.isNotBlank()) {
            Text(
                text = advice.situationSummary,
                style = MaterialTheme.typography.bodySmall,
                color = palette.textPrimary,
            )
        }
        // 胜率徽标行（估算胜率 + 优势Δ + 长期期望胜率，有则显示）。
        // Δ（ADR-083）= 推荐动作胜率 − 局面基线 V_root：正值 = 推荐动作相对
        // 「按搜索策略走棋」基线赚到的胜率（pp）；null（短路/兜底路径）不显示。
        // ADR-253：胜率 null（未估值 / 判为不可采信）时显「—」，并标注原因——
        // 不再把平局/饱和产物（恒 100% / 0%）当结论（L1-019）。
        val longTerm = advice.myRecommendation.longTermWinRate
        val deltaPp = advice.myRecommendation
            .actionWinRateDeltas?.get(advice.myRecommendation.bestAction)
            ?.let { it * 100 }
        Text(
            text = buildString {
                val rate = advice.myRecommendation.winRate
                if (rate == null) {
                    append("估算胜率 —")
                    advice.winRateUncalibratedNote?.let { append("（暂未校准：$it）") }
                } else {
                    append("估算胜率 ${(rate * 100).toInt()}%")
                }
                if (deltaPp != null) {
                    append(" · 较基线 ")
                    append(String.format(java.util.Locale.US, "%+.1f", deltaPp))
                    append("pp")
                }
                if (longTerm != null) append(" · 长期 ${(longTerm * 100).toInt()}%")
            },
            style = MaterialTheme.typography.bodySmall,
            color = palette.accent,
        )
        // 决策标注（ADR-122 标注层，2026-10-15）：引擎实算的事实提示（击杀威胁/
        // 死切机制/禁足/对位），只解释不决策——取代旧「止损规则清单」写死文案。
        advice.myRecommendation.annotations?.takeIf { it.isNotEmpty() }?.let { notes ->
            notes.forEach { n ->
                Text(
                    text = "· $n",
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textSecondary,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
        HorizontalDivider(color = palette.divider, thickness = 1.dp)
        // 敌方操作预测（概率降序，威胁高标红）
        if (advice.enemyPrediction.predictions.isNotEmpty()) {
            Text(
                text = "敌方预测",
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.Medium,
                color = palette.textSecondary,
            )
            advice.enemyPrediction.predictions.forEach { p ->
                Text(
                    text = "· ${p.name} ${(p.probability * 100).toInt()}%" +
                        if (p.threatLevel == "high") "（威胁高）" else "",
                    style = MaterialTheme.typography.bodySmall,
                    color = if (p.threatLevel == "high") palette.error else palette.textSecondary,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
        // 博弈倾向（主风格 + 置信）
        if (advice.tendency.primaryLabel.isNotBlank()) {
            Text(
                text = "倾向：${advice.tendency.primaryLabel} " +
                    "${(advice.tendency.primaryProbability * 100).toInt()}%（置信 ${advice.tendency.confidenceLabel}）",
                style = MaterialTheme.typography.bodySmall,
                color = palette.textSecondary,
            )
        }
        // 风险提示（null = 无特别风险不渲染）
        advice.riskAlert?.let { risk ->
            Text(
                text = "风险：$risk",
                style = MaterialTheme.typography.bodySmall,
                color = palette.error,
            )
        }
    }
}
