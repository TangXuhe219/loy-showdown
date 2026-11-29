package com.loyshowdown.core.data.util

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR-365：一键日志包脱敏（与自动诊断同源）回归测试。
 *
 * 判据：令牌/身份键必须打码；**精灵名/技能名必须保留**（排障要定位「名字错在哪」）。
 */
class ReportSanitizerTest {

    @Test
    fun `redacts bearer and jwt but keeps pet names`() {
        val raw = "req Authorization: Bearer abcdefghijklmnop1234 " +
            "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop " +
            "pet=布灵布灵 skill=折射"
        val out = ReportSanitizer.sanitizeText(raw)
        assertFalse("Bearer 值必须打码", out.contains("abcdefghijklmnop1234"))
        assertTrue("JWT 必须整体打码", out.contains("***JWT***"))
        assertTrue("精灵名必须保留", out.contains("布灵布灵"))
        assertTrue("技能名必须保留", out.contains("折射"))
    }

    @Test
    fun `redacts identity kv and json forms`() {
        val raw = "uin=907128850 playerId=12345678 " +
            "{\"account_id\": 987654321, \"petName\":\"冥古龙\"}"
        val out = ReportSanitizer.sanitizeText(raw)
        assertFalse("uin= 值必须打码", out.contains("907128850"))
        assertFalse("playerId= 值必须打码", out.contains("12345678"))
        assertFalse("JSON account_id 必须打码", out.contains("987654321"))
        assertTrue("其它 JSON 字段保留", out.contains("冥古龙"))
    }

    @Test
    fun `secret keys are matched case-insensitively`() {
        assertTrue(ReportSanitizer.SECRET_KEY.matches("token"))
        assertTrue(ReportSanitizer.SECRET_KEY.matches("Authorization"))
        assertTrue(ReportSanitizer.SECRET_KEY.matches("player_id"))
        assertFalse(ReportSanitizer.SECRET_KEY.matches("petName"))
    }
}
