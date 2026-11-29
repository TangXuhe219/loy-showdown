package com.loyshowdown.feature.social.ui.screens

import android.util.Log
import androidx.compose.foundation.background
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.social.R
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChatBubbleOutline
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.RemoveRedEye
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.google.gson.JsonObject
import com.loyshowdown.core.ui.components.AuthorAvatar
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.DisplayTagChip
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.LoyFilterPill
import com.loyshowdown.core.ui.components.LoySearchField
import com.loyshowdown.core.ui.components.MarkdownPlainText
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.common.utils.formatIsoTime
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.social.viewmodel.ArticleZoneViewModel

/**
 * 文章专区（对齐 Flutter article_zone_page，2026-08-23 接入真实服务端契约）。
 *
 * 视觉规范（对齐 Flutter）：
 * - 搜索栏：pill 圆角 + surface 底 + hairline 边框 + focused 品牌 1.5 边框（对齐 Flutter _SearchBar）
 * - 分类筛选：[ArticleFilterChip] 胶囊（选中=品牌淡底+品牌字+品牌边框；未选中=灰底+弱灰字，对齐 Flutter _FilterChip）
 * - 热门标签（仅无分类筛选时展示）：kArticleDefaultTags Wrap，点击切换 tag 筛选（对齐 Flutter _FilterSection）
 * - 当前标签指示器：「标签:#x」+ ✕ 清除（品牌色，对齐 Flutter）
 * - 文章列表卡：[ArticleRow] HarmonyUtilityCard 模式（白底 16dp 圆角 + 右下中性阴影 + 0 elevation）
 * - 下拉刷新：PullToRefreshBox（对齐 Flutter RefreshIndicator）
 * - 空态双动作：有筛选时「清除筛选 + 写文章」，无筛选时仅「写文章」（对齐 Flutter 空态动作切换）
 *
 * 数据经 ArticleZoneViewModel → ArticleRepository → GET /social/articles 加载。
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ArticleZoneScreen(
    navController: NavController,
    viewModel: ArticleZoneViewModel = hiltViewModel(),
) {
    Log.d("LoyShowdown", "[ArticleZoneScreen] 页面加载")
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    // 文章列表滚动源（供回到顶部浮球复用）
    val listState = rememberLazyListState()
    val categories = listOf(
        stringResource(R.string.article_category_all),
        stringResource(R.string.article_category_guide),
        stringResource(R.string.article_category_column),
        stringResource(R.string.article_category_mechanics),
    )

    LaunchedEffect(uiState.searchQuery) {
        Log.d("LoyShowdown", "[ArticleZoneScreen] 搜索查询: ${uiState.searchQuery}")
    }

    LaunchedEffect(uiState.selectedCategory) {
        Log.d("LoyShowdown", "[ArticleZoneScreen] 分类选择: ${categories.getOrNull(uiState.selectedCategory) ?: "未知"}")
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_article_zone" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_article_zone" },
                title = { Text(stringResource(R.string.article_title)) },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        floatingActionButton = {
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab，与写文章 FAB 同行）
            Row(
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BackToTopFab(listState = listState)
                // 对齐 Flutter FloatingActionButton（笔图标，跳转编辑器页）。
                FloatingActionButton(
                    onClick = { navController.navigate("article_editor") },
                    containerColor = LoyThemeColors.Primary,
                ) {
                    Icon(Icons.Default.Edit, contentDescription = stringResource(R.string.article_write))
                }
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier.fillMaxSize().padding(padding),
        ) {
            // 搜索栏（B54 W1）：裸 OutlinedTextField 自拼 pill + focus 主色 + 清除钮
            // ≡ 基座 LoySearchField（40dp / pill / 令牌描边 / 内置清除），删掉一套自涂配色。
            LoySearchField(
                value = uiState.searchQuery,
                onValueChange = viewModel::setSearch,
                hint = stringResource(R.string.article_search_placeholder),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(
                        start = Tokens.Spacing.Lg,
                        end = Tokens.Spacing.Lg,
                        top = Tokens.Spacing.Sm,
                    ),
            )

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 分类筛选 + 热门标签 + 当前标签指示器（对齐 Flutter _FilterSection）。
            ArticleFilterSection(
                selectedCategory = uiState.selectedCategory,
                selectedTag = uiState.selectedTag,
                onCategorySelected = viewModel::setCategory,
                onTagSelected = viewModel::setTag,
            )

            when {
                uiState.isLoading -> SkeletonListRows(modifier = Modifier.fillMaxSize())

                uiState.error != null -> EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = stringResource(R.string.article_load_failed),
                    subtitle = uiState.error,
                    actionLabel = stringResource(R.string.article_retry),
                    onAction = viewModel::loadArticles,
                    modifier = Modifier.fillMaxSize(),
                )

                uiState.articles.isEmpty() -> EmptyState(
                    icon = Icons.Filled.Edit,
                    title = stringResource(R.string.article_empty),
                    subtitle = if (uiState.hasActiveFilter) {
                        stringResource(R.string.article_empty_no_match)
                    } else {
                        stringResource(R.string.article_empty_no_published)
                    },
                    // 空态双动作（对齐 Flutter 空态动作切换）：有筛选时「清除筛选」+「写文章」。
                    actionLabel = if (uiState.hasActiveFilter) stringResource(R.string.article_clear_filters) else stringResource(R.string.article_write),
                    onAction = if (uiState.hasActiveFilter) {
                        viewModel::clearFilters
                    } else {
                        { navController.navigate("article_editor") }
                    },
                    secondaryActionLabel = if (uiState.hasActiveFilter) stringResource(R.string.article_write) else null,
                    onSecondaryAction = if (uiState.hasActiveFilter) {
                        { navController.navigate("article_editor") }
                    } else {
                        null
                    },
                    modifier = Modifier.fillMaxSize(),
                )

                else -> PullToRefreshBox(
                    isRefreshing = uiState.isRefreshing,
                    onRefresh = { viewModel.loadArticles(asRefresh = true) },
                    modifier = Modifier.fillMaxSize(),
                ) {
                    LazyColumn(
                        state = listState,
                        // 对齐 Flutter ListView padding fromLTRB(16, 8, 16, …) + item bottom 12。
                        contentPadding = PaddingValues(
                            start = Tokens.Spacing.Lg,
                            end = Tokens.Spacing.Lg,
                            top = Tokens.Spacing.Sm,
                            bottom = Tokens.Spacing.Xl,
                        ),
                        verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Md),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        items(uiState.articles) { article ->
                            val id = article.str("id")
                            if (id.isEmpty()) return@items
                            ArticleRow(
                                article = article,
                                onClick = {
                                    Log.d("LoyShowdown", "[ArticleZoneScreen] 点击文章: id=$id")
                                    navController.navigate("article_detail/$id")
                                },
                                onAuthorClick = {
                                    val authorId = article.str("author_account_id")
                                    if (authorId.isNotEmpty()) {
                                        Log.d("LoyShowdown", "[ArticleZoneScreen] 点击作者: id=$authorId")
                                        navController.navigate("user_profile?userId=$authorId")
                                    }
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * 分类筛选 + 热门标签 + 当前标签指示器（对齐 Flutter _FilterSection）。
 *
 * - 分类切换：胶囊 chip（全部/攻略/专栏）
 * - 热门标签：仅无分类筛选时展示（kArticleDefaultTags Wrap），点击切换/取消
 * - 当前标签指示器：「标签:#x」+ ✕ 清除（品牌色）
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ArticleFilterSection(
    selectedCategory: Int,
    selectedTag: String?,
    onCategorySelected: (Int) -> Unit,
    onTagSelected: (String?) -> Unit,
) {
    val categories = listOf(
        stringResource(R.string.article_category_all),
        stringResource(R.string.article_category_guide),
        stringResource(R.string.article_category_column),
        stringResource(R.string.article_category_mechanics),
    )
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
        ) {
            categories.forEachIndexed { index, label ->
                // 药丸收编（B54 W1）：自绘 ArticleFilterChip → 基座 LoyFilterPill
                LoyFilterPill(
                    text = label,
                    selected = selectedCategory == index,
                    onClick = { onCategorySelected(index) },
                )
            }
        }

        // 热门标签（仅在无分类筛选时展示，避免与分类重复，对齐 Flutter）。
        if (selectedCategory == 0) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            FlowRow(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                ArticleZoneViewModel.kArticleDefaultTags.forEach { tag ->
                    // 药丸收编（B54 W1）：原 isSmall 收紧档取消，全站药丸同一 24dp 高度
                    LoyFilterPill(
                        text = "#$tag",
                        selected = selectedTag == tag,
                        onClick = {
                            // 点击同一标签再次点击取消筛选（对齐 Flutter onTagChanged 切换）。
                            onTagSelected(if (selectedTag == tag) null else tag)
                        },
                    )
                }
            }
        }

        // 当前标签筛选指示器（「标签:#x」+ ✕ 清除，品牌色）。
        if (selectedTag != null) {
            Spacer(Modifier.height(Tokens.Spacing.Xs))
            Row(
                modifier = Modifier.padding(horizontal = Tokens.Spacing.Lg),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.article_tag_indicator, selectedTag),
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.Primary,
                )
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Icon(
                    imageVector = Icons.Default.Clear,
                    contentDescription = stringResource(R.string.article_clear_tag),
                    tint = LoyThemeColors.Primary,
                    modifier = Modifier
                        .size(14.dp)
                        .clickable { onTagSelected(null) },
                )
            }
        }
    }
}

/**
 * 文章列表卡片（对齐 Flutter widgets/article_card.dart 的 ArticleCard）。
 *
 * HarmonyUtilityCard 模式：白底 16dp 圆角 + 右下中性阴影（0x1A000000）+ 0 elevation。
 * 内容自上而下：作者信息行（头像 32 + 用户名 + 相对时间）→ 分类标签 + 标题（titleSmall w600 单行）
 * → 摘要（bodyMedium 弱灰，最多 2 行）+ 标签 → 互动计数（点赞/评论/浏览，0 不显示数字）。
 * 作者行可点击（跳用户主页，对齐 Flutter ArticleCard.onAuthorTap）。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ArticleRow(
    article: JsonObject,
    onClick: () -> Unit,
    onAuthorClick: (() -> Unit)? = null,
) {
    val title = article.str("title").ifBlank { stringResource(R.string.article_no_title) }
    val summary = article.str("summary")
    val authorName = article.str("author_name").ifBlank { stringResource(R.string.article_anonymous) }
    val avatarUrl = article.strOrNull("author_avatar_url")
    val category = article.str("category")
    val createdAt = article.str("created_at")
    val tags = article.strArray("tags")

    Surface(
        onClick = onClick,
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl)),
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            // 作者信息行（对齐 Flutter ArticleCard 头部：头像 32 + 用户名 bodyMedium w500 + 时间 labelSmall 弱灰）。
            // 2026-08-23：作者行可点击跳用户主页（对齐 Flutter onAuthorTap）。
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = if (onAuthorClick != null) {
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Tokens.Radius.Sm))
                        .clickable(onClick = onAuthorClick)
                } else {
                    Modifier.fillMaxWidth()
                },
            ) {
                AuthorAvatar(avatarUrl = avatarUrl, name = authorName, size = 32.dp)
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = authorName,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.W500,
                        color = LoyThemeColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.height(Tokens.Spacing.Chip))
                    Text(
                        text = formatIsoTime(createdAt),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 分类标签 + 标题（对齐 Flutter ArticleCard 第 2 行：分类标签 + 标题 titleSmall w600 单行）。
            Row(verticalAlignment = Alignment.CenterVertically) {
                ArticleCategoryBadge(category = category)
                Spacer(Modifier.width(Tokens.Spacing.Xs))
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.W600,
                    color = LoyThemeColors.TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            }

            // 摘要 + 标签（对齐 Flutter _SummaryAndTags：摘要 bodyMedium 弱灰 2 行 + #标签灰底胶囊）。
            if (summary.isNotBlank() || tags.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Xs))
                Column(modifier = Modifier.fillMaxWidth()) {
                    if (summary.isNotBlank()) {
                        Text(
                            // 2026-11-03 B4-8（实机巡检 E6）：摘要含 markdown 标记时原样露出
                            // （实机可见「**评分**是全库技能的百分位排名，**合模比**是把…」）
                            // ⇒ 先剥标记再展示。同类修复已落首页文章卡（ShowdownHubScreen）；
                            // L2-010 全仓扫描：广告位摘要（运营文案无标记）与浮窗建议摘要
                            // （引擎产出）不涉及。
                            text = MarkdownPlainText.strip(summary),
                            style = MaterialTheme.typography.bodyMedium,
                            color = LoyThemeColors.TextSecondary,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (tags.isNotEmpty()) {
                        Spacer(Modifier.height(Tokens.Spacing.Xs))
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                        ) {
                            tags.take(3).forEach { tag ->
                                DisplayTagChip(label = tag)
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // 互动计数（对齐 Flutter ArticleCard _InteractionBar：点赞/评论/浏览，0 不显示数字，已赞高亮）。
            ArticleInteractionBar(
                likeCount = article.int("like_count"),
                commentCount = article.int("comment_count"),
                viewCount = article.int("view_count"),
                isLiked = article.bool("is_liked"),
            )
        }
    }
}

/**
 * 分类标签（对齐 Flutter ArticleCard._CategoryBadge）：
 * guide 攻略 = 品牌色淡底 + 品牌字；mechanics 机制百科 = 强调色淡底 + 强调字
 * （ADR-191 GEO 官方内容分区，色取 LoyThemeColors.Accent 强调语义，令牌复用）；
 * 其余（column 专栏）= 弱灰底 + 弱灰字。圆角 4dp。
 */
