package com.loyshowdown.feature.team.ui.screens

import androidx.compose.foundation.background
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
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Explore
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import com.loyshowdown.core.data.model.LineupSourceSummary
import com.loyshowdown.core.data.model.TeamCompositionEntry
import com.loyshowdown.core.ui.components.BackToTopFab
import com.loyshowdown.core.ui.components.EmptyState
import com.loyshowdown.core.ui.components.HarmonyTopBar
import com.loyshowdown.core.ui.components.PetAvatarKey
import com.loyshowdown.core.ui.components.PetAvatarRow
import com.loyshowdown.core.ui.components.SharedLineupCard
import com.loyshowdown.core.ui.components.SourceLineupsSheet
import com.loyshowdown.core.ui.components.SkeletonListRows
import com.loyshowdown.core.ui.components.loyCardShadow
import com.loyshowdown.core.ui.theme.LoyThemeColors
import com.loyshowdown.core.ui.theme.Tokens
import com.loyshowdown.feature.team.viewmodel.PlazaLineupViewModel
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * 阵容广场页面 —— 忠实复刻 Flutter plaza_lineup_list_page（2026-08-22 逐页复刻，
 * 2026-09-16 补「常见」真实现 / 时间筛选 / 下拉刷新）。
 *
 * 视觉规范（对齐 Flutter 广场 v1.2 PRD + v1.3「常见」扩展）：
 * - 搜索栏 [HarmonySearchInput 样式]：pill 圆角 + 搜索图标 + 回车提交 + 有词时 close 清除
 * - 标签 + 排序同排：左侧系统标签 Wrap（_TagChip 胶囊：选中品牌淡底 + 品牌字 w500 /
 *   未选中灰底 + 弱灰字，对齐 _TagChip）+ 右侧排序按钮组（_SortButton：最新/热门/常见）
 *   「常见」模式下标签禁用（置灰 + 不可点击，对齐 Flutter IgnorePointer 分支）
 * - 「常见」模式时间筛选栏（仅该模式显示）：赛季/7天/1个月三段式 + 赛季选择器
 *   （season 档显示，对齐 Flutter _buildTimeRangeBar）
 * - 列表：最新/热门 → SharedLineupCard；常见 → FormationTemplateCard（usage_count 聚合视图）
 * - 下拉刷新：所有内容状态均支持（对齐 Flutter RefreshIndicator 全包裹，PullToRefreshBox）
 * - 回到顶部 FAB（滚动超过一屏显示，对齐 Flutter _showBackToTop）
 * - 空态：「广场暂无阵容」+ 引导分享（对齐 Flutter _buildEmptyState）
 *
 * ✅ 符合 L1-003（UI 零业务）、L1-006（数据驱动 LazyColumn）、L1-007（令牌化）
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun PlazaLineupScreen(
    navController: NavController,
    // embedded=true 时隐藏自身 HarmonyTopBar（对齐 Flutter PlazaLineupListPage embedded:true 仅隐藏 AppBar，
    // FAB 仍由本页 Scaffold 管理），供 PartyHubScreen「阵容广场」tab 内嵌复用。
    embedded: Boolean = false,
    viewModel: PlazaLineupViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val listState = rememberLazyListState()
    val isCommon = uiState.sortMode == 2
    // ADR-251：「来源阵容 / 隐私占位」弹层数据源（null = 关闭）。
    var sourceEntry by remember { mutableStateOf<TeamCompositionEntry?>(null) }
    val snackbarHostState = remember { SnackbarHostState() }
    // 分页：滚动近底自动加载更多（ADR-064 AD-1，对齐 Web 距底阈值语义；「常见」模式 hasMore=false 恒不触发）
    LaunchedEffect(listState, uiState.sortMode) {
        snapshotFlow {
            val info = listState.layoutInfo
            val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            info.totalItemsCount > 0 && lastVisible >= info.totalItemsCount - 3
        }
            .distinctUntilChanged()
            .collect { nearBottom -> if (nearBottom) viewModel.loadMore() }
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            // embedded 模式下由外层 PartyHubScreen 提供「队伍」标题与 tab 栏，本页不再渲染顶栏。
            if (!embedded) {
                HarmonyTopBar(
                    title = { Text("阵容广场") },
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = MaterialTheme.colorScheme.surface,
                    ),
                )
            }
        },
        floatingActionButton = {
            // 回到顶部（滚动超过一屏显示，公共组件 BackToTopFab，与 Web/桌面端同口径）。
            BackToTopFab(listState = listState)
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // ── 搜索栏（HarmonySearchInput pill 样式，对齐 Flutter _buildSearchBar） ──
            OutlinedTextField(
                value = uiState.searchQuery,
                onValueChange = viewModel::setSearch,
                placeholder = { Text("搜索标题、精灵或描述...", fontSize = Tokens.Text.BodySecondarySize, color = LoyThemeColors.TextTertiary) },
                leadingIcon = {
                    Icon(
                        Icons.Default.Search,
                        contentDescription = "搜索",
                        modifier = Modifier.size(18.dp),
                        tint = LoyThemeColors.TextTertiary,
                    )
                },
                trailingIcon = {
                    if (uiState.searchQuery.isNotEmpty()) {
                        IconButton(onClick = { viewModel.setSearch("") }) {
                            Icon(
                                Icons.Default.Close,
                                contentDescription = "清除搜索",
                                modifier = Modifier.size(18.dp),
                                tint = LoyThemeColors.TextTertiary,
                            )
                        }
                    }
                },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(
                    onSearch = { viewModel.setSearch(uiState.searchQuery) },
                ),
                shape = RoundedCornerShape(Tokens.Radius.Pill),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = LoyThemeColors.Primary,
                    unfocusedBorderColor = LoyThemeColors.Divider,
                    focusedContainerColor = MaterialTheme.colorScheme.surface,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surface,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Sm),
            )

            // ── 「常见」模式时间筛选栏（赛季/7天/1个月 + 赛季选择器， ──
            // 对齐 Flutter _buildTimeRangeBar；仅「常见」模式显示）。
            if (isCommon) {
                PlazaTimeRangeBar(
                    timeRange = uiState.timeRange,
                    seasonId = uiState.seasonId,
                    seasons = uiState.seasons,
                    onTimeRange = viewModel::setTimeRange,
                    onSeason = viewModel::setSeasonId,
                )
            }

            // ── 标签 Wrap + 排序按钮（对齐 Web PlazaLineupListPage 外层 flexWrap:wrap）──
            // 2026-11-03 B4-8 像素级对齐（实机巡检 E4）：原为固定 Row（标签 FlowRow 带 weight，
            // 排序组钉在第一行右端），标签一换行就出现「转载」孤零零掉到第二行、
            // 排序组仍浮在第一行右侧的错位观感。Web 外层是 flex + flexWrap:wrap，
            // 标签放不下时排序组整体换到下一行；此处用 FlowRow 等价实现。
            FlowRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Tokens.Spacing.Lg),
                horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
            ) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                    verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
                ) {
                    viewModel.allTags.forEach { tag ->
                        PlazaTagChip(
                            label = tag,
                            selected = uiState.selectedTag == tag,
                            // 「常见」模式下标签禁用（服务端模板端点无 tag 参数，
                            // 对齐 Flutter 置灰 + IgnorePointer 分支，避免高度抖动的保留策略一致）。
                            enabled = !isCommon,
                            onTap = {
                                viewModel.setTagFilter(
                                    if (uiState.selectedTag == tag) null else tag,
                                )
                            },
                        )
                    }
                }
                Spacer(Modifier.width(Tokens.Spacing.Sm))
                // 排序按钮组（最新/热门/常见）；放不下时整体换行（与 Web 一致）。
                Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs)) {
                    listOf("最新", "热门", "常见").forEachIndexed { index, label ->
                        PlazaSortButton(
                            label = label,
                            selected = uiState.sortMode == index,
                            onTap = { viewModel.setSortMode(index) },
                        )
                    }
                }
            }

            Spacer(Modifier.height(Tokens.Spacing.Sm))

            // ── 内容区域（下拉刷新全状态覆盖，对齐 Flutter RefreshIndicator 包裹） ──
            PullToRefreshBox(
                isRefreshing = uiState.isLoading,
                onRefresh = viewModel::loadLineups,
                modifier = Modifier.fillMaxSize(),
            ) {
                if (isCommon) {
                    // 「常见」：实战统计组成（ADR-251，与工具-数据·阵容榜同源同闸）；
                    // 点击弹「来源阵容 / 隐私占位」。无分页（hasMore=false）。
                    when {
                        uiState.commonEntries.isEmpty() && uiState.isLoading ->
                            SkeletonListRows(modifier = Modifier.fillMaxSize())

                        uiState.error != null && uiState.commonEntries.isEmpty() -> EmptyState(
                            icon = Icons.Outlined.CloudOff,
                            title = "加载失败",
                            subtitle = uiState.error,
                            actionLabel = "重试",
                            onAction = viewModel::loadLineups,
                            modifier = Modifier.fillMaxSize(),
                        )

                        uiState.commonEntries.isEmpty() -> EmptyState(
                            icon = Icons.Outlined.Explore,
                            title = "暂无常见阵容",
                            subtitle = "赛季尚未形成常见阵容，下拉刷新重试",
                            modifier = Modifier.fillMaxSize(),
                        )

                        else -> LazyColumn(
                            state = listState,
                            contentPadding = PaddingValues(
                                start = Tokens.Spacing.Lg,
                                end = Tokens.Spacing.Lg,
                                top = Tokens.Spacing.Xs,
                                bottom = Tokens.Spacing.Lg,
                            ),
                            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        ) {
                            items(uiState.commonEntries, key = { it.teamIdentity }) { entry ->
                                CommonLineupCard(entry = entry, onOpen = { sourceEntry = entry })
                            }
                        }
                    }
                } else {
                    // 最新/热门：分享阵容列表。
                    when {
                        uiState.isLoading -> SkeletonListRows(modifier = Modifier.fillMaxSize())

                        uiState.error != null && uiState.lineups.isEmpty() -> EmptyState(
                            icon = Icons.Outlined.CloudOff,
                            title = "加载失败",
                            subtitle = uiState.error,
                            actionLabel = "重试",
                            onAction = viewModel::loadLineups,
                            modifier = Modifier.fillMaxSize(),
                        )

                        uiState.lineups.isEmpty() -> EmptyState(
                            icon = Icons.Outlined.Explore,
                            title = "广场暂无阵容",
                            subtitle = "下拉刷新重新加载\n或成为第一个分享阵容的玩家",
                            modifier = Modifier.fillMaxSize(),
                        )

                        else -> LazyColumn(
                            state = listState,
                            contentPadding = PaddingValues(
                                start = Tokens.Spacing.Lg,
                                end = Tokens.Spacing.Lg,
                                top = Tokens.Spacing.Xs,
                                bottom = Tokens.Spacing.Lg,
                            ),
                            verticalArrangement = Arrangement.spacedBy(Tokens.Spacing.Sm),
                        ) {
                            items(uiState.lineups, key = { it.id }) { lineup ->
                                SharedLineupCard(
                                    lineup = lineup,
                                    onClick = { navController.navigate("plaza_lineup/${lineup.id}") },
                                )
                            }
                            // 分页：加载更多指示（ADR-064 AD-1；「常见」模式 hasMore 恒 false 不显示）
                            if (uiState.hasMore) {
                                item(key = "load_more_indicator") {
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(vertical = Tokens.Spacing.Md),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        if (uiState.isLoadingMore) {
                                            CircularProgressIndicator(
                                                modifier = Modifier.size(Tokens.Icon.Standard),
                                                strokeWidth = 2.dp,
                                                color = LoyThemeColors.Primary,
                                            )
                                        } else {
                                            Text(
                                                text = "上滑加载更多",
                                                style = MaterialTheme.typography.labelSmall,
                                                color = LoyThemeColors.TextTertiary,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // ── 「来源阵容 / 隐私占位」底部弹窗（ADR-251 D3/D4） ──
    sourceEntry?.let { entry ->
        SourceLineupsSheet(
            entry = entry,
            onDismiss = { sourceEntry = null },
            onOpenLineup = { lineupId ->
                sourceEntry = null
                navController.navigate("plaza_lineup/$lineupId")
            },
        )
    }
}

/**
 * 「常见」模式时间筛选栏（对齐 Flutter _buildTimeRangeBar）。
 *
 * 三段式：赛季 / 7天 / 1个月（复用排序药丸样式）；赛季档追加赛季选择器
 * （DropdownMenu，数据源 GET /analytics/seasons，null = 当前活跃赛季）。
 */
@Composable
private fun PlazaTimeRangeBar(
    timeRange: String,
    seasonId: Int?,
    seasons: List<com.loyshowdown.feature.team.viewmodel.PlazaSeasonEntry>,
    onTimeRange: (String) -> Unit,
    onSeason: (Int?) -> Unit,
) {
    var seasonMenuOpen by remember { mutableStateOf(false) }
    val ranges = listOf(
        "season" to "赛季",
        "7d" to "7天",
        "30d" to "1个月",
    )
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Spacing.Xs),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Tokens.Spacing.Lg, vertical = Tokens.Spacing.Xs),
    ) {
        ranges.forEach { (value, label) ->
            PlazaSortButton(
                label = label,
                selected = timeRange == value,
                onTap = { onTimeRange(value) },
            )
        }
        Spacer(Modifier.width(Tokens.Spacing.Sm))
        // 赛季选择器（仅 season 档显示；对齐 Flutter v2 赛季切换）。
        if (timeRange == PlazaLineupViewModel.TIME_RANGE_SEASON) {
            Box {
                PlazaSortButton(
                    label = seasonName(seasons, seasonId),
                    selected = true,
                    onTap = { seasonMenuOpen = true },
                )
                DropdownMenu(
                    expanded = seasonMenuOpen,
                    onDismissRequest = { seasonMenuOpen = false },
                ) {
                    DropdownMenuItem(
                        text = { Text("当前赛季") },
                        onClick = {
                            seasonMenuOpen = false
                            onSeason(null)
                        },
                    )
                    seasons.forEach { season ->
                        DropdownMenuItem(
                            text = {
                                Text(if (season.isActive) "${season.name}（当前）" else season.name)
                            },
                            onClick = {
                                seasonMenuOpen = false
                                onSeason(season.id)
                            },
                        )
                    }
                }
            }
        }
    }
}

/** 赛季选择器按钮文案（null = 当前活跃赛季；未匹配 id 时回退「赛季 id」）。 */
private fun seasonName(
    seasons: List<com.loyshowdown.feature.team.viewmodel.PlazaSeasonEntry>,
    seasonId: Int?,
): String {
    if (seasonId == null) return "当前赛季"
    return seasons.firstOrNull { it.id == seasonId }?.name ?: "赛季 $seasonId"
}

/**
 * 标签胶囊（对齐 Flutter plaza_lineup_list_page._TagChip）：
 * 选中 = 品牌淡底 + 品牌字 w500；未选中 = 灰底 + 弱灰字。pill 圆角。
 *
 * [enabled]=false 时置灰且不可点击（对齐 Flutter「常见」模式 IgnorePointer 分支）。
 */
@Composable
private fun PlazaTagChip(
    label: String,
    selected: Boolean,
    onTap: () -> Unit,
    enabled: Boolean = true,
) {
    Box(
        modifier = Modifier
            .alpha(if (enabled) 1f else 0.45f)
            .clip(RoundedCornerShape(Tokens.Radius.Pill))
            .background(
                when {
                    enabled && selected -> LoyThemeColors.Primary.copy(alpha = 0.1f)
                    else -> LoyThemeColors.SurfaceSecondary
                },
            )
            .then(if (enabled) Modifier.clickable(onClick = onTap) else Modifier)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = if (enabled && selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
            fontWeight = if (enabled && selected) FontWeight.Medium else FontWeight.Normal,
        )
    }
}

/**
 * 排序按钮（对齐 Flutter plaza_lineup_list_page._SortButton）：
 * 选中 = 品牌淡底 + 品牌 1dp 边框；未选中 = 透明底 + 分隔线边框。pill 圆角。
 */
@Composable
private fun PlazaSortButton(
    label: String,
    selected: Boolean,
    onTap: () -> Unit,
) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(Tokens.Radius.Pill))
            .background(if (selected) LoyThemeColors.Primary.copy(alpha = 0.1f) else Color.Transparent)
            .border(
                width = 1.dp,
                color = if (selected) LoyThemeColors.Primary else LoyThemeColors.Divider,
                shape = RoundedCornerShape(Tokens.Radius.Pill),
            )
            .clickable(onClick = onTap)
            .padding(horizontal = Tokens.Spacing.Sm, vertical = Tokens.Spacing.Xs),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = if (selected) LoyThemeColors.Primary else LoyThemeColors.TextSecondary,
            fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal,
        )
    }
}

