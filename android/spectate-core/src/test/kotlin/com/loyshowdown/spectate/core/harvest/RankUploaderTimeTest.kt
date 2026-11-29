package com.loyshowdown.spectate.core.harvest

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.OffsetDateTime
import java.time.ZoneId

/** 上传口径：期次与 capturedAt 的推导（对照主应用 2026-11-25 秒段事故）。 */
class RankUploaderTimeTest {

    private val zone = ZoneId.of("Asia/Shanghai")
    private val now = OffsetDateTime.parse("2026-11-29T23:45:43+08:00")

    @Test
    fun `期次取文件名日期`() {
        assertEquals("2026-11-29", RankUploader.periodOf("20261129_231550_r0.jsonl"))
        assertEquals("2026-11-29", RankUploader.periodOf("20261129_233156_tail.jsonl"))
        assertNull(RankUploader.periodOf("frames.jsonl"))
    }

    @Test
    fun `capturedAt 取文件名导出时刻`() {
        assertEquals(
            "2026-11-29T23:15:50+08:00",
            RankUploader.capturedAtOf("20261129_231550_r0.jsonl", zone, now),
        )
    }

    @Test
    fun `整分零秒也必须带秒段`() {
        // 2026-11-25 事故：OffsetDateTime.toString() 在秒=0 时省略秒 ⇒ 服务端 RFC3339 400
        val out = RankUploader.capturedAtOf("20261125_192400_r29.jsonl", zone, now)
        assertEquals("2026-11-25T19:24:00+08:00", out)
        assertNotEquals("2026-11-25T19:24+08:00", out)
    }

    @Test
    fun `解析不出时刻回退当前时刻`() {
        assertEquals(
            "2026-11-29T23:45:43+08:00",
            RankUploader.capturedAtOf("frames.jsonl", zone, now),
        )
    }
}
