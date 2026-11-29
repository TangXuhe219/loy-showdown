package com.loyshowdown.core.ui.components

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.ClickableText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.HelpOutline
import androidx.compose.material.icons.filled.Public
import androidx.compose.material.icons.outlined.SettingsSuggest
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.loyshowdown.core.data.model.TermGlossary
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens

/**
 * 术语数据环境（[androidx.compose.runtime.CompositionLocal]）。
 *
 * 术语为 218 条 seed 静态数据，全局只读、低频变化：由应用根 Composable 加载一次并 provide，
 * 各渲染点直接消费环境值，无需在 8 处调用点及其中间层逐级透传参数（避免签名级联改动）。
 * 工程内既有同类用法：[com.loyshowdown.core.ui.theme.LocalLoyPalette]。
 *
 * **默认空表**：未 provide 时 [TermRichText] 优雅降级为「所有术语弱化不可点击」（不崩溃），
 * 便于组件独立预览与复用；需要显式覆盖的调用点仍可传 [TermRichText] 的 `terms` 参数。
 */
val LocalTerms = staticCompositionLocalOf<List<TermGlossary>> { emptyList() }

/**
 * 术语富文本组件（对齐 Flutter `lib/widgets/term_description_text.dart`）。
 *
 * 解析描述文本中的两种术语标记，把名词渲染为可点击的高亮链接，点击后弹出居中弹窗展示解释。
 *
 * 支持的标记格式（v45 统一表后两种标记查同一张 `term_glossaries` 表）：
 * - `<desc_id=xxx>名词</>`：按 [TermGlossary.officialDescId] 查找（技能 / 精灵描述实际使用的形态）
 * - `<term_uid=xxx>名词</>`：按 [TermGlossary.uid] 查找
 *
 * 当前实际实现效果（逐项对齐 Flutter 基准）：
 * - **无标记短路**：文本为空或不含 `<` 时直接走 [Text]，零解析开销。
 * - **命中术语**：主色 [LoyThemeColors.Primary] + 下划线，可点击。
 * - **未命中术语**（库中无对应记录，如旧库 officialDescId 为空）：主色半透明（0.5）弱化显示，不可点击。
 * - **递归渲染**：解释文本本身可能含标记，弹窗内用 [TermRichText] 渲染，形成链式点击
 *   （如"中毒效果"解释中的"中毒"可继续点击）。
 * - **动作槽** [termAction]：弹窗标题行右侧可注入内容（如「传动」跳转传动模拟页的按钮）；
 *   为 null 时该位置不渲染任何内容，保持既有极简观感。递归透传给子术语弹窗。
 *
 * 数据供给：术语列表默认取 [LocalTerms] 环境值（应用根 Composable 一次性 provide），
 * 调用点可显式传 `terms` 覆盖；组件内不查库 / 不拉取，符合 L1-003（UI 零业务逻辑）。
 *
 * ✅ 符合 L1-003（纯展示组件）、L1-007/008（令牌化）、L1-009（解析在 remember 内，无 build 期耗时）
 *
 * @param text 待解析文本，可能含 `<desc_id=xxx>` / `<term_uid=xxx>` 标记，标记外文本原样显示
 * @param terms 术语数据；默认取 [LocalTerms] 环境值，显式传入可覆盖
 * @param style 普通文本样式（术语链接在此样式基础上覆盖颜色与装饰）
 * @param maxLines 最大行数（截断场景如搜索结果卡片 3 行预览）
 * @param overflow 溢出处理（配合 [maxLines] 使用）
 * @param emptyDescriptionText 解释为空时的兜底文案（由调用方注入，组件内不硬编码 i18n 键）
 * @param termAction 术语弹窗标题行右侧动作槽；null 表示无动作按钮
 */
@Composable
fun TermRichText(
    text: String,
    terms: List<TermGlossary> = LocalTerms.current,
    modifier: Modifier = Modifier,
    style: TextStyle = MaterialTheme.typography.bodyMedium,
    maxLines: Int = Int.MAX_VALUE,
    overflow: TextOverflow = TextOverflow.Clip,
    emptyDescriptionText: String = "暂无详细解释",
    termAction: (@Composable (TermGlossary) -> Unit)? = null,
) {
    // 当前展开的术语弹窗（null = 未展开）。点击命中术语时写入，关闭时清空。
    var activeTerm by remember { mutableStateOf<TermGlossary?>(null) }

    // 双索引（desc_id / uid 各一份，数据变化时才重建）
    val byDescId = remember(terms) {
        terms.mapNotNull { term -> term.officialDescId?.let { it to term } }.toMap()
    }
    val byUid = remember(terms) { terms.associateBy { it.uid } }

    // 无标记：直接渲染（性能优化，对齐 Flutter 短路逻辑）
    if (text.isEmpty() || !text.contains('<')) {
        Text(
            text = text,
            modifier = modifier,
            style = style,
            maxLines = maxLines,
            overflow = overflow,
        )
        return
    }

    // AnnotatedString 构建只依赖 text / 索引，包 remember 缓存，避免重组重复解析。
    // 可点击片段以术语 uid 作字符串注解，点击时按 offset 反查（沿用 ArticleContentRenderer
    // 的 ClickableText + StringAnnotation 范式，规避实验性 LinkAnnotation 的版本兼容问题）。
    // 主题色在组合期先取（remember 计算块非组合上下文，不能调主题访问器）。
    val termColor = LoyThemeColors.Primary
    val annotated: AnnotatedString = remember(text, byDescId, byUid, termColor) {
        buildAnnotatedString {
            var lastEnd = 0
            for (match in TERM_PATTERN.findAll(text)) {
                // 标记前的普通文本
                if (match.range.first > lastEnd) {
                    append(text.substring(lastEnd, match.range.first))
                }

                val descIdStr = match.groupValues[1]
                val uid = match.groupValues[2]
                val label = match.groupValues[3]

                val term: TermGlossary? = if (descIdStr.isNotEmpty()) {
                    byDescId[descIdStr.toLongOrNull()]
                } else if (uid.isNotEmpty()) {
                    byUid[uid]
                } else {
                    null
                }

                if (term != null) {
                    // 命中：主色 + 下划线，并记 uid 注解供点击反查
                    val start = length
                    withStyle(
                        SpanStyle(
                            color = termColor,
                            textDecoration = TextDecoration.Underline,
                        ),
                    ) { append(label) }
                    addStringAnnotation(tag = TERM_TAG, annotation = term.uid, start = start, end = length)
                } else {
                    // 未命中：主色半透明弱化（保留视觉提示，不可点击）
                    withStyle(SpanStyle(color = termColor.copy(alpha = 0.5f))) { append(label) }
                }

                lastEnd = match.range.last + 1
            }
            // 尾部普通文本
            if (lastEnd < text.length) {
                append(text.substring(lastEnd))
            }
        }
    }

    ClickableText(
        text = annotated,
        modifier = modifier,
        style = style,
        maxLines = maxLines,
        overflow = overflow,
        onClick = { offset ->
            annotated.getStringAnnotations(tag = TERM_TAG, start = offset, end = offset)
                .firstOrNull()
                ?.let { annotation -> byUid[annotation.item] }
                ?.let { term -> activeTerm = term }
        },
    )

    activeTerm?.let { term ->
        TermPopupCard(
            term = term,
            terms = terms,
            emptyDescriptionText = emptyDescriptionText,
            termAction = termAction,
            onDismiss = { activeTerm = null },
        )
    }
}

