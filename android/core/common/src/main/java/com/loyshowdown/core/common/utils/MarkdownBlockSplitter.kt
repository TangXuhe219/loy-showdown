package com.loyshowdown.core.common.utils

/**
 * Markdown 块切分器（纯函数，无 UI/IO 依赖，对齐 Flutter services/markdown_block_splitter.dart）。
 *
 * 块级编辑器（对标 Obsidian 体验）的地基：把整篇 markdown 标记文本按「块」切分。
 * 块是所见即所得编辑的最小单位——光标所在块显示标记原文（编辑态），其余块显示渲染效果（渲染态）。
 *
 * 块类型（对齐 Flutter MarkdownBlockKind）：
 * - PARAGRAPH：段落（连续普通行聚合，空行分隔）
 * - HEADER：标题（`# `~`#### ` 单行）
 * - BULLET_LIST / ORDERED_LIST：列表（同类型连续行聚合）
 * - QUOTE：引用（连续 `> ` 行聚合）
 * - CODE：代码块（``` / ~~~ 围栏闭合区间）
 * - TABLE：表格（连续 `| ... |` 行聚合，含分隔行）
 * - DIVIDER：分隔线（`---`/`***`/`___` 整行）
 *
 * 设计约束（对齐 Flutter）：
 * - 空行是块间天然分隔，切分时跳过；
 * - 块文本保留原始标记（编辑态 TextField 直接绑定该文本）。
 */
object MarkdownBlockSplitter {

    enum class Kind { PARAGRAPH, HEADER, BULLET_LIST, ORDERED_LIST, QUOTE, CODE, TABLE, DIVIDER }

    data class Block(val kind: Kind, val text: String)

    /** 把整篇 markdown 文本切分为块列表。 */
    fun split(text: String): List<Block> {
        val lines = text.split("\n")
        val blocks = mutableListOf<Block>()
        var i = 0

        while (i < lines.size) {
            val line = lines[i]
            val trimmed = line.trim()

            // 代码块围栏：``` 或 ~~~ 开 → 到闭合围栏为一个块（含围栏行）
            if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
                val fence = if (trimmed.startsWith("```")) "```" else "~~~"
                val sb = mutableListOf(line)
                var j = i + 1
                while (j < lines.size) {
                    sb.add(lines[j])
                    if (lines[j].trim().startsWith(fence)) {
                        j++
                        break
                    }
                    j++
                }
                blocks.add(Block(Kind.CODE, sb.joinToString("\n")))
                i = j
                continue
            }

            // 空行：块分隔，跳过
            if (line.isEmpty()) {
                i++
                continue
            }

            // 表格：连续表格行聚合（含分隔行）
            if (isTableRow(trimmed)) {
                val sb = mutableListOf(line)
                var j = i + 1
                while (j < lines.size && isTableRow(lines[j].trim())) {
                    sb.add(lines[j])
                    j++
                }
                blocks.add(Block(Kind.TABLE, sb.joinToString("\n")))
                i = j
                continue
            }

            // 引用：连续 `> ` 行聚合
            if (trimmed.startsWith("> ")) {
                val sb = mutableListOf(line)
                var j = i + 1
                while (j < lines.size) {
                    val t = lines[j].trim()
                    if (!t.startsWith("> ")) break
                    sb.add(lines[j])
                    j++
                }
                blocks.add(Block(Kind.QUOTE, sb.joinToString("\n")))
                i = j
                continue
            }

            // 列表：同类型连续行聚合（bullet / ordered）
            val listKind = listKindOf(trimmed)
            if (listKind != null) {
                val sb = mutableListOf(line)
                var j = i + 1
                while (j < lines.size) {
                    val t = lines[j].trim()
                    if (t.isEmpty()) break
                    if (listKindOf(t) != listKind) break
                    sb.add(lines[j])
                    j++
                }
                blocks.add(Block(listKind, sb.joinToString("\n")))
                i = j
                continue
            }

            // 标题（`# `~`#### `，1-4 个 # + 空白）与分隔线：单行块
            if (HEADER_REGEX.containsMatchIn(trimmed)) {
                blocks.add(Block(Kind.HEADER, line))
                i++
                continue
            }
            if (isDivider(trimmed)) {
                blocks.add(Block(Kind.DIVIDER, line))
                i++
                continue
            }

            // 段落：连续普通行聚合（直到空行/特殊块起始）
            val sb = mutableListOf(line)
            var j = i + 1
            while (j < lines.size) {
                val t = lines[j].trim()
                if (t.isEmpty()) break
                if (t.startsWith("```") || t.startsWith("~~~")) break
                if (isTableRow(t)) break
                if (t.startsWith("> ")) break
                if (listKindOf(t) != null) break
                if (HEADER_REGEX.containsMatchIn(t)) break
                if (isDivider(t)) break
                sb.add(lines[j])
                j++
            }
            blocks.add(Block(Kind.PARAGRAPH, sb.joinToString("\n")))
            i = j
        }

        return blocks
    }

    /** 表格行判定：`| ... |`（首尾竖线 + 至少一个内容）。 */
    private fun isTableRow(trimmed: String): Boolean =
        trimmed.startsWith("|") && trimmed.endsWith("|")

    /** 列表类型判定：`- `/`* ` 无序；`1. ` 有序。 */
    private fun listKindOf(trimmed: String): Kind? {
        if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) return Kind.BULLET_LIST
        if (ORDERED_REGEX.containsMatchIn(trimmed)) return Kind.ORDERED_LIST
        return null
    }

    /** 分隔线判定：`---`/`***`/`___`（≥3 个相同字符且全是该字符）。 */
    private fun isDivider(trimmed: String): Boolean {
        if (trimmed.length < 3) return false
        val chars = trimmed.toCharArray().distinct()
        if (chars.size != 1) return false
        return chars[0] == '-' || chars[0] == '*' || chars[0] == '_'
    }

    private val HEADER_REGEX = Regex("^#{1,4} ")
    private val ORDERED_REGEX = Regex("^\\d+\\. ")
}
