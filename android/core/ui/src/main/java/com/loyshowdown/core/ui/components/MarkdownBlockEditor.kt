package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.core.common.utils.MarkdownBlockSplitter

/**
 * 块级编辑器状态（工具栏与编辑器共享的活性状态）。
 *
 * 实际实现效果（2026-09-16 P1-13 选区插入改造）：
 * - 持有当前编辑块（activeIndex）的 [TextFieldValue]（含文本与选区），
 *   编辑器组合时把字段值/选区变化写回，工具栏操作经 [toggleWrap] /
 *   [toggleLinePrefix] / [insertLink] 程序化修改并触发编辑器回写全文；
 * - 语义对齐 Flutter RichTextEditingController（v1.4 语法）：加粗 `*`、斜体 `_`、
 *   删除线 `~~`、下划线 `++`、标题 `# `/`## `、无序列表 `- `、链接 `[文字](URL)`；
 * - 无选区时行内标记在光标处插入空标记对（光标居中）；有选区时已包裹则数据提取、
 *   否则包裹（Word 式 toggle，对齐 _toggleWrap）。
 *
 * 由 [rememberMarkdownBlockEditorState] 创建，[MarkdownBlockEditor] 消费。
 */
@Stable
class MarkdownBlockEditorState {

    /** 当前编辑块索引（-1 = 无）。 */
    var activeIndex: Int by mutableIntStateOf(-1)
        internal set

    /** 当前编辑块文本 + 选区。 */
    var fieldValue: TextFieldValue by mutableStateOf(TextFieldValue(""))
        internal set

    /** 程序化编辑版本号（工具栏操作后 +1，编辑器据此回写全文）。 */
    internal var editVersion: Long by mutableLongStateOf(0L)
        private set

    /**
     * 进入某块的编辑态（点击渲染块 / 初始激活时由编辑器调用）。
     * 光标落在文本末尾。
     */
    fun beginEdit(index: Int, text: String) {
        activeIndex = index
        fieldValue = TextFieldValue(text, TextRange(text.length))
    }

    /** 退出编辑态（编辑器销毁/全文重置时）。 */
    internal fun clear() {
        activeIndex = -1
        fieldValue = TextFieldValue("")
    }

    /** 用户键入（编辑器 onValueChange 直写，不经 [commitProgrammatic]——编辑器已同步回写全文）。 */
    internal fun updateByTyping(value: TextFieldValue) {
        fieldValue = value
    }

    /**
     * 行内标记包裹/数据提取（对齐 Flutter _toggleWrap）。
     *
     * - 无选区（光标折叠）：光标处插入 `marker+marker`，光标落在标记中间；
     * - 有选区：选中文本已带首尾标记 → 数据提取（保留选区）；否则 → 包裹。
     */
    fun toggleWrap(marker: String) {
        val v = fieldValue
        val text = v.text
        val sel = v.selection
        if (!sel.start.isValidIndex(text.length) || sel.collapsed) {
            val pos = if (sel.start.isValidIndex(text.length)) sel.start else text.length
            val newText = text.substring(0, pos) + marker + marker + text.substring(pos)
            commitProgrammatic(TextFieldValue(newText, TextRange(pos + marker.length)))
            return
        }
        val start = minOf(sel.start, sel.end)
        val end = maxOf(sel.start, sel.end)
        val selected = text.substring(start, end)
        if (selected.startsWith(marker) && selected.endsWith(marker) && selected.length >= marker.length * 2) {
            val inner = selected.substring(marker.length, selected.length - marker.length)
            commitProgrammatic(TextFieldValue(text.replaceRange(start, end, inner), TextRange(start, start + inner.length)))
        } else {
            val wrapped = marker + selected + marker
            commitProgrammatic(TextFieldValue(text.replaceRange(start, end, wrapped), TextRange(start, start + wrapped.length)))
        }
    }

