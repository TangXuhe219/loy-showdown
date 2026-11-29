package com.loyshowdown.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.BrokenImage
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.SubcomposeAsyncImage
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.loyshowdown.core.data.constants.SkillAssetMap
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 文章正文内容渲染器（对齐 Flutter lib/widgets/article_content_renderer.dart）。
 *
 * 将服务端 content_json（Quill Delta 风格）渲染为 Compose 文本树，支持格式：
 * - 段落（普通文本）；标题（header 1-4 级）
 * - 加粗（bold）/ 斜体（italic）/ 删除线（strike）/ 行内代码（code）/ 下划线（underline）
 * - 有序/无序列表（list: ordered/bullet，有序序号连续递增）
 * - 引用块（blockquote）/ 代码块（code-block，等宽字体 + 浅底卡片）
 * - 分隔线（divider）/ 表格（table，`|` 管道符分隔，分隔行推断表头）
 * - 超链接（link，点击回调 [onLinkClick]，默认打开系统浏览器 http/https 外链）
 * - 图片（insert 为 {"image": url}，Coil 加载，失败灰底占位）
 * - 游戏资源引用（insert 为 {"game": {...}}，B58 渲染升级）：行内「图标 + 名称」
 *   （pet=小头像 / skill=技能图标 / type=属性图标；bloodline/magic/trait 仅名称降级），
 *   名称主色下划线；[onGameEmbedClick] 非空且 kind 为 pet/skill 时整体可点击跳详情
 *   （对齐 Web `articleGameEmbed.ts` 水合形态；预览态调用方不传回调即非交互，
 *   对齐 Web `interactive=false`）
 *
 * 实际实现效果（2026-08-21；2026-11-21 B58 升级 game embed）：
 * - 纯渲染组件，无 Provider / 状态依赖，互动（链接/资源引用点击）由调用方经
 *   [onLinkClick] / [onGameEmbedClick] 接线；
 * - [contentJson] 兼容三种形态：null/空白 → 空占位；非 JSON 纯文本 → 按普通文本渲染；
 *   JSON 且兼容 `{"ops": [...]}` 与 `[...]` 两种结构（对齐 Flutter jsonToDelta 容错）；
 * - 未识别的块级/内联格式一律降级为普通段落/纯文本（容错设计）。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）、L1-009（无 build() 耗时操作——解析在 remember 内）
 */
@Composable
fun ArticleContentRenderer(
    contentJson: String?,
    onLinkClick: ((String) -> Unit)? = null,
    modifier: Modifier = Modifier,
    onGameEmbedClick: ((GameEmbedData) -> Unit)? = null,
) {
    val context = androidx.compose.ui.platform.LocalContext.current
    // 链接点击回调：调用方未提供时默认用系统浏览器打开外链（对齐 Flutter url_launcher）。
    val linkHandler = onLinkClick ?: { url -> openUrlInBrowser(context, url) }

    // 解析（remember：仅当输入变化时解析一次，避免重组重复解析）。
    val blocks = rememberBlocks(contentJson)
    val isPlainText = contentJson != null && blocks == null

    Column(modifier = modifier.fillMaxWidth()) {
        when {
            contentJson == null || contentJson.isBlank() -> EmptyArticlePlaceholder()
            isPlainText -> Text(
                // 标记文本（**粗体** / *斜体* / ~~删除线~~）→ Span 渲染（2026-09-16
                // 对齐 Flutter team_edit_page 描述 v1 富文本标记的最小等价形态）；
                // 无标记时退化为纯文本，行为不变。
                text = remember(contentJson) { parseMarkedPlainText(contentJson.trim()) },
                style = MaterialTheme.typography.bodyMedium.copy(
                    lineHeight = (Tokens.Text.BodySize.value * 1.6f).sp,
                    color = LoyThemeColors.TextPrimary,
                ),
            )
            blocks.isNullOrEmpty() -> EmptyArticlePlaceholder()
            else -> {
                var orderedIndex = 0
                blocks.forEachIndexed { i, block ->
                    if (block.blockAttrs?.get("list") == "ordered") {
                        orderedIndex++
                    } else {
                        orderedIndex = 0
                    }
                    ArticleBlockView(
                        block = block,
                        orderedIndex = orderedIndex,
                        onLinkClick = linkHandler,
                        onGameEmbedClick = onGameEmbedClick,
                    )
                    if (i < blocks.size - 1) {
                        Spacer(Modifier.height(Tokens.Spacing.Sm))
                    }
                }
            }
        }
    }
}

/** 打开 http/https 外链（对齐 Flutter _LinkText：仅支持 http/https，其他协议忽略）。 */
private fun openUrlInBrowser(context: android.content.Context, rawUrl: String) {
    val uri = android.net.Uri.parse(rawUrl)
    val scheme = uri.scheme
    if (scheme != "http" && scheme != "https") return
    runCatching {
        context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, uri))
    }
}

// ─────────────────────────────────────────────────────────
// 纯文本标记解析（**粗体** / *斜体* / ~~删除线~~）
// ─────────────────────────────────────────────────────────

