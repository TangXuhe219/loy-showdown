package com.loyshowdown.app.overlay

import com.loyshowdown.app.capture.ProtocolCaptureProbe
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * [PanelEvidenceRecorder] 单元测试（L1.7）。
 *
 * 覆盖验收指标 A2/A3 的输入正确性：回合去重（末次为准）、非法回合忽略、
 * 换纪元清空、环形上限、输出 JSON 里 `uiInstrumented=false`（防止拿状态层
 * 数据冒充渲染事实 ⇒ A1/A1b/A6 必须 unknown）。
 *
 * ✅ 符合 L2-004（纯逻辑可单测）、L1-019（未知不猜）
 */
class PanelEvidenceRecorderTest {

    private fun skill(name: String) = OverlaySkill(name = name, power = 40)

    private fun pet(vararg skills: String): OverlayPet =
        OverlayPet(name = "迪莫", skills = skills.map { skill(it) })

    private fun pool(side: String, slot: Int, vararg names: String): ProtocolCaptureProbe.SkillPoolRow =
        ProtocolCaptureProbe.SkillPoolRow(
            slot = slot,
            side = side,
            name = "迪莫",
            equippedIds = names.indices.map { it.toInt() },
            equippedNames = names.toList(),
        )

    private fun state(
        turn: Int,
        myActive: Int? = 1,
        enemyActive: Int? = 3,
        mySkills: List<String> = listOf("撞击", "硬化"),
        rounds: List<Int> = listOf(1, 2, 3),
    ): OverlayState = OverlayState(
        scene = "battle",
        phase = "",
        tier = "",
        confidence = 0.0,
        turn = turn,
        protocolActiveMy = myActive,
        protocolActiveEnemy = enemyActive,
        my = listOf(pet(*mySkills.toTypedArray())),
        protocolRounds = rounds.map {
            ProtocolCaptureProbe.RoundUi(round = it, rows = emptyList(), current = it == turn)
        },
    )

    @Test
    fun `同一回合后到的覆盖先到的`() {
        val rec = PanelEvidenceRecorder()
        rec.observe(state(turn = 3, mySkills = listOf("旧")), epoch = 1L, skillPools = emptyList())
        rec.observe(state(turn = 3, mySkills = listOf("新")), epoch = 1L, skillPools = emptyList())
        val json = rec.inputJson("s")
        assertEquals(1, Regex("\"turn\":3").findAll(json).count())
        assertTrue("最终值应为最后一次观测", json.contains("\"新\""))
        assertTrue(!json.contains("\"旧\""))
    }

    @Test
    fun `回合号未就绪时不记录`() {
        val rec = PanelEvidenceRecorder()
        rec.observe(state(turn = 0), epoch = 1L, skillPools = emptyList())
        assertEquals("空记录不产 JSON，调用方不落盘", "", rec.inputJson("s"))
    }

    @Test
    fun `换纪元清空旧证据`() {
        val rec = PanelEvidenceRecorder()
        rec.observe(state(turn = 9), epoch = 1L, skillPools = emptyList())
        rec.observe(state(turn = 1), epoch = 2L, skillPools = emptyList())
        val json = rec.inputJson("s")
        assertTrue("上一局证据不得混入", !json.contains("\"turn\":9"))
        assertTrue(json.contains("\"turn\":1"))
        assertEquals(2L, rec.epoch())
    }

    @Test
    fun `环形上限丢最旧回合`() {
        val rec = PanelEvidenceRecorder(maxTurns = 2)
        rec.observe(state(turn = 1), epoch = 1L, skillPools = emptyList())
        rec.observe(state(turn = 2), epoch = 1L, skillPools = emptyList())
        rec.observe(state(turn = 3), epoch = 1L, skillPools = emptyList())
        val json = rec.inputJson("s")
        assertTrue(!json.contains("\"turn\":1"))
        assertTrue(json.contains("\"turn\":2"))
        assertTrue(json.contains("\"turn\":3"))
    }

    @Test
    fun `协议携带面按侧与槽取`() {
        val rec = PanelEvidenceRecorder()
        rec.observe(
            state(turn = 2),
            epoch = 1L,
            skillPools = listOf(pool("my", 1, "撞击", "硬化"), pool("enemy", 3, "火球")),
        )
        val json = rec.inputJson("s")
        assertTrue("我方真值面必须来自 f12 逐只携带面", json.contains("\"mySkillFace\":[\"撞击\",\"硬化\"]"))
        assertTrue("敌方池不得混入我方真值", !json.contains("火球"))
    }

    @Test
    fun `未插桩标记必须为 false`() {
        val rec = PanelEvidenceRecorder()
        rec.observe(state(turn = 1), epoch = 1L, skillPools = emptyList())
        val json = rec.inputJson("s")
        assertTrue(
            "状态层证据不得冒充渲染事实：A1/A1b/A6 只能 unknown",
            json.contains("\"uiInstrumented\":false"),
        )
    }

    @Test
    fun `回合行缺失如实记录`() {
        val rec = PanelEvidenceRecorder()
        rec.observe(state(turn = 4, rounds = listOf(1, 2)), epoch = 1L, skillPools = emptyList())
        assertTrue(rec.inputJson("s").contains("\"roundRowPresent\":false"))
    }
}
