package com.loyshowdown.app.overlay

import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.feature.battleui.AdviceUi
import com.loyshowdown.feature.battleui.AlternativeUi
import com.loyshowdown.feature.battleui.EnemyPredictionUi
import com.loyshowdown.feature.battleui.MyRecommendationUi
import com.loyshowdown.feature.battleui.TendencyUi
import com.loyshowdown.feature.battleui.honestWinRate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR-253（2026-11-02）纯函数单测：
 * 1. 胜率诚实降级（平局 / 饱和 ⇒ 「—」，不改搜索算法本身）；
 * 2. 状态栏按「归一标签」去重（同特性不重复、层数取高者）。
 */
class AdviceHonestyTest {

    private fun advice(
        best: String = "极寒冲击",
        winRate: Double? = 1.0,
        alternatives: List<AlternativeUi> = listOf(
            AlternativeUi("极寒冲击", 1.0),
            AlternativeUi("换上·熔岩犬", 1.0),
        ),
        summary: String = "局面优势（胜率 100%）",
    ): AdviceUi = AdviceUi(
        turn = 3,
        situationSummary = summary,
        riskAlert = null,
        myRecommendation = MyRecommendationUi(
            bestAction = best,
            winRate = winRate,
            reason = "",
            alternatives = alternatives,
            mixedStrategy = null,
            longTermWinRate = 0.9,
            baselineWinRate = 0.9,
            actionWinRateDeltas = mapOf(best to 0.03),
            actionVisits = mapOf(best to 80),
        ),
        enemyPrediction = EnemyPredictionUi(confidence = 0.5, predictions = emptyList()),
        tendency = TendencyUi(
            primaryStyle = "",
            primaryLabel = "",
            primaryProbability = 0.0,
            secondaryStyle = "",
            secondaryLabel = "",
            secondaryProbability = 0.0,
            confidence = "low",
            confidenceLabel = "低",
            confidenceDescription = "",
            suggestion = "",
        ),
    )

    @Test
    fun `平局产物降级为 null 并标注暂未校准`() {
        val out = advice(
            winRate = 0.5,
            alternatives = listOf(
                AlternativeUi("极寒冲击", 0.5),
                AlternativeUi("换上·熔岩犬", 0.5),
            ),
            summary = "局面均势（胜率 50%）",
        ).honestWinRate()
        assertTrue(out.winRateUncalibrated)
        assertNull(out.myRecommendation.winRate)
        assertTrue(out.myRecommendation.alternatives.all { it.winRate == null })
        assertNull(out.myRecommendation.longTermWinRate)
        assertNull(out.myRecommendation.actionWinRateDeltas)
        // 摘要里的引擎自带「（胜率 50%）」必须一并改写，否则面板自相矛盾。
        assertFalse(out.situationSummary.contains("50%"))
        assertTrue(out.situationSummary.contains("（胜率 —）"))
        assertTrue(out.winRateUncalibratedNote!!.contains("模型未区分"))
    }

    @Test
    fun `平局且 best 是换上时改选同档非换人动作`() {
        val out = advice(
            best = "换上·熔岩犬",
            winRate = 1.0,
            alternatives = listOf(
                AlternativeUi("换上·熔岩犬", 1.0),
                AlternativeUi("极寒冲击", 0.998),
            ),
        ).honestWinRate()
        assertEquals("极寒冲击", out.myRecommendation.bestAction)
    }

    @Test
    fun `有区分度的胜率不动`() {
        val out = advice(
            winRate = 0.62,
            alternatives = listOf(
                AlternativeUi("极寒冲击", 0.62),
                AlternativeUi("换上·熔岩犬", 0.41),
            ),
            summary = "局面均势（胜率 62%）",
        ).honestWinRate()
        assertFalse(out.winRateUncalibrated)
        assertEquals(0.62, out.myRecommendation.winRate!!, 1e-9)
        assertTrue(out.situationSummary.contains("62%"))
    }

    @Test
    fun `未终局饱和到 100% 判为不可采信`() {
        val out = advice(
            winRate = 0.997,
            alternatives = listOf(
                AlternativeUi("极寒冲击", 0.997),
                AlternativeUi("换上·熔岩犬", 0.90),
            ),
        ).honestWinRate(finished = false)
        assertTrue(out.winRateUncalibrated)
        assertNull(out.myRecommendation.winRate)
        assertTrue(out.winRateUncalibratedNote!!.contains("饱和"))
    }