/**
 * 标记文本正则：`**粗体**` / `*斜体*` / `~~删除线~~`（非贪婪、不嵌套；
 * ** 分支排在 * 之前保证优先配对；未配对定界符按字面渲染）。
 *
 * 2026-09-16：对齐 Flutter team_edit_page 描述 v1 富文本标记（`**`/`*`/`~~`）
 * 的最小等价渲染形态；资源引用标记（精灵/技能嵌入）暂不支持，按字面显示。
 */
private val MARKED_TEXT_REGEX = Regex("""\*\*(.+?)\*\*|\*(.+?)\*|~~(.+?)~~""")

/** 纯文本标记 → AnnotatedString（粗体/斜体/删除线 Span；无标记时等价纯文本）。 */
internal fun parseMarkedPlainText(text: String): AnnotatedString = buildAnnotatedString {
    var index = 0
    for (match in MARKED_TEXT_REGEX.findAll(text)) {
        // 定界符前的普通文本。
        if (match.range.first > index) append(text.substring(index, match.range.first))
        val (group, style) = when {
            match.groups[1] != null -> match.groups[1]!! to SpanStyle(fontWeight = FontWeight.Bold)
            match.groups[2] != null -> match.groups[2]!! to SpanStyle(fontStyle = FontStyle.Italic)
            else -> match.groups[3]!! to SpanStyle(textDecoration = TextDecoration.LineThrough)
        }
        withStyle(style) { append(group.value) }
        index = match.range.last + 1
    }
    if (index < text.length) append(text.substring(index))
}

// ─────────────────────────────────────────────────────────
// 解析层（Quill Delta JSON → 块列表）
// ─────────────────────────────────────────────────────────

/**
 * 解析 contentJson 为块列表；纯文本 / 空 / 解析失败返回 null 或空列表。
 *
 * 兼容 `{"ops": [...]}`（标准）与 `[...]`（历史异常格式）两种 JSON 结构；
 * 无法按 JSON 解析时视为纯文本（返回 null，由调用方按普通文本渲染，
 * 对齐 Flutter contentJson is String 分支）。
 */
@Composable
private fun rememberBlocks(contentJson: String?): List<ArticleBlock>? =
    androidx.compose.runtime.remember(contentJson) {
        if (contentJson == null || contentJson.isBlank()) return@remember null
        val json = try {
            JsonParser.parseString(contentJson)
        } catch (_: Exception) {
            // 非 JSON → 纯文本兜底。
            return@remember null
        }
        val ops: JsonArray = when {
            // JSON 字符串字面量（如 `"hello"`）→ 按纯文本渲染（对齐 Flutter contentJson is String）。
            json.isJsonPrimitive && json.asJsonPrimitive.isString -> return@remember null
            json.isJsonObject && json.asJsonObject.has("ops") ->
                json.asJsonObject.getAsJsonArrayOrNull("ops") ?: return@remember emptyList()
            json.isJsonArray -> json.asJsonArray
            else -> return@remember emptyList()
        }
        parseBlocks(ops)
    }

/** 单个内容块（一行/一段/表格/图片）。 */
private class ArticleBlock(
    val spans: List<ArticleSpan>,
    val blockAttrs: Map<String, Any?>?,
    val imageUrl: String? = null,
    val tableRows: List<ArticleTableRow>? = null,
)

/** 表格行（type: header/row，由分隔行推断表头）。 */
private class ArticleTableRow(
    val type: String,
    val cells: List<List<ArticleSpan>>,
)

/** 带内联格式的文本片段。 */
private class ArticleSpan(
    val text: String,
    val bold: Boolean = false,
    val italic: Boolean = false,
    val strike: Boolean = false,
    val code: Boolean = false,
    val underline: Boolean = false,
    val link: String? = null,
    /** 游戏资源引用（B58 结构化升级）：非 null 时按行内「图标 + 名称」渲染。 */
    val gameEmbed: GameEmbedData? = null,
) {
    companion object {
        /** 由解析结果 [InlineFormat] 展开构造（内联格式 + 忽略块级属性）。 */
        fun fromFormat(text: String, format: InlineFormat): ArticleSpan = ArticleSpan(
            text = text,
            bold = format.bold,
            italic = format.italic,
            strike = format.strike,
            code = format.code,
            underline = format.underline,
            link = format.link,
        )
    }
}

/**
 * game 引用展示文本（displayName 优先，否则 name；任一非空才有效）——internal 供
 * [DeltaPlainText] 复用（L2-011）。B58 前的 B4-5 契约，结构化解析已上收
 * [GameEmbedData.fromDelta]，本函数保留为纯文本消费方的薄封装。
 *
 * @return 外显文本；全空返回 null 由调用方跳过。
 */
internal fun parseGameEmbedDisplay(game: com.google.gson.JsonObject): String? =
    GameEmbedData.fromDelta(game)?.displayText

