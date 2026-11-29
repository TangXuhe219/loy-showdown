package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.FormatBold
import androidx.compose.material.icons.filled.FormatItalic
import androidx.compose.material.icons.filled.FormatListBulleted
import androidx.compose.material.icons.filled.FormatQuote
import androidx.compose.material.icons.filled.FormatStrikethrough
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Title
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.loyshowdown.core.common.utils.MarkdownBlockSplitter
import com.loyshowdown.core.ui.R
import com.loyshowdown.core.ui.theme.Tokens

/**
 * Markdown 富文本编辑器共享件（B4-8 · 2026-11-03）。
 *
 * 自 feature:social ArticleEditorScreen / ArticleEditorViewModel 下沉 :core:ui，
 * 供文章编辑器与队伍编辑「阵容思路」描述编辑器双消费（L2-011 禁复制粘贴）：
 * - [EditorToolbarButton] / [EditorToolbarDivider]：格式工具栏按钮原子；
 * - [MarkdownLinkInsertDialog]：链接插入对话框（对齐 Web linkDraft：文字+地址，地址必填）；
 * - [ResourceLexiconData] + [buildResourceTabs]：资源引用面板 6 Tab 数据
 *   （对齐 Web EMBED_KIND_TABS 顺序 pet/skill/type/bloodline/magic/trait）；
 * - [MarkdownDelta.markdownToDelta]：markdown 标记串 → Delta JSON（发布编码契约，
 *   对齐 Web utils/mdToDelta 的 mdToDeltaJson；本地存 markdown、发布编码 Delta）。
 */

/** 格式工具栏图标按钮（B4-8 自 ArticleEditorScreen 下沉共享）。 */
@Composable
fun EditorToolbarButton(
    icon: ImageVector,
    contentDescription: String,
    onClick: () -> Unit,
) {
    IconButton(
        onClick = onClick,
        modifier = Modifier.size(36.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = contentDescription,
            modifier = Modifier.size(20.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** 工具栏分组竖分隔线（B4-8 自 ArticleEditorScreen 下沉共享）。 */
@Composable
fun EditorToolbarDivider() {
    HorizontalDivider(
        modifier = Modifier
            .height(20.dp)
            .width(1.dp),
        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f),
    )
}

/**
 * 链接插入对话框（B4-8 自 ArticleEditorScreen 下沉共享；对齐 Web linkDraft：
 * 文字+地址，地址必填；确认经 [MarkdownBlockEditorState.insertLink] 插入 `[文字](url)`）。
 */
@Composable
fun MarkdownLinkInsertDialog(
    editorState: MarkdownBlockEditorState,
    onDismiss: () -> Unit,
) {
    var linkDisplay by remember { mutableStateOf("") }
    var linkUrl by remember { mutableStateOf("https://") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.article_editor_toolbar_link)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm)) {
                // 链接弹窗两字段（B54 W3）：基座输入框
                LoyTextField(
                    value = linkDisplay,
                    onValueChange = { linkDisplay = it },
                    label = stringResource(R.string.article_editor_toolbar_link_display_label),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                LoyTextField(
                    value = linkUrl,
                    onValueChange = { linkUrl = it },
                    label = stringResource(R.string.article_editor_toolbar_link_url_label),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    editorState.insertLink(linkDisplay, linkUrl)
                    onDismiss()
                },
                enabled = linkUrl.trim().removePrefix("https://").isNotBlank(),
            ) { Text(stringResource(R.string.common_confirm)) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(stringResource(R.string.common_cancel))
            }
        },
    )
}

/**
 * 资源引用面板词库（与 ArticleEditorViewModel.ResourceLexicon 同字段；B4-8 下沉为
 * 平台无关类型，供文章编辑器与队伍描述编辑器共用）。失败降级 = 全空实例。
 */
data class ResourceLexiconData(
    /** (展示名, marker)：家族名条目 + 多形态条目（marker 带 |形态|类型）。 */
    val petEntries: List<Pair<String, String>> = emptyList(),
    val skillNames: List<String> = emptyList(),
    val magicNames: List<String> = emptyList(),
    val traitNames: List<String> = emptyList(),
)

/**
 * 资源引用面板 6 Tab 数据（B4-8 自 ArticleEditorScreen 下沉共享；marker 语法逐字对齐 Web：
 * 多形态精灵带 |形态|类型、属性用英文枚举、血脉静态 leader+18 系）。
 */
