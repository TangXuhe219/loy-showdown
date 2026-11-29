package com.loyshowdown.app.overlay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * E4 敌方动作价值解析单测（ADR-206 D4 · B5 前置）。
 *
 * 覆盖：正常解析（含升序语义保持）、空壳/`null`/非法 JSON 降级为 null、
 * 缺字段的兜底（不抛）。不覆盖矩阵数值（Rust 侧 wasm 单测）。
 */
class AdvisorValuesTest {

    @Test
    fun `解析敌方动作价值表_保持引擎排序`() {
        val json = """
            {"ok":true,"source":"matrix_rollout","build_ms":42,"my_action_count":3,
             "enemy_actions":[
               {"action_id":"use_skill:1","label":"岩崩","my_win_rate":0.31,
                "best_response_id":"use_skill:0","best_response_label":"极寒冲击","best_response_win_rate":0.31},
               {"action_id":"switch_pet:2","label":"换上·火尾狐","my_win_rate":0.47,
                "best_response_id":"use_skill:1","best_response_label":"冰锥","best_response_win_rate":0.47},
               {"action_id":"resonance_only","label":"共鸣魔法","my_win_rate":0.52,
                "best_response_id":"use_skill:0","best_response_label":"极寒冲击","best_response_win_rate":0.52}
             ]}
        """.trimIndent()
        val ui = EnemyActionValuesUi.parse(json)
        assertTrue(ui != null && ui.ok)
        ui!!
        assertEquals("matrix_rollout", ui.source)
        assertEquals(42L, ui.buildMs)
        assertEquals(3, ui.myActionCount)
        assertEquals(3, ui.rows.size)
        // 升序保持（最危险在上）——解析不得重排
        assertEquals(listOf(0.31, 0.47, 0.52), ui.rows.map { it.myWinRate })
        assertEquals("use_skill:1", ui.rows[0].actionId)
        assertEquals("极寒冲击", ui.rows[0].bestResponseLabel)
    }

    @Test
    fun `空壳与异常输入降级为 null`() {
        assertNull(EnemyActionValuesUi.parse(null))
        assertNull(EnemyActionValuesUi.parse(""))
        assertNull(EnemyActionValuesUi.parse("null"))
        assertNull(EnemyActionValuesUi.parse("{}"))
        // ok=false（矩阵不可构建）同样降级
        assertNull(EnemyActionValuesUi.parse("""{"ok":false,"reason":"no matrix"}"""))
        // 非法 JSON 不抛
        assertNull(EnemyActionValuesUi.parse("not json"))
    }

    @Test
    fun `缺字段行不抛_用默认值`() {
        val ui = EnemyActionValuesUi.parse(
            """{"ok":true,"enemy_actions":[{"action_id":"use_skill:0"}]}""",
        )
        assertTrue(ui != null)
        assertEquals(1, ui!!.rows.size)
        assertEquals("use_skill:0", ui.rows[0].actionId)
        assertEquals(0.0, ui.rows[0].myWinRate, 0.0)
        assertEquals("", ui.rows[0].bestResponseLabel)
    }
}
