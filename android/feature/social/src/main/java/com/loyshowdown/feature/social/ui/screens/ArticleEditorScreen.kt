package com.loyshowdown.feature.social.ui.screens

import android.util.Log
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.FormatBold
import androidx.compose.material.icons.filled.FormatItalic
import androidx.compose.material.icons.filled.FormatListBulleted
import androidx.compose.material.icons.filled.FormatQuote
import androidx.compose.material.icons.filled.FormatStrikethrough
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Title
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.loyshowdown.feature.social.R
import androidx.navigation.NavController
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.social.viewmodel.ArticleEditorViewModel
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.LoyCardVariant
import com.loyshowdown.core.ui.components.LoyTextField
import com.loyshowdown.core.ui.components.MarkdownBlockEditor
import com.loyshowdown.core.ui.components.rememberMarkdownBlockEditorState
import com.loyshowdown.core.ui.components.ArticleResourcePanel
import com.loyshowdown.core.ui.components.EditorToolbarButton
import com.loyshowdown.core.ui.components.EditorToolbarDivider
import com.loyshowdown.core.ui.components.MarkdownLinkInsertDialog
import com.loyshowdown.core.ui.components.ResourceLexiconData
import com.loyshowdown.core.ui.components.buildResourceTabs
import com.loyshowdown.core.ui.components.LexiconEntry
import com.loyshowdown.core.ui.components.ResourcePanelTab
import com.loyshowdown.core.ui.components.loyCardShadow

