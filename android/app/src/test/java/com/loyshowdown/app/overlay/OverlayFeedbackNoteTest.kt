package com.loyshowdown.app.overlay

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 悬浮窗「局末补充反馈」纯函数单测（2026-12-24 反馈引导批）。
 *
 * 语义钉点 = 服务端 `normalize_feedback_tags`（该侧 Rust 单测同断言）与
 * Windows `tests/overlayFeedbackNote.test.ts`——三端同语义，改任一侧必须同步。
 */
class OverlayFeedbackNoteTest {

    @Test
    fun presetVocabularyIsContractWordList() {
        assertEquals(
            listOf("识别错了", "推荐不对", "数据不对", "其他"),
            OverlayFeedbackNote.PRESET_TAGS,
        )
    }

    @Test
    fun normalizeTagsTrimsDropsEmptiesAndDedupes() {
        assertEquals(
            listOf("识别错了", "推荐不对"),
            OverlayFeedbackNote.normalizeTags(listOf("  识别错了  ", "   ", "识别错了", "推荐不对")),
        )
        // ASCII 大小写视为同一规范化形（保留首见）。
        assertEquals(listOf("Bug"), OverlayFeedbackNote.normalizeTags(listOf("Bug", "bug")))
        assertEquals(emptyList<String>(), OverlayFeedbackNote.normalizeTags(emptyList()))
    }

    @Test
    fun normalizeTagsCapsPerTagLengthAndTotalCount() {
        val long = "长".repeat(OverlayFeedbackNote.TAG_MAX_CHARS + 5)
        val out = OverlayFeedbackNote.normalizeTags(listOf(long))
        assertEquals(OverlayFeedbackNote.TAG_MAX_CHARS, out[0].length)

        val many = (0 until OverlayFeedbackNote.TAG_MAX_COUNT + 4).map { "标签$it" }
        assertEquals(OverlayFeedbackNote.TAG_MAX_COUNT, OverlayFeedbackNote.normalizeTags(many).size)
    }

    @Test
    fun buildMessageContentTagLineBlankLineNote() {
        assertEquals(
            "标签: 识别错了 / 数据不对\n\n敌方技能显示不对",
            OverlayFeedbackNote.buildMessageContent(listOf("识别错了", "数据不对"), "敌方技能显示不对"),
        )
        assertEquals("只有描述", OverlayFeedbackNote.buildMessageContent(emptyList(), "只有描述"))
        assertEquals("标签: 识别错了", OverlayFeedbackNote.buildMessageContent(listOf("识别错了"), "  "))
        assertEquals("", OverlayFeedbackNote.buildMessageContent(emptyList(), "  "))
    }
}
