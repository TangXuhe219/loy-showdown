package com.loyshowdown.core.data.model

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 公式提案纯函数单测（ADR-462 D6 · B62）：
 * 1. 目标常数候选 = 服务端下发键集合（skill_formula 取 constants 键 / aggregation 取 5 个聚合键）；
 * 2. 无 meta → 空列表（客户端不造键，L1-018）；
 * 3. 提交前置校验 = 锚 + 目标 + 建议值 + 理由 + 证据全非空；
 * 4. 请求体键名与服务端契约一致；数值格式化单源。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class SkillProposalTest {

    private fun composite(raw: String): SkillCompositeFields =
        SkillCompositeFields.fromJsonOrNull(JsonParser.parseString(raw).asJsonObject)!!

    private val full = composite(
        """
        {"composite_score":63,"samples":20,"defaulted":false,
         "score_version":"1796851674","correction_version":1,
         "correction":{"delta":4.5,"net_weighted":1.0},
         "formula_meta":{"name":"adr111","version":1,
           "constants":{"mod_swift":0.08,"w_counter":0.45},
           "aggregation":{"gain":0.15,"cap":8,"shrink_k":20,"default_base":50,"reason_weight_full_chars":10}}}
        """.trimIndent(),
    )

    @Test
    fun skillTargetsComeFromServerConstants() {
        val targets = SkillFormulaProposal.targets(full, SkillFormulaProposal.TYPE_SKILL)
        // 按 key 排序：mod_swift / w_counter
        assertEquals(listOf("mod_swift", "w_counter"), targets.map { it.key })
        assertEquals("0.08", targets[0].currentValue)
        assertEquals("0.45", targets[1].currentValue)
    }

    @Test
    fun aggregationTargetsUseCanonicalOrder() {
        val targets = SkillFormulaProposal.targets(full, SkillFormulaProposal.TYPE_AGGREGATION)
        assertEquals(SkillFormulaProposal.AGGREGATION_KEYS, targets.map { it.key })
        assertEquals("0.15", targets[0].currentValue) // gain
        assertEquals("8", targets[1].currentValue)    // cap（整数不带小数）
        assertEquals("20", targets[2].currentValue)   // shrink_k
        assertEquals("50", targets[3].currentValue)   // default_base
        assertEquals("10", targets[4].currentValue)   // reason_weight_full_chars
    }

    @Test
    fun noMetaMeansNoTargets() {
        val noMeta = composite("""{"composite_score":50,"defaulted":true,"score_version":"1","correction_version":1}""")
        assertTrue(SkillFormulaProposal.targets(noMeta, SkillFormulaProposal.TYPE_SKILL).isEmpty())
        assertTrue(SkillFormulaProposal.targets(noMeta, SkillFormulaProposal.TYPE_AGGREGATION).isEmpty())
        // 未知类型同样不造键
        assertTrue(SkillFormulaProposal.targets(full, "data_fix").isEmpty())
    }

    @Test
    fun canSubmitRequiresAllFiveParts() {
        assertTrue(SkillFormulaProposal.canSubmit("1:1", "gain", "0.2", "理由", "证据"))
        assertFalse(SkillFormulaProposal.canSubmit(null, "gain", "0.2", "理由", "证据"))
        assertFalse(SkillFormulaProposal.canSubmit("1:1", "", "0.2", "理由", "证据"))
        assertFalse(SkillFormulaProposal.canSubmit("1:1", "gain", "  ", "理由", "证据"))
        assertFalse(SkillFormulaProposal.canSubmit("1:1", "gain", "0.2", "", "证据"))
        assertFalse(SkillFormulaProposal.canSubmit("1:1", "gain", "0.2", "理由", ""))
    }

    @Test
    fun payloadMatchesServerContract() {
        val payload = SkillFormulaProposal.payload(
            type = SkillFormulaProposal.TYPE_AGGREGATION,
            anchor = "1796851674:1",
            target = "gain",
            currentValue = "0.15",
            proposedValue = "0.2",
            reason = "样本足够但校正太保守",
            evidence = "30 局实测",
        )
        assertEquals(
            setOf(
                "proposal_type", "anchor", "target",
                "current_value", "proposed_value", "reason", "evidence",
            ),
            payload.keys,
        )
        assertEquals("aggregation_formula", payload["proposal_type"])
        assertEquals("1796851674:1", payload["anchor"])
    }

    @Test
    fun formattingSingleSource() {
        assertEquals("8", formatScoreValue(8.0))
        assertEquals("0.15", formatScoreValue(0.15))
        assertEquals("1.5", formatScoreValue(1.50))
        assertEquals("+1.5", formatScoreDelta(1.5))
        assertEquals("-0.8", formatScoreDelta(-0.8))
        assertEquals("0", formatScoreDelta(0.0))
    }
}