@Composable
fun buildResourceTabs(
    lexicon: ResourceLexiconData,
    editorState: MarkdownBlockEditorState,
): List<ResourcePanelTab> = listOf(
    ResourcePanelTab(
        title = stringResource(R.string.article_resource_tab_pet),
        entries = lexicon.petEntries.map { (name, marker) -> LexiconEntry(name = name, marker = marker) },
        onPick = { editorState.insertEmbed(it) },
    ),
    ResourcePanelTab(
        title = stringResource(R.string.article_resource_tab_skill),
        entries = lexicon.skillNames.map { LexiconEntry(it, "【技能:$it】") },
        onPick = { editorState.insertEmbed(it) },
    ),
    ResourcePanelTab(
        title = stringResource(R.string.article_resource_tab_type),
        entries = Tokens.Type.allNames.map { key ->
            LexiconEntry(
                name = Tokens.Type.zhNames[key] ?: key,
                marker = "【属性:$key】",
            )
        },
        onPick = { editorState.insertEmbed(it) },
    ),
    ResourcePanelTab(
        title = stringResource(R.string.article_resource_tab_bloodline),
        entries = listOf(
            LexiconEntry("首领血脉", "【血脉:leader】"),
        ) + Tokens.Type.allNames.map { key ->
            LexiconEntry(
                name = (Tokens.Type.zhNames[key] ?: key) + "系血脉",
                marker = "【血脉:type|$key】",
            )
        },
        onPick = { editorState.insertEmbed(it) },
    ),
    ResourcePanelTab(
        title = stringResource(R.string.article_resource_tab_magic),
        entries = lexicon.magicNames.map { LexiconEntry(it, "【魔法:$it】") },
        onPick = { editorState.insertEmbed(it) },
    ),
    ResourcePanelTab(
        title = stringResource(R.string.article_resource_tab_trait),
        entries = lexicon.traitNames.map { LexiconEntry(it, "【特性:$it】") },
        onPick = { editorState.insertEmbed(it) },
    ),
)

/**
 * markdown 标记串 → Delta JSON（发布编码，B4-8 自 ArticleEditorViewModel.markdownToDelta 下沉共享）。
 *
 * 复用 [MarkdownBlockSplitter] 按块转换：段落/标题(1-4)/有序无序列表/引用/代码块/表格/分隔线。
 * 行内格式（**加粗**、*斜体*、链接）暂未解析为 Delta attributes，保留为普通文本（[TODO-delta]）。
 * 行内 `【类型:payload(:外显)?】` → game embed op 混排（B4-5 渲染端债清偿口径不变）。
 */
object MarkdownDelta {

    private val ORDERED_PREFIX_REGEX = Regex("^\\d+\\. ")

