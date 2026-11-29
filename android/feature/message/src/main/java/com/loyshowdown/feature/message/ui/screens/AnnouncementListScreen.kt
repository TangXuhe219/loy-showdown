package com.loyshowdown.feature.message.ui.screens

import android.content.Intent
import com.loyshowdown.core.common.utils.formatIsoTime
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.outlined.Campaign
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.AnnouncementLevel
import com.loyshowdown.core.data.model.AnnouncementRecord
import com.loyshowdown.core.data.model.AnnouncementTag
import com.loyshowdown.core.data.model.AnnouncementTargetType
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.components.LoyCard
import com.loyshowdown.core.ui.components.LoyCardVariant
import com.loyshowdown.core.ui.components.LoyFilterPill
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import androidx.compose.ui.res.stringResource
import com.loyshowdown.feature.message.R
import com.loyshowdown.feature.message.viewmodel.AnnouncementViewModel

/**
 * 公告列表页。
 *
 * 实际实现效果（2026-08-23，Mock 链路接通真实服务端 GET /api/announcements，去除 7 条 Mock）：
 * - 公告卡片（对齐 Flutter _AnnouncementCard）：
 *   标签行 = 级别标签（info 灰 / warning 橙 / error 红）+ 目标类型标签（app 蓝 / pack 绿）
 *   + 关联版本标签（vX.Y.Z）+ 标题 + 自定义标签（tags）+ 正文（收起 2 行 / 展开全量）
 *   + 底部行「展开/收起」（正文超 2 行时显示）+ 发布时间 + 「查看详情」链接（url 跳转浏览器）
 * - 下拉刷新（PullToRefreshBox，对齐 Flutter RefreshIndicator）：重置到首页
 * - 分页加载（滚动接近底部自动 loadMore）+ footer（加载中 / 失败重试 / 「共 N 条」）
 * - 空状态「暂无更新公告」+ 错误状态重试
 *
 * ✅ 符合 L1-003（UI 零业务逻辑）
 * ✅ 符合 L1-007（令牌化 UI）
 * ✅ 符合 L1-010（LazyColumn 长列表）
 * ✅ 符合 L2-005~008（Compose 编码规范）
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AnnouncementListScreen(
    navController: NavController,
    viewModel: AnnouncementViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current

    // 滚动到接近底部时触发加载更多（对齐 Flutter _onScroll 距离底部 200px）。
    val listState = rememberLazyListState()
    val shouldLoadMore by remember {
        derivedStateOf {
            val lastVisible = listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            val totalItems = listState.layoutInfo.totalItemsCount
            lastVisible >= totalItems - 3
        }
    }
    LaunchedEffect(shouldLoadMore) {
        if (shouldLoadMore) viewModel.loadMoreAnnouncements()
    }

    Scaffold(
        modifier = Modifier.semantics { testTag = "scaffold_announcements" },
        topBar = {
            HarmonyTopBar(
                modifier = Modifier.semantics { testTag = "appbar_announcements" },
                title = { Text(stringResource(R.string.announcement_title)) },
                navigationIcon = {
                    IconButton(onClick = { navController.popBackStack() }) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = stringResource(R.string.back),
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab）
        floatingActionButton = { BackToTopFab(listState = listState) },
    ) { padding ->
        when {
            uiState.isLoading -> {
                SkeletonListRows(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                )
            }

            uiState.error != null && uiState.announcements.isEmpty() -> {
                EmptyState(
                    icon = Icons.Outlined.ErrorOutline,
                    title = stringResource(R.string.loading_failed),
                    subtitle = uiState.error ?: stringResource(R.string.announcement_unknown_error),
                    actionLabel = stringResource(R.string.retry),
                    onAction = { viewModel.loadAnnouncements() },
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                )
            }

            else -> {
                PullToRefreshBox(
                    isRefreshing = uiState.isRefreshing,
                    onRefresh = { viewModel.refreshAnnouncements() },
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                ) {
                    if (uiState.announcements.isEmpty()) {
                        // 空态也可下拉刷新（对齐 Flutter RefreshIndicator + ListView）
                        EmptyState(
                            icon = Icons.Outlined.Campaign,
                            title = stringResource(R.string.announcement_empty),
                            subtitle = stringResource(R.string.announcement_empty_subtitle),
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else {
                        LazyColumn(
                            state = listState,
                            contentPadding = PaddingValues(Tokens.Spacing.Md),
                            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                            modifier = Modifier.fillMaxSize(),
                        ) {
                            // 标签筛选行（2026-09-28 公告标签化批；无标签数据时整行不渲染）
                            if (uiState.availableTags.isNotEmpty()) {
                                item(key = "tag_filter") {
                                    AnnouncementTagFilterRow(
                                        availableTags = uiState.availableTags,
                                        activeTag = uiState.activeTag,
                                        onSelect = { viewModel.selectTag(it) },
                                    )
                                }
                            }
                            if (uiState.filteredAnnouncements.isEmpty()) {
                                // 筛选无命中（有公告但当前标签下为空）
                                item(key = "filter_empty") {
                                    Text(
                                        text = stringResource(R.string.announcement_filter_empty),
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Spacing.Xl),
                                    )
                                }
                            }
                            items(uiState.filteredAnnouncements, key = { it.id }) { announcement ->
                                AnnouncementCard(
                                    announcement = announcement,
                                    isExpanded = announcement.id in uiState.expandedIds,
                                    onToggle = { viewModel.toggleExpand(announcement.id) },
                                    onOpenUrl = { url ->
                                        runCatching {
                                            context.startActivity(
                                                Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)),
                                            )
                                        }
                                    },
                                    visibleItems = uiState.visibleItemsOf(announcement),
                                )
                            }
                            // footer：加载中 / 失败重试 / 无更多「共 N 条」
                            item(key = "footer") {
                                ListFooter(
                                    isLoadingMore = uiState.isLoadingMore,
                                    error = if (uiState.error != null && uiState.announcements.isNotEmpty()) uiState.error else null,
                                    hasMore = uiState.hasMore,
                                    total = uiState.total,
                                    onRetry = { viewModel.loadMoreAnnouncements() },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/** 列表 footer（对齐 Flutter _ListFooter：loading / error / 「共 N 条」）。 */