    /**
     * 光标所在行的块前缀转换（对齐 Flutter toggleHeader / toggleBulletList）。
     *
     * @param marker 目标前缀（`# ` / `## ` / `- ` / `> `）；
     *   行首已是该前缀 → 还原为普通段落；否则剥离原块前缀后应用目标前缀。
     */
    fun toggleLinePrefix(marker: String) {
        val text = fieldValue.text
        val cursor = if (fieldValue.selection.start.isValidIndex(text.length)) fieldValue.selection.start else text.length
        val lineStart = if (cursor == 0) 0 else text.lastIndexOf('\n', cursor - 1) + 1
        val lineEnd = text.indexOf('\n', cursor).let { if (it == -1) text.length else it }
        val line = text.substring(lineStart, lineEnd)
        val stripped = stripBlockPrefix(line)
        val newLine = if (line.startsWith(marker)) stripped else marker + stripped
        val newText = text.replaceRange(lineStart, lineEnd, newLine)
        // 光标按前缀长度差平移，保持在原字符位置。
        val newCursor = (cursor + newLine.length - line.length).coerceIn(0, newText.length)
        commitProgrammatic(TextFieldValue(newText, TextRange(newCursor)))
    }

    /**
     * 插入链接 markdown `[display](url)`（对齐 Flutter insertLink）。
     *
     * 有选区时选中文本作为外显文字被整体替换；无选区时插入在光标处。
     *
     * @param display 外显文字（空串兜底「链接文字」）。
     * @param url 链接地址（首尾空白剔除）。
     */
    fun insertLink(display: String, url: String) {
        val v = fieldValue
        val text = v.text
        val sel = v.selection
        val hasSelection = sel.start.isValidIndex(text.length) && !sel.collapsed
        val text0 = display.trim().ifBlank { "链接文字" }
        val markdown = "[$text0](${url.trim()})"
        val newText: String
        val newCursor: Int
        if (hasSelection) {
            val start = minOf(sel.start, sel.end)
            val end = maxOf(sel.start, sel.end)
            newText = text.replaceRange(start, end, markdown)
            newCursor = start + markdown.length
        } else {
            val pos = if (sel.start.isValidIndex(text.length)) sel.start else text.length
            newText = text.substring(0, pos) + markdown + text.substring(pos)
            newCursor = pos + markdown.length
        }
        commitProgrammatic(TextFieldValue(newText, TextRange(newCursor)))
    }

    /**
     * 插入游戏资源引用标记（B4-5，对齐 Web MarkdownEditor.insertEmbed）。
     *
     * 产物 = `marker` 原样落光标处/替换选区（marker 由调用方按 Web 语法逐字拼装：
     * `【精灵:名|形态名|形态类型】` / `【技能:名】` / `【属性:英文枚举】` 等）；有选区时
     * 选中文本作外显文字 → `marker.slice(0, marker.length - 1) + ':' + selected + '】'`
     * （对齐 Web insertEmbed 的 `marker.slice(0,-1) + ':' + selected + '】'` 语义）。
     */
    fun insertEmbed(marker: String) {
        val v = fieldValue
        val text = v.text
        val sel = v.selection
        val hasSelection = sel.start.isValidIndex(text.length) && !sel.collapsed
        val selected = if (hasSelection) {
            text.substring(minOf(sel.start, sel.end), maxOf(sel.start, sel.end))
        } else {
            ""
        }
        val finalMarker = if (selected.isNotBlank() && marker.endsWith("】")) {
            marker.slice(0 until marker.length - 1) + ":" + selected + "】"
        } else {
            marker
        }
        val pos = if (sel.start.isValidIndex(text.length)) sel.start else text.length
        val newText = text.substring(0, pos) + finalMarker + text.substring(pos)
        commitProgrammatic(TextFieldValue(newText, TextRange(pos + finalMarker.length)))
    }

    /** 程序化修改后 bump 版本号（编辑器 LaunchedEffect(editVersion) 据此回写全文）。 */
    private fun commitProgrammatic(value: TextFieldValue) {
        fieldValue = value
        editVersion++
    }

    private fun Int.isValidIndex(length: Int): Boolean = this in 0..length

    /** 剥离行首块前缀（对齐 Flutter _stripBlockPrefix：四级标题/列表/引用，命中即剥一层）。 */
    private fun stripBlockPrefix(line: String): String {
        for (prefix in listOf("#### ", "### ", "## ", "# ", "- ", "• ", "> ")) {
            if (line.startsWith(prefix)) return line.substring(prefix.length)
        }
        return line
    }
}

