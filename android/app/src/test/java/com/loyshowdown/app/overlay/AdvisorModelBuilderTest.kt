package com.loyshowdown.app.overlay

import com.loyshowdown.feature.battleui.AdviceUi
import com.loyshowdown.feature.battleui.AlternativeUi
import com.loyshowdown.feature.battleui.EnemyPredictionUi
import com.loyshowdown.feature.battleui.MyRecommendationUi
import com.loyshowdown.feature.battleui.PredictedActionUi
import com.loyshowdown.feature.battleui.TendencyUi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 军师页装配单测（ADR-206 D4 · B5）。
 *
 * 覆盖：双列同视角（敌方列 = E4 的我方胜率）、E4 缺失时的降级（estimated=true +
 * 只给概率）、指挥档三要素（结论含置信档 / ≤3 条倾向各带证据 / 风险仅非空时给）、
 * 我方列降序。
 */
class AdvisorModelBuilderTest {

    private fun advice(
        best: String = "极寒冲击",
        winRate: Double = 0.62,
        delta: Double? = 0.04,
        values: List<Triple<String, Double, Double?>> = listOf(
            Triple("极寒冲击", 0.62, 0.04),
            Triple("换上·熔岩犬", 0.55, -0.03),
        ),
        predictions: List<PredictedActionUi> = listOf(
            PredictedActionUi("岩崩", 0.45, "high"),
            PredictedActionUi("换上·火尾狐", 0.3, "low"),
        ),
        primary: String = "强攻型",
        primaryProb: Double = 0.5,
        risk: String? = "残血换人风险",
    ): AdviceUi {
        val visits = values.associate { it.first to 80 }
        val deltas = values.mapNotNull { (n, _, d) -> d?.let { n to it } }.toMap()
        return AdviceUi(
            turn = 3,
            situationSummary = "均势",
            riskAlert = risk,
            myRecommendation = MyRecommendationUi(
                bestAction = best,
                winRate = winRate,
                reason = "reason",
                alternatives = values.drop(1).map { AlternativeUi(it.first, it.second) },
                mixedStrategy = null,
                longTermWinRate = 0.6,
                baselineWinRate = 0.58,
                actionWinRateDeltas = deltas,
                actionVisits = visits,
                annotations = null,
            ),
            enemyPrediction = EnemyPredictionUi(
                confidence = 0.6,
                predictions = predictions,
            ),
            tendency = TendencyUi(
                primaryStyle = "aggressive",
                primaryLabel = primary,
                primaryProbability = primaryProb,
                secondaryStyle = "defensive",
                secondaryLabel = "防守型",
                secondaryProbability = 0.3,
                confidence = "medium",
                confidenceLabel = "中",
                confidenceDescription = "",
                suggestion = "",
            ),
        )
    }

    private fun enemyValues(): EnemyActionValuesUi = EnemyActionValuesUi(
        ok = true,
        source = "matrix_rollout",
        buildMs = 40,
        myActionCount = 2,
        rows = listOf(
            EnemyActionValueUi("use_skill:1", "岩崩", 0.31, "use_skill:0", "极寒冲击"),
            EnemyActionValueUi("switch_pet:2", "换上·火尾狐", 0.47, "use_skill:1", "冰锥"),
        ),
    )

    @Test
    fun `双列同视角_敌方列直接用E4的我方胜率`() {
        val model = AdvisorModelBuilder.build(advice(), enemyValues(), "command")!!
        assertFalse(model.enemyEstimated)
        assertEquals(listOf(0.31, 0.47), model.enemyActions.map { it.winRate })
        assertEquals("use_skill:1", model.enemyActions[0].actionId)
        assertEquals("极寒冲击", model.enemyActions[0].bestResponseLabel)
        // 我方列按胜率降序
        assertEquals(listOf("极寒冲击", "换上·熔岩犬"), model.myActions.map { it.label })
        assertEquals(0.04, model.myActions[0].deltaVsBaseline!!, 1e-9)
    }