/** 将 ops 列表解析为块列表（对齐 Flutter _parseBlocks 行分组逻辑）。 */
private fun parseBlocks(ops: JsonArray): List<ArticleBlock> {
    val blocks = mutableListOf<ArticleBlock>()
    // 当前正在累积的文本片段（含内联格式）。
    val currentSpans = mutableListOf<ArticleSpan>()
    // 当前行的块级属性（header/list/blockquote/code-block/table/divider）。
    var currentBlockAttrs: Map<String, Any?>? = null
    // 待聚合的连续表格行（遇到非表格行时 flush 为一个表格块）。
    var pendingTableRows: MutableList<ArticleTableRow>? = null

    fun flushTableBlock() {
        val rows = pendingTableRows ?: return
        if (rows.isEmpty()) return
        val hasSeparator = rows.any { it.type == "separator" }
        // 剔除分隔行；有分隔行时首行（数据行）提升为表头（对齐 Flutter）。
        val tableRows = mutableListOf<ArticleTableRow>()
        rows.forEachIndexed { i, r ->
            if (r.type == "separator") return@forEachIndexed
            // 表格单元格行内 Markdown 还原（Web/Android 编辑器都按「整行原文」落库，
            // 行内格式只能在渲染端解析；避免 `**保留**` 以字面星号显示）。
            val cells = r.cells.map { expandMarkedSpans(it) }
            tableRows.add(
                if (i == 0 && hasSeparator) ArticleTableRow(type = "header", cells = cells)
                else ArticleTableRow(type = r.type, cells = cells)
            )
        }
        if (tableRows.isNotEmpty()) {
            blocks.add(ArticleBlock(spans = emptyList(), blockAttrs = mapOf("table" to true), tableRows = tableRows))
        }
        pendingTableRows = null
    }

    fun flushBlock() {
        // 表格行：聚合到 pendingTableRows，不单独成块。
        if (currentBlockAttrs?.get("table") != null) {
            val cells = splitTableRowSpans(currentSpans)
            if (cells.isNotEmpty()) {
                pendingTableRows = pendingTableRows ?: mutableListOf()
                pendingTableRows!!.add(
                    ArticleTableRow(type = currentBlockAttrs!!["table"] as String, cells = cells)
                )
            }
            currentSpans.clear()
            currentBlockAttrs = null
            return
        }
        if (currentSpans.isEmpty() && currentBlockAttrs == null) {
            currentBlockAttrs = null
            return
        }
        flushTableBlock()
        blocks.add(ArticleBlock(spans = currentSpans.toList(), blockAttrs = currentBlockAttrs))
        currentSpans.clear()
        currentBlockAttrs = null
    }

    for (op in ops) {
        if (!op.isJsonObject) continue
        val obj = op.asJsonObject
        val insert = obj.get("insert") ?: continue
        val format = obj.getAsJsonObjectOrNull("attributes")?.let { parseInlineFormat(it) } ?: InlineFormat()

        // insert 为对象（embed）。
        if (insert.isJsonObject) {
            val embedObj = insert.asJsonObject
            val image = embedObj.get("image")
            if (image != null && image.isJsonPrimitive && image.asJsonPrimitive.isString) {
                // 图片 → 先 flush 当前行，作为独立块。
                flushBlock()
                blocks.add(ArticleBlock(spans = emptyList(), blockAttrs = null, imageUrl = image.asString))
            }
            // 游戏资源引用（B58 渲染升级）→ 结构化 span（行内「图标 + 名称」），
            // 与 Web article-game-embed-card 同义；未知 kind 降级保留外显。
            val game = embedObj.get("game")
            if (game != null && game.isJsonObject) {
                val embed = GameEmbedData.fromDelta(game.asJsonObject)
                if (embed != null) {
                    currentSpans.add(ArticleSpan(text = embed.displayText, gameEmbed = embed))
                }
            }
            // 其余 embed → 跳过（未知格式降级）。
            continue
        }
        if (!insert.isJsonPrimitive || !insert.asJsonPrimitive.isString) continue

        // 按 \n 拆分：每个 \n 标记一行结束（对齐 Flutter）。
        val parts = insert.asString.split("\n")
        for (i in parts.indices) {
            val part = parts[i]
            if (part.isNotEmpty()) {
                currentSpans.add(ArticleSpan.fromFormat(part, format))
            }
            if (i < parts.size - 1) {
                currentBlockAttrs = format.blockAttrs
                flushBlock()
            }
        }
    }

    flushBlock()
    flushTableBlock()
    return blocks
}

/**
 * 解析 op 的 attributes（内联格式 + 块级属性，未识别 key 一律忽略 → 降级）。
 *
 * 内联：bold/italic/strike/code/underline/link；块级：header/list/blockquote/
 * code-block/table/divider（由 `\n` 位置的 attributes 承载，对齐 Flutter）。
 */
private fun parseInlineFormat(attrs: JsonObject): InlineFormat = InlineFormat(
    bold = attrs.getBooleanOr("bold", false),
    italic = attrs.getBooleanOr("italic", false),
    strike = attrs.getBooleanOr("strike", false),
    code = attrs.getBooleanOr("code", false),
    underline = attrs.getBooleanOr("underline", false),
    link = attrs.getStringOrNull("link"),
    blockAttrs = mapOf(
        "header" to (attrs.get("header")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt),
        "list" to attrs.getStringOrNull("list"),
        "blockquote" to (attrs.get("blockquote")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean),
        "code-block" to (attrs.get("code-block")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean),
        "table" to attrs.getStringOrNull("table"),
        "divider" to (attrs.get("divider")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }?.asBoolean),
    ).filterValues { it != null },
)