/** 创建块级编辑器状态（组合级记忆）。 */
@Composable
fun rememberMarkdownBlockEditorState(): MarkdownBlockEditorState =
    remember { MarkdownBlockEditorState() }

/**
 * 块级 Markdown 编辑器（对标 Obsidian / Typora 式所见即所得体验）。
 *
 * 设计（对齐 Flutter MarkdownBlockEditor v2.2）：
 * - 整篇按「块」组织（段落/标题/列表/引用/代码/表格/分隔线），LazyColumn 承载；
 * - **光标所在块**显示编辑态（markdown 标记原文 TextField），**其余块显示渲染效果**
 *   ——所见即所得，无预览开关；
 * - 渲染块左侧有块类型标记（弱色小图标文本），标识块边界；
 * - 点击渲染块 → 该块切换为编辑态（自动聚焦）；
 * - 编辑块回车 → 重新切分全文（块尾自然拆出新块）；
 * - 切换块/提交 → 全文重切分并回写 [onFullTextChange]。
 *
 * 2026-09-16 P1-13：新增 [state] 参数（[MarkdownBlockEditorState]），
 * 暴露当前块文本/选区给外部工具栏，支持选区包裹/行前缀转换/链接插入
 * （此前仅块级末尾追加，无法实现选区插入）。
 *
 * 渲染态轻量实现：标题（# 前缀→加粗字号递减）、列表（→ • 符号）、引用（缩进+竖线）、
 * 代码（等宽+底色）、表格（| 拆分）、分隔线（横线）、段落（行内 *加粗* / _斜体_ 处理）。
 *
 * @param fullText 全文 markdown 原文（受控，外部持有）
 * @param onFullTextChange 全文变更回调（编辑/提交/工具栏操作时回写）
 * @param modifier 容器修饰
 * @param state 编辑器状态（工具栏共享；缺省自建）
 */
@Composable
fun MarkdownBlockEditor(
    fullText: String,
    onFullTextChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    state: MarkdownBlockEditorState = rememberMarkdownBlockEditorState(),
) {
    // 各块稳定 id（重建时 key 稳定，保证编辑块不重建、光标保持）
    var blockVersion by remember { mutableIntStateOf(0) }

    // 初次进入：用全文初始化块列表，激活首块
    val blocks = remember(fullText, blockVersion) {
        MarkdownBlockSplitter.split(fullText).ifEmpty {
            listOf(MarkdownBlockSplitter.Block(MarkdownBlockSplitter.Kind.PARAGRAPH, ""))
        }
    }

    // 初始/重置：无激活块时激活首块（进入编辑态便于直接输入）。
    LaunchedEffect(blocks, state) {
        if (state.activeIndex < 0) {
            state.beginEdit(0, blocks.firstOrNull()?.text ?: "")
        }
    }

    // 激活块或全文变化时同步草稿：仅当当前草稿与激活块原文不一致时重置
    // （工具栏程序化编辑后全文已含新文本 → 相等 → 跳过，避免光标/选区被重置）。
    LaunchedEffect(state.activeIndex, blocks) {
        val block = blocks.getOrNull(state.activeIndex) ?: return@LaunchedEffect
        if (state.fieldValue.text != block.text) {
            state.beginEdit(state.activeIndex, block.text)
        }
    }

    // 工具栏程序化编辑（toggleWrap / toggleLinePrefix / insertLink）→ 回写全文。
    LaunchedEffect(state.editVersion) {
        if (state.editVersion > 0L && state.activeIndex >= 0) {
            onFullTextChange(rebuildFullText(blocks, state.activeIndex, state.fieldValue.text))
        }
    }

    // 非惰性 Column：本编辑器嵌于文章编辑器的 verticalScroll 表单内（垂直约束无界，
    // LazyColumn 会直接崩溃），且编辑态块含 BasicTextField——惰性回收会丢焦点/输入态，
    // 文章块数量级小（几十块内），滚动职责由外层表单承担。
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
    ) {
        blocks.forEachIndexed { index, block ->
            if (index == state.activeIndex) {
                // ── 编辑态：标记原文 TextField（含选区） ──
                BlockEditorField(
                    value = state.fieldValue,
                    onValueChange = { newValue ->
                        state.updateByTyping(newValue)
                        // 实时回写全文（其余块不变，active 块用草稿）
                        onFullTextChange(rebuildFullText(blocks, index, newValue.text))
                    },
                    onCommit = {
                        // 提交：重切分全文
                        blockVersion++
                        onFullTextChange(rebuildFullText(blocks, index, state.fieldValue.text))
                    },
                    modifier = Modifier.padding(vertical = Tokens.Spacing.Chip),
                )
            } else {
                // ── 渲染态：单块渲染 + 点击进入编辑态 ──
                BlockRenderItem(
                    block = block,
                    onClick = { state.beginEdit(index, block.text) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { state.beginEdit(index, block.text) }
                        .padding(vertical = Tokens.Spacing.Chip),
                )
            }
        }
    }
}

