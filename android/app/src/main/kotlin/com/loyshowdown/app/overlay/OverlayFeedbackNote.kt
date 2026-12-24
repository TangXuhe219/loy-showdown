package com.loyshowdown.app.overlay

/**
 * 悬浮窗「局末补充反馈」纯函数单点（2026-12-24 反馈引导批，对齐 Windows 参照实现）。
 *
 * 无 Android 依赖、纯 JVM 可测。语义单点 = 服务端 `normalize_feedback_tags`
 * （models/feedback.rs）与 Windows `overlayFeedbackNote.ts`；预设词表契约见
 * docs/contracts/assistant_feedback_tags_v1.md。词表是「标签数据」而非界面文案
 * ——跨端契约常量单源在本对象（界面按钮/标题文案仍走 strings_overlay.xml）。
 */
object OverlayFeedbackNote {

    /** 预设标签词表（与 admin_web FeedbackView、Windows FEEDBACK_PRESET_TAGS 同口径）。 */
    val PRESET_TAGS: List<String> = listOf("识别错了", "推荐不对", "数据不对", "其他")

    /** 单条反馈标签数上限（服务端 FEEDBACK_TAG_MAX_COUNT 同值）。 */
    const val TAG_MAX_COUNT = 8

    /** 单个标签长度上限（chars 计；客户端交互上限 12，此为服务端同款硬兜底）。 */
    const val TAG_MAX_CHARS = 24

    /** 描述文字上限（客户端上限；服务端消息正文上限 4000 更宽）。 */
    const val NOTE_MAX_CHARS = 1000

    /** 自定义标签交互上限：单条 ≤12 字、最多 3 个（UI 引导，服务端不区分预设/自定义）。 */
    const val CUSTOM_TAG_MAX_CHARS = 12
    const val CUSTOM_TAG_MAX_COUNT = 3

    /** 局末补充回退独立条目的 description 前缀（管理端 FeedbackView 直接可辨）。 */
    const val STANDALONE_PREFIX = "[局末补充]"

    /** 标签规范化形：trim + ASCII 小写（中文原样）——去重键。 */
    private fun normKey(tag: String): String = tag.trim().lowercase()

    /**
     * 标签规范化：逐条 trim → 丢空 → 按规范化形去重（保留首见原文）→
     * 单条截断到 [TAG_MAX_CHARS] → 总数截断到 [TAG_MAX_COUNT]。
     * 与服务端 `normalize_feedback_tags` 同语义（服务端 normalize 仍是最终防线）。
     */
    fun normalizeTags(raw: List<String>): List<String> {
        val out = ArrayList<String>(raw.size)
        val seen = HashSet<String>()
        for (item in raw) {
            val trimmed = item.trim()
            if (trimmed.isEmpty()) continue
            val truncated = trimmed.take(TAG_MAX_CHARS)
            val key = normKey(truncated)
            if (!seen.add(key)) continue
            out.add(truncated)
            if (out.size >= TAG_MAX_COUNT) break
        }
        return out
    }

    /**
     * 反馈会话消息正文：`标签: a / b` + 空行 + 描述（无标签则只有描述）。
     * 管理端线程气泡直接可读；结构化 `tags` 另走请求字段，正文仅供人读。
     */
    fun buildMessageContent(tags: List<String>, note: String): String =
        buildList {
            if (tags.isNotEmpty()) add("标签: " + tags.joinToString(" / "))
            if (note.isNotBlank()) add(note.trim())
        }.joinToString("\n\n")
}