/**
 * 「常见」实战阵容卡（ADR-251 D2/D3）：形态级头像 + 使用率（玩家口径）+ 使用次数。
 * 卡片可点 → 「来源阵容 / 隐私占位」弹层（与 Web 同语义）。
 */
@Composable
private fun CommonLineupCard(entry: TeamCompositionEntry, onOpen: () -> Unit) {
    Surface(
        shape = RoundedCornerShape(Tokens.Radius.Xl),
        color = MaterialTheme.colorScheme.surface,
        modifier = Modifier
            .fillMaxWidth()
            .loyCardShadow(RoundedCornerShape(Tokens.Radius.Xl))
            .clickable(onClick = onOpen),
    ) {
        Column(modifier = Modifier.padding(Tokens.Spacing.Md)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "常见阵容",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.Primary,
                    modifier = Modifier
                        .background(LoyThemeColors.PrimarySoft, RoundedCornerShape(Tokens.Radius.Sm))
                        .padding(horizontal = Tokens.Spacing.Xs, vertical = Tokens.Spacing.Chip),
                )
                Spacer(Modifier.weight(1f))
                entry.pickRatePlayer?.let { rate ->
                    Text(
                        text = "使用率 ${"%.1f".format(rate * 100)}%",
                        style = MaterialTheme.typography.labelSmall,
                        color = LoyThemeColors.TextSecondary,
                    )
                }
            }
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            PetAvatarRow(
                members = entry.petNames.map { name ->
                    PetAvatarKey(petName = name, formName = null, formType = "default")
                },
                slotSize = 36.dp,
            )
            Spacer(Modifier.height(Tokens.Spacing.Sm))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "使用 ${entry.usageCount} 次",
                    style = MaterialTheme.typography.labelSmall,
                    color = LoyThemeColors.TextTertiary,
                )
                Spacer(Modifier.weight(1f))
                Text(
                    text = if (entry.hasPublicSource) "查看原阵容" else "暂无公开来源",
                    style = MaterialTheme.typography.labelSmall,
                    color = if (entry.hasPublicSource) LoyThemeColors.Primary else LoyThemeColors.TextTertiary,
                )
            }
        }
    }
}

// 来源阵容 / 隐私占位弹层（ADR-251 D3/D4）已于 B31（2026-11-02）抽到
// `core/ui/components/SourceLineupsSheet.kt`——广场与数据 Hub 共用同一实现（L2-011）。