/** 编辑块输入框（多行 TextField，绑定标记原文；TextFieldValue 持有选区供工具栏操作）。 */
@Composable
private fun BlockEditorField(
    value: TextFieldValue,
    onValueChange: (TextFieldValue) -> Unit,
    onCommit: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        textStyle = TextStyle(
            fontSize = Tokens.Text.TitleTabSize,
            lineHeight = 22.sp,
            color = MaterialTheme.colorScheme.onSurface,
        ),
        cursorBrush = SolidColor(LoyThemeColors.Primary),
        decorationBox = { innerTextField ->
            Box(
                modifier = modifier
                    .fillMaxWidth()
                    .background(
                        color = LoyThemeColors.PrimarySoft.copy(alpha = 0.35f),
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                    )
                    .border(
                        width = 1.dp,
                        color = LoyThemeColors.Primary.copy(alpha = 0.4f),
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                    )
                    .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Sm),
            ) {
                innerTextField()
            }
        },
        modifier = Modifier.fillMaxWidth(),
    )
}

/** 渲染态单块（轻量 Markdown 渲染）。 */
@Composable
private fun BlockRenderItem(
    block: MarkdownBlockSplitter.Block,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(modifier = modifier, verticalAlignment = Alignment.Top) {
        // 块类型标记（弱色小文本，标识块边界）
        Text(
            text = blockTypeLabel(block.kind),
            style = MaterialTheme.typography.labelSmall,
            color = LoyThemeColors.TextTertiary.copy(alpha = 0.5f),
            modifier = Modifier.padding(top = Tokens.Spacing.Sm, end = Tokens.Spacing.Sm),
        )
        Box(modifier = Modifier.weight(1f)) {
            RenderBlockContent(block = block)
        }
    }
}

