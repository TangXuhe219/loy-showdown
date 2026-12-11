package com.loyshowdown.feature.team.ui.components

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * 队伍画像 JSON 解析单测（ADR-465）。
 *
 * 覆盖：六轴/标签/证据解析、map 越界 clamp、缺失/空轴返回 null（不补 0）。
 */
class TeamShapeDataTest {

    private fun sample(): JsonObject = JsonParser.parseString(
        """
        {
          "team_shape": {
            "version": 1,
            "shape_rev": "team-shape/1.0.0",
            "calibration": "absolute_0_1",
            "map": { "x": 1.7, "y": -0.2 },
            "axes": [
              { "key": "self_containment", "label": "自闭度", "value": 0.62, "evidence": ["应对技 2 个"] },
              { "key": "tempo", "label": "节奏", "value": 0.71, "evidence": ["速度中位 138"] },
              { "key": "burst", "label": "爆发", "value": 0.5, "evidence": [] },
              { "key": "bulk", "label": "耐久", "value": 0.44, "evidence": [] },
              { "key": "coverage", "label": "覆盖", "value": 0.71, "evidence": [] },
              { "key": "resource", "label": "资源", "value": 0.58, "evidence": [] }
            ]
          }
        }
        """.trimIndent(),
    ).asJsonObject

    @Test
    fun parsesAxesAndClampsMap() {
        val shape = parseTeamShape(sample())
        assertNotNull(shape)
        assertEquals(6, shape!!.axes.size)
        assertEquals(1.0, shape.x, 1e-9)
        assertEquals(0.0, shape.y, 1e-9)
        assertEquals("self_containment", shape.axes[0].key)
        assertEquals("自闭度", shape.axes[0].label)
        assertEquals(0.62, shape.axes[0].value, 1e-9)
        assertEquals(listOf("应对技 2 个"), shape.axes[0].evidence)
        assertEquals("tempo", shape.axes[1].key)
    }

    @Test
    fun missingOrEmptyShapeReturnsNull() {
        assertNull(parseTeamShape(JsonParser.parseString("{}").asJsonObject))
        assertNull(
            parseTeamShape(
                JsonParser.parseString(
                    """{"team_shape":{"map":{"x":0.5,"y":0.5},"axes":[]}}""",
                ).asJsonObject,
            ),
        )
    }

    @Test
    fun axisValuesAreClamped() {
        val json = JsonParser.parseString(
            """{"team_shape":{"map":{"x":0.5,"y":0.5},"axes":[{"key":"tempo","label":"节奏","value":2.5,"evidence":[]}]}}""",
        ).asJsonObject
        val shape = parseTeamShape(json)
        assertNotNull(shape)
        assertEquals(1.0, shape!!.axes[0].value, 1e-9)
    }
}
