package com.loyshowdown.feature.battleui.trace

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.feature.battleui.contract.BattleBannerParserContract
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * [BannerTraceRecorder] 单元测试（ADR-103 批 A2 · 横幅识别流 JSONL 落盘）。
 *
 * JVM 单测直调 [BannerTraceRecorder.recordSync]（record 是其异步壳）——纯 java.io.File
 * 无 Android 依赖，行构建/去重/滚动全链确定性验证。
 *
 * ✅ 符合 L2-004（纯逻辑可单测）
 */
class BannerTraceRecorderTest {

    @get:Rule
    val tmp = TemporaryFolder()

    private val myPets = listOf(
        BattleBannerParserContract.PetRef(petName = "裘卡", displayName = "裘卡", formId = "f001"),
    )

    private var dir: File = File(".")

    private fun newRecorder(cap: Long = BannerTraceRecorder.DEFAULT_MAX_BYTES): BannerTraceRecorder {
        dir = tmp.newFolder()
        return BannerTraceRecorder(dir, maxBytes = cap, clock = { 1_728_000_000_000L })
    }

    private fun jsonl(recorder: BannerTraceRecorder): List<JsonObject> =
        File(dir, BannerTraceRecorder.FILE_NAME)
            .readLines().filter { it.isNotBlank() }.map { JsonParser.parseString(it).asJsonObject }

    @Test
    fun `过门控技能行含解析产物与候选快照`() {
        val rec = newRecorder()
        val event = BattleBannerParserContract.UseSkill(
            side = BattleBannerParserContract.Side.MY,
            raw = "裘卡使出了★2毒囊!",
            pet = myPets.first(),
            star = 2,
            skillName = "毒囊",
        )
        rec.recordSync("battle_4skills", BattleBannerParserContract.Side.MY, "裘卡使出了★2毒囊!", true, event, listOf("毒囊", "毒囊扩散"), "s123")
        val rows = jsonl(rec)
        assertEquals(1, rows.size)
        val row = rows[0]
        assertEquals("MY", row.get("side").asString)
        assertEquals("裘卡使出了★2毒囊!", row.get("raw").asString)
        assertTrue(row.get("gate").asBoolean)
        assertEquals("UseSkill", row.get("ev").asString)
        assertEquals("裘卡", row.get("pet").asString)
        assertTrue(row.get("petResolved").asBoolean)
        assertEquals("毒囊", row.get("skill").asString)
        assertEquals(2, row.get("cands").asJsonArray.size())
        assertEquals("s123", row.get("sid").asString)
        assertEquals("battle_4skills", row.get("scene").asString)
    }

    @Test
    fun `门控失败行无解析产物 也落盘`() {
        val rec = newRecorder()
        rec.recordSync("battle_4skills", BattleBannerParserContract.Side.ENEMY, "④AI军师", false, null, emptyList(), "")
        val rows = jsonl(rec)
        assertEquals(1, rows.size)
        assertFalse(rows[0].get("gate").asBoolean)
        assertNull(rows[0].get("ev"))
        // sid 为空不落字段（避免空串噪音）
        assertNull(rows[0].get("sid"))
    }

    @Test
    fun `疑似新句式行保留 noise标记false`() {
        val rec = newRecorder()
        val event = BattleBannerParserContract.Unknown(BattleBannerParserContract.Side.MY, "迪莫力竭，对手的魔力损耗了", droppedAsNoise = false)
        rec.recordSync("battle_7skills", BattleBannerParserContract.Side.MY, "迪莫力竭，对手的魔力损耗了", true, event, emptyList(), "s1")
        val rows = jsonl(rec)
        assertEquals("Unknown", rows[0].get("ev").asString)
        assertFalse(rows[0].get("noise").asBoolean)
    }

    @Test
    fun `近期签名去重 同raw同事件跳过 不同事件各自成行`() {
        val rec = newRecorder()
        val useSkill = BattleBannerParserContract.UseSkill(BattleBannerParserContract.Side.MY, "x", null, null, "毒囊")
        val trait = BattleBannerParserContract.TraitEffect(BattleBannerParserContract.Side.MY, "x", "司")
        val raw = "特性:司\n裘卡使出了★2毒囊!"
        // 同 raw 两事件（A5 多行）各自成行
        rec.recordSync("battle", BattleBannerParserContract.Side.MY, raw, true, trait, emptyList(), "")
        rec.recordSync("battle", BattleBannerParserContract.Side.MY, raw, true, useSkill, emptyList(), "")
        assertEquals(2, jsonl(rec).size)
        // 下一帧同 raw 同事件 → 全部去重
        rec.recordSync("battle", BattleBannerParserContract.Side.MY, raw, true, trait, emptyList(), "")
        rec.recordSync("battle", BattleBannerParserContract.Side.MY, raw, true, useSkill, emptyList(), "")
        assertEquals(2, jsonl(rec).size)
        // 交替帧（横幅↔面板噪声）不绕过去重（近期签名集非仅最后一条）
        rec.recordSync("battle", BattleBannerParserContract.Side.MY, "④AI军师", false, null, emptyList(), "")
        rec.recordSync("battle", BattleBannerParserContract.Side.MY, raw, true, useSkill, emptyList(), "")
        assertEquals(3, jsonl(rec).size)
    }

    @Test
    fun `容量滚动 超限改名点1并重开主文件`() {
        val rec = newRecorder(cap = 8L) // 每行 JSONL 远超 8 字节 → 第二次追加前即触发滚动
        val event = BattleBannerParserContract.Surrendered(BattleBannerParserContract.Side.MY, "对手已逃跑")
        rec.recordSync("battle", BattleBannerParserContract.Side.MY, "对手已逃跑", true, event, emptyList(), "")
        rec.recordSync("battle", BattleBannerParserContract.Side.MY, "对手已投降", true, event, emptyList(), "")
        val main = File(dir, BannerTraceRecorder.FILE_NAME)
        val prev = File(dir, BannerTraceRecorder.FILE_NAME + ".1")
        assertTrue("主文件应重开且只含最后一行", main.exists() && main.readLines().size == 1)
        assertTrue("旧代应滚动到 .1", prev.exists() && prev.readLines().size == 1)
    }

    @Test
    fun `空白raw跳过不落盘`() {
        newRecorder().recordSync("battle", BattleBannerParserContract.Side.MY, "  ", false, null, emptyList(), "")
        assertFalse(File(dir, BannerTraceRecorder.FILE_NAME).exists())
    }
}
