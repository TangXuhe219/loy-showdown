package com.loyshowdown.core.data.model

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 技能综合分契约解析单测（ADR-462 D2/D5/D7 · 对齐 Web
 * `SkillCompositeFields` / Rust `skill_correction::composite_payload` 字段名）。
 *
 * 锚点：
 * 1. today 项平铺 8 字段 → 解析齐；`base_score=null ⇔ defaulted=true`；
 * 2. 组合锚 = `{score_version}:{correction_version}`，任一段缺失 → null；
 * 3. 旧服务端无 `composite_score` → null（客户端离线回退，不冒充）；
 * 4. reward 块与 submit 发币字段解析（合计 5/10 语义）。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class SkillCompositeParseTest {

    private fun obj(raw: String) = JsonParser.parseString(raw).asJsonObject

    @Test
    fun parsesFlatCompositeFields() {
        val o = obj(
            """
            {"slot":0,"skill_id":101,"name":"技能甲","answered":false,
             "base_score":60.5,"composite_score":63,"samples":20,"defaulted":false,
             "score_version":"1796851674","correction_version":1,
             "correction":{"delta":4.5,"net_weighted":1.0},
             "formula_meta":{"name":"adr111","version":1,"constants":{"mod_swift":0.08},
               "aggregation":{"gain":0.15,"cap":8,"shrink_k":20,"default_base":50,"reason_weight_full_chars":10}}}
            """.trimIndent(),
        )
        val item = SkillFeedbackItem.fromJson(o)
        val c = item.composite!!
        assertEquals(101L, item.skillId)
        assertEquals(63, c.compositeScore)
        assertEquals(60.5, c.baseScore!!, 1e-9)
        assertEquals(4.5, c.delta, 1e-9)
        assertEquals(20, c.samples)
        assertFalse(c.defaulted)
        assertEquals("1796851674:1", c.anchor)
        assertEquals("adr111", c.formulaMeta?.name)
        assertEquals(0.08, c.formulaMeta?.constants?.get("mod_swift")!!, 1e-9)
        val agg = c.formulaMeta!!.aggregation!!
        assertEquals(0.15, agg.gain, 1e-9)
        assertEquals(8.0, agg.cap, 1e-9)
        assertEquals(20.0, agg.shrinkK, 1e-9)
        assertEquals(50.0, agg.defaultBase, 1e-9)
        assertEquals(10, agg.reasonWeightFullChars)
    }

    @Test
    fun missingBaseMeansDefaulted() {
        val o = obj(
            """
            {"composite_score":50,"samples":0,"defaulted":true,
             "score_version":"1796851674","correction_version":1,
             "correction":{"delta":0,"net_weighted":0}}
            """.trimIndent(),
        )
        val c = SkillCompositeFields.fromJsonOrNull(o)!!
        assertNull(c.baseScore)
        assertTrue(c.defaulted)
        assertEquals(50, c.compositeScore)
        assertEquals("1796851674:1", c.anchor)
    }

    @Test
    fun anchorNullWhenVersionMissing() {
        // 服务端目录缺失（score_version=null）→ anchor null，客户端回落本地产物版本。
        val o = obj("""{"composite_score":50,"defaulted":true,"score_version":null,"correction_version":1}""")
        assertNull(SkillCompositeFields.fromJsonOrNull(o)!!.anchor)
        // 旧服务端无 correction_version → anchor null。
        val o2 = obj("""{"composite_score":50,"defaulted":true,"score_version":"1"}""")
        assertNull(SkillCompositeFields.fromJsonOrNull(o2)!!.anchor)
    }

    @Test
    fun oldServerWithoutCompositeDegrades() {
        // 旧服务端（未升级）只给题面 → composite=null（离线回退，不冒充有分）。
        val o = obj("""{"slot":0,"skill_id":101,"name":"技能甲","answered":false}""")
        val item = SkillFeedbackItem.fromJson(o)
        assertNull(item.composite)
    }

    @Test
    fun parsesRewardBlock() {
        val o = obj(
            """
            {"quiz_date":"2026-12-10","items":[],"reward":{"coins":5,"reason_bonus_coins":5,
             "reason_min_chars":10,"spontaneous_daily_limit":10,"spontaneous_remaining":7}}
            """.trimIndent(),
        )
        val today = SkillFeedbackToday.fromJson(o)
        val r = today.reward!!
        assertEquals(5, r.coins)
        assertEquals(5, r.reasonBonusCoins)
        assertEquals(10, r.reasonMinChars)
        assertEquals(10, r.spontaneousDailyLimit)
        assertEquals(7, r.spontaneousRemaining)
    }

    @Test
    fun parsesSubmitAwardsAndTotalCoins() {
        val o = obj(
            """
            {"skill_id":101,"my_verdict":"high",
             "summary":{"low":0,"ok":0,"high":1,"total":1,"net":100,"confidence":"low"},
             "verdict_labels":[],"awarded":5,"reason_bonus_awarded":5,"balance":10,
             "first_rating":true,"spontaneous_remaining":9,
             "composite_score":64,"samples":1,"defaulted":false,
             "score_version":"1796851674","correction_version":1}
            """.trimIndent(),
        )
        val r = SkillFeedbackSubmitResult.fromJson(o)
        assertEquals(10, r.totalCoins)
        assertTrue(r.firstRating)
        assertEquals(9, r.spontaneousRemaining)
        assertEquals(64, r.composite?.compositeScore)
    }

    @Test
    fun pendingItemsExcludeAnsweredAndVoted() {
        val o = obj(
            """
            {"quiz_date":"2026-12-10","items":[
              {"slot":0,"skill_id":1,"answered":true,"my_verdict":null},
              {"slot":1,"skill_id":2,"answered":false,"my_verdict":"ok"},
              {"slot":2,"skill_id":3,"answered":false,"my_verdict":null}]}
            """.trimIndent(),
        )
        val today = SkillFeedbackToday.fromJson(o)
        assertEquals(listOf(3L), today.pendingItems.map { it.skillId })
    }
}
