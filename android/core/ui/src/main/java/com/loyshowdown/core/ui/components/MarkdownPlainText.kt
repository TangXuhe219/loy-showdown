package com.loyshowdown.core.ui.components

/**
 * Markdown 标记 → 纯文本（列表卡/摘要卡展示用，单一实现）。
 *
 * 背景（2026-11-03 B4-8 像素级对齐批）：文章列表卡直接展示 `summary` 原文时，
 * `**加粗**`、`## 标题`、`【精灵:xx】` 等标记会原样露出（实机首页文章卡出现
 * 「…**评…」字样）。Web 侧这些位置走 deltaToHtml 渲染，故观感不同。
 *
 * 规则（与 Web `mdToDelta` 支持的语法集对称，只做「去标记」不换行样式）：
 * - `【类型:payload(:外显)?】` → 外显文本（有则用），否则 payload 名
 * - 行首块前缀 `# ` / `## ` … / `- ` / `* ` / `> ` / `1. `
 * - 行内 `**` / `*` / `~~` / `` ` ``
 * - 链接 `[文字](url)` → 文字
 * - 连续空白折叠为单空格，首尾裁剪
 */
object MarkdownPlainText {

    /** game 引用标记（与 MarkdownDelta 的 embed 正则同构）。 */
    private val EMBED_REGEX = Regex("【(精灵|技能|属性|血脉|魔法|特性):([^】:]+)(?::([^】:]+))?】")
    private val LINK_REGEX = Regex("\\[([^\\]]+)]\\([^)]*\\)")
    private val BLOCK_PREFIX_REGEX = Regex("(?m)^\\s{0,3}(#{1,6}\\s+|[-*+]\\s+|>\\s+|\\d+\\.\\s+)")

    fun strip(markdown: String): String {
        if (markdown.isBlank()) return ""
        var text = markdown
        // 1) game 引用标记 → 外显或 payload
        text = EMBED_REGEX.replace(text) { m ->
            m.groupValues[3].ifEmpty { m.groupValues[2] }
        }
        // 2) 行首块前缀
        text = BLOCK_PREFIX_REGEX.replace(text, "")
        // 3) 链接 → 文字
        text = LINK_REGEX.replace(text, "$1")
        // 4) 行内强调/代码标记
        text = text
            .replace("**", "")
            .replace("~~", "")
            .replace("`", "")
            // 单个 * 仅在成对出现时移除，避免误伤乘号等正文符号
            .replace(Regex("(?<!\\*)\\*(?!\\*)"), "")
        // 5) 折叠空白
        return text.replace(Regex("\\s+"), " ").trim()
    }
}
