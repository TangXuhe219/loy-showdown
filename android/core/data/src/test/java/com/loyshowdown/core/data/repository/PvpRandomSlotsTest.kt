package com.loyshowdown.core.data.repository

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * `0x1316` 逐槽元数据 → 上报 `randomSlots` 单测（ADR-233 / ADR-293）。
 *
 * 覆盖：`petType=3` 主判据 / `confId=20000000` 兜底判据、`unitType` 缺席 → null、
 * 固定位与非法槽剔除、按 slot 升序、空输入 → null（键省略）。
 */
class PvpRandomSlotsTest {

    private fun slots(json: String): JsonObject = JsonParser.parseString(json).asJsonObject

    @Test
    fun `builds random slots with unit type from petType`() {
        val out = PvpRandomSlots.build(
            slots(
                """{"my":[
                  {"slot":3,"confId":20000000,"petType":3,"unitType":5,"name":"棋绮后"},
                  {"slot":0,"confId":3420,"petType":0,"unitType":null}
                ],"enemy":[
                  {"slot":1,"confId":20000000,"petType":3,"unitType":6}
                ]}""",
            ),
        )
        requireNotNull(out)
        val my = out.getAsJsonArray("my")
        assertEquals("固定位（petType=0）不上报", 1, my.size())
        assertEquals(3, my[0].asJsonObject.get("slot").asInt)
        assertEquals(5, my[0].asJsonObject.get("unitType").asInt)
        val enemy = out.getAsJsonArray("enemy")
        assertEquals(1, enemy.size())
        assertEquals(6, enemy[0].asJsonObject.get("unitType").asInt)
    }

    @Test
    fun `falls back to confId sentinel and keeps unit unknown as null`() {
        val out = PvpRandomSlots.build(
            slots(
                """{"my":[
                  {"slot":2,"confId":20000000,"petType":null,"unitType":null}
                ]}""",
            ),
        )
        requireNotNull(out)
        val row = out.getAsJsonArray("my")[0].asJsonObject
        assertEquals(2, row.get("slot").asInt)
        assertTrue(row.get("unitType").isJsonNull)
        assertNull("敌方无随机位 → 键省略", out.get("enemy"))
    }

    @Test
    fun `drops illegal slots and sorts ascending`() {
        val out = PvpRandomSlots.build(
            slots(
                """{"my":[
                  {"slot":5,"petType":3,"unitType":20},
                  {"slot":9,"petType":3,"unitType":4},
                  {"slot":-1,"petType":3,"unitType":4},
                  {"slot":1,"petType":3,"unitType":3}
                ]}""",
            ),
        )
        requireNotNull(out)
        val my = out.getAsJsonArray("my")
        assertEquals(2, my.size())
        assertEquals(1, my[0].asJsonObject.get("slot").asInt)
        assertEquals(5, my[1].asJsonObject.get("slot").asInt)
    }

    @Test
    fun `returns null when no random slot or no input`() {
        assertNull(PvpRandomSlots.build(null))
        assertNull(PvpRandomSlots.build(slots("""{"my":[],"enemy":[]}""")))
        assertNull(
            PvpRandomSlots.build(
                slots("""{"my":[{"slot":0,"confId":3420,"petType":0}]}"""),
            ),
        )
    }
}