/**
 * 文章编辑器（对齐 Flutter article_editor_page，2026-08-23 接入真实服务端契约）。
 *
 * 创建新文章或编辑已有文章：标题/摘要/分类/正文(markdown)/标签 + 快捷标签建议。
 *
 * 实际实现效果（2026-08-23）：
 * - 编辑模式回填：articleId → GET /social/articles/{id} → content_json→markdown 回填表单
 * - 保存/发布：POST/PUT /social/articles，契约 content_json（markdown→Delta）/
 *   category 枚举（guide/column）/tags 数组/is_published（数据经 ArticleEditorViewModel）
 * - 发布成功弹「发布成功 + 洛奕币奖励」提示后返回（coin_reward.awarded）
 * - 快捷标签建议：kArticleDefaultTags chips 点击添加（对齐 Flutter _TagSuggestions）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ArticleEditorScreen(
    articleId: String? = null,
    navController: NavController,
    viewModel: ArticleEditorViewModel = hiltViewModel(),
) {
    Log.d("LoyShowdown", "ArticleEditorScreen 页面加载 articleId=$articleId")
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    // 表单区滚动源（供回到顶部浮球复用）
    val scrollState = rememberScrollState()
    val categories = listOf(
        R.string.article_edit_category_guide to stringResource(R.string.article_edit_category_guide),
        R.string.article_edit_category_column to stringResource(R.string.article_edit_category_column),
    )

    // ── 块级编辑器状态（B4-5：工具栏/资源面板经此作用于光标所在块） ──
    val editorState = rememberMarkdownBlockEditorState()
    var showLinkDialog by remember { mutableStateOf(false) }
    var showResourcePanel by remember { mutableStateOf(false) }
    val resourceLexicon by viewModel.resourceLexicon.collectAsStateWithLifecycle()

    // 资源词库（进入编辑器加载一次；失败降级空词库，属性/血脉静态仍可用）。
    LaunchedEffect(Unit) { viewModel.loadLexicon() }

    val snackbarHostState = remember { SnackbarHostState() }
    // LaunchedEffect 为 suspend 上下文（非 @Composable），字符串资源需经 context 获取。
    val context = androidx.compose.ui.platform.LocalContext.current

    // 编辑模式：加载已有文章（回填）。
    LaunchedEffect(articleId) {
        if (articleId != null) {
            Log.d("LoyShowdown", "[ArticleEditorScreen] 加载已有文章: $articleId")
            viewModel.loadArticle(articleId)
        }
    }

    // 显示错误信息
    LaunchedEffect(uiState.error) {
        uiState.error?.let {
            snackbarHostState.showSnackbar(it)
        }
    }

    // 提交成功：展示提示（含发布奖励 +N 洛奕币）后返回。
    LaunchedEffect(uiState.successMessage) {
        val msg = uiState.successMessage ?: return@LaunchedEffect
        val coin = uiState.coinRewardAwarded
        snackbarHostState.showSnackbar(
            if (coin != null) context.getString(R.string.article_edit_coin_reward_format, msg, coin) else msg,
        )
        viewModel.consumeSuccessMessage()
        navController.popBackStack()
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_article_editor" },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(scrollState = scrollState) },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_article_editor" },
                title = { Text(if (articleId == null) stringResource(R.string.article_edit_title_new) else stringResource(R.string.article_edit_title_edit)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
    ) { padding ->
        // ── 编辑回填失败双态（B4-5，对齐 Web loadErrorKind：失败不留可编辑空白表单）──
        if (uiState.loadErrorKind != null) {
            val notFound = uiState.loadErrorKind == "not_found"
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Text(
                    text = stringResource(
                        if (notFound) R.string.article_edit_error_not_found else R.string.article_edit_error_failed,
                    ),
                    style = MaterialTheme.typography.bodyMedium,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Md))
                if (notFound) {
                    Button(onClick = { navController.popBackStack() }) {
                        Text(stringResource(R.string.article_edit_error_back))
                    }
                } else {
                    Button(onClick = { articleId?.let { viewModel.loadArticle(it) } }) {
                        Text(stringResource(R.string.article_edit_error_retry))
                    }
                }
            }
        } else {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // 编辑模式加载中：顶部细进度条。
            if (uiState.isLoading) {
                LinearProgressIndicator(
                    modifier = Modifier.fillMaxWidth(),
                    color = LoyThemeColors.Primary,
                )
            }

            // 表单字段区：一屏，超高时内部可滚（对齐 Flutter _EditorBody SingleChildScrollView）
            Column(
                modifier = Modifier
                    .weight(1f)
                    .verticalScroll(scrollState)
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
            ) {
                // ── 标题 ──
                Text(
                    text = stringResource(R.string.article_edit_label_title),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                // 卡壳收编（B54 W1）：M3 Card(elevation 0) + loyCardShadow(Xl) ≡ LoyCard(Elevated)；
                // contentPadding=0 保持「输入框铺满卡内」的既有形态。
                LoyCard(
                    variant = LoyCardVariant.Elevated,
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    contentPadding = PaddingValues(0.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    // 基座输入框（B54 W1）：裸 OutlinedTextField 56dp → 40dp / 令牌描边
                    LoyTextField(
                        value = uiState.title,
                        onValueChange = viewModel::setTitle,
                        placeholder = stringResource(R.string.article_edit_placeholder_title),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                Spacer(Modifier.height(Tokens.Spacing.Md))

                // ── 分类 ──
                Text(
                    text = stringResource(R.string.article_edit_label_category),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                // 卡壳收编（B54 W1）：M3 Card(elevation 0) + loyCardShadow(Xl) ≡ LoyCard(Elevated)；
                // contentPadding=0 保持「输入框铺满卡内」的既有形态。
                LoyCard(
                    variant = LoyCardVariant.Elevated,
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    contentPadding = PaddingValues(0.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(Tokens.Spacing.Md),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                    ) {
                        categories.forEachIndexed { index, (_, label) ->
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .clip(RoundedCornerShape(Tokens.Radius.Sm))
                                    .background(
                                        if (uiState.category == index) LoyThemeColors.PrimarySoft
                                        else LoyThemeColors.SurfaceSecondary,
                                    )
                                    .border(
                                        width = 1.5.dp,
                                        color = if (uiState.category == index) LoyThemeColors.Primary
                                        else LoyThemeColors.Divider,
                                        shape = RoundedCornerShape(Tokens.Radius.Sm),
                                    )
                                    .clickable { viewModel.setCategory(index) }
                                    .padding(vertical = Tokens.Spacing.Sm),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = label,
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = if (uiState.category == index) FontWeight.SemiBold else FontWeight.Normal,
                                    color = if (uiState.category == index) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
                                )
                            }
                        }
                    }
                }

                Spacer(Modifier.height(Tokens.Spacing.Md))

                // ── 摘要 ──
                Text(
                    text = stringResource(R.string.article_edit_label_summary),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                // 卡壳收编（B54 W1）：M3 Card(elevation 0) + loyCardShadow(Xl) ≡ LoyCard(Elevated)；
                // contentPadding=0 保持「输入框铺满卡内」的既有形态。
                LoyCard(
                    variant = LoyCardVariant.Elevated,
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    contentPadding = PaddingValues(0.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    LoyTextField(
                        value = uiState.summary,
                        onValueChange = viewModel::setSummary,
                        placeholder = stringResource(R.string.article_edit_placeholder_summary),
                        singleLine = false,
                        minLines = 2,
                        maxLines = 3,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                Spacer(Modifier.height(Tokens.Spacing.Md))

                // ── 标签 ──
                Text(
                    text = stringResource(R.string.article_edit_label_tags),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextSecondary,
                )
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                // 卡壳收编（B54 W1）：M3 Card(elevation 0) + loyCardShadow(Xl) ≡ LoyCard(Elevated)；
                // contentPadding=0 保持「输入框铺满卡内」的既有形态。
                LoyCard(
                    variant = LoyCardVariant.Elevated,
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    contentPadding = PaddingValues(0.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
                        // 已添加标签 chips（可移除）。
                        if (uiState.tags.isNotEmpty()) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                            ) {
                                uiState.tags.forEach { tag ->
                                    InputChip(
                                        selected = false,
                                        onClick = {},
                                        label = { Text(tag) },
                                        trailingIcon = {
                                            IconButton(
                                                onClick = { viewModel.removeTag(tag) },
                                                modifier = Modifier.size(18.dp),
                                            ) {
                                                Icon(
                                                    Icons.Filled.Close,
                                                    contentDescription = stringResource(R.string.article_edit_remove_tag_format, tag),
                                                    modifier = Modifier.size(14.dp),
                                                )
                                            }
                                        },
                                        shape = RoundedCornerShape(Tokens.Radius.Chip),
                                        colors = InputChipDefaults.inputChipColors(
                                            containerColor = LoyThemeColors.PrimarySoft,
                                            labelColor = LoyThemeColors.Primary,
                                        ),
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        // 标签输入（B54 W1 回填）：基座输入框已补 keyboardOptions/actions + trailingIcon 槽位
                        LoyTextField(
                            value = uiState.tagInput,
                            onValueChange = { input ->
                                if (input.endsWith(",") || input.endsWith("\n")) {
                                    val candidate = input.dropLast(1).trim()
                                    if (candidate.isNotEmpty()) {
                                        viewModel.setTagInput(candidate)
                                        viewModel.addTag()
                                    } else {
                                        viewModel.setTagInput("")
                                    }
                                } else {
                                    viewModel.setTagInput(input)
                                }
                            },
                            placeholder = stringResource(R.string.article_edit_placeholder_tag_input),
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                            keyboardActions = KeyboardActions(onDone = { viewModel.addTag() }),
                            trailingIcon = {
                                if (uiState.tagInput.isNotBlank()) {
                                    IconButton(onClick = { viewModel.addTag() }) {
                                        Icon(
                                            Icons.Filled.Add,
                                            contentDescription = stringResource(R.string.article_edit_add_tag),
                                            tint = LoyThemeColors.Primary,
                                        )
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                        // 快捷标签建议（对齐 Flutter _TagSuggestions：点击添加到标签列表）。
                        if (ArticleEditorViewModel.kArticleDefaultTags.isNotEmpty()) {
                            Spacer(Modifier.height(Tokens.Spacing.Xs))
                            LazyRow(
                                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                            ) {
                                items(ArticleEditorViewModel.kArticleDefaultTags) { suggestion ->
                                    SuggestionTagChip(
                                        label = suggestion,
                                        selected = suggestion in uiState.tags,
                                        onClick = { viewModel.addSuggestionTag(suggestion) },
                                    )
                                }
                            }
                        }
                    }
                }

                Spacer(Modifier.height(Tokens.Spacing.Md))

                // ── 正文 ──
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = stringResource(R.string.article_edit_label_content),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                        modifier = Modifier.weight(1f),
                    )
                    if (uiState.content.isNotBlank()) {
                        Text(
                            text = stringResource(R.string.article_edit_word_count_format, uiState.content.length),
                            style = MaterialTheme.typography.labelSmall,
                            color = LoyThemeColors.TextTertiary,
                        )
                    }
                }
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                // 卡壳收编（B54 W1）：M3 Card(elevation 0) + loyCardShadow(Xl) ≡ LoyCard(Elevated)；
                // contentPadding=0 保持「输入框铺满卡内」的既有形态。
                LoyCard(
                    variant = LoyCardVariant.Elevated,
                    shape = RoundedCornerShape(Tokens.Radius.Xl),
                    contentPadding = PaddingValues(0.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    // ── 格式工具栏（B4-5 自 ArticleContentEditorScreen 迁入并修正语法参数：
                    //    加粗 ** / 斜体 *，对齐 Web mdToDelta 逐字语法）──
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            // 10 个格式钮在窄屏放不下，横向滚动保证「资源」等尾部钮可达。
                            .horizontalScroll(rememberScrollState())
                            .clip(RoundedCornerShape(topStart = Tokens.Radius.Ctrl, topEnd = Tokens.Radius.Ctrl))
                            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f))
                            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
                        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        EditorToolbarButton(Icons.Filled.Title, "H1") { editorState.toggleLinePrefix("# ") }
                        EditorToolbarButton(Icons.Filled.Title, "H2") { editorState.toggleLinePrefix("## ") }
                        EditorToolbarButton(Icons.Filled.FormatListBulleted, "•") { editorState.toggleLinePrefix("- ") }
                        EditorToolbarButton(Icons.Filled.FormatQuote, "❝") { editorState.toggleLinePrefix("> ") }
                        EditorToolbarDivider()
                        EditorToolbarButton(Icons.Filled.FormatBold, "B") { editorState.toggleWrap("**") }
                        EditorToolbarButton(Icons.Filled.FormatItalic, "I") { editorState.toggleWrap("*") }
                        EditorToolbarButton(Icons.Filled.FormatStrikethrough, "S") { editorState.toggleWrap("~~") }
                        EditorToolbarDivider()
                        EditorToolbarButton(Icons.Filled.Link, "🔗") { showLinkDialog = true }
                        EditorToolbarButton(Icons.Filled.Add, "资源") { showResourcePanel = !showResourcePanel }
                    }
                    // ── 资源引用面板（B4-5：六类词库，点击插入引用标记到光标处）──
                    if (showResourcePanel) {
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        ArticleResourcePanel(
                            tabs = buildResourceTabs(
                                lexicon = ResourceLexiconData(
                                    petEntries = resourceLexicon.petEntries,
                                    skillNames = resourceLexicon.skillNames,
                                    magicNames = resourceLexicon.magicNames,
                                    traitNames = resourceLexicon.traitNames,
                                ),
                                editorState = editorState,
                            ),
                        )
                    }
                    MarkdownBlockEditor(
                        fullText = uiState.content,
                        onFullTextChange = { viewModel.setContent(it) },
                        state = editorState,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 300.dp)
                            .clip(
                                RoundedCornerShape(
                                    bottomStart = Tokens.Radius.Ctrl,
                                    bottomEnd = Tokens.Radius.Ctrl,
                                )
                            )
                            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.15f)),
                    )
                }
                // ── 资源引用面板（B4-5：六类词库，点击插入引用标记到光标处）──
                if (showResourcePanel) {
                    Spacer(Modifier.height(Tokens.Spacing.Xs))
                    ArticleResourcePanel(
                        tabs = buildResourceTabs(
                            lexicon = ResourceLexiconData(
                                petEntries = resourceLexicon.petEntries,
                                skillNames = resourceLexicon.skillNames,
                                magicNames = resourceLexicon.magicNames,
                                traitNames = resourceLexicon.traitNames,
                            ),
                            editorState = editorState,
                        ),
                    )
                }

                Spacer(Modifier.height(Tokens.Spacing.Lg))
            }

            // 底部固定：保存草稿 / 发布（对齐 Flutter _BottomActionBar：分隔线 + pill 按钮行）。
            HorizontalDivider(thickness = 1.dp, color = LoyThemeColors.Divider)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedButton(
                    onClick = {
                        viewModel.saveDraft(
                            title = uiState.title,
                            summary = uiState.summary,
                            content = uiState.content,
                            category = uiState.category,
                            tags = uiState.tags.joinToString(","),
                            articleId = articleId,
                        )
                    },
                    enabled = uiState.title.isNotBlank() && !uiState.isSubmitting && !uiState.isLoading,
                    modifier = Modifier
                        .weight(1f)
                        .height(48.dp),
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                ) {
                    Text(stringResource(R.string.article_edit_save_draft))
                }
                Spacer(Modifier.width(Tokens.Spacing.Md))
                Button(
                    onClick = {
                        viewModel.publish(
                            title = uiState.title,
                            summary = uiState.summary,
                            content = uiState.content,
                            category = uiState.category,
                            tags = uiState.tags.joinToString(","),
                            articleId = articleId,
                        )
                    },
                    enabled = uiState.title.isNotBlank() && uiState.content.isNotBlank() && !uiState.isSubmitting && !uiState.isLoading,
                    modifier = Modifier
                        .weight(2f)
                        .height(48.dp),
                    shape = RoundedCornerShape(Tokens.Radius.Pill),
                ) {
                    if (uiState.isSubmitting) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(20.dp),
                            strokeWidth = 2.dp,
                            color = MaterialTheme.colorScheme.onPrimary,
                        )
                    } else {
                        Text(stringResource(R.string.article_edit_publish), fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
        }
    }

    // 链接插入对话框（B4-5 对齐 Web linkDraft；B4-8 共享件下沉 :core:ui，文章/队伍描述双消费）。
    if (showLinkDialog) {
        MarkdownLinkInsertDialog(
            editorState = editorState,
            onDismiss = { showLinkDialog = false },
        )
    }
}

/** 快捷标签建议胶囊（对齐 Flutter _TagSuggestions chip：未选中灰底 + 选中品牌淡底）。 */
@Composable
private fun SuggestionTagChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Pill))
            .background(
                if (selected) LoyThemeColors.PrimarySoft else LoyThemeColors.SurfaceSecondary,
            )
            .border(
                width = 1.dp,
                color = if (selected) LoyThemeColors.Primary else LoyThemeColors.Divider,
                shape = RoundedCornerShape(Tokens.Radius.Pill),
            )
            .clickable(onClick = onClick)
            .padding(horizontal = Tokens.Spacing.Md, vertical = Tokens.Spacing.Xs),
    ) {
        Text(
            text = "#$label",
            style = MaterialTheme.typography.labelSmall,
            color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
        )
    }
}

/** 工具栏分组竖分隔线 / 工具栏图标按钮 / 资源面板 6 Tab 数据：
 * B4-8 已下沉 :core:ui（MarkdownEditorShared.kt），文章编辑器与队伍描述编辑器共享。 */
