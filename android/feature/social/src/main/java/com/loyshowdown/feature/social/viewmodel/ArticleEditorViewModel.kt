package com.loyshowdown.feature.social.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.loyshowdown.core.data.repository.ArticleRepository
import com.loyshowdown.core.data.repository.AuthRepository
import com.loyshowdown.core.data.repository.PetRepository
import com.loyshowdown.core.common.utils.MarkdownBlockSplitter
import com.loyshowdown.core.ui.components.MarkdownDelta
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * 文章编辑/发布 ViewModel —— 编辑器状态（标题/摘要/正文/标签/分类）+ 真实发布/编辑流程。
 *
 * 实际实现效果（2026-08-23 对齐服务端 article_routes.dart 契约，替代原 Mock）：
 * - 保存/发布：POST /social/articles（新建）或 PUT /social/articles/{id}（编辑），
 *   请求体含 content_json（Quill Delta `{"ops":[...]}`）、category 枚举（guide/column）、
 *   tags 数组、is_published（true=发布/false=草稿）
 * - content 契约：markdown → Delta（复用 MarkdownBlockSplitter 按块转换：标题/列表/引用/
 *   代码块/表格/分隔线/段落；行内格式（加粗/斜体）暂未转换，标注 [TODO-delta]）
 * - 编辑回填：GET /social/articles/{id} → content_json → markdown（Delta → markdown 还原）
 * - 发布成功读取响应 coin_reward.awarded（>0 时 UI 弹「发布奖励 +N 洛奕币」）
 *
 * ✅ 符合 L1-003（业务逻辑下沉，不依赖 UI）、L2-007（StateFlow 单向数据流）、L2-017（非阻塞协程）
 */
