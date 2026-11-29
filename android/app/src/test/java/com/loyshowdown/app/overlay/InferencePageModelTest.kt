package com.loyshowdown.app.overlay

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 推断页纯逻辑单测（ADR-206 D2 · B3）。
 *
 * 覆盖：三场景 JSON 解析（ok/失败/减伤行）、交互态方向/焦点切换、SnapSkill 入参形状。
 * 不覆盖引擎演算数值（那是 Python/Rust 侧的契约测试）。
 *
 * ✅ 符合 L2-004（纯映射可单测）
 */
class InferencePageModelTest {

    @Test
    fun `三场景 JSON 解析_全字段`() {
        val json = """
            {"ok":true,"range_source":"belief",
             "normal":{"damage":128,"hp_percent":33.8,"hp_percent_min":96.2,"hp_percent_max":168.0,
                       "hit_count":1,"effective_power":90},
             "counter":{"damage":172,"hp_percent":45.4,"hp_percent_min":130.0,"hp_percent_max":190.0},
             "after_defense":[{"name":"冰晶护盾","reduction":0.5,"damage":64,
                               "hp_percent":16.9,"hp_percent_min":48.1,"hp_percent_max":84.0}]}
        """.trimIndent()
        val ui = SkillVariantsUi.parse(json)
        assertTrue(ui.ok)
        assertEquals("belief", ui.rangeSource)
        assertEquals(128, ui.normal?.damage)
        assertEquals(33.8, ui.normal?.hpPercent!!, 0.001)
        assertEquals(1, ui.normal?.hitCount)
        assertEquals(90, ui.normal?.effectivePower)
        assertEquals(172, ui.counter?.damage)
        assertEquals(1, ui.afterDefense.size)
        assertEquals("冰晶护盾", ui.afterDefense[0].name)
        assertEquals(0.5, ui.afterDefense[0].reduction, 0.0001)
        assertEquals(64, ui.afterDefense[0].damage)
    }

    @Test
    fun `三场景 JSON 解析_失败壳与非应对技`() {
        val failed = SkillVariantsUi.parse("""{"ok":false,"reason":"no session"}""")
        assertFalse(failed.ok)
        assertEquals("no session", failed.reason)
        assertNull(failed.normal)

        // 非应对技：counter = null，after_defense 空数组
        val noCounter = SkillVariantsUi.parse(
            """{"ok":true,"range_source":"none",
                "normal":{"damage":10,"hp_percent":2.5,"hp_percent_min":2.5,"hp_percent_max":2.5},
                "counter":null,"after_defense":[]}""",
        )
        assertTrue(noCounter.ok)
        assertNull(noCounter.counter)
        assertTrue(noCounter.afterDefense.isEmpty())

        // 非法 JSON 不得抛出（UI 只显示「演算中/不可用」）
        assertFalse(SkillVariantsUi.parse("not json").ok)
    }

    @Test
    fun `交互态_方向与焦点互不影响`() {
        val ui = InferenceUiState()
        assertEquals(InferenceDirection.MY_ATTACK, ui.direction)
        assertEquals(0, ui.attackerSide)
        // 焦点分别记在两侧，切换方向不串槽
        val picked = ui.withFocus(0, 3).withFocus(1, 5)
        assertEquals(3, picked.mySlot)
        assertEquals(5, picked.enemySlot)
        assertEquals(3, picked.focusSlot(0))
        assertEquals(5, picked.focusSlot(1))
        // 翻转方向只改方向
        val flipped = picked.copy(direction = InferenceDirection.ENEMY_ATTACK)
        assertEquals(1, flipped.attackerSide)
        assertEquals(3, flipped.mySlot)
        assertEquals(5, flipped.enemySlot)
    }

    @Test
    fun `SnapSkill 入参形状包含引擎必读字段`() {
        val obj = JsonParser.parseString(
            snapSkillJson(
                name = "极寒冲击",
                power = 90,
                type = "ice",
                category = "physical",
                energyCost = 4,
            ),
        ).asJsonObject
        assertEquals("极寒冲击", obj.get("name").asString)
        assertEquals(90, obj.get("power").asInt)
        assertEquals("ice", obj.get("type").asString)
        assertEquals("physical", obj.get("category").asString)
        assertEquals(4, obj.get("energy_cost").asInt)
    }
}
