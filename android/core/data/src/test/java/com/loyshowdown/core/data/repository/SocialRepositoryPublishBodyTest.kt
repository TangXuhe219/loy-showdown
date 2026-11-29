package com.loyshowdown.core.data.repository

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * `buildLineupPublishBody` 请求体组装单测（B63 2026-11-28 · ADR-402）。
 *
 * 覆盖：`analysis_json` 有/无（null/空白）两种形态；回归面 = 既有字段守卫
 * （可选字段空值省略、tags 空数组必发、update 形态不带 resonance/source）。
 */
class SocialRepositoryPublishBodyTest {

    @Test
    fun `carries analysis_json when provided`() {
        val body = buildLineupPublishBody(
            title = "标题",
            teamSnapshotJson = "{}",
            tags = listOf("热门"),
            description = "描述",
            resonanceMagicName = "烈焰风暴",
            sourceTeamLocalId = "42",
            analysisJson = """{"version":1,"basis":"ok"}""",
        )
        assertEquals("analysis_json 原文透传，不做二次包装", """{"version":1,"basis":"ok"}""", body["analysis_json"])
        assertEquals("标题", body["title"])
        assertEquals("{}", body["team_snapshot_json"])
        assertEquals(listOf("热门"), body["tags"])
        assertEquals("描述", body["description"])
        assertEquals("烈焰风暴", body["resonance_magic_name"])
        assertEquals("42", body["source_team_local_id"])
    }

    @Test
    fun `omits analysis_json when null`() {
        val body = buildLineupPublishBody(
            title = "标题",
            teamSnapshotJson = "{}",
            tags = emptyList(),
            analysisJson = null,
        )
        assertFalse("null ⇒ 请求体不含 analysis_json（缺字段 = 本次不动分析）", body.containsKey("analysis_json"))
    }

    @Test
    fun `omits analysis_json when blank`() {
        val body = buildLineupPublishBody(
            title = "标题",
            teamSnapshotJson = "{}",
            tags = emptyList(),
            analysisJson = "   ",
        )
        assertFalse("空白与 null 同语义：不携带，不做补偿清空", body.containsKey("analysis_json"))
    }

    @Test
    fun `update shape keeps optional fields omitted and tags always present`() {
        // updateLineup 形态：只传 title/snapshot/tags/description/analysisJson，
        // resonance_magic_name / source_team_local_id 必须缺省（服务端 PUT 契约不含）。
        val body = buildLineupPublishBody(
            title = "标题",
            teamSnapshotJson = "{}",
            tags = emptyList(),
            description = null,
            analysisJson = null,
        )
        assertFalse(body.containsKey("resonance_magic_name"))
        assertFalse(body.containsKey("source_team_local_id"))
        assertFalse(body.containsKey("description"))
        assertTrue("tags 必填（空也须发 []），缺了服务端整体 422", body.containsKey("tags"))
        assertEquals(emptyList<String>(), body["tags"])
    }
}