    @Test
    fun `E4缺失_敌列降级为预测且标estimated`() {
        val model = AdvisorModelBuilder.build(advice(), null, "command")!!
        assertTrue(model.enemyEstimated)
        assertEquals(2, model.enemyActions.size)
        assertTrue(model.enemyActions.all { it.estimated })
        assertTrue("降级时不得给胜率", model.enemyActions.all { it.winRate == null })
        assertEquals(0.45, model.enemyActions[0].probability!!, 1e-9)
        assertEquals(3.0, model.enemyActions[0].threatLevel!!, 1e-9)
        // 主键必须与 E4 的 action_id 空间可区分（预测行是 predict:N）
        assertTrue(model.enemyActions[0].actionId.startsWith("predict:"))
    }

    @Test
    fun `指挥档_结论含置信档_倾向带证据_风险非空才给`() {
        val model = AdvisorModelBuilder.build(
            advice(),
            enemyValues(),
            "command",
            rounds = listOf(
                AdvisorModelBuilder.ProtocolRoundEvidence(1, "岩崩"),
                AdvisorModelBuilder.ProtocolRoundEvidence(2, "换上 火尾狐（换人）"),
                AdvisorModelBuilder.ProtocolRoundEvidence(3, ""),
            ),
        )!!
        val b = model.briefing
        assertTrue("结论应含动作与置信档: ${b.conclusion}", b.conclusion.contains("极寒冲击"))
        assertTrue("结论应含置信档: ${b.conclusion}", b.conclusion.contains("置信高"))
        assertTrue("倾向 ≤3 条: ${b.enemyTendencies}", b.enemyTendencies.size <= 3)
        assertTrue("每条倾向必须带证据锚点", b.enemyTendencies.all { it.evidence.isNotEmpty() })
        // 账本锚点优先取最近收束回合（空敌行动作被跳过）
        assertTrue(
            "应含账本锚点 R2: ${b.enemyTendencies}",
            b.enemyTendencies.any { it.text.contains("R2") },
        )
        assertEquals("残血换人风险", b.risk)
    }

    @Test
    fun `风险为空不给_空建议返回空结论`() {
        val model = AdvisorModelBuilder.build(advice(risk = null), enemyValues())!!
        assertNull(model.briefing.risk)

        val none = AdvisorModelBuilder.build(null, enemyValues(), "command")!!
        assertTrue(none.briefing.conclusion.contains("暂无"))
        assertTrue(none.myActions.isEmpty())
    }

    @Test
    fun `无任何输入返回null`() {
        assertNull(AdvisorModelBuilder.build(null, null, "command"))
    }

    /** ADR-459 D5：停发载荷按 situationSummary 出结论，不再拼「本回合：（胜率 —）」。 */
    @Test
    fun `停发载荷用引擎原因文案_不拼胜率句_双列清空`() {
        val stopped = advice().copy(
            unavailableReason = "engine_desync",
            situationSummary = "引擎与协议回合失同步（引擎 11 / 协议 22）",
        )
        val model = AdvisorModelBuilder.build(stopped, enemyValues())!!
        assertEquals("引擎与协议回合失同步（引擎 11 / 协议 22）", model.briefing.conclusion)
        assertFalse("停发不得拼「本回合：」胜率句", model.briefing.conclusion.contains("本回合："))
        assertTrue("我方列必须清空", model.myActions.isEmpty())
        assertTrue("敌方列必须清空", model.enemyActions.isEmpty())
    }

    /** ADR-459 D5：原因码兜底——summary 为空时按机读 reason 出可读文案。 */
    @Test
    fun `停发无summary时按原因码出文案`() {
        val stopped = advice().copy(unavailableReason = "state_incomplete", situationSummary = "")
        val model = AdvisorModelBuilder.build(stopped, null)!!
        assertTrue(
            "state_incomplete 应出「状态不完整」: ${model.briefing.conclusion}",
            model.briefing.conclusion.contains("状态不完整"),
        )
    }
}