@Composable
internal fun ArticleCategoryBadge(category: String) {
    val color = when (category) {
        "guide" -> LoyThemeColors.Primary
        "mechanics" -> LoyThemeColors.Accent
        else -> LoyThemeColors.TextTertiary
    }
    val label = when (category) {
        "guide" -> stringResource(R.string.article_category_guide)
        "column" -> stringResource(R.string.article_category_column)
        "mechanics" -> stringResource(R.string.article_category_mechanics)
        else -> category
    }
    Box(
        modifier = Modifier
            .background(color.copy(alpha = 0.1f), RoundedCornerShape(Tokens.Radius.Sm))
            .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = color,
            fontWeight = FontWeight.W500,
        )
    }
}

/**
 * 分类筛选/标签胶囊 → 已由基座 `LoyFilterPill` 取代（B54 W1）。
 *
 * 原实现自绘 pill（Primary 10% 底 / 1.5dp 边框 / 两档 padding），与 `LoyFilterPill`
 * 规格重复；现全站统一 24dp 药丸，`isSmall` 收紧档取消（差异已登记于欠账清单 B54）。
 */

/**
 * 互动计数栏（对齐 Flutter ArticleCard._InteractionBar）：
 * 点赞（已赞品牌色高亮）/ 评论 / 浏览，图标 16dp 弱灰，计数 > 0 才显示数字（labelSmall 弱灰）。
 */
