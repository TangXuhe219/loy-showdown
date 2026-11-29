package com.loyshowdown.app.harvest

import com.loyshowdown.feature.account.harvest.RankHarvestControl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import java.time.OffsetDateTime
import java.time.ZoneOffset

/**
 * 排行采集上传时间戳单测（2026-11-25 实机事故回归）。
 *
 * 事故：`OffsetDateTime.toString()` 在秒=0 时省略秒段 ⇒ 上传 query 的 `capturedAt`
 * 不是 RFC3339 ⇒ 服务端 400 ⇒ 客户端 4xx 不重试 ⇒ 该分块族系永久缺失
 * （2026-11-25 期次 171–175 丢了 5 个）。
 *
 * 判据：任何时刻（含整分 00 秒）输出都必须带秒且可被 RFC3339 解析。
 *
 * ✅ 符合 L2-004（纯函数可脱离 UI/IO 单测）
 */
class RankHarvestUploadTimeTest {

    @Test
    fun `整分零秒也带秒段`() {
        val t = OffsetDateTime.of(2026, 11, 25, 19, 24, 0, 0, ZoneOffset.ofHours(8))
        assertEquals("2026-11-25T19:24:00+08:00", RankHarvestControl.uploadCapturedAt(t))
    }

    @Test
    fun `非零秒与毫秒被裁到秒`() {
        val t = OffsetDateTime.of(2026, 11, 25, 19, 24, 17, 123_000_000, ZoneOffset.ofHours(8))
        assertEquals("2026-11-25T19:24:17+08:00", RankHarvestControl.uploadCapturedAt(t))
    }

    @Test
    fun `输出不符合旧 toString 形态`() {
        val t = OffsetDateTime.of(2026, 11, 25, 19, 24, 0, 0, ZoneOffset.ofHours(8))
        // 旧实现（toString）会得到没有秒段的 `2026-11-25T19:24+08:00`
        assertFalse(RankHarvestControl.uploadCapturedAt(t) == t.toString())
    }

    @Test
    fun `分块上传时间取文件名导出时刻而不是补传时刻`() {
        val zone = ZoneOffset.ofHours(8)
        val now = OffsetDateTime.of(2026, 11, 25, 19, 45, 43, 0, zone)
        assertEquals(
            "2026-11-25T19:24:00+08:00",
            RankHarvestControl.uploadCapturedAtFor("20261125_192400_r29.jsonl", zone, now),
        )
    }

    @Test
    fun `文件名解析不出时刻时回退当前时刻`() {
        val zone = ZoneOffset.ofHours(8)
        val now = OffsetDateTime.of(2026, 11, 25, 19, 45, 43, 0, zone)
        assertEquals(
            "2026-11-25T19:45:43+08:00",
            RankHarvestControl.uploadCapturedAtFor("frames.jsonl", zone, now),
        )
    }
}
