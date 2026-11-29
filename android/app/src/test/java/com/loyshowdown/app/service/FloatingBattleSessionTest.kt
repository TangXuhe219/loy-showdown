package com.loyshowdown.app.service

import com.loyshowdown.app.capture.ProtocolCaptureProbe
import com.loyshowdown.feature.battleui.contract.BattleRecordData
import com.loyshowdown.feature.battleui.contract.BattleRecordSaverContract
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * B56 / ADR-333 D1：对局记录「我方」名取值顺序 + 协议昵称解析单测。
 *
 * 覆盖三层：
 * 1. [FloatingBattleSession.resolveMyTeamName] 三分支：有协议昵称 / 昵称空走带入名 / 全缺兜底；
 * 2. [ProtocolCaptureProbe.ownNicknameFromPetBoxJson] 三分支：game.name 有值 / 空值 / 缺 game 块；
 * 3. [FloatingBattleSession.finish] 真实链路两级回落（纯函数绿 ≠ 会写进记录，协议源在
 *    测试环境不可用 = 恰好覆盖「昵称未采 → 带入名 / 兜底」的端到端形态）。
 */
class FloatingBattleSessionTest {

    private class FakeSaver : BattleRecordSaverContract {
        val records = mutableListOf<BattleRecordData>()
        override suspend fun saveAndUpload(record: BattleRecordData) {
            records += record
        }
    }

    @After
    fun tearDown() {
        // 协议源显式复位：保证每个用例的「协议不可用」前置不泄漏到其他用例。
        ProtocolCaptureProbe.installPetBoxProvider(null)
    }

    // ---- resolveMyTeamName：取值顺序三分支 ----

    @Test
    fun `协议昵称在场时胜出（优先于带入名）`() {
        val r = FloatingBattleSession.resolveMyTeamName("棒棒糖味猫猫", "OCR识别名")
        assertEquals("棒棒糖味猫猫", r.name)
        assertEquals("protocol_0x0102_profile", r.source)
    }

    @Test
    fun `协议昵称为空白时回落首发带入名`() {
        val r = FloatingBattleSession.resolveMyTeamName("  ", "無敵戰神DQ")
        assertEquals("無敵戰神DQ", r.name)
        assertEquals("starter_carried_ocr", r.source)
    }

    @Test
    fun `两级皆缺时回落兜底文案`() {
        val nullNickname = FloatingBattleSession.resolveMyTeamName(null, "")
        assertEquals("我方队伍", nullNickname.name)
        assertEquals("fallback_text", nullNickname.source)

        val blankCarried = FloatingBattleSession.resolveMyTeamName(null, "  ")
        assertEquals("我方队伍", blankCarried.name)
        assertEquals("fallback_text", blankCarried.source)
    }

    // ---- ownNicknameFromPetBoxJson：解析三分支 ----

    @Test
    fun `快照含协议昵称`() {
        val json = """
            {"schema_version":1,"game":{"uid":"260938542","account":"acc","name":"棒棒糖味猫猫","uid_source":"player_profile"}}
        """.trimIndent()
        assertEquals("棒棒糖味猫猫", ProtocolCaptureProbe.ownNicknameFromPetBoxJson(json))
    }

    @Test
    fun `快照昵称为空串或null`() {
        assertEquals(null, ProtocolCaptureProbe.ownNicknameFromPetBoxJson("""{"game":{"uid":"1","name":""}}"""))
        assertEquals(null, ProtocolCaptureProbe.ownNicknameFromPetBoxJson("""{"game":{"uid":null,"name":null}}"""))
    }

    @Test
    fun `快照缺game块或非法JSON`() {
        assertEquals(null, ProtocolCaptureProbe.ownNicknameFromPetBoxJson("""{"schema_version":1}"""))
        assertEquals(null, ProtocolCaptureProbe.ownNicknameFromPetBoxJson(""))
        assertEquals(null, ProtocolCaptureProbe.ownNicknameFromPetBoxJson("not-json"))
    }

    // ---- finish()：真实链路回落（协议源在 JVM 测试不可用） ----

    @Test
    fun `finish写入带入名当协议昵称不可用`() = runBlocking {
        val saver = FakeSaver()
        val session = FloatingBattleSession(saver)
        session.updateMyPlayerName("味猫猫")
        session.finish("win")
        assertEquals(1, saver.records.size)
        assertEquals("味猫猫", saver.records.first().myTeamName)
    }

    @Test
    fun `finish写入兜底文案当两级名字皆缺`() = runBlocking {
        val saver = FakeSaver()
        val session = FloatingBattleSession(saver)
        session.finish("unknown")
        assertEquals(1, saver.records.size)
        assertEquals("我方队伍", saver.records.first().myTeamName)
        assertNull(saver.records.first().battleId)
    }
}