@Composable
private fun ArticleInteractionBar(
    likeCount: Int,
    commentCount: Int,
    viewCount: Int,
    isLiked: Boolean,
) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        // 点赞。
        Icon(
            imageVector = if (isLiked) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder,
            contentDescription = stringResource(R.string.article_like),
            tint = if (isLiked) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
            modifier = Modifier.size(16.dp),
        )
        if (likeCount > 0) {
            Spacer(Modifier.width(Tokens.Spacing.Chip))
            Text(
                text = "$likeCount",
                style = MaterialTheme.typography.labelSmall,
                color = if (isLiked) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
            )
        }

        Spacer(Modifier.width(Tokens.Spacing.Md))

        // 评论。
        Icon(
            imageVector = Icons.Filled.ChatBubbleOutline,
            contentDescription = stringResource(R.string.article_comment),
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(16.dp),
        )
        if (commentCount > 0) {
            Spacer(Modifier.width(Tokens.Spacing.Chip))
            Text(
                text = "$commentCount",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextTertiary,
            )
        }

        Spacer(Modifier.width(Tokens.Spacing.Md))

        // 浏览。
        Icon(
            imageVector = Icons.Filled.RemoveRedEye,
            contentDescription = stringResource(R.string.article_view),
            tint = LoyThemeColors.TextTertiary,
            modifier = Modifier.size(16.dp),
        )
        if (viewCount > 0) {
            Spacer(Modifier.width(Tokens.Spacing.Chip))
            Text(
                text = "$viewCount",
                style = MaterialTheme.typography.labelSmall,
                color = LoyThemeColors.TextTertiary,
            )
        }
    }
}