/** 行内格式 + 块级属性（合并解析结果）。 */
private data class InlineFormat(
    val bold: Boolean = false,
    val italic: Boolean = false,
    val strike: Boolean = false,
    val code: Boolean = false,
    val underline: Boolean = false,
    val link: String? = null,
    val blockAttrs: Map<String, Any?> = emptyMap(),
)

/** 把表格行的行内 spans 按 `|` 管道符切分为单元格 spans 组（对齐 Flutter _splitTableRowSpans）。 */
private fun splitTableRowSpans(spans: List<ArticleSpan>): List<List<ArticleSpan>> {
    val cells = mutableListOf<List<ArticleSpan>>()
    var cur = mutableListOf<ArticleSpan>()
    var hasContent = false

    fun closeCell() {
        if (hasContent) cells.add(trimCellSpans(cur))
        cur = mutableListOf()
        hasContent = false
    }

    for (s in spans) {
        val parts = s.text.split("|")
        for (p in parts.indices) {
            val part = parts[p]
            if (part.isNotEmpty()) {
                cur.add(ArticleSpan(text = part, bold = s.bold, italic = s.italic, strike = s.strike,
                    code = s.code, underline = s.underline, link = s.link, gameEmbed = s.gameEmbed))
                hasContent = true
            }
            if (p < parts.size - 1) {
                // 遇到 |：结算当前单元格（空分片不产生单元格，即行首尾语法边界）。
                closeCell()
            }
        }
    }
    closeCell()
    return cells
}

/** 去掉单元格首尾空格（对齐 Flutter _trimCellSpans）。 */
private fun trimCellSpans(spans: List<ArticleSpan>): List<ArticleSpan> {
    val result = spans.toMutableList()
    if (result.isNotEmpty() && result.first().text.isNotEmpty()) {
        val first = result.first()
        result[0] = ArticleSpan(text = first.text.trimStart(), bold = first.bold, italic = first.italic,
            strike = first.strike, code = first.code, underline = first.underline, link = first.link,
            gameEmbed = first.gameEmbed)
    }
    if (result.isNotEmpty() && result.last().text.isNotEmpty()) {
        val last = result[result.size - 1]
        result[result.size - 1] = ArticleSpan(text = last.text.trimEnd(), bold = last.bold, italic = last.italic,
            strike = last.strike, code = last.code, underline = last.underline, link = last.link,
            gameEmbed = last.gameEmbed)
    }
    return result.filter { it.text.isNotEmpty() }
}

/**
 * 表格单元格 span 的 Markdown 行内格式还原。
 *
 * 表格行在 Web / Android 编辑器里都按「整行原文 + table 属性」存储，行内格式
 * （`**粗体**` / `*斜体*` / `` `代码` `` / `~~删除线~~` / `++下划线++` / `[文本](url)`）
 * 需要在渲染端补解析；已带格式的 span（Android 旧数据可能已拆好）原样保留，避免二次解析。
 * 与 Web `inlineMarkdown.ts` 的支持子集保持一致（资源引用标记【...】暂按字面保留）。
 */
private val TABLE_MARKED_TEXT_REGEX = Regex(
    """\*\*(.+?)\*\*|\*(.+?)\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\)|~~(.+?)~~|\+\+(.+?)\+\+"""
)

private fun expandMarkedSpans(spans: List<ArticleSpan>): List<ArticleSpan> {
    val out = mutableListOf<ArticleSpan>()
    for (span in spans) {
        val alreadyFormatted = span.bold || span.italic || span.strike || span.code ||
            span.underline || span.link != null || span.gameEmbed != null
        if (alreadyFormatted) {
            out.add(span)
        } else {
            out.addAll(parseMarkedCellText(span.text))
        }
    }
    return out
}

private fun parseMarkedCellText(text: String): List<ArticleSpan> {
    val out = mutableListOf<ArticleSpan>()
    var index = 0
    for (m in TABLE_MARKED_TEXT_REGEX.findAll(text)) {
        if (m.range.first > index) out.add(ArticleSpan(text.substring(index, m.range.first)))
        val groups = m.groups
        val span = when {
            groups[1] != null -> ArticleSpan(groups[1]!!.value, bold = true)
            groups[2] != null -> ArticleSpan(groups[2]!!.value, italic = true)
            groups[3] != null -> ArticleSpan(groups[3]!!.value, code = true)
            groups[4] != null -> ArticleSpan(groups[4]!!.value, link = groups[5]?.value)
            groups[6] != null -> ArticleSpan(groups[6]!!.value, strike = true)
            groups[7] != null -> ArticleSpan(groups[7]!!.value, underline = true)
            else -> ArticleSpan(m.value)
        }
        out.add(span)
        index = m.range.last + 1
    }
    if (index < text.length) out.add(ArticleSpan(text.substring(index)))
    return out
}

// ─────────────────────────────────────────────────────────
// 渲染层
// ─────────────────────────────────────────────────────────