    @Test
    fun `已终局的 100% 是真实结论不降级`() {
        val out = advice(
            winRate = 1.0,
            alternatives = listOf(
                AlternativeUi("极寒冲击", 1.0),
                AlternativeUi("换上·熔岩犬", 0.0),
            ),
        ).honestWinRate(finished = true)
        assertFalse(out.winRateUncalibrated)
        assertEquals(1.0, out.myRecommendation.winRate!!, 1e-9)
    }

    // ── 状态栏去重 ──────────────────────────────────────────

    @Test
    fun `同特性来自协议与引擎时只留一条且层数取高者`() {
        val pet = OverlayPet(
            name = "迪莫",
            traitName = "最好的伙伴",
            statusEffects = listOf(OverlayStatusEffect(type = "最好", stacks = 1, kind = "trait")),
            statBuffs = listOf(
                OverlayStatBuff(label = "最好", stacks = 2, kind = "buff"),
                OverlayStatBuff(label = "最好的伙伴+1", stacks = 1, kind = "buff"),
            ),
        )
        val entries = statusBarEntries(pet)
        assertEquals(2, entries.size)
        val best = entries.first { it.label == "最好" }
        assertEquals(2, best.stacks)
        val partner = entries.first { it.label == "最好的伙伴" }
        assertEquals("trait", partner.channel)
        // ADR-255 D3：特性行改「特性 · 名×N」（用户 2026-11-02 预期口径）；无协议层数不出 ×1。
        assertEquals("特性 · 最好的伙伴", partner.displayText("特性"))
    }

    @Test
    fun `状态层数格式按显示样式区分`() {
        // 能力等级族（stat_level）⇒ 名±N，符号按分类（下降系是 debuff）。
        assertEquals(
            "物攻等级降低-2",
            StatusEntry("物攻等级降低", 2, "debuff", "buff").displayText("特性"),
        )
        assertEquals(
            "速度等级提升+1",
            StatusEntry("速度等级提升", 1, "buff", "buff").displayText("特性"),
        )
        // 其余 buff/debuff（stack）⇒ 名×N（stacks 是层数，不是增减量——实机「萌化-2」根因）。
        assertEquals("萌化×2", StatusEntry("萌化", 2, "debuff", "status").displayText("特性"))
        assertEquals("中毒×1", StatusEntry("中毒", 1, "debuff", "status").displayText("特性"))
    }

    @Test
    fun `尾部层数后缀被剥离后归并`() {
        val pet = OverlayPet(
            statusEffects = listOf(OverlayStatusEffect(type = "中毒x2", stacks = 2, kind = "debuff")),
            statBuffs = listOf(OverlayStatBuff(label = "中毒", stacks = 3, kind = "debuff")),
        )
        val entries = statusBarEntries(pet)
        assertEquals(1, entries.size)
        assertEquals("中毒", entries[0].label)
        assertEquals(3, entries[0].stacks)
    }

    @Test
    fun `不同标签互不吞并`() {        val pet = OverlayPet(
            statusEffects = listOf(
                OverlayStatusEffect(type = "中毒", stacks = 1, kind = "debuff"),
                OverlayStatusEffect(type = "灼烧", stacks = 2, kind = "debuff"),
            ),
        )
        val entries = statusBarEntries(pet)
        assertEquals(listOf("中毒", "灼烧"), entries.map { it.label })
    }

    // ── 回合动态到达时刻（ADR-255 D8）──────────────────────

    @Test
    fun `进行中回合按最早到达行给相对秒差`() {
        val rows = listOf(
            ProtocolCaptureProbe.RoundRowUi(index = 0, text = "甲", tWallUsec = 5_000_000L),
            ProtocolCaptureProbe.RoundRowUi(index = 1, text = "乙", tWallUsec = 6_250_000L),
        )
        val open = ProtocolCaptureProbe.RoundUi(round = 3, rows = rows, current = true)
        assertEquals("+0.0s", arrivalDeltaLabel(open, rows[0]))
        assertEquals("+1.2s", arrivalDeltaLabel(open, rows[1]))
    }

    @Test
    fun `已收束回合不显示到达时刻`() {
        val rows = listOf(ProtocolCaptureProbe.RoundRowUi(index = 0, text = "甲", tWallUsec = 5_000_000L))
        val closed = ProtocolCaptureProbe.RoundUi(round = 3, rows = rows, current = false)
        assertEquals("", arrivalDeltaLabel(closed, rows[0]))
    }
}
