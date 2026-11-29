package com.loyshowdown.app.viewmodel

import com.loyshowdown.core.data.model.AnnouncementItemData
import com.loyshowdown.core.data.model.AnnouncementRecord
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * DevProgressLogic 单元测试（ADR-424「所有新公告都弹」）。
 *
 * 断言镜像 Web `tests/dev-progress-popup.test.ts`（同语义同金标）：
 * - contentHashOf 金标与 Web contentHash 逐位一致（Python 按 Java 规范独立计算，非同源复算）；
 * - displayEntriesOf / fingerprintOf / pickLatestUnseen / migrateSeenFingerprints / withSeen
 *   与 Web 端同构，任一侧改动必须同步另一侧，否则「编辑重弹」「依次消化」跨端分叉。
 *
 * ✅ 符合 L2-004（核心逻辑可脱离平台独立单测）
 */
class DevProgressLogicTest {

    private fun ann(
        id: String,
        created: String? = "2026-10-01T00:00:00Z",
        title: String = "t",
        content: String = "c",
        items: List<AnnouncementItemData> = emptyList(),
    ): AnnouncementRecord = AnnouncementRecord(
        id = id,
        title = title,
        content = content,
        targetVersion = "",
        publishedAt = created,
        items = items,
    )

    @Test
    fun contentHashOf_与Web金标一致() {
        // 金标同 Web 测试：Python 按 Java 规范独立计算（31*h+code，int32 回绕）
        assertEquals(746303164, DevProgressLogic.contentHashOf("开发进度"))
        assertEquals(1515236637, DevProgressLogic.contentHashOf("悬浮助手开发进度\nWindows 端联调中，Android 端排期。\n"))
        assertEquals(-2026208, DevProgressLogic.contentHashOf("悬浮助手开发进度\n内容更新后的第二版。\n"))
        assertEquals(0, DevProgressLogic.contentHashOf(""))
    }

    @Test
    fun displayEntriesOf_条目化出全部条目_旧形态整段() {
        val itemized = ann(
            "1",
            content = "整段（条目化时不应出现）",
            items = listOf(
                AnnouncementItemData("条目 A", listOf("update")),
                AnnouncementItemData("条目 B", listOf("fix")),
            ),
        )
        assertEquals(listOf("条目 A", "条目 B"), DevProgressLogic.displayEntriesOf(itemized))
        assertEquals(listOf("旧形态整段正文"), DevProgressLogic.displayEntriesOf(ann("2", content = "旧形态整段正文")))
    }

    @Test
    fun fingerprintOf_内容变化则指纹变化() {
        val a = ann(
            "42",
            title = "悬浮助手开发进度",
            content = "Windows 端联调中，Android 端排期。",
            items = listOf(AnnouncementItemData("条目一", emptyList())),
        )
        val fp = DevProgressLogic.fingerprintOf(a)
        assertTrue(fp.startsWith("42:"))
        assertEquals(
            "42:${DevProgressLogic.contentHashOf("悬浮助手开发进度\nWindows 端联调中，Android 端排期。\n条目一")}",
            fp,
        )
        // 编辑正文 → 指纹变化 → 已关闭用户重弹
        assertNotEquals(fp, DevProgressLogic.fingerprintOf(a.copy(content = "内容更新后的第二版。")))
        // 未编辑 → 指纹稳定
        assertEquals(fp, DevProgressLogic.fingerprintOf(a))
    }

    @Test
    fun pickLatestUnseen_已读不弹_取最新未读() {
        val a = ann("1", created = "2026-09-01T00:00:00Z")
        val b = ann("2", created = "2026-10-01T00:00:00Z")
        val c = ann("3", created = "2026-11-01T00:00:00Z")
        // 无已读 → 最新
        assertEquals("3", DevProgressLogic.pickLatestUnseen(listOf(a, b, c), emptySet())?.id)
        // 最新已读 → 依次消化到下一条未读
        assertEquals(
            "2",
            DevProgressLogic.pickLatestUnseen(listOf(a, b, c), setOf(DevProgressLogic.fingerprintOf(c)))?.id,
        )
        // 编辑过的公告指纹变化 → 视为未读重弹
        val cEdited = c.copy(content = "编辑后")
        assertEquals(
            "3",
            DevProgressLogic.pickLatestUnseen(listOf(a, b, cEdited), setOf(DevProgressLogic.fingerprintOf(c)))?.id,
        )
        // 全部已读 / 空列表 → 不弹
        val all = setOf(a, b, c).map { DevProgressLogic.fingerprintOf(it) }.toSet()
        assertNull(DevProgressLogic.pickLatestUnseen(listOf(a, b, c), all))
        assertNull(DevProgressLogic.pickLatestUnseen(emptyList(), emptySet()))
    }

    @Test
    fun migrateSeenFingerprints_除最新全记已读_旧单槽入集_幂等() {
        val a = ann("1", created = "2026-09-01T00:00:00Z")
        val b = ann("2", created = "2026-10-01T00:00:00Z")
        val c = ann("3", created = "2026-11-01T00:00:00Z")
        val seeded = DevProgressLogic.migrateSeenFingerprints(listOf(a, b, c), null)
        assertEquals(
            setOf(DevProgressLogic.fingerprintOf(a), DevProgressLogic.fingerprintOf(b)),
            seeded.toSet(),
        )
        assertFalse(seeded.contains(DevProgressLogic.fingerprintOf(c)))
        // 旧单槽指纹（哪怕就是最新一条）一并入集 → 不重弹
        val withLegacy = DevProgressLogic.migrateSeenFingerprints(listOf(a, b, c), DevProgressLogic.fingerprintOf(c))
        assertTrue(withLegacy.contains(DevProgressLogic.fingerprintOf(c)))
        // 空列表：只留旧单槽
        assertEquals(listOf("legacy:1"), DevProgressLogic.migrateSeenFingerprints(emptyList(), "legacy:1"))
        // 幂等
        assertEquals(seeded, DevProgressLogic.migrateSeenFingerprints(listOf(a, b, c), null))
    }

    @Test
    fun withSeen_追加去重_超容量淘汰最旧() {
        assertEquals(listOf("f1"), DevProgressLogic.withSeen(emptyList(), "f1"))
        assertEquals(listOf("f1"), DevProgressLogic.withSeen(listOf("f1"), "f1")) // 去重
        assertEquals(listOf("f1", "f2"), DevProgressLogic.withSeen(listOf("f1"), "f2"))
        val many = (0 until DevProgressLogic.SEEN_CAP).map { "f$it" }
        val next = DevProgressLogic.withSeen(many, "newest")
        assertEquals(DevProgressLogic.SEEN_CAP, next.size)
        assertEquals("f1", next.first()) // f0 淘汰
        assertEquals("newest", next.last())
    }

    @Test
    fun categoryLabelOf_词表映射_未知原样() {
        assertEquals("系统", DevProgressLogic.categoryLabelOf("system"))
        assertEquals("更新", DevProgressLogic.categoryLabelOf("update"))
        assertEquals("活动", DevProgressLogic.categoryLabelOf("event"))
        assertEquals("维护", DevProgressLogic.categoryLabelOf("maintenance"))
        assertEquals("weird", DevProgressLogic.categoryLabelOf("weird"))
    }

    private fun assertNotEquals(unexpected: Any?, actual: Any?) {
        org.junit.Assert.assertNotEquals(unexpected, actual)
    }
}