/** 渲染单个内容块（对齐 Flutter _buildBlock 分支顺序）。 */
@Composable
private fun ArticleBlockView(
    block: ArticleBlock,
    orderedIndex: Int,
    onLinkClick: (String) -> Unit,
    onGameEmbedClick: ((GameEmbedData) -> Unit)?,
) {
    // 图片块。
    if (block.imageUrl != null) {
        ArticleImage(url = block.imageUrl)
        return
    }

    val attrs = block.blockAttrs
    val text = block.spans.joinToString("") { it.text }

    // 表格块。
    if (attrs?.get("table") == true) {
        ArticleTable(rows = block.tableRows.orEmpty(), onLinkClick = onLinkClick, onGameEmbedClick = onGameEmbedClick)
        return
    }
    // 分隔线。
    if (attrs?.get("divider") == true) {
        Box(modifier = Modifier.padding(vertical = Tokens.Spacing.Sm)) {
            HorizontalDivider(thickness = 1.dp, color = LoyThemeColors.Divider)
        }
        return
    }
    // 空行（仅含 \n 的行）→ 段落间距。
    if (text.isEmpty() && attrs == null) {
        Spacer(Modifier.height(Tokens.Spacing.Xs))
        return
    }
    // 标题（header: 1-4）。
    if (attrs?.get("header") is Int) {
        ArticleHeading(level = attrs["header"] as Int, spans = block.spans, onLinkClick = onLinkClick, onGameEmbedClick = onGameEmbedClick)
        return
    }
    // 引用块。
    if (attrs?.get("blockquote") == true) {
        ArticleQuote(spans = block.spans, onLinkClick = onLinkClick, onGameEmbedClick = onGameEmbedClick)
        return
    }
    // 列表项。
    if (attrs?.get("list") is String) {
        ArticleListItem(
            spans = block.spans,
            listType = attrs["list"] as String,
            orderedIndex = orderedIndex,
            onLinkClick = onLinkClick,
            onGameEmbedClick = onGameEmbedClick,
        )
        return
    }
    // 代码块。
    if (attrs?.get("code-block") == true) {
        ArticleCodeBlock(text = text)
        return
    }
    // 默认：普通段落（未知格式在此降级）。
    ArticleParagraph(spans = block.spans, onLinkClick = onLinkClick, onGameEmbedClick = onGameEmbedClick)
}

/** 普通段落。 */
@Composable
private fun ArticleParagraph(
    spans: List<ArticleSpan>,
    onLinkClick: (String) -> Unit,
    onGameEmbedClick: ((GameEmbedData) -> Unit)?,
) {
    RichTextContent(
        spans = spans,
        style = MaterialTheme.typography.bodyMedium.copy(
            lineHeight = (Tokens.Text.BodySize.value * 1.6f).sp,
            color = LoyThemeColors.TextPrimary,
        ),
        onLinkClick = onLinkClick,
        onGameEmbedClick = onGameEmbedClick,
    )
}

/** 标题（1-4 级，对齐 Flutter _buildHeading：1=titleLarge/2=titleMedium/3=titleSmall/4=bodyLarge）。 */
@Composable
private fun ArticleHeading(
    level: Int,
    spans: List<ArticleSpan>,
    onLinkClick: (String) -> Unit,
    onGameEmbedClick: ((GameEmbedData) -> Unit)?,
) {
    val style = when (level) {
        1 -> MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold)
        2 -> MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold)
        3 -> MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.W600)
        else -> MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.W600)
    }
    Column(modifier = Modifier.padding(top = Tokens.Spacing.Sm, bottom = Tokens.Spacing.Xs)) {
        RichTextContent(
            spans = spans,
            style = style.copy(
                lineHeight = (style.fontSize?.value?.times(1.4f) ?: 20f).sp,
                color = LoyThemeColors.TextPrimary,
            ),
            onLinkClick = onLinkClick,
            onGameEmbedClick = onGameEmbedClick,
        )
    }
}

/** 引用块：左侧主色竖线 + 缩进 + 斜体（对齐 Flutter _buildQuote）。 */
@Composable
private fun ArticleQuote(
    spans: List<ArticleSpan>,
    onLinkClick: (String) -> Unit,
    onGameEmbedClick: ((GameEmbedData) -> Unit)?,
) {
    Row(
        modifier = Modifier
            .padding(start = Tokens.Spacing.Md)
            .height(IntrinsicSize.Min),
    ) {
        // 左侧 3dp 主色竖线（撑满内容高度）。
        Box(
            modifier = Modifier
                .width(3.dp)
                .fillMaxHeight()
                .background(LoyThemeColors.Primary),
        )
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        Box(modifier = Modifier.weight(1f)) {
            RichTextContent(
                spans = spans,
                style = MaterialTheme.typography.bodyMedium.copy(
                    lineHeight = (Tokens.Text.BodySize.value * 1.6f).sp,
                    color = LoyThemeColors.TextSecondary,
                    fontStyle = FontStyle.Italic,
                ),
                onLinkClick = onLinkClick,
                onGameEmbedClick = onGameEmbedClick,
            )
        }
    }
}