    fun markdownToDelta(markdown: String): JsonObject {
        val ops = JsonArray()
        val blocks = MarkdownBlockSplitter.split(markdown)
        if (blocks.isEmpty()) {
            // 空正文 → 空段落（服务端 content_json 必填）。
            ops.add(JsonObject().apply { addProperty("insert", "\n") })
            return JsonObject().apply { add("ops", ops) }
        }
        fun op(text: String, attrs: JsonObject? = null): JsonObject =
            JsonObject().apply {
                addProperty("insert", text)
                if (attrs != null && attrs.size() > 0) add("attributes", attrs)
            }

        fun gameOp(kind: String, fields: Map<String, String>): JsonObject =
            JsonObject().apply {
                add("insert", JsonObject().apply {
                    add("game", JsonObject().apply {
                        addProperty("kind", kind)
                        add("data", JsonObject().apply { fields.forEach { (k, v) -> addProperty(k, v) } })
                    })
                })
            }

        /**
         * 段落文本上行内 `【类型:payload(:外显)?】` → 文本 op 与 game embed op 混排
         * （B4-5 渲染端债清偿：标记存成 game embed 而非纯文本，Web 渲染层可水合卡片）。
         * kind 映射对齐 Web GAME_EMBED_KIND_ZH：精灵→pet / 技能→skill / 属性→type /
         * 血脉→bloodline / 魔法→magic / 特性→trait。payload 按 kind 解析。
         */
        val embedRegex = Regex("【(精灵|技能|属性|血脉|魔法|特性):([^】:]+)(?::([^】:]+))?】")

        fun appendWithEmbeds(text: String) {
            var cursor = 0
            for (match in embedRegex.findAll(text)) {
                if (match.range.first > cursor) {
                    ops.add(op(text.substring(cursor, match.range.first)))
                }
                val kindZh = match.groupValues[1]
                val payload = match.groupValues[2]
                val display = match.groupValues[3]
                val kind = when (kindZh) {
                    "精灵" -> "pet"; "技能" -> "skill"; "属性" -> "type"
                    "血脉" -> "bloodline"; "魔法" -> "magic"; else -> "trait"
                }
                val fields = when (kind) {
                    "pet" -> {
                        val seg = payload.split("|")
                        buildMap {
                            put("n", seg.getOrElse(0) { "" })
                            if (seg.size > 1) put("f", seg[1])
                            if (seg.size > 2) put("ft", seg[2])
                            if (display.isNotEmpty()) put("d", display)
                        }
                    }
                    "type" -> buildMap {
                        put("e", payload)
                        if (display.isNotEmpty()) put("d", display)
                    }
                    "bloodline" ->
                        if (payload == "leader") {
                            buildMap<String, String> {
                                put("t", "leader")
                                if (display.isNotEmpty()) put("d", display)
                            }
                        } else {
                            val seg = payload.split("|")
                            buildMap {
                                put("t", "type")
                                put("e", seg.getOrElse(1) { "" })
                                if (display.isNotEmpty()) put("d", display)
                            }
                        }
                    else -> buildMap {
                        put("n", payload)
                        if (display.isNotEmpty()) put("d", display)
                    }
                }
                ops.add(gameOp(kind, fields))
                cursor = match.range.last + 1
            }
            if (cursor < text.length) ops.add(op(text.substring(cursor)))
        }

        blocks.forEach { block ->
            when (block.kind) {
                MarkdownBlockSplitter.Kind.PARAGRAPH ->
                    appendWithEmbeds(block.text + "\n")

                MarkdownBlockSplitter.Kind.HEADER -> {
                    val level = block.text.takeWhile { it == '#' }.length.coerceIn(1, 4)
                    val content = block.text.dropWhile { it == '#' }.removePrefix(" ")
                    ops.add(op(
                        content + "\n",
                        JsonObject().apply { addProperty("header", level) },
                    ))
                }

                MarkdownBlockSplitter.Kind.BULLET_LIST ->
                    block.text.lines().forEach { line ->
                        val content = line.trim().removePrefix("- ").removePrefix("* ")
                        ops.add(op(content + "\n", JsonObject().apply { addProperty("list", "bullet") }))
                    }

                MarkdownBlockSplitter.Kind.ORDERED_LIST ->
                    block.text.lines().forEach { line ->
                        val content = line.trim().replace(ORDERED_PREFIX_REGEX, "")
                        ops.add(op(content + "\n", JsonObject().apply { addProperty("list", "ordered") }))
                    }

                MarkdownBlockSplitter.Kind.QUOTE ->
                    block.text.lines().forEach { line ->
                        val content = line.trim().removePrefix("> ")
                        ops.add(op(content + "\n", JsonObject().apply { addProperty("blockquote", true) }))
                    }

                MarkdownBlockSplitter.Kind.CODE ->
                    ops.add(op(block.text + "\n", JsonObject().apply { addProperty("code-block", true) }))

                MarkdownBlockSplitter.Kind.TABLE ->
                    block.text.lines().forEach { line ->
                        val trimmed = line.trim()
                        ops.add(op(
                            trimmed + "\n",
                            JsonObject().apply {
                                addProperty("table", if (isTableSeparatorLine(trimmed)) "separator" else "row")
                            },
                        ))
                    }

                MarkdownBlockSplitter.Kind.DIVIDER ->
                    ops.add(op("\n", JsonObject().apply { addProperty("divider", true) }))
            }
        }
        return JsonObject().apply { add("ops", ops) }
    }

    /** 表格分隔行判定（`|---|` 所有单元格为 `-` 串；原 ArticleEditorViewModel 同源下沉）。 */
    private fun isTableSeparatorLine(line: String): Boolean {
        val cells = line.trim().trim('|').split("|")
        return cells.size >= 1 && cells.all { it.trim().matches(Regex("^-+$")) }
    }
}

// 工具栏常用图标引用集中于此，避免各页面重复 import（Icon 常量本身无状态）。
object EditorToolbarIcons {
    val Title: ImageVector get() = Icons.Filled.Title
    val ListBullet: ImageVector get() = Icons.Filled.FormatListBulleted
    val Quote: ImageVector get() = Icons.Filled.FormatQuote
    val Bold: ImageVector get() = Icons.Filled.FormatBold
    val Italic: ImageVector get() = Icons.Filled.FormatItalic
    val Strikethrough: ImageVector get() = Icons.Filled.FormatStrikethrough
    val Link: ImageVector get() = Icons.Filled.Link
    val Add: ImageVector get() = Icons.Filled.Add
}
