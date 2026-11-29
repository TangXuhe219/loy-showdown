package com.loyshowdown.core.data.analytics

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.repository.EventTrackRepository
import com.loyshowdown.core.data.service.AnonymousDeviceId
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 运营埋点纯逻辑单测（ADR-048 波次 2 K-1 验收）。
 *
 * 覆盖 ADR 要求的关键不变量（Android 侧可脱离平台单测的部分）：
 * - **时间戳严格单调**：幂等键碰撞会被服务端静默去重吞掉（表现为数据悄悄变少，不报错）；
 * - **时间戳格式**：服务端按文本存储并做字典序比较，必须是可解析的 RFC3339；
 * - **队列入队/出队 JSON 往返**：进程被杀后队列必须能原样恢复（含 page_key 与 payload）；
 * - **设备 ID 领养优先级**：老用户升级后必须领养既有 ID，否则历史链路断链且不可修复。
 *
 * 未覆盖：SharedPreferences / Context 依赖部分（本模块测试基建为纯 JUnit，无 Robolectric）；
 * 网络编排与退避行为与既有 `MatchReportQueueRepository` 同构，复用同一套已上线验证的模式。
 *
 * ✅ 符合 L2-004（纯逻辑脱离平台独立单测）
 */
class EventTrackPureLogicTest {

    // ── 时间戳单调性（防幂等键碰撞） ──

    @Test
    fun `同毫秒内连续推进必须严格递增`() {
        val sameMs = 1_700_000_000_000L
        var cursor = 0L
        val seen = mutableSetOf<Long>()
        repeat(64) {
            cursor = TrackTimestamp.advance(cursor, sameMs) // 刻意全部传同一毫秒
            assertTrue("时间戳重复会撞服务端幂等键：$cursor", seen.add(cursor))
        }
    }

    @Test
    fun `时钟回拨时仍保持单调`() {
        val cursor = TrackTimestamp.advance(0L, 2_000L)
        // 时钟回拨 10 秒：单调性优先于真实性（1ms 偏差无害，键碰撞会丢数据）
        val afterBackward = TrackTimestamp.advance(cursor, 1_000L)
        assertTrue(afterBackward > cursor)
    }

    @Test
    fun `时钟前进时直接采纳当前时间`() {
        assertEquals(2_000L, TrackTimestamp.advance(1_000L, 2_000L))
    }

    // ── 时间戳格式（服务端契约） ──

    @Test
    fun `toRfc3339 产出可解析且带时区的 ISO 串`() {
        val iso = TrackTimestamp.toRfc3339(1_700_000_000_000L)
        // 必须能被标准解析器读回（服务端按文本存储 + 字典序比较，格式不符会破坏时间序）
        val parsed = Instant.parse(iso)
        assertEquals(1_700_000_000_000L, parsed.toEpochMilli())
        assertTrue("必须带时区标记（Z 或 ±hh:mm）", iso.endsWith("Z") || iso.contains("+"))
    }

    @Test
    fun `nextRfc3339 同时返回新游标与格式化串`() {
        val (cursor, iso) = TrackTimestamp.nextRfc3339(0L, 1_700_000_000_000L)
        assertEquals(1_700_000_000_000L, cursor)
        assertEquals(TrackTimestamp.toRfc3339(1_700_000_000_000L), iso)
    }

    // ── 队列 JSON 往返（进程被杀后的恢复路径） ──

    @Test
    fun `QueuedEvent 往返保留全部字段`() {
        val payload = JsonObject().apply {
            addProperty("duration_ms", 1234L)
            addProperty("referrer_page", "home")
        }
        val original = EventTrackRepository.QueuedEvent(
            eventType = TrackEvents.PAGE_VIEW,
            timestamp = "2026-09-20T05:00:00Z",
            pageKey = "pet_detail/{petId}",
            payload = payload,
            queuedAtMs = 1_700_000_000_000L,
        )

        val restored = EventTrackRepository.QueuedEvent.fromJson(original.toJson())

        assertEquals(original.eventType, restored.eventType)
        assertEquals(original.timestamp, restored.timestamp)
        assertEquals(original.pageKey, restored.pageKey)
        assertEquals(original.queuedAtMs, restored.queuedAtMs)
        // payload 必须逐字段还原（丢失会让服务端收到无属性事件，指标静默失真）
        assertEquals(1234L, restored.payload?.get("duration_ms")?.asLong)
        assertEquals("home", restored.payload?.get("referrer_page")?.asString)
    }