@HiltViewModel
class ArticleEditorViewModel @Inject constructor(
    private val articleRepository: ArticleRepository,
    private val authRepository: AuthRepository,
    private val petRepository: PetRepository,
) : ViewModel() {

    /** 特性词去重集（loadLexicon 内累积用）。 */
    private val traitNames = mutableListOf<String>()

    companion object {
        private const val TAG = "ArticleEditorViewModel"

        /** 默认标签建议（对齐 Flutter kArticleDefaultTags）。 */
        val kArticleDefaultTags: List<String> = listOf("新手", "PVP", "PVE", "攻略", "杂谈")

        private val ORDERED_PREFIX_REGEX = Regex("^\\d+\\. ")
        private val TABLE_SEP_REGEX = Regex("^-+$")
    }

    /** UI 状态 */
    data class UiState(
        val title: String = "",
        val summary: String = "",
        val content: String = "",
        val tags: List<String> = emptyList(),
        val tagInput: String = "",
        /** 0=攻略(guide)，1=专栏(column)。 */
        val category: Int = 0,
        val isSubmitting: Boolean = false,
        val isLoading: Boolean = false,
        val isSubmitted: Boolean = false,
        /** 提交成功提示（UI 消费后清除）。 */
        val successMessage: String? = null,
        /** 发布内容奖励实际到账量（币，>0 时 UI 弹提示；null=本次无发放）。 */
        val coinRewardAwarded: Int? = null,
        val error: String? = null,
        /** null = 新建文章，非 null = 编辑已有文章 */
        val articleId: String? = null,
        /**
         * 编辑回填失败双态（B4-5，对齐 Web loadErrorKind）："failed" 可重试 /
         * "not_found" 引导返回文章区；null = 正常表单。失败时不再留可编辑空白表单
         * （堵误保存覆盖原文的洞，对齐 Web 回填期兜底）。
         */
        val loadErrorKind: String? = null,
    )

    /** 资源引用面板词库（B4-5：六类对齐 Web buildLexicon；懒加载一次）。 */
    data class ResourceLexicon(
        val petEntries: List<Pair<String, String>> = emptyList(), // (展示名, marker)
        val skillNames: List<String> = emptyList(),
        val magicNames: List<String> = emptyList(),
        val traitNames: List<String> = emptyList(),
    )

    private val _resourceLexicon = MutableStateFlow(ResourceLexicon())
    val resourceLexicon: StateFlow<ResourceLexicon> = _resourceLexicon.asStateFlow()

    private val _uiState = MutableStateFlow(UiState())
    val uiState: StateFlow<UiState> = _uiState.asStateFlow()

    // ── 加载已有文章（编辑回填） ──

    /** 加载已有文章数据（GET /social/articles/{id} → content_json → markdown 回填）。
     *
     * B4-5 回填双态：失败区分 404（not_found，引导返回文章区）/ 其余（failed，可重试），
     * 失败不再留可编辑空白表单（堵误保存覆盖原文的洞，对齐 Web loadErrorKind）。
     */
    fun loadArticle(articleId: String) {
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isLoading = true, error = null, loadErrorKind = null)
            try {
                val token = authRepository.getAccessTokenValue()
                val body = articleRepository.getArticleDetail(articleId, token)
                val article = body.getAsJsonObjectOrNull("article")
                if (article == null) {
                    _uiState.value = _uiState.value.copy(isLoading = false, loadErrorKind = "not_found")
                    return@launch
                }
                val tags = body.getAsJsonArrayOrNull("tags")
                    ?.mapNotNull { if (it.isJsonPrimitive) it.asString else null }
                    .orEmpty()
                _uiState.value = _uiState.value.copy(
                    title = article.getStringOr("title", "") ?: "",
                    summary = article.getStringOr("summary", "") ?: "",
                    content = deltaToMarkdown(article?.get("content_json")),
                    tags = tags,
                    category = if (article?.getStringOr("category", "guide") == "column") 1 else 0,
                    isLoading = false,
                    articleId = articleId,
                )
                Log.i(TAG, "文章 $articleId 加载完成（真实接口）")
            } catch (e: Exception) {
                Log.e(TAG, "加载文章 $articleId 失败: $e")
                val kind = if ((e as? ArticleRepository.ArticleException)?.status == 404) "not_found" else "failed"
                _uiState.value = _uiState.value.copy(
                    isLoading = false,
                    loadErrorKind = kind,
                    error = e.message ?: "加载失败",
                )
            }
        }
    }

    /** 加载资源引用面板词库（B4-5：六类对齐 Web buildLexicon；失败降级空词库，属性/血脉静态仍可用）。 */
    fun loadLexicon() {
        viewModelScope.launch {
            try {
                petRepository.initialize()
                val pets = runCatching { petRepository.getAllPets() }.getOrDefault(emptyList())
                val skills = runCatching { petRepository.getAllSkills() }.getOrDefault(emptyList())
                val magics = runCatching { petRepository.resonanceMagics() }.getOrDefault(emptyList())

                // 精灵：家族名 + 每形态 petName/formName（多形态 marker 带 |形态|类型，对齐 Web petMarker）。
                val petEntries = mutableListOf<Pair<String, String>>()
                val seenPet = mutableSetOf<String>()
                pets.forEach { form ->
                    val familyBase = "【精灵:${form.petName}】"
                    if (seenPet.add(familyBase)) petEntries.add(form.petName to familyBase)
                    val formMarker = if (form.formType == "default" || form.formName.isBlank()) {
                        "【精灵:${form.petName}】"
                    } else {
                        "【精灵:${form.petName}|${form.formName}|${form.formType}】"
                    }
                    if (form.formName.isNotBlank() && seenPet.add(formMarker)) {
                        petEntries.add("${form.petName}·${form.formName}" to formMarker)
                    }
                    // 特性词（形态 trait.name 去重，对齐 Web buildLexicon）。
                    form.traitName?.takeIf { it.isNotBlank() }?.let { traitNames.add(it) }
                }

                // 魔法：仅已上线（isReleased，对齐 Web loadResonanceMagics 消费口径）。
                val magicNames = magics.filter { it.isReleased }.map { it.name }

                _resourceLexicon.value = ResourceLexicon(
                    petEntries = petEntries,
                    skillNames = skills.map { it.name },
                    magicNames = magicNames.distinct(),
                    traitNames = traitNames.distinct().sorted(),
                )
                Log.i(TAG, "资源词库加载完成: pets=${petEntries.size}, skills=${skills.size}, magics=${magicNames.size}")
            } catch (e: Exception) {
                Log.w(TAG, "资源词库加载失败(降级空词库): ${e.message}")
                _resourceLexicon.value = ResourceLexicon()
            }
        }
    }

    // ── 表单字段更新（状态驱动，富文本编辑器用） ──

    /** 更新标题。 */
    fun setTitle(title: String) {
        _uiState.value = _uiState.value.copy(title = title, error = null)
    }

    /** 更新摘要。 */
    fun setSummary(summary: String) {
        _uiState.value = _uiState.value.copy(summary = summary, error = null)
    }

    /** 更新正文（markdown 原文）。 */
    fun setContent(content: String) {
        _uiState.value = _uiState.value.copy(content = content, error = null)
    }

    /** 更新分类（0=攻略，1=专栏）。 */
    fun setCategory(category: Int) {
        _uiState.value = _uiState.value.copy(category = category)
    }

    /** 更新标签输入框文本。 */
    fun setTagInput(input: String) {
        _uiState.value = _uiState.value.copy(tagInput = input)
    }

    /** 将当前 tagInput 添加到标签列表（非空且不重复）。 */
    fun addTag() {
        val input = _uiState.value.tagInput.trim()
        if (input.isEmpty()) return
        val currentTags = _uiState.value.tags
        if (input in currentTags) return
        _uiState.value = _uiState.value.copy(
            tags = currentTags + input,
            tagInput = "",
        )
    }

    /** 从标签列表中移除指定标签。 */
    fun removeTag(tag: String) {
        _uiState.value = _uiState.value.copy(
            tags = _uiState.value.tags - tag,
        )
    }

    /** 添加快捷标签建议（已存在时忽略，对齐 Flutter 标签建议 chips）。 */
    fun addSuggestionTag(tag: String) {
        val currentTags = _uiState.value.tags
        if (tag in currentTags) return
        _uiState.value = _uiState.value.copy(tags = currentTags + tag)
    }

    // ── 保存 / 发布（表单驱动，简单编辑器用） ──

    /** 保存草稿（POST/PUT is_published=false）。 */
    fun saveDraft(
        title: String,
        summary: String,
        content: String,
        category: Int,
        tags: String,
        articleId: String? = null,
    ) {
        _uiState.value = _uiState.value.copy(
            title = title,
            summary = summary,
            content = content,
            category = category,
            tags = parseTags(tags),
            articleId = articleId,
            isSubmitting = true,
            error = null,
        )
        submit(isPublished = false)
    }

    /** 发布文章（POST/PUT is_published=true）。 */
    fun publish(
        title: String,
        summary: String,
        content: String,
        category: Int,
        tags: String,
        articleId: String? = null,
    ) {
        val state = _uiState.value
        if (title.isBlank()) {
            _uiState.value = state.copy(error = "标题不能为空")
            return
        }
        if (content.isBlank()) {
            _uiState.value = state.copy(error = "正文不能为空")
            return
        }
        _uiState.value = state.copy(
            title = title,
            summary = summary,
            content = content,
            category = category,
            tags = parseTags(tags),
            articleId = articleId,
            isSubmitting = true,
            error = null,
        )
        submit(isPublished = true)
    }

    /** 发布文章（状态驱动，富文本编辑器用；校验标题和正文不为空）。 */
    fun publish() {
        val state = _uiState.value
        if (state.title.isBlank()) {
            _uiState.value = state.copy(error = "标题不能为空")
            return
        }
        if (state.content.isBlank()) {
            _uiState.value = state.copy(error = "正文不能为空")
            return
        }
        _uiState.value = state.copy(isSubmitting = true, error = null)
        submit(isPublished = true)
    }

    /** 消费成功提示（UI 展示 SnackBar 后调用）。 */
    fun consumeSuccessMessage() {
        _uiState.value = _uiState.value.copy(successMessage = null, coinRewardAwarded = null)
    }

    // ── 重置 ──

    /** 重置编辑器状态（清空所有字段）。 */
    fun reset() {
        _uiState.value = UiState()
    }

    // ── 内部提交 ──

    /** 统一提交：按 [isPublished] 调 POST（新建）或 PUT（编辑）。 */
    private fun submit(isPublished: Boolean) {
        val state = _uiState.value
        viewModelScope.launch {
            try {
                val token = authRepository.getAccessTokenValue()
                    ?: throw Exception("未登录，请先登录后再操作")
                val body = buildBody(state, isPublished)
                val resp = if (state.articleId != null) {
                    articleRepository.updateArticle(state.articleId!!, body, token)
                } else {
                    articleRepository.createArticle(body, token)
                }
                // 发布内容奖励：创建即发布/草稿转发布时服务端返回 coin_reward.awarded（>0 弹提示）。
                val awarded = resp.getAsJsonObjectOrNull("coin_reward")
                    ?.getIntOr("awarded", 0)
                    ?.takeIf { it > 0 }
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    isSubmitted = true,
                    successMessage = if (isPublished) "发布成功" else "草稿已保存",
                    coinRewardAwarded = awarded,
                )
                Log.i(TAG, "文章${if (isPublished) "发布" else "保存草稿"}成功")
            } catch (e: Exception) {
                Log.e(TAG, "提交失败: $e")
                _uiState.value = _uiState.value.copy(
                    isSubmitting = false,
                    error = e.message ?: if (isPublished) "发布失败" else "保存失败",
                )
            }
        }
    }

    /** 构建请求体（契约：title/summary/content_json/category/tags/is_published）。 */
    private fun buildBody(state: UiState, isPublished: Boolean): JsonObject = JsonObject().apply {
        addProperty("title", state.title.trim())
        // autoSummary（B4-5，对齐 Web autoSummary）：摘要留空且正文非空 → 剥标记纯文本前 120 字符 + …。
        val summary = state.summary.trim().ifBlank {
            state.content.trim().takeIf { it.isNotEmpty() }?.let(::autoSummary).orEmpty()
        }
        addProperty("summary", summary)
        add("content_json", markdownToDelta(state.content))
        addProperty("category", if (state.category == 0) "guide" else "column")
        addProperty("is_published", isPublished)
        val tagsArr = JsonArray()
        state.tags.distinct().forEach { tagsArr.add(it) }
        add("tags", tagsArr)
    }

    /**
     * 自动摘要（B4-5，对齐 Web autoSummary）：markdown 剥块前缀/标记/【…】引用为纯文本，
     * 压缩空白后取前 120 字符 + `…`（对齐 Web deltaToPlainText 压缩取 120 口径）。
     */
    private fun autoSummary(content: String): String {
        val plain = content
            .replace(Regex("【[^】]*】"), "")
            .replace(Regex("^#{1,6} ", setOf(kotlin.text.RegexOption.MULTILINE)), "")
            .replace(Regex("^[-*>] ", setOf(kotlin.text.RegexOption.MULTILINE)), "")
            .replace(Regex("\\*\\*|~~|\\+\\+|`"), "")
            .replace(Regex("\\s+"), " ")
            .trim()
        if (plain.isEmpty()) return ""
        return if (plain.length > 120) plain.take(120) + "…" else plain
    }

    /** 解析逗号/顿号/空白分隔的标签字符串为列表。 */
    private fun parseTags(raw: String): List<String> =
        raw.split(Regex("[,，、\\s]+")).map { it.trim() }.filter { it.isNotEmpty() }

    // ─────────────────────────────────────────────
    // Markdown ↔ Quill Delta 转换（对齐 Flutter ArticleContentConverter）
    // ─────────────────────────────────────────────

    /**
     * markdown → Delta（`{"ops":[...]}`）。
     *
     * 复用 [MarkdownBlockSplitter] 按块转换：段落/标题(1-4)/有序无序列表/引用/代码块/表格/分隔线。
     * 行内格式（**加粗**、*斜体*、链接）暂未解析为 Delta attributes，
     * 保留为普通文本（[TODO-delta]：后续接入行内解析后转换）。
     */
    /**
     * markdown → Delta 编码：B4-8 实现下沉 :core:ui [MarkdownDelta] 共享
     * （文章编辑器 + 队伍描述发布编码双消费），此处保留私有转发以最小化调用点 diff。
     */
    private fun markdownToDelta(markdown: String): JsonObject =
        MarkdownDelta.markdownToDelta(markdown)

    /**
     * Delta → markdown（编辑回填用）。
     *
     * 兼容 `{"ops":[...]}` 与 `[...]` 两种结构；content_json 为字符串时视为历史纯文本直接返回。
     * 行内格式（bold/italic/link 等 attributes）暂不还原为 markdown 标记（[TODO-delta]）。
     */
    private fun deltaToMarkdown(contentJson: JsonElement?): String {
        if (contentJson == null || contentJson.isJsonNull) return ""
        // 历史纯文本（content_json 为 JSON 字符串字面量）→ 直接返回。
        if (contentJson.isJsonPrimitive && contentJson.asJsonPrimitive.isString) {
            return contentJson.asString
        }
        val ops: JsonArray = when {
            contentJson.isJsonObject && contentJson.asJsonObject.has("ops") ->
                contentJson.asJsonObject.get("ops")?.takeIf { it.isJsonArray }?.asJsonArray
            contentJson.isJsonArray -> contentJson.asJsonArray
            else -> null
        } ?: return ""

        val sb = StringBuilder()
        for (op in ops) {
            if (!op.isJsonObject) continue
            val obj = op.asJsonObject
            val insert = obj.get("insert") ?: continue
            if (!insert.isJsonPrimitive || !insert.asJsonPrimitive.isString) continue
            val attrs = obj.getAsJsonObjectOrNull("attributes")
            val header = attrs?.get("header")
                ?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asInt
            val list = attrs?.get("list")
                ?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString
            val isQuote = attrs?.get("blockquote")
                ?.takeIf { it.isJsonPrimitive }?.asBoolean == true
            val isCode = attrs?.get("code-block")
                ?.takeIf { it.isJsonPrimitive }?.asBoolean == true
            val tableType = attrs?.get("table")
                ?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString
            val isDivider = attrs?.get("divider")
                ?.takeIf { it.isJsonPrimitive }?.asBoolean == true

            val raw = insert.asString
            when {
                isCode -> {
                    // 代码块：去除首尾换行，围栏包裹。
                    sb.append("```\n").append(raw.trim('\n')).append("\n```\n")
                }
                tableType != null -> {
                    // 表格行：分隔行跳过，数据行原样输出。
                    raw.trim('\n').split("\n").forEach { line ->
                        if (!isTableSeparatorLine(line.trim())) sb.append(line).append("\n")
                    }
                }
                isDivider -> sb.append("---\n")
                else -> {
                    // 常规文本：逐行加块前缀（末尾空段跳过）。
                    val lines = raw.split("\n")
                    for ((i, line) in lines.withIndex()) {
                        if (i == lines.size - 1 && line.isEmpty()) continue
                        val formatted = when {
                            header != null && header in 1..4 -> "#".repeat(header) + " " + line
                            list == "bullet" -> "- " + line
                            list == "ordered" -> "1. " + line
                            isQuote -> "> " + line
                            else -> line
                        }
                        sb.append(formatted).append("\n")
                    }
                }
            }
        }
        return sb.toString().trimEnd('\n')
    }

    /** 表格分隔行判定（`|---|` 所有单元格为 `-` 串）。 */
    private fun isTableSeparatorLine(line: String): Boolean {
        val cells = line.trim().trim('|').split("|")
        return cells.size >= 1 && cells.all { it.trim().matches(TABLE_SEP_REGEX) }
    }

    // ── JsonObject 安全读取辅助 ──

    private fun JsonObject.getAsJsonObjectOrNull(key: String): JsonObject? =
        if (has(key) && get(key).isJsonObject) getAsJsonObject(key) else null

    private fun JsonObject.getAsJsonArrayOrNull(key: String): JsonArray? =
        if (has(key) && get(key).isJsonArray) getAsJsonArray(key) else null

    private fun JsonObject.getStringOr(key: String, default: String): String =
        if (has(key) && !get(key).isJsonNull && get(key).isJsonPrimitive) get(key).asString else default

    private fun JsonObject.getIntOr(key: String, default: Int): Int =
        if (has(key) && !get(key).isJsonNull) runCatching { get(key).asInt }.getOrDefault(default) else default
}