/** 按块类型渲染内容。 */
@Composable
private fun RenderBlockContent(block: MarkdownBlockSplitter.Block) {
    when (block.kind) {
        MarkdownBlockSplitter.Kind.HEADER -> {
            val level = block.text.takeWhile { it == '#' }.length
            val size = when (level) {
                1 -> 22.sp
                2 -> 19.sp
                3 -> 17.sp
                else -> 15.sp
            }
            Text(
                text = block.text.drop(level + 1),
                style = MaterialTheme.typography.bodyLarge,
                fontSize = size,
                fontWeight = FontWeight.Bold,
            )
        }

        MarkdownBlockSplitter.Kind.BULLET_LIST -> {
            Column {
                block.text.lines().forEach { line ->
                    Text(
                        text = "•  ${line.trim().removePrefix("- ").removePrefix("* ")}",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
        }

        MarkdownBlockSplitter.Kind.ORDERED_LIST -> {
            Column {
                block.text.lines().forEachIndexed { idx, line ->
                    val content = line.trim().replace(Regex("^\\d+\\. "), "")
                    Text(
                        text = "${idx + 1}.  $content",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
        }

        MarkdownBlockSplitter.Kind.QUOTE -> {
            Column {
                block.text.lines().forEach { line ->
                    Row {
                        Box(
                            modifier = Modifier
                                .width(3.dp)
                                .height(18.dp)
                                .background(LoyThemeColors.Primary),
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Sm))
                        Text(
                            text = line.trim().removePrefix("> "),
                            style = MaterialTheme.typography.bodyMedium,
                            color = LoyThemeColors.TextSecondary,
                        )
                    }
                }
            }
        }

        MarkdownBlockSplitter.Kind.CODE -> {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(
                        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                    )
                    .padding(Tokens.Spacing.Md),
            ) {
                Text(
                    text = block.text.lines()
                        .filterIndexed { idx, _ -> idx != 0 && idx != block.text.lines().size - 1 }
                        .joinToString("\n"),
                    style = MaterialTheme.typography.bodySmall,
                    fontFamily = FontFamily.Monospace,
                )
            }
        }

        MarkdownBlockSplitter.Kind.TABLE -> {
            Column {
                block.text.lines().forEachIndexed { idx, line ->
                    val cells = line.trim().trim('|').split("|").map { it.trim() }
                    // 分隔行（---）跳过
                    if (cells.all { it.matches(Regex("^-+$")) }) return@forEachIndexed
                    val isHeader = idx == 0
                    Text(
                        text = cells.joinToString("  │  "),
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = if (isHeader) FontWeight.Bold else FontWeight.Normal,
                        color = if (isHeader) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
                    )
                }
            }
        }

        MarkdownBlockSplitter.Kind.DIVIDER -> {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Xs)
                    .height(1.dp)
                    .background(LoyThemeColors.Divider),
            )
        }

        MarkdownBlockSplitter.Kind.PARAGRAPH -> {
            // 行内标记轻量渲染（对齐 Flutter v1.4 语法：*加粗* / _斜体_，其余原样）。
            Text(
                text = renderInlineMarkdown(block.text),
                style = MaterialTheme.typography.bodyMedium,
                lineHeight = 22.sp,
            )
        }
    }
}

/**
 * 段落行内 Markdown 轻量渲染：`*加粗*` → Bold、`_斜体_` → Italic。
 *
 * 渲染预览用轻实现（完整渲染在文章详情侧），未覆盖标记（++/~~/链接）按原文显示。
 */
private fun renderInlineMarkdown(text: String): AnnotatedString = buildAnnotatedString {
    val boldRegex = Regex("\\*(.+?)\\*")
    val italicRegex = Regex("_(.+?)_")
    var i = 0
    while (i < text.length) {
        val bold = boldRegex.find(text, i)
        val italic = italicRegex.find(text, i)
        val next = listOfNotNull(bold, italic).minByOrNull { it.range.first }
        if (next == null) {
            append(text.substring(i))
            break
        }
        append(text.substring(i, next.range.first))
        val inner = next.groupValues[1]
        if (next === bold) withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(inner) }
        else withStyle(SpanStyle(fontStyle = androidx.compose.ui.text.font.FontStyle.Italic)) { append(inner) }
        i = next.range.last + 1
    }
}

/** 块类型显示标签。 */
private fun blockTypeLabel(kind: MarkdownBlockSplitter.Kind): String = when (kind) {
    MarkdownBlockSplitter.Kind.HEADER -> "H"
    MarkdownBlockSplitter.Kind.BULLET_LIST -> "•"
    MarkdownBlockSplitter.Kind.ORDERED_LIST -> "1."
    MarkdownBlockSplitter.Kind.QUOTE -> "❝"
    MarkdownBlockSplitter.Kind.CODE -> "</>"
    MarkdownBlockSplitter.Kind.TABLE -> "▦"
    MarkdownBlockSplitter.Kind.DIVIDER -> "—"
    MarkdownBlockSplitter.Kind.PARAGRAPH -> "¶"
}

/** 重建全文（active 块用草稿替换，其余保持）。 */
private fun rebuildFullText(
    blocks: List<MarkdownBlockSplitter.Block>,
    activeIndex: Int,
    draft: String,
): String {
    return blocks.mapIndexed { index, block ->
        if (index == activeIndex) draft else block.text
    }.joinToString("\n\n")
}