    @Test
    fun `可选字段缺省时往返不产生空值键`() {
        val bare = EventTrackRepository.QueuedEvent(
            eventType = TrackEvents.APP_LAUNCH,
            timestamp = "2026-09-20T05:00:00Z",
        )
        val json = bare.toJson()
        assertTrue("无 page_key 时不应写该键", !json.has("page_key"))
        assertTrue("无 payload 时不应写该键", !json.has("payload"))

        val restored = EventTrackRepository.QueuedEvent.fromJson(json)
        assertNull(restored.pageKey)
        assertNull(restored.payload)
    }

    @Test
    fun `损坏或半截的 JSON 条目不得被误解析为空事件`() {
        // 队列解析失败时的兜底由 loadEvents 的 try/catch 负责；此处验证单条的字段级兜底：
        // 缺 event_type 的条目会得到空串，调用方据此跳过（不上报无名事件）。
        val broken = JsonParser.parseString("""{"timestamp":"2026-09-20T05:00:00Z"}""").asJsonObject
        val parsed = EventTrackRepository.QueuedEvent.fromJson(broken)
        assertEquals("", parsed.eventType)
    }

    // ── 设备 ID 领养优先级（老用户连续性） ──

    @Test
    fun `按既定优先级取首个非空来源`() {
        // 优先级：error_report.client_player_id → update_check_prefs.client_id
        assertEquals(0, AnonymousDeviceId.pickLegacyIndex(listOf("id-error", "id-update")))
        assertEquals(1, AnonymousDeviceId.pickLegacyIndex(listOf(null, "id-update")))
        assertEquals(1, AnonymousDeviceId.pickLegacyIndex(listOf("  ", "id-update")))
    }

    @Test
    fun `全部来源缺失时返回 null 以触发新生成`() {
        assertNull(AnonymousDeviceId.pickLegacyIndex(listOf(null, null)))
        assertNull(AnonymousDeviceId.pickLegacyIndex(listOf("", "   ")))
    }

    @Test
    fun `领养只看位置不看取值（优先级由来源顺序决定）`() {
        // 高优先级缺失 → 顺延到低优先级（老用户只装了热更、从未崩溃过的真实情形）
        assertEquals(1, AnonymousDeviceId.pickLegacyIndex(listOf(null, "only-update")))
        assertEquals(0, AnonymousDeviceId.pickLegacyIndex(listOf("only-error", null)))
        // 两者都有 → 恒取高优先级：由**位置**决定，与候选值的形态/内容无关
        assertEquals(0, AnonymousDeviceId.pickLegacyIndex(listOf("a", "b")))
        assertEquals(0, AnonymousDeviceId.pickLegacyIndex(listOf("b", "a")))
    }

    // ── 生成产物一致性（生成链断链会在此暴露） ──

    @Test
    fun `核心事件名与字典生成产物一致`() {
        assertEquals("app_launch", TrackEvents.APP_LAUNCH)
        assertEquals("session_start", TrackEvents.SESSION_START)
        assertEquals("session_end", TrackEvents.SESSION_END)
        assertEquals("page_view", TrackEvents.PAGE_VIEW)
        assertEquals("page_leave", TrackEvents.PAGE_LEAVE)
        assertEquals("assistant_coin_insufficient", TrackEvents.ASSISTANT_COIN_INSUFFICIENT)
        assertEquals("feature_error", TrackEvents.FEATURE_ERROR)
        // 核心动作（北极星口径，ADR-048 AD-7）
        assertTrue(TrackEvents.CORE_ACTIONS.contains("battle_end"))
        assertTrue(TrackEvents.CORE_ACTIONS.contains("team_edit_save"))
        assertTrue(TrackEvents.CORE_ACTIONS.contains("assistant_advice_shown"))
    }
}