@Composable
private fun ListFooter(
    isLoadingMore: Boolean,
    error: String?,
    hasMore: Boolean,
    total: Int,
    onRetry: () -> Unit,
) {
    when {
        isLoadingMore -> {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Lg),
                contentAlignment = Alignment.Center,
            ) {
                CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.5.dp)
            }
        }
        error != null -> {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Md),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = error,
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.Error,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                )
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                OutlinedButton(onClick = onRetry) {
                    Text(stringResource(R.string.retry))
                }
            }
        }
        !hasMore -> {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = Tokens.Spacing.Lg),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = stringResource(R.string.announcement_footer_count, total),
                    style = MaterialTheme.typography.bodySmall,
                    color = LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

/**
 * 单条公告卡片（对齐 Flutter _AnnouncementCard）：
 * 级别标签 + 目标类型标签 + 版本标签 → 标题 → 正文（条目化 / 整段；收起/展开）→
 * 底部行「展开/收起」+ 发布时间 + 「查看详情」链接。
 * [visibleItems] = 当前筛选下应显示的条目（2026-09-29 条目级标签批）；
 * 空列表 = 旧形态公告（整段渲染）。
 */
@Composable
private fun AnnouncementCard(
    announcement: AnnouncementRecord,
    isExpanded: Boolean,
    onToggle: () -> Unit,
    onOpenUrl: (String) -> Unit,
    visibleItems: List<com.loyshowdown.core.data.model.AnnouncementItemData> = announcement.items,
) {
    val isItemized = visibleItems.isNotEmpty()
    // 卡壳收编 LoyCard（ADR-201 D1 / B54 W1）：Elevated = surface 底 + 令牌卡影，
    // 与此前 `Surface + loyCardShadow(Xl)` 逐值等价（同 16dp 圆角、同 Md 影配方）。
    LoyCard(
        variant = LoyCardVariant.Elevated,
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        contentPadding = PaddingValues(
            horizontal = Tokens.Spacing.Lg,
            vertical = Tokens.Spacing.Md,
        ),
        modifier = Modifier.fillMaxWidth(),
    ) {
        // ── 标签行：级别 + 目标类型 + 关联版本（对齐 Flutter Wrap）──
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(androidx.compose.foundation.rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
            ) {
                LevelChip(level = announcement.level)
                TargetTypeChip(type = announcement.targetType)
                VersionChip(version = announcement.targetVersion)
            }
            Spacer(Modifier.height(Tokens.Spacing.Md))

            // ── 标题 ──
            Text(
                text = announcement.title,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.W600,
                letterSpacing = Tokens.Text.LetterSpacing.Body,
                color = LoyThemeColors.TextPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )

            // ── 公告级自定义标签（仅旧形态公告：条目化公告的细粒度标签在条目行内展示）──
            if (!isItemized && announcement.tags.isNotEmpty()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(androidx.compose.foundation.rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                ) {
                    announcement.tags.forEach { tag ->
                        TagChip(label = AnnouncementTag.labelOf(tag))
                    }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 正文：条目化 = 逐条小公告行（· 文本 + 行内标签）；旧形态 = 整段（收起 2 行 / 展开全量）──
            if (isItemized) {
                // 未展开时预览前 4 条（筛选态恒全量：命中条目本身就是筛选结果）
                val preview = if (isExpanded || visibleItems.size <= ITEM_PREVIEW_COUNT) visibleItems
                else visibleItems.take(ITEM_PREVIEW_COUNT)
                preview.forEach { entry ->
                    AnnouncementItemRow(content = entry.content, tags = entry.tags)
                }
            } else if (!isExpanded) {
                Text(
                    text = announcement.content,
                    style = MaterialTheme.typography.bodySmall,
                    lineHeight = (Tokens.Text.CaptionSize.value * 1.5f).sp,
                    color = LoyThemeColors.TextSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (!isItemized) {
                AnimatedVisibility(
                    visible = isExpanded,
                    enter = expandVertically(expandFrom = Alignment.Top),
                    exit = shrinkVertically(shrinkTowards = Alignment.Top),
                ) {
                    Text(
                        text = announcement.content,
                        style = MaterialTheme.typography.bodySmall,
                        lineHeight = (Tokens.Text.CaptionSize.value * 1.5f).sp,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 底部行：「展开/收起」按钮（条目超预览数 / 正文超 2 行时显示）+ 发布时间 ──
            Row(verticalAlignment = Alignment.CenterVertically) {
                val toggleVisible = if (isItemized) visibleItems.size > ITEM_PREVIEW_COUNT
                else shouldShowToggle(announcement.content)
                if (toggleVisible) {
                    Row(
                        modifier = Modifier.clickable(onClick = onToggle),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = stringResource(if (isExpanded) R.string.collapse else R.string.expand),
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Medium,
                            color = LoyThemeColors.Primary,
                        )
                        Spacer(Modifier.width(Tokens.Spacing.Chip))
                        Icon(
                            imageVector = if (isExpanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                            contentDescription = stringResource(if (isExpanded) R.string.collapse else R.string.expand),
                            tint = LoyThemeColors.Primary,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
                Spacer(Modifier.weight(1f))
                if (!announcement.publishedAt.isNullOrBlank()) {
                    Text(
                        text = formatPublishedAt(announcement.publishedAt!!),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextTertiary,
                    )
                }
            }

            // ── 详情链接（如有，对齐 Flutter url 行 + Intent 浏览器跳转）──
            if (!announcement.url.isNullOrBlank()) {
                Spacer(Modifier.height(Tokens.Spacing.Sm))
                Row(
                    modifier = Modifier.clickable { onOpenUrl(announcement.url!!) },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = Icons.Default.OpenInNew,
                        contentDescription = null,
                        tint = LoyThemeColors.Primary,
                        modifier = Modifier.size(14.dp),
                    )
                    Spacer(Modifier.width(Tokens.Spacing.Xs))
                    Text(
                        text = stringResource(R.string.announcement_view_detail),
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.Primary,
                    )
                }
            }
    }
}

/** 公告级别标签（info=中性灰 / warning=橙 / error=红，对齐 Flutter _LevelChip）。 */
@Composable
private fun LevelChip(level: AnnouncementLevel) {
    val (bgColor, fgColor) = when (level) {
        AnnouncementLevel.info -> LoyThemeColors.SurfaceSecondaryStrong to LoyThemeColors.TextSecondary
        AnnouncementLevel.warning -> LoyThemeColors.Warning.copy(alpha = 0.15f) to LoyThemeColors.Warning
        AnnouncementLevel.error -> LoyThemeColors.Error.copy(alpha = 0.15f) to LoyThemeColors.Error
    }
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = bgColor,
    ) {
        Text(
            text = level.label,
            style = MaterialTheme.typography.labelSmall,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.W600,
            color = fgColor,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Micro),
        )
    }
}

/** 目标类型标签（app=品牌蓝 / pack=绿，对齐 Flutter _TargetTypeChip）。 */
@Composable
private fun TargetTypeChip(type: AnnouncementTargetType) {
    val (bgColor, fgColor) = when (type) {
        AnnouncementTargetType.app -> LoyThemeColors.Primary.copy(alpha = 0.15f) to LoyThemeColors.Primary
        AnnouncementTargetType.pack -> LoyThemeColors.Success.copy(alpha = 0.15f) to LoyThemeColors.Success
    }
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = bgColor,
    ) {
        Text(
            text = type.label,
            style = MaterialTheme.typography.labelSmall,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.W600,
            color = fgColor,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Micro),
        )
    }
}

/** 关联版本标签（vX.Y.Z，对齐 Flutter _VersionChip）。 */
@Composable
private fun VersionChip(version: String) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Sm),
        color = LoyThemeColors.SurfaceSecondaryStrong,
    ) {
        Text(
            text = "v$version",
            style = MaterialTheme.typography.labelSmall,
            fontSize = Tokens.Text.CaptionSecondarySize,
            fontWeight = FontWeight.Medium,
            color = LoyThemeColors.TextSecondary,
            modifier = Modifier.padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Micro),
        )
    }
}

/** 未展开时条目化公告的预览条数（2026-09-29 条目级标签批；超过则显示展开按钮）。 */
private const val ITEM_PREVIEW_COUNT = 4

/** 标签筛选行（2026-09-28 公告标签化批）：全部 + 已出现标签（词表序）；选中态实底。 */
@Composable
private fun AnnouncementTagFilterRow(
    availableTags: List<String>,
    activeTag: String?,
    onSelect: (String?) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(androidx.compose.foundation.rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
    ) {
        // 基座药丸（B54 W1）：此前裸 M3 FilterChip = 32dp/8dp 圆角，与 Web 24dp 药丸两种形态
        LoyFilterPill(
            text = stringResource(R.string.announcement_filter_all),
            selected = activeTag == null,
            onClick = { onSelect(null) },
        )
        availableTags.forEach { tag ->
            LoyFilterPill(
                text = AnnouncementTag.labelOf(tag),
                selected = activeTag == tag,
                onClick = { onSelect(if (activeTag == tag) null else tag) },
            )
        }
    }
}

/** 条目化正文行（分段呈现：· 文本独占整行，标签换行置于文本下方并与文本对齐；
 *  2026-09-30 布局修正——标签不再与文本同行固定右侧，避免多标签把正文挤成窄列竖排）。 */
@Composable
private fun AnnouncementItemRow(content: String, tags: List<String>) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Tokens.Spacing.Micro),
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            text = "·",
            style = MaterialTheme.typography.bodySmall,
            color = LoyThemeColors.TextTertiary,
            modifier = Modifier.padding(end = Tokens.Spacing.Sm),
        )
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = content,
                style = MaterialTheme.typography.bodySmall,
                lineHeight = (Tokens.Text.CaptionSize.value * 1.5f).sp,
                color = LoyThemeColors.TextSecondary,
            )
            if (tags.isNotEmpty()) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Micro),
                    modifier = Modifier.padding(top = Tokens.Spacing.Micro),
                ) {
                    tags.forEach { tag -> TagChip(label = AnnouncementTag.labelOf(tag)) }
                }
            }
        }
    }
}

/** 自定义标签（数据/功能/Bug修复 等，对齐 Flutter _TagChip：描边无填充）。 */
@Composable
private fun TagChip(label: String) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Sm))
            .border(
                width = 0.8.dp,
                color = LoyThemeColors.Divider,
                shape = RoundedCornerShape(Tokens.Radius.Sm),
            )
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Chip),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            fontSize = Tokens.Text.TinySize,
            color = LoyThemeColors.TextTertiary,
        )
    }
}

/**
 * 判断是否需要显示「展开/收起」按钮（对齐 Flutter _shouldShowToggleButton 启发式）：
 * 含换行符或长度 > 80 时认为内容较长，需要展开功能。
 */
private fun shouldShowToggle(content: String): Boolean {
    return content.contains('\n') || content.length > 80
}

/** 格式化发布时间（ISO 8601 → 统一 `yyyy年MM月dd日 HH:mm`，本地时区；解析失败原样返回）。 */
private fun formatPublishedAt(iso: String): String = formatIsoTime(iso)