/**
 * 术语解释弹窗（极简形态，对齐 Flutter `_showTermDialog` v50）。
 *
 * 当前实际实现效果：
 * - 标题行 = 分类图标（20dp，主色）+ 术语名 + 右侧动作槽
 * - 正文 = 递归 [TermRichText]（解释内可能含其他术语标记）
 * - **无底部按钮**（v50 移除「关闭」）：点遮罩 / 系统返回键关闭
 *
 * @param term 当前展示的术语
 * @param terms 术语全集（供正文递归解析使用）
 * @param termAction 标题行右侧动作槽（null = 无按钮）
 * @param onDismiss 关闭回调（点遮罩 / 返回键触发）
 */
@Composable
fun TermPopupCard(
    term: TermGlossary,
    terms: List<TermGlossary>,
    emptyDescriptionText: String = "暂无详细解释",
    termAction: (@Composable (TermGlossary) -> Unit)? = null,
    onDismiss: () -> Unit,
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            dismissOnBackPress = true,
            // 对齐 Flutter showDialog(barrierDismissible: true)：点遮罩关闭
            dismissOnClickOutside = true,
            usePlatformDefaultWidth = false,
        ),
    ) {
        // 对齐 HarmonyOS 对话框最大宽 400dp（ui.md 设计规范）；
        // 圆角取卡片令牌 28（Flutter M3 AlertDialog 默认 shape 同值）
        Surface(
            shape = RoundedCornerShape(Tokens.Radius.Card),
            color = LoyThemeColors.Surface,
            tonalElevation = Tokens.Card.Elevation,
            modifier = Modifier
                .widthIn(max = 400.dp)
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Xxl),
        ) {
            Column(modifier = Modifier.padding(Tokens.Spacing.Xxl)) {
                // 标题行：分类图标 + 术语名 + 右侧动作槽
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = termCategoryIcon(term.category),
                        contentDescription = null,
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(modifier = Modifier.width(Tokens.Spacing.Sm))
                    Text(
                        text = term.term,
                        style = MaterialTheme.typography.titleMedium,
                        color = LoyThemeColors.TextPrimary,
                        modifier = Modifier.weight(1f),
                    )
                    // 动作槽：无动作时整块不渲染（保持既有极简观感）
                    if (termAction != null) {
                        termAction(term)
                    }
                }

                Spacer(modifier = Modifier.height(Tokens.Spacing.Md))

                // 解释内可能含术语标记 → 用同一组件递归渲染（链式点击）
                Column(modifier = Modifier.verticalScroll(state = rememberScrollState())) {
                    TermRichText(
                        text = term.definition.ifEmpty { emptyDescriptionText },
                        terms = terms,
                        style = MaterialTheme.typography.bodyMedium.copy(
                            lineHeight = (Tokens.Text.BodySmallSize.value * 1.5f).sp,
                        ),
                        emptyDescriptionText = emptyDescriptionText,
                        termAction = termAction,
                    )
                }
            }
        }
    }
}

/**
 * 术语分类图标（对齐 Flutter `_categoryIcon`）：
 * `status → bolt`、`world → public`、`mechanic → settings_suggest`、其余（含 term）→ help_outline。
 */
private fun termCategoryIcon(category: String): ImageVector = when (category) {
    "status" -> Icons.Filled.Bolt
    "world" -> Icons.Filled.Public
    "mechanic" -> Icons.Outlined.SettingsSuggest
    else -> Icons.Filled.HelpOutline
}

/** 术语标记正则（对齐 Flutter `_termPattern`）。捕获组 1=desc_id / 2=uid / 3=名词文本。 */
private val TERM_PATTERN = Regex("<(?:desc_id=(\\d+)|term_uid=([^>]+))>([^<]+)</>")

/** 术语 uid 注解 tag（[TermRichText] 内部点击反查用）。 */
private const val TERM_TAG = "term_uid"
