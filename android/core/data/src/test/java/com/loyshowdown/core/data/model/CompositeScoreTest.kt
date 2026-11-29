package com.loyshowdown.core.data.model

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 六维综合总分镜像单测（ADR-111 §4.4，2026-10-14 综合批次）。
 *
 * 黄金值与 Rust `pet_rating::composite_score` / Web `pet-dimension-composite.test.ts`
 * 同锚点（L1-016 三端同语义回归锚）：
 * 1. 权重按非空维归一（特性缺席 → 五维 / 0.75；有特性 → 全量）；
 * 2. 归一不变量：全维同分 → 总分恒等；维度保序；
 * 3. CompositeWeights.fromJson：六键齐全 / 缺键回 null；
 * 4. 档位锚点 78/60/40/22。
 *
 * ✅ 符合 L2-004（纯函数，可脱离平台单测）
 */
class CompositeScoreTest {

    /** 与产物 composite_weights 同值（Rust 常数表镜像）。 */
    private val w = CompositeWeights(0.20, 0.15, 0.20, 0.10, 0.10, 0.25)

    private fun dims(output: Int, durability: Int = 50, speed: Int = 50, type: Int = 50, skill: Int = 50) =
        PetDimensionScores(
            formUid = "uid-x", petName = "测试精灵", formName = "",
            output = output, durability = durability, speed = speed,
            typeScore = type, skill = skill, skillCoverage = 0, composite = -1.0,
        )

    @Test
    fun weightRenormalization() {
        // 五维归一：47.5 / 0.75 = 63.33… → 63.3（一位小数）。
        assertEquals(63.3, CompositeScore.of(dims(100), null, w), 1e-9)
        // 六维全量：(47.5 + 0.25×50) / 1.0 = 60.0。
        assertEquals(60.0, CompositeScore.of(dims(100), 50, w), 1e-9)
    }

    @Test
    fun flatInvariantAndOrdering() {
        // 归一不变量：全维同分（80）→ 总分恒等 80。
        val flat = dims(80, durability = 80, speed = 80, type = 80, skill = 80)
        assertEquals(80.0, CompositeScore.of(flat, null, w), 1e-9)
        assertEquals(80.0, CompositeScore.of(flat, 80, w), 1e-9)
        val hi = CompositeScore.of(dims(90, durability = 40), null, w)
        val lo = CompositeScore.of(dims(60, durability = 40), null, w)
        assert(hi > lo) { "仅输出维更高 → 综合分更高：$hi vs $lo" }
    }

    @Test
    fun weightsParsingAllOrNothing() {
        val full = JsonParser.parseString(
            """{"output":0.2,"durability":0.15,"speed":0.2,"type":0.1,"skill":0.1,"trait":0.25}""",
        ).asJsonObject
        assertEquals(CompositeWeights(0.2, 0.15, 0.2, 0.1, 0.1, 0.25), CompositeWeights.fromJson(full))
        // 缺键（旧产物）→ null 兜底。
        val missing = JsonParser.parseString("""{"output":0.2}""").asJsonObject
        assertNull(CompositeWeights.fromJson(missing))
        assertNull(CompositeWeights.fromJson(null))
    }

    @Test
    fun tierAnchors() {
        assertEquals("S", CompositeScore.tier(78.0))
        assertEquals("A", CompositeScore.tier(77.9))
        assertEquals("A", CompositeScore.tier(60.0))
        assertEquals("B", CompositeScore.tier(40.0))
        assertEquals("C", CompositeScore.tier(22.0))
        assertEquals("D", CompositeScore.tier(21.9))
    }
}
