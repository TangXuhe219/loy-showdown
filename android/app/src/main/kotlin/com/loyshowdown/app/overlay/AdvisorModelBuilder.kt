package com.loyshowdown.app.overlay

import com.loyshowdown.feature.battleui.AdviceUi
import kotlin.math.roundToInt

/**
 * AI 军师页模型装配（ADR-206 D4 · B5）。
 *
 * 纯逻辑（可 JVM 单测，L2-004），三块输入：
 * 1. [AdviceUi]：引擎 `session_advice` 五区块（我方动作价值 / 长期收益 / 预测 / 倾向 / 风险）；
 * 2. [EnemyActionValuesUi]：E4 敌方动作价值表（**双列同视角**：都是我方胜率）；
 * 3. 协议账本（[ProtocolRoundEvidence]）：指挥档倾向条的**本局证据锚点**来源。
 *
 * 指挥档禁令（ADR-206 D4）：不复述伤害数字、不罗列合法动作、不编造未观测事实——
 * 缺数据就少一条，不补差。
 */
object AdvisorModelBuilder {

    /** 账本证据行（由调用方从协议回合折算，避免本模块依赖 capture 包）。 */
    data class ProtocolRoundEvidence(
        val round: Int,
        /** 敌方动作摘要（如「换人」「岩崩」）；空 = 该回合无可用敌行动作。 */
        val enemyAction: String,
    )

    /**
     * 装配页模型。
     *
     * @param advice 引擎五区块（null = 本回合暂无建议）
     * @param enemy  E4 敌方价值表（null = 矩阵不可构建 → 右列标「暂无价值估算」）
     * @param mode   analysis | command
     * @param rounds 已收束回合（仅取最近若干回合拼证据锚点）
     */
    fun build(
        advice: AdviceUi?,
        enemy: EnemyActionValuesUi?,
        mode: String = "command",
        rounds: List<ProtocolRoundEvidence> = emptyList(),
    ): AdvisorPageModel? {
        if (advice == null && enemy == null) return null
        // ADR-459 D5：引擎停发 ⇒ 双列一律空（不得保留上一拍敌方价值表/预测行）。
        val stopped = !advice?.unavailableReason.isNullOrBlank()
        val myRows = buildMyRows(advice)
        val enemyRows = if (stopped) {
            emptyList()
        } else if (enemy != null) {
            enemy.rows.map { r ->
                AdvisorActionRow(
                    actionId = r.actionId,
                    label = r.label,
                    // 语义固定「若敌方这么做，我方胜率」（D4）：两列同视角，UI 不做 1−x 翻转。
                    winRate = r.myWinRate,
                    deltaVsBaseline = null,
                    visits = null,
                    estimated = false,
                    probability = null,
                    threatLevel = null,
                    bestResponseLabel = r.bestResponseLabel.takeIf { it.isNotBlank() },
                )
            }
        } else {
            // E4 不可用 ⇒ 只给「预测动作 + 概率 + 威胁」，并标 estimated（**禁止**用
            // 我方动作表反推冒充敌方价值，ADR-206 D4）。
            advice?.enemyPrediction?.predictions?.mapIndexed { i, p ->
                AdvisorActionRow(
                    actionId = "predict:$i",
                    label = p.name,
                    winRate = null,
                    deltaVsBaseline = null,
                    visits = null,
                    estimated = true,
                    probability = p.probability,
                    threatLevel = threatToScore(p.threatLevel),
                    bestResponseLabel = null,
                )
            } ?: emptyList()
        }
        return AdvisorPageModel(
            myActions = myRows,
            enemyActions = enemyRows,
            enemyEstimated = enemy == null,
            briefing = buildBriefing(advice, rounds),
            mode = mode,
        )
    }

    /** 我方列：推荐 + 备选（有混合策略表时以它为准，覆盖更全的动作面），按胜率降序。 */
    private fun buildMyRows(advice: AdviceUi?): List<AdvisorActionRow> {
        if (advice == null) return emptyList()
        // ADR-459 D5：引擎停发载荷（engine_desync / skill_face_uncalibrated / state_incomplete）
        // 的 myRecommendation 各字段全空是**设计行为**——不得补空白动作行。
        if (!advice.unavailableReason.isNullOrBlank()) return emptyList()
        val rec = advice.myRecommendation
        val deltas = rec.actionWinRateDeltas
        val visits = rec.actionVisits
        val ids = rec.actionIds
        fun row(name: String, winRate: Double?, freq: Double?): AdvisorActionRow =
            AdvisorActionRow(
                // 契约主键 = action_id（引擎 `action_ids` 展示名→主键映射；明/暗与共鸣
                // 组合展示名会撞名）。旧引擎产物缺该表时回落 `name:` 前缀，避免与 E4 的
                // action_id 空间混用。
                actionId = ids?.get(name) ?: "name:$name",
                label = if (freq != null) "$name（GTO ${pct(freq)}%）" else name,
                winRate = winRate,
                deltaVsBaseline = deltas?.get(name),
                visits = visits?.get(name),
                estimated = false,
                probability = freq,
                threatLevel = null,
            )
        val rows = mutableListOf<AdvisorActionRow>()
        val mixed = rec.mixedStrategy
        if (!mixed.isNullOrEmpty()) {
            mixed.forEach { m ->
                rows += row(m.name, m.actionWinRate ?: rec.winRate, m.frequency)
            }
        } else {
            rows += row(rec.bestAction, rec.winRate, null)
            rec.alternatives.forEach { a -> rows += row(a.name, a.winRate, null) }
        }
        return rows
            .distinctBy { it.actionId }
            // null（不可采信/未估值）排尾，不与数字抢位（ADR-253）。
            .sortedWith(compareByDescending { it.winRate ?: Double.NEGATIVE_INFINITY })
    }