/** 列表项：有序 = 递增序号，无序 = 圆点（对齐 Flutter _buildListItem）。 */
@Composable
private fun ArticleListItem(
    spans: List<ArticleSpan>,
    listType: String,
    orderedIndex: Int,
    onLinkClick: (String) -> Unit,
    onGameEmbedClick: ((GameEmbedData) -> Unit)?,
) {
    Row(
        modifier = Modifier.padding(start = Tokens.Spacing.Sm),
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            text = if (listType == "ordered") "$orderedIndex. " else "• ",
            style = MaterialTheme.typography.bodyMedium.copy(
                lineHeight = (Tokens.Text.BodySize.value * 1.6f).sp,
                color = LoyThemeColors.TextSecondary,
            ),
        )
        Spacer(Modifier.width(Tokens.Spacing.Xs))
        Box(modifier = Modifier.weight(1f)) {
            RichTextContent(
                spans = spans,
                style = MaterialTheme.typography.bodyMedium.copy(
                    lineHeight = (Tokens.Text.BodySize.value * 1.6f).sp,
                    color = LoyThemeColors.TextPrimary,
                ),
                onLinkClick = onLinkClick,
                onGameEmbedClick = onGameEmbedClick,
            )
        }
    }
}

/** 代码块：等宽字体 + 浅底卡片（对齐 Flutter _buildCodeBlock）。 */
@Composable
private fun ArticleCodeBlock(text: String) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = LoyThemeColors.SurfaceSecondaryStrong,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodySmall.copy(
                fontFamily = FontFamily.Monospace,
                lineHeight = (Tokens.Text.BodySmallSize.value * 1.5f).sp,
                color = LoyThemeColors.TextPrimary,
            ),
            modifier = Modifier.padding(Tokens.Spacing.Md),
        )
    }
}

/** 图片块：Coil 加载，失败灰底 + broken image 占位（对齐 Flutter _buildImageBlock）。 */
@Composable
private fun ArticleImage(url: String) {
    if (url.isBlank()) return
    SubcomposeAsyncImage(
        model = url,
        contentDescription = "文章图片",
        contentScale = ContentScale.Fit,
        modifier = Modifier.fillMaxWidth(),
        error = {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(120.dp)
                    .background(LoyThemeColors.SurfaceSecondaryStrong),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Default.BrokenImage,
                    contentDescription = "图片加载失败",
                    tint = LoyThemeColors.TextTertiary,
                )
            }
        },
    )
}

/**
 * 表格块：列宽自适应 + 窄屏横向滚动（2026-10-26 对齐 Web `.article-table-scroll`）。
 *
 * 实现效果：
 * - 列数少（每列可 ≥ [TABLE_MIN_CELL_WIDTH]）时整表铺满可用宽度，与改造前一致；
 * - 列数多 / 窄屏时每列保底 [TABLE_MIN_CELL_WIDTH]，整表超宽由外层横向滚动消费，
 *   不再把每列压成一字一行（旧实现等分权重 + maxLines=1，中文列会退化为逐字竖排）；
 * - 单元格文本允许换行，不再单行省略，长口径可完整阅读。
 */
private val TABLE_MIN_CELL_WIDTH = 96.dp