// ── JsonObject 安全读取辅助（与 UserProfileScreen 兜底风格一致） ──

/** 读取字符串字段，缺失/null 返回空串。 */
internal fun JsonObject.str(key: String): String =
    if (has(key) && !get(key).isJsonNull) runCatching { get(key).asString }.getOrDefault("") else ""

/** 读取字符串字段，缺失/null 返回 null。 */
internal fun JsonObject.strOrNull(key: String): String? =
    if (has(key) && !get(key).isJsonNull) runCatching { get(key).asString }.getOrNull() else null

/** 读取整数字段，缺失/null/解析失败返回 0。 */
internal fun JsonObject.int(key: String): Int =
    if (has(key) && !get(key).isJsonNull) runCatching { get(key).asInt }.getOrDefault(0) else 0

/** 读取布尔字段，缺失/null 返回 false。 */
internal fun JsonObject.bool(key: String): Boolean =
    if (has(key) && !get(key).isJsonNull) runCatching { get(key).asBoolean }.getOrDefault(false) else false

/** 读取字符串数组字段，缺失/null 返回空列表。 */
internal fun JsonObject.strArray(key: String): List<String> =
    if (has(key) && !get(key).isJsonNull && get(key).isJsonArray) {
        get(key).asJsonArray.mapNotNull { if (it.isJsonNull) null else runCatching { it.asString }.getOrNull() }
    } else {
        emptyList()
    }