    /**
     * 指挥档（ADR-206 D4）：一句结论 + ≤3 条敌方倾向（每条带证据锚点）+ 风险（有才给）。
     *
     * 置信档由推荐动作的访问数折算（二值回报下 visits<20 的 Δ 标准误很大，标「低」）。
     */
    private fun buildBriefing(
        advice: AdviceUi?,
        rounds: List<ProtocolRoundEvidence>,
    ): AdvisorPageModel.Briefing {
        if (advice == null) {
            return AdvisorPageModel.Briefing(conclusion = "暂无引擎建议（等待本回合搜索完成）")
        }
        // ADR-459 D5：停发载荷按**原因**出文案，不再拼「本回合：（胜率 —）」——
        // 旧实现把五因压成一句空建议，用户看不出是技能面没同步还是引擎失同步。
        val stopReason = advice.unavailableReason?.takeIf { it.isNotBlank() }
        if (stopReason != null) {
            val text = advice.situationSummary.ifBlank {
                when (stopReason) {
                    "engine_desync" ->
                        "引擎与协议回合失同步，本决策点建议停发——对账恢复后自动续算"
                    "skill_face_uncalibrated" ->
                        "技能面未校准：引擎尚未确认携带技能，建议停发"
                    "state_incomplete" ->
                        "本决策点状态不完整（缺少重锚字段），建议停发——不补齐不推荐"
                    else -> "军师已停发（原因：$stopReason）"
                }
            }
            return AdvisorPageModel.Briefing(conclusion = text)
        }
        val rec = advice.myRecommendation
        val bestVisits = rec.actionVisits?.get(rec.bestAction)
        val confidence = when {
            bestVisits == null -> "低"
            bestVisits >= 60 -> "高"
            bestVisits >= 20 -> "中"
            else -> "低"
        }
        val delta = rec.actionWinRateDeltas?.get(rec.bestAction)
        val deltaText = delta?.let { "，${pp(it)}pp" } ?: ""
        // ADR-253：胜率缺失时显「—」，不可采信时显「—（暂未校准）」——禁止回落 0%
        // （与「恒 100%」对称的伪结论，L1-019）。
        val rateText = rec.winRate?.let { "${pct(it)}%" }
            ?: if (advice.winRateUncalibrated) "—（暂未校准）" else "—"
        val conclusion = "本回合：${rec.bestAction}（胜率 $rateText$deltaText，置信$confidence）"

        val tendencies = mutableListOf<AdvisorPageModel.Tendency>()
        // ① 预测首行动作（模型输出字段；概率/威胁等级都是引擎给的）。
        advice.enemyPrediction.predictions.firstOrNull()?.let { p ->
            tendencies += AdvisorPageModel.Tendency(
                text = "可能：${p.name}（${pct(p.probability)}%，威胁${threatLabel(p.threatLevel)}）",
                evidence = listOf("模型输出：敌方动作概率"),
            )
        }
        // ② 主风格（后验概率）。
        val tend = advice.tendency
        if (tend.primaryLabel.isNotBlank()) {
            tendencies += AdvisorPageModel.Tendency(
                text = "风格：${tend.primaryLabel}（${pct(tend.primaryProbability)}%，置信${tend.confidenceLabel}）",
                evidence = listOf("模型输出：倾向后验"),
            )
        }
        // ③ 本局账本锚点（最近 2 个有敌行动作的收束回合）。
        rounds.asReversed().filter { it.enemyAction.isNotBlank() }.take(2).forEach { r ->
            tendencies += AdvisorPageModel.Tendency(
                text = "R${r.round} ${r.enemyAction}",
                evidence = listOf("协议账本：R${r.round}"),
            )
        }
        return AdvisorPageModel.Briefing(
            conclusion = conclusion,
            enemyTendencies = tendencies.take(3),
            risk = advice.riskAlert?.takeIf { it.isNotBlank() },
        )
    }

    private fun pct(v: Double): String = trim1(v * 100)

    /** 百分点差值（带符号；跨零点不显示 `+0`）。 */
    private fun pp(v: Double): String {
        val t = trim1(v * 100)
        return if (v > 0 && t != "0") "+$t" else t
    }

    /** 一位小数、整数去尾（47.7 / 50，不出现 47.70000000000001）。 */
    private fun trim1(v: Double): String {
        val scaled = (v * 10).roundToInt() / 10.0
        return if (scaled == scaled.toLong().toDouble()) scaled.toLong().toString() else scaled.toString()
    }

    /** 威胁等级 → 分值（1/2/3；未知 = null，不编）。 */
    private fun threatToScore(level: String): Double? = when (level.lowercase()) {
        "high" -> 3.0
        "medium" -> 2.0
        "low" -> 1.0
        else -> null
    }

    private fun threatLabel(level: String): String = when (level.lowercase()) {
        "high" -> "高"
        "medium" -> "中"
        "low" -> "低"
        else -> "未知"
    }
}