@Composable
private fun ArticleTable(
    rows: List<ArticleTableRow>,
    onLinkClick: (String) -> Unit,
    onGameEmbedClick: ((GameEmbedData) -> Unit)?,
) {
    if (rows.isEmpty()) return
    val maxCols = rows.maxOfOrNull { it.cells.size } ?: 1
    val colCount = maxOf(1, maxCols)

    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        // 父容器无界宽（极端嵌入场景）时不能按比例分列，退回最小列宽并横向滚动。
        val cellWidth = if (constraints.hasBoundedWidth) {
            maxOf(TABLE_MIN_CELL_WIDTH, maxWidth / colCount.toFloat())
        } else {
            TABLE_MIN_CELL_WIDTH
        }
        val tableWidth = cellWidth * colCount.toFloat()
        val scrollState = rememberScrollState()
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(scrollState),
        ) {
            Column(
                modifier = Modifier
                    .width(tableWidth)
                    .border(
                        width = 1.dp,
                        color = LoyThemeColors.Divider,
                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                    ),
            ) {
                rows.forEachIndexed { rIndex, row ->
                    Row {
                        for (c in 0 until colCount) {
                            val cellSpans = row.cells.getOrNull(c).orEmpty()
                            val isHeader = row.type == "header"
                            val cellStyle = MaterialTheme.typography.bodyMedium.copy(
                                lineHeight = (Tokens.Text.BodySize.value * 1.4f).sp,
                                color = if (isHeader) LoyThemeColors.Primary else LoyThemeColors.TextPrimary,
                                fontWeight = if (isHeader) FontWeight.W600 else null,
                            )
                            // 单元格边框：底部行分隔（最后一行无）+ 左侧列分隔（首列无），对齐 Flutter。
                            val cellBorder = Modifier
                                .border(
                                    width = if (rIndex < rows.size - 1) 1.dp else 0.dp,
                                    color = LoyThemeColors.Divider,
                                    shape = RoundedCornerShape(0.dp),
                                )
                                .then(
                                    if (c > 0) {
                                        Modifier.border(
                                            width = 1.dp,
                                            color = LoyThemeColors.Divider,
                                            shape = RoundedCornerShape(0.dp),
                                        )
                                    } else {
                                        Modifier
                                    }
                                )
                            Box(
                                modifier = Modifier
                                    .width(cellWidth)
                                    .then(cellBorder)
                                    .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Sm),
                            ) {
                                RichTextContent(
                                    spans = cellSpans,
                                    style = cellStyle,
                                    onLinkClick = onLinkClick,
                                    onGameEmbedClick = onGameEmbedClick,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/** 空内容占位（对齐 Flutter _buildEmptyPlaceholder）。 */
@Composable
private fun EmptyArticlePlaceholder() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(Tokens.Spacing.Xl),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = "正文内容为空",
            style = MaterialTheme.typography.bodyMedium,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 行内富文本渲染：将 spans 构建为 AnnotatedString（bold/italic/strike/code/underline/link），
 * 链接片段以 URL 字符串注解标记；游戏资源引用（B58）行内渲染为「图标 + 主色下划线名称」——
 * 图标经 [InlineTextContent] 占位符混排（pet=小头像 / skill=技能图标 / type=属性图标，
 * 复用 core:ui 既有单源组件），点击经 [pointerInput] + detectTapGestures
 * 按 offset 反查注解触发回调（对齐 Web `articleGameEmbed.ts` 行内卡片语义；
 * 原 ClickableText 无 inlineContent 参数，B58 起换 Text + detectTapGestures，
 * 亦是 ClickableText 的官方迁移路径）。
 */
@Composable
private fun RichTextContent(
    spans: List<ArticleSpan>,
    style: TextStyle,
    onLinkClick: (String) -> Unit,
    onGameEmbedClick: ((GameEmbedData) -> Unit)? = null,
    maxLines: Int = Int.MAX_VALUE,
    overflow: TextOverflow = TextOverflow.Clip,
) {
    // 2026-08-31 性能优化：AnnotatedString 构建（span 循环 + 字符串拼接）只依赖 spans，
    // 包 remember(spans) 缓存，避免长文章每次重组重建（原实现每重组全量重建）。
    // 主题色在组合期先取（remember 计算块非组合上下文，不能调主题访问器）。
    val linkColor = LoyThemeColors.Primary
    val codeBackground = LoyThemeColors.SurfaceSecondaryStrong
    // 资源引用按出现顺序编号（注解值 = 编号，点击时反查 embeds[idx]）。
    val embeds = remember(spans) { spans.mapNotNull { it.gameEmbed } }
    val annotated: AnnotatedString = remember(spans, linkColor, codeBackground) {
        var embedIndex = 0
        buildAnnotatedString {
            spans.forEach { span ->
                // 游戏资源引用（B58）：行内图标占位 + 主色下划线名称（无卡片背景，
                // 对齐 Web .article-game-embed-card；无图标源的种类仅名称）。
                val embed = span.gameEmbed
                if (embed != null) {
                    val idx = embedIndex++
                    val start = length
                    if (embed.hasInlineIcon) {
                        appendInlineContent(INLINE_EMBED_ID + idx, INLINE_EMBED_ALT)
                    }
                    append(span.text)
                    addStyle(
                        SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline),
                        start,
                        length,
                    )
                    // 记录引用编号注解，供点击时按 offset 反查（覆盖占位符 + 名称整段）。
                    addStringAnnotation(EMBED_TAG, idx.toString(), start, length)
                    return@forEach
                }
                val spanStyle = SpanStyle(
                    fontWeight = if (span.bold) FontWeight.Bold else null,
                    fontStyle = if (span.italic) FontStyle.Italic else null,
                    textDecoration = when {
                        span.strike -> TextDecoration.LineThrough
                        span.underline || span.link != null -> TextDecoration.Underline
                        else -> null
                    },
                    fontFamily = if (span.code) FontFamily.Monospace else null,
                    background = if (span.code) codeBackground else Color.Unspecified,
                    color = if (span.link != null) linkColor else Color.Unspecified,
                )
                val url = span.link
                if (url != null) {
                    pushStyle(spanStyle)
                    append(span.text)
                    pop()
                    // 记录 URL 注解，供点击时按 offset 反查。
                    addStringAnnotation(
                        tag = LINK_TAG,
                        annotation = url,
                        start = length - span.text.length,
                        end = length,
                    )
                } else {
                    withStyle(spanStyle) { append(span.text) }
                }
            }
        }
    }
    // 行内图标：尺寸随字号缩放（Web 18px 图标 / 14px 正文 ≈ 1.28em，此处取 1.25em；
    // 占位符宽度再含 25% 尾隙作图标-名称间距，对齐 Web gap 4px + margin 2px 观感）。
    val fontSp = style.fontSize.takeIf { it != TextUnit.Unspecified }?.value
        ?: Tokens.Text.BodySize.value
    val iconSp = fontSp * EMBED_ICON_FONT_RATIO
    val inlineContents: Map<String, InlineTextContent> = remember(embeds, iconSp) {
        embeds.mapIndexedNotNull { idx, embed ->
            if (!embed.hasInlineIcon) return@mapIndexedNotNull null
            INLINE_EMBED_ID + idx to InlineTextContent(
                placeholder = Placeholder(
                    width = (iconSp * EMBED_ICON_WIDTH_RATIO).sp,
                    height = iconSp.sp,
                    placeholderVerticalAlign = PlaceholderVerticalAlign.TextCenter,
                ),
            ) {
                GameEmbedInlineIcon(embed = embed, iconSp = iconSp)
            }
        }.toMap()
    }
    var textLayout by remember { mutableStateOf<TextLayoutResult?>(null) }
    Text(
        text = annotated,
        inlineContent = inlineContents,
        style = style,
        maxLines = maxLines,
        overflow = overflow,
        onTextLayout = { textLayout = it },
        modifier = Modifier.pointerInput(annotated, onLinkClick, onGameEmbedClick) {
            detectTapGestures { position ->
                val layout = textLayout ?: return@detectTapGestures
                val offset = layout.getOffsetForPosition(position)
                // 资源引用优先于普通链接（同一段落两类注解共存时取更具体的交互）。
                annotated.getStringAnnotations(tag = EMBED_TAG, start = offset, end = offset)
                    .firstOrNull()
                    ?.let { annotation ->
                        val embed = embeds.getOrNull(annotation.item.toInt()) ?: return@let
                        if (embed.kind == GameEmbedData.KIND_PET || embed.kind == GameEmbedData.KIND_SKILL) {
                            onGameEmbedClick?.invoke(embed)
                        }
                        return@detectTapGestures
                    }
                annotated.getStringAnnotations(tag = LINK_TAG, start = offset, end = offset)
                    .firstOrNull()
                    ?.let { onLinkClick(it.item) }
            }
        },
    )
}

/**
 * 资源引用行内图标（B58）：按 kind 复用 core:ui 既有单源图标组件
 * （pet=[PetHeadImage] / skill=[SkillIcon] / type=[TypeIcon]，L2-011）。
 * 图标缺失时组件内部各自的回退形态生效（爪子 / 首字占位 / 属性色圆底），
 * 名称始终渲染在占位符之后（对齐 Web「名称始终展示，图标缺失仅名称」的降级下限）。
 */
@Composable
private fun GameEmbedInlineIcon(embed: GameEmbedData, iconSp: Float) {
    // InlineTextContent 占位符为 sp（随字体缩放），图标组件入参为 Dp——按当前密度换算。
    val size = with(LocalDensity.current) { iconSp.sp.toDp() }
    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.CenterStart,
    ) {
        when (embed.kind) {
            GameEmbedData.KIND_PET -> PetHeadImage(
                petName = embed.name,
                formName = embed.formName.ifBlank { null },
                formType = embed.formType.ifBlank { null },
                size = size,
            )
            GameEmbedData.KIND_SKILL -> SkillIcon(
                pinyin = SkillAssetMap.getPinyin(embed.name),
                skillName = embed.name,
                size = size,
            )
            GameEmbedData.KIND_TYPE -> {
                val element = embed.element.lowercase()
                TypeIcon(
                    type = element,
                    zhName = Tokens.Type.zhNames[element] ?: embed.element,
                    size = size,
                )
            }
        }
    }
}

/** 链接片段 URL 注解 tag（[RichTextContent] 内部使用）。 */
private const val LINK_TAG = "article_link"

/** 资源引用编号注解 tag（值 = embeds 下标；[RichTextContent] 内部使用）。 */
private const val EMBED_TAG = "article_game_embed"

/** 行内图标占位符 id 前缀（[InlineTextContent] map key）。 */
private const val INLINE_EMBED_ID = "inline_game_embed_"

/** 占位符替代文本（无障碍朗读兜底，视觉上被占位符替换不显示）。 */
private const val INLINE_EMBED_ALT = "[图标]"

/** 行内图标字号比（图标 sp = 正文 fontSize × 1.25，对齐 Web 18px/14px ≈ 1.28em）。 */
private const val EMBED_ICON_FONT_RATIO = 1.25f

/** 占位符宽度比（宽度 = 图标 × 1.25，多出 25% 为图标-名称间距，对齐 Web gap 4px 观感）。 */
private const val EMBED_ICON_WIDTH_RATIO = 1.25f

// ── Gson 安全读取辅助（与 data/model 解析风格一致，避免跨包依赖 internal 扩展） ──

private fun JsonObject.getAsJsonObjectOrNull(key: String): JsonObject? =
    if (has(key) && get(key).isJsonObject) getAsJsonObject(key) else null

private fun JsonObject.getAsJsonArrayOrNull(key: String): JsonArray? =
    if (has(key) && get(key).isJsonArray) getAsJsonArray(key) else null

private fun JsonObject.getStringOrNull(key: String): String? =
    if (has(key) && !get(key).isJsonNull && get(key).isJsonPrimitive) get(key).asString else null

private fun JsonObject.getBooleanOr(key: String, default: Boolean): Boolean =
    if (has(key) && !get(key).isJsonNull && get(key).isJsonPrimitive) {
        runCatching { get(key).asBoolean }.getOrDefault(default)
    } else {
        default
    }
